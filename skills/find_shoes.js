/**
 * Coroutine skill: 赤脚的时候去把鞋找来穿上。
 *
 * ── 为什么这条链路必须单独存在 ────────────────────────────────
 * 第 7 代不是被打死的：shoesCondition 全程 null，Foot_L / Foot_R 从 scratched 一路
 * 磨到 woundInfected，Foot_R 局部 health 0。赤脚走路、赤脚跑步，脚就没了。
 * 第 8 代开局又是 barefoot=true、shoesCondition=null —— 同一条死路。
 * 第 22 代把这条死路走完了全程：开局赤脚 100% 血 → 五百多格 → 两脚 health:0 +
 * woundInfected:true → 每回合掉 2~3% 血 → 背包里剩下的四角裤 / 袜带 / 皮带 /
 * 防汗带 / 手上旧绷带贴图**右键菜单里全都没有「撕开衣服」** → 7.7% 归零。
 * 也就是说：找鞋这件事的价值不在「脚疼」，而在「磨穿之前穿上，否则这一世就结束了」。
 *
 * ── 第 16 代现场：自己把自己关在第一栋楼里 ──────────────────────
 * 开局站在 livingroom / kitchen，这条技能的第一句话就是收工：
 *   「40 格内的 13 个容器和背包里都没有能穿的鞋；sectors 那边也没能进屋（起步就在室内）」。
 * 可那栋楼里真的没有鞋 —— 只有冰箱食物、锅具、抹布。第二栋楼就在街对面，人一步没挪。
 * 根因很硬：进屋那一段（enterIndoors）遇到「already_inside」就当成**整趟任务的目标已达成**，
 * 而主流程在进屋之后只重扫一次半径，扫不到就 ctx.done。于是「起步在室内」等于
 * 「永远只搜这一栋楼」。
 *
 * 这一版把方向反过来：**起步在室内不是终点，是起点**。
 *
 * ── 第 35 代（本次）：入场判据收进全仓那一把尺子 ────────────────
 * 现场实测（当前这一代）：`state.shoesCondition = 24`（鞋就在脚上），
 * 而 `state.barefoot` 这个键在 state 里**压根不存在**（不是 true，也不是 false）。
 * 本文件原来的入场判据写的是：
 *     if (before.known && before.condition !== null && before.condition > 0) return ctx.done(...)
 * 也就是「读不到鞋槽 → 判成没鞋 → 照跑一整趟」。这跟 lib/barefoot 的第 34 代口径
 * （缺数据按有鞋）正好相反，代价是一趟无意义的远征：降速、压 20 格、翻一堆柜子、
 * 最后还得在总结里给自己解释一遍为什么没找到鞋。
 * → 入场判据改成调用 `lib.barefootNow(raw)`（全仓唯一的赤脚判据）：
 *     ① 它说「不是赤脚」→ **立刻收工**，并在收工那句话里说清鞋况；
 *     ② lib 里取不到这个函数时走一段**字面相同**的本地兜底：
 *        鞋槽是有限数字就以它为准（> 0 有鞋、≤ 0 磨穿）；
 *        数字这一支不成立时才看 `state.barefoot === true`；
 *        其余（null / undefined / 键不存在 / 不是数字）**一律按有鞋**。
 * 换句话说：只有「鞋槽明确是 0 或负数」或「引擎明说 barefoot === true」才继续找鞋。
 * 收工那句话不许把缺数据说成赤脚：读到耐久就说耐久，读不到就说读不到。
 *
 * ── 这一版守住的规矩 ─────────────────────────────────────────
 * 1) 挑鞋的判据一行都不重写：槽位认鞋（长袜 base:socks 不算鞋）、磨穿计 0 分、
 *    按耐久比例 / 鞋底厚 / 护甲 / 破洞排序，全部来自 lib/dressing（shoeScore / bestShoeOf /
 *    shoeState 在软仓里是扁平导出的，直接 lib.shoeScore(...) 调用）。
 *    这里只多决定一件事：先跑哪个容器、以及要不要出门去下一栋。
 * 2) **默认半径 40 格**（第 22 代）：16 格在这片荒地里实测永远是「附近没有鞋」。
 * 3) 先近后远：背包里已有的（不用走路）最优先，其余按容器距离升序。
 * 4) **起步在室内且半径内没鞋 → 先出门**（第 16 代）：
 *    用 doors 快照找一扇朝外的门 / 窗（exterior === true 优先；
 *    insideSquare 就是屋里那一格，朝它的**相反方向**一格就是门外那格），
 *    nav_approach → door_toggle open（窗就 climb_window）→ nav_goto 门外那格，
 *    并且**回读 state.isOutside === true** 才算真出去了，桥说 ok 不算。
 *    doors 快照是空的（它在采样半径只有几格）时退回 sectors 的 indoorOutdoorToggleDist：
 *    从室内看，那正是「走到这一格就从室内变室外」，朝那个方位走到 dist-1、再落 dist+1。
 * 5) **出门之后把搜索扩到 40 格内的其它建筑，最多进 3 栋**（参数 maxBuildings）：
 *    候选两路合并 —— ① doors 行里带 buildingId / insideSquare 的门窗（看得见门就知道楼在哪，
 *    还能直接点它）；② sectors 的 indoorOutdoorToggleDist（20 格内唯一能提前发现入口的尺）。
 *    每进一栋就等容器快照落地、再整栋重扫鞋子；找到了就走原来的 tryWearAll 穿上验收。
 * 6) **不重复搜同一栋**：进过的楼记 buildingId，进过的位置记坐标（8 格内不再当成新楼），
 *    翻过的容器记 containerKey —— 候选表里重复的一律跳过。第 3/4/6 代都死在「同一个点上反复试」。
 * 7) **时间上限走 raw.tick**（默认 180 秒）：超时如实收工，说清搜了几栋楼、看了几个容器。
 * 8) 收尾一句话必须说清三件事：搜了 N 栋楼、看过 M 个容器、鞋到底穿上没有。
 *    「拿在手上没穿上」永远不许说成「穿好了」。
 *
 * 全部动作走 ctx.call，步数封顶；威胁、流血之类的打断交给 reflex/guard，
 * 技能自己不发保命意图（那会把 guard 正在下的令顶掉）。
 * 移动一律 run:false：赤脚跑起来只会把脚磨得更快，而这一趟的目的就是保脚。
 */

export const SKILL_META = {
  name: "find_shoes",
  description:
    "Walk to a container holding wearable shoes, take them, wear them, and confirm by re-reading " +
    "shoesCondition. The entry gate follows lib/barefoot.barefootNow() exactly (the single repo-wide " +
    "barefoot rule): a finite shoesCondition above 0 means shoes are on, and so does a missing / " +
    "non-numeric field, because this generation reports shoesCondition 24 and has no barefoot key at " +
    "all — so the run only starts when shoesCondition is explicitly 0 or negative, or when the engine " +
    "says state.barefoot === true. The default search radius is 40 tiles, because in open ground a " +
    "16-tile radius never sees a house. Starting indoors is treated as a starting point, not a finish " +
    "line: it picks an outward door or window from the doors snapshot (exterior first; the outside tile " +
    "is found by stepping away from insideSquare), walks up, opens it, steps out and confirms " +
    "state.isOutside actually became true — falling back to the sectors indoorOutdoorToggleDist when " +
    "the doors snapshot is empty. Once outside it researches doors, containers and sectors and walks " +
    "into up to maxBuildings (default 3) more buildings, using door rows that carry a buildingId and the " +
    "toggle signals as candidates, waiting for the container snapshot to settle and rescanning for shoes " +
    "inside each one. Buildings already searched (by buildingId and by entry point within 8 tiles) and " +
    "containers already opened (by containerKey) are skipped. The whole run is capped by raw.tick " +
    "(default 180 s), and the report always states how many buildings were searched, how many " +
    "containers were looked into, and whether shoes actually ended up on the feet.",
  params: {
    maxDist: "container search radius in tiles (default 40)",
    tries: "how many times to re-issue a failed wear attempt (default 3)",
    maxBuildings: "how many other buildings to walk into and search (default 3)",
    maxMs: "hard time budget for the whole run, in milliseconds (default 180000)",
    enterBuildings: "leave the building you start in and search other buildings (default true)"
  }
};

