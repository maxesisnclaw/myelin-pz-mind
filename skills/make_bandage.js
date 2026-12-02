/**
 * 撕衣成布、立刻包扎：感染掉血时的最后一条自救链路。
 *
 * ── 第 21 代（本次改的）：手里有 11 件东西，一件布都「没有」──
 * 现场真值：state.injuries 里 Foot_L 与 Foot_R 双双 scratched:true、bandaged:false、
 *          woundInfected:true、health:0（脚已经烂到 0 血），血 57% → 42.6%；
 *          bandage 原语回 untreatedForLackOfBandages:[Foot_L, Foot_R]；
 *          背包 11 件：Base.Boxers_White（equipped）、Base.Garter、Base.Hat_Sweatband ×2、
 *          Base.Belt2 ×2（一件 equipped）、两张缠在手上的绷带贴图、身份证、钥匙圈、一块猪排。
 * 病因不在「没有布」，在**判据把布判没了**：
 *   一、lib 的可撕判据只认引擎的 rippable / rippableWorn 字段，或者名字白名单。
 *      这堆衣物一个引擎标记都没有，名字也进不了白名单（hat / belt 还被硬拒绝），
 *      于是 carriedClothCount = 0 → guard 判「现场零布源」→ 4Hz 只写一笔 idle，
 *      一次都没派过这个技能。人一路从 57% 掉到 42.6%。
 *   二、就算派了，旧技能也只把「引擎显式标记可撕」的东西放进候选池，
 *      于是它会空手回一句「附近没有能撕成布条的衣服」。
 * → 本代同时改两处（lib/dressing.js 改判据，本文件改流程）：
 *   一、候选池 = 背包里所有「可以试着撕的衣物」：有穿戴槽位、槽位不是 base:bandage、
 *      引擎没有显式 rippable:false 的，全算候选；先撕没穿在身上的
 *      （袜带、防汗带、多余的皮带），穿在身上的排后面，四角裤这种内衣最后才撕。
 *      **不再按名字猜它像不像布** —— 撕没撕成由回读背包验收。
 *   二、穿在身上的衣物（category Clothing）先脱再撕：右键菜单里探针找到
 *      ISInventoryPaneContextMenu.onUnEquip，点它，回读确认 equipped === false 再撕。
 *      引擎显式 rippableWorn 的（衬衫 伐木工 那种）不用脱，直接撕。
 *   三、撕完不许只看菜单回执：必须回读背包，布条类物品（RippedSheets / Rag / Bandage）
 *      变多、或那件衣服消失在背包里，才算真的撕下来了。
 *   四、包伤口同样只认回读：bandage 被接了不算数，state.injuries 里该部位的
 *      bandaged 必须由 false 变 true（或流血停下）才算包上，否则如实说没包上。
 *   五、优先级：先包「已感染 + 局部 health 0」的部位（两处烂脚），四个手 / 脚部位
 *      都包完才收工；每包上一处就重新读一遍 state.injuries 再决定下一个。
 *   六、收工必须诚实：撕了 N 件衣物、得到 M 条布、包上了 K 处（哪几处）、
 *      剩下哪几处包不上、原因是什么，一句都不许编。
 *
 * ── 菜单怎么点（沿用 lib/menu.js 记录的经验）──────────────────────
 *   · 菜单索引从 1 起算，0 号恒为空；系统菜单那一项前面会插东西，索引会前移。
 *   · 探针 = 故意传一个永不匹配的 expectFn，桥会**在执行前**拒绝并回显该项真实的
 *     fn / label —— 这是安全观察菜单的唯一手段，只读、无副作用。
 * 所以顺序永远是：先在 [1..probeMax] 里探针扫描，**按函数名**找要的那一项
 * （撕衣服 = ISInventoryPaneContextMenu.OnNewCraft，解除装备 = …onUnEquip），
 * 拿到真实索引再按 expectFn 正式点一次；扫不到才退回按已知函数名逐条试
 * （expectFn 挡着，索引点歪只会被桥拒，不会真的执行别的动作）。
 * **索引一律不硬编码。** 真值校验一律放在回读那一步。
 *
 * ── 僵尸 ──────────────────────────────────────────────────────
 * 只有贴到 1.2 米内（真的在咬）才停手撕布；1.2~5 米照常撕、照常包。
 * 「有僵尸就走人」那条已经让血从 100% 流到 0 过，不许再写回来。
 */

