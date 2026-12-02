/**
 * 进屋关门：把「一趟搜完一栋楼」这条路真正打通。
 *
 * ── 为什么非要有这一步 ──────────────────────────────────────────
 * 这一代活了 49 分钟、击杀 0，最后食 0 水 0、空手被咬死。
 * 复盘下来不是逃跑参数不够细，而是整场**没有成功进过一栋楼**：
 * 露天搜刮每走两站就被游荡僵尸顶掉航点，一趟永远搜不完，
 * 于是水、食物、绷带、武器一件都没拿到，tactics 也就只能一直空手逃。
 * 只有进屋、把门带上，才有一段没有视线、没有推进的完整时间。
 *
 * ── 为什么优先级表必须在函数里取 ────────────────────────────────
 * 上一版在模块顶层写 `const TIER_RANK = lib.loot.TIER_RANK`，
 * 加载那一刻 lib.loot 还没就位，整份模块直接门禁失败、根本没落地。
 * 现在照 reflex/tactics.js 读 lib.flee 的写法：在函数里 `lib.loot && lib.loot.TIER_RANK`，
 * 取不到就用本地同一套数值（医疗 5 > 水 4 > 工具 3 > 食物 2 > 容器 1）。
 *
 * ── 这一版修的账：拿身体去撞锁着的门 ─────────────────────────────
 * 现场铁证：building 16 南侧四扇门 locked:true、barricaded:false。
 * 上一版把它们当候选，挨个 nav_approach 走过去、door_toggle(unlock)、door_toggle(open)，
 * recentActions 里 seq27/28/30/32 连续四条 ISLockDoor outcome 全是 cancelled ——
 * 没有匹配的钥匙，游戏连动作都不肯做完。四扇门、四趟步法、四条废动作。
 * 而这一代唯一成功进去的 building 18，那扇门是 locked:false。
 * 判据整体在 lib/doors.js（全仓唯一一份）。
 *
 * ── 这一版修的账：进屋换了尺子，逃跑还留着旧尺子 ─────────────────
 * 进屋那一段已经改用 lib/doors.pickEntries，可「屋里有僵尸就翻窗走」的 climbOut
 * 还留着自己写的筛法：不看 locked、也不看 lib/doors 的判词，一扇窗不行就挪到下一扇，
 * 最后还拿 entry.x / entry.y 硬走。这一代 livingroom（building 18）现场就是六处出入口里
 * 两扇窗能翻（window:2152,6086 / window:2155,6093）、三扇门 locked:true 且身上没有对得上的钥匙 ——
 * 逃跑这条路照样会去撞那三扇门。
 * 现在的规矩（运行期判据只有一处：lib/doors）：
 *   · 窗一律 climb_window(objectKey)，门一律 door_toggle，挑谁走由 pickEntries / entryVerdict 说；
 *   · 判 locked 的门一步都不走、一条 unlock 都不发；unlock 只在判词是 key 时才允许发一次；
 *   · 被钉死 / 锁着没钥匙 / 够不到，收尾用 lib/doors.failureText 如实说清是哪一种——
 *     前者等撬棍，后者换楼，处置完全不同。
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
    "Enter the nearest building through a door (or climb a window), shut the door behind you, " +
    "then loot its containers by priority — medical, water, tool, food, container — equipping " +
    "any weapon at once and climbing out a window if a zombie gets inside. Every door or window, " +
    "going in or bailing out, is chosen by lib/doors (pickEntries / entryVerdict): barricaded " +
    "entries and doors locked without a matching carried key are skipped outright and never " +
    "unlocked, windows are climbed with climb_window and doors toggled with door_toggle, and the " +
    "final report separates barricaded entries, locked-without-key entries and unreachable ones.",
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
/** 逃跑时一次挑几个候选（窗优先，给宽一点，免得被门挤掉）。 */
const ESCAPE_CANDIDATES = 8;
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
const FALLBACK_TIER_LABEL = {
  medical: "医疗",
  water: "水",
  tool: "工具",
  food: "食物",
  container: "容器"
};
const FALLBACK_TIER_ORDER = ["medical", "water", "tool", "food", "container"];

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/**
 * 门窗判据（lib/doors.js）的唯一入口。
 * 优先命名空间 lib.doors，取不到就退回扁平的 lib 本身 ——
 * 导出都在同一个 lib 对象上，两条路给的是同一套函数。
 */