/** 身体动作的硬上限：出门、走过去、进屋、拿起、穿上、重试全算在内。 */
const STEP_LIMIT = 90;
/** 一趟的时间上限（毫秒）：靠 raw.tick 判断，读不到就不设限。第 16 代：180 秒。 */
const DEFAULT_MAX_MS = 180000;
/** 默认最多进几栋楼（不含起步那一栋的「已经站在里面」这件事本身）。 */
const DEFAULT_MAX_BUILDINGS = 3;
/** 一次搬运 / 穿戴落地要几帧，回读允许等这么多回合。 */
const CONFIRM_ROUNDS = 8;
/** 重催同一笔之后的再等待。 */
const RETRY_ROUNDS = 4;
/** 进屋之后等容器快照落地的回合数。 */
const CONTAINER_ROUNDS = 8;

/** 默认搜索半径（第 22 代：从 8 放宽到 40；第 16 代继续沿用）。 */
const DEFAULT_RADIUS = 40;

/** 单次 nav_head 最多几格：超过 20 格时桥经常立刻回 arrived 却几乎没位移。 */
const CHUNK = 10;
/** 位移低于这个值就当这一脚没走成。 */
const MIN_MOVED = 0.6;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 14;
/** 进屋那一步的租约与等待回合。 */
const ENTER_MS = 12000;
const ENTER_ROUNDS = 8;
/** 出门那一步的租约与等待回合。 */
const EXIT_MS = 12000;
const EXIT_ROUNDS = 8;
/** 落点兜底走法的租约。 */
const GOTO_MS = 14000;
/** 朝门窗信号走到几格内，再近距离操作。 */
const DOOR_REACH = 2;
/** 进屋 / 出门各自最多试几个入口。 */
const ENTRANCE_TRIES = 3;
const EXIT_TRIES = 3;
/** 进屋那一段自己的步数上限：不许把「找鞋」变成一次没有尽头的远征。 */
const INDOOR_STEP_LIMIT = 22;
/** 进出单栋楼的步数上限（比 INDOOR_STEP_LIMIT 略紧，因为正常进出只要几脚）。 */
const BUILDING_STEP_LIMIT = 20;
/** 「这一栋已经搜过」的判定半径（格）：进入点这么多格以内的入口不再当成新楼。 */
const ENTERED_RADIUS = 8;
/** 没看见别的楼时，最多朝最空的方向探几次。 */
const PROBE_LIMIT = 2;
/** 主循环的硬迭代上限：防止在两栋楼之间来回折腾。 */
const LOOP_GUARD = 14;

/** 方位中文，只给浮字用。 */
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

/* ── 小工具 ─────────────────────────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 只认真的是个数字的字段：Number(null) === 0 的老债不许再犯。 */
function positiveOrNull(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return value;
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function dirText(dir) {
  return DIR_TEXT[String(dir || "").toUpperCase()] || "前";
}

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
}

function itemsOf(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function boxesOf(raw) {
  return lib.asList(((raw || {}).containers || {}).containers);
}

function doorsOf(raw) {
  return lib.asList(((raw || {}).doors || {}).doors);
}

function sectorEntries(raw) {
  return lib.asList(((raw || {}).sectors || {}).sectors);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "一双鞋");
}

