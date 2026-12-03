/**
 * lib/travel.js —— 长途移动的唯一一份实现：先按目标算 8 向罗盘方位，再用 nav_head 一小段一小段推进。
 *
 * ── 为什么 nav_goto 不能当主力（同一代同一现场，连续实测）────────────
 * 一、三只僵尸 targetsPlayer 追到 5.9 米，nav_goto 连发三次全 nav_failed
 *    （control.navGuard threat=true / bleed=true / interrupts=141），一步没动；
 *    换 nav_head{dir:'N', dist:18, run:true} 立刻生效，从 2171,6068 跑到 2186,6017。
 * 二、僵尸全脱锁到 52 米外、附近零威胁时，nav_goto 到 2185,6010 依然 nav_failed，
 *    同一现场 nav_head 每次成功。
 * 三、threatGuard:false / bleedGuard:false 都传过，不是护栏参数问题。
 * 四、march 自己的报告也印证：34 段里落点段（nav_goto）失败 3 段、方位段（nav_head）全成功。
 *
 * 结论：nav_goto 要的是「目标那一格」本身可站立、可寻路，被墙 / 矮栏 / 门槛吃掉就整趟否掉；
 * nav_head 只要一个方位，被挡住的永远是「那一格」，不是「那个方向」。
 * 第 3、4、6 代都死在「反复下发走不动的移动令」上，所以这里的顺序定死：
 *   **nav_head 是首选，nav_goto 只在 nav_head 连续失败 HEAD_STRIKES 次之后兜底试一次。**
 *
 * ── 位移一律回读，绝不信 accepted ──────────────────────────────
 * 桥回的 ok 只代表「意图被接受」。每一段都量真实坐标，量不到位移就当这一段没走成，
 * 然后才轮到兜底，绝不在同一个点上原地重试。
 * 等待统一走 lib.waitUntil（只打浮字、不碰身体），不会把正在跑的移动顶掉。
 *
 * ── 地标：宏观目的地也归这里（第 39 代）────────────────────────────
 * raw.landmarks 稳定给出 400 格内的城镇地标（kind / name / x / y / distance / direction / value）。
 * 「去哪个镇、哪栋楼」这件事的判据（哪个地标值得跑一趟）和「怎么走过去」一样，只该有一份实现，
 * 所以地标的**价值表与选点**都住在本文件：
 *   · landmarkValueOf / landmarkKindValue —— 一个地标值多少分（种类表 + value 文字里的线索）；
 *   · landmarkScore / rankLandmarks      —— 加上「偏好种类」与「距离代价」之后排序；
 *   · pickLandmark(signals, preferKinds)  —— 技能选宏观目的地的唯一入口；
 *   · landmarkText                        —— 一句人话（名字 + 距离 + 方位），摘要与浮字共用。
 * perception/view.js 的 landmarksTop 与任何技能的选点都只调这几个函数，
 * 谁也不许在别处再写第二张价值表 —— 两张表就是两个结论，那是本站反复踩过的坑。
 *
 * ── 谁在用 ────────────────────────────────────────────────────
 * skills/march.js 的每一段都从这里取方位与步长；任何要走远路的技能都该用 advance()，
 * 不要自己写「nav_goto 一个远点」——那是这台桥上最不稳的一脚。
 * 要挑宏观目的地（去超市、去学校、去警察局）时用 pickLandmark()，不要再自己比距离。
 */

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

/** 一段的格数：8 格是导航还敢接的尺度，12 格是一段能换来的最大便宜。 */
export const LEG_MIN = 8;
export const LEG_MAX = 12;
const DEFAULT_LEG = 10;

/** 回读位移低于这个值就当「这一段没走成」。 */
const MIN_PROGRESS = 0.5;
/** 一段走不到 1 格，不算前进（对停滞判据而言）。 */
const STALL_PROGRESS = 1;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 4;

/** nav_head 连续失败这么多次，才用 nav_goto 兜底试一次。 */
const HEAD_STRIKES = 2;
/** nav_goto 兜底用的落点容差与租约。 */
const GOTO_ARRIVAL = 2;
const GOTO_TIMEOUT_MS = 8000;

/** 耐力低于这个值就别跑：跑起来只会把最后一点体力烧光，还换不来速度。 */
const LOW_ENDURANCE = 0.3;