export const SKILL_META = {
  name: "make_bandage",
  description:
    "Walk the whole inventory for anything that can be torn into cloth, unequip worn garments "
    + "first, tear them through the context menu found by probing for ISInventoryPaneContextMenu.OnNewCraft, "
    + "then bandage the infected zero-health limbs and re-read state.injuries to prove each wound closed; "
    + "reports how many garments were torn, how many rags came out, which parts got bandaged, "
    + "and exactly why the rest could not.",
  params: {
    maxDist: "container search radius in tiles (never below the 12-tile floor)",
    maxTakes: "how many garments to successfully tear (default 4)",
    tries: "fallback menu path attempts per action (default 4)",
    probeMax: "how many menu slots to probe read-only per level (default 6)",
    confirmRounds: "rounds to wait for a transfer / tear / unequip / bandage to land (default 8)"
  }
};

/** 「撕开衣服」与「解除装备」的菜单函数名稳定，索引会漂。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
/** 探针扫不到时的兜底尝试（expectFn 挡着，点歪只会被桥拒）。 */
const TEAR_PATHS = [[2], [3], [1], [4], [5]];
const UNEQUIP_PATHS = [[3], [2], [4], [1], [5]];
/** 探针用的永不匹配值（桥会执行前拒绝并回显真实 fn / label）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";

/** 九十步封顶：一次脱衣 + 一张菜单扫描 + 一轮等待都要步数，但绝不无限。 */
const MAX_STEPS = 90;
/** 真的贴身撕咬的距离（米）。比它远就照常撕、照常包。 */
const BITE_RANGE = 1.2;
/** 求救半径的下限（格）。 */
const MIN_RADIUS = 12;
/** 候选池上限：池子只是「先试哪几件」，不是清单。 */
const POOL_CAP = 8;

const DEFAULT_MAX_TAKES = 4;
const DEFAULT_TRIES = 4;
const DEFAULT_PROBE_MAX = 6;
const DEFAULT_CONFIRM_ROUNDS = 8;

/** 布条类物品的判据：撕成功必须看见它们变多。 */
const RAG_HINT =
  /ripped_?sheets|(^|[._\s])rags?([._\s]|$)|dirty_?rag|bandage|布条|碎布|绷带/i;
/** 绷带贴图：缠在身上、weight 0，既不是敷料也不是布。 */
const OVERLAY_HINT = /bandage/i;
/** 现成敷料的名字特征（lib 不可用时的本地副本，与 lib 同口径）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/** 脚 / 手部位的排序：同样是重伤时，手先包（先保住能干活的手）。 */
const PART_RANK = { Hand_L: 1, Hand_R: 2, Foot_L: 3, Foot_R: 4 };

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

function slotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "");
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

/* ── 判据：什么能撕、什么能直接包、什么要先脱 ─────────────────── */

function isUsableDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (OVERLAY_HINT.test(slotOf(item))) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/** lib 的判据优先；取不到时本地按同一口径判一遍（有槽位的衣物都算候选）。 */
function isTearCandidate(item) {
  if (!item) return false;
  if (typeof lib.isTearCandidate === "function") return lib.isTearCandidate(item) === true;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  const slot = slotOf(item);
  if (OVERLAY_HINT.test(slot)) return false;
  if (item.rippable === false) return false;
  if (item.rippable === true || String(item.rippable || "") === "RipClothing") return true;
  if (item.rippableWorn === true || String(item.rippableWorn || "") === "RipClothing") return true;
  if (isUsableDressing(item)) return true;
  return /^clothing$/i.test(String(item.category || "")) && slot !== "";
}

/** 这是不是一块能马上用的布（敷料或布条类物品）。 */
function isRagLike(item) {
  if (!item || item.equipped === true) return false;
  if (OVERLAY_HINT.test(slotOf(item))) return false;
  if (isUsableDressing(item)) return true;
  return RAG_HINT.test(String(item.fullType || "")) || RAG_HINT.test(String(item.name || ""));
}

/**
 * 这件衣物要不要先脱下来才撕得动。
 *   · 绷带贴图（base:bandage 槽位）不碰：那不是衣服，是缠在手上的图；
 *   · 引擎显式 rippableWorn 的直接撕，不用脱（第 20 代「衬衫 (伐木工)」就是这样）；
 *   · 其余 category 为 Clothing 的一律先脱 —— 穿在身上的衣服右键菜单里
 *     没有「撕开衣服」，只有「脱下 / 检查」，旧技能就是在这上面一直点空的。
 */
