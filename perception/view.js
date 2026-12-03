/** Raw state in, one readable frame out: the only shape reflexes, skills and L2 have to agree on. */

/**
 * Need thresholds. 这个游戏里 thirst / hunger / fatigue 都是「数值越大越糟」：
 * guard.js 判渴用 thirst >= 0.6、判饿用 hunger >= 0.6，低数值代表水分和饱腹充足。
 * 所以这里一律是「超过上限才算需要」，方向不能反过来。
 */
const NEED_LIMITS = { thirst: 0.5, hunger: 0.5, fatigue: 0.7 };

/** 方位按「从北顺时针」读起来最自然，扇区数组就照这个顺序排。 */
const SECTOR_ORDER = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** 罗盘字母 → 中文方位词，只给摘要那一句话用（第 36 代）。 */
const DIR_CN = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

/** 净空至少这么多格才值得迈出去；1~2 格只是贴着墙角挪半步。 */
const WALKABLE_CLEAR = 5;

/** landmarks 每帧只看最近的几条，够导航挑目标就行。 */
const LANDMARK_LIMIT = 5;

/**
 * landmarksTop 的条数：按**价值算分**排出来的前几名（第 39 代）。
 * 与 LANDMARK_LIMIT 是两件不同的事：「最近的几条」和「最值得跑一趟的几条」不一定是同一批人。
 * 现场铁证（同一帧 raw.landmarks 六条）：最近的五条是学校 22.8、消防局 77.3、教堂 175.7、
 * 废车场 198.3、警察局 230.3 —— 一个 400 格内的超市只要排在第 6 位，
 * 「按距离取 5 条」就会把它整个剪掉，技能于是永远看不见那个「一次补齐吃喝」的地方。
 */
const LANDMARK_TOP_LIMIT = 5;

/**
 * 一张地标表最多归一整这么多条：raw.landmarks 正常只有几条到十几条，
 * 这个封顶只为防病态帧（几百条）把 5ms 预算撑爆，正常帧一条都不会被剪。
 */
const LANDMARK_SCAN_LIMIT = 64;

/** 摘要尾巴那句括号里最多留几个字，别让一句价值描述把摘要撑成一本书。 */
const LANDMARK_VALUE_MAX = 28;

/** 数「现场还能不能弄到布」时，容器只算这个半径以内的（格）。 */
const CLOTH_SOURCE_RADIUS = 8;

const WEAPON_CATEGORY = /^weapon$/i;

/**
 * 包扎用品的名字特征。medical.canBandage 是引擎给的权威字段，
 * 但现场的绷带常常只在内嵌结构里留一个名字（"绷带"、创可贴、纱布），
 * 只认 canBandage 会漏，于是背包里明明有东西、反射却当成一件都没有。
 *
 * 第 32 代：**抹布本身就是敷料**。现场双脚 Foot_L / Foot_R 都 scratched + woundInfected、
 * 局部 health 0、bandaged 一直是 false，而背包里躺着三块 Base.DishCloth（抹布，
 * category 是 Item、既没有 clothing 也没有 medical 字段）。旧正则只认
 * bandage / gauze / 绷带 / 创可贴 / 纱布，抹布一个都不认 → signals.supply.dressing = 0 →
 * 摘要报「无敷料(撕不出布)」，反射也当成零敷料。现在抹布 / 洗碗布 / 擦碗布 / 破布
 * （DishCloth / DishTowel / Washcloth）和抹布一起算「能直接包的敷料」，
 * 英文 fullType 与中文 name 两份判据都覆盖。
 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|dish_?cloth|dish_?towel|hand_?towel|wash_?cloth|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布|抹布|洗碗布|擦碗布|破布/i;

/**
 * 赤脚判据的两半：鞋槽是空的 / 鞋已经磨穿，以及脚上有磨出来的伤。
 * 第 7 代全程 shoesCondition = null、Foot_L 与 Foot_R 都 scratched + woundInfected，
 * Foot_R 疼痛 20.36、局部 health 0 —— 这不是被咬，是赤脚跑步磨烂的。
 * 所以「赤脚」和「脚上有伤」必须分开报，反射才知道该不该把跑步改成慢走。
 *
 * 第 34 代：判据与 lib/barefoot.barefootNow() 收成同一条 ——
 * 鞋槽有数字就看数字（> 0 有鞋、≤ 0 磨穿），数字不成立时才看 state.barefoot，
 * **其余一律按「有鞋」**。理由见下面 barefootOf 的注释。
 */
const FOOT_PART_HINT = /^foot(_|$)/i;
const FOOT_WOUND_FLAGS = ["scratched", "cut", "bitten", "deepWounded", "woundInfected", "infected"];

function isNum(value) {
  return typeof value === "number" && isFinite(value);
}

/** 数值或 null：summaryText 里只放字符串和数字，缺值就干脆不出现。 */
function roundOrNull(value, digits) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return lib.roundNumber(number, digits === undefined ? 1 : digits);
}

/** 只保留标量；对象一律降级成 null，绝不让它被拼进句子。 */
function plainValue(value) {
  if (typeof value === "number") return isFinite(value) ? lib.roundNumber(value, 2) : null;
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value;
  return null;
}

function textOf(value) {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * 血量：只认真正的数字，取不到就是 null（=「不知道」），绝不返回 0（第 36 代）。
 *
 * ── 这一条修的账：假 0 血的**源头** ────────────────────────────────
 * 旧写法是 `health: lib.roundNumber(state.bodyHealth)`，而 lib/geo.roundNumber 的
 * 第一句就是 `if (!Number.isFinite(number)) return 0;` —— 它对**任何**非数字
 * （null / undefined / 字段整个缺失 / 字符串）都兜底返回 0。
 * 于是感知层把「不知道」美化成了一个漂亮的「生命 0%」：
 * 摘要写出「某甲 生命 0%」，而 signals.vitals.health 就是那个 0；
 * 更致命的是 Number.isFinite(0) 为**真**，下游所有 isFinite 保护都拦不住它 ——
 * 一个「缺数据」被读成了「已经死了」。
 *
 * 这是「缺数据当成 0 血」这条病的**第三个入口**，三个入口是同一个病：
 *   ① reflex/tactics 第 20 代：healthOf 里 `Number(vitals.health) || 0`；
 *   ② reflex/guard 的 healthStrict：投影层的 0 必须由 raw 背书才采信；
 *   ③ **本文件这一处**：roundNumber 的兜底 0 造出来的投影值 —— 也就是上面两处
 *      不得不回头核 raw 的原因。源头不修，下游那两个 0 就只能一直打补丁。
 *
 * 取值顺序（逐级回退）：raw.state.bodyHealth → raw.state.health → null。
 * 数字在时行为与旧版完全一致（仍是 lib.roundNumber 保留一位小数），
 * 缺字段时才第一次出现 null。
 *
 * 这不会放宽任何安全线：变得保守的只有「未知就不当濒死」这一侧 ——
 * guard 的 meleeGate / lowHealth / quiet 三处判据都已经是
 * `health !== null && ...`，与 tactics 第 20 代同口径，本文件给 null 它们照旧让路；
 * 反过来「有数字」时一个数值都没变，濒死的逃生例外一格都没收窄。
 * 代价只是几次字段读取，没有新增每帧遍历。
 */
function strictHealthOf(state) {
  const body = state.bodyHealth;
  if (isNum(body)) return lib.roundNumber(body, 1);
  const total = state.health;
  if (isNum(total)) return lib.roundNumber(total, 1);
  return null;
}

/**
 * 摘要里的生命段。数字在时照旧写「生命 100%」；
 * 一个数字都取不到时写「生命 未知」—— 绝不写「生命 0%」，
 * 因为「读不到」和「已经死了」是两件事（第 36 代）。
 */
function healthText(health) {
  if (!isNum(health)) return "生命 未知";
  return `生命 ${health}%`;
}

/**
 * 真实威胁判据。优先用 lib.threats（唯一的家），取不到时用同规则的本地副本，
 * 避免加载顺序把整个感知层拖垮。
 */
function hostileOf(zombies) {
  const shared = lib.threats;
  if (shared && typeof shared.hostileOf === "function") return shared.hostileOf(zombies);
  return zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
}

/** 有没有僵尸真的贴着身子。 */
function pinnedBy(zombies) {
  const shared = lib.threats;
  if (shared && typeof shared.touching === "function") return shared.touching(zombies);
  for (const zombie of zombies) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < 1.2) return true;
  }
  return false;
}

