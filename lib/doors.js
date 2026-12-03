/**
 * 门窗的通行判据 —— 全仓唯一一份：这扇门值不值得走过去试、试不成到底算哪种失败。
 *
 * ── 为什么非要有这个文件 ─────────────────────────────────────────
 * 现场铁证：building 16 南侧四扇门 locked:true、barricaded:false。
 * house_raid 挨个 nav_approach → door_toggle(unlock) → door_toggle(open)，
 * state.recentActions 里 seq27/28/30/32 连续四条 ISLockDoor outcome 全是 cancelled
 * —— 没有匹配的钥匙，游戏连动作都不肯做完。
 * 四扇门、四趟步法、四条废动作，白跑；而这一代唯一成功进去的 building 18 那扇门是
 * locked:false。结论很硬：**带锁的门基本等于此路不通**。
 *
 * 所以这里的默认裁决是：locked === true 的门**直接跳过** ——
 * 不 nav_approach 去够它、不试 unlock。只有当背包里真的有钥匙类物品，
 * 而且这把钥匙能跟这扇门对上（门快照带 keyId / keys 这类显式字段，
 * 或者门快照带楼名 / 名牌，和钥匙名字里的特征词对得上）才允许试一次。
 * 「手里有把不认识的钥匙」不算对得上：那正是被 cancelled 的那四条的成因。
 *
 * ── 第二件账：失败要分清是哪种 ───────────────────────────────────
 * 以前收尾只会说「试了 4 个门/窗都没能进去」，四种完全不同的处境被压成一句话：
 *   · barricade  门窗全被钉死（有撬棍的下一趟才轮得上）；
 *   · locked     门锁着、身上没对应的钥匙（此路不通，换楼）；
 *   · unreachable 看得见入口但走过去够不到（路被堵 / 导航驳回）；
 *   · blocked    够到了但打不开、翻不过去；
 *   · far        在别的楼层或者超出搜索半径。
 * 分类是行为决策的依据：前两种应该立刻换地方，第三种值得绕一小步再试。
 * 所以 pickEntries 会把每个候选被筛掉的原因一起交出来，failureText 负责如实翻译。
 *
 * ── 第 36 代：门能不能过，只以 doors 快照为准 ────────────────────
 * 现场铁证（同一栋楼、同一帧快照）：
 *   · sectors 的 S 方向写着 clearDist=20、doorDist=5、doorState="door_openable"，
 *     看着就是「往南走 5 格有扇能开的门」；
 *   · 可它指的那扇 door:2152,6094,0:3 在 doors 快照里 locked:true、barricaded:false，
 *     inventory 里没有任何钥匙；同一帧另外几扇也是 locked:true / climbable:false。
 * 也就是说那条「南面能走」的暗示是假的，而它很贵：照着走过去，只会换来一条 cancelled。
 *
 * 所以从这一代起，本仓立一条硬规矩：
 *   **门能不能过，只以 doors 快照里的 locked / barricaded / climbable 为准。**
 *   sectors 的 doorState / doorDist **只当「这个方向有一扇门」的线索**，
 *   它既不是通行许可，也不是拒绝；最终裁决一律回到 doors 快照。
 *   sectorDoorHint() 是这条规矩的唯一出口：四态封闭，不给第五种回答。
 *
 * ── 第 41 代：判门这件事本身也是有成本的，别把它做成乘法 ──────────
 * 现场：出生屋 laundry（10 个容器）先被 '#next: execution exceeded 5 ms' 打断过一次，
 * 改成增量扫描之后，在 kitchen（14 个容器、4 扇门）里**又**被打断。
 * 审完热路径发现，除了容器扫描，还有一条被忽略的同步热点就在这个文件里：
 *   entryVerdict → keyMatches → keysOf → isKeyItem（每条都跑几次标签正则）
 *   → featuresOf（又是一串 replace + split + 正则，对每把钥匙重算一遍）。
 * 每扇 locked 的门都整套跑一遍，而 pickEntries 在一次「进屋 / 离屋 / 找一段路」里
 * 各被调一次 —— 门的数量和钥匙的数量一乘，就是几百微秒。
 *
 * 这一代只做「同一次判定不重复拆词」，判据一个字都没改：
 *   · keysOf 的结果对**同一次** pickEntries 复用（一次判定只看一遍背包）；
 *   · isKeyItem / featuresOf 的结论按「物品的 fullType + 名字」记进一张有硬上界的小表
 *     （钥匙圈的名字一辈子不变，跨 resume 复用是安全的）；
 *     表满了就整表清空，绝不让缓存自己长成新的负担；
 *   · 拉丁词与中文片段的比对从 indexOf 换成 Set，特征再多也是常数级；
 *   · keyMatches 里每把钥匙的词只拆一次（以前是「每扇门 × 每把钥匙 × 每段文字」）。
 * 对外导出、返回值、语义全部逐字不变。
 *
 * ── 第 44 代：加一个「路标」出口 doorWays ─────────────────────────
 * 一笔跑出来的账：学校里 run 一趟只翻 3 件就报「1 栋楼是空的」，
 * 而真正的主楼在 20 格外还躺着大书包和食堂食物。
 * 根因不在门的判据，而在**「这栋楼有没有东西」没法用一帧快照回答**：
 * containers 快照半径只有几格，也没有房间名，站在东厢房看不见西厢房。
 * 于是技能需要一份「同层还有哪些门 / 窗可以走过去」的清单，一扇门就是一处房间边界。
 *
 * doorWays 只是把已有判据重新排一次版：**能不能过仍然只问 entryVerdict**，
 * 一个字都没有新增规则；它多给的只是「什么种类、在多远、能不能过、为什么不能过」。
 * 排序：能过的在前，然后按距离 —— 调用方取第一个没走进去过的，就是最近那扇门。
 *
 * ── 第 71 代：进屋之后，屋里还有哪些开口通着街 ────────────────────
 * 现场铁证（本代，逐帧照抄）：
 *   · state.isOutside = false、roomName = "bank"、buildingId = 124 —— 人真的进屋了；
 *   · 同一帧 state.nearestZombies：
 *       {id:7998, distance:1.14, visible:true, targetsPlayer:true, sameBuilding:false}
 *       {id:5606, distance:1.67, visible:true}
 *   · doors 快照（同一帧）：door:2085,5835 与 door:2086,5835 都是 exterior:true、
 *       locked:false，**都还开着**；window:2083 / 2084 / 2085 / 2082 / 2081,5835
 *       全在 y=5835 这面朝街的墙上，locked:true、climbable:false，
 *       hasCurtain 只有两扇、curtainOpen 已经是 true。
 *
 * 结论只有一句：**进屋不等于断视线。** 技能只关了「自己走过的那一扇门」，
 * 可同一面墙上还有另一扇外门开着、一整排窗朝着街 —— 于是 visible 仍然是 true、
 * targetsPlayer 仍然是 true。visible 就是引擎亲手写下的「它现在还看得见我」，
 * 比任何推断都硬。
 *
 * 所以「这一个开口现在通不通、要不要动手、动什么」这套判据也只在这里有一份：
 *   · sealVerdict(raw, row, options) —— 单个开口的现状（门 / 帘子 / 封不上 / 不算开口）；
 *   · sealTargets(raw, options)      —— 同栋同层所有还通着街的开口，连封不上的原因一起交。
 * 两条都只读快照、不下发任何动作；「到底关掉没有」永远由调用方回读快照回答。
 * 技能层**不许**再自己看一眼 type / hasCurtain / curtainOpen 就拍板 ——
 * 那正是「同一帧两处相反结论」的病根。
 */