function needsUnEquip(item) {
  if (!item) return false;
  const slot = slotOf(item);
  if (OVERLAY_HINT.test(slot)) return false;
  if (item.rippableWorn === true || String(item.rippableWorn || "") === "RipClothing") return false;
  if (item.rippable === true || String(item.rippable || "") === "RipClothing") return false;
  if (item.equipped === true) return true;
  return /^clothing$/i.test(String(item.category || ""));
}

/** 撕的先后顺序：没穿在身上的先撕，穿在身上的排后面，内衣最后。 */
function tearOrderOf(item) {
  if (typeof lib.tearOrder === "function") {
    const value = Number(lib.tearOrder(item));
    if (Number.isFinite(value)) return value;
  }
  let score = item && item.equipped === true ? 100 : 0;
  const slot = slotOf(item).toLowerCase();
  if (slot.indexOf("underwear") >= 0) score += 30;
  if (slot.indexOf("belt") >= 0) score += 4;
  if (slot.indexOf("hat") >= 0) score += 2;
  return score;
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

/** 能马上拿来包伤口的敷料件数（撕布验收的计数口径之一）。 */
function dressingCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isUsableDressing(item)) count += 1;
  }
  return count;
}

/** 背包里的布条类物品件数（撕布验收的第二个口径）。 */
function ragCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isRagLike(item)) count += 1;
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

function itemById(raw, itemId) {
  const wanted = Number(itemId);
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === wanted) return item;
  }
  return null;
}

/** 这件东西还在身上的话，equipped 是什么；已经不在了返回 null。 */
function equipFlagOfId(raw, itemId) {
  const item = itemById(raw, itemId);
  if (!item) return null;
  return item.equipped === true;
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

/* ── 伤口：优先级与回读验收的唯一口径 ─────────────────────────── */

/**
 * 这处伤口现在需要包吗。
 * 「还敞着」= bandaged !== true。bandageDirty 故意不参与：
 * 它在未包扎的伤口上也会为 true，拿它当条件会变成永远包不完的空转。
 */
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

/** 越急越先包：局部 health 见底最急，其次是感染，再其次是流血。 */
function urgencyOf(wound) {
  if (!wound) return 0;
  let score = 0;
  const health = Number(wound.health);
  if (Number.isFinite(health) && health <= 0) score += 200;
  else if (Number.isFinite(health) && health <= 10) score += 120;
  if (wound.woundInfected === true || wound.infected === true) score += 40;
  if (wound.bleeding === true || numOf(wound.bleedingTime, 0) > 0) score += 30;
  if (wound.bitten === true) score += 20;
  if (wound.deepWounded === true || wound.deepWound === true) score += 10;
  return score;
}

/** 需要处理的部位，按「先烂脚、再感染、再流血」排好序（去重）。 */
function woundsNeedingCare(raw) {
  const rows = [];
  const seen = {};
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    if (!needsCare(wound)) continue;
    const part = String(wound.part || "");
    if (part === "" || seen[part] === true) continue;
    seen[part] = true;
    rows.push({ part: part, wound: wound, urgency: urgencyOf(wound) });
  }
  rows.sort(function (left, right) {
    if (left.urgency !== right.urgency) return right.urgency - left.urgency;
    const leftRank = PART_RANK[left.part] !== undefined ? PART_RANK[left.part] : 50;
    const rightRank = PART_RANK[right.part] !== undefined ? PART_RANK[right.part] : 50;
    return leftRank - rightRank;
  });
  return rows;
}

function woundByPart(raw, part) {
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    if (String(wound.part || "") === String(part)) return wound;
  }
  return null;
}

/** 给每处待处理伤口留底（判断「真的变了」的基线）。 */
function careBaseline(raw) {
  const rows = [];
  for (const row of woundsNeedingCare(raw)) {
    const wound = row.wound;
    rows.push({
      part: row.part,
      bandaged: wound.bandaged === true,
      bleeding: wound.bleeding === true,
      health: Number(wound.health)
    });
  }
  return rows;
}

/**
 * 回读：这处伤口真的被封住了吗。
 * 只认两种真实变化 —— bandaged 由 false 变 true，或 bleeding 由 true 变 false。
 * 「本来就不流血」不算变化（第 20 代就是这么报假的）。
 */