/** 连续这么多段几乎没挪动，就认「推不动了」，别在原地耗到天亮。 */
const STALL_LIMIT = 3;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
export function positionOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
export function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 方位字母 → 中文，只给浮字用。 */
export function dirTextOf(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "北";
}

/** 从一点到另一点的 8 向罗盘方位（COMPASS 字母，nav_head 直接收）。 */
export function compassTo(from, to) {
  const origin = { x: num(from && from.x, 0), y: num(from && from.y, 0) };
  const goal = { x: num(to && to.x, 0), y: num(to && to.y, 0) };
  return lib.bearingBetween(origin, goal);
}

/**
 * 行军时该不该停下来：真实威胁（追我 / 够得到 / 同屋）最近的距离，
 * 再补一条「引擎视线里看得见、站着、又进了 limit」——看不见的近处僵尸在墙那边。
 * 取不到数值一律返回 Infinity，绝不因为缺数据就把人钉在原地。
 */
export function dangerOf(raw, limit) {
  const bound = Number.isFinite(Number(limit)) ? Number(limit) : Infinity;
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let best = Infinity;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const distance = Number(shared.nearestOf(raw));
    if (Number.isFinite(distance)) best = distance;
  } else {
    for (const zombie of zombies) {
      if (!zombie) continue;
      const hostile = zombie.targetsPlayer === true
        || zombie.meleeReachable === true
        || (zombie.sameBuilding === true && zombie.sameRoom === true);
      if (!hostile) continue;
      const distance = Number(zombie.distance);
      if (Number.isFinite(distance) && distance < best) best = distance;
    }
  }

  for (const zombie of zombies) {
    if (!zombie) continue;
    if (zombie.knockedDown === true) continue;
    if (zombie.visible !== true) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance) || distance > bound) continue;
    if (distance < best) best = distance;
  }
  return best;
}

/** 这一段跑不跑：耐力见底就快走。 */
export function runAllowed(raw) {
  const endurance = Number(((raw || {}).state || {}).endurance);
  if (!Number.isFinite(endurance)) return true;
  return endurance >= LOW_ENDURANCE;
}

/**
 * 规划一段（纯函数，不动身体）：
 *   { origin, remaining, dir, dist, run, waypoint, floor }
 * 方位是「从我到目标」的罗盘方位，步长按耐力在 8~12 之间收放，
 * 落点只用于兜底的 nav_goto —— 首选永远只下发方位。
 */
export function legOf(raw, target, options) {
  const opts = options || {};
  const origin = positionOf(raw);
  const goal = { x: num(target && target.x, 0), y: num(target && target.y, 0) };
  const remaining = lib.distanceBetween(origin, goal);
  const dir = lib.bearingBetween(origin, goal);
  const unit = lib.unitVector(dir);

  const preferred = lib.clamp(num(opts.step, DEFAULT_LEG), LEG_MIN, LEG_MAX);
  const endurance = Number(((raw || {}).state || {}).endurance);
  const stamina = Number.isFinite(endurance) ? lib.clamp(endurance, 0, 1) : 1;
  const span = Math.round(lib.clamp(LEG_MIN + (preferred - LEG_MIN) * stamina, LEG_MIN, LEG_MAX));
  const dist = Math.max(1, Math.min(span, Math.ceil(remaining)));

  let waypointX = Math.round(origin.x + unit.x * dist);
  let waypointY = Math.round(origin.y + unit.y * dist);
  // 落点被四舍五入吃回脚下这一格时，至少往前迈一格，别下个「原地」的令。
  if (waypointX === Math.round(origin.x) && waypointY === Math.round(origin.y)) {
    waypointX = Math.round(origin.x + unit.x);
    waypointY = Math.round(origin.y + unit.y);
  }

  let run = runAllowed(raw);
  if (opts.run === false) run = false;
  if (opts.run === true && !Number.isFinite(endurance)) run = true;

  return {
    origin: origin,
    remaining: remaining,
    dir: dir,
    dist: dist,
    run: run,
    waypoint: { x: waypointX, y: waypointY },
    floor: floorOf(raw, 0)
  };
}

/* ── 地标：宏观目的地（第 39 代）──────────────────────────────── */

