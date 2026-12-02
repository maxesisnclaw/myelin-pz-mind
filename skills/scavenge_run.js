/**
 * skills/scavenge_run.js —— 空手开局的第一条完整链路：找门 → 进屋 → 翻柜子。
 *
 * ── 为什么单独写这一条 ─────────────────────────────────────────
 * 新角色身上只有身份证和钥匙圈：空手、没吃没喝、负重上限 8 公斤。
 * 这种局面下真正缺的不是「更好的逃跑参数」，而是「进一栋楼把东西搜出来」这条链路：
 * 街上零散搜刮每两站就被游荡僵尸顶掉航点，一趟永远搜不完，
 * 于是一整局没拿到过水、食物、绷带，也就没有武器。
 *
 * 所以这个技能把整条链路写成一个协程：
 *   1) 就近挑一个没被封住的入口 —— 门优先（没锁的、开着的排前面），其次能翻的窗；
 *   2) 走到门口、开门（锁着就先解锁）、走进 insideSquare，再用 isOutside 验收「真的进屋了」；
 *   3) 屋里把 lootRadius 内的容器逐个打开，按 近战武器 > 食物 > 饮料 > 绷带/纱布/可撕衣物 拿，
 *      空容器直接记下跳过，装不下就换下一件，一直拿到接近负重上限或没有目标；
 *   4) 拿到第一把能打的近战武器就顺手握上（空着手把整栋楼搜完等于白搜）。
 *
 * ── 两条硬规矩 ───────────────────────────────────────────────
 * 一、**每一步都回读快照**：raw 每秒刷 4 次，容器会空、门会关、僵尸会动。
 *    循环里没有任何「拿开局那一帧记下来的坐标」。
 * 二、**有僵尸就撤**：只要有一只 targetsPlayer 或 meleeReachable，立刻中止并返回「有僵尸，撤」。
 *    这比 lib/threats 的同房间判据更严（那边只算真能碰到的），是故意的：
 *    5% 血量、空手、身上两处还在流血的时候，赌一只「已经朝我来」的僵尸不值得。
 *    想让它硬着头皮搜，把 abortOnThreat 传 false。
 *
 * ── 搬运回读 ─────────────────────────────────────────────────
 * transfer_item 只是「意图被接受」，ISInventoryTransferAction 要几帧才落地，
 * 立刻回读永远是 false。这条账在 loot_matching / sweep_area 里已经记过两次，
 * 这里照同一份判据：等 8 回合，还没落地就再催一次同一笔（重复下达等于续租，不会多搬一件），
 * 再等 4 回合；等也等了、催也催了还不在背包里，才算一次 miss，连续 3 次才收手。
 */

export const SKILL_META = {
  name: "scavenge_run",
  description:
    "Walk to the nearest unbarricaded door (or climbable window), get inside, then empty the containers within a few tiles by priority: melee weapon > food > drink > bandage / gauze / tearable clothing. Aborts at once if any zombie targets the player or is within melee reach.",
  params: {
    maxDist: "how far to look for a door or window, in tiles (default 14)",
    lootRadius: "only take from containers within this many tiles inside (default 6, floor 4)",
    maxTakes: "stop after this many pick-ups (default 8)",
    maxWeightRatio: "stop looting at this fraction of carrying capacity (default 0.85)",
    abortOnThreat: "abort as soon as a zombie targets the player or is in melee reach (default true)"
  }
};

/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/** 进屋后等「状态真的翻成室内」最多几个回合。 */
const ENTER_ROUNDS = 8;
/** 回读确认搬运落地最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 允许跨过软性负重预算的极限重量（创可贴、药片、绷带一类）。 */
const TINY_ITEM = 0.25;
/** 找门找窗的默认半径（格）。 */
const DEFAULT_MAX_DIST = 14;
/** 屋里翻柜子的默认半径（格）。 */
const DEFAULT_LOOT_RADIUS = 6;
/** 最多试几个门 / 窗，试不通就放弃这一栋。 */
const MAX_CANDIDATES = 4;

/** 拿东西的次序：武器 > 食物 > 饮料 > 医疗（数字越大越先拿）。 */
const GRADE_RANK = { weapon: 4, food: 3, water: 2, medical: 1 };
const GRADE_LABEL = { weapon: "武器", food: "食物", water: "饮料", medical: "医疗" };
const GRADE_ORDER = ["weapon", "food", "water", "medical"];

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** lib.loot 的唯一入口：只在调用时取，绝不在模块顶层读它的表（加载顺序会踩空）。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

function weaponOf() {
  const shared = lib.weapon;
  return shared && typeof shared === "object" ? shared : null;
}

