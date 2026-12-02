/**
 * 拆窗帘 → 撕成布条 → 包脚：零布死链的最后一环。
 *
 * ── 为什么非要有这一步 ──────────────────────────────────────────
 * 现场铁证：赤脚走到两脚磨伤（Foot_L 局部 health 32.9、Foot_R 33.5，右脚 woundInfected:true，
 * 血 74% 还在掉），而背包里零布 —— 只有刚捡的一双短袜 Base.Socks_Ankle_White。实测那双袜子的
 * 右键菜单只有「穿上」「检查」两项，撕不出布。lib/dressing 的棉布白名单里 curtain / blanket /
 * 床单早就写得清清楚楚，可是**全仓没有一个技能真的去把窗帘取下来**。
 * 于是 guard 判「现场没有布」→ 一帧都不派活 → 伤口一路敞着掉血到死。
 * 这个技能补的就是这一环：布不在包里，布挂在窗户上。
 *
 * ── 现场的三条实况，决定了这里的写法 ───────────────────────────
 * 一、窗帘在 doors 快照里，不在 containers 里：`window:2156,6086,0:3` 明确
 *    hasCurtain:true / curtainOpen:true（buildingId 18，那栋楼的 door:2161,6087,0:3 未上锁）。
 *    所以候选只从 raw.doors.doors 里筛 type === "window"（或 class IsoWindow）且 hasCurtain === true，
 *    同层、按距离升序，最多试 4 扇。
 * 二、菜单索引会漂、0 号恒为空、系统项会插在前面（见 lib/menu.js 那五次翻车记录）。
 *    所以一律先用「永不匹配的 expectFn」探针只读扫一遍（索引从 1 起算，遇到 no option 就停这一层，
 *    最多下钻两层），把真实看到的 label / fn 记下来；只有 label/fn 里真的含
 *    curtain / 窗帘 / onRemoveCurtain 的项才正式点，并且 expectFn 传它真实的 fn。
 *    特别注意：窗的菜单里还有「拉开窗帘 / 关上窗帘」这种含 curtain 但只切换开合的项 ——
 *    它会被硬拒（CURTAIN_REJECT），绝不许拿它冒充「取下窗帘」。
 * 三、桥说 ok 只代表「意图被接了」。取窗帘、撕布、包扎全是异步动作，必须回读验收：
 *    取窗帘 → 回读 inventory.items 里多出 sheet / curtain / 床单 / 窗帘 这类物件；
 *    撕布  → 回读多出布条（或那件布没了）；
 *    包伤口 → 回读 state.injuries 里对应部位 bandaged === true。
 *    拿不到就如实报「菜单里真实看到了什么」，绝不编一句「应该已经拿到了」。
 *
 * ── lib 是扁平命名空间（这条坑已经吃掉过一整代）─────────────────
 * 不存在 lib.dressing / lib.menu 这种子对象，只有 lib.isSheetCloth / lib.isTearableCloth /
 * lib.menuReadProbe / lib.menuWorldTarget … 所有跨文件判据一律 typeof 保护后取用，
 * 取不到再用本地同口径副本兜底（绝不因为判据没注册就宣布「没有布」）。
 *
 * ── 规矩 ──────────────────────────────────────────────────────
 *   · 全程 run:false：脚已经磨伤，跑起来只会更烂；
 *   · 僵尸 6 米内放弃这一趟，如实说清是被僵尸逼停的；
 *   · 包里本来就有现成敷料 / 可撕的布，就先用它们 —— 不为拆窗帘而拆窗帘。
 */

export const SKILL_META = {
  name: "take_curtain",
  description:
    "Strip a curtain off a window that still has one: read the doors snapshot for type=window rows "
    + "with hasCurtain=true (same floor, nearest first, at most 4 windows), walk up to them with run:false, "
    + "probe each window's right-click menu read-only with a never-matching expectFn (indices start at 1, "
    + "stop at 'no option', descend at most two levels) and only click the entry whose label/fn mentions "
    + "curtain / 窗帘 / onRemoveCurtain, prove the cloth arrived by re-reading inventory.items for "
    + "sheet / curtain / 床单 / 窗帘, tear it by clicking only the exact "
    + "ISInventoryPaneContextMenu.OnNewCraft entry, bandage with emergency:true, and confirm "
    + "state.injuries shows bandaged=true on the feet; when no cloth arrives it reports the real menu "
    + "labels it saw instead of pretending.",
  params: {
    maxWindows: "how many curtain windows to try (default 4)",
    maxDist: "radius used when reading curtain windows out of the doors snapshot, in tiles (default 24)",
    abortDist: "give up if a zombie is closer than this, in metres (default 6)",
    probeMax: "how many menu slots to probe read-only per level (default 8)",
    depth: "how deep to descend into sub-menus while scanning (default 2)",
    confirmRounds: "rounds to wait for a menu action to land before re-reading (default 10)"
  }
};