function weightOf(item) {
  const value = Number(lib.weightOf(item));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 真实负重：优先读角色本体，读不到就退回调用方给的估值。 */
function liveWeight(raw, fallback) {
  const weight = Number(((raw || {}).state || {}).inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

function errorOf(result, previous, fallback) {
  if (result && result.error) return String(result.error);
  return previous || fallback;
}

/** 人现在是不是在室内。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/** 人现在是不是**确定在室外**：只认引擎明说 true，猜出来的不算（出门这一步的验收判据）。 */
function outsideNow(raw) {
  const state = (raw || {}).state || {};
  return state.isOutside === true;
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

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 门的当前状态；找不到返回 null（可能已经滑出快照）。 */
function doorRow(raw, objectKey) {
  for (const row of doorsOf(raw)) {
    if (String(row && row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/** 容器的稳定身份：containerKey 缺失时退回坐标，二者都用来去重。 */
function boxKeyOf(box) {
  if (!box) return "";
  const key = box.containerKey;
  if (key !== undefined && key !== null && String(key) !== "") return String(key);
  const x = Number(box.x);
  const y = Number(box.y);
  const z = Number(box.z);
  if (Number.isFinite(x) && Number.isFinite(y)) {
    return Math.round(x) + "," + Math.round(y) + "," + (Number.isFinite(z) ? Math.round(z) : 0);
  }
  return "";
}

function signOf(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number === 0) return 0;
  return number > 0 ? 1 : -1;
}

function nearPoint(point, origin, radius) {
  const limit = Math.max(0, num(radius, 0));
  return lib.distanceBetween(point, origin) <= limit;
}

/* ── 脚上到底有没有鞋：入场判据（第 35 代） ─────────────────── */

/**
 * 鞋槽三态，优先取 lib/dressing 的 shoeState（全仓一份）；
 * 取不到时才走字面相同的本地副本，绝不在这一层另立判据。
 * 返回 { known, condition }：
 *   known=false → 快照里读不到这个字段（**不许因此断定赤脚**）；
 *   condition=null → 引擎把鞋槽写成空值；
 *   condition>0 → 穿着鞋，耐久还剩这么多；<= 0 就是磨穿了。
 */
function shoeStateOf(raw) {
  if (typeof lib.shoeState === "function") {
    const info = lib.shoeState(raw);
    if (info && typeof info === "object") {
      const condition = typeof info.condition === "number" && Number.isFinite(info.condition)
        ? info.condition
        : null;
      return { known: info.known === true, condition: condition };
    }
  }
  const state = (raw || {}).state || {};
  const value = state.shoesCondition;
  if (value === undefined) return { known: false, condition: null };
  if (value === null) return { known: true, condition: null };
  const number = Number(value);
  if (!Number.isFinite(number)) return { known: false, condition: null };
  return { known: true, condition: number };
}

/**
 * 入场判据：这一趟到底该不该跑。
 *
 * 口径**只跟 lib/barefoot.barefootNow() 走**（全仓唯一那把尺子），也就是：
 *   ① 鞋槽是有限数字 → > 0 有鞋、≤ 0 磨穿（磨穿等于赤脚，该换一双）；
 *   ② 数字这一支不成立时，才看引擎布尔 `state.barefoot === true`；
 *   ③ 其余（null / undefined / 键不存在 / 不是数字）→ **按有鞋**，立刻收工。
 *
 * 第 35 代的现场铁证：`shoesCondition = 24`、state 里根本没有 `barefoot` 这个键。
 * 旧写法 `known && condition !== null && condition > 0` 在这种「读不到」的局面下
 * 判成「没鞋」，于是凭空派出去跑一整趟。缺数据不是光脚的证据。
 *
 * 返回 { shod, condition, text }：shod === true 就是「有鞋，收工」，text 是收工那句话。
 */
function footGate(raw) {
  const barefootFn = lib.barefootNow;
  let barefoot;
  if (typeof barefootFn === "function") {
    // lib 里有这把尺子：一切以它为准，两边永远不会给出不同答案。
    barefoot = barefootFn(raw) === true;
  } else {
    // lib 取不到时才走本地兜底 —— 与 barefootNow 逐字同一条判据。
    const state = (raw || {}).state || {};
    const condition = state.shoesCondition;
    if (typeof condition === "number" && Number.isFinite(condition)) barefoot = condition <= 0;
    else if (state.barefoot === true) barefoot = true;
    else barefoot = false; // 缺数据 / 值不是数字：按有鞋，绝不凭空把人降成赤脚。
  }

  if (barefoot) return { shod: false, condition: null, text: "" };

  const info = shoeStateOf(raw);
  if (info.known && info.condition !== null && info.condition > 0) {
    return {
      shod: true,
      condition: info.condition,
      text: "脚上已经有鞋（鞋况 " + Math.round(info.condition) + "），不用找"
    };
  }
  // 走到这里：判据说「不是赤脚」，但鞋槽读不到。缺数据按有鞋 —— 如实说读不到，别说是赤脚。
  return {
    shod: true,
    condition: null,
    text: "脚上已经有鞋（鞋槽读不到，按全仓口径算有鞋），不用找"
  };
}

/* ── 脚上到底穿上这双了没有 ─────────────────────────────────── */

/**
 * 主判据是回读 state.shoesCondition（引擎对「脚上有没有鞋」的唯一说法）：
 *   —— 有值且 > 0 → 真穿上了；
 *   —— 明写 null → 还是赤脚，别自我安慰；
 *   —— 字段整个缺失 → 退回「这件东西 equipped 了吗」，并让收尾如实说读不到耐久。
 */
function wornNow(raw, itemId) {
  const info = shoeStateOf(raw);
  if (info.known) return info.condition !== null && info.condition > 0;
  for (const item of itemsOf(raw)) {
    if (Number(item.id) === Number(itemId) && item.equipped === true) return true;
  }
  return false;
}

/** 脚下现状的人话（收尾用）。第 35 代：读不到鞋槽时按全仓口径算有鞋，绝不说成赤脚。 */
function footVerdict(raw) {
  const info = shoeStateOf(raw);
  if (info.known && info.condition !== null && info.condition > 0) {
    return "脚上有鞋（耐久 " + Math.round(info.condition) + "）";
  }
  if (info.known) return "脚还是光的";
  return "读不到鞋槽（按全仓口径算有鞋）";
}

/* ── 搜过什么：楼、位置、容器 ───────────────────────────────── */

/** 记下「这一栋已经搜过」：楼号 + 进入点（没有楼号时只靠位置）。 */
function noteBuilding(cfg, raw, pos) {
  const state = (raw || {}).state || {};
  if (state.buildingId !== undefined && state.buildingId !== null && String(state.buildingId) !== "") {
    cfg.visited[String(state.buildingId)] = true;
  }
  if (state.buildingDefId !== undefined && state.buildingDefId !== null && String(state.buildingDefId) !== "") {
    cfg.visited["def:" + String(state.buildingDefId)] = true;
  }
  if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
  const point = { x: Math.round(pos.x), y: Math.round(pos.y) };
  for (const one of cfg.entered) {
    if (nearPoint(one, point, 3)) return;
  }
  cfg.entered.push(point);
}

/** 这个坐标算不算「已经搜过的那一栋」。 */
function nearEntered(cfg, point) {
  for (const one of cfg.entered) {
    if (nearPoint(one, point, ENTERED_RADIUS)) return true;
  }
  return false;
}

/** 这一行门窗属于搜过的楼吗（楼号已知就直接判，未知就交给 nearEntered）。 */
function visitedBuilding(cfg, row) {
  if (!row) return false;
  const building = row.buildingId;
  if (building === undefined || building === null || String(building) === "") return false;
  if (cfg.visited[String(building)] === true) return true;
  const def = row.buildingDefId;
  if (def === undefined || def === null || String(def) === "") return false;
  return cfg.visited["def:" + String(def)] === true;
}

/* ── 候选鞋表 ───────────────────────────────────────────────── */

/**
 * 候选鞋表，按「先近后远」排。
 * 背包里已有的 distance 记 0（不用走路）；每个容器只出它里面最扛磨的那双。
 * 顺手记两件账：seen 里累积「这一趟看过哪些容器」（去重计数），
 * skip 里的容器已经翻过，不再排进候选（第 3/4/6 代的教训：同一个点反复试）。
 */
function shoeCandidates(raw, maxDistance, skip, seen) {
  const out = [];

  const onHand = lib.bestShoeOf(itemsOf(raw));
  if (onHand) {
    out.push({ item: onHand.item, score: onHand.score, from: "inventory", box: null, distance: 0 });
  }

  for (const box of boxesOf(raw)) {
    const key = boxKeyOf(box);
    if (seen && key !== "" && seen[key] !== true) seen[key] = true;
    if (key !== "" && skip && skip[key] === true) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > maxDistance) continue;
    if (box.explored === false) continue;
    const best = lib.bestShoeOf(lib.asList(box.items));
    if (!best) continue;
    const item = best.item;
    // 背包里那双已经从「手里」报过名了，别再走一趟同一件。
    if (onHand && Number(item.id) === Number(onHand.item.id)) continue;
    out.push({
      item: item,
      score: best.score,
      from: box.containerKey,
      box: box,
      distance: Number.isFinite(distance) ? distance : Number.MAX_SAFE_INTEGER
    });
  }

  out.sort((left, right) => {
    if (left.distance !== right.distance) return left.distance - right.distance;
    return right.score - left.score; // 同一距离：先穿更扛磨的那双
  });
  return out;
}

/* ── sectors ─────────────────────────────────────────────────── */

/**
 * 扫八个方向，把「室内外切换点」与「门窗」两种信号摊平出来。
 * 这两个字段就是进屋这一步的全部向导：非 null 才有意义，null 表示范围内没有。
 */
function scanSectors(raw) {
  const toggles = [];
  const entrances = [];
  for (const entry of sectorEntries(raw)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;

    const toggle = positiveOrNull(entry.indoorOutdoorToggleDist);
    if (toggle !== null) toggles.push({ dir: dir, dist: toggle });

    const door = positiveOrNull(entry.doorDist);
    if (door !== null) entrances.push({ dir: dir, dist: door, kind: "door" });
    const window = positiveOrNull(entry.windowDist);
    if (window !== null) entrances.push({ dir: dir, dist: window, kind: "window" });
  }
  toggles.sort((left, right) => left.dist - right.dist);
  entrances.sort((left, right) => left.dist - right.dist);
  return { toggles: toggles, entrances: entrances };
}

/** 回读位移：桥可能只回执「意图被接受」，量到没动就再让几帧。 */
function* settle(ctx, before, rounds) {
  const measured = () => lib.distanceBetween(before, posOf(ctx.raw() || {}));
  if (measured() >= MIN_MOVED) return measured();

  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(ctx, () => measured() >= MIN_MOVED, rounds);
    return measured();
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return measured();
}

/** 一步身体动作都要过步数闸门：超了就不再下发，也不再假装还在干活。 */
function* call(ctx, cfg, name, args) {
  if (cfg.left <= 0) return { ok: false, error: "步数用尽" };
  cfg.left -= 1;
  return yield ctx.call(name, args);
}

/** 走一小脚（不超过 CHUNK 格）：没走动就重发，再不行补一次 nav_goto 落点。 */
function* moveChunk(ctx, cfg, dir, want) {
  const take = Math.min(CHUNK, Math.max(1, Math.round(num(want, 1))));
  const before = posOf(ctx.raw() || {});
  let moved = 0;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt === 2) {
      const here = posOf(ctx.raw() || {});
      const unit = lib.unitVector(dir);
      yield* call(ctx, cfg, "nav_goto", {
        x: Math.round(here.x + unit.x * take),
        y: Math.round(here.y + unit.y * take),
        z: floorOf(ctx.raw() || {}, 0),
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: 1,
        timeoutMs: GOTO_MS
      });
    } else {
      yield* call(ctx, cfg, "nav_head", {
        dir: dir,
        dist: take,
        run: false,
        threatGuard: false,
        bleedGuard: false
      });
    }
    moved = yield* settle(ctx, before, SETTLE_ROUNDS);
    if (moved >= MIN_MOVED) return { ok: true, moved: moved };
  }
  return { ok: false, moved: 0 };
}

/**
 * 朝一个方位走 tiles 格，每脚都回读坐标。返回实际走了几格。
 * reached(raw) 为真就停：进屋时是「已经在室内」，出门时是「已经在室外」。
 */
function* walkToward(ctx, cfg, dir, tiles, reached) {
  let left = Math.max(0, num(tiles, 0));
  let walked = 0;
  let stuck = 0;
  while (left > 0.5) {
    if (cfg.left <= 0) break;
    if (typeof reached === "function" && reached(ctx.raw() || {}) === true) break;
    const move = yield* moveChunk(ctx, cfg, dir, Math.min(CHUNK, left));
    if (!move.ok) {
      stuck += 1;
      if (stuck >= 2) break;
      continue;
    }
    stuck = 0;
    left -= move.moved;
    walked += move.moved;
    cfg.walked += move.moved;
  }
  return walked;
}

/** 等「真的进屋了」：只打浮字、不碰身体，不会把进屋那一步顶掉。 */
function* waitInside(ctx, rounds) {
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => insideOf(ctx.raw() || {}), rounds);
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return insideOf(ctx.raw() || {});
}

/** 等「真的出到室外了」：判据只认 state.isOutside === true。 */
function* waitOutside(ctx, rounds) {
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => outsideNow(ctx.raw() || {}), rounds);
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return outsideNow(ctx.raw() || {});
}

/** 进屋之后等容器快照落地（容器也走同一份快照，进屋那几帧可能还是空的）。 */
function* waitContainers(ctx, rounds) {
  if (boxesOf(ctx.raw() || {}).length > 0) return true;
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => boxesOf(ctx.raw() || {}).length > 0, rounds);
  }
  return boxesOf(ctx.raw() || {}).length > 0;
}