/** 拆词后认「这是钥匙」：key / keys / keyring / keycard / keypad。Turkey 拆成 turkey，不会被误判。 */
const KEY_TOKEN = /^key(s|ring|card|pad)?$/;
/** 中文名里的钥匙词。 */
const KEY_NAME = /钥匙|门卡|门禁|磁卡/;
/** 从钥匙名字里剥掉的通用部分，剩下的才是「这把钥匙属于谁」。 */
const KEY_GENERIC_CN = /钥匙圈|钥匙串|钥匙|门卡|门禁卡|磁卡|一串|串/g;

/** 拉丁词里的通用词：这些词配不上任何一扇具体的门。 */
const STOP_LATIN = {
  base: true,
  item: true,
  inv: true,
  iso: true,
  object: true,
  door: true,
  doors: true,
  window: true,
  windows: true,
  frame: true,
  key: true,
  keys: true,
  keyring: true,
  keycard: true,
  keypad: true,
  car: true,
  house: true,
  building: true,
  wood: true,
  metal: true,
  lock: true,
  locked: true,
  the: true,
  and: true,
  with: true,
  for: true
};

/** 「有意义的词」最短长度：拉丁 4 字母、中文 2 字。 */
const MIN_LATIN = 4;
const MIN_CJK = 2;

/**
 * 扇区线索与快照里那扇门「对得上」的距离容差（格）。
 * 扇区的 doorDist 是引擎从人身上量的，door 行的 distance 是快照自己量的，
 * 两边差个一两格很正常；容差只用来把线索绑到某一扇具体的门上，
 * **绝不用来放行** —— 绑上了还是回去问 entryVerdict。
 */
const CLUE_TOLERANCE = 2;

/**
 * 「这个词是不是钥匙 / 这件东西的特征词有哪些」的记忆表容量。
 * 满了就整表清空重来 —— 硬上界，缓存不许自己长成负担。
 */
const WORD_MEMO_CAP = 96;

/** doorWays 一次最多看多少条 doors 快照（快照本来只有几十条，这只是防御性硬上界）。 */
const DOOR_WAY_CAP = 64;

/** sealTargets 一次最多看多少条 doors 快照（同上，防御性硬上界）。 */
const SEAL_SCAN_CAP = 64;

/** 失败种类的短标签（收尾报告直接用这一份）。 */
export const FAIL_LABEL = {
  barricade: "门窗全被钉死",
  locked: "门锁着没钥匙",
  unreachable: "够不到",
  blocked: "打不开",
  far: "离得太远",
  other: "认不出入口"
};

/**
 * sectorDoorHint 的四个状态 —— 封闭集合，不存在第五种回答。
 * state 是给代码判的键，label 是给人看的话。
 */
