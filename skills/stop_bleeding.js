/**
 * 止血自备：身上只有衣物和抹布、没有成品绷带时，自己把「撕衣 → 包扎」这条链走完。
 *
 * ── 为什么需要这个技能 ───────────────────────────────────────────
 * 现场：左前臂被咬伤（bitten / infected / woundInfected）并持续流血，
 * health 从 100% 掉到 91.8%，pain 30；而 bandage{emergency:true} 只回
 *   {"ok":true,"queued":[],"untreatedForLackOfBandages":["ForeArm_L"]}
 * —— 也就是说 bandage 原语不认 Base.DishCloth（抹布），只认成品绷带。
 * 手上真正还剩的布，是身上那几件标着 rippableWorn:"RipClothing" 的衣物
 * 和包里一块抹布：必须先用右键菜单把它们撕成 RippedSheets / Bandage，
 * bandage 才认。这个技能就是把这条链自己走完，不再空手收队。
 *
 * ── 这一版钉死的次序 ────────────────────────────────────────────
 *   一、先直接下一次 bandage：有成品绷带就当场解决，不折腾衣服。
 *   二、bandage 回 untreatedForLackOfBandages 非空 → 说明还没有可用敷料：
 *      挑一件可撕衣物 →（穿在身上的先探到 onUnEquip 脱下来）→ 探针找
 *      ISInventoryPaneContextMenu.OnNewCraft 撕开 → 回读背包确认布条真的多了
 *      → 再下一次 bandage。一圈一圈来，直到伤口全包住、或没有可撕的东西。
 *   三、全程最多撕 MAX_TEARS_CAP = 6 件；每一圈开头先 yield 让出一帧，
 *      同一帧绝不会转第二圈（保险丝，第 23 代的教训）。
 *
 * ── 挑哪件先撕 ──────────────────────────────────────────────────
 *   梯队一（引擎亲口说的，本世代实测字段）：
 *     Base.BoobTube          equipped=true, rippableWorn:"RipClothing"
 *     Base.Shorts_LongDenim  equipped=true, rippableWorn:"RipClothing"
 *     Base.Sheet（窗帘布）    rippable:"RipSheets"
 *     —— item.rippable / item.rippableWorn 是 true 或以 Rip 开头的字符串。
 *   梯队二（名字兜底，只在一件引擎标记的都没有时才用）：lib.isTearableCloth
 *     的棉布白名单，本地再挡一层袜 / 鞋 / 皮带 / 手套 / 皮革 / 已撕下来的布条。
 *     第 18 / 21 / 22 代已经用命证明「看着像衣服」不等于菜单里有撕开项：
 *     现场 Base.Socks_Ankle 压根没有 rippable 字段，长袜也从来没有撕开项。
 *   两档都不收的：槽位是 base:bandage 的绷带贴图（那是贴在身上的图，撕不了）。
 *   顺序按 lib.tearOrder：包里的先撕，穿在身上的排后面，内衣最后。
 *
 * ── 验收只认回读 ────────────────────────────────────────────────
 *   · 撕成功 = 那件衣服的 id 从背包消失，或者背包里布条类（RippedSheets / Rag /
 *     Bandage / 布条 / 碎布）件数变多。菜单被接了**不等于**撕下来了。
 *   · 包成功 = state.injuries 里该部位 bandaged === true，只认这一条。
 *   · bandage 回执：queued 是「已经排上队要包的部位」，要等动作落地再回读；一个
 *     都没包上、untreatedForLackOfBandages 空，说明这处伤不需要敷料（比如抓伤），
 *     那就别为了它白撕衣服。
 *
 * ── 收尾必须如实 ────────────────────────────────────────────────
 *   撕了哪几件（各得几条布）、包住了哪些部位、还剩几处没包、
 *   以及**是不是因为没布可撕才失败**。interact_invoke 这条路走不通时
 *   （菜单里全都没有撕开项）也要直说「没有可用绷带、还缺什么」，绝不假装包好了。
 */

