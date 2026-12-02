/**
 * skills/find_water.js —— 专门把「渴」解决掉的协程：找水 → 拿水 → 喝下去 → 回读验收。
 *
 * ── 为什么单独成一个技能 ────────────────────────────────────────
 * 现场：thirst 0.82 且一路上涨，背包 11 件里一滴水都没有（只有一块生猪排），
 * 周边 containers 0、doors 0，sectors 八个方向的 indoorOutdoorToggleDist 全是 null。
 * 也就是说：这次找不到水不是因为「参数不够细」，而是整条链路要自己走完 ——
 * 先翻背包、再翻容器、最后靠步行去找一栋能进的楼。所以它不能是 eat_drink 的一个开关。
 *
 * ── 喝水只有一条通路（几条老账，别再试别的）────────────────────
 * 1) 没有「喝水」原语。只能 interact_invoke 走游戏右键菜单的「喝 / 饮用」项。
 * 2) 菜单**索引从 1 起算，0 号恒为空**（lib/menu.js 里记着一整串踩坑）。
 * 3) 同一个索引换到别的物品上意义就变了 —— 曾经在牛奶上按 [1]，结果把牛奶当武器握手里。
 *    所以每一脚都带 expectFn: onDrinkFluid：对不上的项会在**执行前**被桥拒掉，等于白读一次、绝不误触。
 * 4) 桥回 ok 只是「意图被接受」，**生效判据只认口渴回读下降**（喝了但没降 = 没喝成）。
 * 5) 万一已知索引全被拒，就用探针（expectFn 传一个永不匹配的值）把这件东西的真实菜单读一遍，
 *    再点那个 label/fn 里真带 drink 的项。探针只读、无副作用，是观察菜单的唯一安全手段。
 *
 * ── 三层水源，按可达性依次尝试 ──────────────────────────────────
 * (a) 背包里已有的能喝的东西：fluid.amount > 0 且不是毒液 / 脏水，或 food.thirstChange < 0，
 *     或名字看着像水（Water / Bottle / Soda / Juice / 瓶 / 饮料…）。喝完必须回读，没降就换下一件。
 * (b) 附近容器：先 nav_approach 贴过去，挑出里面所有可喝的搬进背包，再按 (a) 喝掉。
 *     搬运一件都没落地时才用探针找这口柜子真正的「打开」项，开一次再取 —— 探针只读，不会误触。
 * (c) 门窗都看不见时靠 sectors：任一方向 indoorOutdoorToggleDist 非 null 就走过去进屋；
 *     完全没有入口信号就朝最空的方向走一段去找房子（露天是找不到冰箱的）。
 *
 * ── 一条硬规矩：绝不说谎 ──────────────────────────────────────
 * 收工一定如实报「渴 X，搜了 N 个容器/进屋 M 次，没找到水」，
 * 只有口渴真降下去才报「渴已降到 X」。maxSteps 与 maxMs 双保险，两个任意一个先到就收。
 *
 * ── lib 用法 ─────────────────────────────────────────────────
 * lib 是扁平命名空间：只用 lib.distanceBetween / lib.unitVector / lib.waitUntil /
 * lib.menuScan 这类扁平调用，**不碰任何 lib.xxx.* 子命名空间**（lib.loot.carriedItem
 * 这种写法在这里是错的，本文件自带同规则的本地副本）。
 */

export const SKILL_META = {
  name: "find_water",
  description:
    "Dedicated thirst run. Every step re-reads state.thirst and stops the moment it is below targetThirst. " +
    "Three layers in order of reachability: (a) drink what is already carried (fluid amount > 0 and not " +
    "poisonous/tainted, food.thirstChange < 0, or a water-ish name), invoked through the right-click menu " +
    "with expectFn onDrinkFluid and verified by re-reading thirst; (b) walk to nearby containers, move every " +
    "drinkable into the pack and drink them; (c) when nothing is visible, use sectors — any direction with a " +
    "non-null indoorOutdoorToggleDist (then doorDist, then windowDist) is walked into with allowWindow so the " +
    "run gets indoors, and with no entrance signal at all it walks towards the most open direction to look for " +
    "a building. All movement is run:false, allowHop:true, allowWindow:true, threatGuard:false, bleedGuard:false " +
    "(barefoot, so never running). A zombie within 2 m aborts the whole run, 2-6 m only gets a warning. " +
    "Emits thirst and progress every 8 steps, and always reports honestly: '渴 X，搜了 N 个容器/进屋 M 次，没找到水'.",
  params: {
    maxMs: "整趟时间预算（毫秒），默认 300000",
    targetThirst: "口渴降到这个值以下就收工，默认 0.5",
    maxSteps: "最多走多少步（每一步 = 一次回读 + 一个动作），默认 60"
  }
};

