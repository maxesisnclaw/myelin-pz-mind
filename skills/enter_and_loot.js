/**
 * Coroutine skill: 从 doors 里挑一扇能走的门自己走进屋，然后在屋里翻柜子。
 *
 * ── 为什么不用 nav_enter ────────────────────────────────────────
 * 现场实证：这一代 Stanford Kirk 想进 buildingId 15 那栋房子，
 * nav_enter 连续两次被拒，error 是 parameter must be a finite number ——
 * 它只收数字 buildingDefId，而 doors 里给的 id 是字符串（"6473958824083494"），
 * 直接传进去永远过不了参数校验。同一扇门 barricaded=false、locked=false，
 * 本来就是能走的。
 * 所以这里**一次都不调 nav_enter**：门在哪、门怎么开，全从 doors 里读。
 *
 * ── 这一版修的账：开门前先硬解一次锁 ───────────────────────────
 * 旧的 openDoor 是「open 不行就 unlock 再 open」——**完全不问身上有没有对得上的钥匙**。
 * 这就是 building 16 那四条 cancelled 的来源：南侧四扇门 locked:true，
 * 挨个 nav_approach → door_toggle(unlock) → door_toggle(open)，
 * state.recentActions 里 seq27/28/30/32 连续四条 ISLockDoor outcome 全是 cancelled，
 * 没有钥匙游戏连动作都不肯做完。四扇门、四趟步法、四条废动作，白跑。
 * 本世代现场（building 18 livingroom，六处出入口）同样说明问题：
 *   · window:2152,6086（可翻、3 米）、window:2155,6093（可翻、5 米）—— 这两扇是正解；
 *   · door:2152,6094 等三扇门 locked:true，身上没有任何能对得上的钥匙。
 * 现在的规矩（判据只有 lib/doors 这一份）：
 *   · 挑入口一律走 lib/doors.pickEntries / entryVerdict，锁着又没对得上钥匙的门
 *     根本进不了候选，**一步都不走过去、一条 unlock 都不发**；
 *   · unlock 只在判词是 key（真握着对得上的钥匙）时才发一次，并回读 locked；
 *   · 窗走 climb_window(objectKey)，门走 door_toggle(objectKey)；
 *   · 收尾用 lib/doors.failureText 如实说清是「门锁着没钥匙」还是「门窗全被钉死」。
 *
 * ── 到门口为什么要三级退化 ──────────────────────────────────────
 * 同一现场：nav_approach 到门 (2174,6089) 报 nav_failed ——
 * 不是门不存在，而是导航挑不出「门边那一格」就把整趟否掉。
 * 所以到门口分三级，一级不行就下一级，绝不原地重试同一个点：
 *   ① nav_approach 到门，回读「离门 2.2 格内」；
 *   ② 不行就 nav_goto 到门旁边的一格（先试靠我这一侧的，再试对角、垂直）；
 *   ③ 再不行就 nav_head 朝门的方向走一段 —— 方位不挑落点，
 *     被挡住的永远是那一格，不是那个方向（march 记过这条）。
 *
 * ── 进屋的判据 ─────────────────────────────────────────────────
 * 门开了不等于人进去了。落点优先用门自带的 insideSquare，
 * 没有就按「从门往屋里那一侧推一格」推算（x±1 / y±1，再兜几个邻格）；
 * 每走一格都回读 state.isOutside / buildingId / roomName，
 * 只有真的翻成室内才算进屋，才回身关门。
 *
 * ── 失败的处置：continue，不 return ────────────────────────────
 * 到不了门口 → 还是试开门、试走进去；走不进去 → 还是把够得着的柜子翻了。
 * 每一件小事（这扇门、这只箱子、这一件货）失败都只跳过它自己，
 * 整趟只在「人死了」「僵尸 meleeReachable」「一处能走的入口都没有」这三种情况下收手。
 * 僵尸 meleeReachable 是硬红线：立刻中止，先从进来的那扇门退出去（导航护栏关掉，
 * 别被自己的护栏钉在屋里），窗能翻就翻，最后才按方位硬走。
 *
 * ── 这一版补的一笔：布料在自己的白名单里被筛掉 ──────────────────
 * lib/loot.js 新增了 fabric 档（抹布、袜子、旧 T 恤这些能撕成布条的衣物），
 * 可这个技能的 TAKE_TIERS 白名单只有 medical / water / tool / food 四档：
 * tierOf 明明给出了 "fabric"，到了白名单这一步又被挡回去 ——
 * 于是洗衣房里两块 Base.DishCloth 抹布、Base.Socks 长袜照样一件都不搬。
 * 现在白名单加进 fabric，本地兜底的次序表、类别判定、装得下判据也同步补上。
 */

export const SKILL_META = {
  name: "enter_and_loot",
  description:
    "Enter a building without nav_enter: ask lib/doors which opening is actually usable (barricaded " +
    "entries and doors locked without a matching carried key are excluded, and a door is only unlocked " +
    "when lib/doors says the carried key really matches it), get to it (nav_approach, then nav_goto an " +
    "adjacent tile, then nav_head), climb windows with climb_window or open doors with door_toggle, " +
    "step onto the inside square, shut it behind, then take medical supplies, rippable cloth, water, " +
    "food and weapons out of every container in reach; abort and leave the building the moment a " +
    "zombie is meleeReachable. The final report spells out whether the way in was blocked by " +
    "'locked without a key' or by 'everything boarded up'.",
  params: {
    x: "door tile x; pass it together with y to aim at a known door (doors are only listed a few tiles around you)",
    y: "door tile y",
    maxDist: "ignore listed doors farther than this many tiles (default 20)",
    lootRadius: "only open containers within this many tiles (default 6)",
    maxTakes: "stop after this many pick-ups (default 8)",
    rounds: "hard cap on container rounds inside the building (default 16)",
    maxWeightRatio: "soft looting budget as a fraction of carrying capacity (default 0.9)",
    abortDist: "also leave at once if a real threat is closer than this, in metres (default 2.5)"
  }
};