/**
 * 地标的种类价值：数字越大越值得为它走一趟。
 *
 * 这张表**全仓只有这一份**。perception 的 landmarksTop、技能挑目的地，
 * 全都问 landmarkValueOf / rankLandmarks / pickLandmark；谁都不许在别处再写第二张表 ——
 * 「同一个背包、同一帧、两处相反的结论」是这个仓库反复吃过亏的病。
 *
 * 现场实测的 kind 就是英文小写（church / junkyard / school / supermarket / police），
 * name 是中文（教堂 / 废车场/汽修 / 学校 / 超市 / 警察局）。
 * 表按 kind 查；陌生 kind 给默认值（见 LANDMARK_KIND_DEFAULT），
 * 绝不判成 0 —— 0 的语义是「不值得去」，而「不认识」不是「不值得」。
 *
 * 排序理由（都是「能不能活下去」这一条线上的）：
 *   · 超市 / 杂货店 / 便利店最高：食物与水一次补齐（现场 raw.landmarks.value 就写着
 *     「大量食物、罐头与水」）；
 *   · 学校紧随其后：食堂食物 + 大书包（能背得更多 = 后面每一趟都受益）；
 *   · 药店 / 医院 / 医务室：包扎用品与止痛药，伤口感染的唯一解；
 *   · 警察局 / 消防局：枪械弹药、防弹衣、警棍；
 *   · 废车场 / 五金店 / 仓库：工具、千斤顶、电池（撬门、修车、找钥匙）；
 *   · 教堂 / 公园 / 酒吧这类「清静歇脚点」垫底：能睡一觉，但换不来补给。
 */
export const LANDMARK_KIND_VALUE = {
  supermarket: 100,
  grocery: 95,
  convenience: 80,
  school: 90,
  pharmacy: 85,
  medical: 80,
  hospital: 85,
  police: 70,
  fire: 55,
  hardware: 55,
  junkyard: 55,
  storage: 50,
  restaurant: 45,
  gasstation: 45,
  bar: 35,
  church: 35,
  house: 30,
  park: 20
};

/** 不认识的 kind 给这个分：既不当成垃圾，也不当成宝。 */
const LANDMARK_KIND_DEFAULT = 40;

/** 命中调用方给的偏好种类时加多少分：够大，能顶过种类之间的差距。 */
export const LANDMARK_PREFER_BONUS = 60;

/** 每远 1 米扣多少分：100 米大约换掉一个「废车场 vs 教堂」的档次。 */
export const LANDMARK_DISTANCE_COST = 0.15;

/** value / name 文字里的线索最多加这么多分，避免一句话把分堆爆。 */
const LANDMARK_HINT_CAP = 20;

/**
 * 现成的偏好清单，给技能直接拿去当 preferKinds 用。
 * 「缺吃缺喝」和「缺药」「缺家伙」是三件事，技能自己按现场选一组。
 */
export const LANDMARK_FOOD_KINDS = ["supermarket", "grocery", "convenience", "school", "restaurant"];
export const LANDMARK_MEDICAL_KINDS = ["pharmacy", "medical", "hospital"];
export const LANDMARK_GEAR_KINDS = ["police", "fire", "hardware", "junkyard", "storage"];

/**
 * value 文字里的线索。raw.landmarks.value 是给人看的一句话
 * （「工具、千斤顶、电池与车钥匙」「枪械弹药、警棍、防弹衣」「大书包、图书杂志、食堂食物」），
 * 它本身就带着「这里能拿到什么」，所以按关键词再加一笔分。
 */
const LANDMARK_HINTS = [
  { re: /食物|食品|罐头|面包|粮食|食堂|food/i, bonus: 15 },
  { re: /水|饮水|water/i, bonus: 12 },
  { re: /医疗|药|绷带|消毒|medical|bandage|pill/i, bonus: 12 },
  { re: /枪|弹药|武器|防弹|gun|ammo|weapon|armou?r/i, bonus: 10 },
  { re: /工具|千斤顶|电池|tool|battery|jack/i, bonus: 6 }
];

/** 这个地标的种类名：kind 优先，没有就用 name（中文名对不上表，会落到默认分）。 */
export function landmarkKindOf(landmark) {
  if (!landmark || typeof landmark !== "object") return "";
  const kind = String(landmark.kind === undefined || landmark.kind === null ? "" : landmark.kind)
    .trim().toLowerCase();
  if (kind !== "") return kind;
  return String(landmark.name === undefined || landmark.name === null ? "" : landmark.name)
    .trim().toLowerCase();
}