/** 这件东西能不能撕成布条（口罩、眼镜不算，撕不出有用的东西）。 */
function isTearable(item) {
  if (String((item && item.category) || "") !== "Clothing") return false;
  const location = String(((item.clothing || {}).bodyLocation) || "");
  if (/mask|eyes|glasses|eyewear/i.test(location)) return false;
  return true;
}

/**
 * 这一件属于哪一档；null 表示不值得专门搬一次。
 * 次序按本技能的要求：武器 > 食物 > 饮料 > 医疗（含可撕衣物），
 * 所以没有直接用 lib.loot 的默认表（那份是 医疗 > 水 > 工具 > 食物）。
 */
function gradeOf(item) {
  if (!item) return null;
  const weapon = weaponOf();
  const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 0;
  if (score > 0) return "weapon";
  if (lib.energyOf(item) > 0) return lib.isSafeFood(item) ? "food" : null;
  if (lib.fluidOf(item) > 0 || lib.holdsFluid(item)) return "water";
  const shared = lootOf();
  if (shared && typeof shared.isMedical === "function" && shared.isMedical(item)) return "medical";
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (MEDICAL_WORDS.test(text)) return "medical";
  if (isTearable(item)) return "medical";
  return null;
}

/** 同一档内部的排序分：永远小于 1e6，保证跨档时优先级说了算。 */
function subScore(grade, item) {
  const weight = Math.max(0.01, lib.weightOf(item));
  if (grade === "weapon") {
    const weapon = weaponOf();
    const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 1;
    return score * 1000 + 1 / weight;
  }
  if (grade === "food") return Math.min(999999, lib.densityOf(item));
  if (grade === "water") {
    return lib.fluidOf(item) * 400 + (lib.holdsFluid(item) ? 50 : 0) + 100 / weight;
  }
  const canBandage = item.medical && item.medical.canBandage === true;
  return (canBandage ? 4000 : 0) + 200 / weight; // 同一档里先拿能直接包伤口的、轻的
}

/** 现在装不装得下：硬线是真实 maxWeight，软线是预算；够轻的小件允许跨过软线。 */
function fits(entry, carried, budget, maxWeight) {
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return entry.weight <= TINY_ITEM;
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

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/** 手里已经握着能打的东西了吗。 */
function armed(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  const weapon = weaponOf();
  if (weapon && typeof weapon.usableForCombat === "function") return weapon.usableForCombat(held);
  return true;
}

/**
 * 真正必须撤的那种僵尸：已经锁定我，或者伸手就够得到。
 * 返回最近的一只（distance 取不到就是 Infinity），一只都没有返回 null。
 */
function threatOf(raw) {
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let hit = null;
  for (const zombie of zombies) {
    if (!zombie) continue;
    const urgent = zombie.targetsPlayer === true || zombie.meleeReachable === true;
    if (!urgent) continue;
    const distance = Number(zombie.distance);
    const safe = Number.isFinite(distance) ? distance : Infinity;
    if (hit === null || safe < hit.distance) {
      hit = { distance: safe, melee: zombie.meleeReachable === true, id: zombie.id };
    }
  }
  return hit;
}

/** 收队那句话：以「有僵尸，撤」开头，后面补上离多远、手上有几件。 */
function threatText(threat, taken, takes) {
  const how = threat.melee ? "已经够得着我" : "盯上我了";
  const where = Number.isFinite(threat.distance) ? threat.distance.toFixed(1) + " 米，" : "";
  const got = taken > 0 ? "，身上 " + taken + " 件（" + takenText(takes) + "）" : "";
  return "有僵尸，撤（" + where + how + "）" + got;
}

/** 「武器 1、食物 2」这种摘要；一件都没拿时返回空串。 */
function takenText(takes) {
  const parts = [];
  for (const grade of GRADE_ORDER) {
    const count = num(takes && takes[grade], 0);
    if (count > 0) parts.push(GRADE_LABEL[grade] + " " + count);
  }
  return parts.join("、");
}

/**
 * 候选入口：门优先（没锁的、开着的排前面，再按距离），门走不通才轮到能翻的窗。
 * 被木板封住的直接跳过 —— 那是给有撬棍的下一趟留的活。
 */
function entrances(raw, maxDist) {
  const doors = [];
  const windows = [];
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (row.barricaded === true) continue;
    const distance = Number(row.distance);
    if (Number.isFinite(distance) && distance > maxDist) continue;
    const kind = String(row.type || "");
    const klass = String(row.class || "");
    const isDoor = kind === "door" || klass === "IsoDoor";
    const isWindow = kind === "window" || klass === "IsoWindow";
    const scored = {
      row: row,
      distance: Number.isFinite(distance) ? distance : Infinity,
      locked: isDoor && row.locked === true ? 1 : 0,
      shut: row.open === true ? 0 : 1
    };
    if (isDoor) doors.push(scored);
    else if (isWindow && row.climbable !== false) windows.push(scored);
  }
  const order = (left, right) =>
    left.locked - right.locked || left.shut - right.shut || left.distance - right.distance;
  doors.sort(order);
  windows.sort(order);
  const out = [];
  for (const row of doors) out.push(row.row);
  for (const row of windows) out.push(row.row);
  return out.slice(0, MAX_CANDIDATES);
}