/** 探针用的永不匹配值：桥会在执行前拒绝并回显真实 fn / label，只读、无副作用。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";
/** 「撕开衣服」的菜单函数名稳定，索引每次都会漂。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
/** 现场实测索引会漂到 5 以后（皮带 path[5] 是子菜单头），所以至少扫满 8 格。 */
const PROBE_FLOOR = 8;
/** 每个动作最多探这么多格（探针是真实 syscall，要有上限）。 */
const PROBE_CAP = 40;
const DEFAULT_DEPTH = 2;
const DEFAULT_MAX_WINDOWS = 4;
const DEFAULT_MAX_DIST = 24;
const DEFAULT_ABORT = 6;
const DEFAULT_CONFIRM = 10;
/** 全局步数封顶：探针 + 移动 + 动手 + 回读等待，绝不无限。 */
const MAX_STEPS = 320;

/** 「取下窗帘」这一类：真的把布摘下来的说法。 */
const CURTAIN_STRONG = [
  "onremovecurtain",
  "removecurtain",
  "remove curtain",
  "takecurtain",
  "take curtain",
  "取下",
  "拆下",
  "摘下",
  "扯下"
];
/** 只是「带窗帘两个字」：低于强项，但值得试。 */
const CURTAIN_ANY = ["curtain", "窗帘", "帘子", "帷幔"];
/** 含 curtain 但只是切换开合、或者把布挂回去的项：硬拒，别拿它冒充取下窗帘。 */
const CURTAIN_REJECT = [
  "open curtain",
  "close curtain",
  "opencurtain",
  "closecurtain",
  "ontogglecurtain",
  "toggle",
  "拉开",
  "收起",
  "挂上",
  "打开窗帘",
  "关上窗帘",
  "关闭窗帘"
];

/** 布条类物品的判据：撕成功必须看见它们变多。 */
const RAG_HINT =
  /ripped_?sheets|(^|[._\s])rags?([._\s]|$)|dirty_?rag|bandage|布条|碎布|绷带/i;
/** 现成敷料的名字特征（lib 不可用时的本地副本，与 lib 同口径）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;
/** 床单 / 窗帘 / 毯子这一档的名字特征（拆窗帘的唯一验收口径）。 */
const SHEET_NAME_HINT =
  /curtain|sheet|blanket|towel|pillow_?case|窗帘|帘子|床单|被单|被子|毯子|毛巾|枕套|枕巾/i;

/* ── 小工具 ──────────────────────────────────────────────────── */

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOf(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  const fallbackNumber = Number(fallback);
  return Number.isFinite(fallbackNumber) ? fallbackNumber : 0;
}

function numberOrNull(value) {
  if (value === undefined || value === null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function low(value) {
  return String(value === undefined || value === null ? "" : value).toLowerCase();
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "布");
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

function pathText(path) {
  return "[" + listOf(path).join(",") + "]";
}

function slotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "");
}

/* ── 菜单：探针只读扫描（lib.menu 的扁平导出优先）──────────────── */

function probeToken() {
  if (typeof lib.menuProbeMismatch === "string" && lib.menuProbeMismatch !== "") {
    return lib.menuProbeMismatch;
  }
  return PROBE_FALLBACK;
}

function worldTarget(x, y, z) {
  if (typeof lib.menuWorldTarget === "function") {
    return lib.menuWorldTarget(Number(x), Number(y), Number(z));
  }
  return { kind: "world", x: Number(x), y: Number(y), z: numOf(z, 0) };
}

function itemTarget(itemId) {
  if (typeof lib.menuItemTarget === "function") return lib.menuItemTarget(itemId);
  return { kind: "item", itemId: itemId };
}

/** 把一次 interact_invoke 的回执压成可判断的形状（lib.menuReadProbe 优先）。 */
function readProbe(result) {
  if (typeof lib.menuReadProbe === "function") {
    const info = lib.menuReadProbe(result);
    if (info && typeof info === "object") {
      return {
        fn: String(info.fn || ""),
        label: String(info.label || ""),
        text: String(info.text || ""),
        empty: info.empty === true,
        submenu: info.submenu === true,
        resolved: info.resolved === true
      };
    }
  }
  const data = (result && result.data) || {};
  const text =
    String((result && result.error) || "") +
    " " + String(data.message || "") +
    " " + String(data.fn || "") +
    " " + String(data.label || "");
  const hay = low(text);
  return {
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    text: text,
    empty: hay.indexOf("no option at path") >= 0,
    submenu: hay.indexOf("submenu header") >= 0,
    resolved: hay.indexOf("no option") < 0 && hay.indexOf("submenu header") < 0 && text.trim() !== ""
  };
}

function callError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  return text !== "" ? text : "桥拒了这一项";
}

function sameFn(left, right) {
  return low(left) === low(right);
}

/**
 * 只读扫一棵菜单树：索引从 1 起算，遇到 no option 就停这一层，
 * 子菜单头最多下钻 depth 层。**全程只发探针，一项都不点。**
 * 返回 { entries（可执行项）, seen（连子菜单头一起，用来如实汇报）}。
 */
