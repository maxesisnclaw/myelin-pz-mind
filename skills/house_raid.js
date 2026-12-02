/**
 * 进屋关门：把「一趟搜完一栋楼」这条路真正打通。
 *
 * ── 为什么非要有这一步 ──────────────────────────────────────────
 * 这一代活了 49 分钟、击杀 0，最后食 0 水 0、空手被咬死。
 * 复盘下来不是逃跑参数不够细，而是整场**没有成功进过一栋楼**：
 * 露天搜刮每走两站就被游荡僵尸顶掉航点，一趟永远搜不完，
 * 于是水、食物、绷带、武器一件都没拿到，tactics 也就只能一直空手逃。
 * 只有进屋、把门带上，才有一段没有视线、没有推进的完整时间。
 * 所以这个技能的优先级高于继续调逃跑参数。
 *
 * ── 为什么优先级表必须在函数里取 ────────────────────────────────
 * 上一版在模块顶层写 `const TIER_RANK = lib.loot.TIER_RANK`，
 * 加载那一刻 lib.loot 还没就位，整份模块直接门禁失败、根本没落地。
 * 现在照 reflex/tactics.js 读 lib.flee 的写法：在函数里 `lib.loot && lib.loot.TIER_RANK`，
 * 取不到就用本地同一套数值（医疗 5 > 水 4 > 工具 3 > 食物 2 > 容器 1）。
 *
 * ── 行为 ───────────────────────────────────────────────────────
 * 就近找一栋有门或窗的楼 → 从门进（没门、开不了就 climb_window 翻窗）→
 * 进门后用 door_toggle 关上身后的门 → 在室内按优先级把容器搜一遍：
 * 见到武器立刻 equip_weapon，见到水 / 食物 / 绷带 transfer_item 进背包 →
 * 有僵尸贴进屋里就从窗翻出去，不硬拼。
 * 每一步失败都只继续下一步（这扇门进不去试下一个，这个箱子够不到换下一个），
 * 全程只在 yield 之间干活，护栏随时可以打断。
 */

export const SKILL_META = {
  name: "house_raid",
  description:
    "Enter the nearest building through a door (or climb a window), shut the door behind you, then loot its containers by priority — medical, water, tool, food, container — equipping any weapon at once and climbing out a window if a zombie gets inside.",
  params: {
    maxDist: "how far to look for a door or window, in tiles (default 14)",
    lootRadius: "only grab from containers within this many tiles (default 5)",
    maxTakes: "stop after this many pick-ups (default 8)",
    rounds: "hard cap on pick-up rounds inside the building (default 12)",
    maxWeightRatio: "soft looting budget as a fraction of carrying capacity (default 0.9)",
    abortDist: "give up before entering if a zombie is closer than this, in metres (default 3)",
    leaveDist: "climb out a window if a zombie gets this close inside, in metres (default 4)"
  }
};

/** 医疗 / 水以外的小件，允许跨过软性预算的极限重量。 */
const TINY_ITEM = 0.25;
/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/** 出发前 / 试门时，僵尸贴到这个距离以内就不再往前走（米）。 */
const ABORT_DIST = 3;
/** 屋里进了东西到这个距离以内，就从窗翻出去（米）。 */
const LEAVE_DIST = 4;
/** 找门找窗的默认半径（格）。 */
const DEFAULT_MAX_DIST = 14;
/** 最多试几个门 / 窗，试不通就放弃这一栋。 */
const MAX_CANDIDATES = 4;
/** 进屋后等「状态真的翻成室内」最多几个回合。 */
const ENTER_ROUNDS = 8;
/** 回读确认搬运落地最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 握武器最多重试几次（装备是异步的，一帧之内看不到结果很正常）。 */
const EQUIP_TRIES = 3;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;
const TOOL_WORDS =
  /knife|axe|machete|hammer|crowbar|screwdriver|saw|wrench|tinopener|canopener|bottleopener|scissors|shovel|spear|cleaver|club|bat\b|刀|斧|锤|撬棍|螺丝刀|锯|扳手|管钳|开罐器|剪刀|铲|撬/i;