/** 只按种类表取值；陌生种类给默认分，绝不返回 0。 */
export function landmarkKindValue(kind) {
  const key = String(kind === undefined || kind === null ? "" : kind).trim().toLowerCase();
  const value = LANDMARK_KIND_VALUE[key];
  return Number.isFinite(value) ? value : LANDMARK_KIND_DEFAULT;
}

/** value / name 里的关键词加成（封顶 LANDMARK_HINT_CAP）。 */
function landmarkHintBonus(landmark) {
  if (!landmark || typeof landmark !== "object") return 0;
  const value = landmark.value === undefined || landmark.value === null ? "" : String(landmark.value);
  const name = landmark.name === undefined || landmark.name === null ? "" : String(landmark.name);
  const text = (value + " " + name).trim();
  if (text === "") return 0;
  let bonus = 0;
  for (const hint of LANDMARK_HINTS) {
    if (hint.re.test(text)) bonus += hint.bonus;
  }
  return Math.min(LANDMARK_HINT_CAP, bonus);
}

/**
 * 一个地标值多少分。**唯一口径**：
 *   · value 是**真的数字**时直接用（上游要是给了权重，那就是权威）；
 *   · 否则按 kind 查 LANDMARK_KIND_VALUE；
 *   · 再叠上 value / name 文字里的线索加成。
 *
 * 注意绝不写 `Number(landmark.value) || 0`：Number(null) === 0、Number("工具…") 是 NaN，
 * 两种都会把「一句话描述」读成一个假的 0 分，那正是本站反复踩过的数感债。
 */
export function landmarkValueOf(landmark) {
  if (!landmark || typeof landmark !== "object") return 0;
  const raw = landmark.value;
  const base = typeof raw === "number" && Number.isFinite(raw)
    ? raw
    : landmarkKindValue(landmarkKindOf(landmark));
  return lib.roundNumber(base + landmarkHintBonus(landmark), 2);
}

/** 偏好清单规整成数组：认数组、也认单个字符串；其余一律当「没有偏好」。 */
function preferListOf(preferKinds) {
  if (Array.isArray(preferKinds)) return preferKinds;
  if (typeof preferKinds === "string" && preferKinds.trim() !== "") return [preferKinds];
  return lib.asList(preferKinds);
}

/** 这个地标的种类在不在偏好清单里（大小写不敏感）。 */
export function landmarkPrefers(preferKinds, kind) {
  const list = preferListOf(preferKinds);
  if (list.length === 0) return false;
  const key = String(kind === undefined || kind === null ? "" : kind).trim().toLowerCase();
  if (key === "") return false;
  for (const one of list) {
    const want = String(one === undefined || one === null ? "" : one).trim().toLowerCase();
    if (want !== "" && want === key) return true;
  }
  return false;
}

/**
 * 一个地标的排序分：value(种类价值 + 线索) + 偏好加成 − 距离代价 × 米数。
 * options: { distanceCost, preferBonus }（缺省用本文件的两个常量）。
 * 距离读不到就不扣分（缺数据不许把一个地标判死，也不许凭空加分）。
 */
export function landmarkScore(landmark, preferKinds, options) {
  const opts = options || {};
  const cost = Number.isFinite(Number(opts.distanceCost)) ? Number(opts.distanceCost) : LANDMARK_DISTANCE_COST;
  const bonus = Number.isFinite(Number(opts.preferBonus)) ? Number(opts.preferBonus) : LANDMARK_PREFER_BONUS;
  const prefer = landmarkPrefers(preferKinds, landmarkKindOf(landmark)) ? bonus : 0;
  const distance = Number(landmark && landmark.distance);
  const span = Number.isFinite(distance) && distance > 0 ? distance : 0;
  return lib.roundNumber(landmarkValueOf(landmark) + prefer - cost * span, 2);
}

function landmarkDistanceRank(landmark) {
  const distance = Number(landmark && landmark.distance);
  return Number.isFinite(distance) ? distance : Infinity;
}

function landmarkNameOf(landmark) {
  const name = landmark && landmark.name;
  if (typeof name === "string" && name !== "") return name;
  const kind = landmarkKindOf(landmark);
  return kind === "" ? "" : kind;
}