export const SECTOR_HINT = {
  walk: "可走",
  locked: "锁着没钥匙",
  barricade: "被钉死",
  hint: "只是线索、快照里查无此门（不可通行）"
};

/** 报告里的单位：门用「扇」，其余用「处」。 */
const FAIL_UNIT = {
  barricade: "处",
  locked: "扇",
  unreachable: "处",
  blocked: "处",
  far: "处",
  other: "处"
};

/** 报告里的固定顺序：先说最没救的，再说值得绕一步的。 */
export const FAIL_ORDER = ["barricade", "locked", "unreachable", "blocked", "far", "other"];

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/* ── 有硬上界的词表记忆 ─────────────────────────────────────────────
 *
 * 这里的键是「物品的 fullType + 名字」这种**一辈子不会变**的文字，
 * 所以跨 resume 复用是安全的；容量满了整表清空，绝不无限增长。
 * 注意：没有任何「门的状态」进缓存 —— locked / barricaded / climbable
 * 永远现读现判，缓存只记「这几个字拆出来是什么词」。
 */

const wordMemo = { map: {}, size: 0 };

/** 取一个记忆槽；满了就整表清空（硬上界）。 */
function memoSlot(key) {
  const hit = wordMemo.map[key];
  if (hit !== undefined) return hit;
  if (wordMemo.size >= WORD_MEMO_CAP) {
    wordMemo.map = {};
    wordMemo.size = 0;
  }
  return undefined;
}

function memoPut(key, value) {
  wordMemo.map[key] = value;
  wordMemo.size += 1;
  return value;
}

/** 拉丁词：下划线当空格、驼峰拆开、中文整段剔掉，全部小写。 */
function latinTokens(text) {
  const latin = String(text === null || text === undefined ? "" : text)
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[\u4e00-\u9fff]+/g, " ");
  const out = [];
  for (const token of latin.split(/[^0-9A-Za-z]+/)) {
    const low = String(token || "").toLowerCase();
    if (low !== "") out.push(low);
  }
  return out;
}

/** 中文片段：先剥掉「钥匙圈 / 门卡 / 一串」这类通用词，剩下的才用来对楼名。 */
function cjkRuns(text) {
  const out = [];
  const runs = String(text === null || text === undefined ? "" : text).match(/[\u4e00-\u9fff]+/g);
  if (!runs) return out;
  for (const run of runs) {
    const cleaned = run.replace(KEY_GENERIC_CN, "");
    if (cleaned.length >= MIN_CJK) out.push(cleaned);
  }
  return out;
}

/**
 * 一段文字里的可比较特征：有意义的拉丁词 + 有意义的 2 字以上中文片段。
 * latinSet 用对象当集合用，比对就是一次属性读取（以前是数组 indexOf）。
 * 结论按文字内容记忆（文字不变，拆出来的词就不变）。
 */
function featuresOf(text) {
  const source = String(text === null || text === undefined ? "" : text);
  const cached = memoSlot(source);
  if (cached !== undefined) return cached;

  const latin = [];
  const latinSet = {};
  for (const token of latinTokens(source)) {
    if (STOP_LATIN[token] === true) continue;
    if (token.length < MIN_LATIN) continue;
    if (latinSet[token] === true) continue;
    latinSet[token] = true;
    latin.push(token);
  }
  return memoPut(source, { latin: latin, latinSet: latinSet, cjk: cjkRuns(source) });
}

/**
 * 这件东西是不是钥匙类物品（钥匙圈、车钥匙、门卡；钥匙圈里的钥匙也是独立的物品行）。
 * 结论按「fullType + 名字」记忆：同一把钥匙被问一百次也只拆一次词。
 */
export function isKeyItem(item) {
  if (!item) return false;
  const fullType = String(item.fullType || "");
  const name = String(item.name || "");
  const memoKey = "k:" + fullType + "\u0000" + name;
  const cached = memoSlot(memoKey);
  if (cached !== undefined) return cached === true;

  let hit = false;
  for (const token of latinTokens(fullType + " " + name)) {
    if (KEY_TOKEN.test(token)) {
      hit = true;
      break;
    }
  }
  if (!hit && (KEY_NAME.test(name) || KEY_NAME.test(fullType))) hit = true;
  memoPut(memoKey, hit);
  return hit;
}

/** 背包里所有钥匙类物品（袋子里的钥匙也会作为独立物品出现在 inventory.items 里）。 */
export function keysOf(raw) {
  const out = [];
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (isKeyItem(item)) out.push(item);
  }
  return out;
}

/** 门快照里可能带的「钥匙线索」字段，摊平成一串可比较的字符串。 */
export function explicitKeyIds(row) {
  const out = [];
  if (!row) return out;
  const fields = ["keyId", "keyIds", "key", "keys", "neededKey", "requiredKey", "keyRing"];
  for (const field of fields) {
    const value = row[field];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const one of value) {
        const text = String(one === null || one === undefined ? "" : one).trim();
        if (text !== "") out.push(text);
      }
      continue;
    }
    const text = String(value).trim();
    if (text !== "") out.push(text);
  }
  return out;
}