/** lib.loot 没就位时的兜底：和 lib/loot.js 里 TIER_RANK 完全同一套数值。 */
const FALLBACK_TIER_RANK = { medical: 5, water: 4, tool: 3, food: 2, container: 1 };
const FALLBACK_TIER_LABEL = { medical: "医疗", water: "水", tool: "工具", food: "食物", container: "容器" };
const FALLBACK_TIER_ORDER = ["medical", "water", "tool", "food", "container"];

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** lib.loot 的唯一入口：只在调用时取，绝不在模块顶层读它的表。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

/** 「先拿谁」的次序：优先用 lib/loot.js 的那一份，取不到用本地同一套数值。 */
function tierRank() {
  const shared = lootOf();
  const table = shared && shared.TIER_RANK;
  if (table && typeof table === "object") return table;
  return FALLBACK_TIER_RANK;
}

/** 类别判定；返回 null 表示这件东西不值得专门搬一次。 */
function tierOf(item) {
  const shared = lootOf();
  if (shared && typeof shared.tierOf === "function") return shared.tierOf(item);
  if (!item) return null;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if ((item.medical && typeof item.medical === "object") || MEDICAL_WORDS.test(text)) return "medical";
  if (lib.fluidOf(item) > 0 || lib.holdsFluid(item)) return "water";
  if (TOOL_WORDS.test(text)) return "tool";
  if (item.weapon && num(item.weapon.maxDamage, 0) >= 0.5) {
    if (num(item.weapon.condition, 1) <= 0) return null;
    return "tool";
  }
  if (item.bag && (num(item.bag.capacity, 0) > 0 || num(item.bag.weightReduction, 0) > 0)) return "container";
  if (lib.energyOf(item) > 0) return "food";
  return null;
}

/** 同一类别内部的排序分：永远小于 1e6，保证跨类别时优先级说了算。 */
function subScore(tier, item) {
  const shared = lootOf();
  if (shared && typeof shared.subScore === "function") return shared.subScore(tier, item);
  return Math.min(999999, lib.densityOf(item));
}

/** 现在装不装得下：硬线是真实 maxWeight，软线是预算，医疗小件允许跨软线。 */
function fits(entry, carried, budget, maxWeight) {
  const shared = lootOf();
  if (shared && typeof shared.fitsNow === "function") return shared.fitsNow(entry, carried, budget, maxWeight);
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return entry.tier === "medical" || entry.weight <= TINY_ITEM;
}

/** 背包里已有的物品 id 表（避免对同一件东西反复下单）。 */
function carriedIds(raw) {
  const shared = lootOf();
  if (shared && typeof shared.carriedIds === "function") return shared.carriedIds(raw);
  const ids = {};
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    ids[Number(item.id)] = true;
  }
  return ids;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  const shared = lootOf();
  if (shared && typeof shared.carriedItem === "function") return shared.carriedItem(raw, id);
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 「医疗 1、水 2」这种摘要；一件都没拿时返回空串。 */
function takenText(counts) {
  const shared = lootOf();
  if (shared && typeof shared.takenText === "function") return shared.takenText(counts);
  const parts = [];
  for (const tier of FALLBACK_TIER_ORDER) {
    const count = num(counts && counts[tier], 0);
    if (count > 0) parts.push(FALLBACK_TIER_LABEL[tier] + " " + count);
  }
  return parts.join("、");
}

/**
 * 站位后最值得拿的一件：先看类别优先级，再看类别内的价值。
 * skip 是被判过「够不到」的容器表，别在同一只箱子上反复撞墙。
 */
