/**
 * 撕衣成布、立刻包扎：流血时的最后一条自救链路。
 *
 * ── 这一版修的账：报「伤口已经包好」，可血还在流 ────────────────
 * 现场：Foot_R bleeding:true、bandaged:false、bleedingTime 8.49、pain 39.83，
 *      血从 57% 掉到 46.6%；技能回的是「伤口已经包好」，
 *      紧接着 bandage 原语回 untreatedForLackOfBandages:[Foot_R, Foot_L]
 *      —— 背包里压根没有绷带。三笔账，逐个记：
 *
 * 一、**把桥的 ok 当成功**。bandage 回 ok:true 只表示「这道意图被接了」，
 *     data 里的 untreatedForLackOfBandages 才是真话。
 *     → 从此只认回读：调用后重读 state.injuries，同一个部位必须出现**真实变化**
 *       （bandaged 由 false 变 true，或 bleeding 由 true 变 false），
 *       没有变化一律算失败，换下一件候选，绝不宣布「已包好」。
 *       注意「原本就不流血」不算变化 —— 那种部位不流血也照样敞着。
 *
 * 二、**撕布从来没验收**。菜单被接了不等于布条到手，衣服也可能毫发无损。
 *     → 撕之前先记下背包里的敷料件数与该衣物的 id，撕之后回读：
 *       敷料件数必须变多，或者那件衣服必须从包里/身上消失；
 *       两样都不成立就是失败，如实说「桥接了撕的动作，但回读没出布条」。
 *
 * 三、**身上穿着的布源被整条判据挡在门外**。lib 的 clothLikeItem 对
 *     equipped === true 一律返回 false（第 10 / 18 代用命换来的：穿上的长袜撕不动），
 *     可引擎给「衬衫 (伐木工)」写的是另一个字段 rippableWorn:"RipClothing"，
 *     旧判据只看 rippable，于是身上唯一真布源被判成零布。
 *     → 撕衣判据分两档：rippableWorn（穿在身上，走同一套右键菜单）与
 *       rippable（躺在包里）。两档都先回读确认还在，再去点菜单。
 *
 * 还有一条旧谎一起修掉：背包里那两件 Base.Bandage_LeftHand / _Blood 是**缠在手上的
 * 绷带贴图**（category Clothing、bodyLocation base:bandage、equipped:true、weight 0），
 * lib.isDressingItem 按名字把它们认成敷料，于是「包里有绷带」恒真，
 * 技能第一步就空包一次、再空报成功。
 * → 可用敷料必须排除穿在身上的、槽位是 base:bandage 的贴图。
 *
 * ── 菜单怎么点 ─────────────────────────────────────────────────
 * 只用 lib/menu.js 记录过的那两条经验：
 *   · 索引从 1 起算，0 号恒为空；索引会漂，函数名（OnNewCraft）稳定。
 *   · 探针 = 故意传一个永不匹配的 expectFn，桥会**在执行前**拒绝并回显该项真实的
 *     fn / label —— 这是安全观察菜单的唯一手段，只读、无副作用。
 * 所以顺序是：先用探针（只读）在 1..probeMax 里找带「撕 / rip / tear」的那一项，
 * 拿到真实 path + fn 再点一次；探不到就退回按已知函数名逐条试（expectFn 挡着，
 * 索引点歪只会被桥拒，不会真的执行别的动作）。无论哪条路，**最后都靠回读验收**。
 *
 * ── 僵尸 ──────────────────────────────────────────────────────
 * 只有贴到 1.2 米内（真的在咬）才停手撕布；1.2~5 米照常撕、照常包。
 * 「有僵尸就走人」那条已经让血从 100% 流到 0 过，不许再写回来。
 *
 * 收尾必须诚实：撕不动就说撕不动，包里没布就说没布，
 * 并且说出「离最近布源还有多少格」。四十步封顶，步与步之间都可被 guard 打断。
 */

export const SKILL_META = {
  name: "make_bandage",
  description:
    "Tear cloth that is in the pack or worn on the body (rippableWorn), then bandage the open wound and re-read state.injuries to prove the wound really closed; reports the exact reason and the distance to the nearest cloth when it cannot.",
  params: {
    maxDist: "container search radius in tiles (never below the 12-tile floor)",
    maxTakes: "how many garments / dressings to try (default 3)",
    tries: "fallback menu path attempts per garment (default 4)",
    probeMax: "how many menu slots to probe read-only per level (default 6)",
    confirmRounds: "rounds to wait for a transfer / tear / bandage to land (default 8)"
  }
};