/** 站在这个距离内就算「到门口了」，够得着门把。 */
const NEAR_DOOR = 2.2;
/** 伸手够得着容器的距离（格）。 */
const REACH = 1.6;
/** nav_goto 的落点容差、租约。 */
const GOTO_ARRIVAL = 1;
const GOTO_TIMEOUT_MS = 8000;
/** 方位兜底时一脚走多远（格）。 */
const HEAD_DIST = 6;
/** 挪完一步后等几帧回读（只打空浮字，不碰身体）。 */
const SETTLE_ROUNDS = 4;
/** 搬运落地回读最多等几回合；催一次之后再等几回合。 */
const CONFIRM_ROUNDS = 8;
const RETRY_ROUNDS = 4;
/** 连续这么多件确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 握武器最多重试几次（装备是异步的）。 */
const EQUIP_TRIES = 3;
/** 医疗/布料以外的小件，允许跨过软性预算的极限重量。 */
const TINY_ITEM = 0.25;
/** 布料档里轻到「顺手就能塞进包」的极限重量（公斤）。 */
const FABRIC_FREE_WEIGHT = 0.5;
const DEFAULT_MAX_DIST = 20;
const DEFAULT_LOOT_RADIUS = 6;
const DEFAULT_MAX_TAKES = 8;
const DEFAULT_ROUNDS = 16;
/** 真实威胁贴到这个距离以内也立刻撤（米）。 */
const ABORT_DIST = 2.5;
/** 进屋最多试几个推算出来的门内格子。 */
const MAX_INSIDE_TRIES = 4;
/** 到门口最多试几个相邻格。 */
const MAX_AROUND_TRIES = 4;
/** 一处入口最多试几个候选（门和窗一起算）。 */
const MAX_CANDIDATES = 6;
/** 逃跑时一次挑几个候选（窗优先，给宽一点）。 */
const ESCAPE_CANDIDATES = 8;

/**
 * 只搬这几类：医疗 / 布料 / 水 / 武器（工具档）/ 食物。容器这趟不背。
 * 布料必须在这里 —— 否则 lib.loot 判出来的 "fabric" 到了白名单又被筛掉。
 */
const TAKE_TIERS = { medical: true, fabric: true, water: true, tool: true, food: true };

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;
const TOOL_WORDS =
  /knife|axe|machete|hammer|crowbar|screwdriver|saw|wrench|tinopener|canopener|bottleopener|scissors|shovel|spear|cleaver|club|bat\b|刀|斧|锤|撬棍|螺丝刀|锯|扳手|管钳|开罐器|剪刀|铲|撬/i;
const FABRIC_WORDS =
  /dish ?cloth|towel|sheets?\b|t ?shirt|shirt|jeans|trousers|socks?|underwear|hoodie|skirt|dresses?\b|blouse|sweater|jumper|rags?\b|抹布|衬衫|牛仔|裤|袜|毛巾|床单|内衣/i;
const FABRIC_EXCLUDE = /\brain|leather|jacket|coat|雨衣|雨披|皮革|皮衣|夹克|外套|大衣/i;
const NOT_FABRIC_WEAR =
  /\b(shoe|shoes|boot|boots|sandal|sandals|sneaker|sneakers|trainer|trainers|slipper|slippers|helmet|hat|hats|cap|beret|glasses|goggles|mask)\b|鞋|靴|帽|头盔|眼镜/i;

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

/** 取一个可能不存在的坐标：不是数字就返回 null，绝不悄悄变成 0。 */
function xyOf(value) {
  if (!value || typeof value !== "object") return null;
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 真实楼层：脚下这一层，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(fallback) ? fallback : 0;
}

function dirText(dir) {
  const shared = lib.flee;
  if (shared && typeof shared.dirText === "function") return shared.dirText(dir);
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/** 米数写成人话：4.37 → "4.4"；无穷大时写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/**
 * 门窗判据（lib/doors.js）的唯一入口。
 * 优先命名空间 lib.doors，取不到就退回扁平的 lib 本身 —— 两条路是同一套函数，
 * 这个技能不许再自己写「open 不行就 unlock」那种硬试逻辑。
 */
function doorsOf() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.entryVerdict === "function") return shared;
  return lib;
}

function doorRows(raw) {
  return lib.asList(((raw || {}).doors || {}).doors);
}

function isDoorRow(row) {
  if (!row) return false;
  const rules = doorsOf();
  const kind = rules && typeof rules.kindOf === "function" ? rules.kindOf(row) : "";
  if (kind === "door" || kind === "window") return kind === "door";
  return String(row.type || "") === "door" || String(row.class || "") === "IsoDoor";
}

function isWindowRow(row) {
  if (!row) return false;
  const rules = doorsOf();
  const kind = rules && typeof rules.kindOf === "function" ? rules.kindOf(row) : "";
  if (kind === "door" || kind === "window") return kind === "window";
  return String(row.type || "") === "window" || String(row.class || "") === "IsoWindow";
}

/**
 * 这一扇门 / 窗值不值得走过去试 —— 判据只在 lib/doors.entryVerdict 这一处。
 * 判 locked 的门（锁着、身上没有对得上的钥匙）在这里就出局。
 * 连判据都取不到时按最保守的口径办：认不出的一律不动。
 */
function verdictOf(raw, row, options) {
  const rules = doorsOf();
  if (rules && typeof rules.entryVerdict === "function") {
    const verdict = rules.entryVerdict(raw, row, options);
    if (verdict && typeof verdict === "object") return verdict;
  }
  return { ok: false, reason: "other" };
}