/** 门这一侧的描述文字（楼名、名牌、类型名），用来和钥匙名字对特征词。 */
function rowText(row) {
  if (!row) return "";
  const parts = [row.name, row.buildingName, row.defName, row.label, row.fullType, row.description];
  const out = [];
  for (const part of parts) {
    if (part === null || part === undefined) continue;
    out.push(String(part));
  }
  return out.join(" ");
}

/**
 * 这把钥匙对得上这扇门吗。
 * 两道判据，任何一道成立才算对得上：
 *   1) 门快照里有显式的钥匙标识（keyId / keys …），且背包里某把钥匙的 fullType 或名字里含它；
 *   2) 门快照带楼名 / 名牌，和钥匙名字里的特征词重合（去掉 key / door / building 这类通用词之后）。
 * 「身上有把钥匙」本身不算 —— 不认识的钥匙去试锁，只会换来一条 cancelled 的 ISLockDoor。
 *
 * 成本口径（第 41 代）：每把钥匙的词只拆一次（特征按文字记忆），
 * 拉丁词比对是一次属性读取，中文片段是小数组的两两 contains ——
 * 所以这里的花费只跟「钥匙有几把」有关，跟背包里别的东西有几件无关。
 */
export function keyMatches(raw, row) {
  if (!row) return false;
  const keys = keysOf(raw);
  if (keys.length === 0) return false;

  // 每一把钥匙只拆一次词，后面两套判据都用这一份。
  const keyFeat = [];
  for (const key of keys) {
    keyFeat.push({
      text: String(key.fullType || "") + " " + String(key.name || ""),
      feat: featuresOf(String(key.fullType || "") + " " + String(key.name || ""))
    });
  }

  const wanted = explicitKeyIds(row);
  if (wanted.length > 0) {
    for (const one of keyFeat) {
      for (const id of wanted) {
        if (one.text.indexOf(id) >= 0) return true;
      }
    }
  }

  const doorFeat = featuresOf(rowText(row));
  if (doorFeat.latin.length === 0 && doorFeat.cjk.length === 0) return false;
  for (const one of keyFeat) {
    for (const token of one.feat.latin) {
      if (doorFeat.latinSet[token] === true) return true;
    }
    for (const run of one.feat.cjk) {
      for (const other of doorFeat.cjk) {
        if (run.indexOf(other) >= 0 || other.indexOf(run) >= 0) return true;
      }
    }
  }
  return false;
}

/** 这一行是门还是窗；认不出来返回空串。 */
export function kindOf(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 一张空的分类计数表。 */
export function emptyCounts() {
  return {
    total: 0,
    barricade: 0,
    locked: 0,
    unreachable: 0,
    blocked: 0,
    far: 0,
    other: 0
  };
}

/**
 * 这一扇门 / 窗能不能走过去试。
 * 返回 { ok:true, reason:"door"|"window"|"key", keyed } 或 { ok:false, reason:"barricade"|"locked"|"unreachable"|"blocked"|"far"|"other" }。
 * options：{ maxDist, z } —— z 给了就只认同层的入口（隔着楼层没有「走过去」这回事）。
 */
export function entryVerdict(raw, row, options) {
  const opts = options || {};
  if (!row) return { ok: false, reason: "other" };
  const kind = kindOf(row);
  if (kind === "") return { ok: false, reason: "other" };
  if (row.barricaded === true) return { ok: false, reason: "barricade" };

  const distance = Number(row.distance);
  const maxDist = Number(opts.maxDist);
  if (Number.isFinite(distance) && Number.isFinite(maxDist) && distance > maxDist) {
    return { ok: false, reason: "far" };
  }
  const here = Number(opts.z);
  const rowZ = Number(row.z);
  if (Number.isFinite(here) && Number.isFinite(rowZ) && rowZ !== here) {
    return { ok: false, reason: "far" };
  }

  if (kind === "window") {
    if (row.climbable === false) return { ok: false, reason: "blocked" };
    return { ok: true, reason: "window", keyed: false };
  }
  if (row.locked === true) {
    // 只有真的握到对得上的钥匙才允许试这一扇 —— 否则 unlock 一定被 cancelled。
    if (keyMatches(raw, row)) return { ok: true, reason: "key", keyed: true };
    return { ok: false, reason: "locked", keyMissing: true };
  }
  return { ok: true, reason: "door", keyed: false };
}

/**
 * 从当前 doors 快照里挑出值得试的入口：门优先（要用钥匙的排前面，其次开着的、近的），
 * 门走不通才轮到窗。锁着没钥匙的、被钉死的、别的楼层的、Too far 的全部记进 rejected / counts。
 * 返回 { list, rejected:[{objectKey, reason}], counts, doors, windows }。
 *
 * 注意：这是**同步**函数，一次就把 doors 快照走完。调用方（技能）要按快照指纹缓存它，
 * 别在同一个 doors 快照上连着问好几次 —— 每问一次都要给每扇 locked 的门核一遍钥匙。
 * 这里用不着改成协程：doors 快照本来就只有几十条（5 格半径），一次走完是几十微秒的量级。
 */
export function pickEntries(raw, options) {
  const opts = options || {};
  const maxDist = Number.isFinite(Number(opts.maxDist)) ? Number(opts.maxDist) : 14;
  const limit = Math.max(1, Math.round(num(opts.limit, 4)));
  const counts = emptyCounts();
  const rejected = [];
  const doors = [];
  const windows = [];

  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    counts.total += 1;
    const verdict = entryVerdict(raw, row, { maxDist: maxDist, z: opts.z });
    if (verdict.ok !== true) {
      const reason = String(verdict.reason || "other");
      counts[reason] = num(counts[reason], 0) + 1;
      rejected.push({ objectKey: row.objectKey, reason: reason });
      continue;
    }
    const distance = Number(row.distance);
    const scored = {
      row: row,
      distance: Number.isFinite(distance) ? distance : Infinity,
      keyed: verdict.keyed === true ? 1 : 0,
      shut: row.open === true ? 0 : 1
    };
    if (verdict.reason === "window") windows.push(scored);
    else doors.push(scored);
  }

  const order = (left, right) =>
    left.keyed - right.keyed || left.shut - right.shut || left.distance - right.distance;
  doors.sort(order);
  windows.sort(order);

  const list = [];
  for (const one of doors) list.push(one.row);
  for (const one of windows) list.push(one.row);
  return {
    list: list.slice(0, limit),
    rejected: rejected,
    counts: counts,
    doors: doors.length,
    windows: windows.length
  };
}