/** 「撕开衣服」的菜单函数名稳定，索引会漂。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const TEAR_PATHS = [[2], [3], [1], [4], [5]];
/** 菜单项文字里带这些的才可能是「撕开衣服」。 */
const TEAR_WORDS = /撕|rip|tear/i;
/** 探针用的永不匹配值（桥会执行前拒绝并回显真实 fn / label）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";

/** 四十步封顶：每下发一次身体动作（含一次只读探针）算一步。 */
const MAX_STEPS = 48;
/** 真的贴身撕咬的距离（米）。比它远就照常撕、照常包。 */
const BITE_RANGE = 1.2;
/** 求救半径的下限（格）。 */
const MIN_RADIUS = 12;
/** 候选池上限：池子只是「先试哪几件」，不是清单。 */
const POOL_CAP = 6;

const DEFAULT_MAX_TAKES = 3;
const DEFAULT_TRIES = 4;
const DEFAULT_PROBE_MAX = 6;
const DEFAULT_CONFIRM_ROUNDS = 8;

/* ── 列表 / 数值小工具 ───────────────────────────────────────── */

/** 列表兜底：lib.asList 是扁平导出，取不到就本地 Array.isArray。 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOf(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "衣物");
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

/* ── 判据：什么能撕、什么能直接包 ─────────────────────────────── */

/**
 * 穿在身上的可撕标记：引擎写的是 rippableWorn（"RipClothing" 或 true）。
 * lib 的 clothLikeItem 对 equipped === true 一律 false，所以这一档必须单列，
 * 否则「衬衫 (伐木工)」这种身上唯一的真布源会被判成零布。
 */
function isWornRippable(item) {
  if (!item) return false;
  const value = item.rippableWorn;
  if (value === true) return true;
  return String(value || "") === "RipClothing";
}

/** 躺在包里 / 容器里的可撕标记：rippable，再退回 lib 的权威判据。 */
function isLooseRippable(item) {
  if (!item) return false;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  // rippable 显式给了别的值 → 引擎说不能撕，照它（第 6 代 Wound 衣物的教训）。
  if (item.rippable !== undefined && item.rippable !== null && item.rippable !== "") return false;
  if (item.equipped === true) return false;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  if (typeof lib.clothLikeItem === "function") return lib.clothLikeItem(item) === true;
  return false;
}

/**
 * 这件东西该怎么撕："" 表示撕不动，"worn" 是穿在身上，"carried" 是拿在手里。
 * 穿在身上的优先信 rippableWorn；两者都没有就一律撕不动，不按名字猜。
 */
function tearModeOf(item) {
  if (!item) return "";
  if (isWornRippable(item)) return "worn";
  if (!isLooseRippable(item)) return "";
  return item.equipped === true ? "worn" : "carried";
}

/**
 * 这件东西能不能现在直接拿来包伤口。
 * 排除两件事：穿在身上的；槽位是 base:bandage 的绷带贴图
 * （Base.Bandage_LeftHand 这种 weight 0 的穿戴件会被名字判据误认成绷带）。
 */
function isUsableDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  const clothing = item.clothing;
  if (clothing && typeof clothing === "object") {
    if (/bandage/i.test(String(clothing.bodyLocation || ""))) return false;
  }
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i
    .test(String(item.fullType || "") + " " + String(item.name || ""));
}

/* ── 快照读取：背包 / 容器 / 僵尸 / 伤口 ──────────────────────── */

function carriedList(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function boxList(raw) {
  return listOf(((raw || {}).containers || {}).containers);
}

function woundsOf(raw) {
  return listOf(((raw || {}).state || {}).injuries);
}

/** 可用的敷料件数（撕布验收的计数口径）。 */
function dressingCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isUsableDressing(item)) count += 1;
  }
  return count;
}

function hasItemId(raw, itemId) {
  const wanted = Number(itemId);
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === wanted) return true;
  }
  return false;
}

function typeCount(items, fullType) {
  const wanted = String(fullType || "");
  if (wanted === "") return 0;
  let count = 0;
  for (const item of items) {
    if (String((item && item.fullType) || "") === wanted) count += 1;
  }
  return count;
}