/**
 * 按分排序（分高的先；同分时近的先，再同分按名字），返回**同一批对象**、不新造第二套形状。
 * 纯函数、不动身体、不读 raw：给 perception 的 landmarksTop 与技能选点共用。
 */
export function rankLandmarks(landmarks, preferKinds, options) {
  const list = lib.asList(landmarks);
  if (list.length === 0) return [];
  const rows = [];
  for (const one of list) {
    if (!one || typeof one !== "object") continue;
    rows.push({
      landmark: one,
      score: landmarkScore(one, preferKinds, options),
      distance: landmarkDistanceRank(one),
      name: landmarkNameOf(one)
    });
  }
  rows.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (left.distance !== right.distance) return left.distance - right.distance;
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });
  const out = [];
  for (const row of rows) out.push(row.landmark);
  return out;
}

/** 去重用的键：有 id 用 id，没有 id 用「坐标 + 名字」。 */
function landmarkKeyOf(landmark) {
  const id = landmark && landmark.id;
  if (id !== undefined && id !== null && String(id) !== "") return "id:" + String(id);
  const x = Number(landmark && landmark.x);
  const y = Number(landmark && landmark.y);
  return "xy:" + (Number.isFinite(x) ? Math.round(x) : "?") + ","
    + (Number.isFinite(y) ? Math.round(y) : "?") + ":" + landmarkNameOf(landmark);
}

/**
 * 候选集：signals.landmarks（按距离，最多 5 条）+ signals.landmarksTop（按价值，最多 3 条）
 * 合起来按 id / 坐标去重。两份都看，是因为「最近的 5 条」和「最值的 3 条」不一定是同一批人：
 * 只看距离会漏掉那个值钱的，只看价值会漏掉候选之外那些还行的。
 */
export function landmarkCandidates(signals) {
  const root = signals || {};
  const out = [];
  const seen = {};
  for (const group of [root.landmarks, root.landmarksTop]) {
    for (const one of lib.asList(group)) {
      if (!one || typeof one !== "object") continue;
      const key = landmarkKeyOf(one);
      if (seen[key] === true) continue;
      seen[key] = true;
      out.push(one);
    }
  }
  return out;
}

/**
 * 把一个地标变成「技能可以直接拿去当目的地」的形状：
 * { name, kind, x, y, z, distance, direction, value, score, preferred }
 *
 * z 由调用方给（地标没有楼层；默认 null，意思是「按我脚下这一层算」）。
 * x / y 不是有限数字时不在这里过滤 —— 那是 pickLandmark 的活，这个函数只负责翻译。
 */
export function landmarkTarget(landmark, preferKinds, options) {
  const opts = options || {};
  const z = Number(opts.z);
  const distance = Number(landmark && landmark.distance);
  const direction = landmark && landmark.direction;
  const kind = landmarkKindOf(landmark);
  return {
    name: landmarkNameOf(landmark) || "地标",
    kind: kind,
    x: Number(landmark && landmark.x),
    y: Number(landmark && landmark.y),
    z: Number.isFinite(z) ? z : null,
    distance: Number.isFinite(distance) ? lib.roundNumber(distance, 1) : null,
    direction: typeof direction === "string" && direction !== "" ? direction : null,
    value: landmarkValueOf(landmark),
    score: landmarkScore(landmark, preferKinds, opts),
    preferred: landmarkPrefers(preferKinds, kind)
  };
}

/**
 * 挑一个宏观目的地。技能选「去哪个镇 / 哪栋楼」只该走这一个入口。
 *
 *   pickLandmark(signals, preferKinds, options)
 *     · signals      —— perception 的 project 结果里的 signals（读 landmarks / landmarksTop 两份）；
 *     · preferKinds  —— 偏好种类列表（例如缺吃缺喝时传 LANDMARK_FOOD_KINDS，
 *                       现场就是「优先超市与学校」：["supermarket", "school"]）；
 *                       命中就加 LANDMARK_PREFER_BONUS 分，**不是硬过滤**（除非 options.onlyPreferred）；
 *     · options      —— { z, maxDistance, onlyPreferred, distanceCost, preferBonus }。
 *
 * 返回 { name, kind, x, y, z, distance, direction, value, score, preferred }，挑不出来返回 null。
 * 硬条件只有一条：坐标必须是真的数字 —— 没有坐标的地标当不了目的地。
 * maxDistance 只在调用方真的给了正数时才生效（缺数据不许替调用方做决定）。
 */