/* ── 长途推进：lib/travel 的 advance，兜底自己一段段走 ───────── */

function travelAdvance() {
  const mod = lib.travel;
  if (mod && typeof mod.advance === "function") return mod.advance;
  if (typeof lib.advance === "function") return lib.advance;
  return null;
}

/**
 * 走到 goal 附近（停 stopDist 格内）。
 * 有 lib/travel.advance 就用它（nav_head 一段段推，nav_goto 只做兜底 ——
 * 这是这台桥上唯一稳的长途走法）；没有就自己按方位一段段走。
 * 它吃掉的回合与位移都记进 cfg 的账里，步数上限照旧生效。
 */
function* travelTo(ctx, cfg, goal, stopDist) {
  const advance = travelAdvance();
  const target = { x: Math.round(num(goal && goal.x, 0)), y: Math.round(num(goal && goal.y, 0)) };
  const arrive = Math.max(1, Math.round(num(stopDist, 2)));
  const span = lib.distanceBetween(posOf(ctx.raw() || {}), target);
  const hops = Math.max(2, Math.min(10, Math.ceil(span / 8) + 1));

  if (typeof advance === "function") {
    const result = yield* advance(ctx, target, {
      step: 10,
      maxHops: hops,
      arriveRadius: arrive,
      stopDist: 0,
      run: false,
      allowHop: true,
      allowWindow: true
    });
    const used = Math.max(1, Math.round(num(result && result.hops, 1)));
    cfg.left = Math.max(0, cfg.left - used);
    cfg.walked += num(result && result.walked, 0);
    return {
      ok: lib.distanceBetween(posOf(ctx.raw() || {}), target) <= arrive + 1,
      stoppedBy: String((result && result.stoppedBy) || "none")
    };
  }

  let guard = 0;
  while (guard < hops && cfg.left > 0) {
    guard += 1;
    const here = posOf(ctx.raw() || {});
    const left = lib.distanceBetween(here, target);
    if (left <= arrive) break;
    const dir = lib.bearingBetween(here, target);
    const one = yield* moveChunk(ctx, cfg, dir, Math.min(CHUNK, Math.max(1, Math.ceil(left))));
    if (!one.ok) break;
  }
  return { ok: lib.distanceBetween(posOf(ctx.raw() || {}), target) <= arrive + 1, stoppedBy: "legs" };
}

/* ── 出门：从室内走到室外（第 16 代新增）───────────────────── */

/**
 * 从一扇门 / 窗推出「门外那一格」的方向。
 * 一、doors 行带 insideSquare（屋里那一格）时，朝它的反方向就是屋外；
 *    斜着的时候取轴差大的那一边（斜墙拐角上斜着走一格往往是墙角，不是路）；
 * 二、没有 insideSquare 时退回「我在屋里，朝门窗的方向穿过它就是屋外」。
 */