export const SKILL_META = {
  name: "stop_bleeding",
  description:
    "Stop bleeding with home-made dressings when the pack holds no ready bandage: run bandage once, "
    + "and while it answers untreatedForLackOfBandages tear another rippable garment (engine marked "
    + "rippable / rippableWorn first, cotton whitelist as fallback; probe menu slots read-only and click "
    + "only fn ISInventoryPaneContextMenu.OnNewCraft, unequip worn garments via onUnEquip first), "
    + "verify every tear by re-reading the pack for extra RippedSheets, then bandage again. At most 6 "
    + "garments are torn, each round yields a frame first, and the closing line states which parts were "
    + "wrapped, which garments were ripped, how many wounds are still open, and whether the failure was "
    + "simply having nothing left to tear.",
  params: {
    maxTears: "how many garments may actually be torn (hard cap 6, default 6)",
    probeMax: "how many menu slots to probe read-only per garment (floor 8, default 8)",
    confirmRounds: "rounds to wait for a tear / bandage to land (default 12)",
    biteRange: "stop tearing when the nearest zombie is closer than this, in metres (default 1.2)"
  }
};

/** 「撕开衣服」与「解除装备」的菜单函数名是稳定的，索引不是。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
/** 探针用的永不匹配值（桥会执行前拒绝并回显该项真实的 fn / label）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";
/** 现场实测索引会漂到 5 以后（皮带 path[5] 是子菜单头），所以至少扫满 8 格。 */
const PROBE_FLOOR = 8;

/** 步数封顶：一圈 = 探针若干 + 撕一次 + 包一次，200 步足够，撞上限就报账。 */
const MAX_STEPS = 200;
/** 真的撕下来的件数硬上限（对外的承诺就是「最多撕 6 件」）。 */
const MAX_TEARS_CAP = 6;
/** 失败尝试的件数上限：一件件试过去，试到这么多就收手，绝不无休止地挑同一件。 */
const MAX_ATTEMPTS = 10;
/** 真的在咬的距离（米）：比这还近就别低头撕布了。 */
const BITE_RANGE = 1.2;
/** 收尾时值得提一句的僵尸距离（米）。 */
const NEAR_ZOMBIE = 6;

/** 布条类物品的判据：撕成功必须看见它们变多。 */
const RAG_HINT = /ripped_?sheets?|(^|[._\s])rags?([._\s]|$)|bandage|布条|碎布|绷带/i;
/** 绷带贴图：缠在身上、weight 0，既不是敷料也不是布。 */
const OVERLAY_HINT = /bandage/i;
/** 名字兜底档（梯队二）的硬拒绝：这些「看着像布」的东西菜单里没有撕开项。 */
const GUESS_REJECT =
  /sock|tights|stocking|nylon|袜|shoe|boot|sneaker|sandal|slipper|鞋|靴|glove|mitten|手套|\bbelt\b|garter|皮带|袜带|吊带|\bhat\b|\bcap\b|helmet|帽|头盔|mask|口罩|leather|皮革|rain|雨衣|wound|伤口|ripped_?sheets|布条|碎布/i;
/** 手 / 脚部位的排序：同样是重伤时，手先包（先保住能干活的双手）。 */
const PART_RANK = { Hand_L: 1, Hand_R: 2, Foot_L: 3, Foot_R: 4 };

/* ── 列表 / 数值小工具 ───────────────────────────────────────── */

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOf(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "衣物");
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

function slotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "");
}

/** 绷带贴图（base:bandage 槽位）：撕不了，永远不会进候选。 */
function isOverlay(item) {
  return OVERLAY_HINT.test(slotOf(item));
}

/** 候选的去重键：永远返回非空串，不留「记不上、反复挑同一件」的缝。 */
function candidateKeyOf(item) {
  if (!item) return "anon";
  const id = Number(item.id);
  if (Number.isFinite(id) && id > 0) return "id:" + id;
  const text = String(item.fullType || "") + "|" + String(item.name || "");
  if (text !== "|") return "ft:" + text;
  return "anon";
}