function doorsOf() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.pickEntries === "function") return shared;
  return lib;
}

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  const shared = doorsOf();
  if (shared && typeof shared.kindOf === "function") return shared.kindOf(row);
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/**
 * 这一扇门 / 窗值不值得走过去试 —— 判据只在 lib/doors.entryVerdict 这一处。
 * 判 locked 的门（锁着、身上没有对得上的钥匙）在这里就出局：一步都不走、一条 unlock 都不发。
 * 连判据都取不到时按最保守的口径办：认不出的一律不去。
 */
function verdictOf(raw, row, options) {
  const shared = doorsOf();
  if (shared && typeof shared.entryVerdict === "function") {
    const verdict = shared.entryVerdict(raw, row, options);
    if (verdict && typeof verdict === "object") return verdict;
  }
  return { ok: false, reason: "other" };
}

/** 失败种类的短标签；取不到 lib.doors 时用同一套中文。 */
function failLabel(reason) {
  const shared = doorsOf();
  const table = shared && shared.FAIL_LABEL;
  if (table && typeof table === "object" && typeof table[String(reason)] === "string") {
    return table[String(reason)];
  }
  const local = {
    barricade: "门窗全被钉死",
    locked: "门锁着没钥匙",
    unreachable: "够不到",
    blocked: "打不开",
    far: "离得太远",
    other: "认不出入口"
  };
  return local[String(reason)] || "进不去";
}

/** 「门锁着没钥匙 4 扇，门窗全被钉死 2 处」这种一句话；一条都没命中返回空串。 */
function failureText(votes) {
  const shared = doorsOf();
  if (shared && typeof shared.countReasons === "function" && typeof shared.failureText === "function") {
    return String(shared.failureText(shared.countReasons(votes)) || "");
  }
  const counts = {};
  const order = ["barricade", "locked", "unreachable", "blocked", "far", "other"];
  for (const key of Object.keys(votes || {})) {
    const reason = String(votes[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
  }
  const parts = [];
  for (const reason of order) {
    if (num(counts[reason], 0) > 0) parts.push(failLabel(reason) + " " + num(counts[reason], 0));
  }
  return parts.join("，");
}

/** 记一条入口的失败原因：「离得太远」不许盖掉走近之后才判出来的实质判词。 */
function mergeVerdict(votes, objectKey, reason) {
  const key = String(objectKey === null || objectKey === undefined ? "" : objectKey);
  if (key === "") return votes;
  const next = String(reason || "other");
  const have = votes[key];
  if (have === undefined || have === "far" || next !== "far") votes[key] = next;
  return votes;
}

/**
 * 候选入口：交给 lib/doors.pickEntries 裁 —— 被钉死的、锁着又没对应钥匙的、别的楼层的、
 * 太远的全部在筛选阶段就出局，这里拿到的每一个都值得走一趟。
 * 返回 { list, rejected }。
 */
function pickEntries(raw, maxDist, floor) {
  const shared = doorsOf();
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw, { maxDist: maxDist, z: floor, limit: MAX_CANDIDATES })
    : null;
  return {
    list: lib.asList(picked && picked.list),
    rejected: lib.asList(picked && picked.rejected)
  };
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
  if (item.bag && (num(item.bag.capacity, 0) > 0 || num(item.bag.weightReduction, 0) > 0)) {
    return "container";
  }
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
  if (shared && typeof shared.fitsNow === "function") {
    return shared.fitsNow(entry, carried, budget, maxWeight);
  }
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

/** 快照里这一扇门 / 窗的当前状态；找不到就返回 null（门可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/** 这扇门现在还开着吗（桥说 ok 不等于门真的开了）。 */
function doorOpen(raw, objectKey) {
  const row = doorRow(raw, objectKey);
  return row ? row.open === true : false;
}

/** 手上握着的就是这件吗（装备是异步的，一帧之内看不到结果很正常）。 */
function heldMatches(raw, itemId, name) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (held.id !== undefined && held.id !== null) return Number(held.id) === Number(itemId);
  return Boolean(name) && String(held.name || "") === String(name);
}

/**
 * 进屋：门就开门再走进 insideSquare；窗就翻过去。
 * 返回 { ok:true, row } 或 { ok:false, reason }，reason 直接来自 lib/doors 的分类
 * （barricade / locked / unreachable / blocked），收尾报告照这个分类说话。
 *
 * 走到门口之后一律用 lib/doors.entryVerdict 再核一次：这几帧里门可能刚被关上锁上；
 * 判 locked 一步都不多走，unlock 只在判词是 key（真握着对得上的钥匙）时才发一次。
 */
function* enter(ctx, row) {
  const raw0 = ctx.raw() || {};
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : num((raw0.state || {}).z, 0);
  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) return { ok: false, reason: "unreachable" };

  // 走动这几帧里门的状态可能变了（被人关上、刚被钉死），一律以最新快照 + 同一份判据为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  const verdict = verdictOf(ctx.raw() || {}, live, { z: z });
  if (verdict.ok !== true) return { ok: false, reason: String(verdict.reason || "other") };

  const kind = kindOf(live) || kindOf(row);
  if (kind === "window") {
    let climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    if (!climb || climb.ok !== true) {
      // 关着 / 卡住的窗：先打开再翻一次。
      yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    }
    if (!climb || climb.ok !== true) return { ok: false, reason: "blocked" };
  } else {
    // 只有判词是 key —— 手上真有对得上的钥匙 —— 才允许发这一次 unlock。
    if (live.locked === true && verdict.reason === "key") {
      const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
      if (!unlocked || unlocked.ok !== true) return { ok: false, reason: "locked" };
      const after = doorRow(ctx.raw() || {}, live.objectKey);
      if (after && after.locked === true) return { ok: false, reason: "locked" };
    }
    if (live.open !== true) {
      const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      if (!opened || opened.ok !== true) return { ok: false, reason: "blocked" };
    }
    const square = live.insideSquare || row.insideSquare;
    if (square) {
      const walked = yield ctx.call("nav_goto", {
        x: Number(square.x),
        y: Number(square.y),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
        run: false,
        arrivalRadius: 1
      });
      if (!walked || walked.ok !== true) return { ok: false, reason: "unreachable" };
    }
  }

  // 验收：状态真的翻成室内才算进屋了。门开了却没迈进去，算「够不到」。
  const inNow = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
  if (inNow) return { ok: true, row: live };
  return { ok: false, reason: "unreachable" };
}