/** 走一个入口：门就开锁开门再走进 insideSquare；窗就翻过去。任何一步失败都返回 false，交给下一个候选。 */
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
    if (row.open !== true) {
      let opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      if (!opened || opened.ok !== true) {
        // 上锁的门：先解锁再开一次；还不行就走下一个候选。
        if (row.locked === true) {
          yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "unlock" });
        }
        opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      }
      if (!opened || opened.ok !== true) return false;
    }
    const square = row.insideSquare;
    if (square) {
      // bleedGuard 关掉：身上两处流血时它会让导航干脆不动，门口一步都迈不进去。
      // 真正的危险由 threatOf 每回合判，不需要导航再拦一次。
      yield ctx.call("nav_goto", {
        x: Number(square.x),
        y: Number(square.y),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
        run: false,
        arrivalRadius: 1,
        threatGuard: true,
        bleedGuard: false
      });
    }
  }

  // 验收：状态真的翻成室内才算进屋了。
  return yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
}

/**
 * 当前这一帧里最值得拿的一件。容器按「空 / 够不到 / 跨楼层」逐个筛掉。
 * stats 顺带记下空容器数、看到多少件、多少件装不下，收尾时如实报告。
 */
function pickBest(raw, options) {
  const radius = options.radius;
  const carried = options.carried;
  const budget = options.budget;
  const maxWeight = options.maxWeight;
  const bad = options.badBoxes;
  const floor = options.floor;
  const stats = options.stats;

  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    const key = String(box.containerKey);
    if (bad[key] === true) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    if (Number.isFinite(Number(box.z)) && Number.isFinite(floor) && Number(box.z) !== floor) continue;

    const items = lib.asList(box.items);
    // 空容器：已经翻干净了，记下就不再试。
    if (items.length === 0) {
      bad[key] = true;
      stats.empty += 1;
      continue;
    }

    for (const item of items) {
      const grade = gradeOf(item);
      if (grade === null) continue;
      stats.seen += 1;
      const entry = {
        box: box,
        item: item,
        grade: grade,
        weight: lib.weightOf(item),
        distance: Number.isFinite(distance) ? distance : 0
      };
      if (!fits(entry, carried, budget, maxWeight)) {
        stats.unfit += 1;
        continue;
      }
      entry.score = num(GRADE_RANK[grade], 0) * 1e6 + subScore(grade, item);
      if (best === null || entry.score > best.score) best = entry;
    }
  }
  return best;
}