export function pickLandmark(signals, preferKinds, options) {
  const opts = options || {};
  const maxDistance = Number(opts.maxDistance);
  const onlyPreferred = opts.onlyPreferred === true;
  const usable = [];
  for (const one of landmarkCandidates(signals)) {
    const x = Number(one.x);
    const y = Number(one.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const kind = landmarkKindOf(one);
    if (onlyPreferred && !landmarkPrefers(preferKinds, kind)) continue;
    const distance = Number(one.distance);
    if (Number.isFinite(maxDistance) && maxDistance > 0
      && Number.isFinite(distance) && distance > maxDistance) continue;
    usable.push(one);
  }
  if (usable.length === 0) return null;
  const ranked = rankLandmarks(usable, preferKinds, opts);
  if (ranked.length === 0) return null;
  return landmarkTarget(ranked[0], preferKinds, opts);
}

/**
 * 一句人话：「超市 157m 西北」。名字 + 距离 + 方位，缺哪一项就不写哪一项，
 * 绝不拼出「undefinedm」这种假线索。摘要与技能浮字共用这一份写法。
 */
export function landmarkText(landmark) {
  if (!landmark || typeof landmark !== "object") return "";
  const name = landmarkNameOf(landmark) || "地标";
  const distance = Number(landmark.distance);
  const span = Number.isFinite(distance) ? " " + Math.round(distance) + "m" : "";
  const direction = landmark.direction;
  const where = typeof direction === "string" && direction !== "" ? " " + direction : "";
  return name + span + where;
}

/**
 * 回读位移。桥可能只回执「意图被接受」，所以量到没动时先让几帧再量一次
 * —— lib.waitUntil 只打浮字、不碰身体，不会顶掉正在跑的移动。
 * 返回真实位移（格），量不到就是 0。
 */
export function* settle(ctx, before, rounds) {
  const total = Math.max(1, Math.round(num(rounds, SETTLE_ROUNDS)));
  const measured = () => lib.distanceBetween(before, positionOf(ctx.raw() || {}));
  let moved = measured();
  if (moved >= MIN_PROGRESS) return moved;

  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(ctx, () => measured() >= MIN_PROGRESS, total);
    return measured();
  }
  for (let round = 0; round < total; round += 1) {
    yield ctx.emit("", "act");
  }
  return measured();
}

/**
 * 长途推进的主体。每一段：
 *   ① nav_head{dir, dist(8~12), run} —— 首选，只给方位；
 *   ② 回读坐标，量到真位移才算这一段走成了；
 *   ③ nav_head 连续失败 HEAD_STRIKES 次，才用 nav_goto 兜底试一次落点
 *      （照样关掉 threatGuard / bleedGuard：2.8 格内有僵尸就不许起步的那道锁，
 *       正好在最该跑的时候把人钉在原地）；
 *   ④ 连续几段都推不动就收手，把「走不出去」如实报上去。
 *
 * options: { step, maxHops, arriveRadius, stopDist, run, allowHop, allowWindow }
 * 返回：{ ok, stoppedBy, hops, headHops, gotoHops, blockedHops, walked, lastError,
 *         start, end, remaining, net }
 *   stoppedBy ∈ arrived / zombie / stall / hops / no_target
 */