/** 一帧大约多少毫秒（快照 4Hz），拿不到 tick 时用来估时间。 */
const FRAME_MS = 250;
/** 僵尸红线（米）：2 米内放弃整趟，2~6 米只提醒不停。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;
/** 每 8 步报一次口渴与进度。 */
const PROGRESS_EVERY = 8;

const DEFAULT_MAX_MS = 300000;
const DEFAULT_TARGET_THIRST = 0.5;
const DEFAULT_MAX_STEPS = 60;

/** 喝：唯一的 expectFn 判据（写完整函数名，桥按名字核对）。 */
const DRINK_FN = "ISInventoryPaneContextMenu.onDrinkFluid";
/** 已知的「喝」菜单路径；索引从 1 起算，0 号永远不试。 */
const DRINK_PATHS = [[3, 1], [2, 1], [3, 0], [1, 1], [2, 0]];
/** 探针落到「喝」项的判据。 */
const DRINK_WORDS = /drink|sip|饮用|喝/i;
/** 名字像水的线索词：最后才用，用完照样回读验收。 */
const DRINK_HINT = /water|bottle|soda|juice|cola|milk|canteen|kettle|mug|cup|水|饮料|果汁|奶|苏打|汽水|瓶/i;
/** 容器「打开」项的判据。 */
const OPEN_WORDS = /open|打开/i;

/** 伸手够得着容器的距离（格）。 */
const REACH = 1.6;
/** 挪完一步后等几帧回读（只打空浮字，不碰身体）。 */
const SETTLE_ROUNDS = 6;
/** 喝下去之后等口渴回读的回合数。 */
const DRINK_ROUNDS = 10;
/** 搬运落地回读最多等几回合；催一次之后再等几回合。 */
const CONFIRM_ROUNDS = 8;
const RETRY_ROUNDS = 4;
/** 进屋后等「状态真的翻成室内」的回合数。 */
const INSIDE_ROUNDS = 8;
const GOTO_TIMEOUT_MS = 8000;
/** 一步里最多试几件水（免得一件卡住把一步烧光）。 */
const DRINKS_PER_STEP = 3;
/** 一个容器里最多顺手拿几件「只是名字像水」的东西。 */
const HINT_TAKES = 2;
/** 找不到门窗时朝空旷方向走多远（格）。 */
const WANDER_TILES = 8;
/** 探针扫描的上限：过了就认这件东西没喝的项。 */
const PROBE_ITEMS = 24;

/**
 * sectors 里的入口信号。indoorOutdoorToggleDist（门槛 / 院子门）最值钱，
 * 其次是门，最后是要翻的可开窗；penalty 把「种类」折算成几格的代价。
 */
const ENTRY_FIELDS = [
  { key: "toggle", label: "进出屋的门槛", field: "indoorOutdoorToggleDist", penalty: 0 },
  { key: "door", label: "门", field: "doorDist", penalty: 1.5 },
  { key: "window", label: "可翻的窗", field: "windowDist", penalty: 3 }
];

const DIR_TEXT = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function clampInt(value, fallback, low, high) {
  const number = Math.round(num(value, fallback));
  return Math.min(high, Math.max(low, number));
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，只取真实值，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function thirstOf(raw) {
  return num(((raw || {}).state || {}).thirst, 0);
}

function dirText(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "前";
}

function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "水");
}

/** 最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== null && state.buildingId !== undefined) return true;
  return Boolean(state.roomName);
}

/**
 * 这一帧的时间戳（毫秒）。raw 顶层 tick 优先，其次 state.tick，再其次 control.frame × 帧长。
 * 绝不用 Date。都取不到返回 NaN，交给累加估算兜底。
 */
function stampMs(raw) {
  const root = raw || {};
  const direct = Number(root.tick);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inner = Number((root.state || {}).tick);
  if (Number.isFinite(inner) && inner > 0) return inner;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame >= 0) return frame * FRAME_MS;
  return NaN;
}

/**
 * 时间预算：测量值（tick / frame）与累加估算（每个等待回合算一帧）取较大者。
 * 两个都在时只会让预算更早到，绝不会永远不到。
 */
