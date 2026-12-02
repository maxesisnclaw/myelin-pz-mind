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

/** 失败种类的短标签（收尾报告直接用这一份）。 */
export const FAIL_LABEL = {
  barricade: "门窗全被钉死",
  locked: "门锁着没钥匙",
  unreachable: "够不到",
  blocked: "打不开",
  far: "离得太远",
  other: "认不出入口"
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

/** 一段文字里的可比较特征：有意义的拉丁词 + 有意义的 2 字以上中文片段。 */
function featuresOf(text) {
  const latin = [];
  const latinSet = {};
  for (const token of latinTokens(text)) {
    if (STOP_LATIN[token] === true) continue;
    if (token.length < MIN_LATIN) continue;
    if (latinSet[token] === true) continue;
    latinSet[token] = true;
    latin.push(token);
  }
  return { latin: latin, latinSet: latinSet, cjk: cjkRuns(text) };
}

/** 这件东西是不是钥匙类物品（钥匙圈、车钥匙、门卡；钥匙圈里的钥匙也是独立的物品行）。 */
export function isKeyItem(item) {
  if (!item) return false;
  const fullType = String(item.fullType || "");
  const name = String(item.name || "");
  for (const token of latinTokens(fullType + " " + name)) {
    if (KEY_TOKEN.test(token)) return true;
  }
  return KEY_NAME.test(name) || KEY_NAME.test(fullType);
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
 */
export function keyMatches(raw, row) {
  if (!row) return false;
  const keys = keysOf(raw);
  if (keys.length === 0) return false;

  const wanted = explicitKeyIds(row);
  if (wanted.length > 0) {
    for (const key of keys) {
      const text = String(key.fullType || "") + " " + String(key.name || "");
      for (const id of wanted) {
        if (text.indexOf(id) >= 0) return true;
      }
    }
  }

  const doorFeat = featuresOf(rowText(row));
  if (doorFeat.latin.length === 0 && doorFeat.cjk.length === 0) return false;
  for (const key of keys) {
    const feat = featuresOf(String(key.fullType || "") + " " + String(key.name || ""));
    for (const token of feat.latin) {
      if (doorFeat.latinSet[token] === true) return true;
    }
    for (const run of feat.cjk) {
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