export function* advance(ctx, target, options) {
  const opts = options || {};
  const goal = { x: Number(target && target.x), y: Number(target && target.y) };
  const start = positionOf(ctx.raw() || {});
  if (!Number.isFinite(goal.x) || !Number.isFinite(goal.y)) {
    return {
      ok: false,
      stoppedBy: "no_target",
      hops: 0,
      headHops: 0,
      gotoHops: 0,
      blockedHops: 0,
      walked: 0,
      lastError: "没有目标坐标",
      start: start,
      end: start,
      remaining: Infinity,
      net: 0
    };
  }

  const step = num(opts.step, DEFAULT_LEG);
  const maxHops = Math.max(1, Math.round(num(opts.maxHops, 60)));
  const arriveRadius = Math.max(0, num(opts.arriveRadius, 2));
  const stopDist = Math.max(0, num(opts.stopDist, 0));
  const allowHop = opts.allowHop !== false;
  const allowWindow = opts.allowWindow === true;
  const forcedRun = opts.run === false ? false : null;

  let hops = 0;
  let headHops = 0;
  let gotoHops = 0;
  let blockedHops = 0;
  let walked = 0;
  let stalls = 0;
  let headFails = 0;
  let lastError = "";
  let stoppedBy = "hops";

  for (let hop = 0; hop < maxHops; hop += 1) {
    const raw = ctx.raw() || {};
    const origin = positionOf(raw);
    const remaining = lib.distanceBetween(origin, goal);

    if (remaining <= arriveRadius) {
      stoppedBy = "arrived";
      break;
    }
    // 看得见 / 追着我的僵尸进了 stopDist：立刻收手，身体交回护栏。
    if (stopDist > 0 && dangerOf(raw, stopDist) < stopDist) {
      stoppedBy = "zombie";
      break;
    }

    const leg = legOf(raw, goal, { step: step, run: forcedRun === null ? undefined : forcedRun });
    let moved = 0;
    let via = "none";

    // ① 首选：只给方位。被挡住的永远是「那一格」，不是「那个方向」。
    const head = yield ctx.call("nav_head", { dir: leg.dir, dist: leg.dist, run: leg.run });
    moved = yield* settle(ctx, origin);
    if (moved >= MIN_PROGRESS) {
      via = "head";
      headFails = 0;
    } else {
      headFails += 1;
      lastError = head && head.error ? String(head.error) : "方位没走动";
    }

    // ② 兜底：方位连续失败，才试一次落点。这是全仓唯一允许 nav_goto 的地方。
    if (via === "none" && headFails >= HEAD_STRIKES) {
      headFails = 0;
      yield ctx.emit("按" + dirTextOf(leg.dir) + "走不动，改用落点试一次", "warn");
      const fallback = yield ctx.call("nav_goto", {
        x: leg.waypoint.x,
        y: leg.waypoint.y,
        z: leg.floor,
        run: leg.run,
        allowHop: allowHop,
        allowWindow: allowWindow,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: GOTO_ARRIVAL,
        timeoutMs: GOTO_TIMEOUT_MS
      });
      moved = yield* settle(ctx, origin);
      if (moved >= MIN_PROGRESS) {
        via = "goto";
      } else if (fallback && fallback.error) {
        lastError = String(fallback.error);
      }
    }

    hops += 1;
    walked += moved;
    if (via === "head") headHops += 1;
    else if (via === "goto") gotoHops += 1;
    if (moved < MIN_PROGRESS) blockedHops += 1;

    if (moved >= STALL_PROGRESS) {
      stalls = 0;
      if (hops % 3 === 0) {
        const left = lib.distanceBetween(positionOf(ctx.raw() || {}), goal);
        yield ctx.emit("还剩 " + Math.round(left) + " 格", "act");
      }
    } else {
      stalls += 1;
      if (stalls >= STALL_LIMIT) {
        stoppedBy = "stall";
        break;
      }
    }
  }

  const end = positionOf(ctx.raw() || {});
  const remainingNow = lib.distanceBetween(end, goal);
  return {
    ok: remainingNow <= arriveRadius,
    stoppedBy: stoppedBy,
    hops: hops,
    headHops: headHops,
    gotoHops: gotoHops,
    blockedHops: blockedHops,
    walked: walked,
    lastError: lastError,
    start: start,
    end: end,
    remaining: remainingNow,
    net: lib.distanceBetween(start, end)
  };
}

export const CONSTANTS = {
  LEG_MIN: LEG_MIN,
  LEG_MAX: LEG_MAX,
  MIN_PROGRESS: MIN_PROGRESS,
  STALL_PROGRESS: STALL_PROGRESS,
  SETTLE_ROUNDS: SETTLE_ROUNDS,
  HEAD_STRIKES: HEAD_STRIKES,
  GOTO_ARRIVAL: GOTO_ARRIVAL,
  GOTO_TIMEOUT_MS: GOTO_TIMEOUT_MS,
  LOW_ENDURANCE: LOW_ENDURANCE,
  STALL_LIMIT: STALL_LIMIT,
  LANDMARK_PREFER_BONUS: LANDMARK_PREFER_BONUS,
  LANDMARK_DISTANCE_COST: LANDMARK_DISTANCE_COST,
  LANDMARK_HINT_CAP: LANDMARK_HINT_CAP
};