/** 最近的僵尸（米）；一只都没有是 Infinity。 */
function nearestZombie(raw) {
  const state = (raw || {}).state || {};
  let nearest = Infinity;
  for (const zombie of listOf(state.nearestZombies)) {
    if (!zombie) continue;
    const distance = numOf(zombie.distance, Infinity);
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 真的贴到身上了吗。只有这一档才许停手；1.2~5 米照常撕、照常包。 */
function bittenNow(raw) {
  return nearestZombie(raw) < BITE_RANGE;
}

/* ── 伤口：回读验收的唯一口径 ─────────────────────────────────── */

function isWoundBad(wound) {
  if (!wound) return false;
  const time = numOf(wound.bleedingTime, 0);
  return (
    wound.bleeding === true ||
    time > 0 ||
    wound.cut === true ||
    wound.deepWounded === true ||
    wound.deepWound === true ||
    wound.scratched === true ||
    wound.bitten === true ||
    wound.woundInfected === true ||
    wound.infected === true
  );
}

function openWounds(raw) {
  let count = 0;
  for (const wound of woundsOf(raw)) {
    if (isWoundBad(wound) && wound.bandaged !== true) count += 1;
  }
  return count;
}

function woundSummary(raw) {
  const bits = [];
  for (const wound of woundsOf(raw)) {
    if (!wound || wound.bandaged === true) continue;
    const tags = [];
    if (wound.bleeding) tags.push("流血");
    if (wound.scratched) tags.push("抓伤");
    if (wound.cut) tags.push("割伤");
    if (wound.deepWounded || wound.deepWound) tags.push("深伤口");
    if (wound.bitten) tags.push("咬伤");
    if (wound.woundInfected || wound.infected) tags.push("已感染");
    if (tags.length > 0) bits.push(String(wound.part) + "(" + tags.join("、") + ")");
  }
  return bits.join("、");
}

/** 包扎前给每处伤口留底：部位、是否流血、是否已经包着。 */
function woundSnapshot(raw) {
  const rows = [];
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    rows.push({
      part: String(wound.part || ""),
      bleeding: wound.bleeding === true,
      bandaged: wound.bandaged === true,
      bad: isWoundBad(wound)
    });
  }
  // 优先验收「正在流血」的那处；没有流血的就挑一处敞着的。
  let target = "";
  for (const row of rows) {
    if (row.bleeding && row.bandaged !== true) {
      target = row.part;
      break;
    }
  }
  if (target === "") {
    for (const row of rows) {
      if (row.bad && row.bandaged !== true) {
        target = row.part;
        break;
      }
    }
  }
  return { rows: rows, target: target };
}

/**
 * 回读：这处伤口真的发生变化了吗。
 * 只认两种变化 —— bandaged 由 false 变 true，或 bleeding 由 true 变 false。
 * 「本来就不流血」不算变化（那些部位照样敞着，第 20 代就是这么报假的）。
 */
function improved(before, after) {
  if (!after) return false;
  if (before.bandaged !== true && after.bandaged === true) return true;
  if (before.bleeding === true && after.bleeding === false) return true;
  return false;
}

/**
 * 包完之后回读 state.injuries：
 * 先看目标部位（优先之前正在流血的那处），再看其它之前流血的部位。
 * 返回 { ok, part }：part 是**真的被包住**的部位，用来写诚实的那句话。
 */
function sealedNow(raw, before) {
  const after = woundsOf(raw);
  const map = {};
  for (const wound of after) {
    if (!wound) continue;
    map[String(wound.part || "")] = wound;
  }
  for (const row of before.rows) {
    if (before.target !== "" && row.part !== before.target) continue;
    if (improved(row, map[row.part])) return { ok: true, part: row.part };
  }
  for (const row of before.rows) {
    if (row.bleeding !== true) continue;
    if (improved(row, map[row.part])) return { ok: true, part: row.part };
  }
  return { ok: false, part: "" };
}

/* ── 步数预算 / 静默等待 ──────────────────────────────────────── */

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
 * 静默推进若干回合，直到 condition() 为真。只打浮字、绝不碰身体
 * （包扎 / 撕布这类长动作进行中，任何下发身体的意图都会把它顶掉）。
 * 扁平导出的 lib.waitUntil 是唯一口径；取不到就本地做同一件事。
 */
function* settle(ctx, rounds, condition) {
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  if (typeof lib.waitUntil === "function") {
    return yield* lib.waitUntil(ctx, condition, total);
  }
  for (let index = 0; index < total; index += 1) {
    if (condition()) return true;
    yield ctx.emit("", "act");
  }
  return Boolean(condition());
}

/* ── 菜单：探针只读扫描 + 按真实 fn 点击 ──────────────────────── */

function probeToken() {
  if (typeof lib.menuProbeMismatch === "string" && lib.menuProbeMismatch !== "") {
    return lib.menuProbeMismatch;
  }
  return PROBE_FALLBACK;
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
  const hay = text.toLowerCase();
  return {
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    text: text,
    empty: hay.indexOf("no option at path") >= 0,
    submenu: hay.indexOf("submenu header") >= 0,
    resolved: hay.indexOf("no option") < 0 && hay.indexOf("submenu header") < 0 && text.trim() !== ""
  };
}

/** 这一项像不像「撕开衣服」：先看 label（撕 / rip / tear），再看函数名。 */
function isTearEntry(info) {
  if (!info) return false;
  if (TEAR_WORDS.test(String(info.label || ""))) return true;
  return String(info.fn || "") === TEAR_FN && TEAR_WORDS.test(String(info.label || info.fn || ""));
}

/**
 * 只读扫描菜单找「撕开衣服」：每格都是探针（永不匹配的 expectFn），
 * 桥在执行前就拒绝并回显真实 fn / label，所以这一步绝不会有副作用。
 */
function* scanForTear(ctx, target, budget, maxIndex, depth, prefix) {
  const base = Array.isArray(prefix) ? prefix : [];
  for (let index = 1; index <= maxIndex; index += 1) {
    if (!budget.take()) return null;
    const path = base.concat([index]);
    const probe = yield ctx.call("interact_invoke", {
      target: target,
      path: path,
      expectFn: probeToken()
    });
    const info = readProbe(probe);
    if (!info || info.empty) continue;
    if (info.submenu) {
      if (depth > 0) {
        const inner = yield* scanForTear(ctx, target, budget, maxIndex, depth - 1, path);
        if (inner) return inner;
      }
      continue;
    }
    if (!info.resolved) continue;
    if (isTearEntry(info)) return { path: path, fn: info.fn };
  }
  return null;
}

function samePath(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right)) return false;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (Number(left[index]) !== Number(right[index])) return false;
  }
  return true;
}