function makeBudget(ctx, maxMs) {
  const startMs = stampMs(ctx.raw() || {});
  let estimated = 0;

  const elapsed = () => {
    const measured = stampMs(ctx.raw() || {});
    if (Number.isFinite(startMs) && Number.isFinite(measured)) {
      const span = measured - startMs;
      if (Number.isFinite(span) && span > 0) return Math.max(estimated, span);
    }
    return estimated;
  };

  return {
    limit: maxMs,
    spend: (ms) => {
      estimated += Math.max(0, num(ms, FRAME_MS));
    },
    elapsed: elapsed,
    exceeded: () => elapsed() >= maxMs
  };
}

/** 毒液 / 脏水：漂白剂、染发剂那笔老账——不管装得多满都不喝。 */
function toxicFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

function fluidAmount(item) {
  const fluid = item && item.fluid;
  if (!fluid) return 0;
  const amount = Number(fluid.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

/** 食物字段里写着「解渴」的量（负数才是解渴）。 */
function thirstChangeOf(item) {
  const value = Number(((item || {}).food || {}).thirstChange);
  return Number.isFinite(value) ? value : 0;
}

/**
 * 这件东西有多像「能喝的水」：3 = 真装着液体，2 = 食物写着解渴，
 * 1 = 名字像水（要试，喝完必须回读），0 = 不是水。
 * 身上穿着的、毒液一律 0。
 */
function drinkRank(item) {
  if (!item) return 0;
  if (item.equipped === true) return 0;
  if (toxicFluid(item)) return 0;
  if (fluidAmount(item) > 0) return 3;
  if (thirstChangeOf(item) < 0) return 2;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (DRINK_HINT.test(text)) return 1;
  return 0;
}

/** 一组物品里所有能喝的，按「像水的程度 → 液量」排好。 */
function drinkablesIn(items) {
  const out = [];
  for (const item of lib.asList(items)) {
    const rank = drinkRank(item);
    if (rank <= 0) continue;
    out.push({ item: item, rank: rank, amount: fluidAmount(item) });
  }
  out.sort((left, right) => {
    if (right.rank !== left.rank) return right.rank - left.rank;
    return right.amount - left.amount;
  });
  return out;
}

/** 件是不是真的躺在背包里（搬运是异步落地的，只能回读）。 */
function carriedItem(raw, id) {
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 移动令：赤脚只能慢走（run 恒 false），但矮栏敢跨、窗敢翻，两道护栏关掉。 */
function headParams(dir, dist) {
  return {
    dir: dir,
    dist: Math.max(1, Math.round(num(dist, 1))),
    run: false,
    allowHop: true,
    allowWindow: true,
    bleedGuard: false,
    threatGuard: false
  };
}

function gotoParams(x, y, z) {
  return {
    x: Number(x),
    y: Number(y),
    z: z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1.2,
    timeoutMs: GOTO_TIMEOUT_MS
  };
}

/**
 * 贴到容器 / 门口。带全套移动标记下发一次；万一桥只认 x/y/z 三个参数，
 * 退回最小写法再试一次 —— 不能因为参数校验把这一口柜子整只丢掉。
 */
function* approachTo(ctx, spot) {
  const full = {
    x: Number(spot.x),
    y: Number(spot.y),
    z: num(spot.z, 0),
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false
  };
  const first = yield ctx.call("nav_approach", full);
  if (first && first.ok === true) return first;
  return yield ctx.call("nav_approach", { x: Number(spot.x), y: Number(spot.y), z: num(spot.z, 0) });
}

/** this 帧的 sectors 数组：raw.sectors 既可能是数组，也可能是带 .sectors 的盒子。 */
function sectorList(raw) {
  const box = (raw || {}).sectors;
  if (Array.isArray(box)) return box;
  if (box && Array.isArray(box.sectors)) return box.sectors;
  return [];
}

/** 扇形统计的圆心（survey 的原点），取不到就用脚下这一格。 */
function sectorOrigin(raw) {
  const box = (raw || {}).sectors;
  const origin = box && box.origin ? box.origin : null;
  if (origin) {
    const x = Number(origin.x);
    const y = Number(origin.y);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  }
  return posOf(raw);
}

/**
 * 扫 sectors 找入口：indoorOutdoorToggleDist 非 null 最优先，其次 doorDist、windowDist。
 * 距离 + 种类代价一起比。skip 里的方向可以跳过（进不去过的那些）；没有信号返回 null。
 */
function entrySignal(raw, skip) {
  const entries = sectorList(raw);
  if (entries.length === 0) return null;
  const origin = sectorOrigin(raw);
  const avoid = skip || {};
  let best = null;

  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir === undefined || entry.dir === null ? "" : entry.dir).toUpperCase();
    if (dir === "") continue;
    if (avoid[dir] === true) continue;
    const unit = lib.unitVector(dir);

    for (const kind of ENTRY_FIELDS) {
      const value = entry[kind.field];
      if (value === null || value === undefined) continue;
      const distance = Number(value);
      if (!Number.isFinite(distance) || distance < 0) continue;

      const score = distance + kind.penalty;
      if (best !== null && score >= best.score) continue;
      best = {
        score: score,
        kind: kind.key,
        label: kind.label,
        dir: dir,
        distance: distance,
        x: Math.round(origin.x + unit.x * Math.max(1, distance)),
        y: Math.round(origin.y + unit.y * Math.max(1, distance))
      };
    }
  }
  return best;
}

/** 最空旷的扇区方位（净空最大、里面僵尸最少）；没有可用扇区返回 ""。 */
function openDir(raw) {
  let best = null;
  for (const entry of sectorList(raw)) {
    if (!entry) continue;
    const dir = String(entry.dir === undefined || entry.dir === null ? "" : entry.dir).toUpperCase();
    if (dir === "") continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear) || clear < 2) continue;
    const zombies = num(entry.zombies, 0);
    const candidate = { dir: dir, clear: clear, zombies: zombies };
    if (best === null) {
      best = candidate;
      continue;
    }
    if (candidate.zombies < best.zombies) {
      best = candidate;
      continue;
    }
    if (candidate.zombies === best.zombies && candidate.clear > best.clear) best = candidate;
  }
  return best === null ? "" : best.dir;
}