/**
 * 同层、半径内的门窗坐标 —— 给「一栋楼逐个房间走一遍」当路标用。
 *
 * 为什么需要它：containers 快照既没有房间名、半径又只有几格，站在东厢房看不见西厢房的柜子，
 * 于是「这栋楼到底有没有东西」根本没法用一帧快照回答。
 * 真正可靠的路标是**门**：门就是房间的边界，走到每一扇还能过的门跟前，
 * 就等于进过它两侧的房间，再重新读一次快照就有新视野。
 *
 * 返回 [{ objectKey, kind, x, y, z, distance, open, locked, barricaded, passable, reason, keyed }]
 *   passable 用的仍是 entryVerdict（全仓唯一判据）：
 *   被钉死 / 锁着又没对得上钥匙 / 翻不过去的都是 false，reason 就是那种失败。
 * 排序：能过的在前，然后按距离 —— 调用方取第一个没走进去过的，就是最近那扇门。
 * 成本：doors 快照本来只有几十条（5 格半径），一次走完是几十微秒，同步函数即可。
 *
 * options：{ maxDist（默认 14）, z（默认取 state.z）, limit（默认 24）, kind（"door" / "window"，可选） }
 */
export function doorWays(raw, options) {
  const opts = options || {};
  const maxDist = Number.isFinite(Number(opts.maxDist)) ? Math.max(1, Number(opts.maxDist)) : 14;
  const limit = Math.max(1, Math.round(num(opts.limit, 24)));
  const only = String(opts.kind || "");
  const root = raw || {};
  const state = root.state || {};
  const hereZ = Number.isFinite(Number(opts.z)) ? Number(opts.z) : Number(state.z);
  const hereX = Number(state.x);
  const hereY = Number(state.y);

  const rows = [];
  const source = lib.asList((root.doors || {}).doors);
  const stop = Math.min(source.length, DOOR_WAY_CAP);
  for (let index = 0; index < stop; index += 1) {
    const row = source[index];
    if (!row) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (only !== "" && only !== kind) continue;
    const x = Number(row.x);
    const y = Number(row.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(hereZ) && Number.isFinite(rowZ) && rowZ !== hereZ) continue;

    let distance = Number(row.distance);
    if (!Number.isFinite(distance) && Number.isFinite(hereX) && Number.isFinite(hereY)) {
      const dx = x - hereX;
      const dy = y - hereY;
      distance = Math.sqrt(dx * dx + dy * dy);
    }
    if (!Number.isFinite(distance)) distance = Infinity;
    if (distance > maxDist) continue;

    const verdict = entryVerdict(root, row, {
      maxDist: maxDist,
      z: Number.isFinite(hereZ) ? hereZ : undefined
    });
    rows.push({
      objectKey: row.objectKey,
      kind: kind,
      x: x,
      y: y,
      z: Number.isFinite(rowZ) ? rowZ : (Number.isFinite(hereZ) ? hereZ : null),
      distance: distance,
      open: row.open === true,
      locked: row.locked === true,
      barricaded: row.barricaded === true,
      passable: verdict.ok === true,
      reason: String(verdict.reason || "other"),
      keyed: verdict.keyed === true
    });
  }

  rows.sort((left, right) => {
    if (left.passable !== right.passable) return left.passable ? -1 : 1;
    return left.distance - right.distance;
  });
  return rows.slice(0, limit);
}