function readWounds(state) {
  return lib.asList(state.injuries).map((injury) => ({
    part: injury.part,
    bleeding: injury.bleeding === true,
    bleedingTime: lib.roundNumber(injury.bleedingTime, 2),
    scratched: injury.scratched === true,
    cut: injury.cut === true,
    bitten: injury.bitten === true,
    deepWound: injury.deepWounded === true,
    deepWoundTime: lib.roundNumber(injury.deepWoundTime, 2),
    haveGlass: injury.haveGlass === true,
    bandaged: injury.bandaged === true,
    bandageLife: lib.roundNumber(injury.bandageLife, 2),
    bandageDirty: injury.bandageDirty === true,
    infected: injury.infected === true || injury.woundInfected === true,
    fractured: injury.fractured === true,
    health: lib.roundNumber(injury.health)
  }));
}

/**
 * 这人是不是赤脚。**与 lib/barefoot.barefootNow() 逐字同一条判据**（第 34 代）。
 *
 *   1) state.shoesCondition 是有限数字 → 它说了算：> 0 有鞋，≤ 0 磨穿；
 *   2) 数字这一支不成立时，才看引擎布尔 state.barefoot === true；
 *   3) 其余（null / undefined / 键不存在 / 不是数字）→ **按有鞋**。
 *
 * 第 34 代的血债：旧写法是「null 算赤脚、undefined 不算」，
 * 而本世代实测 shoesCondition = 24、state 里**连 barefoot 这个键都没有**。
 * 于是同一个身体在不同模块里得出不同结论：guard 认为有鞋、别处认为赤脚，
 * 撤离被无故降成慢走。缺数据不是光脚的证据 —— 本世代出生自带鞋袜，
 * 读不到就该按有鞋算，绝不凭空把人降成慢走。
 * 唯一实现在 lib/barefoot；这里优先委托它，取不到时才走字面相同的本地副本。
 */
function barefootOf(state) {
  const shared = typeof lib !== "undefined" ? lib.barefootNow : undefined;
  if (typeof shared === "function") return shared({ state: state }) === true;

  const condition = state.shoesCondition;
  if (typeof condition === "number" && Number.isFinite(condition)) return condition <= 0;
  if (state.barefoot === true) return true;
  return false;
}

/** 双脚（Foot_L / Foot_R）上有没有磨、割、咬、烂的伤。 */
function feetWoundOf(injuries) {
  for (const injury of injuries) {
    if (!injury) continue;
    if (!FOOT_PART_HINT.test(String(injury.part || ""))) continue;
    for (const flag of FOOT_WOUND_FLAGS) {
      if (injury[flag] === true) return true;
    }
  }
  return false;
}

/**
 * 剔除「隔墙的僵尸」：distance 是直线距离，墙外、窗外、隔壁房间的僵尸也会很近。
 * 真实威胁只认真实判据，其余只做提示；旧的 nearest / within3 等字段保持原语义，
 * 别处仍在读，破坏兼容性会让老反射直接失明。
 */
function readThreats(state, control) {
  const zombies = lib.asList(state.nearestZombies);
  const pocket = control.pocket || {};
  const nearest = zombies.reduce((best, zombie) => Math.min(best, Number(zombie.distance) || Infinity), Infinity);
  const hostile = hostileOf(zombies);
  const hostileNearest = hostile.reduce((best, zombie) => Math.min(best, Number(zombie.distance) || Infinity), Infinity);
  // hostileNearest 只输出数字，绝不输出 null：下游（tactics / motion）都用 Number(hostileNearest) 读，
  // Number(null) === 0 会被当成「僵尸就在 0 米」，于是每 250ms 下发一条逃跑令，把搬运和握武器全 preempt 成 cancelled。
  // 没有真实威胁时给 999（远到不可能构成威胁），hostileCount 照实为 0。
  return {
    nearest: Number.isFinite(nearest) ? lib.roundNumber(nearest, 2) : null,
    hostileNearest: Number.isFinite(hostileNearest) ? lib.roundNumber(hostileNearest, 2) : 999,
    hostileCount: hostile.length,
    hostileWithin3: hostile.filter((zombie) => Number(zombie.distance) <= 3).length,
    hostileWithin6: hostile.filter((zombie) => Number(zombie.distance) <= 6).length,
    hostileTargeting: hostile.filter((zombie) => zombie.targetsPlayer === true).length,
    within3: zombies.filter((zombie) => Number(zombie.distance) <= 3).length,
    within6: zombies.filter((zombie) => Number(zombie.distance) <= 6).length,
    targeting: zombies.filter((zombie) => zombie.targetsPlayer === true).length,
    prone: zombies.filter((zombie) => zombie.knockedDown === true).length,
    standingNearby: zombies.filter((zombie) => zombie.knockedDown !== true && Number(zombie.distance) <= 3).length,
    pocketStanding: Number(pocket.standing) || 0,
    pocketLive: Number(pocket.live) || 0,
    nearestStanding: pocket.nearestStanding === undefined ? null : lib.roundNumber(pocket.nearestStanding, 2)
  };
}

/** Booleans read off the already projected vitals, so the summary and the flags can never disagree. */
function readNeeds(vitals) {
  return {
    thirsty: isNum(vitals.thirst) && vitals.thirst >= NEED_LIMITS.thirst,
    hungry: isNum(vitals.hunger) && vitals.hunger >= NEED_LIMITS.hunger,
    tired: isNum(vitals.fatigue) && vitals.fatigue >= NEED_LIMITS.fatigue
  };
}

/** Short tags, only for the needs that are actually out of bounds. Silent when everything is comfortable. */
function needTags(vitals, needs) {
  const tags = [];
  if (needs.tired) tags.push(`疲劳 ${vitals.fatigue}`);
  if (needs.thirsty) tags.push(`口渴 ${vitals.thirst}`);
  if (needs.hungry) tags.push(`饥饿 ${vitals.hunger}`);
  return tags.join(" ");
}

/* ── 地标：距离与价值两套排法（第 39 代）──────────────────────────── */

/**
 * 把 raw.landmarks 归一成一张**只含标量**的本地表（字段缺失就写 null，绝不拼出 undefined）。
 *
 * 价值分直接问 lib/travel.landmarkScore —— 全仓只有那一张价值表
 * （种类分 + value 文字线索 − 距离代价），本文件**不再持有第二份口径**。
 * 现场 raw.landmarks.value 是给人看的一句话（「大书包、图书杂志、食堂食物」），
 * 所以 value 原样保留成字符串：摘要要靠它说「能拿到什么」。
 *
 * 归一一次、两套排序共用，避免「最近 5 条」和「最值 5 条」各扫一遍原始表。
 * 已知字段缺失（kind / name / x / y / distance / direction）时安静降级，不抛错、不编造。
 */
function landmarkRowsOf(root) {
  const source = Array.isArray(root.landmarks)
    ? root.landmarks
    : lib.asList((root.landmarks || {}).landmarks);
  const scoreFn = typeof lib.landmarkScore === "function" ? lib.landmarkScore : null;
  const rows = [];
  for (const mark of source) {
    if (!mark || typeof mark !== "object") continue;
    const kind = textOf(mark.kind);
    rows.push({
      id: mark.id === undefined ? null : plainValue(mark.id),
      kind: kind,
      name: textOf(mark.name) || kind || "地标",
      value: plainValue(mark.value),
      x: roundOrNull(mark.x, 0),
      y: roundOrNull(mark.y, 0),
      direction: textOf(mark.direction),
      distance: roundOrNull(mark.distance, 1),
      // 算分缺失（lib 那一块取不到）就是 null：排序自动退回按距离，绝不假装 0 分。
      score: scoreFn ? scoreFn(mark) : null
    });
    if (rows.length >= LANDMARK_SCAN_LIMIT) break;
  }
  return rows;
}

/** 距离读不到就当「无穷远」——它排在最后，但不会被判死。 */
function landmarkDistance(entry) {
  const distance = entry ? entry.distance : null;
  return isNum(distance) ? distance : Infinity;
}

/** 价值分读不到就当「最低」——同样不判死，只是排在后面。 */
function landmarkScoreOf(entry) {
  const score = entry ? entry.score : null;
  return isNum(score) ? score : -Infinity;
}

function landmarkNameOf(entry) {
  return entry && typeof entry.name === "string" ? entry.name : "";
}

/** 近的先，同距离按名字：与旧版逐字一致的比较器。 */
function byNearest(left, right) {
  const a = landmarkDistance(left);
  const b = landmarkDistance(right);
  if (a !== b) return a - b;
  const leftName = landmarkNameOf(left);
  const rightName = landmarkNameOf(right);
  return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
}