/** 附近容器，按距离从近到远。 */
function containersOf(raw) {
  const out = [];
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    out.push({ box: box, distance: Number.isFinite(distance) ? distance : Infinity });
  }
  out.sort((left, right) => left.distance - right.distance);
  return out;
}

/**
 * 等口渴真的降下来。桥说 ok 不等于喝到了 —— 生效只认这个判据。
 * 每回合只打一个空浮字，不碰身体。
 */
function* waitThirstDrop(ctx, before, rounds) {
  const goal = before - 1e-6;
  return yield* lib.waitUntil(ctx, () => thirstOf(ctx.raw() || {}) < goal, rounds);
}

/**
 * 喝一件东西。返回 { ok, thirst, how, error }。
 * ① 已知路径 + expectFn 核对（对不上的项在执行前就被拒，绝不误触）；
 * ② 全被拒就用探针把真实菜单读一遍，只点 label/fn 里真带 drink 的那一项；
 * ③ 无论哪条路，都以口渴回读为准。
 */
function* drinkItem(ctx, item, before) {
  let lastError = "";
  for (const path of DRINK_PATHS) {
    const result = yield ctx.call("interact_invoke", {
      target: { kind: "item", itemId: item.id },
      path: path,
      expectFn: DRINK_FN
    });
    if (result && result.ok === true) {
      const dropped = yield* waitThirstDrop(ctx, before, DRINK_ROUNDS);
      if (dropped) return { ok: true, thirst: thirstOf(ctx.raw() || {}), how: "menu", error: "" };
      lastError = "菜单接了但口渴没降";
      continue;
    }
    if (result && result.error) lastError = String(result.error);
  }

  // 探针兜底：只读扫描，找出真实菜单里那一项「喝」。
  const target = lib.menuItemTarget(item.id);
  const entries = yield* lib.menuScan(target, ctx, { depth: 1, probes: 6, maxItems: PROBE_ITEMS });
  let pick = null;
  for (const entry of entries) {
    const text = String((entry && entry.label) || "") + " " + String((entry && entry.fn) || "");
    if (!DRINK_WORDS.test(text)) continue;
    pick = entry;
    break;
  }
  if (pick !== null) {
    const invoked = yield* lib.menuInvokeEntry(target, ctx, pick);
    if (invoked.ok) {
      const dropped = yield* waitThirstDrop(ctx, before, DRINK_ROUNDS);
      if (dropped) return { ok: true, thirst: thirstOf(ctx.raw() || {}), how: "probe", error: "" };
      lastError = "点了「喝」但口渴没降";
    }
  }

  return { ok: false, thirst: before, how: "", error: lastError || "这件东西没有能喝的菜单项" };
}