function pick(raw, radius, inPocket, carried, budget, maxWeight, skip) {
  const rank = tierRank();
  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (skip && skip[String(box.containerKey)] === true) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    for (const item of lib.asList(box.items)) {
      if (inPocket[Number(item.id)] === true) continue;
      const tier = tierOf(item);
      if (tier === null) continue;
      if (tier === "food" && !lib.isSafeFood(item)) continue;
      const entry = {
        box: box,
        item: item,
        tier: tier,
        weight: lib.weightOf(item),
        distance: Number.isFinite(distance) ? distance : 0
      };
      if (!fits(entry, carried, budget, maxWeight)) continue;
      entry.score = num(rank[tier], 0) * 1e6 + subScore(tier, item);
      if (best === null || entry.score > best.score) best = entry;
    }
  }
  return best;
}

/** 真实威胁：优先 lib.threats（唯一的家），取不到时用同规则的本地副本。 */
function hostiles(raw) {
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  const shared = lib.threats;
  if (shared && typeof shared.hostileOf === "function") return shared.hostileOf(zombies);
  return zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
}

/** 真实威胁里最近的距离；一只都没有是 Infinity。 */
function nearestHostile(raw) {
  let best = Infinity;
  for (const zombie of hostiles(raw)) {
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/** 这件东西是能握的近战武器吗（枪没子弹、废铁都不算）。 */
function isWeaponItem(item) {
  const shared = lib.weapon;
  if (shared && typeof shared.meleeScore === "function") return shared.meleeScore(item) > 0;
  const weapon = item && item.weapon;
  if (!weapon || weapon.ranged === true) return false;
  return num(weapon.maxDamage, 0) > 0;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== null && state.buildingId !== undefined) return true;
  return Boolean(state.roomName);
}

/**
 * 候选入口：门优先（没上锁的排在前面，再按距离），门走不通才轮到窗。
 * 栅栏封死的、被钉死的直接跳过 —— 那是给下一趟留的活。
 */
function entries(raw, maxDist) {
  const doors = [];
  const windows = [];
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (row.barricaded === true) continue;
    const distance = Number(row.distance);
    if (Number.isFinite(distance) && distance > maxDist) continue;
    const kind = String(row.type || "");
    const isDoor = kind === "door" || String(row.class || "") === "IsoDoor";
    const isWindow = kind === "window" || String(row.class || "") === "IsoWindow";
    if (!isDoor && !isWindow) continue;
    const scored = {
      entry: row,
      distance: Number.isFinite(distance) ? distance : Infinity,
      locked: isDoor && row.locked === true ? 1 : 0
    };
    if (isDoor) doors.push(scored);
    else windows.push(scored);
  }
  const order = (left, right) => (left.locked - right.locked) || (left.distance - right.distance);
  doors.sort(order);
  windows.sort(order);
  const out = [];
  for (const row of doors) out.push(row.entry);
  for (const row of windows) out.push(row.entry);
  return out.slice(0, MAX_CANDIDATES);
}

/** 这扇门现在还开着吗（桥说 ok 不等于门真的开了）。 */
function doorOpen(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row.open === true;
  }
  return false;
}

/** 手上握着的就是这件吗（装备是异步的，一帧之内看不到结果很正常）。 */
function heldMatches(raw, itemId, name) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (held.id !== undefined && held.id !== null) return Number(held.id) === Number(itemId);
  return Boolean(name) && String(held.name || "") === String(name);
}

/** 进屋：门就开锁开门再走进 insideSquare；窗就翻过去。任何一步失败都返回 false，交给下一个候选。 */
function* enter(ctx, row) {
  const z = num(row.z, 0);
  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) return false;

  const isWindow = String(row.type) === "window" || String(row.class) === "IsoWindow";
  if (isWindow) {
    let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
    if (!climb || climb.ok !== true) {
      // 关着 / 卡住的窗：先打开再翻一次。
      yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
    }
    if (!climb || climb.ok !== true) return false;
  } else {
    let opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
    if (!opened || opened.ok !== true) {
      // 上锁的门：先解锁再开一次；还不行就走下一个候选。
      yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "unlock" });
      opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
    }
    if (!opened || opened.ok !== true) return false;
    const square = row.insideSquare;
    if (square) {
      yield ctx.call("nav_goto", {
        x: Number(square.x),
        y: Number(square.y),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
        run: false,
        arrivalRadius: 1
      });
    }
  }

  // 验收：状态真的翻成室内才算进屋了。
  return yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
}