/** 分高的先，同分近的先，再同分按名字：与 lib/travel.rankLandmarks 同一条比较顺序。 */
function byValue(left, right) {
  const a = landmarkScoreOf(left);
  const b = landmarkScoreOf(right);
  if (a !== b) return b - a;
  const da = landmarkDistance(left);
  const db = landmarkDistance(right);
  if (da !== db) return da - db;
  const leftName = landmarkNameOf(left);
  const rightName = landmarkNameOf(right);
  return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
}

/**
 * 地标板：一次归一，两份视图。
 *   · nearest —— 最近的 LANDMARK_LIMIT 条（signals.landmarks，语义与旧版一字不差：按距离）；
 *   · top     —— 算分最高的 LANDMARK_TOP_LIMIT 条（signals.landmarksTop，技能挑宏观目的地用）。
 *
 * 排序优先委托 lib.travel.rankLandmarks（唯一那份算分实现），
 * 取不到时用本文件字面相同的比较器兜底，两条路都不会让地标凭空消失。
 * 空表 / 字段缺失都只是安静返回空数组 —— 摘要一句话都不说，绝不报错。
 */
function readLandmarkBoard(root) {
  const rows = landmarkRowsOf(root || {});
  const nearest = rows.slice(0, rows.length).sort(byNearest).slice(0, LANDMARK_LIMIT);

  let ordered;
  const rank = typeof lib.rankLandmarks === "function" ? lib.rankLandmarks : null;
  if (rank) {
    const ranked = lib.asList(rank(rows, null, {}));
    ordered = ranked.length === rows.length ? ranked : rows.slice(0, rows.length).sort(byValue);
  } else {
    ordered = rows.slice(0, rows.length).sort(byValue);
  }
  return { nearest: nearest, top: ordered.slice(0, LANDMARK_TOP_LIMIT) };
}

/** 两个地标是不是同一个地方：有 id 比 id，没 id 比「名字 + 坐标」。 */
function sameLandmark(left, right) {
  if (!left || !right) return false;
  if (left.id !== null && right.id !== null && left.id !== undefined && right.id !== undefined) {
    return String(left.id) === String(right.id);
  }
  if (landmarkNameOf(left) !== landmarkNameOf(right)) return false;
  return left.x === right.x && left.y === right.y;
}

/** 方位词：raw 给英文罗盘字母就翻成中文，给的已经是「西 / 西南」就原样用。 */
function landmarkPlaceWord(direction) {
  const text = textOf(direction);
  if (text === null) return "";
  const upper = text.toUpperCase();
  const cn = DIR_CN[upper];
  return typeof cn === "string" ? cn : text;
}

/** 括号里那句「能拿到什么」：value 是真的文字才写，数字 / 缺失一律不出现。 */
function landmarkValueNote(entry) {
  const value = entry ? entry.value : null;
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (text === "") return "";
  const clipped = text.length > LANDMARK_VALUE_MAX ? `${text.slice(0, LANDMARK_VALUE_MAX)}…` : text;
  return `（${clipped}）`;
}

/**
 * 摘要尾巴那句：「西面 23 格有学校（大书包、图书杂志、食堂食物）」。
 *
 * 说的是**算分第一**的那个地标（lib/travel 的算分，全仓唯一那份），
 * 也就是「下一个宏观目的地值不值得跑一趟」的答案。距离 / 名字缺失就整句不出现 ——
 * 缺数据不许编一个「0 格」出来骗观众。
 */
function valueLandmarkTail(board) {
  const top = board && Array.isArray(board.top) && board.top.length > 0 ? board.top[0] : null;
  if (!top) return "";
  if (!isNum(top.distance)) return "";
  const span = Math.max(0, Math.round(top.distance));
  const word = landmarkPlaceWord(top.direction);
  const where = word === "" ? "" : `${word}面 `;
  const name = landmarkNameOf(top) || "地标";
  return ` ${where}${span} 格有${name}${landmarkValueNote(top)}`;
}

function sectorRank(dir) {
  const index = SECTOR_ORDER.indexOf(String(dir || "").toUpperCase());
  return index < 0 ? SECTOR_ORDER.length : index;
}

/**
 * 扇区只留「能不能走」必需的几个字段：距离自己再算、朝向词不参与判断，
 * 留着它们只会让每帧多搬一堆 null。按方位（北→顺时针）排，读起来就是一张罗盘。
 *
 * 第 36 代补一句：扇区**只是净空与方向的线索**，它里面的 doorState / doorDist
 * 不代表那扇门能过（现场 S 方向就写着 door_openable，而它指的门 locked:true、没钥匙）。
 * 通行裁决一律回 lib/doors.sectorDoorHint / entryVerdict，只认 doors 快照。
 *
 * 第 38 代：把 doorDist / doorState 原样带进投影（**纯新增字段**，旧字段一个都没动）。
 * 理由只有一个：routeText 要把「这一侧的净空被一扇打不开的门截断」折算出来，
 * 而折算必须先知道「这一侧几格处有扇门」，再拿它去 doors 快照里对号。
 * 只在这里多带两个标量，不在每帧新增任何遍历 —— 门窗扫描仍然只在 routeText 里做一次。
 * 另外预留 effectiveClear（折算后的有效净空），由 routeText 填；clearDist 永远是原始值。
 */
function readSectors(root) {
  const source = lib.asList((root.sectors || {}).sectors);
  const entries = [];
  for (const sector of source) {
    if (!sector) continue;
    const dir = textOf(sector.dir);
    if (dir === null) continue;
    entries.push({
      dir: dir.toUpperCase(),
      clearDist: roundOrNull(sector.clearDist, 1),
      blockedBy: textOf(sector.blockedBy),
      zombies: Math.max(0, Math.round(Number(sector.zombies) || 0)),
      nearestZombie: roundOrNull(sector.nearestZombie, 2),
      // 第 38 代新增：门线索与折算结果（clearDist 保留原值，绝不写回折算值）。
      doorDist: roundOrNull(sector.doorDist, 1),
      doorState: textOf(sector.doorState),
      effectiveClear: null
    });
  }
  entries.sort((left, right) => {
    const delta = sectorRank(left.dir) - sectorRank(right.dir);
    if (delta !== 0) return delta;
    return left.dir < right.dir ? -1 : left.dir > right.dir ? 1 : 0;
  });
  return entries;
}

/**
 * 门窗与容器的清点 —— 一次遍历出全部计数。
 *
 * ── 为什么摘要里非要写这一句 ─────────────────────────────────
 * 现场实测：沿 y≈5800 往东走了 300 多格，doors 快照**全程是 0**，
 * 人却一直在穿矮栏围起来的农田。门只有贴身 5 格才列出来，
 * 而一次手动走 40~60 格，整段路上的门从采样间隙里漏干净了 ——
 * 观众看不出「附近到底有没有入口」，只能每次下钻快照去数。
 * 所以摘要直接写「门 0 个 容器 0 个」，有门时把最近那扇的距离也带上
 * （门 2 个(最近 3m) 容器 1 个），一眼就能分辨「这一带真没门」和「有门但我没走过去」。
 *
 * ── 第 36 代：多一个 lockedDoors，专治「门 3 个」这种看不穿的摘要 ──
 * 现场实测这一帧：doors 快照 3 扇门**全部 locked:true**、没有任何钥匙，
 * 摘要却只写「门 3 个(最近 4m)」——观众看不出这三扇一扇都过不去，
 * 更看不出 sectors 那句「南面 door_openable」是假的。
 * 所以在这一模一样的循环里多累加一个 lockedDoors（locked === true 的门），
 * 顺手记下最近那扇锁着的门在哪一格，用来在摘要尾巴说一句实话。
 * 旧字段语义一字不动：doors 仍是 open+closed，doorsClosed **仍然包含锁着的门**
 * （它数的是「关着的门」，不是「能开的门」），lockedDoors 是它的子集、纯新增。
 *
 * ── 第 37 代：两处失真，都是**高估可通行性** ────────────────────────
 *   ① 「只取最近那一扇的方位」：第 36 代为了定位，只存了最近那一扇锁门
 *      （lockedNear），摘要于是把**所有**锁门都归到那一扇的方位上。
 *      现场铁证：门在东北 4.12m、西南 4.47m、正南 5.00m 三面全锁，
 *      摘要却写「东北面的门全锁着(3 扇，没钥匙)」—— 观众以为其余两面是通的。
 *      → 同一次循环里把**每一扇**锁门的方位都收进 lockedDoorDirs（去重、顺时针排）。
 *   ② 「窗不分可翻 / 锁死」：windows 只数扇数，摘要「窗 5 扇」让观众以为五扇都能翻；
 *      现场只有 3 扇 climbable:true 能翻，另 2 扇 locked:true、climbable:false 翻不过。
 *      → 同一次循环里再累加 climbableWindows 与 lockedWindows，摘要分得清。
 * 两处都是同一种病：**把「有开口」读成「过得去」**，于是观众和反射都以为有路可走。
 * 新增的三个计数只做加法，旧字段（doorsOpen / doorsClosed / doors / windows /
 * barricaded / lockedDoors / lockedNear / nearestDoor）含义一个字符都没改。
 *
 * 依然只读已有字段、只遍历一次；方位只对锁着的门算（现场最多 3~8 次
 * lib.bearingBetween，纯三角函数），不遍历僵尸、不遍历容器，仍是 5ms 预算里的几微秒活。
 */