/** 握上这把武器：每次重新下发、重新回读，握不上就明说。 */
function* equipNow(ctx, itemId, name) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = yield ctx.call("equip_weapon", { itemId: itemId });
    const after = ctx.raw() || {};
    const held = (after.state || {}).equippedWeapon;
    if (held && (held.id === undefined || held.id === null
      ? String(held.name || "") === String(name)
      : Number(held.id) === Number(itemId))) {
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
  const lootRadius = Math.max(4, num(options.lootRadius, DEFAULT_LOOT_RADIUS));
  const maxTakes = Math.max(1, Math.round(num(options.maxTakes, 8)));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.85), 0.1, 1);
  const abortOnThreat = options.abortOnThreat !== false;

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const maxWeight = num(startState.maxWeight, 8);
  const budget = Math.max(0.5, maxWeight * ratio);
  let carried = num(startState.inventoryWeight, 0);

  const takes = { weapon: 0, food: 0, water: 0, medical: 0 };
  let taken = 0;
  let misses = 0;
  let rounds = 0;

  // 出发前就看一眼：已经贴上来了就不进楼。
  const gate = abortOnThreat ? threatOf(first) : null;
  if (gate) {
    yield ctx.emit("有僵尸，撤", "warn");
    return ctx.done(threatText(gate, 0, takes));
  }

  let entranceNote = "";
  if (!insideOf(first)) {
    const candidates = entrances(first, maxDist);
    if (candidates.length === 0) {
      return ctx.done("附近 " + Math.round(maxDist) + " 格内没有能进的门或窗（都被封死了？）");
    }
    let used = null;
    for (const row of candidates) {
      const near = abortOnThreat ? threatOf(ctx.raw() || {}) : null;
      if (near) {
        yield ctx.emit("有僵尸，撤", "warn");
        return ctx.done(threatText(near, 0, takes));
      }
      const ok = yield* enter(ctx, row);
      if (ok) {
        used = row;
        break;
      }
      const what = String(row.type) === "window" ? "这扇窗" : "这扇门";
      yield ctx.emit(what + "进不去，换下一个", "warn");
    }
    if (used === null) {
      return ctx.done("试了 " + candidates.length + " 个门/窗都没能进去");
    }
    const byWindow = String(used.type) === "window" || String(used.class) === "IsoWindow";
    entranceNote = byWindow ? "翻窗进屋" : "从门进屋";
    yield ctx.emit(entranceNote + "，开始翻柜子", "act");
    carried = num(((ctx.raw() || {}).state || {}).inventoryWeight, carried);
  } else {
    entranceNote = "本来就在屋里";
    yield ctx.emit("已经在屋里，直接翻柜子", "act");
  }

  const badBoxes = {};
  const stats = { seen: 0, unfit: 0, empty: 0 };
  const maxRounds = Math.max(4, maxTakes * 2 + 4);

  while (rounds < maxRounds && taken < maxTakes) {
    rounds += 1;
    const raw = ctx.raw() || {};
    const state = raw.state || {};

    // 每一回合都重新看威胁：门可能被撞开，僵尸可能刚锁定我。
    const threat = abortOnThreat ? threatOf(raw) : null;
    if (threat) {
      yield ctx.emit("有僵尸，撤", "warn");
      return ctx.done(threatText(threat, taken, takes));
    }

    // 掉出楼外了（被赶出去 / 走错楼层）：这一趟就到此为止，别在街上空手翻。
    if (!insideOf(raw)) break;

    carried = num(state.inventoryWeight, carried);
    if (carried >= maxWeight - 1e-6) break; // 顶到硬线，装不下了

    const pick = pickBest(raw, {
      radius: lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      badBoxes: badBoxes,
      floor: num(state.z, 0),
      stats: stats
    });
    if (pick === null) break;

    const itemId = pick.item.id;
    const name = String(pick.item.name || pick.item.fullType || "东西");
    const label = GRADE_LABEL[pick.grade] || "";
    const boxKey = String(pick.box.containerKey);

    // 太远就先走过去；扑空过一次的容器不再试。
    if (pick.distance > REACH) {
      const boxZ = Number.isFinite(Number(pick.box.z)) ? Number(pick.box.z) : num(state.z, 0);
      const approach = yield ctx.call("nav_approach", {
        x: Number(pick.box.x),
        y: Number(pick.box.y),
        z: boxZ
      });
      if (!approach || approach.ok !== true) {
        badBoxes[boxKey] = true;
        continue;
      }
    }

    const request = { itemId: itemId, from: pick.box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) {
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运是异步落地的：允许等，还没落地就催一次同一笔。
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
    carried = num((after.state || {}).inventoryWeight, carried + pick.weight);
    taken += 1;
    takes[pick.grade] = (takes[pick.grade] || 0) + 1;
    yield ctx.emit("+1 " + name + (label ? "（" + label + "）" : ""), "gain");

    // 拿到能打的近战武器就顺手握上 —— 空着手把整栋楼搜完等于白搜。
    if (pick.grade === "weapon" && !armed(after)) {
      const got = yield* equipNow(ctx, itemId, name);
      if (!got) yield ctx.emit("握不住 " + name, "warn");
    }
  }

  const detail = takenText(takes);
  const took = detail !== "" ? "拿走 " + taken + " 件（" + detail + "）" : "没拿到东西";
  const armedNote = armed(ctx.raw() || {}) ? "，手上有家伙" : "";
  const emptyNote = stats.empty > 0 ? "，" + stats.empty + " 个柜子是空的" : "";
  const blockNote = entranceNote ? entranceNote + "，" : "";

  if (taken === 0) {
    if (stats.seen > 0 && stats.unfit >= stats.seen) {
      return ctx.done(
        blockNote + "看到 " + stats.seen + " 件但都装不下（负重 " + carried.toFixed(1) + "/" + maxWeight + "）"
      );
    }
    return ctx.done(blockNote + "翻了 " + rounds + " 轮，没有值得拿的东西" + emptyNote);
  }

  return ctx.done(
    blockNote + "翻了 " + rounds + " 轮，" + took + emptyNote + armedNote +
      "，负重 " + carried.toFixed(1) + "/" + maxWeight
  );
}