/**
 * 第 36 代：扇区里的「这个方向有一扇门」这条线索，到底算不算一条能走的路。
 *
 * 输入：
 *   · clue     —— sectors 里的一条扇区（读 dir / doorDist / doorState，其它字段不看）；
 *   · raw      —— 当前整帧原始快照（doors 是唯一通行依据，inventory 里找钥匙）；
 *   · options  —— { z, tolerance } 可选：z 缺省取 state.z，tolerance 缺省 CLUE_TOLERANCE。
 * 输出：{ state, ok, label, objectKey, row, reason, clue, detail? }
 *   state 只能是 SECTOR_HINT 里的四个键之一。
 *
 * 规矩只有一条：**线索只负责指出「哪个方向大概有扇门」**。
 * 找到那扇门之后，能不能过一律回去问 entryVerdict —— 这里的 locked / barricaded /
 * climbable 全是 doors 快照说的，sectors 的 doorState 一个字都不参与放行。
 * 快照里对不上的（距离差得远、楼层不同、根本没有）就是不可通行。
 */
export function sectorDoorHint(clue, raw, options) {
  const opts = options || {};
  const root = raw || {};
  const answered = {
    state: "hint",
    ok: false,
    label: SECTOR_HINT.hint,
    objectKey: null,
    row: null,
    reason: "no_row",
    clue: clue || null
  };
  if (!clue) {
    answered.detail = "这一侧没有门线索";
    return answered;
  }

  const clueDist = Number(clue.doorDist);
  if (!Number.isFinite(clueDist)) {
    answered.detail = "这一侧没有门线索";
    return answered;
  }

  const state = root.state || {};
  const hereX = Number(state.x);
  const hereY = Number(state.y);
  const known = Number.isFinite(hereX) && Number.isFinite(hereY);
  const origin = known ? { x: hereX, y: hereY } : null;
  const stateZ = Number(state.z);
  const here = Number.isFinite(Number(opts.z))
    ? Number(opts.z)
    : (Number.isFinite(stateZ) ? stateZ : null);
  const tolerance = Number.isFinite(Number(opts.tolerance))
    ? Math.max(0, Number(opts.tolerance))
    : CLUE_TOLERANCE;

  // 把线索绑到快照里的某一扇门上：同层、门、距离最接近 doorDist。
  let best = null;
  let bestDelta = Infinity;
  for (const row of lib.asList((root.doors || {}).doors)) {
    if (!row) continue;
    if (kindOf(row) !== "door") continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && here !== null && rowZ !== here) continue;

    let distance = null;
    if (origin) {
      const rx = Number(row.x);
      const ry = Number(row.y);
      if (Number.isFinite(rx) && Number.isFinite(ry)) {
        const dx = rx - origin.x;
        const dy = ry - origin.y;
        distance = Math.sqrt(dx * dx + dy * dy);
      }
    }
    if (distance === null) {
      const reported = Number(row.distance);
      distance = Number.isFinite(reported) ? reported : null;
    }
    if (distance === null) continue;

    const delta = Math.abs(distance - clueDist);
    if (delta > tolerance) continue;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = row;
    }
  }

  if (!best) {
    answered.detail = "快照里没有这条线索指的那扇门";
    return answered;
  }

  const objectKey = best.objectKey === undefined ? null : best.objectKey;
  const verdict = entryVerdict(root, best, {
    maxDist: clueDist + tolerance,
    z: here === null ? undefined : here
  });

  if (verdict.ok === true) {
    return {
      state: "walk",
      ok: true,
      label: SECTOR_HINT.walk,
      objectKey: objectKey,
      row: best,
      reason: String(verdict.reason || "door"),
      keyed: verdict.keyed === true,
      clue: clue
    };
  }
  if (verdict.reason === "locked") {
    return {
      state: "locked",
      ok: false,
      label: SECTOR_HINT.locked,
      objectKey: objectKey,
      row: best,
      reason: "locked",
      keyMissing: true,
      clue: clue
    };
  }
  if (verdict.reason === "barricade") {
    return {
      state: "barricade",
      ok: false,
      label: SECTOR_HINT.barricade,
      objectKey: objectKey,
      row: best,
      reason: "barricade",
      clue: clue
    };
  }

  // 门找到了，但快照说它不通（打不开 / 翻不过去 / 够不到 / 认不出）：
  // 仍然归第四态，只是把「查无此门」换成如实的那一句。
  const why = String(verdict.reason || "other");
  return {
    state: "hint",
    ok: false,
    label: "只是线索、快照里那扇门" + String(FAIL_LABEL[why] || FAIL_LABEL.other) + "（不可通行）",
    objectKey: objectKey,
    row: best,
    reason: why,
    clue: clue,
    detail: FAIL_LABEL[why] || FAIL_LABEL.other
  };
}