function describeCallError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  if (text !== "") return text;
  return "桥拒了这一项";
}

/* ── 撕布：动手之前留底，动手之后回读验收 ─────────────────────── */

function tearBaseline(raw, item) {
  return {
    id: Number((item && item.id) || 0),
    fullType: String((item && item.fullType) || ""),
    dressings: dressingCount(raw)
  };
}

/**
 * 撕布验收（第 20 代）：撕完之后必须满足其一，
 *   · 背包里多出一条布条 / 绷带类物品（敷料件数变多）；
 *   · 那件衣服从包里 / 身上消失（撕没了）。
 * 两样都不成立就是失败 —— 菜单被接了不等于撕下来了。
 */
function toreOff(raw, before) {
  if (before.id > 0 && !hasItemId(raw, before.id)) return true;
  return dressingCount(raw) > before.dressings;
}

/**
 * 撕一件衣服，并回读验收。
 * 顺序：探针找到「撕开衣服」→ 按真实 path/fn 点一次 → 回读；
 * 探不到就按已知函数名逐条试（expectFn 挡着，点歪只会被桥拒，不会误触发别的动作），
 * 每试一次都回读一次。
 * 返回 { ok:true } / { ok:false, reason }。
 */
function* tearAndVerify(ctx, item, options, budget) {
  const before = tearBaseline(ctx.raw() || {}, item);
  const target = itemTarget(item.id);
  const plans = [];

  const probed = yield* scanForTear(ctx, target, budget, options.probeMax, 1, []);
  if (probed) plans.push({ path: probed.path, fn: probed.fn, probed: true });

  const fallbackPaths = TEAR_PATHS.slice(0, options.tries);
  for (const path of fallbackPaths) {
    if (probed && samePath(probed.path, path)) continue;
    plans.push({ path: path, fn: TEAR_FN, probed: false });
  }

  let lastReason = probed
    ? "撕的动作没有被验收"
    : "右键菜单里没找到「撕开衣服」这一项";

  for (const plan of plans) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    const result = yield ctx.call("interact_invoke", {
      target: target,
      path: plan.path,
      expectFn: plan.probed ? plan.fn : TEAR_FN
    });
    const accepted = Boolean(result && result.ok === true);
    const rounds = Math.max(10, options.confirmRounds);
    const done = yield* settle(ctx, rounds, () => toreOff(ctx.raw() || {}, before));
    if (done === true) return { ok: true };
    if (accepted) {
      lastReason = "桥接了撕的动作，但回读没有出布条、衣服也还在";
      continue;
    }
    lastReason = describeCallError(result);
  }
  return { ok: false, reason: lastReason };
}