/** 失败种类的短标签（门锁着没钥匙 / 门窗全被钉死 / …），直接用 lib/doors 的那一份。 */
function failLabel(reason) {
  const rules = doorsOf();
  const table = rules && rules.FAIL_LABEL;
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
  const rules = doorsOf();
  if (rules && typeof rules.countReasons === "function" && typeof rules.failureText === "function") {
    return String(rules.failureText(rules.countReasons(votes)) || "");
  }
  const counts = {};
  for (const key of Object.keys(votes || {})) {
    const reason = String(votes[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
  }
  const parts = [];
  for (const reason of ["barricade", "locked", "unreachable", "blocked", "far", "other"]) {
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

/** 门的开合状态："open" / "closed" / "unknown"（key 已经不在 doors 里了）。 */
function doorState(raw, objectKey) {
  for (const row of doorRows(raw)) {
    if (!row) continue;
    if (String(row.objectKey) === String(objectKey)) return row.open === true ? "open" : "closed";
  }
  return "unknown";
}

/** 快照里这一扇门 / 窗的最新一行；不在视野里返回 null。 */
function rowNow(raw, objectKey) {
  for (const row of doorRows(raw)) {
    if (!row) continue;
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== null && state.buildingId !== undefined) return true;
  return Boolean(state.roomName);
}

/** 背包里已经有这件了吗（搬运是异步落地的，回读要用它）。 */
function carriedItem(raw, id) {
  const shared = lib.loot;
  if (shared && typeof shared.carriedItem === "function") return shared.carriedItem(raw, id);
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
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

/**
 * 贴脸判据（本技能的硬红线）：meleeReachable 一律算，
 * 另外补一条真实威胁（lib.threats 的唯一判据）进了 abortDist 也算。
 */
function meleeHit(raw, abortDist) {
  const list = lib.asList(((raw || {}).state || {}).nearestZombies);
  const shared = lib.threats;
  const limit = Number.isFinite(Number(abortDist)) ? Number(abortDist) : ABORT_DIST;
  let best = Infinity;
  for (const zombie of list) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    const value = Number.isFinite(distance) ? distance : Infinity;
    if (zombie.meleeReachable === true) {
      if (value < best) best = value;
      continue;
    }
    const hostile = shared && typeof shared.isHostile === "function"
      ? shared.isHostile(zombie)
      : (zombie.targetsPlayer === true
        || (zombie.sameBuilding === true && zombie.sameRoom === true));
    if (hostile && value < limit && value < best) best = value;
  }
  return { hit: best !== Infinity, distance: best };
}

/** 门周围的八个邻格，先排「靠我这一侧」的那一格，再排对角和垂直方向。 */
function aroundSpots(target, from) {
  const out = [];
  const cx = Math.round(num(target && target.x, 0));
  const cy = Math.round(num(target && target.y, 0));
  const push = (x, y) => {
    const rx = Math.round(Number(x));
    const ry = Math.round(Number(y));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
    if (rx === cx && ry === cy) return;
    for (const spot of out) {
      if (spot.x === rx && spot.y === ry) return;
    }
    out.push({ x: rx, y: ry });
  };

  const origin = { x: num(from && from.x, 0), y: num(from && from.y, 0) };
  const unit = lib.unitVector(lib.bearingBetween(origin, { x: cx, y: cy }));
  const stepX = unit.x >= 0 ? 1 : -1;
  const stepY = unit.y >= 0 ? 1 : -1;

  // ① 站在「门靠我这一侧」的那一格 —— 正常情况下一走就到。
  push(cx - unit.x, cy - unit.y);
  // ② 再试轴线方向与对角，把四舍五入的偏差兜住。
  if (Math.abs(unit.x) >= Math.abs(unit.y)) {
    push(cx - stepX, cy);
    push(cx - stepX, cy - stepY);
    push(cx, cy - stepY);
  } else {
    push(cx, cy - stepY);
    push(cx - stepX, cy - stepY);
    push(cx - stepX, cy);
  }
  // ③ 最后是另外两个方向，万一门被门框挤住只能从侧面贴。
  push(cx + stepX, cy);
  push(cx, cy + stepY);
  return out;
}

/**
 * 门内那一格：优先用门自带的 insideSquare，没有就按「从门往屋里推一格」推算。
 * 顺序：insideSquare → 门 + 单位向量 → 轴线方向那一格 → 其余邻格。
 */
function insideSpots(door, raw) {
  const pos = posOf(raw);
  const cx = Math.round(num(door && door.x, 0));
  const cy = Math.round(num(door && door.y, 0));
  const out = [];
  const push = (point) => {
    if (!point) return;
    const rx = Math.round(Number(point.x));
    const ry = Math.round(Number(point.y));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
    // 门自己那一格不算「门内」：站上去还可能是门外侧的门槛。
    if (rx === cx && ry === cy) return;
    for (const spot of out) {
      if (spot.x === rx && spot.y === ry) return;
    }
    out.push({ x: rx, y: ry });
  };

  push(xyOf(door && door.insideSquare));

  const gap = lib.distanceBetween(pos, { x: cx, y: cy });
  const unit = lib.unitVector(lib.bearingBetween(pos, { x: cx, y: cy }));
  const stepX = unit.x >= 0 ? 1 : -1;
  const stepY = unit.y >= 0 ? 1 : -1;
  if (gap > 0.1) push({ x: cx + unit.x, y: cy + unit.y });
  if (Math.abs(unit.x) >= Math.abs(unit.y)) push({ x: cx + stepX, y: cy });
  else push({ x: cx, y: cy + stepY });

  for (const spot of aroundSpots({ x: cx, y: cy }, pos)) push(spot);
  return out.slice(0, MAX_INSIDE_TRIES);
}

/** 「先拿谁」的次序表：lib.loot 的唯一一份，取不到用本地同一套数值。 */
function tierRankTable() {
  const shared = lib.loot;
  const table = shared && shared.TIER_RANK;
  if (table && typeof table === "object") return table;
  return { medical: 6, fabric: 5, water: 4, tool: 3, food: 2, container: 1 };
}

function subScoreOf(tier, item) {
  const shared = lib.loot;
  if (shared && typeof shared.subScore === "function") return shared.subScore(tier, item);
  return Math.min(999999, lib.densityOf(item));
}

/** 匹配用文本：下划线当空格、驼峰拆开，Base.Socks_Long 也能按词对齐。 */
function fabricText(item) {
  const raw = String((item && item.fullType) || "") + " " + String((item && item.name) || "");
  return raw.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

/** 布料档（本地兜底）：能撕成碎布条的衣物；防水外套、皮衣、鞋帽、工具都不算。 */
function localFabric(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  const text = fabricText(item);
  if (FABRIC_EXCLUDE.test(text)) return false;
  if (NOT_FABRIC_WEAR.test(text)) return false;
  if (TOOL_WORDS.test(String(item.fullType || "") + " " + String(item.name || ""))) return false;
  const clothing = String(item.category || "") === "Clothing";
  const tagged = String(item.fullType || "").indexOf("Base.") === 0 && FABRIC_WORDS.test(text);
  return clothing || tagged;
}

/** lib.loot 没就位时的兜底类别判定；返回 null 表示不值得搬。 */
function localTier(item) {
  if (!item) return null;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (item.medical && typeof item.medical === "object") return "medical";
  if (MEDICAL_WORDS.test(text)) return "medical";
  if (localFabric(item)) return "fabric";
  if (lib.fluidOf(item) > 0 || lib.holdsFluid(item)) return "water";
  const weapon = lib.weapon;
  if (weapon && typeof weapon.meleeScore === "function" && weapon.meleeScore(item) > 0) return "tool";
  if (TOOL_WORDS.test(text)) return "tool";
  if (lib.energyOf(item) > 0) return "food";
  return null;
}

function tierOf(item) {
  const shared = lib.loot;
  if (shared && typeof shared.tierOf === "function") return shared.tierOf(item);
  return localTier(item);
}

/** 这件东西是不是能握的近战武器（枪、废铁不算）。 */
function isWeaponItem(item) {
  const shared = lib.weapon;
  if (shared && typeof shared.meleeScore === "function") return shared.meleeScore(item) > 0;
  const weapon = item && item.weapon;
  if (!weapon || weapon.ranged === true) return false;
  return num(weapon.maxDamage, 0) > 0;
}

/** 这只箱子里值得搬的东西，按「类别优先级 → 类别内价值」排好。 */
function picksOf(box) {
  const rank = tierRankTable();
  const out = [];
  for (const item of lib.asList(box && box.items)) {
    if (!item) continue;
    const tier = tierOf(item);
    if (tier === null || TAKE_TIERS[tier] !== true) continue;
    if (tier === "food" && !lib.isSafeFood(item)) continue;
    out.push({
      item: item,
      tier: tier,
      weight: lib.weightOf(item),
      score: num(rank[tier], 0) * 1e6 + subScoreOf(tier, item)
    });
  }
  out.sort((left, right) => right.score - left.score);
  return out;
}

/**
 * 这一件现在装得下吗：硬线是真实 maxWeight，软线是预算。
 * 医疗品和 0.5 公斤以内的布料允许跨软线（硬线仍然不让）。
 */
function fitsNow(tier, weight, carried, budget, maxWeight) {
  const after = carried + weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  if (tier === "medical") return true;
  if (tier === "fabric" && weight <= FABRIC_FREE_WEIGHT + 1e-6) return true;
  return weight <= TINY_ITEM;
}

/** 这只箱子里有没有至少一件「现在就能拿」的东西；没有就不值得走过去。 */
function boxHasPick(box, carried, budget, maxWeight) {
  for (const pick of picksOf(box)) {
    if (fitsNow(pick.tier, pick.weight, carried, budget, maxWeight)) return true;
  }
  return false;
}

/**
 * 挑入口：候选和判词全部来自 lib/doors。
 *   · 快照里所有入口先过 pickEntries —— 被钉死的、锁着又没对得上钥匙的、
 *     别的楼层的、太远的，在筛选阶段就出局（出局原因并进 verdicts）；
 *   · 传了 x/y 就在快照里找那扇门，判据照样要过 entryVerdict，过了才排到最前面；
 *     那扇门锁着没钥匙 / 被钉死，就照实报，改用快照里的其它候选 ——
 *     绝不再「解一次锁试试」；
 *   · 快照里根本没有那扇门时如实说明：看不见的门没法判，改用看得见的候选。
 * 返回 { list, verdicts, aimed }；aimed 是传进来的那扇门在快照里找到没有。
 */
function entryPlan(raw, options, maxDist) {
  const floor = floorOf(raw, 0);
  const rules = doorsOf();
  const picked = rules && typeof rules.pickEntries === "function"
    ? rules.pickEntries(raw, { maxDist: maxDist, z: floor, limit: MAX_CANDIDATES })
    : null;

  const verdicts = {};
  for (const one of lib.asList(picked && picked.rejected)) {
    if (!one) continue;
    mergeVerdict(verdicts, one.objectKey, one.reason);
  }

  const list = [];
  const seen = {};
  const wantX = Number((options || {}).x);
  const wantY = Number((options || {}).y);
  const aimed = Number.isFinite(wantX) && Number.isFinite(wantY);

  if (aimed) {
    let best = null;
    let bestGap = Infinity;
    for (const row of doorRows(raw)) {
      const point = xyOf(row);
      if (!point) continue;
      const gap = lib.distanceBetween({ x: wantX, y: wantY }, point);
      if (gap < bestGap) {
        best = row;
        bestGap = gap;
      }
    }
    if (best !== null && bestGap <= 2.5) {
      const verdict = verdictOf(raw, best, { z: floor });
      if (verdict.ok === true) {
        list.push(best);
        seen[String(best.objectKey)] = true;
      } else {
        mergeVerdict(verdicts, best.objectKey, verdict.reason);
      }
    }
  }

  for (const row of lib.asList(picked && picked.list)) {
    if (!row) continue;
    const key = String(row.objectKey);
    if (seen[key] === true) continue;
    seen[key] = true;
    list.push(row);
  }

  return { list: list, verdicts: verdicts, aimed: aimed };
}

/** 回读：现在离门够近了吗（挪完一步后允许几帧让桥把身体挪到位）。 */
function nearDoor(ctx, target) {
  return lib.distanceBetween(posOf(ctx.raw() || {}), target) <= NEAR_DOOR;
}

/**
 * 到门口：nav_approach → nav_goto 相邻格 → nav_head 朝门走。
 * 每一级都用回读确认，不信「桥说 ok」。全都不行返回 { ok:false, error }，
 * 绝不原地重试同一个点。
 */
function* reachDoor(ctx, target, floor) {
  const start = posOf(ctx.raw() || {});
  if (lib.distanceBetween(start, target) <= NEAR_DOOR) return { ok: true, how: "already" };

  let error = "";

  // ① 先请导航把我们送到门边。
  const approach = yield ctx.call("nav_approach", { x: target.x, y: target.y, z: floor });
  if (approach && approach.error) error = String(approach.error);
  const byApproach = yield* lib.waitUntil(ctx, () => nearDoor(ctx, target), SETTLE_ROUNDS);
  if (byApproach) return { ok: true, how: "approach" };

  // ② 退化成「走到门旁边的某一格」：nav_approach 挑不出落点，nav_goto 挑一格试试。
  const spots = aroundSpots(target, posOf(ctx.raw() || {})).slice(0, MAX_AROUND_TRIES);
  for (const spot of spots) {
    const move = yield ctx.call("nav_goto", {
      x: spot.x,
      y: spot.y,
      z: floor,
      run: false,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: GOTO_ARRIVAL,
      timeoutMs: GOTO_TIMEOUT_MS
    });
    if (move && move.error && !error) error = String(move.error);
    const byGoto = yield* lib.waitUntil(ctx, () => nearDoor(ctx, target), SETTLE_ROUNDS);
    if (byGoto) return { ok: true, how: "goto" };
  }

  // ③ 再退化成「朝门的方向走一段」：方位不挑落点，被挡住的永远是那一格。
  const from = posOf(ctx.raw() || {});
  const remaining = lib.distanceBetween(from, target);
  if (remaining > 0.2) {
    const dir = lib.bearingBetween(from, target);
    yield ctx.call("nav_head", { dir: dir, dist: Math.round(lib.clamp(remaining, 1, HEAD_DIST)) });
    const byHead = yield* lib.waitUntil(ctx, () => nearDoor(ctx, target), SETTLE_ROUNDS);
    if (byHead) return { ok: true, how: "head" };
    if (!error) error = "朝" + dirText(dir) + "走了一段也没到门口";
  }

  return { ok: false, error: error || "走不到门口" };
}

/**
 * 开门 / 翻窗：判据只有 lib/doors 这一份。
 *   · 判 locked（锁着、身上没有对得上的钥匙）就直接返回失败，**不发 unlock**；
 *   · 判词是 key（真握着对得上的钥匙）才允许解一次锁，并回读 locked 确认；
 *   · 窗走 climb_window(objectKey)，门走 door_toggle(objectKey)。
 * 返回 { ok, error?, reason? }。
 */
function* openEntry(ctx, door, floor) {
  if (!door || door.objectKey === undefined || door.objectKey === null) {
    return { ok: false, error: "这处入口没有 objectKey，只能试着直接走进去" };
  }
  const key = door.objectKey;
  const live = rowNow(ctx.raw() || {}, key) || door;
  const verdict = verdictOf(ctx.raw() || {}, live, { z: floor });
  if (verdict.ok !== true) {
    const reason = String(verdict.reason || "other");
    return { ok: false, reason: reason, error: failLabel(reason) };
  }

  if (isWindowRow(live)) {
    if (doorState(ctx.raw() || {}, key) === "open") return { ok: true, already: true };
    let climb = yield ctx.call("climb_window", { objectKey: key });
    if (climb && climb.ok === true) return { ok: true, already: false };
    yield ctx.call("door_toggle", { objectKey: key, op: "open" });
    climb = yield ctx.call("climb_window", { objectKey: key });
    if (climb && climb.ok === true) return { ok: true, already: false };
    return { ok: false, reason: "blocked", error: "这扇窗翻不进去" };
  }

  if (doorState(ctx.raw() || {}, key) === "open") return { ok: true, already: true };

  // 锁着：只有判词是 key 才允许解一次。
  if (live.locked === true) {
    if (verdict.reason !== "key") {
      return { ok: false, reason: "locked", error: failLabel("locked") };
    }
    yield ctx.call("door_toggle", { objectKey: key, op: "unlock" });
    const after = rowNow(ctx.raw() || {}, key);
    if (after && after.locked === true) {
      return { ok: false, reason: "locked", error: failLabel("locked") };
    }
  }

  const first = yield ctx.call("door_toggle", { objectKey: key, op: "open" });
  if (first && first.ok === true && doorState(ctx.raw() || {}, key) !== "closed") {
    return { ok: true, already: false };
  }
  const state = doorState(ctx.raw() || {}, key);
  if (state === "closed") {
    const reason = (first && first.error) || "门打不开";
    return { ok: false, reason: "blocked", error: String(reason) };
  }
  return { ok: true, already: false };
}

/** 进屋：门内那一格一个个试，只有 state 真的翻成室内才算进屋。 */
function* walkInside(ctx, door, floor) {
  if (insideOf(ctx.raw() || {})) {
    return { ok: true, spot: posOf(ctx.raw() || {}), verified: true };
  }

  const spots = insideSpots(door, ctx.raw() || {});
  for (const spot of spots) {
    const z = floor;
    yield ctx.call("nav_goto", {
      x: spot.x,
      y: spot.y,
      z: z,
      run: false,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: GOTO_ARRIVAL,
      timeoutMs: GOTO_TIMEOUT_MS
    });
    const arrived = yield* lib.waitUntil(ctx, () => {
      const now = ctx.raw() || {};
      if (insideOf(now)) return true;
      return lib.distanceBetween(posOf(now), spot) <= 1.2;
    }, SETTLE_ROUNDS);
    if (!arrived) continue;
    const now = ctx.raw() || {};
    if (insideOf(now)) return { ok: true, spot: spot, verified: true };
    // 站到推算的那一格上了，但状态还没翻成室内：记下来，继续试下一个。
  }

  const now = ctx.raw() || {};
  if (insideOf(now)) return { ok: true, spot: posOf(now), verified: true };
  return { ok: false, spot: null, verified: false };
}

/** 回身把门带上：桥说 ok 不等于门真的合上了，回读核对一次。 */
function* closeDoor(ctx, door) {
  if (!door || door.objectKey === undefined || door.objectKey === null) return false;
  if (!isDoorRow(door)) return false;
  const key = door.objectKey;
  if (doorState(ctx.raw() || {}, key) === "closed") return true;

  const closed = yield ctx.call("door_toggle", { objectKey: key, op: "close" });
  if (!closed || closed.ok !== true) return false;
  if (doorState(ctx.raw() || {}, key) === "open") return false;
  yield ctx.emit("回身把门带上", "act");
  return true;
}

/** 握上这件武器：每次重新下发、重新回读。 */
function* equipNow(ctx, itemId, name) {
  for (let attempt = 0; attempt < EQUIP_TRIES; attempt += 1) {
    yield ctx.call("equip_weapon", { itemId: itemId });
    if (heldMatches(ctx.raw() || {}, itemId, name)) {
      yield ctx.emit("握紧 " + name, "act");
      return true;
    }
  }
  return false;
}

/**
 * 僵尸贴脸时的撤离：先走回进来时站的那一格，再朝门外走，再翻窗 / 走门，最后按方位硬走。
 * 门窗的候选和判词同样来自 lib/doors：锁着又没对得上钥匙的门不会出现在候选里，
 * 也就不会再有「借逃跑的机会去撞锁」这种事。
 */
function* escape(ctx, door, outside, floor) {
  const spot = xyOf(outside);
  if (spot) {
    yield ctx.call("nav_goto", {
      x: spot.x,
      y: spot.y,
      z: floor,
      run: true,
      allowWindow: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1.5,
      timeoutMs: GOTO_TIMEOUT_MS
    });
    if (!insideOf(ctx.raw() || {})) return true;
  }

  const doorPoint = xyOf(door);
  if (doorPoint) {
    const from = posOf(ctx.raw() || {});
    const dir = lib.bearingBetween(from, doorPoint);
    yield ctx.call("nav_head", { dir: dir, dist: HEAD_DIST });
    if (!insideOf(ctx.raw() || {})) return true;
  }

  const rawNow = ctx.raw() || {};
  const hereFloor = floorOf(rawNow, floor);
  const rules = doorsOf();
  const picked = rules && typeof rules.pickEntries === "function"
    ? rules.pickEntries(rawNow, { maxDist: ESCAPE_CANDIDATES, z: hereFloor, limit: ESCAPE_CANDIDATES })
    : null;
  for (const row of lib.asList(picked && picked.list)) {
    if (!row) continue;
    const point = xyOf(row);
    if (!point) continue;
    const z = Number.isFinite(Number(row.z)) ? Number(row.z) : hereFloor;
    const verdict = verdictOf(ctx.raw() || {}, row, { z: hereFloor });
    if (verdict.ok !== true) continue;
    const approach = yield ctx.call("nav_approach", { x: point.x, y: point.y, z: z });
    if (!approach || approach.ok !== true) continue;
    if (isWindowRow(row)) {
      let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      if (!climb || climb.ok !== true) {
        yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
        climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      }
      if (climb && climb.ok === true && !insideOf(ctx.raw() || {})) return true;
      continue;
    }
    if (row.locked === true && verdict.reason === "key") {
      yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "unlock" });
    }
    const opened = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
    if (!opened || opened.ok !== true) continue;
    yield ctx.call("nav_goto", {
      x: point.x,
      y: point.y,
      z: z,
      run: true,
      allowWindow: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1.2,
      timeoutMs: GOTO_TIMEOUT_MS
    });
    if (!insideOf(ctx.raw() || {})) return true;
  }

  return !insideOf(ctx.raw() || {});
}

/** 室内翻柜子：一只箱子一只箱子来，nav_approach 到了就搬，搬不动就跳过。 */
function* lootPhase(ctx, cfg) {
  const start = (ctx.raw() || {}).state || {};
  let carried = num(start.inventoryWeight, 0);
  const maxWeight = num(start.maxWeight, 11);
  const budget = maxWeight * cfg.ratio;

  const tried = {};
  const tierTakes = {};
  let taken = 0;
  let boxes = 0;
  let misses = 0;
  let tooHeavy = 0;
  let weapons = 0;
  let aborted = false;
  let abortDistance = Infinity;
  let error = "";

  for (let round = 0; round < cfg.rounds; round += 1) {
    const raw = ctx.raw() || {};
    const hit = meleeHit(raw, cfg.abortDist);
    if (hit.hit) {
      aborted = true;
      abortDistance = hit.distance;
      break;
    }
    if (taken >= cfg.maxTakes) break;
    if (carried >= budget) break;

    // 挑一只还没试过、够得着、而且现在真有东西可拿的箱子。
    const pos = posOf(raw);
    let box = null;
    let boxKey = "";
    let boxGap = Infinity;
    for (const candidate of lib.asList(((raw || {}).containers || {}).containers)) {
      if (!candidate) continue;
      const key = String(candidate.containerKey);
      if (tried[key] === true) continue;
      const distance = Number(candidate.distance);
      if (Number.isFinite(distance) && distance > cfg.lootRadius) continue;
      if (candidate.explored === false) continue;
      const point = xyOf(candidate);
      const gap = Number.isFinite(distance) ? distance : (point ? lib.distanceBetween(pos, point) : Infinity);
      if (!boxHasPick(candidate, carried, budget, maxWeight)) continue;
      if (gap < boxGap) {
        box = candidate;
        boxKey = key;
        boxGap = gap;
      }
    }
    if (box === null) break;

    tried[boxKey] = true;
    boxes += 1;

    const point = xyOf(box);
    if (!point) {
      error = "这只箱子没有坐标";
      continue;
    }
    const boxZ = Number.isFinite(Number(box.z)) ? Number(box.z) : floorOf(raw, 0);

    // 太远就先走过去；走不到就跳过这只箱子，接着看下一只。
    const gapNow = lib.distanceBetween(posOf(ctx.raw() || {}), point);
    if (gapNow > REACH) {
      yield ctx.call("nav_approach", { x: point.x, y: point.y, z: boxZ });
      let close = yield* lib.waitUntil(
        ctx,
        () => lib.distanceBetween(posOf(ctx.raw() || {}), point) <= REACH + 0.6,
        SETTLE_ROUNDS
      );
      if (!close) {
        // 退化：nav_goto 到箱子旁边那一格。
        const spot = aroundSpots(point, posOf(ctx.raw() || {}))[0];
        if (spot) {
          yield ctx.call("nav_goto", {
            x: spot.x,
            y: spot.y,
            z: boxZ,
            run: false,
            allowHop: true,
            threatGuard: false,
            bleedGuard: false,
            arrivalRadius: GOTO_ARRIVAL,
            timeoutMs: GOTO_TIMEOUT_MS
          });
          close = yield* lib.waitUntil(
            ctx,
            () => lib.distanceBetween(posOf(ctx.raw() || {}), point) <= REACH + 1.2,
            SETTLE_ROUNDS
          );
        }
      }
      if (!close) {
        error = "够不到这只箱子";
        yield ctx.emit("这只箱子够不到，跳过", "warn");
        continue;
      }
    }

    // 逐件搬：医疗 / 布料 / 水 / 食物 / 武器。
    for (const pick of picksOf(box)) {
      if (taken >= cfg.maxTakes) break;

      const nowHit = meleeHit(ctx.raw() || {}, cfg.abortDist);
      if (nowHit.hit) {
        aborted = true;
        abortDistance = nowHit.distance;
        break;
      }
      if (!fitsNow(pick.tier, pick.weight, carried, budget, maxWeight)) {
        tooHeavy += 1;
        continue;
      }

      const item = pick.item;
      const itemId = item.id;
      const name = String(item.name || item.fullType || "东西");
      const request = { itemId: itemId, from: box.containerKey, to: "inventory" };

      const result = yield ctx.call("transfer_item", request);
      if (!result || result.ok !== true) {
        error = result && result.error ? String(result.error) : "桥没接这次搬运";
        misses += 1;
        if (misses >= MISS_LIMIT) {
          yield ctx.emit("手不听使唤，先停下", "warn");
          break;
        }
        continue;
      }

      // 桥说 ok 只是意图被接受，搬运是异步落地的：允许等，还没落地就催一次同一笔。
      let landed = yield* lib.waitUntil(
        ctx,
        () => carriedItem(ctx.raw() || {}, itemId),
        CONFIRM_ROUNDS
      );
      if (!landed) {
        yield ctx.call("transfer_item", request);
        landed = yield* lib.waitUntil(
          ctx,
          () => carriedItem(ctx.raw() || {}, itemId),
          RETRY_ROUNDS
        );
      }

      const after = ctx.raw() || {};
      if (!landed || !carriedItem(after, itemId)) {
        error = "搬运没落地";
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
      tierTakes[pick.tier] = (tierTakes[pick.tier] || 0) + 1;
      yield ctx.emit("+1 " + name, "gain");

      // 见到武器立刻握在手里 —— 空着手进屋等于白进。
      if (isWeaponItem(item)) {
        const got = yield* equipNow(ctx, itemId, name);
        if (got) weapons += 1;
        else yield ctx.emit("握不住 " + name, "warn");
      }
    }

    if (aborted) break;
    if (misses >= MISS_LIMIT) break;
  }

  return {
    taken: taken,
    tierTakes: tierTakes,
    carried: carried,
    maxWeight: maxWeight,
    boxes: boxes,
    misses: misses,
    tooHeavy: tooHeavy,
    weapons: weapons,
    aborted: aborted,
    abortDistance: abortDistance,
    error: error
  };
}

/** 「医疗 1、布料 2、水 1」这种摘要；一件都没拿时返回空串。 */
function takenText(tierTakes) {
  const shared = lib.loot;
  if (shared && typeof shared.takenText === "function") return shared.takenText(tierTakes);
  const order = ["medical", "fabric", "water", "tool", "food"];
  const labels = { medical: "医疗", fabric: "布料", water: "水", tool: "工具", food: "食物" };
  const parts = [];
  for (const tier of order) {
    const count = num(tierTakes && tierTakes[tier], 0);
    if (count > 0) parts.push(labels[tier] + " " + count);
  }
  return parts.join("、");
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = Math.max(1, num(options.maxDist, DEFAULT_MAX_DIST));
  const lootRadius = Math.max(1, num(options.lootRadius, DEFAULT_LOOT_RADIUS));
  const maxTakes = Math.max(1, Math.round(num(options.maxTakes, DEFAULT_MAX_TAKES)));
  const rounds = Math.max(maxTakes, Math.round(num(options.rounds, DEFAULT_ROUNDS)));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.9), 0.1, 1);
  const abortDist = Math.max(0.5, num(options.abortDist, ABORT_DIST));

  const first = ctx.raw() || {};
  const startState = first.state || {};
  if (startState.playerDead === true) return ctx.done("人已经死了，进不了屋");

  const startFloor = floorOf(first, 0);
  const startPos = posOf(first);

  const startHit = meleeHit(first, abortDist);
  if (startHit.hit) {
    return ctx.done("已经有僵尸贴到 " + metres(startHit.distance) + " 米，这趟不进屋");
  }

  let entered = insideOf(first);
  let door = null;
  let outside = null;
  let closed = false;
  let entryNote = "";
  let planVerdicts = {};

  if (entered) {
    yield ctx.emit("已经在楼里，直接翻柜子", "act");
  } else {
    const plan = entryPlan(first, options, maxDist);
    planVerdicts = plan.verdicts;
    if (plan.list.length === 0) {
      const why = failureText(plan.verdicts);
      const head = "doors 里没有能走的入口";
      return ctx.done(why !== "" ? head + "：" + why : head + "（门的扫描半径只有几格，走近点再看）");
    }

    for (const row of plan.list) {
      const target = xyOf(row) || { x: num(row.x, 0), y: num(row.y, 0) };
      const doorFloor = Number.isFinite(Number(row.z)) ? Number(row.z) : startFloor;
      // 进来时站的地方就是「门外那一格」，贴脸撤离时先回这里。
      outside = { x: Math.round(startPos.x), y: Math.round(startPos.y) };

      const reached = yield* reachDoor(ctx, target, doorFloor);
      if (reached.ok) {
        yield ctx.emit("到门口了", "act");
      } else {
        entryNote = reached.error || "到不了门口";
        yield ctx.emit("门口没走到（" + entryNote + "），还是试着开", "warn");
      }

      const opened = yield* openEntry(ctx, row, doorFloor);
      if (!opened.ok) {
        const reason = String(opened.reason || "blocked");
        mergeVerdict(planVerdicts, row.objectKey, reason);
        entryNote = String(opened.error || failLabel(reason));
        yield ctx.emit(failLabel(reason) + "，换下一处", "warn");
        continue;
      }
      door = row;

      const walk = yield* walkInside(ctx, row, doorFloor);
      entered = walk.ok;
      if (entered) {
        yield ctx.emit("进屋了", "act");
        closed = yield* closeDoor(ctx, door);
        break;
      }
      entryNote = entryNote !== "" ? entryNote : "入口开了也没走进去";
      mergeVerdict(planVerdicts, row.objectKey, "unreachable");
    }
  }

  const loot = yield* lootPhase(ctx, {
    lootRadius: lootRadius,
    maxTakes: maxTakes,
    rounds: rounds,
    ratio: ratio,
    abortDist: abortDist
  });

  // 僵尸贴脸：立刻中止，先退出建筑，再如实报告拿到了什么。
  if (loot.aborted) {
    yield ctx.emit("僵尸贴到身上了（" + metres(loot.abortDistance) + " 米），马上退出去", "warn");
    const out = yield* escape(ctx, door, outside, startFloor);
    const detail = takenText(loot.tierTakes);
    const took = loot.taken > 0 ? "，手上多了 " + loot.taken + " 件（" + detail + "）" : "";
    const where = out ? "已经退出建筑" : "还没能出去";
    return ctx.done("被僵尸打断，中止搜刮，" + where + took);
  }

  const detail = takenText(loot.tierTakes);
  const weightNote = "负重 " + loot.carried.toFixed(1) + "/" + loot.maxWeight;
  const armedNote = loot.weapons > 0 ? "，手上有家伙了" : "";
  const heavyNote = loot.tooHeavy > 0 ? "，" + loot.tooHeavy + " 件装不下" : "";
  const missNote = loot.misses > 0 ? "，" + loot.misses + " 次搬运没落地" : "";

  if (loot.taken > 0) {
    const head = entered ? "进屋翻了一遍" : "没能进屋，只在门口翻到";
    const shut = closed ? "，门带上了" : "";
    return ctx.done(
      head + "，" + loot.boxes + " 只箱子拿走 " + loot.taken + " 件（" + detail + "）" +
        armedNote + shut + "，" + weightNote + heavyNote + missNote
    );
  }

  if (entered) {
    const note = entryNote !== "" ? "（" + entryNote + "）" : "";
    return ctx.done("进屋转了一圈，没有能拿的东西，" + weightNote + heavyNote + note);
  }

  // 没进屋、也没拿到东西：把卡在哪说清楚，别让人以为屋里是空的。
  // 是「门锁着没钥匙」还是「门窗全被钉死」，照 lib/doors 的判词原样交给观众。
  const why = failureText(planVerdicts);
  const note = why !== "" ? "：" + why : (entryNote !== "" ? "：" + entryNote : "");
  return ctx.done("没能进屋" + note + "，" + weightNote + heavyNote);
}