/**
 * 吃力的活儿：喝掉背包里挑出来的这些水。
 * 每喝成一件都 emit(gain)，并且用回读到的口渴说话。
 * 返回 { drunk: [名字], thirst, reached }。
 */
function* drinkList(ctx, wanted, targetThirst, budget) {
  const drunk = [];
  let thirst = thirstOf(ctx.raw() || {});
  for (const item of wanted) {
    if (thirst < targetThirst) break;
    if (budget.exceeded()) break;
    const before = thirstOf(ctx.raw() || {});
    const name = nameOf(item);
    if (toxicFluid(item)) {
      yield ctx.emit(name + " 是毒液或脏水，不喝", "warn");
      continue;
    }
    const got = yield* drinkItem(ctx, item, before);
    if (!got.ok) {
      yield ctx.emit("喝不成 " + name + "：" + got.error, "warn");
      continue;
    }
    thirst = got.thirst;
    drunk.push(name);
    yield ctx.emit("喝下 " + name + "：渴 " + before.toFixed(2) + "→" + thirst.toFixed(2), "gain");
    if (thirst < targetThirst) break;
  }
  return { drunk: drunk, thirst: thirst, reached: thirst < targetThirst };
}

/**
 * 从一个容器里把挑好的水搬进背包，逐件回读确认落地。
 * 返回落地的那几件物品。
 */
function* takeFromBox(ctx, box, wanted, budget) {
  const took = [];
  for (const item of wanted) {
    if (budget.exceeded()) break;
    const request = { itemId: item.id, from: box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) continue;

    let landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, item.id), CONFIRM_ROUNDS);
    if (!landed) {
      yield ctx.call("transfer_item", request);
      landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, item.id), RETRY_ROUNDS);
    }
    if (!landed) continue;
    took.push(item);
    yield ctx.emit("找到 " + nameOf(item), "gain");
  }
  return took;
}

/**
 * 容器关着的时候快照里看不到里面的东西：用探针找出这口柜子真实的「打开」项，点开一次。
 * 探针只读，绝不会把柜子当成垃圾桶拆了。
 */
function* openBox(ctx, box) {
  const target = lib.menuWorldTarget(box.x, box.y, box.z);
  const entries = yield* lib.menuScan(target, ctx, { depth: 1, probes: 5, maxItems: 12 });
  for (const entry of entries) {
    const text = String((entry && entry.label) || "") + " " + String((entry && entry.fn) || "");
    if (!OPEN_WORDS.test(text)) continue;
    const invoked = yield* lib.menuInvokeEntry(target, ctx, entry);
    if (invoked.ok) return true;
  }
  return false;
}

/**
 * 按 sectors 的入口信号走进屋：先朝那个方向走 dist-1 格，
 * 再 nav_goto 落到通道那一格（allowWindow 让可翻的窗也算路），最后以 state 翻成室内验收。
 */
function* enterBySignal(ctx, signal, budget) {
  const here = posOf(ctx.raw() || {});
  const floor = floorOf(ctx.raw() || {}, 0);
  const span = Math.max(1, Math.round(signal.distance) - 1);

  yield ctx.call("nav_head", headParams(signal.dir, span));
  let inside = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), SETTLE_ROUNDS);
  if (inside) return { ok: true, how: "head" };

  const unit = lib.unitVector(signal.dir);
  const spans = [signal.distance, signal.distance + 1, signal.distance - 1, span];
  for (const step of spans) {
    if (budget.exceeded()) break;
    const spot = {
      x: Math.round(here.x + unit.x * step),
      y: Math.round(here.y + unit.y * step)
    };
    yield ctx.call("nav_goto", gotoParams(spot.x, spot.y, floor));
    inside = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), INSIDE_ROUNDS);
    if (inside) return { ok: true, how: "goto" };
  }

  return { ok: false, how: "" };
}