function* scanMenu(ctx, target, settings, budget, counter) {
  const entries = [];
  const seen = [];
  const maxIndex = Math.max(1, Math.round(numOf(settings && settings.probeMax, PROBE_FLOOR)));
  const maxDepth = Math.max(0, Math.round(numOf(settings && settings.depth, 0)));

  const walk = function* (prefix, depth) {
    for (let index = 1; index <= maxIndex; index += 1) {
      if (!budget.take()) return;
      if (counter.left <= 0) return;
      counter.left -= 1;
      const path = prefix.concat([index]);
      const probe = yield ctx.call("interact_invoke", {
        target: target,
        path: path,
        expectFn: probeToken()
      });
      const info = readProbe(probe);
      if (info.empty) return; // 这一层到头了
      if (info.submenu) {
        seen.push({ path: path, label: info.label || info.fn || "(子菜单)", fn: info.fn || "" });
        if (depth > 0) yield* walk(path, depth - 1);
        continue;
      }
      if (!info.resolved) continue;
      seen.push({ path: path, label: info.label || info.fn || "(无名项)", fn: info.fn || "" });
      entries.push({ path: path, label: info.label || "", fn: info.fn || "" });
    }
  };

  yield* walk([], maxDepth);
  return { entries: entries, seen: seen };
}

/** 这一项是不是「取下窗帘」：开合类硬拒，强项加分，只带窗帘两个字也认。 */
function curtainScore(entry) {
  const text = low(String((entry && entry.label) || "") + " " + String((entry && entry.fn) || ""));
  if (text.trim() === "") return -1000;
  for (const word of CURTAIN_REJECT) {
    if (text.indexOf(low(word)) >= 0) return -1000;
  }
  let score = 0;
  for (const word of CURTAIN_STRONG) {
    if (text.indexOf(low(word)) >= 0) score += 50;
  }
  for (const word of CURTAIN_ANY) {
    if (text.indexOf(low(word)) >= 0) score += 10;
  }
  return score;
}

function pickCurtainEntry(entries) {
  let best = null;
  for (const entry of listOf(entries)) {
    if (entry.score > 0 && (best === null || entry.score > best.score)) best = entry;
  }
  return best;
}

function entryName(entry) {
  const label = String((entry && entry.label) || "").trim();
  if (label !== "") return label;
  const fn = String((entry && entry.fn) || "").trim();
  return fn !== "" ? fn : "(无名项)";
}

/** 菜单里真实看到的项，压成一句话（收尾报告用）。 */
function seenText(probe) {
  const rows = listOf(probe && probe.seen);
  if (rows.length === 0) return "一项都没读到";
  const parts = [];
  for (const row of rows.slice(0, 8)) {
    parts.push(String(row.label || row.fn || "?") + pathText(row.path));
  }
  if (rows.length > 8) parts.push("等 " + rows.length + " 项");
  return parts.join("、");
}

/* ── 背包 / 伤口 ─────────────────────────────────────────────── */