function isSealed(raw, row) {
  const wound = woundByPart(raw, row.part);
  if (!wound) return false;
  if (row.bandaged !== true && wound.bandaged === true) return true;
  if (row.bleeding === true && wound.bleeding !== true) return true;
  return false;
}

/** 一句话描述一处伤口（写进收尾）。 */
function woundTags(wound) {
  if (!wound) return "未知";
  const tags = [];
  if (wound.woundInfected === true || wound.infected === true) tags.push("已感染");
  if (wound.bleeding === true) tags.push("流血");
  if (wound.scratched === true) tags.push("抓伤");
  if (wound.cut === true) tags.push("割伤");
  if (wound.bitten === true) tags.push("咬伤");
  if (wound.deepWounded === true || wound.deepWound === true) tags.push("深伤口");
  const health = Number(wound.health);
  if (Number.isFinite(health)) tags.push("局部health " + Math.round(health));
  return tags.length === 0 ? "伤口" : tags.join("、");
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
 * （包扎 / 撕布 / 脱衣这类长动作进行中，任何下发身体的意图都会把它顶掉）。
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

function sameFn(left, right) {
  return String(left || "").toLowerCase() === String(right || "").toLowerCase();
}

/**
 * 只读扫描菜单，找出函数名为 wanted 的那一项的真实索引。
 * 每格都是探针（永不匹配的 expectFn），桥在执行前就拒绝并回显真实 fn / label，
 * 所以这一步绝不会有副作用。索引会随菜单变化前移，因此一律现扫、绝不硬编码。
 */
function* findMenuIndex(ctx, target, budget, wanted, maxIndex) {
  for (let index = 1; index <= maxIndex; index += 1) {
    if (!budget.take()) return null;
    const probe = yield ctx.call("interact_invoke", {
      target: target,
      path: [index],
      expectFn: probeToken()
    });
    const info = readProbe(probe);
    if (!info || info.empty) continue;
    if (info.submenu) continue;
    if (!info.resolved) continue;
    if (!sameFn(info.fn, wanted)) continue;
    return { index: index, fn: info.fn, label: info.label };
  }
  return null;
}

function describeCallError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  if (text !== "") return text;
  return "桥拒了这一项";
}

/**
 * 组装「真实索引优先 + 已知索引兜底」的方案表。
 * 兜底那几条一律带 expectFn = 目标函数名：点歪只会被桥拒绝。
 */
function planList(found, fallbackPaths, tries) {
  const plans = [];
  if (found) plans.push({ index: found.index, fn: found.fn, probed: true });
  const limit = Math.max(1, Math.round(Number(tries) || DEFAULT_TRIES));
  const candidates = Array.isArray(fallbackPaths) ? fallbackPaths : [];
  for (const path of candidates.slice(0, limit)) {
    if (found && Number(path[0]) === Number(found.index)) continue;
    plans.push({ index: Number(path[0]), fn: "", probed: false });
  }
  return plans;
}

/* ── 脱衣服：回读 equipped 真的变 false 才去撕 ─────────────────── */

function* unequipAndVerify(ctx, item, options, budget) {
  if (!item) return { ok: false, reason: "没有这件衣物" };
  if (item.equipped !== true) return { ok: true };

  const target = itemTarget(item.id);
  const found = yield* findMenuIndex(ctx, target, budget, UNEQUIP_FN, options.probeMax);
  const plans = planList(found, UNEQUIP_PATHS, options.tries);
  let lastReason = found ? "脱的动作没有被验收" : "右键菜单里没找到「解除装备」这一项";

  for (const plan of plans) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    const result = yield ctx.call("interact_invoke", {
      target: target,
      path: [plan.index],
      expectFn: plan.probed ? plan.fn : UNEQUIP_FN
    });
    const accepted = Boolean(result && result.ok === true);
    const rounds = Math.max(10, options.confirmRounds);
    const done = yield* settle(ctx, rounds, function () {
      return equipFlagOfId(ctx.raw() || {}, item.id) === false;
    });
    if (done === true) return { ok: true };
    lastReason = accepted
      ? "桥接了脱衣服的动作，但回读 equipped 还是 true"
      : describeCallError(result);
  }
  return { ok: false, reason: lastReason };
}

/* ── 撕布：动手之前留底，动手之后回读验收 ─────────────────────── */