function readOpenings(openings, boxes, state) {
  let doorsOpen = 0;
  let doorsClosed = 0;
  let windows = 0;
  let barricaded = 0;
  let lockedDoors = 0;
  let nearestDoor = Infinity;
  let lockedNear = null;
  // 第 37 代新增（纯加法，别处一个都不读则完全无副作用）。
  let climbableWindows = 0;
  let lockedWindows = 0;

  // 脚下这一格 + lib.bearingBetween 只解析一次，循环里不再反复探测。
  const here = state || {};
  const hereX = Number(here.x);
  const hereY = Number(here.y);
  const bearing = typeof lib.bearingBetween === "function" ? lib.bearingBetween : null;
  const canBear = bearing !== null && Number.isFinite(hereX) && Number.isFinite(hereY);
  // 只要有一扇锁门的坐标读不出来，就整段不写方位词（不编造），只报扇数。
  let dirsComplete = canBear;
  const seenDirs = {};

  for (const entry of openings) {
    if (!entry) continue;
    if (entry.barricaded === true) barricaded += 1;
    const distance = Number(entry.distance);
    if (entry.type === "window") {
      windows += 1;
      // 第 37 代：可翻窗（能翻过去）与锁死窗（翻不过）分开数，两条判据彼此独立。
      if (entry.climbable === true && entry.barricaded !== true) climbableWindows += 1;
      if (entry.locked === true && entry.climbable !== true) lockedWindows += 1;
      continue;
    }
    if (entry.open === true) doorsOpen += 1;
    else doorsClosed += 1;
    // 只有门算「入口距离」：窗能不能翻过去是另一回事，别拿它冒充门。
    if (Number.isFinite(distance) && distance < nearestDoor) nearestDoor = distance;
    // 第 36 代新增：锁着的门单独计数，并记住最近的那一扇（给摘要尾巴定位方位用）。
    if (entry.locked === true) {
      lockedDoors += 1;
      if (!lockedNear || (Number.isFinite(distance) && distance < lockedNear.distance)) {
        lockedNear = {
          distance: Number.isFinite(distance) ? distance : Infinity,
          x: Number(entry.x),
          y: Number(entry.y),
          objectKey: entry.objectKey === undefined ? null : entry.objectKey
        };
      }
      // 第 37 代：**每一扇**锁门的方位都收一笔（第 36 代只收了最近那一扇，于是三扇三面
      // 全被压缩成「东北面」）。坐标不是有限数字就放弃方位，绝不编造。
      const doorX = Number(entry.x);
      const doorY = Number(entry.y);
      if (canBear && Number.isFinite(doorX) && Number.isFinite(doorY)) {
        const dir = bearing({ x: hereX, y: hereY }, { x: doorX, y: doorY });
        if (DIR_CN[dir]) seenDirs[dir] = true;
      } else {
        dirsComplete = false;
      }
    }
  }

  // 去重 + 按北→顺时针稳定排序（SECTOR_ORDER 就是这个顺序），最多 8 项。
  const lockedDoorDirs = [];
  if (dirsComplete) {
    for (const dir of SECTOR_ORDER) {
      if (seenDirs[dir] !== true) continue;
      const word = DIR_CN[dir];
      if (typeof word === "string" && word !== "") lockedDoorDirs.push(word);
    }
  }

  let itemsInBoxes = 0;
  let nearestBox = Infinity;
  for (const box of boxes) {
    if (!box) continue;
    itemsInBoxes += Number(box.itemCount) || 0;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance < nearestBox) nearestBox = distance;
  }

  return {
    doorsOpen: doorsOpen,
    doorsClosed: doorsClosed,
    doors: doorsOpen + doorsClosed,
    windows: windows,
    barricaded: barricaded,
    lockedDoors: lockedDoors,
    lockedNear: lockedNear,
    // 第 37 代：三块纯新增字段。
    climbableWindows: climbableWindows,
    lockedWindows: lockedWindows,
    lockedDoorDirs: lockedDoorDirs,
    nearestDoor: Number.isFinite(nearestDoor) ? lib.roundNumber(nearestDoor, 1) : null,
    containers: {
      count: boxes.length,
      items: itemsInBoxes,
      nearest: Number.isFinite(nearestBox) ? lib.roundNumber(nearestBox, 2) : null
    }
  };
}

/** 一件东西能当近战用时的平均伤害；不是武器就是 0。 */
function meleeAverage(item) {
  if (!item) return 0;
  const weapon = item.weapon;
  if (weapon) {
    const min = Number(weapon.minDamage);
    const max = Number(weapon.maxDamage);
    const low = Number.isFinite(min) ? min : Number.isFinite(max) ? max : 0;
    const high = Number.isFinite(max) ? max : low;
    if (low > 0 || high > 0) return (low + high) / 2;
  }
  // 装备槽里的武器是扁平字段（state.equippedWeapon），没有 weapon 子对象。
  const flat = Number(item.maxDamage);
  if (Number.isFinite(flat) && flat > 0) {
    const min = Number(item.minDamage);
    return (Number.isFinite(min) ? (min + flat) / 2 : flat);
  }
  return 0;
}

function looksLikeWeapon(item) {
  if (!item) return false;
  if (item.weapon) return true;
  return typeof item.category === "string" && WEAPON_CATEGORY.test(item.category);
}

/* ── 吃喝判据：唯一口径在 lib/value.js（第 35 代）─────────────────── */

/**
 * 取 lib/value 里那份唯一判据里的一个函数；取不到就返回 null。
 * 每帧只解析一次，不放进物品循环里反复探测。
 */
function sharedValueFn(name) {
  const shared = typeof lib !== "undefined" ? lib : null;
  const fn = shared ? shared[name] : null;
  return typeof fn === "function" ? fn : null;
}

/**
 * 毒液 / 脏水的本地兜底（与 lib.isToxicFluid 同一条）：漂白剂、染发剂、脏水。
 * 只在 lib 取不到时才走；**它也必须排除毒液**，否则懒报的病根又回来了。
 */
function localToxicFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/**
 * 能吃的本地兜底（与 lib.isEdibleFood 逐条同口径）：
 * 必须有 food 字段（水果 / 罐头 / 熟食），且不是生肉、不腐烂、不发焦、没毒没污染。
 *
 * 只有 category 是 Food 却没有 food 字段的东西**一律不算**：
 * 那种东西无从核对安全性，lib.isEdibleFood 也判 false。
 * 摘要跟 lib 一致比「多算一件」重要 —— 少报一件不会骗人，多报一件会。
 */