/* ── 包伤口：包完必须回读伤口，没变化就是没包上 ──────────────── */

function* bandageAndVerify(ctx, options, budget) {
  const before = woundSnapshot(ctx.raw() || {});
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const result = yield ctx.call("bandage", { emergency: true });
  const data = (result && result.data) || {};
  const lacking = listOf(data.untreatedForLackOfBandages).map(function (part) {
    return String(part);
  });

  const rounds = Math.max(12, options.confirmRounds);
  let sealed = { ok: false, part: "" };
  const check = function () {
    const info = sealedNow(ctx.raw() || {}, before);
    if (info.ok) sealed = info;
    return info.ok;
  };
  if (yield* settle(ctx, rounds, check)) {
    return { ok: true, part: sealed.part };
  }

  let reason;
  if (lacking.length > 0) {
    reason = "桥回没有敷料（" + lacking.join("、") + "）";
  } else if (!result || result.ok !== true) {
    reason = describeCallError(result);
  } else {
    reason = "包的动作被接了，但回读伤口一点没变";
  }
  return { ok: false, reason: reason, lacking: lacking };
}

/* ── 候选：包里的、身上的、以及 12 格内容器里的 ───────────────── */

/** 身上 / 包里的可撕衣物（穿在身上的排最后：撕它风险略高，包里的先用）。 */
function carriedRippables(raw) {
  const rows = [];
  for (const item of carriedList(raw)) {
    const mode = tearModeOf(item);
    if (mode === "") continue;
    rows.push({ item: item, mode: mode });
  }
  rows.sort(function (left, right) {
    if (left.mode === right.mode) return 0;
    return left.mode === "worn" ? 1 : -1;
  });
  return rows.slice(0, POOL_CAP);
}

/**
 * 回读确认这件候选此刻还在包里 / 身上，并且仍然撕得动。
 * 按 id 找；id 变了就按全名 + 同一档判据重新认一遍。
 * 找不到返回 null —— 对着不存在或撕不动的东西点菜单，等于白流几秒血。
 */
function refetchRippable(raw, entry) {
  const wanted = String((entry.item && entry.item.fullType) || "");
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) !== Number(entry.item.id)) continue;
    if (tearModeOf(item) === "") return null;
    return item;
  }
  if (wanted === "") return null;
  for (const item of carriedList(raw)) {
    if (String((item && item.fullType) || "") !== wanted) continue;
    if (tearModeOf(item) === "") continue;
    if (tearModeOf(item) !== entry.mode) continue;
    return item;
  }
  return null;
}

/** 半径内装着「现成敷料」或「能撕的布」的容器物品，敷料优先、近的优先。 */
function containerPool(raw, radius) {
  const rows = [];
  for (const box of boxList(raw)) {
    if (!box) continue;
    const distance = numOf(box.distance, Infinity);
    if (distance > radius) continue;
    for (const item of listOf(box.items)) {
      const dressing = isUsableDressing(item);
      const cloth = !dressing && tearModeOf(item) !== "";
      if (!dressing && !cloth) continue;
      rows.push({ box: box, item: item, dressing: dressing, distance: distance });
    }
  }
  rows.sort(function (left, right) {
    if (left.dressing !== right.dressing) return left.dressing ? -1 : 1;
    return left.distance - right.distance;
  });
  return rows.slice(0, POOL_CAP);
}

/**
 * 现场布源全貌（**不限半径**，这样收尾才能说出「离最近的布还有多少格」）。
 * 有没有布一律问 lib 上的判据，本文件不重新认布料。
 */