/**
 * 撕布验收（第 21 代）：撕完之后必须满足其一，
 *   · 背包里多出布条类物品（RippedSheets / Rag / Bandage 件数变多）；
 *   · 新出现了能直接用的敷料（敷料件数变多）；
 *   · 那件衣服从背包里消失（整件撕没了）。
 * 全都不成立就是失败 —— 菜单被接了不等于撕下来了。
 */
function tearResult(raw, before) {
  const rags = ragCount(raw);
  const dressings = dressingCount(raw);
  const gone = before.id > 0 && !hasItemId(raw, before.id);
  const gained = Math.max(0, rags - before.rags);
  const extra = Math.max(0, dressings - before.dressings);
  const ok = gone || gained > 0 || extra > 0;
  return { ok: ok, gained: ok ? (gained + extra) : 0 };
}

/**
 * 撕一件衣服，并回读验收。返回 { ok, gained, reason }。
 * 顺序：探针找到「撕开衣服」→ 点它 → 回读背包；扫不到就按已知函数名逐条试，每试一次回读一次。
 */
function* tearAndVerify(ctx, item, options, budget) {
  const baselineRaw = ctx.raw() || {};
  const before = {
    id: Number((item && item.id) || 0),
    fullType: String((item && item.fullType) || ""),
    rags: ragCount(baselineRaw),
    dressings: dressingCount(baselineRaw)
  };
  const target = itemTarget(item.id);
  const found = yield* findMenuIndex(ctx, target, budget, TEAR_FN, options.probeMax);
  const plans = planList(found, TEAR_PATHS, options.tries);
  let lastReason = found ? "撕的动作没有被验收" : "右键菜单里没找到「撕开衣服」这一项";

  for (const plan of plans) {
    if (!budget.take()) return { ok: false, gained: 0, reason: "步数用完了" };
    const result = yield ctx.call("interact_invoke", {
      target: target,
      path: [plan.index],
      expectFn: plan.probed ? plan.fn : TEAR_FN
    });
    const accepted = Boolean(result && result.ok === true);
    const rounds = Math.max(12, options.confirmRounds);
    let outcome = { ok: false, gained: 0 };
    const done = yield* settle(ctx, rounds, function () {
      const info = tearResult(ctx.raw() || {}, before);
      if (info.ok) outcome = info;
      return info.ok;
    });
    if (done === true && outcome.ok) {
      return { ok: true, gained: outcome.gained > 0 ? outcome.gained : 1, reason: "" };
    }
    lastReason = accepted
      ? "桥接了撕的动作，但回读没有多出布条、衣服也还在"
      : describeCallError(result);
  }
  return { ok: false, gained: 0, reason: lastReason };
}

/* ── 包伤口：包完必须回读 state.injuries，没变化就是没包上 ──────── */

/**
 * 下一次 bandage 原语，并回读验收。返回
 *   { ok, sealed:[部位…], counted, consumed, reason }
 * counted 是这一轮真正确认被封住的部位数（可以不只一处 —— 桥一次会包好几处）。
 * consumed 表示布条确实被消耗了；它用来分清「没布条」和「包了但没生效」。
 */
function* bandageRound(ctx, options, budget) {
  const beforeRaw = ctx.raw() || {};
  const rows = careBaseline(beforeRaw);
  if (rows.length === 0) return { ok: true, sealed: [], counted: 0, consumed: false, reason: "" };

  const beforeDressings = dressingCount(beforeRaw);
  const beforeRags = ragCount(beforeRaw);

  if (!budget.take()) {
    return { ok: false, sealed: [], counted: 0, consumed: false, reason: "步数用完了" };
  }
  const result = yield ctx.call("bandage", { emergency: true });
  const data = (result && result.data) || {};
  const lacking = listOf(data.untreatedForLackOfBandages).map(function (part) {
    return String(part);
  });

  const sealed = [];
  const rounds = Math.max(12, options.confirmRounds);
  yield* settle(ctx, rounds, function () {
    const rawNow = ctx.raw() || {};
    for (const row of rows) {
      if (sealed.indexOf(row.part) >= 0) continue;
      if (isSealed(rawNow, row)) sealed.push(row.part);
    }
    return sealed.length >= rows.length;
  });

  const afterRaw = ctx.raw() || {};
  const consumed = dressingCount(afterRaw) < beforeDressings || ragCount(afterRaw) < beforeRags;

  if (sealed.length > 0) {
    return {
      ok: true,
      sealed: sealed,
      counted: sealed.length,
      consumed: consumed,
      reason: ""
    };
  }

  let reason;
  if (lacking.length > 0 && !consumed) {
    reason = "手上没有可用布条（bandage 回 untreatedForLackOfBandages：" + lacking.join("、") + "）";
  } else if (!result || result.ok !== true) {
    reason = describeCallError(result);
  } else if (consumed) {
    reason = "布条被用掉了，但回读 state.injuries 里伤口一点没变";
  } else {
    reason = "包的动作被接了，但回读伤口和布条都一点没变";
  }
  return { ok: false, sealed: [], counted: 0, consumed: consumed, lacking: lacking, reason: reason };
}