/** 把「objectKey → 失败原因」的表汇成分类计数（同一扇门只算一次）。 */
export function countReasons(verdicts) {
  const counts = emptyCounts();
  const source = verdicts || {};
  for (const key of Object.keys(source)) {
    const reason = String(source[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
    counts.total += 1;
  }
  return counts;
}

/** 命中的失败种类，按 FAIL_ORDER 排好。 */
export function failureKinds(counts) {
  const out = [];
  const source = counts || {};
  for (const key of FAIL_ORDER) {
    if (num(source[key], 0) > 0) out.push(key);
  }
  return out;
}

/** 一句话说清是哪种进不去：「门锁着没钥匙 4 扇，门窗全被钉死 2 处」。一条都没命中返回空串。 */
export function failureText(counts) {
  const parts = [];
  const source = counts || {};
  for (const key of failureKinds(source)) {
    const count = num(source[key], 0);
    const unit = FAIL_UNIT[key] || "处";
    parts.push(FAIL_LABEL[key] + " " + count + " " + unit);
  }
  return parts.join("，");
}

/** 短陈列：「门锁着没钥匙、够不到」。收尾时放在冒号前面。 */
export function failureHeadline(counts) {
  const labels = [];
  for (const key of failureKinds(counts)) labels.push(FAIL_LABEL[key]);
  return labels.join("、");
}

/* ══ 第 71 代：进屋之后，屋里还有哪些开口通着街 ═══════════════════════
 *
 * 判据的现场证据与取舍见文件头「第 71 代」那一节，这里只写口径。
 * 调用方（skills/enter_building）只许读下面两个出口，不许自己再拼一份「能不能关」。
 */

/** 一个开口的四种现状：封闭集合，不存在第五种回答。 */
export const SEAL_STATE = {
  open: "还通着街",
  shut: "已经封好",
  stuck: "封不上",
  other: "不算开口"
};

/**
 * ★ 一个开口（门 / 窗）现在是什么状态、要不要动手、动什么。
 *
 * 返回 { status, label, actionable, target, reason }：
 *   · status    —— "open"（还通着街，该动手）| "shut"（已经封好）| "stuck"（封不上）| "other"（不算开口）；
 *   · label     —— 人话短名（"开着的外门" / "帘子拉开的窗" / "没窗帘的窗" …），报告直接用；
 *   · actionable —— 这条要不要下发 door_toggle；
 *   · target    —— 动什么："door"（关门）| "curtain"（把帘子拉上）| ""（不动）；
 *   · reason    —— status 是 "stuck" / "other" 时的那句实话（没帘子 / 破窗 / 别层 / 别栋）。
 *
 * 口径逐条（命中即返回）：
 *   ① 认不出是门还是窗 → other；
 *   ② 楼层对不上       → other（隔着楼层没有「关」这回事）；
 *   ③ 两边 buildingId 都读得出来却对不上 → other（那是别栋楼的开口）。
 *      读不出来就不按楼筛（人可能正站在门框上），只按楼层 + 距离；
 *   ④ 门：open !== true → shut；否则 open / actionable / target = "door"。
 *      （锁着的门照样能关，关门的动作不需要钥匙；关不上由回读快照说，不在这里预判。）
 *   ⑤ 窗：exterior === false（内窗不朝街）→ other；
 *      barricaded === true → shut（木板已经挡住了）；
 *      **hasCurtain !== true → stuck**：玻璃是透明的，关着的窗一样漏视线，
 *      没有帘子的窗根本封不上 —— 这一条是本代现场「进屋后 visible 还是 true」的直接原因；
 *      curtainTaken / curtainsTaken → stuck（帘子已经被拆走）；
 *      curtainOpen === true    → open / actionable / target = "curtain"；
 *      否则                     → shut（帘子拉着，视线挡住了）。
 *      破窗（smashed / glassRemoved）不单独判 stuck：有帘子就拉帘子，没帘子在上面第 ⑥ 条已经记成 stuck。
 */
export function sealVerdict(raw, row, options) {
  const root = raw || {};
  const opts = options || {};
  const state = root.state || {};
  const answer = { status: "other", label: "", actionable: false, target: "", reason: "" };
  if (!row) {
    answer.reason = "这一项读不出来";
    return answer;
  }
  const kind = kindOf(row);
  if (kind === "") {
    answer.label = "认不出的开口";
    answer.reason = "认不出是门还是窗";
    return answer;
  }
  const kindText = kind === "window" ? "窗" : "门";

  // ② 楼层
  const hereZ = Number.isFinite(Number(opts.z)) ? Number(opts.z) : Number(state.z);
  const rowZ = Number(row.z);
  if (Number.isFinite(hereZ) && Number.isFinite(rowZ) && rowZ !== hereZ) {
    answer.label = "别层的" + kindText;
    answer.reason = "在别的楼层";
    return answer;
  }

  // ③ 是不是这栋楼的开口
  const mine = opts.buildingId !== undefined ? opts.buildingId : state.buildingId;
  const there = row.buildingId;
  const knownMine = mine !== undefined && mine !== null && mine !== "";
  const knownThere = there !== undefined && there !== null && there !== "";
  if (knownMine && knownThere && String(there) !== String(mine)) {
    answer.label = "别栋的" + kindText;
    answer.reason = "不是这栋楼的开口";
    return answer;
  }

  // ④ 门
  if (kind === "door") {
    if (row.open !== true) {
      answer.status = "shut";
      answer.label = "关着的门";
      return answer;
    }
    answer.status = "open";
    answer.actionable = true;
    answer.target = "door";
    answer.label = "开着的门";
    return answer;
  }

  // ⑤ 窗
  if (row.exterior === false) {
    answer.label = "内窗";
    answer.reason = "内窗，不朝街";
    return answer;
  }
  if (row.barricaded === true) {
    answer.status = "shut";
    answer.label = "钉了木板的窗";
    return answer;
  }
  if (row.hasCurtain !== true) {
    answer.status = "stuck";
    answer.label = "没窗帘的窗";
    answer.reason = "这扇窗没有帘子，玻璃挡不住视线";
    return answer;
  }
  if (row.curtainTaken === true || row.curtainsTaken === true) {
    answer.status = "stuck";
    answer.label = "帘子被拆走的窗";
    answer.reason = "帘子已经被拆走了";
    return answer;
  }
  if (row.curtainOpen === true || row.curtainsOpen === true) {
    answer.status = "open";
    answer.actionable = true;
    answer.target = "curtain";
    answer.label = "帘子拉开的窗";
    return answer;
  }
  answer.status = "shut";
  answer.label = "帘子拉着的窗";
  return answer;
}

/**
 * ★ 一次把「同栋、同层、还通着街」的开口全列出来，连封不上的原因一起交。
 *
 * 返回 {
 *   list    —— 需要动手的（已按距离排好，截到 limit）：{ objectKey, kind, x, y, z, distance,
 *              status, label, reason, target, inside }；
 *   all     —— 上面那份的完整版（不截断），调用方要做账时用；
 *   stuck   —— 封不上的（没帘子的窗 / 破窗 / 帘子被拆走），同上字段 + reason；
 *   skipped —— 不算开口的（别层 / 别栋 / 内窗 / 离得太远），带 why；
 *   open / shut / total —— 计数字段，报告直接用；
 *   buildingId / z      —— 这次判定用的是哪一栋、哪一层（读不出来就是 null）。
 * }
 *
 * options：{ z（默认 state.z）, buildingId（默认 state.buildingId）, maxDist（默认不限 = 快照里有的全算）,
 *            limit（默认 12） }
 * 只读快照、不下发动作。
 */
export function sealTargets(raw, options) {
  const opts = options || {};
  const root = raw || {};
  const state = root.state || {};
  const limit = Math.max(1, Math.round(num(opts.limit, 12)));
  const hereZ = Number.isFinite(Number(opts.z)) ? Number(opts.z) : Number(state.z);
  const floor = Number.isFinite(hereZ) ? hereZ : undefined;
  const buildingId = opts.buildingId !== undefined ? opts.buildingId : state.buildingId;
  const asked = Number(opts.maxDist);
  const edge = Number.isFinite(asked) && asked > 0 ? asked : Infinity;
  const hereX = Number(state.x);
  const hereY = Number(state.y);

  const list = [];
  const stuck = [];
  const skipped = [];
  let open = 0;
  let shut = 0;
  let total = 0;

  const source = lib.asList((root.doors || {}).doors);
  const stop = Math.min(source.length, SEAL_SCAN_CAP);
  for (let index = 0; index < stop; index += 1) {
    const row = source[index];
    if (!row) continue;
    total += 1;
    const verdict = sealVerdict(root, row, { z: floor, buildingId: buildingId });
    const key = row.objectKey === undefined || row.objectKey === null ? "" : String(row.objectKey);
    if (verdict.status === "other") {
      skipped.push({ objectKey: key, label: verdict.label, why: verdict.reason });
      continue;
    }

    const x = Number(row.x);
    const y = Number(row.y);
    let distance = Number(row.distance);
    if (!Number.isFinite(distance)
      && Number.isFinite(x) && Number.isFinite(y)
      && Number.isFinite(hereX) && Number.isFinite(hereY)) {
      distance = lib.distanceBetween({ x: hereX, y: hereY }, { x: x, y: y });
    }
    if (!Number.isFinite(distance)) distance = Infinity;
    if (distance > edge) {
      skipped.push({ objectKey: key, label: verdict.label, why: "离得太远（" + Math.round(distance) + " 格）" });
      continue;
    }

    const square = row.insideSquare && typeof row.insideSquare === "object" ? row.insideSquare : null;
    const one = {
      objectKey: key,
      kind: kindOf(row),
      x: Number.isFinite(x) ? x : hereX,
      y: Number.isFinite(y) ? y : hereY,
      z: Number.isFinite(Number(row.z)) ? Number(row.z) : (floor === undefined ? null : floor),
      distance: distance,
      status: verdict.status,
      label: verdict.label,
      reason: verdict.reason,
      target: verdict.target,
      inside: square
    };
    if (verdict.status === "open" && key !== "") {
      open += 1;
      list.push(one);
    } else if (verdict.status === "open") {
      // 没有 objectKey 的开口动不了，如实记成「封不上」，别让它从账上消失。
      stuck.push({ objectKey: "", label: verdict.label, reason: "没有 objectKey，动不了它", x: one.x, y: one.y, distance: one.distance, status: "stuck", target: "", inside: square, kind: one.kind, z: one.z });
    } else if (verdict.status === "stuck") {
      stuck.push(one);
    } else {
      shut += 1;
    }
  }

  list.sort((left, right) => left.distance - right.distance);
  stuck.sort((left, right) => left.distance - right.distance);
  return {
    list: list.slice(0, limit),
    all: list,
    stuck: stuck,
    skipped: skipped,
    open: open,
    shut: shut,
    total: total,
    buildingId: buildingId === undefined ? null : buildingId,
    z: floor === undefined ? null : floor
  };
}