/* ── 快照读取：背包 / 伤口 / 僵尸 ─────────────────────────────── */

function carriedList(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function woundsOf(raw) {
  return listOf(((raw || {}).state || {}).injuries);
}

function itemById(raw, itemId) {
  const wanted = Number(itemId);
  if (!Number.isFinite(wanted) || wanted <= 0) return null;
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === wanted) return item;
  }
  return null;
}

function itemByName(raw, fullType) {
  const wanted = String(fullType || "");
  if (wanted === "") return null;
  for (const item of carriedList(raw)) {
    if (String((item && item.fullType) || "") === wanted) return item;
  }
  return null;
}

/** 背包里能不能现在拿来包伤口（唯一口径在 lib.isDressingItem）。 */
function isDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (isOverlay(item)) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  return RAG_HINT.test(textOf(item));
}

function dressingCount(raw) {
  if (typeof lib.carriedDressingCount === "function") return Number(lib.carriedDressingCount(raw)) || 0;
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isDressing(item)) count += 1;
  }
  return count;
}

/** 布条类物品件数（撕布验收的计数口径）。 */
function ragCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (!item) continue;
    if (item.equipped === true) continue;
    if (isOverlay(item)) continue;
    if (RAG_HINT.test(String(item.fullType || ""))) {
      count += 1;
      continue;
    }
    if (RAG_HINT.test(String(item.name || ""))) count += 1;
  }
  return count;
}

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

/* ── 伤口：需要处理的口径与优先级 ─────────────────────────────── */

/**
 * 这处伤口现在需要包吗。
 * 「还敞着」= bandaged !== true。bandageDirty 故意不参与：它在未包扎的伤口上
 * 也会为 true，拿它当条件会变成永远包不完的空转（第 24 代的账）。
 */
function needsCare(wound) {
  if (!wound) return false;
  if (wound.bandaged === true) return false;
  if (wound.bleeding === true) return true;
  if (numOf(wound.bleedingTime, 0) > 0) return true;
  if (wound.bitten === true) return true;
  if (wound.deepWounded === true || wound.deepWound === true) return true;
  if (wound.cut === true) return true;
  if (wound.scratched === true) return true;
  if (wound.woundInfected === true || wound.infected === true) return true;
  return false;
}

/** 越急越先包：局部 health 见底最急，其次感染，再其次流血 / 咬伤。 */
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