/* ── 候选：背上 / 身上 / 附近容器里的布源 ─────────────────────── */

/**
 * 背包里所有可以试着撕的衣物，按 tearOrder 排好：
 * 没穿在身上的先撕（袜带、防汗带、多余的皮带），穿在身上的排后面，内衣最后。
 */
function carriedCandidates(raw) {
  const rows = [];
  for (const item of carriedList(raw)) {
    if (!isTearCandidate(item)) continue;
    // 现成敷料先拿去包，不用撕。
    if (isUsableDressing(item) && !needsUnEquip(item)) continue;
    rows.push({ item: item, order: tearOrderOf(item) });
  }
  rows.sort(function (left, right) {
    if (left.order !== right.order) return left.order - right.order;
    return Number(left.item.id || 0) - Number(right.item.id || 0);
  });
  return rows.slice(0, POOL_CAP);
}

/** 半径内装着「现成敷料」或「能撕的衣物」的容器物品，敷料优先、近的优先。 */
function containerPool(raw, radius) {
  const rows = [];
  for (const box of boxList(raw)) {
    if (!box) continue;
    const distance = numOf(box.distance, Infinity);
    if (distance > radius) continue;
    for (const item of listOf(box.items)) {
      const dressing = isUsableDressing(item);
      const cloth = !dressing && isTearCandidate(item);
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
      if (isUsableDressing(item) || isTearCandidate(item)) hits += 1;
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
    const landed = yield* settle(ctx, options.confirmRounds, function () {
      return landedInPack(ctx.raw() || {}, plan);
    });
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
  const sealedParts = [];
  const triedIds = {};
  let tornCount = 0;
  let ragsGained = 0;
  let lastReason = "";

  const openNow = function () {
    return woundsNeedingCare(ctx.raw() || {});
  };

  const startingWounds = openNow();
  if (startingWounds.length === 0) return ctx.done("没有敞着的伤口，不用找布");

  const startRaw = ctx.raw() || {};
  const startRags = ragCount(startRaw);
  yield ctx.emit(
    "伤口 " + startingWounds.length + " 处要包：" + startingWounds.map(function (row) {
      return row.part;
    }).join("、"),
    "warn"
  );

  // 一轮包扎：把「真的包住了哪几处」记进总账，失败原因也留下。
  const doBandage = function* () {
    const wrapped = yield* bandageRound(ctx, options, budget);
    if (wrapped.counted > 0) {
      for (const part of wrapped.sealed) {
        if (sealedParts.indexOf(part) < 0) sealedParts.push(part);
      }
      yield ctx.emit("包上了 " + wrapped.sealed.join("、"), "gain");
    } else if (wrapped.reason !== "") {
      lastReason = wrapped.reason;
    }
    return wrapped;
  };

  // 0) 包里已经有现成敷料：先直接包，别绕。
  if (dressingCount(startRaw) > 0) {
    yield* doBandage();
    if (openNow().length === 0) {
      return ctx.done(
        "用包里的现成敷料包上了 " + sealedParts.join("、") + "（回读 state.injuries 确认）"
      );
    }
  }

  // 1) 遍历背包，找出所有能试着撕的衣物：先脱、再撕、撕完回读、立刻包、再回读。
  while (openNow().length > 0 && budget.left() > 0) {
    if (tornCount >= options.maxTakes) break;
    if (bittenNow(ctx.raw() || {})) {
      yield ctx.emit("僵尸贴到身上了，撕布先停", "warn");
      break; // 1.2 米内才停；再远就照常撕
    }

    const freshRaw = ctx.raw() || {};
    let pick = null;
    for (const row of carriedCandidates(freshRaw)) {
      const id = Number(row.item.id || 0);
      if (id > 0 && triedIds[id] === true) continue;
      pick = row.item;
      break;
    }
    if (!pick) {
      notes.push("背包里已经没有还没试过的可撕衣物");
      break;
    }
    const pickId = Number(pick.id || 0);
    if (pickId > 0) triedIds[pickId] = true;
    const name = nameOf(pick);
    const where = pick.equipped === true ? "身上的 " : "包里的 ";

    // 穿在身上的衣物：先把「脱下」这一步做完并回读，再去撕。
    if (needsUnEquip(pick)) {
      const off = yield* unequipAndVerify(ctx, pick, options, budget);
      if (!off.ok) {
        notes.push("脱不下" + where + name + "（" + off.reason + "）");
        yield ctx.emit("脱不下 " + name, "warn");
        continue;
      }
      yield ctx.emit("脱下 " + name, "act");
    }

    const torn = yield* tearAndVerify(ctx, pick, options, budget);
    if (!torn.ok) {
      notes.push("撕不动" + where + name + "（" + torn.reason + "）");
      yield ctx.emit("撕不开 " + name, "warn");
      continue;
    }
    tornCount += 1;
    ragsGained += torn.gained;
    yield ctx.emit("撕成布条 " + name, "gain");

    yield* doBandage();
  }

  // 2) 背包里弄不到：走到 12 格内有布或敷料的容器去。
  //    顺序是硬要求：先过去 → 搬进背包 → 回读确认在手上 → 才撕。
  if (openNow().length > 0) {
    for (const entry of containerPool(ctx.raw() || {}, radius)) {
      if (openNow().length === 0) break;
      if (tornCount >= options.maxTakes || budget.left() <= 0) break;
      if (bittenNow(ctx.raw() || {})) {
        yield ctx.emit("僵尸贴到身上了，先不翻箱", "warn");
        break;
      }
      const boxName = nameOf(entry.item);
      const taken = yield* takeFromBox(ctx, entry, options, budget);
      if (!taken || taken.ok !== true) {
        notes.push("没拿进包 " + boxName + "（" + String((taken && taken.reason) || "未知") + "）");
        yield ctx.emit("没拿进包 " + boxName, "warn");
        continue;
      }
      yield ctx.emit("拿了 " + boxName, "gain");

      if (isUsableDressing(entry.item)) {
        yield* doBandage();
        continue;
      }

      const inHand = itemById(ctx.raw() || {}, entry.item.id);
      if (!inHand || !isTearCandidate(inHand)) {
        notes.push("拿到手的 " + boxName + " 撕不成布");
        continue;
      }
      const torn = yield* tearAndVerify(ctx, inHand, options, budget);
      if (!torn.ok) {
        notes.push("撕不动 " + boxName + "（" + torn.reason + "）");
        yield ctx.emit("撕不开 " + boxName, "warn");
        continue;
      }
      tornCount += 1;
      ragsGained += torn.gained;
      yield ctx.emit("撕成布条 " + boxName, "gain");

      yield* doBandage();
    }
  }

  // 3) 收尾：一个字都不许假装。
  const rawNow = ctx.raw() || {};
  const remaining = openNow();
  const ragNow = ragCount(rawNow);
  const gainedTotal = Math.max(ragsGained, ragsGained + Math.max(0, ragNow - startRags));

  const bits = [];
  bits.push("撕了 " + tornCount + " 件衣物，得到 " + gainedTotal + " 条布");
  if (sealedParts.length > 0) {
    bits.push(
      "包上了 " + sealedParts.length + " 处（" + sealedParts.join("、") + "，回读 state.injuries 确认）"
    );
  } else {
    bits.push("一处也没包上");
  }

  if (remaining.length > 0) {
    const left = remaining.map(function (row) {
      return row.part + "（" + woundTags(woundByPart(rawNow, row.part)) + "）";
    });
    let why = lastReason;
    if (why === "" && notes.length > 0) why = notes[notes.length - 1];
    if (why === "") why = "试过的衣物都撕不出布条";
    bits.push("剩下 " + remaining.length + " 处包不上：" + left.join("、") + "，原因是 " + why);
  } else {
    bits.push("敞着的部位全部包上了，收工");
  }

  if (notes.length > 0) bits.push("过程：" + notes.join("；"));
  bits.push(outlookText(rawNow, radius));
  if (budget.left() <= 0) bits.push("九十步用完了，先停在这里");

  return ctx.done(bits.join("；"));
}