function carried(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function hasId(raw, itemId) {
  const wanted = Number(itemId);
  for (const item of carried(raw)) {
    if (Number(item && item.id) === wanted) return true;
  }
  return false;
}

function idSet(raw) {
  const out = {};
  for (const item of carried(raw)) {
    const id = Number(item && item.id);
    if (Number.isFinite(id)) out[id] = true;
  }
  return out;
}

/** 现在能不能马上拿来包伤口（绷带 / 布条 / 撕下来的布）。 */
function isUsableDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (/bandage/i.test(slotOf(item))) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/** 背包里能直接包伤口的东西有几件。 */
function dressingPieces(raw) {
  let count = 0;
  for (const item of carried(raw)) {
    if (isUsableDressing(item)) count += 1;
  }
  return count;
}

/** 这件东西像不像「拆下来的一块布」（窗帘 / 床单 / 毯子这一档）。 */
function isClothItem(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (/bandage/i.test(slotOf(item))) return false;
  if (typeof lib.isSheetCloth === "function" && lib.isSheetCloth(item) === true) return true;
  if (typeof lib.isCurtainItem === "function" && lib.isCurtainItem(item) === true) return true;
  if (isUsableDressing(item)) return true;
  return SHEET_NAME_HINT.test(textOf(item));
}

/** 刚进去的这些 id 之外，背包里新出现的布（拆窗帘的唯一验收口径）。 */
function gainedCloth(raw, beforeIds) {
  const out = [];
  for (const item of carried(raw)) {
    const id = Number(item && item.id);
    if (Number.isFinite(id) && beforeIds[id] === true) continue;
    if (!isClothItem(item)) continue;
    out.push(item);
  }
  return out;
}

/** 背包里可以试着撕成布条的布（lib 的棉布白名单优先）。 */
function tearableInPack(raw) {
  const out = [];
  if (typeof lib.tearableClothCandidates === "function") {
    const rows = lib.tearableClothCandidates(raw);
    if (Array.isArray(rows) && rows.length > 0) {
      for (const row of rows) {
        if (!row || !row.item) continue;
        if (isUsableDressing(row.item)) continue;
        out.push({ item: row.item });
      }
      if (out.length > 0) return out;
    }
  }
  for (const item of carried(raw)) {
    if (isUsableDressing(item)) continue;
    if (isClothItem(item)) {
      out.push({ item: item });
      continue;
    }
    if (typeof lib.isTearableCloth === "function" && lib.isTearableCloth(item) === true) {
      out.push({ item: item });
    }
  }
  return out;
}

/** 最近的僵尸（米）；一只都没有是 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = numberOrNull(zombie.distance);
    if (distance !== null && distance < nearest) nearest = distance;
  }
  return nearest;
}

function woundsOf(raw) {
  return listOf(((raw || {}).state || {}).injuries);
}

/** 这处伤口现在需要包吗（bandaged !== true 且确实还带着伤）。 */
function needsCare(wound) {
  if (!wound) return false;
  if (wound.bandaged === true) return false;
  if (wound.bleeding === true) return true;
  if (numOf(wound.bleedingTime, 0) > 0) return true;
  if (wound.scratched === true) return true;
  if (wound.cut === true) return true;
  if (wound.bitten === true) return true;
  if (wound.deepWounded === true || wound.deepWound === true) return true;
  if (wound.woundInfected === true || wound.infected === true) return true;
  return false;
}

function woundsNeedingCare(raw) {
  const rows = [];
  const seen = {};
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    if (!needsCare(wound)) continue;
    const part = String(wound.part || "");
    if (part === "" || seen[part] === true) continue;
    seen[part] = true;
    rows.push({ part: part, wound: wound });
  }
  return rows;
}

function woundByPart(raw, part) {
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    if (String(wound.part || "") === String(part)) return wound;
  }
  return null;
}

function woundTags(wound) {
  if (!wound) return "未知";
  const tags = [];
  if (wound.woundInfected === true || wound.infected === true) tags.push("已感染");
  if (wound.bleeding === true) tags.push("流血");
  if (wound.scratched === true) tags.push("抓伤");
  if (wound.bitten === true) tags.push("咬伤");
  if (wound.deepWounded === true || wound.deepWound === true) tags.push("深伤口");
  if (wound.bandaged !== true) tags.push("仍未包扎");
  const health = numberOrNull(wound.health);
  if (health !== null) tags.push("局部health " + Math.round(health));
  return tags.length === 0 ? "伤口" : tags.join("、");
}

function footLabel(part) {
  const text = String(part || "");
  if (/^foot_?l$/i.test(text)) return "左脚";
  if (/^foot_?r$/i.test(text)) return "右脚";
  return text === "" ? "脚" : text;
}

/** 两脚的包扎状态（验收只看这一个字段）。 */
function footReport(raw) {
  const out = [];
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    const part = String(wound.part || "");
    if (!/^foot/i.test(part)) continue;
    out.push({
      part: part,
      bandaged: wound.bandaged === true,
      health: numberOrNull(wound.health),
      infected: wound.woundInfected === true || wound.infected === true
    });
  }
  return out;
}

function feetText(feet) {
  const rows = listOf(feet);
  if (rows.length === 0) return "快照里两脚没有伤口记录";
  const parts = [];
  for (const one of rows) {
    const bits = [one.bandaged === true ? "已包扎(bandaged=true)" : "还敞着(bandaged=false)"];
    if (one.health !== null) bits.push("局部health " + Math.round(one.health));
    if (one.infected === true) bits.push("已感染");
    parts.push(footLabel(one.part) + " " + bits.join("、"));
  }
  return parts.join("；");
}

/* ── 步数预算 / 静默等待 ─────────────────────────────────────── */

function makeBudget() {
  const state = { used: 0 };
  return {
    take: function () {
      if (state.used >= MAX_STEPS) return false;
      state.used += 1;
      return true;
    },
    left: function () {
      return MAX_STEPS - state.used;
    }
  };
}

/**
 * 静默推进若干回合，直到 condition() 为真。只打空浮字、绝不碰身体
 * （取窗帘 / 撕布 / 包扎这类长动作进行中，任何下发身体的意图都会把它顶掉）。
 */
function* settleUntil(ctx, rounds, condition) {
  const total = Math.max(1, Math.round(numOf(rounds, 1)));
  if (typeof lib.waitUntil === "function") {
    return yield* lib.waitUntil(ctx, condition, total);
  }
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition()) return true;
    yield ctx.emit("", "act");
  }
  return typeof condition === "function" ? Boolean(condition()) : false;
}

/* ── 门窗：候选、进入、靠近 ─────────────────────────────────── */