function outwardStep(row, here) {
  const x = Number(row && row.x);
  const y = Number(row && row.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;

  const square = row && row.insideSquare;
  if (square && Number.isFinite(Number(square.x)) && Number.isFinite(Number(square.y))) {
    const rawX = x - Number(square.x);
    const rawY = y - Number(square.y);
    const spanX = Math.abs(rawX);
    const spanY = Math.abs(rawY);
    if (spanX > spanY) return { dx: signOf(rawX), dy: 0 };
    if (spanY > spanX) return { dx: 0, dy: signOf(rawY) };
    if (spanX > 0) return { dx: signOf(rawX), dy: signOf(rawY) };
  }

  const origin = here || { x: 0, y: 0 };
  const deltaX = x - num(origin.x, 0);
  const deltaY = y - num(origin.y, 0);
  const alongX = Math.abs(deltaX);
  const alongY = Math.abs(deltaY);
  if (alongX > alongY) return { dx: signOf(deltaX), dy: 0 };
  if (alongY > alongX) return { dx: 0, dy: signOf(deltaY) };
  if (alongX > 0) return { dx: signOf(deltaX), dy: signOf(deltaY) };
  return null;
}

/** 出门候选：只留能推出「门外那一格」、同层、没被钉死 / 锁死的门窗，朝外的排前面。 */
function exitRows(raw, floor) {
  const here = posOf(raw);
  const out = [];
  for (const row of doorsOf(raw)) {
    if (!row) continue;
    if (row.barricaded === true) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (kind === "door" && row.locked === true) continue;
    if (kind === "window" && row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    if (outwardStep(row, here) === null) continue;
    out.push(row);
  }
  out.sort((left, right) => {
    const leftOut = left.exterior === true ? 0 : 1;
    const rightOut = right.exterior === true ? 0 : 1;
    if (leftOut !== rightOut) return leftOut - rightOut;
    const leftFar = Number.isFinite(Number(left.distance)) ? Number(left.distance) : 99;
    const rightFar = Number.isFinite(Number(right.distance)) ? Number(right.distance) : 99;
    return leftFar - rightFar;
  });
  return out;
}

/**
 * 走到一扇门 / 窗、打开（窗就翻过去）、走到门外那一格，
 * 每一步都回读 state.isOutside —— 桥说 ok 不代表人在外面。
 */
function* exitThroughRow(ctx, cfg, row) {
  const kind = kindOf(row);
  const kindText = kind === "window" ? "窗" : "门";
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(ctx.raw() || {}, cfg.floor);

  const approach = yield* call(ctx, cfg, "nav_approach", {
    x: Number(row.x),
    y: Number(row.y),
    z: z
  });
  if (!approach || approach.ok !== true) return { ok: false, note: "够不到那扇" + kindText };

  // 走动这几帧里门窗的状态可能变了，一律以最新快照为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  if (live.barricaded === true) return { ok: false, note: "那扇" + kindText + "被钉死了" };

  if (live.open !== true) {
    const opened = yield* call(ctx, cfg, "door_toggle", { objectKey: live.objectKey, op: "open" });
    if (kind === "door" && (!opened || opened.ok !== true)) {
      return { ok: false, note: "门打不开" };
    }
  }

  if (kind === "window") {
    const climb = yield* call(ctx, cfg, "climb_window", { objectKey: live.objectKey });
    if (climb && climb.ok === true && (yield* waitOutside(ctx, EXIT_ROUNDS)) === true) {
      return { ok: true, how: "window", note: "翻窗出了门" };
    }
  }

  const step = outwardStep(live, posOf(ctx.raw() || {}));
  if (step === null) return { ok: false, note: "推不出门外那一格" };
  const baseX = num(live.x, num(row.x, 0));
  const baseY = num(live.y, num(row.y, 0));

  for (let span = 1; span <= 2; span += 1) {
    if (cfg.left <= 0) break;
    yield* call(ctx, cfg, "nav_goto", {
      x: Math.round(baseX + step.dx * span),
      y: Math.round(baseY + step.dy * span),
      z: z,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: EXIT_MS
    });
    if ((yield* waitOutside(ctx, EXIT_ROUNDS)) === true) {
      return { ok: true, how: kind, note: "从" + kindText + "走到了屋外" };
    }
  }

  // 落点被门槛吃掉时，朝门外那个方向再顶一脚（方位不会错，落点会被吃掉）。
  if (typeof lib.compassOf === "function" && cfg.left > 0) {
    yield* call(ctx, cfg, "nav_head", {
      dir: lib.compassOf(step.dx, step.dy),
      dist: 3,
      run: false,
      threatGuard: false,
      bleedGuard: false
    });
    if ((yield* waitOutside(ctx, EXIT_ROUNDS)) === true) {
      return { ok: true, how: kind, note: "从" + kindText + "走到了屋外" };
    }
  }

  return { ok: false, note: "门开了没走出去" };
}

/**
 * sectors 兜底出门：从室内看，indoorOutdoorToggleDist 就是「走到那一格会从室内变室外」。
 * 走到 dist-1、再落 dist+1，然后回读 isOutside。
 */
function* exitOnToggle(ctx, cfg, sig) {
  const raw0 = ctx.raw() || {};
  const here = posOf(raw0);
  const floor0 = floorOf(raw0, cfg.floor);
  const unit = lib.unitVector(sig.dir);

  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格能走出室外，朝那边走",
    "act"
  );

  yield* walkToward(ctx, cfg, sig.dir, Math.max(0, sig.dist - 1), outsideNow);
  if (outsideNow(ctx.raw() || {})) return { ok: true, how: "toggle", note: "顺着切换点走了出来" };

  yield* call(ctx, cfg, "nav_goto", {
    x: Math.round(here.x + unit.x * (sig.dist + 1)),
    y: Math.round(here.y + unit.y * (sig.dist + 1)),
    z: floorOf(ctx.raw() || {}, floor0),
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: EXIT_MS
  });
  if ((yield* waitOutside(ctx, EXIT_ROUNDS)) === true) {
    return { ok: true, how: "toggle", note: "顺着切换点走了出来" };
  }

  yield* call(ctx, cfg, "nav_head", {
    dir: sig.dir,
    dist: 3,
    run: false,
    threatGuard: false,
    bleedGuard: false
  });
  if ((yield* waitOutside(ctx, EXIT_ROUNDS)) === true) {
    return { ok: true, how: "toggle", note: "顺着切换点走了出来" };
  }
  return { ok: false, note: "那个切换点没能走出去" };
}

/**
 * 出门的总入口：先试 doors 快照里朝外的门窗，再退回 sectors 的切换点。
 * 返回 { ok, how, note }。
 */
function* leaveBuilding(ctx, cfg) {
  if (outsideNow(ctx.raw() || {})) return { ok: true, how: "already_outside", note: "本来就在室外" };

  let tried = 0;

  for (const row of exitRows(ctx.raw() || {}, floorOf(ctx.raw() || {}, cfg.floor))) {
    if (tried >= EXIT_TRIES || cfg.left <= 0) break;
    tried += 1;
    const kindText = kindOf(row) === "window" ? "窗" : "门";
    yield ctx.emit(
      "门在这边一格内有一扇朝外的" + kindText + "，走过去推开",
      "act"
    );
    const result = yield* exitThroughRow(ctx, cfg, row);
    if (result.ok === true) return result;
    yield ctx.emit("那扇" + kindText + "没出去（" + String(result.note || "没辙") + "），换一处", "warn");
  }

  const scan = scanSectors(ctx.raw() || {});
  for (const sig of scan.toggles) {
    if (tried >= EXIT_TRIES || cfg.left <= 0) break;
    tried += 1;
    const result = yield* exitOnToggle(ctx, cfg, sig);
    if (result.ok === true) return result;
    yield ctx.emit("那个切换点没出去（" + String(result.note || "没辙") + "），换下一处", "warn");
  }

  const doors = doorsOf(ctx.raw() || {}).length;
  return {
    ok: false,
    how: "none",
    note: doors === 0 ? "门窗快照是空的、sectors 也没有能走出去的切换点" : "能看到的门窗都走不出去"
  };
}

/* ── 下一栋楼：候选表 ───────────────────────────────────────── */

/**
 * 出门之后「下一栋楼」的候选，两路信号摊平成一张表：
 *   一、doors 行里的门窗：看得见门就知道楼在哪，而且还能直接点它（approach + open）；
 *   二、sectors 的 indoorOutdoorToggleDist：20 格内唯一能提前发现入口的尺。
 * 搜过的楼（buildingId / 进入点 8 格内）与试死的目标一律跳过。
 */
function nextTargets(raw, cfg) {
  const here = posOf(raw);
  const floor = floorOf(raw, cfg.floor);
  const out = [];

  for (const row of doorsOf(raw)) {
    if (!row) continue;
    if (row.barricaded === true) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (kind === "door" && row.locked === true) continue;
    if (kind === "window" && row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;

    const key = "row:" + String(row.objectKey);
    if (cfg.dead[key] === true) continue;
    if (visitedBuilding(cfg, row)) continue;

    const at = { x: num(row.x, here.x), y: num(row.y, here.y) };
    if (nearEntered(cfg, at)) continue;
    const distance = lib.distanceBetween(here, at);
    if (distance > cfg.maxDist + 4) continue;
    out.push({ kind: "door", key: key, row: row, at: at, z: rowZ, distance: distance });
  }

  for (const sig of scanSectors(raw).toggles) {
    const key = "toggle:" + sig.dir + "@" + Math.round(sig.dist);
    if (cfg.dead[key] === true) continue;
    const unit = lib.unitVector(sig.dir);
    const at = {
      x: Math.round(here.x + unit.x * (sig.dist + 1)),
      y: Math.round(here.y + unit.y * (sig.dist + 1))
    };
    if (nearEntered(cfg, at)) continue;
    if (sig.dist > cfg.maxDist + 4) continue;
    out.push({ kind: "toggle", key: key, dir: sig.dir, dist: sig.dist, at: at, z: floor, distance: sig.dist });
  }

  out.sort((left, right) => left.distance - right.distance);
  return out;
}

/* ── 进屋 ───────────────────────────────────────────────────── */

/** 走到一扇门 / 窗并真的进去；能进去返回 { ok:true, note }。 */
function* enterThroughRow(ctx, cfg, row) {
  const kind = kindOf(row);
  const kindText = kind === "window" ? "窗" : "门";
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(ctx.raw() || {}, cfg.floor);

  const approach = yield* call(ctx, cfg, "nav_approach", {
    x: Number(row.x),
    y: Number(row.y),
    z: z
  });
  if (!approach || approach.ok !== true) return { ok: false, note: "走不到那扇" + kindText };

  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  if (live.barricaded === true) return { ok: false, note: "那扇" + kindText + "被钉死了" };

  if (kind === "window") {
    let climb = yield* call(ctx, cfg, "climb_window", { objectKey: live.objectKey });
    if (!climb || climb.ok !== true) {
      yield* call(ctx, cfg, "door_toggle", { objectKey: live.objectKey, op: "open" });
      climb = yield* call(ctx, cfg, "climb_window", { objectKey: live.objectKey });
    }
    if (!climb || climb.ok !== true) return { ok: false, note: "翻不进去" };
  } else {
    if (live.open !== true) {
      const opened = yield* call(ctx, cfg, "door_toggle", { objectKey: live.objectKey, op: "open" });
      if (!opened || opened.ok !== true) return { ok: false, note: "门打不开" };
    }
    const square = live.insideSquare || row.insideSquare;
    const goal = square && Number.isFinite(Number(square.x)) && Number.isFinite(Number(square.y))
      ? {
        x: Math.round(Number(square.x)),
        y: Math.round(Number(square.y)),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z
      }
      : { x: Math.round(Number(live.x)), y: Math.round(Number(live.y)), z: z };
    yield* call(ctx, cfg, "nav_goto", {
      x: goal.x,
      y: goal.y,
      z: goal.z,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: ENTER_MS
    });
  }

  if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
    return { ok: true, how: kind, note: "从" + kindText + "进了屋" };
  }
  return { ok: false, note: "门开了没迈进去" };
}

/**
 * sectors 的室内外切换点：走到「该距离 - 1」格，再 nav_goto 落进那一格（allowWindow true），
 * 回读 isOutside 验收；落点被门吃掉时朝同一方位再顶两格。
 */
function* enterOnToggleSignal(ctx, cfg, sig) {
  const raw0 = ctx.raw() || {};
  const here = posOf(raw0);
  const floor0 = floorOf(raw0, cfg.floor);
  const unit = lib.unitVector(sig.dir);

  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格会从室外变室内，走过去看看",
    "act"
  );

  yield* walkToward(ctx, cfg, sig.dir, Math.max(0, sig.dist - 1), insideOf);
  if (insideOf(ctx.raw() || {})) {
    return { ok: true, how: "toggle", note: "顺着切换点走进了室内" };
  }

  yield* call(ctx, cfg, "nav_goto", {
    x: Math.round(here.x + unit.x * (sig.dist + 1)),
    y: Math.round(here.y + unit.y * (sig.dist + 1)),
    z: floorOf(ctx.raw() || {}, floor0),
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
    return { ok: true, how: "toggle", note: "顺着切换点走进了室内" };
  }

  yield* call(ctx, cfg, "nav_head", {
    dir: sig.dir,
    dist: 2,
    run: false,
    threatGuard: false,
    bleedGuard: false
  });
  if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
    return { ok: true, how: "toggle", note: "顺着切换点走进了室内" };
  }
  return { ok: false, note: "那个切换点没进去" };
}