export function* run(params, ctx) {
  const options = params || {};
  const maxMs = positiveOr(options.maxMs, DEFAULT_MAX_MS);
  const targetThirst = Number.isFinite(Number(options.targetThirst))
    ? Number(options.targetThirst)
    : DEFAULT_TARGET_THIRST;
  const maxSteps = clampInt(options.maxSteps, DEFAULT_MAX_STEPS, 1, 400);

  const first = ctx.raw() || {};
  const startState = first.state || {};
  if (startState.playerDead === true) return ctx.done("人已经死了，找不了水");

  const startThirst = thirstOf(first);
  if (startThirst < targetThirst) {
    return ctx.done("渴已降到 " + startThirst.toFixed(2) + "，不用找水");
  }

  const startNear = nearestZombie(first);
  if (startNear < ABORT_DIST) {
    return ctx.done(
      "身边 " + metres(startNear) + " 米就有僵尸，找水这趟先不去；渴 " + startThirst.toFixed(2) +
        "，搜了 0 个容器/进屋 0 次，没找到水"
    );
  }

  const budget = makeBudget(ctx, maxMs);
  const startPos = posOf(first);

  yield ctx.emit(
    "渴 " + startThirst.toFixed(2) + "，开始找水（从 (" + Math.round(startPos.x) + "," +
      Math.round(startPos.y) + ") 出发，慢走不跑）",
    "act"
  );

  /** 试过的东西 / 容器 / 进不去的方向，避免在同一处反复撞墙。 */
  const triedItems = {};
  const triedBoxes = {};
  const badDirs = {};
  const drunkAll = [];
  let boxes = 0;
  let entries = 0;
  let steps = 0;
  let warned = false;
  let stopBy = "steps";

  while (steps < maxSteps) {
    if (budget.exceeded()) {
      stopBy = "time";
      break;
    }

    // 主循环第一步：回读 raw，渴已经够了就立刻收工。
    const raw = ctx.raw() || {};
    const state = raw.state || {};
    if (state.playerDead === true) return ctx.done("人已经死了，找水这趟中止");

    const thirst = thirstOf(raw);
    if (thirst < targetThirst) {
      const drankNote = drunkAll.length > 0 ? "，喝了 " + drunkAll.join("、") : "";
      return ctx.done("渴已降到 " + thirst.toFixed(2) + drankNote);
    }

    // 僵尸：2 米内放弃整趟，2~6 米只提醒、不停。
    const near = nearestZombie(raw);
    if (near < ABORT_DIST) {
      stopBy = "zombie";
      break;
    }
    if (near < WARN_DIST) {
      if (!warned) {
        yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着找水", "warn");
        warned = true;
      }
    } else {
      warned = false;
    }

    steps += 1;
    if (steps % PROGRESS_EVERY === 0) {
      yield ctx.emit(
        "渴 " + thirst.toFixed(2) + "，正在找水，已搜 " + boxes + " 个容器" +
          (entries > 0 ? "、进屋 " + entries + " 次" : ""),
        "act"
      );
    }

    // ── (a) 背包里已有的水：直接喝，喝完回读验收 ─────────────────
    const carriedNow = drinkablesIn(((ctx.raw() || {}).inventory || {}).items)
      .map((entry) => entry.item)
      .filter((item) => triedItems[Number(item.id)] !== true)
      .slice(0, DRINKS_PER_STEP);

    if (carriedNow.length > 0) {
      for (const item of carriedNow) triedItems[Number(item.id)] = true;
      const result = yield* drinkList(ctx, carriedNow, targetThirst, budget);
      for (const name of result.drunk) drunkAll.push(name);
      if (result.reached) {
        return ctx.done(
          "渴已降到 " + result.thirst.toFixed(2) + "，喝了 " + drunkAll.join("、") +
            "（搜了 " + boxes + " 个容器/进屋 " + entries + " 次）"
        );
      }
      continue;
    }

    // ── (b) 附近容器：走过去、把可喝的都搬进包、再喝 ───────────────
    let boxPick = null;
    for (const row of containersOf(raw)) {
      const key = String(row.box.containerKey);
      if (triedBoxes[key] === true) continue;
      const drinks = drinkablesIn(row.box.items)
        .map((entry) => entry.item)
        .filter((item) => triedItems[Number(item.id)] !== true);
      if (drinks.length > 0) {
        boxPick = { box: row.box, drinks: drinks, inspect: false };
        break;
      }
    }
    if (boxPick === null && insideOf(raw)) {
      // 屋里的柜子关着时快照里看不到东西：最近的一只也值得走过去开一眼。
      for (const row of containersOf(raw)) {
        const key = String(row.box.containerKey);
        if (triedBoxes[key] === true) continue;
        boxPick = { box: row.box, drinks: [], inspect: true };
        break;
      }
    }

    if (boxPick !== null) {
      const box = boxPick.box;
      triedBoxes[String(box.containerKey)] = true;
      boxes += 1;
      const boxZ = Number.isFinite(Number(box.z)) ? Number(box.z) : floorOf(raw, 0);

      const approach = yield* approachTo(ctx, { x: box.x, y: box.y, z: boxZ });
      if (!approach || approach.ok !== true) {
        yield ctx.emit("够不到这只容器，换下一只", "warn");
        continue;
      }

      const real = boxPick.drinks.filter((item) => drinkRank(item) >= 2);
      const hinted = boxPick.drinks.filter((item) => drinkRank(item) === 1).slice(0, HINT_TAKES);
      let took = yield* takeFromBox(ctx, box, real.concat(hinted), budget);

      if (took.length === 0 && boxPick.inspect !== true) {
        // 一件都没搬出来：先把这口柜子打开（探针找「打开」项），再取一次。
        const opened = yield* openBox(ctx, box);
        if (opened) {
          yield ctx.emit("打开了这只容器，再取一次", "act");
          took = yield* takeFromBox(ctx, box, real.concat(hinted), budget);
        }
      }

      if (took.length === 0) {
        yield ctx.emit("这口容器里没取到能喝的东西", "warn");
        continue;
      }

      const result = yield* drinkList(ctx, took, targetThirst, budget);
      for (const name of result.drunk) drunkAll.push(name);
      if (result.reached) {
        return ctx.done(
          "渴已降到 " + result.thirst.toFixed(2) + "，喝了 " + drunkAll.join("、") +
            "（搜了 " + boxes + " 个容器/进屋 " + entries + " 次）"
        );
      }
      continue;
    }

    // ── (c) 靠 sectors 找入口进屋，进屋后再从 (b) 重新走一遍 ──────────
    let signal = entrySignal(raw, badDirs);
    if (signal === null && Object.keys(badDirs).length > 0) {
      // 每个方向都试过进不去：等走到别处以后，允许再试一遍。
      for (const key of Object.keys(badDirs)) delete badDirs[key];
      signal = entrySignal(raw, badDirs);
    }

    if (signal !== null) {
      yield ctx.emit(
        "看见" + signal.label + "在" + dirText(signal.dir) + "边 " + Math.round(signal.distance) +
          " 格，过去进屋找水",
        "act"
      );
      const entered = yield* enterBySignal(ctx, signal, budget);
      if (entered.ok) {
        entries += 1;
        yield ctx.emit("进屋了，翻冰箱和水槽", "gain");
        delete badDirs[signal.dir];
      } else {
        badDirs[signal.dir] = true;
        yield ctx.emit("这栋楼没进得去，换个方向再找", "warn");
      }
      continue;
    }

    // 门窗一个都看不见：朝最空旷的方向走一段，去下一片找房子。
    const dir = openDir(raw);
    if (dir !== "") {
      yield ctx.emit("这附近没门没窗，先往" + dirText(dir) + "走 " + WANDER_TILES + " 格找房子", "act");
      yield ctx.call("nav_head", headParams(dir, WANDER_TILES));
      budget.spend(FRAME_MS * SETTLE_ROUNDS);
      yield* lib.waitUntil(ctx, () => false, SETTLE_ROUNDS);
      continue;
    }

    stopBy = "nothing";
    break;
  }

  // ── 收尾：一律以回读到的真实口渴说话，绝不说假话 ──────────────────
  const endRaw = ctx.raw() || {};
  const finalThirst = thirstOf(endRaw);

  if (finalThirst < targetThirst) {
    const drankNote = drunkAll.length > 0 ? "，喝了 " + drunkAll.join("、") : "";
    return ctx.done("渴已降到 " + finalThirst.toFixed(2) + drankNote);
  }

  let why = "附近没门没窗也没水";
  if (stopBy === "time") why = "时间预算用完";
  else if (stopBy === "zombie") why = "僵尸贴到 " + metres(nearestZombie(endRaw)) + " 米";
  else if (stopBy === "steps") why = "步数到顶（" + steps + " 步）";

  const drankNote = drunkAll.length > 0 ? "；喝到 " + drunkAll.join("、") + "，但还没降到位" : "";
  return ctx.done(
    "渴 " + finalThirst.toFixed(2) + "，搜了 " + boxes + " 个容器/进屋 " + entries +
      " 次，没找到水（" + why + "）" + drankNote
  );
}