function kindOfRow(row) {
  if (typeof lib.kindOf === "function") return String(lib.kindOf(row) || "");
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

function keyMatches(raw, row) {
  if (typeof lib.keyMatches === "function") return lib.keyMatches(raw, row) === true;
  return false;
}

function hasCurtainFlag(row) {
  if (!row) return false;
  return row.hasCurtain === true || row.curtains === true || row.curtain === true;
}

function windowName(win) {
  if (!win) return "?";
  if (win.objectKey) return win.objectKey;
  return win.x + "," + win.y + "," + win.z;
}

/**
 * 挂着窗帘、能拆出布来的窗：只判引擎字段（type/class 是窗、hasCurtain === true、没被拆走），
 * 同层、按距离升序。被钉死的窗排在最后（从内侧仍可能够得到，但优先级最低）。
 * 这就是「现场还有几块布」在本技能里的唯一来源。
 */
function curtainWindowsIn(raw, options) {
  const root = raw || {};
  const hereZ = numberOrNull((root.state || {}).z);
  const maxDist = numOf(options && options.maxDist, DEFAULT_MAX_DIST);
  const out = [];
  for (const row of listOf((root.doors || {}).doors)) {
    if (!row) continue;
    if (kindOfRow(row) !== "window") continue;
    if (hasCurtainFlag(row) !== true) continue;
    if (row.curtainTaken === true || row.curtainsTaken === true) continue;
    const rowZ = numberOrNull(row.z);
    if (hereZ !== null && rowZ !== null && rowZ !== hereZ) continue;
    const distance = numberOrNull(row.distance);
    if (distance !== null && distance > maxDist) continue;
    const inner = row.insideSquare && typeof row.insideSquare === "object" ? row.insideSquare : null;
    out.push({
      objectKey: row.objectKey === undefined || row.objectKey === null ? "" : String(row.objectKey),
      x: Number(row.x),
      y: Number(row.y),
      z: rowZ === null ? (hereZ === null ? 0 : hereZ) : rowZ,
      distance: distance === null ? Infinity : distance,
      barricaded: row.barricaded === true,
      buildingId: row.buildingId === undefined ? null : row.buildingId,
      inner: inner
    });
  }
  out.sort(function (left, right) {
    if (left.barricaded !== right.barricaded) return left.barricaded ? 1 : -1;
    return left.distance - right.distance;
  });
  return out;
}

function doorRow(raw, objectKey) {
  for (const row of listOf(((raw || {}).doors || {}).doors)) {
    if (row && String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== null && state.buildingId !== undefined) return true;
  return Boolean(state.roomName);
}

/** 同一栋楼里、开得开的那扇门（锁着的只有钥匙对得上才算）。 */
function pickDoor(raw, win) {
  const hereZ = numberOrNull(((raw || {}).state || {}).z);
  let best = null;
  for (const row of listOf(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (kindOfRow(row) !== "door") continue;
    if (row.barricaded === true) continue;
    if (row.locked === true && keyMatches(raw, row) !== true) continue;
    const rowZ = numberOrNull(row.z);
    if (hereZ !== null && rowZ !== null && rowZ !== hereZ) continue;
    if (win && win.buildingId !== null && row.buildingId !== undefined && row.buildingId !== null) {
      if (String(row.buildingId) !== String(win.buildingId)) continue;
    }
    const distance = numberOrNull(row.distance);
    const score = (row.open === true ? 0 : 10) + (distance === null ? 999 : distance);
    if (best === null || score < best.score) best = { row: row, score: score };
  }
  return best === null ? null : best.row;
}

/** 从同一栋楼的门进去（门打不开就如实说，绝不硬撞锁）。 */
function* enterThrough(ctx, door, options, budget) {
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const approach = yield ctx.call("nav_approach", {
    x: Number(door.x),
    y: Number(door.y),
    z: numOf(door.z, 0),
    run: false,
    timeoutMs: 12000
  });
  if (!approach || approach.ok !== true) return { ok: false, reason: "走不到那扇门" };

  const live = doorRow(ctx.raw() || {}, door.objectKey) || door;
  if (live.barricaded === true) return { ok: false, reason: "那扇门被钉死了" };
  if (live.locked === true) {
    if (keyMatches(ctx.raw() || {}, live) !== true) {
      return { ok: false, reason: "那扇门锁着，身上没有对得上的钥匙" };
    }
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
    if (!unlocked || unlocked.ok !== true) return { ok: false, reason: "钥匙没转动那把锁" };
  }
  if (live.open !== true) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
    if (!opened || opened.ok !== true) return { ok: false, reason: "门打不开" };
  }
  const square = live.insideSquare || door.insideSquare || null;
  if (square) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    const insideZ = numberOrNull(square.z);
    yield ctx.call("nav_goto", {
      x: Number(square.x),
      y: Number(square.y),
      z: insideZ === null ? numOf(door.z, 0) : insideZ,
      run: false,
      arrivalRadius: 1,
      timeoutMs: 12000
    });
  }
  const inside = yield* settleUntil(ctx, 8, function () {
    return insideOf(ctx.raw() || {});
  });
  if (inside === true) return { ok: true };
  return { ok: false, reason: "门开了但人没进屋" };
}

/**
 * 站到这扇窗旁边：先直接从外面靠近；
 * 走不过去就找同一栋楼那扇开得开的门进去，再从内侧靠近一次。
 */
function* reachWindow(ctx, win, options, budget) {
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const outside = yield ctx.call("nav_approach", {
    x: Number(win.x),
    y: Number(win.y),
    z: numOf(win.z, 0),
    run: false,
    timeoutMs: 12000
  });
  if (outside && outside.ok === true) return { ok: true };

  const door = pickDoor(ctx.raw() || {}, win);
  if (!door) return { ok: false, reason: "从外面站不到窗前，同一栋楼也没有能开的门" };

  const entered = yield* enterThrough(ctx, door, options, budget);
  if (entered.ok !== true) return { ok: false, reason: entered.reason };
  yield ctx.emit("从门口进屋，好够这扇窗", "act");

  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const again = yield ctx.call("nav_approach", {
    x: Number(win.x),
    y: Number(win.y),
    z: numOf(win.z, 0),
    run: false,
    timeoutMs: 12000
  });
  if (again && again.ok === true) return { ok: true };
  return { ok: false, reason: "进了屋还是够不到这扇窗" };
}

/**
 * 扫这扇窗的右键菜单：先扫窗前那一格，一个窗帘项都没有、而快照里给了内侧格，
 * 再扫一次内侧格。整过程只发探针。
 */
function* probeWindow(ctx, win, options, budget) {
  const targets = [{ tag: "窗前", target: worldTarget(win.x, win.y, win.z) }];
  if (win.inner) {
    const iz = numberOrNull(win.inner.z);
    targets.push({
      tag: "内侧",
      target: worldTarget(Number(win.inner.x), Number(win.inner.y), iz === null ? win.z : iz)
    });
  }

  const entries = [];
  const seen = [];
  const counter = { left: PROBE_CAP };

  for (const one of targets) {
    if (counter.left <= 0) break;
    const scan = yield* scanMenu(
      ctx,
      one.target,
      { probeMax: options.probeMax, depth: options.depth },
      budget,
      counter
    );
    for (const row of scan.seen) {
      seen.push({ tag: one.tag, path: row.path, label: row.label, fn: row.fn });
    }
    let hit = false;
    for (const row of scan.entries) {
      const entry = {
        target: one.target,
        tag: one.tag,
        path: row.path,
        label: row.label,
        fn: row.fn,
        score: curtainScore(row)
      };
      entries.push(entry);
      if (entry.score > 0) hit = true;
    }
    if (hit) break; // 已经找到窗帘项，不必再扫第二格
  }

  return { entries: entries, seen: seen };
}

/* ── 撕布：只点 fn 完全等于 OnNewCraft 的那一项 ───────────────── */

function* findTearIndex(ctx, target, options, budget) {
  const counter = { left: PROBE_CAP };
  const scan = yield* scanMenu(
    ctx,
    target,
    { probeMax: options.probeMax, depth: 0 },
    budget,
    counter
  );
  for (const row of scan.entries) {
    if (sameFn(row.fn, TEAR_FN)) return { path: row.path, fn: row.fn, label: row.label };
  }
  return null;
}

/**
 * 撕一块布：探到「撕开衣服」才点，点完回读背包 ——
 * 多出布条、或者那件布没了，才算撕下来了。
 */
function* tearOne(ctx, item, options, budget) {
  const itemId = Number(item && item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, gained: 0, reason: "这件东西没有 id" };
  }
  const baseline = ctx.raw() || {};
  const beforePieces = dressingPieces(baseline);
  const target = itemTarget(itemId);

  const found = yield* findTearIndex(ctx, target, options, budget);
  if (!found) return { ok: false, gained: 0, reason: "菜单里没有「撕开衣服」这一项，这块布撕不动" };
  if (!budget.take()) return { ok: false, gained: 0, reason: "步数用完了" };

  const call = yield ctx.call("interact_invoke", {
    target: target,
    path: found.path,
    expectFn: found.fn
  });
  if (!call || call.ok !== true) {
    return { ok: false, gained: 0, reason: "点「撕开衣服」被桥拒了：" + callError(call) };
  }

  let outcome = { ok: false, gained: 0 };
  yield* settleUntil(ctx, Math.max(12, options.confirmRounds), function () {
    const rawNow = ctx.raw() || {};
    const extra = Math.max(0, dressingPieces(rawNow) - beforePieces);
    const gone = !hasId(rawNow, itemId);
    if (extra > 0 || gone) {
      outcome = { ok: true, gained: extra > 0 ? extra : 1 };
      return true;
    }
    return false;
  });
  if (outcome.ok === true) return outcome;
  return { ok: false, gained: 0, reason: "桥接了撕的动作，但回读背包没多出布条、布也还在" };
}