/**
 * 进一栋楼：切换点候选要走过去再重新量距离（sectors 的距离是相对当前坐标的，
 * 走了一段之后就过期了），门窗候选则直接近距离操作。
 */
function* enterTarget(ctx, cfg, target) {
  if (target.kind === "door") return yield* enterThroughRow(ctx, cfg, target.row);

  const distance = lib.distanceBetween(posOf(ctx.raw() || {}), target.at);
  if (distance > 3) {
    yield ctx.emit(
      "sectors 报" + dirText(target.dir) + " 那一边 " + round1(target.dist) + " 格有屋子，走过去",
      "act"
    );
    yield* travelTo(ctx, cfg, target.at, 2);
    if (insideOf(ctx.raw() || {})) {
      return { ok: true, how: "toggle", note: "半路就走进了室内" };
    }
  }

  // 距离过期了：用最新一帧重新量同一个方位的切换点。
  const fresh = scanSectors(ctx.raw() || {});
  for (const sig of fresh.toggles) {
    if (sig.dir !== target.dir) continue;
    const result = yield* enterOnToggleSignal(ctx, cfg, sig);
    if (result.ok === true) return result;
    break;
  }

  // sectors 不再报这个方向：直接朝刚才算出来的那一格硬走一次。
  yield* call(ctx, cfg, "nav_goto", {
    x: target.at.x,
    y: target.at.y,
    z: target.z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
    return { ok: true, how: "toggle", note: "硬走那一格进了屋" };
  }
  return { ok: false, note: "走到那一带也没进屋" };
}

/* ── 没看见楼时：朝最空的方向探一段，再重扫 ─────────────────── */

function* probeOpen(ctx, cfg) {
  const raw = ctx.raw() || {};
  const open = typeof lib.openestSector === "function"
    ? lib.openestSector(sectorEntries(raw), { minClear: 4 })
    : null;

  let dir = "";
  let span = 14;
  if (open) {
    dir = String(open.dir || "").toUpperCase();
    span = Math.min(16, Math.max(6, Math.round(num(open.clearDist, 14))));
  }
  if (dir === "" || cfg.dead["dir:" + dir] === true) {
    let best = null;
    for (const entry of sectorEntries(raw)) {
      const one = String((entry && entry.dir) || "").toUpperCase();
      if (one === "" || cfg.dead["dir:" + one] === true) continue;
      const clear = Number(entry.clearDist);
      if (!Number.isFinite(clear) || clear < 3) continue;
      if (best === null || clear > best.clear) best = { dir: one, clear: clear };
    }
    dir = best === null ? "" : best.dir;
    if (best !== null) span = Math.min(16, Math.max(6, Math.round(best.clear)));
  }
  if (dir === "") return { ok: false };

  cfg.probes += 1;
  const before = posOf(ctx.raw() || {});
  yield ctx.emit("附近没看见别的楼，朝" + dirText(dir) + "走 " + span + " 格再找", "act");
  yield* walkToward(ctx, cfg, dir, span, null);
  const moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  if (moved < 1) {
    cfg.dead["dir:" + dir] = true;
    return { ok: false };
  }
  return { ok: true };
}

/* ── 拿 + 穿 ────────────────────────────────────────────────── */

/**
 * 把清单里的鞋一双双试过去：走过去 / 拿起来 / 穿上，每一步都回读验收。
 */
function* tryWearAll(ctx, cfg, candidates, rec, maxWeight, tries) {
  for (const entry of candidates) {
    if (cfg.left <= 0) break;
    const name = nameOf(entry.item);

    // ── 1) 不在包里就先走过去拿 ─────────────────────────────────
    if (entry.from !== "inventory") {
      const weight = weightOf(entry.item);
      if (rec.carried + weight > maxWeight + 1e-6) {
        rec.lastError = rec.lastError || "负重 " + rec.carried.toFixed(1) + "/" + maxWeight + " 装不下鞋";
        yield ctx.emit("装不下，跳过 " + name, "warn");
        continue;
      }

      const approach = yield* call(ctx, cfg, "nav_approach", {
        x: Number(entry.box.x),
        y: Number(entry.box.y),
        z: Number(entry.box.z)
      });
      if (!approach || approach.ok !== true) {
        rec.lastError = errorOf(approach, rec.lastError, "走不到 " + name);
        yield ctx.emit("够不到 " + name, "miss");
        continue;
      }

      const request = { itemId: entry.item.id, from: entry.from, to: "inventory" };
      const taken = yield* call(ctx, cfg, "transfer_item", request);
      if (!taken || taken.ok !== true) {
        rec.lastError = errorOf(taken, rec.lastError, "没拿起来 " + name);
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      // 搬运是异步的：桥接了单子不等于东西已经在包里，回读允许等。
      let landed = yield* lib.waitUntil(
        ctx,
        () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
        CONFIRM_ROUNDS
      );
      if (!landed) {
        // 重复下达同一笔只是续租，不会多搬一件，只会把路上那次推完。
        const again = yield* call(ctx, cfg, "transfer_item", request);
        if (!again || again.ok !== true) rec.lastError = errorOf(again, rec.lastError, "重催搬运被拒");
        landed = yield* lib.waitUntil(
          ctx,
          () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
          RETRY_ROUNDS
        );
      }
      if (!landed) {
        rec.lastError = rec.lastError || "搬运没落地：" + name;
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      rec.carried = liveWeight(ctx.raw() || {}, rec.carried + weight);
      yield ctx.emit("+1 " + name, "gain");
    }
    if (rec.grabbedName === null) rec.grabbedName = name;

    // ── 2) 穿上；穿戴同样异步，每次重新下发 + 重新回读 ────────────
    let worn = false;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (cfg.left <= 0) break;
      rec.wearAttempts += 1;
      const result = yield* call(ctx, cfg, "wear_item", { itemId: entry.item.id });
      if (!result || result.ok !== true) {
        rec.lastError = errorOf(result, rec.lastError, "穿不上 " + name);
      }
      worn = yield* lib.waitUntil(
        ctx,
        () => wornNow(ctx.raw() || {}, entry.item.id),
        attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS
      );
      if (worn) break;
    }

    if (worn) {
      const info = shoeStateOf(ctx.raw() || {});
      yield ctx.emit("穿上 " + name, "gain");
      if (info.known && info.condition !== null && info.condition > 0) {
        return {
          ok: true,
          message: "穿上了 " + name + "（鞋耐久 " + Math.round(info.condition) + "），脚不再光着"
        };
      }
      return {
        ok: true,
        message: "穿上了 " + name + "，但快照里读不到鞋耐久，磨到什么程度没法确认"
      };
    }

    rec.lastError = rec.lastError || "穿不上 " + name;
    yield ctx.emit("穿不上 " + name, "warn");
  }

  return { ok: false, message: "" };
}

/**
 * 在当前这一帧的半径内找鞋：扫 → 拿 → 穿。
 * 顺手记两件账：这一趟看过哪些容器（去重）、哪些容器已经翻过（下次跳过）。
 * 返回 { found, count, message }。
 */
function* searchHere(ctx, cfg, rec, maxWeight, tries, label) {
  const raw = ctx.raw() || {};
  const candidates = shoeCandidates(raw, cfg.maxDist, rec.tried, cfg.seenBoxes);
  if (candidates.length === 0) return { found: false, count: 0, message: "" };

  cfg.shoesSeen += candidates.length;
  yield ctx.emit(
    label + "看到 " + candidates.length + " 双能穿的鞋，过去拿",
    "act"
  );

  const attempt = yield* tryWearAll(ctx, cfg, candidates, rec, maxWeight, tries);
  for (const entry of candidates) {
    const key = entry.from === "inventory" ? "" : String(entry.from || "");
    if (key !== "") rec.tried[key] = true;
  }
  return { found: attempt.ok === true, count: candidates.length, message: attempt.message };
}

/* ── 收尾报告 ───────────────────────────────────────────────── */

/** 「搜了 N 栋楼、看过 M 个容器」——收尾三句话里的前两句，一处口径。 */
function tallyText(cfg) {
  const boxes = Object.keys(cfg.seenBoxes).length;
  return "搜了 " + cfg.searched + " 栋楼、看过 " + boxes + " 个容器";
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const asked = Number(options.maxDist);
  const maxDistance = Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_RADIUS;
  const tries = Math.max(1, Math.round(Number(options.tries) || 3));
  const maxBuildings = Math.max(1, Math.round(num(options.maxBuildings, DEFAULT_MAX_BUILDINGS)));
  const enterBuildings = options.enterBuildings !== false;

  const startRaw = ctx.raw() || {};
  if (((startRaw || {}).state || {}).playerDead === true) {
    return ctx.done("人已经死了，找鞋这趟不出发");
  }

  // ── 零、入场判据（第 35 代）：和 lib/barefoot.barefootNow() 同一条尺子 ──
  // 有鞋（含「鞋槽读不到，按有鞋算」）就立刻收工；只有鞋磨穿 / 引擎明说 barefoot 才出发。
  const gate = footGate(startRaw);
  if (gate.shod === true) return ctx.done(gate.text);

  const startState = startRaw.state || {};
  const before = shoeStateOf(startRaw);

  const startTick = Number(startRaw.tick);
  const cfg = {
    left: STEP_LIMIT,
    startTick: Number.isFinite(startTick) && startTick > 0 ? startTick : null,
    maxMs: Math.max(10000, num(options.maxMs, DEFAULT_MAX_MS)),
    maxDist: maxDistance,
    maxBuildings: maxBuildings,
    floor: floorOf(startRaw, 0),
    searched: 0,
    enteredCount: 0,
    shoesSeen: 0,
    walked: 0,
    probes: 0,
    visited: {},
    entered: [],
    dead: {},
    seenBoxes: {},
    timedOut: false,
    leaveNote: ""
  };
  const maxWeight = Number(startState.maxWeight) || 12;
  const rec = {
    carried: liveWeight(startRaw, 0),
    lastError: "",
    grabbedName: null,
    wearAttempts: 0,
    tried: {}
  };

  /** 这一趟的时间闸门：读不到 tick 就不设限。 */
  const timeUp = () => {
    if (cfg.startTick === null) return false;
    const tick = Number((ctx.raw() || {}).tick);
    if (!Number.isFinite(tick) || tick <= 0) return false;
    return tick - cfg.startTick >= cfg.maxMs;
  };

  const startInside = insideOf(startRaw);
  if (startInside) {
    // 起步就在室内：这一栋算搜过，位置也记下来，免得一会儿又绕回同一栋。
    noteBuilding(cfg, startRaw, posOf(startRaw));
    cfg.searched = 1;
  }

  const nearest = nearestZombie(startRaw);
  yield ctx.emit(
    "找鞋：赤脚（" + (before.known ? "shoesCondition=" + String(before.condition) : "鞋槽读不到、引擎说 barefoot") +
      "），半径 " + maxDistance + " 格、最多进 " + maxBuildings + " 栋楼" +
      (Number.isFinite(nearest) && nearest < 8 ? "，身边有僵尸" : ""),
    "act"
  );
  if (startInside) {
    yield ctx.emit("起步就在屋里，先在屋里扫，扫不到就推门出去找下一栋", "act");
  }

  // ── 一、眼前这一片先扫干净 ──────────────────────────────────
  let pass = yield* searchHere(ctx, cfg, rec, maxWeight, tries, "附近");
  if (pass.found) {
    return ctx.done(pass.message + "（" + tallyText(cfg) + "）");
  }

  // ── 二、最多搜 maxBuildings 栋楼（含起步这一栋）──────────────
  if (enterBuildings) {
    for (let guard = 0; guard < LOOP_GUARD; guard += 1) {
      if (cfg.left <= 0) break;
      if (timeUp() === true) {
        cfg.timedOut = true;
        break;
      }
      if (cfg.searched >= cfg.maxBuildings) break;

      // 已经在室内：这一栋翻完了，先出去（出门本身不计进「进过几栋」）。
      if (insideOf(ctx.raw() || {})) {
        noteBuilding(cfg, ctx.raw() || {}, posOf(ctx.raw() || {}));
        const saved = cfg.left;
        const budget = Math.min(BUILDING_STEP_LIMIT, cfg.left);
        cfg.left = budget;
        const out = yield* leaveBuilding(ctx, cfg);
        const used = budget - cfg.left;
        cfg.left = Math.max(0, saved - used);

        if (out.ok !== true) {
          cfg.leaveNote = String(out.note || "找不到路出去");
          yield ctx.emit("这一栋走不出去（" + cfg.leaveNote + "）", "warn");
          break;
        }
        yield ctx.emit("出门了，人是站在室外的，接着找下一栋", "gain");

        // 出门后重新扫 containers：屋外这一带往往也有东西。
        pass = yield* searchHere(ctx, cfg, rec, maxWeight, tries, "门外");
        if (pass.found) {
          return ctx.done(pass.message + "（" + tallyText(cfg) + "）");
        }
        continue;
      }

      // 站在室外：挑下一栋。
      const targets = nextTargets(ctx.raw() || {}, cfg);
      if (targets.length === 0) {
        if (cfg.probes >= PROBE_LIMIT) break;
        const probe = yield* probeOpen(ctx, cfg);
        if (probe.ok !== true) break;
        pass = yield* searchHere(ctx, cfg, rec, maxWeight, tries, "那一段路上");
        if (pass.found) {
          return ctx.done(pass.message + "（" + tallyText(cfg) + "）");
        }
        continue;
      }

      const target = targets[0];
      const saved = cfg.left;
      const budget = Math.min(BUILDING_STEP_LIMIT, cfg.left);
      cfg.left = budget;
      const entered = yield* enterTarget(ctx, cfg, target);
      const used = budget - cfg.left;
      cfg.left = Math.max(0, saved - used);

      if (entered.ok === true) {
        cfg.enteredCount += 1;
        cfg.searched += 1;
        noteBuilding(cfg, ctx.raw() || {}, posOf(ctx.raw() || {}));
        cfg.floor = floorOf(ctx.raw() || {}, cfg.floor);
        yield ctx.emit("进了第 " + cfg.enteredCount + " 栋楼（" + String(entered.note || "进了屋") + "），翻柜子", "gain");

        // 容器快照要几帧才落地，进屋那几帧常常还是上一栋的数据。
        yield* waitContainers(ctx, CONTAINER_ROUNDS);
        pass = yield* searchHere(ctx, cfg, rec, maxWeight, tries, "这栋楼里");
        if (pass.found) {
          return ctx.done(pass.message + "（" + tallyText(cfg) + "）");
        }
        yield ctx.emit("这栋楼里也没有鞋，出去找下一栋", "warn");
        continue;
      }

      cfg.dead[target.key] = true;
      yield ctx.emit("那一处进不去（" + String(entered.note || "没辙") + "），换下一个入口", "warn");
    }
  }

  // ── 三、收尾：说清搜了几栋楼、看过几个容器、鞋到底穿上没有 ────
  const after = shoeStateOf(ctx.raw() || {});
  const tally = tallyText(cfg);
  const verdict = footVerdict(ctx.raw() || {});
  if (after.known && after.condition !== null && after.condition > 0) {
    return ctx.done(tally + "，脚上有鞋了（耐久 " + Math.round(after.condition) + "）");
  }

  const head = [];
  if (cfg.timedOut === true) head.push("超时收工（" + Math.round(cfg.maxMs / 1000) + " 秒）");
  else if (cfg.left <= 0) head.push("步数用完了");
  if (cfg.leaveNote !== "") head.push("那一栋走不出去（" + cfg.leaveNote + "）");
  const prefix = head.length > 0 ? head.join("，") + "：" : "";
  const why = rec.lastError ? "（" + rec.lastError + "）" : "";

  if (rec.grabbedName !== null) {
    // 拿在手上但没穿上：如实说，别说成穿好了。
    return ctx.done(prefix + tally + "，拿上了 " + rec.grabbedName + " 但没穿上，" + verdict + why);
  }

  const seenText = cfg.shoesSeen > 0
    ? "看见 " + cfg.shoesSeen + " 双能穿的鞋，一双也没弄到脚上"
    : "一双能穿的鞋都没看见";
  const tail = enterBuildings && cfg.searched <= 1
    ? "，也只来得及搜这一栋"
    : "";
  return ctx.done(prefix + tally + "，" + seenText + tail + "，" + verdict + why);
}