/** 还敞着的伤口，按「先急、手先于脚」排好（部位去重）。 */
function openWounds(raw) {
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

/** 包上与否**只认** state.injuries 里 bandaged === true。 */
function isBandagedNow(raw, part) {
  const wound = woundByPart(raw, part);
  return Boolean(wound && wound.bandaged === true);
}

function woundTags(wound) {
  if (!wound) return "未知";
  const tags = [];
  if (wound.woundInfected === true || wound.infected === true) tags.push("已感染");
  if (wound.bleeding === true) tags.push("流血");
  if (wound.bitten === true) tags.push("咬伤");
  if (wound.cut === true) tags.push("割伤");
  if (wound.scratched === true) tags.push("抓伤");
  if (wound.deepWounded === true || wound.deepWound === true) tags.push("深伤口");
  if (wound.bandaged !== true) tags.push("仍未包扎");
  const health = Number(wound.health);
  if (Number.isFinite(health)) tags.push("局部health " + Math.round(health));
  return tags.length === 0 ? "伤口" : tags.join("、");
}

/* ── 候选：先认引擎标记，再退回棉布白名单 ─────────────────────── */

/** 引擎亲口说的可撕：rippable / rippableWorn 是 true，或以 Rip 开头的字符串。 */
function engineRippable(item) {
  if (!item) return false;
  const worn = item.rippableWorn;
  if (worn === true) return true;
  if (typeof worn === "string" && /^rip/i.test(worn)) return true;
  const rip = item.rippable;
  if (rip === true) return true;
  if (typeof rip === "string" && /^rip/i.test(rip)) return true;
  return false;
}

/** 梯队二：名字 / 白名单兜底（只在没有任何引擎标记时才用）。 */
function guessTearable(item) {
  if (!item) return false;
  if (isOverlay(item)) return false;
  if (GUESS_REJECT.test(textOf(item))) return false;
  if (typeof lib.isTearableCloth === "function") return lib.isTearableCloth(item) === true;
  if (isDressing(item)) return true;
  const slot = slotOf(item);
  return slot !== "" && /^clothing$/i.test(String(item.category || ""));
}

function tearOrderOf(item) {
  if (typeof lib.tearOrder === "function") {
    const value = Number(lib.tearOrder(item));
    if (Number.isFinite(value)) return value;
  }
  let score = item && item.equipped === true ? 100 : 0;
  const slot = slotOf(item).toLowerCase();
  if (slot.indexOf("underwear") >= 0) score += 30;
  if (slot.indexOf("belt") >= 0) score += 4;
  return score;
}

function candidateRow(item) {
  return {
    key: candidateKeyOf(item),
    id: Number(item && item.id),
    name: nameOf(item),
    fullType: String((item && item.fullType) || ""),
    equipped: Boolean(item && item.equipped === true),
    dressing: isDressing(item),
    order: tearOrderOf(item),
    item: item
  };
}

function byTearOrder(left, right) {
  if (left.order !== right.order) return left.order - right.order;
  return Number(left.id || 0) - Number(right.id || 0);
}

/**
 * 下一件该撕什么（唯一挑法）。返回 null 表示「身上没有可撕的东西了」。
 * 引擎标记的永远排在名字兜底前面；同一档里包里的先撕、身上穿着的排后面。
 */
function nextCandidate(raw, tried) {
  const marked = [];
  const guessed = [];
  for (const item of carriedList(raw)) {
    if (!item) continue;
    if (isOverlay(item)) continue;
    const key = candidateKeyOf(item);
    if (tried && tried.has(key)) continue;
    if (engineRippable(item)) {
      marked.push(candidateRow(item));
      continue;
    }
    if (guessTearable(item)) guessed.push(candidateRow(item));
  }
  marked.sort(byTearOrder);
  // 兜底档里现成敷料（抹布这类）先试 —— bandage 不认它们时，撕开就是布条。
  guessed.sort(function (left, right) {
    if (left.dressing !== right.dressing) return left.dressing ? -1 : 1;
    return byTearOrder(left, right);
  });
  const pool = marked.concat(guessed);
  return pool.length > 0 ? pool[0] : null;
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
 * 静默推进若干回合，直到 condition() 为真。只打浮字、绝不碰身体 ——
 * 包扎 / 撕布这类长动作进行中，任何下发身体的意图都会把它顶掉（lib/wait 的账）。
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

function describeCallError(result) {
  if (!result) return "桥没有回执";
  if (typeof lib.resultText === "function") {
    const text = String(lib.resultText(result) || "").trim();
    if (text !== "") return text;
  }
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  return text !== "" ? text : "桥拒了这一项";
}

/* ── 菜单：探针只读扫描 + 只点 fn 完全匹配的那一项 ───────────── */

function probeToken() {
  if (typeof lib.menuProbeMismatch === "string" && lib.menuProbeMismatch !== "") return lib.menuProbeMismatch;
  return PROBE_FALLBACK;
}

function itemTarget(itemId) {
  if (typeof lib.menuItemTarget === "function") return lib.menuItemTarget(itemId);
  return { kind: "item", itemId: itemId };
}

function readProbe(result) {
  if (typeof lib.menuReadProbe === "function") {
    const info = lib.menuReadProbe(result);
    if (info && typeof info === "object") {
      return {
        fn: String(info.fn || ""),
        label: String(info.label || ""),
        empty: info.empty === true,
        submenu: info.submenu === true,
        resolved: info.resolved === true
      };
    }
  }
  const data = (result && result.data) || {};
  const text = String((result && result.error) || "") + " " + String(data.message || "")
    + " " + String(data.fn || "") + " " + String(data.label || "");
  const hay = text.toLowerCase();
  return {
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    empty: hay.indexOf("no option at path") >= 0,
    submenu: hay.indexOf("submenu header") >= 0,
    resolved: hay.indexOf("no option") < 0 && hay.indexOf("submenu header") < 0 && text.trim() !== ""
  };
}

function sameFn(left, right) {
  return String(left || "").toLowerCase() === String(right || "").toLowerCase();
}

/**
 * 只读扫描 [1..maxIndex]，返回函数名**完全等于** wanted 的那一项的真实索引。
 * 每一格都是探针（永不匹配的 expectFn），桥在执行前就拒绝并回显真实 fn / label，
 * 所以这一步绝不会有副作用；别的 fn 一律跳过，不猜索引。
 */
function* findMenuIndex(ctx, target, budget, wanted, maxIndex) {
  const limit = Math.max(1, Math.round(Number(maxIndex) || PROBE_FLOOR));
  for (let index = 1; index <= limit; index += 1) {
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

/* ── 脱衣服：探针找到 onUnEquip 才脱，回读 equipped === false ──── */

function equipFlagOfId(raw, itemId) {
  const item = itemById(raw, itemId);
  if (!item) return null;
  return item.equipped === true;
}

function* unequipAndVerify(ctx, item, options, budget) {
  if (!item) return { ok: false, reason: "没有这件衣物" };
  if (item.equipped !== true) return { ok: true, alreadyOff: true };

  const target = itemTarget(item.id);
  const found = yield* findMenuIndex(ctx, target, budget, UNEQUIP_FN, options.probeMax);
  if (!found) {
    return { ok: false, reason: "菜单 [1.." + options.probeMax + "] 里没有「解除装备」这一项" };
  }
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: [found.index],
    expectFn: found.fn
  });
  const rounds = Math.max(10, options.confirmRounds);
  const done = yield* settle(ctx, rounds, function () {
    return equipFlagOfId(ctx.raw() || {}, item.id) === false;
  });
  if (done === true) return { ok: true };
  if (!result || result.ok !== true) return { ok: false, reason: describeCallError(result) };
  return { ok: false, reason: "桥接了脱衣服的动作，但回读 equipped 还是 true" };
}

/* ── 撕一件：动手前留底，动完回读验收 ─────────────────────────── */

/**
 * 撕一件衣服，并回读验收。返回 { ok, gained, noOption, reason }。
 * noOption === true 表示「这件菜单里根本没有撕开项」—— 调用方必须把它记成
 * 「这件不能撕」，不是失败重试。
 */
function* tearOne(ctx, row, options, budget) {
  const baseRaw = ctx.raw() || {};
  const before = {
    id: Number(row.id || 0),
    rag: ragCount(baseRaw),
    dressing: dressingCount(baseRaw),
    carried: carriedList(baseRaw).length
  };
  let item = (before.id > 0 ? itemById(baseRaw, before.id) : null) || itemByName(baseRaw, row.fullType);
  if (!item) return { ok: false, reason: "这件东西已经不在背包/身上了" };

  // 一、先直接找「撕开衣服」（穿在身上的 rippableWorn 通常也有这一项）。
  let target = itemTarget(item.id);
  let found = yield* findMenuIndex(ctx, target, budget, TEAR_FN, options.probeMax);

  // 二、没有的话，穿在身上的先脱下来再找一次。
  if (!found && item.equipped === true) {
    const off = yield* unequipAndVerify(ctx, item, options, budget);
    if (!off.ok) return { ok: false, reason: off.reason };
    yield ctx.emit("脱下 " + nameOf(item), "act");
    const offRaw = ctx.raw() || {};
    item = itemById(offRaw, before.id) || itemByName(offRaw, row.fullType) || item;
    target = itemTarget(item.id);
    found = yield* findMenuIndex(ctx, target, budget, TEAR_FN, options.probeMax);
  }
  if (!found) {
    return {
      ok: false,
      noOption: true,
      reason: "菜单 [1.." + options.probeMax + "] 里没有「撕开衣服」，这件撕不出布"
    };
  }

  // 三、按探到的真实索引正式点一次。
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: [found.index],
    expectFn: found.fn
  });
  if (!result || result.ok !== true) {
    return { ok: false, reason: describeCallError(result) };
  }

  // 四、回读背包：衣服真的没了、或者布条真的变多了，才算撕下来了。
  let gained = 0;
  let landed = false;
  const rounds = Math.max(12, options.confirmRounds);
  yield* settle(ctx, rounds, function () {
    const rawNow = ctx.raw() || {};
    const gone = before.id > 0 && !itemById(rawNow, before.id);
    const ragGain = Math.max(0, ragCount(rawNow) - before.rag);
    const dressGain = Math.max(0, dressingCount(rawNow) - before.dressing);
    const moreItems = carriedList(rawNow).length > before.carried;
    if (gone || ragGain > 0 || dressGain > 0) {
      landed = true;
      gained = Math.max(1, ragGain + dressGain);
      return true;
    }
    // 衣服还在、布条也没多，但背包件数变多了（撕成的一块块布还没被认成布条）。
    if (moreItems) {
      landed = true;
      gained = Math.max(1, carriedList(rawNow).length - before.carried);
      return true;
    }
    return false;
  });
  if (!landed) {
    return { ok: false, reason: "桥接了撕的动作，但回读背包没多出布条、衣服也还在" };
  }
  return { ok: true, gained: gained };
}