/** 进门后把身后的门带上；窗不算，不用关。 */
function* shutBehind(ctx, row) {
  if (!row) return false;
  const isDoor = String(row.type) === "door" || String(row.class) === "IsoDoor";
  if (!isDoor) return false;
  if (doorOpen(ctx.raw() || {}, row.objectKey) !== true) return false;
  const closed = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "close" });
  if (!closed || closed.ok !== true) return false;
  yield ctx.emit("回身把门带上", "act");
  return true;
}

/** 有东西进屋了就翻窗走；一扇不行试下一扇。不硬拼。 */
function* climbOut(ctx) {
  const raw = ctx.raw() || {};
  const floor = num((raw.state || {}).z, 0);
  const windows = [];
  for (const row of lib.asList(((raw.doors || {}).doors)) ) {
    if (!row) continue;
    if (String(row.type) !== "window" && String(row.class) !== "IsoWindow") continue;
    if (row.barricaded === true) continue;
    windows.push(row);
  }
  windows.sort((left, right) => num(left.distance, Infinity) - num(right.distance, Infinity));

  for (const row of windows) {
    const approach = yield ctx.call("nav_approach", {
      x: Number(row.x),
      y: Number(row.y),
      z: Number.isFinite(Number(row.z)) ? Number(row.z) : floor
    });
    if (!approach || approach.ok !== true) continue;
    let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
    if (!climb || climb.ok !== true) {
      yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
    }
    if (climb && climb.ok === true) return true;
  }
  return false;
}