function clothOutlook(raw, radius) {
  let nearest = Infinity;
  let items = 0;
  let boxes = 0;
  let within = 0;
  for (const box of boxList(raw)) {
    if (!box) continue;
    let hits = 0;
    for (const item of listOf(box.items)) {
      if (isUsableDressing(item) || tearModeOf(item) !== "") hits += 1;
    }
    if (hits === 0) continue;
    boxes += 1;
    items += hits;
    const distance = numOf(box.distance, Infinity);
    if (distance < nearest) nearest = distance;
    if (distance <= radius) within += 1;
  }
  if (items === 0 && typeof lib.clothSourceCount === "function") {
    const value = Number(lib.clothSourceCount(raw, { radius: radius }));
    if (Number.isFinite(value) && value > 0) items = Math.round(value);
  }
  return { nearest: nearest, items: items, boxes: boxes, within: within };
}

/** 收尾那句：离最近布源还有多少格、有没有我能拿到的布。 */
function outlookText(raw, radius) {
  const info = clothOutlook(raw, radius);
  if (info.items === 0) {
    return "离最近布源 未知（快照里没有任何容器放着布或能撕的衣服）";
  }
  const distance = Number.isFinite(info.nearest)
    ? "离最近布源 " + tileText(info.nearest) + " 格"
    : "离最近布源 距离未知";
  const where = info.within > 0
    ? "，其中 " + info.within + " 个在 " + radius + " 格内"
    : "，全在 " + radius + " 格之外";
  return distance + "（" + info.boxes + " 个容器里共 " + info.items + " 件" + where + "）";
}

/* ── 从容器里取：取完必须回读确认真的进了背包 ─────────────────── */

function landedInPack(raw, plan) {
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === Number(plan.id)) return true;
  }
  return typeCount(carriedList(raw), plan.fullType) > plan.before;
}