/** 进门后把身后的门带上；窗不算，不用关。 */
function* shutBehind(ctx, row) {
  if (!row) return false;
  if (kindOf(row) !== "door") return false;
  if (doorOpen(ctx.raw() || {}, row.objectKey) !== true) return false;
  const closed = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "close" });
  if (!closed || closed.ok !== true) return false;
  yield ctx.emit("回身把门带上", "act");
  return true;
}

/**
 * 有东西进屋了就翻窗走；一扇不行试下一扇。不硬拼。
 *
 * 候选和判词全部来自 lib/doors：被钉死的、翻不过去的、锁着又没钥匙的门
 * 在筛选阶段就出局，所以这里不会再去撞锁着的门。
 * 窗走 climb_window(objectKey)，门走 door_toggle；每一步出局的原因记进 votes，
 * 交给调用方用 lib/doors.failureText 如实报「门锁着没钥匙」还是「门窗全被钉死」。
 * 返回 { ok, how, votes, notes }。
 */
function* climbOut(ctx) {
  const raw0 = ctx.raw() || {};
  const floor = num((raw0.state || {}).z, 0);
  const shared = doorsOf();
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw0, { maxDist: ESCAPE_CANDIDATES, z: floor, limit: ESCAPE_CANDIDATES })
    : null;
  const votes = {};
  for (const one of lib.asList(picked && picked.rejected)) {
    if (!one) continue;
    mergeVerdict(votes, one.objectKey, one.reason);
  }

  const windows = [];
  const doors = [];
  for (const row of lib.asList(picked && picked.list)) {
    if (!row) continue;
    const distance = num(row.distance, Infinity);
    const kind = kindOf(row);
    if (kind === "window") windows.push({ row: row, distance: distance });
    else if (kind === "door") doors.push({ row: row, distance: distance });
  }
  windows.sort((left, right) => left.distance - right.distance);
  doors.sort((left, right) => left.distance - right.distance);

  for (const one of windows.concat(doors)) {
    const row = one.row;
    const kind = kindOf(row);
    const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floor;
    // 走到跟前再核一次：这几帧里窗可能刚被钉死、门可能刚被锁上。
    const verdict = verdictOf(ctx.raw() || {}, row, { z: floor });
    if (verdict.ok !== true) {
      mergeVerdict(votes, row.objectKey, verdict.reason);
      continue;
    }
    const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
    if (!approach || approach.ok !== true) {
      mergeVerdict(votes, row.objectKey, "unreachable");
      continue;
    }
    if (kind === "window") {
      let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      if (!climb || climb.ok !== true) {
        yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
        climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      }
      if (climb && climb.ok === true) return { ok: true, how: "window", votes: votes, notes: [] };
      mergeVerdict(votes, row.objectKey, "blocked");
      continue;
    }
    // 门：判词是 key 才允许解锁，其余一律只 door_toggle(open)。
    if (row.locked === true && verdict.reason === "key") {
      yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "unlock" });
    }
    const opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
    if (!opened || opened.ok !== true) {
      mergeVerdict(votes, row.objectKey, "blocked");
      continue;
    }
    yield ctx.call("nav_goto", {
      x: Number(row.x),
      y: Number(row.y),
      z: z,
      run: true,
      allowWindow: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1.2,
      timeoutMs: 8000
    });
    if (!insideOf(ctx.raw() || {})) return { ok: true, how: "door", votes: votes, notes: [] };
    mergeVerdict(votes, row.objectKey, "unreachable");
  }
  return { ok: false, how: "none", votes: votes, notes: [] };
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
    const picked = pickEntries(first, maxDist, num(start.z, 0));
    // 每个被筛掉的入口都记一条它的失败原因，收尾才能说清是哪一种进不去。
    const verdicts = {};
    for (const one of picked.rejected) {
      if (!one) continue;
      mergeVerdict(verdicts, one.objectKey, one.reason);
    }

    if (picked.list.length === 0) {
      const why = failureText(verdicts);
      const head = "附近 " + Math.round(maxDist) + " 格内没有能进的门窗";
      return ctx.done(why !== "" ? head + "：" + why : head);
    }

    for (const candidate of picked.list) {
      const near = nearestHostile(ctx.raw() || {});
      if (near < abortDist) {
        return ctx.done("走到门口时僵尸已经贴到 " + near.toFixed(1) + " 米，这趟不进了");
      }
      const result = yield* enter(ctx, candidate);
      if (result && result.ok === true) {
        entry = result.row || candidate;
        break;
      }
      const reason = String((result && result.reason) || "other");
      mergeVerdict(verdicts, candidate.objectKey, reason);
      const what = kindOf(candidate) === "window" ? "这扇窗" : "这扇门";
      yield ctx.emit(what + failLabel(reason) + "，换下一个", "warn");
    }
    if (entry === null) {
      const why = failureText(verdicts);
      return ctx.done(why !== "" ? "这栋楼进不去：" + why : "这栋楼一时找不到入口");
    }
    yield ctx.emit(kindOf(entry) === "window" ? "翻窗进屋" : "进屋了", "act");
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
  let fleeVotes = {};

  for (let round = 0; round < rounds && taken < maxTakes; round += 1) {
    const raw = ctx.raw() || {};
    const threat = nearestHostile(raw);
    if (threat < leaveDist) {
      yield ctx.emit("有东西进屋了（" + threat.toFixed(1) + " 米），翻窗走", "warn");
      const out = yield* climbOut(ctx);
      fleeVotes = (out && out.votes) || {};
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
      const boxZ = Number.isFinite(Number(choice.box.z))
        ? Number(choice.box.z)
        : num((raw.state || {}).z, 0);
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
    // 翻窗撤的时候顺便把门窗的状态说清：哪一扇能走、剩下的为什么走不了。
    const why = failureText(fleeVotes);
    const still = insideOf(ctx.raw() || {}) ? "还留在屋里" : "已经出来了";
    const tail = why !== "" ? "，剩下" + why : "";
    return ctx.done("屋里进了僵尸，翻窗撤了（" + still + "）" + tail + "，" + took + armedNote);
  }
  if (taken === 0) {
    return ctx.done(entry ? "进楼转了一圈，没找到能拿的东西" : "这间屋子没有能拿的东西");
  }
  return ctx.done("搜完这栋楼，" + took + armedNote + "，负重 " + carried.toFixed(1) + "/" + maxWeight);
}