/** 握上这件武器：每次重新下发、重新回读，握不上就明说。 */
function* equipNow(ctx, itemId, name) {
  for (let attempt = 0; attempt < EQUIP_TRIES; attempt += 1) {
    const result = yield ctx.call("equip_weapon", { itemId: itemId });
    if (heldMatches(ctx.raw() || {}, itemId, name)) {
      yield ctx.emit("握紧 " + name, "act");
      return true;
    }
    if (!result || result.ok !== true) continue;
  }
  return false;
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = num(options.maxDist, DEFAULT_MAX_DIST);
  const lootRadius = num(options.lootRadius, 5);
  const maxTakes = Math.max(1, Math.round(num(options.maxTakes, 8)));
  const rounds = Math.max(maxTakes, Math.round(num(options.rounds, 12)));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.9), 0.1, 1);
  const abortDist = num(options.abortDist, ABORT_DIST);
  const leaveDist = num(options.leaveDist, LEAVE_DIST);

  const first = ctx.raw() || {};
  const startNear = nearestHostile(first);
  if (startNear < abortDist) {
    return ctx.done("身边 " + startNear.toFixed(1) + " 米就有僵尸，进屋这趟先放弃");
  }

  const start = first.state || {};
  const maxWeight = num(start.maxWeight, 11);
  const budget = maxWeight * ratio;
  let carried = num(start.inventoryWeight, 0);

  // 已经在楼里就直接搜，不必再找门。
  let entry = null;
  if (!insideOf(first)) {
    const candidates = entries(first, maxDist);
    if (candidates.length === 0) {
      return ctx.done("附近 " + Math.round(maxDist) + " 格内没有能进的门或窗");
    }
    for (const candidate of candidates) {
      const near = nearestHostile(ctx.raw() || {});
      if (near < abortDist) {
        return ctx.done("走到门口时僵尸已经贴到 " + near.toFixed(1) + " 米，这趟不进了");
      }
      const ok = yield* enter(ctx, candidate);
      if (ok) {
        entry = candidate;
        break;
      }
      yield ctx.emit(
        (String(candidate.type) === "window" ? "这扇窗" : "这扇门") + "进不去，换下一个",
        "warn"
      );
    }
    if (entry === null) {
      return ctx.done("试了 " + candidates.length + " 个门/窗都没能进去");
    }
    yield ctx.emit(String(entry.type) === "window" ? "翻窗进屋" : "进屋了", "act");
    yield* shutBehind(ctx, entry);
    carried = num(((ctx.raw() || {}).state || {}).inventoryWeight, carried);
  } else {
    yield ctx.emit("已经在楼里，直接翻柜子", "act");
  }

  const tierTakes = {};
  const badBoxes = {};
  let taken = 0;
  let weapons = 0;
  let misses = 0;
  let fled = false;

  for (let round = 0; round < rounds && taken < maxTakes; round += 1) {
    const raw = ctx.raw() || {};
    const threat = nearestHostile(raw);
    if (threat < leaveDist) {
      yield ctx.emit("有东西进屋了（" + threat.toFixed(1) + " 米），翻窗走", "warn");
      const out = yield* climbOut(ctx);
      if (!out && entry) {
        // 窗全被封死：从进来的那扇门出去，关掉会拦路的导航护栏，别被自己的护栏钉在屋里。
        yield ctx.call("nav_goto", {
          x: Number(entry.x),
          y: Number(entry.y),
          z: num(entry.z, num((raw.state || {}).z, 0)),
          run: true,
          allowWindow: true,
          allowHop: true,
          threatGuard: false,
          bleedGuard: false,
          arrivalRadius: 1.2,
          timeoutMs: 8000
        });
      }
      fled = true;
      break;
    }

    const inPocket = carriedIds(raw);
    const choice = pick(raw, lootRadius, inPocket, carried, budget, maxWeight, badBoxes);
    if (choice === null) break;

    const itemId = choice.item.id;
    const name = String(choice.item.name || choice.item.fullType || "东西");
    const boxKey = String(choice.box.containerKey);

    // 太远就先走过去；扑空过一次的容器不再试。
    if (choice.distance > REACH) {
      const boxZ = Number.isFinite(Number(choice.box.z)) ? Number(choice.box.z) : num((raw.state || {}).z, 0);
      const approach = yield ctx.call("nav_approach", {
        x: Number(choice.box.x),
        y: Number(choice.box.y),
        z: boxZ
      });
      if (!approach || approach.ok !== true) {
        badBoxes[boxKey] = true;
        continue;
      }
    }

    const request = { itemId: itemId, from: choice.box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) {
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    // 桥说 ok 只是意图被接受，搬运是异步落地的：允许等，还没落地就催一次同一笔。
    let landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    if (!landed) {
      yield ctx.call("transfer_item", request);
      landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), RETRY_ROUNDS);
    }

    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    misses = 0;
    carried = num((after.state || {}).inventoryWeight, carried + choice.weight);
    taken += 1;
    tierTakes[choice.tier] = (tierTakes[choice.tier] || 0) + 1;
    yield ctx.emit("+1 " + name, "gain");

    // 见到武器立刻握在手里 —— 空着手进屋等于白进。
    if (isWeaponItem(choice.item)) {
      const got = yield* equipNow(ctx, itemId, name);
      if (got) weapons += 1;
      else yield ctx.emit("握不住 " + name, "warn");
    }
  }

  const detail = takenText(tierTakes);
  const armedNote = weapons > 0 ? "，手上有家伙了" : "";
  const took = detail !== "" ? "拿走 " + taken + " 件（" + detail + "）" : "没拿到东西";

  if (fled) {
    return ctx.done("屋里进了僵尸，翻窗撤了，" + took + armedNote);
  }
  if (taken === 0) {
    return ctx.done(entry ? "进楼转了一圈，没找到能拿的东西" : "这间屋子没有能拿的东西");
  }
  return ctx.done("搜完这栋楼，" + took + armedNote + "，负重 " + carried.toFixed(1) + "/" + maxWeight);
}