/* ── 包伤口：包完必须回读 state.injuries 里 bandaged === true ───── */

function partLabels(value) {
  const out = [];
  for (const row of listOf(value)) {
    const text = typeof row === "string" ? row : String((row && (row.part || row.name)) || "");
    if (text === "") continue;
    if (out.indexOf(text) >= 0) continue;
    out.push(text);
  }
  return out;
}

/**
 * 下一次 bandage 原语并回读验收。返回
 *   { ok, queued, untreated, sealed, skipped, reason }
 *   · queued    —— 已经排上队要包的部位（等动作落地后回读确认）；
 *   · untreated —— 想包但没有可用敷料的部位（**这就是继续撕布的理由**）；
 *   · sealed    —— 回读里真的变成 bandaged === true 的部位。
 */
function* bandagePass(ctx, options, budget) {
  const beforeRaw = ctx.raw() || {};
  const rows = openWounds(beforeRaw);
  if (rows.length === 0) {
    return { ok: true, queued: [], untreated: [], sealed: [], skipped: true, reason: "" };
  }
  if (!budget.take()) {
    return { ok: false, queued: [], untreated: [], sealed: [], reason: "步数用完了" };
  }
  const result = yield ctx.call("bandage", { emergency: true });
  const data = (result && result.data) || {};
  const queued = partLabels(data.queued);
  const untreated = partLabels(data.untreatedForLackOfBandages);

  const sealed = [];
  if (queued.length > 0) {
    const rounds = Math.max(12, options.confirmRounds);
    yield* settle(ctx, rounds, function () {
      const rawNow = ctx.raw() || {};
      for (const part of queued) {
        if (sealed.indexOf(part) >= 0) continue;
        if (isBandagedNow(rawNow, part)) sealed.push(part);
      }
      return sealed.length >= queued.length;
    });
  }

  let reason = "";
  if (!result || result.ok !== true) {
    reason = describeCallError(result);
  } else if (queued.length > 0 && sealed.length === 0) {
    reason = "桥接了包扎（queued " + queued.join("、") + "），但回读 state.injuries 里 bandaged 还是 false";
  } else if (queued.length === 0 && untreated.length === 0) {
    reason = "bandage 回执既没排队、也没报缺敷料：剩下这处伤不需要敷料（比如抓伤），不为它撕衣服";
  }
  return {
    ok: sealed.length > 0,
    queued: queued,
    untreated: untreated,
    sealed: sealed,
    reason: reason
  };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const optionsIn = params || {};
  const askedTears = Number(optionsIn.maxTears);
  const options = {
    maxTears: Number.isFinite(askedTears) && askedTears > 0
      ? Math.min(MAX_TEARS_CAP, Math.round(askedTears))
      : MAX_TEARS_CAP,
    probeMax: Math.max(PROBE_FLOOR, Math.round(Number(optionsIn.probeMax) || PROBE_FLOOR)),
    confirmRounds: Math.max(2, Math.round(Number(optionsIn.confirmRounds) || 12)),
    biteRange: Number.isFinite(Number(optionsIn.biteRange)) ? Number(optionsIn.biteRange) : BITE_RANGE
  };
  const budget = makeBudget();
  const notes = [];
  const torn = [];
  const sealedAll = [];
  const noOptionNames = [];
  const tried = new Set();
  let attempts = 0;
  let tears = 0;
  let bandageCalls = 0;
  let lastUntreated = [];
  let lastReason = "";
  let noCloth = false;
  let retreatNote = "";

  const startRaw = ctx.raw() || {};
  const startOpen = openWounds(startRaw);
  if (startOpen.length === 0) return ctx.done("身上没有要处理的伤口，不用撕布");

  yield ctx.emit(
    "止血：敞着 " + startOpen.map(function (row) { return row.part; }).join("、")
    + "，先看有没有现成绷带",
    "warn"
  );

  // 把一轮 bandage 的账并进总账（唯一入口，别处不许直接改这些变量）。
  const absorb = function (pass) {
    bandageCalls += 1;
    if (pass && pass.sealed) {
      for (const part of pass.sealed) {
        if (sealedAll.indexOf(part) < 0) sealedAll.push(part);
      }
      if (pass.sealed.length > 0) notes.push("包上了 " + pass.sealed.join("、"));
    }
    if (pass) {
      lastUntreated = pass.untreated || [];
      if (pass.reason) lastReason = pass.reason;
    }
  };

  // 一、先直接下一次 bandage：有成品绷带就当场解决。
  const first = yield* bandagePass(ctx, options, budget);
  absorb(first);
  if (first.sealed.length > 0) yield ctx.emit("包上了 " + first.sealed.join("、"), "gain");

  // 二、没有敷料就撕衣：一圈一件，直到伤口全包住或没有可撕的东西。
  while (openWounds(ctx.raw() || {}).length > 0) {
    // ── 保险丝：每圈开头先让出一帧，同一帧绝不转第二圈 ──
    yield ctx.emit("", "act");

    const loopRaw = ctx.raw() || {};
    const stillOpen = openWounds(loopRaw);
    if (stillOpen.length === 0) break;
    if (lastUntreated.length === 0) break; // bandage 没报缺敷料 → 别再撕衣服
    if (tears >= options.maxTears) {
      notes.push("已经撕了 " + tears + " 件，撞到上限");
      break;
    }
    if (attempts >= MAX_ATTEMPTS) {
      notes.push("试过 " + attempts + " 件都撕不出布，收手");
      break;
    }
    if (budget.left() <= 0) {
      notes.push("步数用完了");
      break;
    }
    if (nearestZombie(loopRaw) < options.biteRange) {
      retreatNote = "最近僵尸 " + tileText(nearestZombie(loopRaw)) + " 米，贴到身上就没法低头撕布了";
      yield ctx.emit("僵尸贴在身上，撕布先停", "warn");
      break;
    }

    const pick = nextCandidate(loopRaw, tried);
    if (!pick) {
      noCloth = true;
      notes.push("身上再没有可撕的东西了");
      break;
    }
    tried.add(pick.key);
    attempts += 1;

    const ripped = yield* tearOne(ctx, pick, options, budget);
    if (!ripped || ripped.ok !== true) {
      if (ripped && ripped.noOption === true) noOptionNames.push(pick.name);
      notes.push(pick.name + "：" + String((ripped && ripped.reason) || "撕不成"));
      yield ctx.emit("撕不开 " + pick.name, "warn");
      continue;
    }

    tears += 1;
    torn.push({ name: pick.name, gained: ripped.gained });
    yield ctx.emit("撕成布条 " + pick.name, "gain");

    // 有了布就立刻再包一次；回执决定要不要继续撕下一件。
    const pass = yield* bandagePass(ctx, options, budget);
    absorb(pass);
    if (pass.sealed.length > 0) yield ctx.emit("包上了 " + pass.sealed.join("、"), "gain");
  }

  // 三、收尾：一笔一笔说清楚，不含糊。
  const rawNow = ctx.raw() || {};
  const remaining = openWounds(rawNow);
  const ragNow = ragCount(rawNow);
  const bits = [];

  if (torn.length > 0) {
    const detail = torn.map(function (row) {
      return row.name + "(+" + row.gained + " 布)";
    });
    bits.push("撕了 " + torn.length + " 件衣服：" + detail.join("、") + "，回读背包确认布条确实多了");
  } else if (attempts > 0) {
    let why = "撕不动";
    if (noOptionNames.length > 0) why = noOptionNames.join("、") + " 的菜单里根本没有「撕开衣服」";
    bits.push("一件衣服也没撕成（试了 " + attempts + " 件：" + why + "）");
  } else {
    bits.push("一件衣服也没撕（bandage 没报缺敷料，不需要为它撕布）");
  }

  if (sealedAll.length > 0) {
    bits.push("包上了 " + sealedAll.length + " 处：" + sealedAll.join("、")
      + "（回读 state.injuries 确认 bandaged=true）");
  } else {
    bits.push("一处也没包上");
  }

  if (remaining.length > 0) {
    const left = remaining.map(function (row) {
      return row.part + "(" + woundTags(woundByPart(rawNow, row.part)) + ")";
    });
    bits.push("还剩 " + remaining.length + " 处没包：" + left.join("、"));

    if (noCloth) {
      bits.push(
        "失败原因是没布可撕：可撕的衣物已经全部试过（撕成 " + tears + " 件、得 "
        + torn.reduce(function (sum, row) { return sum + row.gained; }, 0)
        + " 条布、背包现有布条 " + ragNow + " 条），身上再没有能撕的东西"
      );
    } else if (lastUntreated.length > 0) {
      bits.push("bandage 仍报缺敷料（untreatedForLackOfBandages：" + lastUntreated.join("、") + "）");
    } else if (lastReason !== "") {
      bits.push("卡在：" + lastReason);
    } else {
      bits.push("卡在：试过的衣物都撕不出布条");
    }
    if (retreatNote !== "") bits.push(retreatNote);
    if (torn.length === 0) {
      bits.push("还缺：一件真能撕的棉布衣物（T恤 / 长裤 / 床单 / 抹布）或一卷现成绷带；没有可用绷带就只能等找到敷料");
    }
  } else {
    bits.push("敞着的部位全部包上了，收工");
  }

  if (bandageCalls > 1) bits.push("一共下了 " + bandageCalls + " 次 bandage");
  if (notes.length > 0) bits.push("过程：" + notes.join("；"));
  const nearest = nearestZombie(rawNow);
  if (Number.isFinite(nearest) && nearest < NEAR_ZOMBIE) {
    bits.push("最近僵尸 " + tileText(nearest) + " 米");
  }
  if (budget.left() <= 0) bits.push("步数用完了，先停在这里");

  return ctx.done(bits.join("；"));
}