function localEdibleFood(item) {
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked === true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/**
 * 能喝的本地兜底（与 lib.isDrinkItem 逐条同口径）：
 * 没有 food 字段、装着实实在在能喝的液体（amount > 0 且非毒液）。
 * 牛奶 / 巧克力奶走这条；空瓶子不算；漂白剂、染发剂、脏水不算。
 */
function localDrinkItem(item) {
  if (!item) return false;
  if (item.food) return false; // 有 food 字段的走 localEdibleFood，别两头都判
  const fluid = item.fluid;
  if (!fluid) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  return !localToxicFluid(item);
}

/** 容器里现在装的升数；调用方保证它已经被判成「能喝」。 */
function fluidLitresOf(item) {
  const fluid = item && item.fluid;
  if (!fluid) return 0;
  const amount = Number(fluid.amount);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

/**
 * 家底摘要：打、吃、喝三件事。
 *
 * ── 这一版修的账：一瓶漂白剂被报成一瓶水 ────────────────────────
 * 摘要原本自带第三套吃喝判据：isDrinkItem 只看 fluid.amount > 0，
 * 于是漂白剂（Base.Bleach）和染发剂（fluid.poisonous = true、amount = 1）
 * 都能让摘要写出「水 2」；食物那边只问「有没有 food 字段」，
 * 生培根 / 生肉饼（dangerousUncooked = true）也算进「食」。
 * 现场眼下只有 0 食 0 水，谎报看不出来；可下一步就是去 4 米外的冰箱搬吃喝，
 * 一旦 poisonous 液体进了背包，摘要立刻开始骗观众，也骗反射。
 *
 * 现在的规矩：**计数与 lib/value 逐字同一份判据**，本文件不再持有自己的口径。
 *   · 食物 = lib.isEdibleFood（有 food 字段且安全；生肉 / 腐烂 / 发焦 / 有毒都不算）；
 *   · 饮料 = lib.isDrinkItem 且 !lib.isToxicFluid（漂白剂 / 染发剂 / 脏水不算水）；
 *   · drinkLitres 只累加这几件真能喝的东西的 fluid.amount；
 *   · 毒液一件都不进「食」，也不进「水」。
 * lib 里取不到才退到 localEdibleFood / localDrinkItem / localToxicFluid，
 * 兜底与 lib 同口径、同样排除毒液 —— 兜底自己另发明一套，就是这轮谎报的病根。
 *
 * 仍然只是原来那一次 items 循环里顺手判完：没有新增遍历，没有新增数组，
 * 武器那四个字段（meleeAverage / bestWeaponName / bestWeaponId / equippedMeleeAverage）一个都不碰。
 */
function readGear(items, equippedWeapon) {
  let bestAverage = 0;
  let bestName = null;
  let bestId = null;
  let foodCount = 0;
  let drinkCount = 0;
  let litres = 0;

  // 三份判据每帧解析一次；取不到就是 null，循环里自动走同口径兜底。
  const isEdibleFood = sharedValueFn("isEdibleFood");
  const isDrinkItem = sharedValueFn("isDrinkItem");
  const isToxicFluid = sharedValueFn("isToxicFluid");

  for (const item of items) {
    if (!item) continue;
    if (looksLikeWeapon(item)) {
      const average = meleeAverage(item);
      if (average > bestAverage) {
        bestAverage = average;
        bestName = textOf(item.name) || textOf(item.fullType) || "武器";
        bestId = item.id === undefined ? null : plainValue(item.id);
      }
    }
    // 毒液先判一次：它既不是饭，也不是水，一件都不计数。
    const toxic = isToxicFluid ? isToxicFluid(item) === true : localToxicFluid(item);
    if (toxic) continue;
    if (isEdibleFood ? isEdibleFood(item) === true : localEdibleFood(item)) foodCount += 1;
    if (isDrinkItem ? isDrinkItem(item) === true : localDrinkItem(item)) {
      drinkCount += 1;
      litres += fluidLitresOf(item);
    }
  }

  const equippedAverage = meleeAverage(equippedWeapon);
  const equippedName = equippedWeapon ? (textOf(equippedWeapon.name) || "手中武器") : null;
  const equippedIsBest = equippedAverage > bestAverage;

  return {
    meleeAverage: lib.roundNumber(equippedIsBest ? equippedAverage : bestAverage, 2),
    bestWeaponName: equippedIsBest ? equippedName : bestName,
    bestWeaponId: equippedIsBest ? plainValue(equippedWeapon && equippedWeapon.id) : bestId,
    equippedMeleeAverage: lib.roundNumber(equippedAverage, 2),
    foodCount: foodCount,
    drinkCount: drinkCount,
    drinkLitres: lib.roundNumber(litres, 2)
  };
}

/**
 * 这件东西已经用光了吗（drainable.usesLeft ≤ 0）。
 * 第 32 代：一块用光的抹布包不住伤口，不能算成「手里有敷料」。
 * 字段缺失 / 不是数字时按「没用过」处理 —— 缺数据不许把救命的东西判没。
 */
function dressingUsedUp(item) {
  const drainable = item && item.drainable;
  if (!drainable || typeof drainable !== "object") return false;
  const left = drainable.usesLeft;
  if (left === undefined || left === null || left === "") return false;
  const value = Number(left);
  if (!Number.isFinite(value)) return false;
  return value <= 0;
}

/**
 * 这件东西能不能立刻当敷料用：引擎说能包（medical.canBandage），
 * 或者名字就是绷带 / 创可贴 / 纱布 / **抹布**（第 32 代：抹布本来就能直接包，不用先撕）。
 */
function isDressingItem(item) {
  if (!item) return false;
  if (dressingUsedUp(item)) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  const type = String(item.fullType || "");
  const name = String(item.name || "");
  return DRESSING_HINT.test(type) || DRESSING_HINT.test(name);
}

/** 能撕成布条的衣物：包扎的次优选择，技能拿到手还要先「撕」一下。 */
function isRippableCloth(item) {
  if (!item) return false;
  return item.rippable === true;
}

/**
 * 现场到底还撕不撕得出布 —— 这是第 6 代最贵的一行数字。
 * 现场：背包只有 IDcard / KeyRing，两件 Wound 衣物 equipped=true 且撕不动，
 * 半径 4 格零容器，货架上只有木板钉子，barbecue 是空的。
 * 也就是说「找敷料 / 撕布条」注定空转，可 guard 每 4 秒派一次，把长途 nav 一路顶掉，
 * 血从 100% 流到 0，一步没走出去。
 * → clothSource = 包里可撕衣物 + 附近容器里的可撕衣物 / 绷带 / 纱布；
 *   0 就是「这人根本撕不出布」，任何找布的派发都该被拒。
 * 统一口径在 lib/dressing（guard 与技能共用），取不到时用同规则的本地副本。
 */
function clothSourceOf(items, boxes) {
  const shared = lib.dressing;
  if (shared && typeof shared.clothSourceCount === "function") {
    const value = Number(shared.clothSourceCount({
      inventory: { items: items },
      containers: { containers: boxes }
    }, { radius: CLOTH_SOURCE_RADIUS }));
    if (Number.isFinite(value)) return Math.max(0, Math.round(value));
  }
  let count = 0;
  for (const item of items) {
    if (isDressingItem(item) || isRippableCloth(item)) count += 1;
  }
  for (const box of boxes) {
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > CLOTH_SOURCE_RADIUS) continue;
    for (const item of lib.asList(box.items)) {
      if (isDressingItem(item) || isRippableCloth(item)) count += 1;
    }
  }
  return count;
}

/**
 * 包扎用品的清点。只数「现在能不能用」：dressing 是能直接包的件数（含抹布），
 * cloth 是要先撕的衣服件数，clothSource 是连附近容器一起算的「现场还有几份布」。
 * 三个都是 0，才叫真的没有敷料 ——
 * 现场的判断就是从这里分岔的：有就包扎，没有就去找，找不到就别派人空转。
 */
function readSupply(items, boxes) {
  let dressing = 0;
  let cloth = 0;
  for (const item of items) {
    if (!item) continue;
    if (isDressingItem(item)) {
      dressing += 1;
      continue;
    }
    if (isRippableCloth(item)) cloth += 1;
  }
  return { dressing: dressing, cloth: cloth, clothSource: clothSourceOf(items, boxes) };
}

/**
 * 桥自己的控制状态 —— 第 33 代的「哑巴身体」。
 *
 * 现场实测：连续两次 nav_approach 和一次 nav_head 全部回 intent_lost，
 * 同一时刻 control.armed=false、paused=true、frame=0、intent=null、events 只有一条 installed，
 * state.gameTime 与 actionSeq 都没推进 —— 也就是说身体完全没在被驱动。
 * 可摘要跟正常时一模一样，观众看不出「这人根本发不出动作」。
 *
 * 第 40 代补一笔：那一帧真正致命的是 **paused=true**，不是 armed=false。
 * 后来现场反复证明 armed=false 时 nav_goto / transfer_item / door_toggle 照样落地
 * （人真的走到 kitchen、东西真的进包），armed 只说明 cerebellum 此刻有没有抓方向盘。
 * 所以下面这几个字段照旧原样投影（下游还在读 armed / intent / lastRelease），
 * 但「动作发不出」这句判决只留给 paused / faulted，见 controlText。
 */
function readControl(control) {
  const raw = control || {};
  const frameValue = Number(raw.frame);
  return {
    armed: raw.armed === true,
    intent: raw.intent ? `${raw.intent.kind}:${raw.intent.stance}` : null,
    lastRelease: raw.lastRelease ? raw.lastRelease.reason : null,
    paused: raw.paused === true,
    frame: Number.isFinite(frameValue) ? lib.roundNumber(frameValue, 0) : 0,
    faulted: raw.faulted === true,
    faultText: textOf(raw.faultText)
  };
}

/**
 * 摘要结尾那句桥的控制状态。第 33 代立、第 40 代改口径。
 *
 * ── 这一版修的账：armed=false 被写成「动作发不出」的假警报 ────────────
 * 旧写法只要 `armed !== true` 就进告警分支，于是在这一帧——
 * control.armed=false、paused=false——摘要硬邦邦落下
 * 「⚠桥未接管(frame 548676) 动作发不出」，而同一帧里 nav_goto 回 started、
 * transfer_item / door_toggle 回 accepted/completed，人真的从 livingroom 走进 kitchen、
 * 洋葱真的进了背包。一具**明明在动**的身体被播报成动不了，
 * 观众会去做一堆本来没必要的补救，上层也可能据此误判身体被锁住。
 *
 * 口径与 lib/bridge.js（第 41 代，全仓唯一那一份「桥到底还接不接指令」）对齐，
 * 「动作发不出」只剩两条确定性状态，命中任一才写红字：
 *   ① control.paused === true  —— 游戏自己暂停，意图的租约根本不会被消费；
 *   ② control.faulted === true —— 桥自己报故障（顺带把 faultText 说出来）。
 * armed 与 faulted 是两件事：armed=false 只是「cerebellum 此刻没抓方向盘」，
 * 手动接管、意图刚被释放（lastRelease.reason = nav_arrived / dead）、反射短暂放权都会这样，
 * 而一次性原子操作照样被接受 —— 所以它最多换一句极短的「桥待命」，绝不冒出「动作发不出」。
 *
 * 三种输出，正常态零开销：
 *   · armed 且未暂停未故障 → 空串，一个字都不多说；
 *   · armed=false 且未暂停未故障 → 「 桥待命」（提示，不是告警，不带 ⚠、不说发不出）；
 *   · 暂停 / 故障 → 「 ⚠暂停(frame N) 动作发不出」这类确定性告警。
 */
function controlText(bridge) {
  if (!bridge) return "";

  // 只有这两条算「动作真的发不出」：游戏暂停 / 桥自报故障。
  const stopped = [];
  if (bridge.paused === true) stopped.push("暂停");
  if (bridge.faulted === true) {
    stopped.push(bridge.faultText === null ? "桥故障" : `桥故障 ${bridge.faultText}`);
  }
  if (stopped.length > 0) return ` ⚠${stopped.join(",")}(frame ${bridge.frame}) 动作发不出`;

  // armed=false 只是「桥在待命」：一次性操作照样落地，绝不再喊动作发不出。
  if (bridge.armed !== true) return " 桥待命";
  return "";
}

/* ── 「可走方向」与有效净空（第 38 代）─────────────────────────────── */

/**
 * 取 lib/doors.js 导出的 sectorDoorHint。
 *
 * lib 是**扁平命名空间**（全仓教训：lib.doors.xxx 这类嵌套取用拿到的是 undefined），
 * 所以先取扁平名；万一哪天换成命名空间形状，再退一步取 lib.doors 上的同名函数。
 * 两处都取不到就返回 null —— 调用方必须按「有 doorDist 即不可通行」保守折算。
 */
function sharedDoorHint() {
  const flat = typeof lib !== "undefined" && lib ? lib.sectorDoorHint : null;
  if (typeof flat === "function") return flat;
  const nested = (typeof lib !== "undefined" && lib && lib.doors) ? lib.doors.sectorDoorHint : null;
  return typeof nested === "function" ? nested : null;
}

/**
 * 一条扇区的**有效净空**：把「几格处那扇打不开的门」从几何净空里折掉之后的值。
 *
 * ── 病因（第 38 代，本次修的）────────────────────────────────────
 * 摘要原本直接拿 sector.clearDist 排序取前三，报「可走方向 S 20 格」。
 * 可 clearDist 只统计**墙体几何**：引擎量净空时，门这一格不是墙，
 * 于是「5 格外有一扇门」被算成「这一侧 20 格通畅」—— 锁着的门在几何上
 * 是空的一格，于是被当成了能一路走穿的路。现场铁证（同一帧快照）：
 *   · raw.sectors 的 S 条：clearDist=20, blockedBy="none", doorDist=5, doorState="door_openable"；
 *   · raw.doors 里它指的那扇 door:2152,6094,0:3 是 locked:true、barricaded:false；
 *   · raw.inventory 只有一个空钥匙圈（KeyRing，没有任何能对上的钥匙）；
 *   · 人站在 (2152.5, 6089.5) —— 沿南走 4 格就结结实实撞上那扇打不开的门。
 * 20 格是假账：这 20 格里有 15 格人根本走不到。
 *
 * ── 修法与同源的三处口径 ─────────────────────────────────────────
 * 规矩和 **第 36 代 lib/doors.sectorDoorHint** 是同一条：**门能不能过只以 doors 快照为准**，
 * sectors 的 doorState（现场的 "door_openable"）一个字都不参与放行。
 * 所以这里绝不自写门窗判据，一律把 clue（dir / doorDist / doorState）交给
 * sectorDoorHint（四态封闭：walk / locked / barricade / hint），只认它回的 state：
 *   · "walk"  → 那扇门真的能过（开着 / 有对得上的钥匙 / 窗能翻）→ 净空原样不动；
 *   · 其余三态（locked / barricade / hint）→ 有效净空 = min(clearDist, max(1, doorDist - 1))；
 *   · 该扇区没有 doorDist（不是有限数、或 ≤ 0）→ 这一侧根本没有门线索 → 净空原样不动；
 *   · **取不到 sectorDoorHint（lib 缺一块）→ 只要 doorDist 是有限正数就保守折算**：
 *     看不见的门不许赌，这句话和 lib/doors 第 36 代写下的那一句是同一句。
 * 折算公式与 **mt-21 在 lib/flee.js（第 37 代）** 的那一笔逐字一致：
 * 都是 min(clearDist, max(1, doorDist - 1))、都只信 doors 快照、查不到一律保守 ——
 * 两处口径必须一致，否则摘要说「南面 4 格」而落点算到 20 格，人照样会去撞门。
 *
 * 开销：只在这一处扫，每条带门线索的扇区最多过一遍 doors 快照（通常十几扇），
 * 现场一般 0~2 条扇区有 doorDist，5ms 预算里是几微秒的活；没有新增每帧遍历。
 */
function effectiveClearOf(sector, raw, hintFn) {
  const clear = sector ? sector.clearDist : null;
  if (!isNum(clear)) return null;
  const doorDist = sector ? sector.doorDist : null;
  if (!isNum(doorDist) || doorDist <= 0) return clear;

  const floor = Math.max(clear, 0);
  const cut = Math.min(floor, Math.max(1, doorDist - 1));
  if (typeof hintFn !== "function") return cut;

  const clue = {
    dir: sector.dir,
    doorDist: doorDist,
    doorState: sector.doorState === undefined ? null : sector.doorState
  };
  const hint = hintFn(clue, raw || {});
  if (hint && hint.state === "walk") return floor;
  return cut;
}

/**
 * 「可走方向 W/S 20 格」；全被顶住时给一句实话，而不是留空让人猜。
 *
 * 第 38 代：这里的每一个净空数字都换成**有效净空**（effectiveClearOf：被不可通行的门
 * 截断之后的格数），现场那条 S 方向 clearDist=20 / doorDist=5 / 门 locked:true
 * 不再是「20 格」而是「4 格」。其余逻辑一个字都没改：
 * 同样的 WALKABLE_CLEAR 门槛、同样的排序（有效净空 → 僵尸少 → 方位顺序）、
 * 同样取前三、同样「四周都堵(最空 N 格)」、空数组同样返回空串、文案格式同样。
 * 折算结果顺手写进每个扇区的 effectiveClear（**新增字段**），
 * signals.sectors 的 clearDist 永远是原始值，绝不把折算值写回去。
 */
function routeText(sectors, raw) {
  if (sectors.length === 0) return "";
  const root = raw || {};
  // 门窗判据每帧只解析一次，扇区循环里直接用，不再反复探测 lib。
  const hintFn = sharedDoorHint();
  for (const sector of sectors) {
    sector.effectiveClear = effectiveClearOf(sector, root, hintFn);
  }
  const walkable = sectors
    .filter((sector) => sector.effectiveClear !== null && sector.effectiveClear >= WALKABLE_CLEAR)
    .sort((left, right) => {
      if (right.effectiveClear !== left.effectiveClear) return right.effectiveClear - left.effectiveClear;
      if (left.zombies !== right.zombies) return left.zombies - right.zombies;
      return sectorRank(left.dir) - sectorRank(right.dir);
    });
  if (walkable.length === 0) {
    let tightest = Infinity;
    for (const sector of sectors) {
      if (sector.effectiveClear === null) continue;
      if (sector.effectiveClear < tightest) tightest = sector.effectiveClear;
    }
    return Number.isFinite(tightest) ? `四周都堵(最空 ${Math.round(tightest)} 格)` : "四周情况不明";
  }
  const dirs = walkable.slice(0, 3).map((sector) => sector.dir);
  const reach = Math.round(walkable[0].effectiveClear);
  return `可走方向 ${dirs.join("/")} ${reach} 格`;
}

/**
 * 「最近地标 学校 23m」——旧的按距离那一句，语义与第 39 代之前一字不差。
 * 尾巴那句「西面 23 格有学校（…）」说的是算分第一的地标；
 * 两者指同一个地方时由 project 里的 nearestMarkLine 把这一句让出去，避免同一件事说两遍。
 */
function nearestLandmarkText(landmarks) {
  if (landmarks.length === 0) return "";
  const first = landmarks[0];
  if (first.distance === null) return `最近地标 ${first.name}`;
  return `最近地标 ${first.name} ${Math.round(first.distance)}m`;
}

function gearText(gear) {
  const parts = [];
  parts.push(gear.meleeAverage > 0 ? `近战均伤 ${gear.meleeAverage}` : "无可用武器");
  parts.push(`食 ${gear.foodCount}`);
  parts.push(`水 ${gear.drinkCount}`);
  return parts.join(" ");
}

/** 数出来的非负整数；拿不准就是 0，绝不把 undefined 拼进句子。 */
function countOf(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return 0;
  return Math.round(number);
}

/**
 * 门口那一句：「门 0 个 容器 0 个」，有门时带上最近那扇的距离。
 * 这一句就是「附近到底有没有入口」的答案，不必再下钻快照去数。
 * 第 36 代：锁着几扇另外在摘要尾巴说（见 lockedDoorsText），这里一个字符都不改。
 *
 * 第 37 代：窗户那一段从「窗 5 扇」改成「窗 5 扇(可翻 3)」。
 * 病根是**窗不分可翻 / 锁死** —— 现场 5 扇窗里只有 3 扇 climbable:true 能翻过去，
 * 另 2 扇 locked:true、climbable:false，可摘要只写扇数，观众读成「五个出口」，
 * 于是把一间其实只剩 3 个出口、门口全锁的屋子读成很宽敞。
 * 只有真能翻的扇数等于总扇数时才写回旧样子「窗 N 扇」，不多话；0 扇时照旧不出现。
 */
function openingsText(openings) {
  if (!openings) return "";
  const doorPart = openings.doors > 0
    ? `门 ${openings.doors} 个${openings.nearestDoor === null ? "" : `(最近 ${Math.round(openings.nearestDoor)}m)`}`
    : "门 0 个";
  const boxPart = `容器 ${openings.containers.count} 个`;
  const pieces = [doorPart, boxPart];
  if (openings.windows > 0) {
    const climbable = countOf(openings.climbableWindows);
    pieces.push(climbable === openings.windows
      ? `窗 ${openings.windows} 扇`
      : `窗 ${openings.windows} 扇(可翻 ${climbable})`);
  }
  return pieces.join(" ");
}

/**
 * 摘要尾巴那句实话 —— 「西南/西面的门全锁着(4 扇，没钥匙)，可翻窗 3 扇」。
 *
 * ── 第 36 代：先会说「锁着」────────────────────────────────────
 * 现场：doors 快照 3 扇门全部 locked:true，摘要只写「门 3 个(最近 4m)」，
 * 而 sectors 的 S 方向还写着 door_openable，看上去南面就能出去。
 * 观众需要一眼看出「门是有的，但一扇都过不去」。
 * 只在**真的有门锁着、且一扇开着的门都没有**时说话（doorsOpen > 0 时闭嘴，不刷屏）。
 *
 * ── 第 37 代：两处失真都在**高估可通行性** ──────────────────────────
 *   ① 「只取最近那一扇」：第 36 代只拿最近那扇锁门算方位，
 *      于是三扇锁在不同方位的门被压缩成一个方位。现场铁证（脚下 2152.5/6089.5）：
 *        door 2156,6088 → 东北 4.12m ｜ door 2150,6093 → 西南 4.47m ｜ door 2152,6094 → 正南 5.00m
 *      摘要却写「东北面的门全锁着(3 扇，没钥匙)」—— 观众以为另外两面通着。
 *      → 现在把 readOpenings 收到的**全部**锁门方位去重、按东南西北顺时针排序，
 *        用「/」并列：东北/西南/南面。只有一个方位时保持原来的「 南面的门全锁着(…)」写法。
 *   ② 「窗不分可翻 / 锁死」：门全锁着时观众会以为整间屋子封死，
 *      可现场还有 3 扇窗 climbable:true 能翻过去。
 *      → 有可翻窗就在同一句尾巴补「，可翻窗 3 扇」；
 *        一扇可翻窗都没有、门又全锁着，才写「门窗都过不去」——那是把这间屋子判死的实话。
 * 方位算不出来（坐标不是有限数字）时不编造：lockedDoorDirs 为空，这里只报扇数。
 * 纯字符串拼接，不遍历任何数组 —— 门和窗都在 readOpenings 那一次循环里数完了。
 */
function lockedDoorsText(openings) {
  if (!openings) return "";
  const locked = countOf(openings.lockedDoors);
  if (!(locked > 0)) return "";
  if (openings.doorsOpen > 0) return "";

  const dirs = Array.isArray(openings.lockedDoorDirs) ? openings.lockedDoorDirs : [];
  const where = dirs.length > 0 ? `${dirs.join("/")}面` : "";
  const climbable = countOf(openings.climbableWindows);
  const winTail = climbable > 0 ? `，可翻窗 ${climbable} 扇` : "";
  const allLocked = openings.doors > 0 && locked === openings.doors;

  if (allLocked) {
    // 门全锁着：直说一扇都过不去；连能翻的窗都没有，才把门和窗一起判死。
    const tail = climbable > 0 ? winTail : "，门窗都过不去";
    if (where === "") return ` 门全锁着(${locked} 扇，没钥匙)${tail}`;
    return ` ${where}的门全锁着(${locked} 扇，没钥匙)${tail}`;
  }

  // 只锁了一部分：说「那扇其实是锁着的」；多个方位时只说「那扇门」，别硬凑方位词。
  const single = dirs.length === 1 ? `${dirs[0]}面` : "";
  return ` ${single}那扇门其实是锁着的${winTail}`;
}

/**
 * 伤口敞着的时候，把「手上到底有没有能包的东西」明说出来（没有就写没有）。
 * 连附近容器都撕不出布时写「撕不出布」——这一句就是第 6 代一直缺的那句话。
 * 第 32 代：抹布算 dressing，所以背包里有抹布时这里会如实写「有敷料」，
 * 而不是「无敷料(撕不出布)」—— 那句话曾经让三块抹布原地失效。
 */
function supplyText(supply) {
  if (!supply) return "";
  if (supply.dressing > 0) return ` 有敷料 ${supply.dressing} 件`;
  if (supply.cloth > 0) return " 只有可撕布料";
  if (Number(supply.clothSource) > 0) return " 无敷料(附近有布)";
  return " 无敷料(撕不出布)";
}

/**
 * 赤脚提示：观众看见这人在慢走时，得知道原因不是懒，是脚磨烂了。
 * 赤脚没伤只报「赤脚」，有伤才点明「只能慢走」——这句话和 guard 的慢走规则是同一件事。
 * 第 34 代：barefoot 只在鞋槽明确磨穿 / 引擎明说赤脚时才为真，
 * 所以本世代（鞋在脚上）这里一个字都不会出现，摘要不会再误报「赤脚磨伤」。
 */
function feetText(barefoot, feetWound) {
  if (!barefoot) return "";
  return feetWound ? " 赤脚磨伤(只能慢走)" : " 赤脚";
}

/**
 * 感染 / 敞着没包的伤口提示（第 32 代）。
 * 现场的摘要只在流血（unbandaged）时才提伤口，而双脚是 scratched + woundInfected、
 * 一滴血都不流，于是观众看着「生命 60%」却完全不知道有两处感染伤口敞着 ——
 * 也就看不出「有抹布却一直没包」这件事。这里只读已经投影好的 wounds，不额外遍历。
 */
function infectedText(wounds) {
  const open = wounds.filter((wound) => wound.infected === true && wound.bandaged !== true);
  if (open.length === 0) return "";
  return ` 感染未包 ${open.length} 处(${open.map((wound) => wound.part).join("、")})`;
}

export function project(raw) {
  const root = raw || {};
  const state = root.state || {};
  const control = root.control || {};
  const openingsList = lib.asList((root.doors || {}).doors);
  const boxes = lib.asList((root.containers || {}).containers);
  const zombieList = lib.asList(state.nearestZombies);
  const injuries = lib.asList(state.injuries);
  const wounds = readWounds(state);
  const unbandaged = wounds.filter((wound) => wound.bleeding && !wound.bandaged);
  const threats = readThreats(state, control);
  const bridge = readControl(control);
  const helicopter = state.helicopter || {};
  const items = lib.asList((root.inventory || {}).items);
  const barefoot = barefootOf(state);
  const feetWound = feetWoundOf(injuries);
  // 门窗 + 容器只遍历一次：计数、最近门距离、箱内件数、锁着几扇、
  // 可翻 / 锁死的窗、每一扇锁门的方位都在这里出（第 37 代：方位要脚下这一格，所以把 state 传进去）。
  const openings = readOpenings(openingsList, boxes, state);
  // 地标表也只归一一次，两套排法共用（第 39 代）：
  //   · nearest —— 最近的 5 条（signals.landmarks，旧语义不变）；
  //   · top     —— 算分最高的 5 条（signals.landmarksTop，技能挑宏观目的地用）。
  const landmarkBoard = readLandmarkBoard(root);
  // 摘要末尾那句「西面 23 格有学校（…）」；地标为空 / 缺距离时就是空串，一句话都不说。
  const landmarkTail = valueLandmarkTail(landmarkBoard);

  const vitals = {
    // 第 36 代：只认真正的数字。旧写法 lib.roundNumber(state.bodyHealth) 在字段缺失时
    // 会兜底返回 0（roundNumber 的第一句就是 !Number.isFinite → 0），
    // 于是一个「不知道」被美化成了「已经死了」，穿透下游所有 isFinite 保护。
    // 现在取不到就是 null，摘要写「生命 未知」。
    health: strictHealthOf(state),
    endurance: lib.roundNumber(state.endurance, 2),
    fatigue: lib.roundNumber(state.fatigue, 2),
    hunger: lib.roundNumber(state.hunger, 2),
    thirst: lib.roundNumber(state.thirst, 2),
    pain: lib.roundNumber(state.pain, 2),
    inventoryWeight: lib.roundNumber(state.inventoryWeight, 2),
    maxWeight: lib.roundNumber(state.maxWeight, 2),
    // 两个布尔放这里：readNeeds 只对数字字段做比较，多两个布尔不会干扰饥渴判断。
    barefoot: barefoot,
    feetWound: feetWound
  };
  const needs = readNeeds(vitals);

  const signals = {
    identity: {
      name: state.name || "unknown",
      dead: state.playerDead === true,
      asleep: state.isAsleep === true,
      outside: state.isOutside === true,
      roomName: state.roomName || null,
      buildingId: state.buildingId === undefined ? null : state.buildingId
    },
    // vitals 只留数字和布尔：渲染层不会把对象拼成 [object Object]。
    // health 是唯一允许为 null 的一项：null 的语义是「不知道」，不是「0 血」（第 36 代）。
    vitals: {
      health: vitals.health,
      endurance: vitals.endurance,
      fatigue: vitals.fatigue,
      hunger: vitals.hunger,
      thirst: vitals.thirst,
      pain: vitals.pain,
      inventoryWeight: vitals.inventoryWeight,
      maxWeight: vitals.maxWeight,
      // 赤脚 + 脚上有伤 → guard 把跑步强制成慢走（第 7 代死于赤脚跑烂脚）。
      // 第 34 代：barefoot 与 lib/barefoot.barefootNow() 同一条判据，缺数据按有鞋算。
      barefoot: vitals.barefoot,
      feetWound: vitals.feetWound
    },
    // 放在 signals 顶层：vitals 只留数字，渲染层不会把对象拼成 [object Object]。
    needs: {
      thirsty: needs.thirsty,
      hungry: needs.hungry,
      tired: needs.tired
    },
    wounds: wounds,
    bleedingCount: unbandaged.length,
    shoes: { condition: state.shoesCondition === undefined ? null : lib.roundNumber(state.shoesCondition) },
    weapon: state.equippedWeapon || null,
    threats: threats,
    pinned: pinnedBy(zombieList),
    // 旧的字段保持原语义（downstream 还在读），第 36 代新增 lockedDoors 只做加法：
    // 它是 doorsClosed 的子集，含义是「这些门锁着，没有对得上的钥匙就过不去」。
    // 第 37 代再加三块，同样只做加法：可翻窗数、锁死窗数、锁门所在的方位词集合。
    // 旧 7 个字段（doorsOpen / doorsClosed / doors / windows / barricaded / lockedDoors /
    // nearestDoor）的含义与数值语义一个字都没改 —— doors 仍是 open+closed，
    // doorsClosed 仍包含锁着的门，windows 仍是全部窗（不分可翻与否）。
    openings: {
      doorsOpen: openings.doorsOpen,
      doorsClosed: openings.doorsClosed,
      doors: openings.doors,
      windows: openings.windows,
      barricaded: openings.barricaded,
      lockedDoors: openings.lockedDoors,
      nearestDoor: openings.nearestDoor,
      climbableWindows: openings.climbableWindows,
      lockedWindows: openings.lockedWindows,
      lockedDoorDirs: openings.lockedDoorDirs
    },
    containers: openings.containers,
    helicopter: { active: helicopter.active === true },
    // armed / intent / lastRelease 原样保留；paused / frame / faulted / faultText 只做加法，
    // 这样「桥掉了」这件事在信号里也查得到，不必再去下钻原始快照。
    control: bridge,
    // 三块「开局就要看得见」的新信息：最近地标、能不能走、身上还有多少打吃喝。
    // landmarks 仍是按距离的最近 5 条（旧语义）；landmarksTop 是第 39 代新增的按价值算分前 5 条，
    // 每条都是 { id, kind, name, value, x, y, direction, distance, score }。
    landmarks: landmarkBoard.nearest,
    landmarksTop: landmarkBoard.top,
    // 第 38 代：clearDist 仍是原始几何净空；doorDist / doorState 是新带的线索，
    // effectiveClear 由 routeText 折算后填进来（有效净空），绝不覆盖 clearDist。
    sectors: readSectors(root),
    // 吃喝计数与 lib/value 同一份判据：毒液既不算饭也不算水（第 35 代）。
    gear: readGear(items, state.equippedWeapon || null),
    // 敷料清点是 guard 分岔的唯一依据：有就包（含抹布），没有就去找，撕不出布就别派人空转。
    supply: readSupply(items, boxes)
  };

  const weapon = signals.weapon;
  const weaponText = weapon ? `${weapon.name} ${weapon.condition}/${weapon.conditionMax}` : "空手";
  const place = signals.identity.outside ? "室外" : `室内 ${signals.identity.roomName || ""}`.trim();
  const closest = threats.nearest === null ? "附近无威胁" : `最近僵尸 ${threats.nearest}m`;
  const blood = unbandaged.length === 0
    ? ""
    : ` 流血 ${unbandaged.length} 处(${unbandaged.map((wound) => wound.part).join("、")})${supplyText(signals.supply)}`;
  const infected = infectedText(wounds);
  const tags = needTags(vitals, needs);
  const needsText = tags === "" ? "" : ` ${tags}`;
  const feet = feetText(barefoot, feetWound);
  const openingsPart = openingsText(openings);
  const lockedPart = lockedDoorsText(openings);
  // 尾巴那句已经点名了算分第一的地标时，就别再写一遍「最近地标 X」——
  // 同一件事说两遍只会让直播间摘要更难读（第 39 代）。
  const nearestMarkLine = landmarkTail !== "" && sameLandmark(landmarkBoard.nearest[0], landmarkBoard.top[0])
    ? ""
    : nearestLandmarkText(landmarkBoard.nearest);
  // routeText 拿 root 是为了把「几格处那扇门到底能不能过」问到 doors 快照（第 38 代）。
  const extras = [gearText(signals.gear), routeText(signals.sectors, root), nearestMarkLine]
    .filter((piece) => piece !== "")
    .join(" ");
  // 第 36 代：生命段走 healthText —— 数字在时照旧「生命 100%」，
  // 一个数字都取不到时写「生命 未知」，绝不再写那个伪造的「生命 0%」。
  const base = `${signals.identity.name} ${healthText(signals.vitals.health)}${blood}${infected}${needsText}${feet} ${weaponText} ${closest} ${place} ${openingsPart}`;
  const world = extras === "" ? base : `${base} ${extras}`;
  // 桥的控制状态落在最末尾。第 40 代改了口径：只有游戏真暂停 / 桥真报故障才写
  // 「动作发不出」；armed=false 只是「桥待命」，一句话带过，绝不把在动的身体播报成动不了
  // （见 controlText 里那一帧的铁证：armed=false 时人真的走到了 kitchen、东西真的进包）。
  // 第 39 代：地标那句（算分第一的地方 + 能拿到什么）紧贴着控制状态那句之前落下。
  const summaryText = `${world}${lockedPart}${landmarkTail}${controlText(bridge)}`;
  return { summaryText: summaryText.trim(), signals: signals };
}