function* takeFromBox(ctx, entry, options, budget) {
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const approach = yield ctx.call("nav_approach", {
    x: Number(entry.box.x),
    y: Number(entry.box.y),
    z: Number(entry.box.z)
  });
  if (!approach || approach.ok !== true) return { ok: false, reason: "走不到那个容器旁边" };

  const plan = {
    id: Number(entry.item.id),
    fullType: String(entry.item.fullType || ""),
    before: typeCount(carriedList(ctx.raw() || {}), entry.item.fullType)
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    yield ctx.call("transfer_item", {
      itemId: entry.item.id,
      from: entry.box.containerKey,
      to: "inventory"
    });
    const landed = yield* settle(ctx, options.confirmRounds, () => landedInPack(ctx.raw() || {}, plan));
    if (landed === true) return { ok: true, plan: plan };
  }
  return { ok: false, reason: "催了两次也没进背包" };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const optionsIn = params || {};
  const asked = Number(optionsIn.maxDist);
  // 12 格是下限：更远处的洗衣房也得靠「走过去」而不是「看不见」。
  const radius = Number.isFinite(asked) && asked > MIN_RADIUS ? asked : MIN_RADIUS;
  const options = {
    maxTakes: Math.max(1, Math.round(Number(optionsIn.maxTakes) || DEFAULT_MAX_TAKES)),
    tries: Math.max(1, Math.round(Number(optionsIn.tries) || DEFAULT_TRIES)),
    probeMax: Math.max(1, Math.round(Number(optionsIn.probeMax) || DEFAULT_PROBE_MAX)),
    confirmRounds: Math.max(2, Math.round(Number(optionsIn.confirmRounds) || DEFAULT_CONFIRM_ROUNDS))
  };
  const budget = makeBudget();
  const notes = [];

  if (openWounds(ctx.raw() || {}) === 0) return ctx.done("没有敞着的伤口，不用找布");

  // 0) 包里真有能用的敷料时，才值得让桥包一次；包完照样回读验收。
  const heldDressings = carriedList(ctx.raw() || {}).filter(function (item) {
    return isUsableDressing(item);
  });
  if (heldDressings.length > 0) {
    const wrapped = yield* bandageAndVerify(ctx, options, budget);
    if (wrapped.ok) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("用包里的 " + nameOf(heldDressings[0]) + " 包住了 " + wrapped.part + "（回读确认）");
    }
    notes.push("包里的 " + nameOf(heldDressings[0]) + " 没包上：" + wrapped.reason);
  }

  let used = 0;

  // 1) 身上和包里的可撕衣物：撕一件、验收、再包、再验收。
  //    穿在身上的那条走 rippableWorn（衬衫 伐木工 就是它），不再被判成零布。
  for (const entry of carriedRippables(ctx.raw() || {})) {
    if (used >= options.maxTakes || budget.left() <= 0) break;
    if (bittenNow(ctx.raw() || {})) {
      yield ctx.emit("僵尸贴到身上了，撕布先停", "warn");
      break; // 1.2 米内才停；再远就照常撕
    }
    const where = entry.mode === "worn" ? "身上穿着的 " : "包里的 ";
    const name = nameOf(entry.item);

    // 回读确认：这件此刻还在、还撕得动，才去点菜单。
    const fresh = refetchRippable(ctx.raw() || {}, entry);
    if (!fresh) {
      notes.push(where + name + " 回读时不在身上或包里了");
      yield ctx.emit(name + " 不在手上了", "warn");
      continue;
    }

    const torn = yield* tearAndVerify(ctx, fresh, options, budget);
    if (!torn.ok) {
      notes.push("撕不动" + where + name + "，原因是 " + torn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
      continue;
    }
    used += 1;
    yield ctx.emit("撕成布条", "gain");

    const wrapped = yield* bandageAndVerify(ctx, options, budget);
    if (wrapped.ok) {
      yield ctx.emit("包上了", "gain");
      return ctx.done(
        "撕了" + where + name + "，回读确认 " + wrapped.part + " 已经包住"
      );
    }
    notes.push("撕出了布条，但 " + wrapped.reason);
  }

  // 2) 身上和包里都弄不到：走到 12 格内有布或敷料的容器去。
  //    顺序是硬要求：先过去 → 搬进背包 → 回读确认在手上 → 才撕。
  for (const entry of containerPool(ctx.raw() || {}, radius)) {
    if (used >= options.maxTakes || budget.left() <= 0) break;
    if (bittenNow(ctx.raw() || {})) {
      yield ctx.emit("僵尸贴到身上了，先不翻箱", "warn");
      break;
    }
    const name = nameOf(entry.item);
    const taken = yield* takeFromBox(ctx, entry, options, budget);
    if (!taken || taken.ok !== true) {
      notes.push("没拿进包 " + name + "（" + String((taken && taken.reason) || "未知") + "）");
      yield ctx.emit("没拿进包 " + name, "warn");
      continue;
    }
    used += 1;
    yield ctx.emit("拿了 " + name, "gain");

    if (isUsableDressing(entry.item)) {
      const wrapped = yield* bandageAndVerify(ctx, options, budget);
      if (wrapped.ok) {
        yield ctx.emit("包上了", "gain");
        return ctx.done("在容器里找到 " + name + "，回读确认 " + wrapped.part + " 已经包住");
      }
      notes.push(name + " 没包上：" + wrapped.reason);
      continue;
    }

    const fresh = refetchRippable(ctx.raw() || {}, { item: entry.item, mode: tearModeOf(entry.item) || "carried" });
    if (!fresh) {
      notes.push("拿到手的 " + name + " 撕不成布");
      continue;
    }
    const torn = yield* tearAndVerify(ctx, fresh, options, budget);
    if (!torn.ok) {
      notes.push("撕不动 " + name + "，原因是 " + torn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
      continue;
    }
    yield ctx.emit("撕成布条", "gain");

    const wrapped = yield* bandageAndVerify(ctx, options, budget);
    if (wrapped.ok) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("撕了拿到的 " + name + "，回读确认 " + wrapped.part + " 已经包住");
    }
    notes.push("撕出了布条，但 " + wrapped.reason);
  }

  // 3) 收尾：一个字都不许假装。
  const rawNow = ctx.raw() || {};
  const bits = [];
  if (notes.length > 0) bits.push(notes.join("；"));
  else bits.push("身上和包里都没有能撕的布，也没有现成敷料");
  bits.push("背包无布");
  bits.push(outlookText(rawNow, radius));
  if (budget.left() <= 0) bits.push("四十步用完了，先停在这里");
  bits.push("伤口还敞着：" + woundSummary(rawNow));
  return ctx.done(bits.join("；"));
}