/* ── 包伤口：回读 state.injuries 里 bandaged === true ──────────── */

function* bandageRound(ctx, options, budget) {
  const beforeRaw = ctx.raw() || {};
  const rows = woundsNeedingCare(beforeRaw);
  if (rows.length === 0) return { ok: true, sealed: [], reason: "" };
  if (!budget.take()) return { ok: false, sealed: [], reason: "步数用完了" };

  const piecesBefore = dressingPieces(beforeRaw);
  const result = yield ctx.call("bandage", { emergency: true });
  const data = (result && result.data) || {};
  const lacking = listOf(data.untreatedForLackOfBandages).map(function (part) {
    return String(part);
  });

  const sealed = [];
  yield* settleUntil(ctx, Math.max(12, options.confirmRounds), function () {
    const rawNow = ctx.raw() || {};
    for (const row of rows) {
      if (sealed.indexOf(row.part) >= 0) continue;
      const wound = woundByPart(rawNow, row.part);
      if (wound && wound.bandaged === true) sealed.push(row.part);
    }
    return sealed.length >= rows.length;
  });

  const consumed = dressingPieces(ctx.raw() || {}) < piecesBefore;
  if (sealed.length > 0) return { ok: true, sealed: sealed, reason: "" };

  if (lacking.length > 0 && !consumed) {
    return {
      ok: false,
      sealed: [],
      reason: "bandage 回 untreatedForLackOfBandages（" + lacking.join("、") + "）"
    };
  }
  if (!result || result.ok !== true) return { ok: false, sealed: [], reason: callError(result) };
  if (consumed) {
    return { ok: false, sealed: [], reason: "布条被用掉了，但回读 state.injuries 里 bandaged 还是 false" };
  }
  return { ok: false, sealed: [], reason: "包的动作被接了，但回读伤口一点没变" };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const asked = params || {};
  const options = {
    maxWindows: Math.max(1, Math.round(numOf(asked.maxWindows, DEFAULT_MAX_WINDOWS))),
    maxDist: Math.max(4, numOf(asked.maxDist, DEFAULT_MAX_DIST)),
    abortDist: Math.max(0.1, numOf(asked.abortDist, DEFAULT_ABORT)),
    probeMax: Math.max(1, Math.round(numOf(asked.probeMax, PROBE_FLOOR))),
    depth: Math.max(0, Math.round(numOf(asked.depth, DEFAULT_DEPTH))),
    confirmRounds: Math.max(2, Math.round(numOf(asked.confirmRounds, DEFAULT_CONFIRM)))
  };

  const budget = makeBudget();
  const notes = [];
  const seenLabels = [];
  let windowsTotal = 0;
  let windowsTried = 0;
  let clothGained = 0;
  let sealed = [];

  const raw0 = ctx.raw() || {};
  const open0 = woundsNeedingCare(raw0);
  if (open0.length === 0) {
    return ctx.done("没有敞着的伤口，不用去拆窗帘（" + feetText(footReport(raw0)) + "）");
  }
  yield ctx.emit(
    "要包 " + open0.map(function (row) { return row.part; }).join("、") + "，先去弄布",
    "warn"
  );

  /** 收尾报告：试了几扇窗、菜单里看到什么、拿到几块布、包上没有。 */
  const report = function () {
    const rawEnd = ctx.raw() || {};
    const bits = [];
    bits.push("试了 " + windowsTried + " 扇带窗帘的窗（doors 快照里共 " + windowsTotal + " 扇）");
    if (seenLabels.length > 0) {
      bits.push("菜单里看到：" + seenLabels.join(" / "));
    } else if (windowsTried > 0) {
      bits.push("这些窗的右键菜单一项都没读到");
    }
    bits.push("取到 " + clothGained + " 块布");
    if (sealed.length > 0) {
      bits.push("包上了 " + sealed.map(footLabel).join("、") + "（回读 bandaged=true）");
    } else {
      const openEnd = woundsNeedingCare(rawEnd);
      if (openEnd.length > 0) {
        bits.push(
          "一处也没包上，还敞着："
          + openEnd.map(function (row) {
            return row.part + "（" + woundTags(woundByPart(rawEnd, row.part)) + "）";
          }).join("、")
        );
      } else {
        bits.push("一处也没包上");
      }
    }
    bits.push(feetText(footReport(rawEnd)));
    if (notes.length > 0) bits.push("过程：" + notes.join("；"));
    if (budget.left() <= 0) bits.push("步数用完了，先停在这里");
    return bits.join("；");
  };

  // 0) 包里已经有现成敷料：直接包，别绕一趟。
  if (dressingPieces(raw0) > 0) {
    const wrapped = yield* bandageRound(ctx, options, budget);
    sealed = wrapped.sealed;
    yield ctx.emit("包里的现成敷料先用上", "act");
    return ctx.done(report());
  }

  // 1) 包里本来就有可撕的布：先撕，不为拆窗帘而拆窗帘。
  for (const row of tearableInPack(raw0)) {
    if (dressingPieces(ctx.raw() || {}) > 0) break;
    if (budget.left() <= 0) break;
    const near = nearestZombie(ctx.raw() || {});
    if (near < options.abortDist) {
      notes.push("僵尸 " + tileText(near) + " 米内，先不撕手上的布");
      break;
    }
    const torn = yield* tearOne(ctx, row.item, options, budget);
    if (torn.ok === true) {
      clothGained += torn.gained;
      yield ctx.emit("撕成布条 " + nameOf(row.item), "gain");
    } else {
      notes.push(nameOf(row.item) + "：" + torn.reason);
    }
  }

  // 2) 还没有布：去窗户上拆窗帘。
  if (dressingPieces(ctx.raw() || {}) === 0) {
    const windows = curtainWindowsIn(ctx.raw() || {}, options);
    windowsTotal = windows.length;
    if (windows.length === 0) {
      notes.push(
        "doors 快照里没有挂着窗帘的窗（同层、" + Math.round(options.maxDist) + " 格内、hasCurtain=true）"
      );
    }

    for (const win of windows) {
      if (windowsTried >= options.maxWindows) break;
      if (dressingPieces(ctx.raw() || {}) > 0) break;
      if (budget.left() <= 0) break;

      const near = nearestZombie(ctx.raw() || {});
      if (near < options.abortDist) {
        notes.push("僵尸 " + tileText(near) + " 米内，拆窗帘这趟放弃");
        yield ctx.emit("有僵尸在 " + tileText(near) + " 米，先撤", "warn");
        break;
      }

      windowsTried += 1;
      const reached = yield* reachWindow(ctx, win, options, budget);
      if (reached.ok !== true) {
        notes.push("窗 " + windowName(win) + "：" + reached.reason);
        continue;
      }

      // 探针只读扫菜单，把真实看到的每一项都记下来。
      const probe = yield* probeWindow(ctx, win, options, budget);
      for (const row of probe.seen) {
        if (seenLabels.length >= 16) break;
        seenLabels.push(String(row.label || row.fn || "?") + pathText(row.path));
      }

      const pick = pickCurtainEntry(probe.entries);
      if (!pick) {
        notes.push("窗 " + windowName(win) + " 的菜单里没有取窗帘项（看到：" + seenText(probe) + "）");
        yield ctx.emit("这扇窗没有取窗帘的项", "warn");
        continue;
      }

      const beforeIds = idSet(ctx.raw() || {});
      if (!budget.take()) break;
      const request = { target: pick.target, path: pick.path };
      if (pick.fn) request.expectFn = pick.fn;
      const call = yield ctx.call("interact_invoke", request);
      if (!call || call.ok !== true) {
        notes.push("窗 " + windowName(win) + " 的「" + entryName(pick) + "」被桥拒了：" + callError(call));
        yield ctx.emit("取窗帘没被接", "warn");
        continue;
      }
      yield ctx.emit("动手取窗帘（" + entryName(pick) + "）", "act");

      // 回读验收：背包里必须真的多出一块布。
      yield* settleUntil(ctx, Math.max(10, options.confirmRounds), function () {
        return gainedCloth(ctx.raw() || {}, beforeIds).length > 0;
      });
      const gained = gainedCloth(ctx.raw() || {}, beforeIds);
      if (gained.length === 0) {
        notes.push(
          "窗 " + windowName(win) + " 点了「" + entryName(pick)
          + "」，但回读背包没多出布（菜单里看到：" + seenText(probe) + "）"
        );
        yield ctx.emit("窗帘没进包", "warn");
        continue;
      }
      clothGained += gained.length;
      yield ctx.emit("拿到 " + gained.length + " 块布（" + gained.map(nameOf).join("、") + "）", "gain");

      // 立刻把这批布撕成布条（点之前先探到 OnNewCraft）。
      for (const item of gained) {
        if (dressingPieces(ctx.raw() || {}) > 0) break;
        if (budget.left() <= 0) break;
        const torn = yield* tearOne(ctx, item, options, budget);
        if (torn.ok === true) {
          yield ctx.emit("撕成布条 " + nameOf(item), "gain");
        } else {
          notes.push(nameOf(item) + "：" + torn.reason);
        }
      }
    }
  }

  // 3) 手上有布就包，包完回读两脚有没有真的包上。
  if (dressingPieces(ctx.raw() || {}) > 0) {
    const wrapped = yield* bandageRound(ctx, options, budget);
    sealed = wrapped.sealed;
    if (sealed.length > 0) {
      yield ctx.emit("包上了 " + sealed.map(footLabel).join("、"), "gain");
    } else {
      notes.push("包扎：" + (wrapped.reason || "没包上"));
    }
  } else {
    notes.push("手上一条布都没有，包不了");
  }

  return ctx.done(report());
}
