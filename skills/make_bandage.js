/**
 * 找布 —— 先翻容器拿现成的，再撕身上的衣服，最后才走远去翻更远的箱子；拿到就包。
 *
 * ── 第 24 代（本次）：最大短板是「只想着撕衣服」 ──────────────────
 * 现场：背包里 0 块绷带、0 块布条，只有长袖T / 牛仔裤 / 迷彩短裤三件可撕衣物；
 * 而学校门厅的柜子里翻出过纸张类（撕不了）。上一代就是这么流血死的。
 * 病因不是判据错，是**次序错**：旧版一上来就对着身上的三件衣服逐件探菜单，
 * 撕不出布就空手收队，从来没想过「旁边柜子里可能就躺着一卷绷带」。
 *
 * 这一版把找布的次序钉死：
 *   一、包里已有现成敷料 → 直接包（老规矩，不动）。
 *   二、**翻周边容器**（新，本版主角）：按 lib.loot.tierOf 的 medical / fabric 判据
 *      在 searchRadius（默认 6 格）内挑货 —— 医疗优先、能直接包伤口的再优先，
 *      其次布料（抹布 / 布条 / 床单 / 袜子这类）。走过去 → transfer_item 到 inventory
 *      → **回读确认真的在手上**（lib.loot.carriedItem）→ 能包就立刻包，布料就撕开再包。
 *      本文件不另抄词表：什么算医疗、什么算布料，一律问 lib.loot.tierOf。
 *   三、**容器里一件都没有时**才回退到老逻辑：撕身上 / 包里的棉布衣物。
 *   四、撕完还包不上，才走远去翻更远的箱子（maxDist，12 格下限）。
 *      次序理由：走出 12 格比在屋里撕一件衣服风险大得多，远箱只能是最后的去处。
 * 收尾必须如实说清布的来路，两种口径不许混：
 *   · 「从容器里拿到了 N 件（医疗 a、布料 b）」
 *   · 「容器里一件现成的都没有，回退撕了身上的 M 件衣服，得 K 条布」
 *
 * ── 僵尸：全程步行，最近僵尸进 6 米就收队 ────────────────────────
 * RETREAT_RANGE = 6 米是「收队线」：要走动去翻箱，绝不带着 5 米外的僵尸干活；
 * 也没必要为了一卷绷带把整条街的僵尸招来，所以所有 nav 一律 run: false。
 * 唯一的例外写在这里，别偷偷改宽：**手上正有没包的流血伤口**时，
 * 撕衣 / 包扎这类原地不动、几乎无声的活可以继续做到 BITE_RANGE = 1.2 米
 * （真的在咬才停）—— 不包里就会流血死，这是自救链路。
 *
 * ── 第 22 代留下的四条硬规矩（原样保留）────────────────────────
 *   一、候选先说材质：lib.tearableClothCandidates(raw) 给出棉布白名单，
 *      皮带 / 袜带 / 皮革 / 金属 / 伤口贴图不进池；白名单为空才退回全量扫描，
 *      扫完全部索引都没有 OnNewCraft 必须记成「这件不能撕」，不是失败重试。
 *   二、探针扫满 [1..8]，逐个比对回执里的 fn；只有
 *      fn === "ISInventoryPaneContextMenu.OnNewCraft" 才正式点它。
 *   三、身上穿着的先脱：探针找到 fn === "ISInventoryPaneContextMenu.onUnEquip"
 *      才脱，脱完回读 equipped === false。
 *   四、撕成功必须回读 inventory.items 看见 RippedSheets / Rag / Bandage 变多；
 *      包伤口必须回读 state.injuries 看见该部位 bandaged === true。
 *
 * ── 第 23 代留下的保险丝（原样保留）────────────────────────────
 *   1. 候选去重只认 candidateKeyOf()，永远返回非空串，不留「记不上」的缝。
 *   2. 主循环、翻箱循环每一圈开头先 yield 一次静默帧 —— 同一帧不可能转第二圈。
 *   3. 两个循环都有轮数上限（MAX_ROUNDS / MAX_BOX_ROUNDS），撞上限宁可停下报账。
 *
 * ── 菜单的常识（见 lib/menu.js）─────────────────────────────────
 *   · 菜单索引从 1 起算，0 号恒为空；系统菜单项会插在前面，索引会漂。
 *   · 探针 = 故意传一个永不匹配的 expectFn，桥在执行前拒绝并回显该项真实的
 *     fn / label —— 只读、无副作用，这是观察菜单的唯一手段。
 */
export const SKILL_META = {
  name: "make_bandage",
  description:
    "Get cloth for open wounds in a fixed order: use dressings already in the pack first, "
    + "then loot ready-made bandages / rags / cloth from containers within searchRadius "
    + "(default 6 tiles; medical and fabric are decided by lib.loot.tierOf, no local word list), "
    + "moving to the box, transferring into the inventory and re-reading the pack to prove the item landed, "
    + "bandaging right away; only when containers hold nothing does it fall back to tearing real cotton "
    + "clothing (probe menu slots [1..8], click only fn ISInventoryPaneContextMenu.OnNewCraft, "
    + "unequip worn garments via onUnEquip first), and only as a last resort walks to the wider maxDist ring. "
    + "Everything is done at walking speed (run: false) and retreats as soon as a zombie is within 6 metres, "
    + "except that a still-bleeding wound keeps the stationary tear / bandage work going down to 1.2 metres. "
    + "The closing line states plainly whether the cloth came from containers (N items) or from tearing worn clothes.",
  params: {
    searchRadius: "first-pass container search radius in tiles for ready-made bandages / rags / cloth (default 6)",
    maxDist: "last-resort container search radius in tiles (never below the 12-tile floor)",
    maxTakes: "how many garments to successfully tear (default 4)",
    probeMax: "how many menu slots to probe read-only per level (floor 8, default 8)",
    confirmRounds: "rounds to wait for a transfer / tear / unequip / bandage to land (default 8)"
  }
};

/** 「撕开衣服」与「解除装备」的菜单函数名是稳定的，索引不是。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
/** 探针用的永不匹配值（桥会执行前拒绝并回显真实 fn / label）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";
/** 现场实测索引会漂到 5 以后（皮带 path[5] 是子菜单头），所以至少扫满 8 格。 */
const PROBE_FLOOR = 8;

/** 步数封顶：多了「先翻箱」这一程（走过去 + 取 + 回读），预算相应放宽。 */
const MAX_STEPS = 240;
/**
 * 主循环（试候选）的轮数上限。候选池只有 POOL_CAP = 8 件，
 * 撞到上限说明去重出了问题，宁可停下报账，也不许在同一帧里继续挑同一件。
 */
const MAX_ROUNDS = 24;
/** 每遍翻箱循环的轮数上限，口径同上。 */
const MAX_BOX_ROUNDS = 10;
/** 真的贴身撕咬的距离（米）。比它远就照常撕、照常包。 */
const BITE_RANGE = 1.2;
/** 收队线（米）：最近僵尸进到这个距离就不走动、不翻箱，先撤。 */
const RETREAT_RANGE = 6;
/** 最后一遍翻箱半径的下限（格）。 */
const MIN_RADIUS = 12;
/** 候选池上限：池子只是「先试哪几件」，不是清单。 */
const POOL_CAP = 8;
/** 第一遍翻箱的默认半径（格）。 */
const DEFAULT_SEARCH_RADIUS = 6;

const DEFAULT_MAX_TAKES = 4;
const DEFAULT_CONFIRM_ROUNDS = 8;

/** 布条类物品的判据：撕成功必须看见它们变多。 */
const RAG_HINT =
  /ripped_?sheets|(^|[._\s])rags?([._\s]|$)|dirty_?rag|bandage|布条|碎布|绷带/i;
/** 绷带贴图：缠在身上、weight 0，既不是敷料也不是布。 */
const OVERLAY_HINT = /bandage/i;
/** 现成敷料的名字特征（lib 不可用时的本地副本，与 lib 同口径）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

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

/**
 * 候选的去重键（唯一口径）。
 *   · id 是有限正数 → "id:123"；
 *   · 否则用全名 + 名字 → "ft:Base.Tshirt_Default|T恤"；
 *   · 连名字都没有（认不出来的行）→ "anon"，整轮只试一次，绝不反复挑它。
 * **永远返回非空串**：调用方不需要再判「键是否有效」，也就没有「记不上」这条缝。
 */
function candidateKeyOf(row) {
  if (!row) return "anon";
  const id = Number(row.id);
  if (Number.isFinite(id) && id > 0) return "id:" + id;
  const item = row.item || {};
  const fullType = String(row.fullType || item.fullType || "");
  const name = String(row.name || item.name || "");
  const text = fullType + "|" + name;
  if (text !== "|") return "ft:" + text;
  return "anon";
}

/* ── 判据：什么能撕、什么能直接包 ─────────────────────────────── */

function isUsableDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (OVERLAY_HINT.test(slotOf(item))) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/** 宽口径的可撕判据（白名单为空时的全量扫描用）。 */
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
  if (!Number.isFinite(wanted) || wanted <= 0) return null;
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

/** 真的贴到身上了吗。只有这一档才许停手。 */
function bittenNow(raw) {
  return nearestZombie(raw) < BITE_RANGE;
}

/** 收队线：最近僵尸不到 6 米就不走动、不翻箱。 */
function threatNear(raw) {
  return nearestZombie(raw) < RETREAT_RANGE;
}

/** 手上还有没包上的流血伤口吗（这是撕衣 / 包扎可以突破 6 米线的唯一理由）。 */
function bleedingNow(raw) {
  for (const wound of woundsOf(raw)) {
    if (!wound) continue;
    if (wound.bandaged === true) continue;
    if (wound.bleeding === true) return true;
    if (numOf(wound.bleedingTime, 0) > 0) return true;
  }
  return false;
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

/** 包上与否**只认** state.injuries 里 bandaged === true。 */
function isBandagedNow(raw, part) {
  const wound = woundByPart(raw, part);
  return Boolean(wound && wound.bandaged === true);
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
  if (wound.bandaged !== true) tags.push("仍未包扎");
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

/* ── 菜单：探针只读扫描 + 只点 fn 完全匹配的那一项 ────────────── */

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
 * 只读扫描 [1..maxIndex]，返回函数名**完全等于** wanted 的那一项的真实索引。
 * 每个格子都是探针（永不匹配的 expectFn），桥在执行前就拒绝并回显真实 fn / label，
 * 所以这一步绝不会有副作用。别的 fn 一律跳过、继续下一个索引，绝不抛异常。
 * 每一圈都是一次 yield，不可能在一帧里转完。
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

function describeCallError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  if (text !== "") return text;
  return "桥拒了这一项";
}

/* ── 脱衣服：探针找到 onUnEquip 才脱，回读 equipped === false ──── */

/**
 * 找不到「解除装备」这一项就**跳过这件**，不去猜别的索引 ——
 * 猜索引就会点到 onPlaceItemOnGround / OpenHandcraftWindow 这些无关项。
 */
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

/* ── 撕布：动手之前留底，动手之后回读验收 ─────────────────────── */

/**
 * 撕布验收：撕完之后必须满足其一，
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
 * 撕一件衣服，并回读验收。
 * 返回 { ok, gained, reason, noOption }。
 *
 * noOption === true 表示「这件菜单里根本没扫到 OnNewCraft」——
 * 调用方必须把它记成「这件不能撕」，不是失败重试。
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

  // 一、扫满 [1..probeMax]，逐个比对 fn；只有完全匹配 OnNewCraft 才动它。
  const found = yield* findMenuIndex(ctx, target, budget, TEAR_FN, options.probeMax);
  if (!found) {
    return {
      ok: false,
      gained: 0,
      noOption: true,
      reason: "菜单 [1.." + options.probeMax + "] 里没有「撕开衣服」，这件不能撕"
    };
  }

  // 二、按探到的真实索引正式点一次。
  if (!budget.take()) return { ok: false, gained: 0, reason: "步数用完了" };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: [found.index],
    expectFn: found.fn
  });
  if (!result || result.ok !== true) {
    return { ok: false, gained: 0, reason: describeCallError(result) };
  }

  // 三、回读背包：真的多出布条 / 衣服真的没了，才算撕下来了。
  let outcome = { ok: false, gained: 0 };
  const rounds = Math.max(12, options.confirmRounds);
  const done = yield* settle(ctx, rounds, function () {
    const info = tearResult(ctx.raw() || {}, before);
    if (info.ok) outcome = info;
    return info.ok;
  });
  if (done === true && outcome.ok) {
    return { ok: true, gained: outcome.gained > 0 ? outcome.gained : 1, reason: "" };
  }
  return { ok: false, gained: 0, reason: "桥接了撕的动作，但回读背包没多出布条、衣服也还在" };
}

/* ── 包伤口：包完必须回读 state.injuries 里 bandaged === true ───── */

/**
 * 下一次 bandage 原语，并回读验收。返回
 *   { ok, sealed:[部位…], counted, consumed, lacking, reason }
 * 只有回读里 bandaged === true 的部位才算包上。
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
      if (row.bandaged === true) continue;
      if (sealed.indexOf(row.part) >= 0) continue;
      if (isBandagedNow(rawNow, row.part)) sealed.push(row.part);
    }
    return sealed.length >= rows.length;
  });

  const afterRaw = ctx.raw() || {};
  const consumed = dressingCount(afterRaw) < beforeDressings || ragCount(afterRaw) < beforeRags;

  if (sealed.length > 0) {
    return { ok: true, sealed: sealed, counted: sealed.length, consumed: consumed, reason: "" };
  }

  let reason;
  if (lacking.length > 0 && !consumed) {
    reason = "手上没有可用布条（bandage 回 untreatedForLackOfBandages：" + lacking.join("、") + "）";
  } else if (!result || result.ok !== true) {
    reason = describeCallError(result);
  } else if (consumed) {
    reason = "布条被用掉了，但回读 state.injuries 里 bandaged 还是 false";
  } else {
    reason = "包的动作被接了，但回读伤口和布条都一点没变";
  }
  return { ok: false, sealed: [], counted: 0, consumed: consumed, lacking: lacking, reason: reason };
}

/* ── 候选：只挑真正可撕的棉布类 ──────────────────────────────── */

/**
 * 背包里的候选清单（唯一来源）。
 *   · 首选 lib.tearableClothCandidates(raw)：按棉布白名单筛过的，
 *     皮带 / 袜带 / 防汗带 / 皮革 / 金属 / 伤口贴图一律不进来；
 *   · 白名单一件都没有时才退回全量扫描（isTearCandidate 宽口径），
 *     这时候「扫完 [1..8] 没有 OnNewCraft」会被如实记成「这件不能撕」。
 */
function candidateRows(raw) {
  if (typeof lib.tearableClothCandidates === "function") {
    const listed = lib.tearableClothCandidates(raw);
    if (Array.isArray(listed) && listed.length > 0) {
      return { rows: listed.slice(0, POOL_CAP), whitelist: true };
    }
  }
  const rows = [];
  for (const item of carriedList(raw)) {
    if (!isTearCandidate(item)) continue;
    // 现成敷料先拿去包，不用撕。
    if (item.equipped !== true && isUsableDressing(item)) continue;
    rows.push({
      id: Number(item.id),
      name: nameOf(item),
      fullType: String(item.fullType || ""),
      equipped: item.equipped === true,
      order: tearOrderOf(item),
      item: item
    });
  }
  rows.sort(function (left, right) {
    if (left.order !== right.order) return left.order - right.order;
    return Number(left.id || 0) - Number(right.id || 0);
  });
  return { rows: rows.slice(0, POOL_CAP), whitelist: false };
}

/* ── 容器货物：一律问 lib.loot.tierOf，本文件不另抄词表 ───────── */

/**
 * 这件容器里的东西属于哪一档（medical / fabric），不值得搬就返回空串。
 * 判据唯一来源是 lib.loot.tierOf：
 *   · medical = 真的医用物资（绷带、纱布、消毒水、药片…），优先搬；
 *   · fabric  = 布料 / 可撕衣物（抹布、布条、床单、袜子…），其次搬。
 * lib 不在时的兜底只认本地敷料判据，绝不在这里再手写一份关键词表。
 */
function boxTierOf(item) {
  if (!item) return "";
  const loot = lib.loot;
  if (loot && typeof loot.tierOf === "function") {
    const tier = loot.tierOf(item);
    if (tier === "medical" || tier === "fabric") return String(tier);
    return "";
  }
  if (typeof lib.isDressingItem === "function" && lib.isDressingItem(item) === true) return "medical";
  return "";
}

/** 这件容器里的东西值不值得为它走一趟。 */
function boxItemWorthIt(item) {
  return boxTierOf(item) !== "";
}

/** 容器物品的去重键：容器身份 + 物品身份，两者都取不到才算同一条。 */
function boxKeyOf(box, item) {
  const where =
    String((box && box.containerKey) || "") !== ""
      ? String(box.containerKey)
      : numOf(box && box.x, 0) + "," + numOf(box && box.y, 0) + "," + numOf(box && box.z, 0);
  return where + "|" + candidateKeyOf(item);
}

/**
 * 半径内值得搬的容器物品，按「能直接包伤口的医疗 → 其他医疗 → 布料」排，
 * 同档里近的优先。skip 是一张已经试过的键表（第二遍翻箱时别重走老路）。
 */
function dressingPool(raw, radius, skip) {
  const rows = [];
  for (const box of boxList(raw)) {
    if (!box) continue;
    const distance = numOf(box.distance, Infinity);
    if (distance > radius) continue;
    for (const item of listOf(box.items)) {
      const tier = boxTierOf(item);
      if (tier === "") continue;
      const key = boxKeyOf(box, item);
      if (skip && skip.has(key)) continue;
      rows.push({
        box: box,
        item: item,
        tier: tier,
        key: key,
        dressing: isUsableDressing(item),
        distance: distance
      });
    }
  }
  rows.sort(function (left, right) {
    if (left.dressing !== right.dressing) return left.dressing ? -1 : 1;
    if (left.tier !== right.tier) return left.tier === "medical" ? -1 : 1;
    return left.distance - right.distance;
  });
  return rows.slice(0, POOL_CAP);
}

/**
 * 现场布源全貌（**不限半径**，这样收尾才能说出「离最近的布还有多少格」）。
 * 有没有布一律问 lib.loot.tierOf，本文件不重新认布料。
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
      if (boxItemWorthIt(item)) hits += 1;
    }
    if (hits === 0) continue;
    boxes += 1;
    items += hits;
    const distance = numOf(box.distance, Infinity);
    if (distance < nearest) nearest = distance;
    if (distance <= radius) within += 1;
  }
  return { nearest: nearest, items: items, boxes: boxes, within: within };
}

/** 收尾那句：离最近布源还有多少格、有没有我能拿到的布。 */
function outlookText(raw, radius) {
  const info = clothOutlook(raw, radius);
  if (info.items === 0) {
    return "离最近布源 未知（快照里没有任何容器放着绷带/布条/布料或可撕的衣服）";
  }
  const distance = Number.isFinite(info.nearest)
    ? "离最近布源 " + tileText(info.nearest) + " 格"
    : "离最近布源 距离未知";
  const where = info.within > 0
    ? "，其中 " + info.within + " 个在 " + radius + " 格内"
    : "，全在 " + radius + " 格之外";
  return distance + "（" + info.boxes + " 个容器里共 " + info.items + " 件" + where + "）";
}

/* ── 从容器里取：走过去 → 搬进背包 → 回读确认真的在手上 ───────── */

function landedInPack(raw, plan) {
  const loot = lib.loot;
  if (loot && typeof loot.carriedItem === "function" && Number(plan.id) > 0) {
    if (loot.carriedItem(raw, plan.id) === true) return true;
  }
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === Number(plan.id)) return true;
  }
  return typeCount(carriedList(raw), plan.fullType) > plan.before;
}

/**
 * 走到容器旁边。全程步行（run: false）—— 跑起来的噪音半径极大，
 * 为了一卷绷带把整条街的僵尸招来是笔亏本生意。
 * 万一桥不认 run 这个参数，去掉再走一次（不传就是默认步行，同样不会奔跑）。
 */
function* approachBox(ctx, entry, budget) {
  const box = (entry && entry.box) || {};
  const spot = { x: Number(box.x), y: Number(box.y), z: Number(box.z) };
  if (!budget.take()) return { ok: false, reason: "步数用完了" };

  let result = yield ctx.call("nav_approach", {
    x: spot.x,
    y: spot.y,
    z: spot.z,
    run: false
  });
  if (result && result.ok === true) return { ok: true };

  const text = describeCallError(result).toLowerCase();
  if (/run|param|unknown|unsupported|invalid|不支持|未知|多余/.test(text)) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    result = yield ctx.call("nav_approach", { x: spot.x, y: spot.y, z: spot.z });
    if (result && result.ok === true) return { ok: true };
  }
  return {
    ok: false,
    reason: "走不到那个容器旁边（" + describeCallError(result) + "）"
  };
}

/** 从容器里取一件东西进背包：先走过去，再搬，搬完回读确认。 */
function* takeFromBox(ctx, entry, options, budget) {
  const itemId = Number(entry.item && entry.item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, reason: "这个容器里那件东西没有可用 id" };
  }
  const path = yield* approachBox(ctx, entry, budget);
  if (!path.ok) return path;

  const plan = {
    id: itemId,
    fullType: String((entry.item && entry.item.fullType) || ""),
    before: typeCount(carriedList(ctx.raw() || {}), entry.item && entry.item.fullType)
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    yield ctx.call("transfer_item", {
      itemId: itemId,
      from: entry.box.containerKey,
      to: "inventory"
    });
    const landed = yield* settle(ctx, options.confirmRounds, function () {
      return landedInPack(ctx.raw() || {}, plan);
    });
    if (landed === true) return { ok: true };
  }
  return { ok: false, reason: "催了两次也没进背包" };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const optionsIn = params || {};
  const askSearch = Number(optionsIn.searchRadius);
  // 第一遍翻箱：默认 6 格。柜子就在身边，犯不着先走出半条街。
  const searchRadius = Number.isFinite(askSearch) && askSearch > 0
    ? Math.min(40, askSearch)
    : DEFAULT_SEARCH_RADIUS;
  const asked = Number(optionsIn.maxDist);
  // 最后一遍翻箱的半径，12 格是下限。
  const radius = Number.isFinite(asked) && asked > MIN_RADIUS ? asked : MIN_RADIUS;
  const options = {
    maxTakes: Math.max(1, Math.round(Number(optionsIn.maxTakes) || DEFAULT_MAX_TAKES)),
    // 现场索引会漂到 5 以后（皮带 path[5] 是子菜单头），至少扫满 8 格。
    probeMax: Math.max(PROBE_FLOOR, Math.round(Number(optionsIn.probeMax) || PROBE_FLOOR)),
    confirmRounds: Math.max(2, Math.round(Number(optionsIn.confirmRounds) || DEFAULT_CONFIRM_ROUNDS))
  };
  const budget = makeBudget();
  const notes = [];
  const sealedParts = [];
  /** 试过的候选（键可以是 id，也可以是全名，绝不会「记不上」）。 */
  const triedKeys = new Set();
  /** 试过的容器物品（第二遍翻箱 / 反复挑同一格柜子都要挡住）。 */
  const boxTried = new Set();
  /** 半径内见到过的容器物品键（收尾如实报「看到几件」）。 */
  const boxSeenKeys = new Set();
  let triedCount = 0;
  let noOptionCount = 0;
  let tornCount = 0;
  let ragsGained = 0;
  let boxTaken = 0;
  let boxMedical = 0;
  let boxFabric = 0;
  let boxFails = 0;
  let lastReason = "";
  let warnedFallback = false;
  let retreatNote = "";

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

  /**
   * 翻一遍容器：半径内按 lib.loot.tierOf 挑 medical / fabric 的货，
   * 走过去 → 搬进背包 → 回读确认 → 能包就立刻包，布料就撕开再包。
   * 每一圈开头先让出一帧（保险丝），僵尸进 6 米立刻收队。
   */
  const runBoxPass = function* (passRadius, tag) {
    const passRaw = ctx.raw() || {};
    if (woundsNeedingCare(passRaw).length === 0) return;
    const all = dressingPool(passRaw, passRadius, null);
    for (const entry of all) boxSeenKeys.add(entry.key);
    if (all.length === 0) {
      notes.push(tag + "：半径 " + tileText(passRadius) + " 格内没有放着绷带 / 布条 / 布料的容器");
      return;
    }
    let rounds = 0;
    for (const entry of all) {
      if (woundsNeedingCare(ctx.raw() || {}).length === 0) return;
      // ── 保险丝：每圈开头先让出一帧，同一帧绝不转第二圈 ──
      yield ctx.emit("", "act");
      rounds += 1;
      if (rounds > MAX_BOX_ROUNDS) {
        notes.push(tag + "：翻箱轮数撞到上限 " + MAX_BOX_ROUNDS + "，先收工");
        break;
      }
      if (budget.left() <= 0) break;
      if (boxTried.has(entry.key)) continue;

      const nowRaw = ctx.raw() || {};
      if (threatNear(nowRaw)) {
        const metres = tileText(nearestZombie(nowRaw));
        retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），翻箱收队";
        notes.push(tag + "：" + retreatNote);
        yield ctx.emit("僵尸 " + metres + " 米，先不翻箱", "warn");
        break;
      }

      // 一挑中就记账：后面任何提前返回的分支都不会让同一件被反复挑。
      boxTried.add(entry.key);
      const boxName = nameOf(entry.item);
      const taken = yield* takeFromBox(ctx, entry, options, budget);
      if (!taken || taken.ok !== true) {
        boxFails += 1;
        notes.push("没拿进包 " + boxName + "（" + String((taken && taken.reason) || "未知") + "）");
        yield ctx.emit("没拿进包 " + boxName, "warn");
        continue;
      }
      boxTaken += 1;
      if (entry.tier === "medical") boxMedical += 1;
      else boxFabric += 1;
      yield ctx.emit("从容器拿到 " + boxName, "gain");

      // 能直接包伤口的医疗品：立刻包，包完回读。
      if (isUsableDressing(entry.item)) {
        yield* doBandage();
        continue;
      }

      // 布料（或不能直接当敷料的医疗品）：先确认真在手上，再撕开。
      const inHand = itemById(ctx.raw() || {}, entry.item.id) || null;
      if (!inHand) {
        notes.push("拿到手的 " + boxName + " 又不见了");
        continue;
      }
      if (boxTierOf(inHand) === "medical" && !isUsableDressing(inHand)) {
        // 药片 / 消毒水这类：带走留着有用，但包不上伤口，别去撞撕衣菜单。
        notes.push(boxName + " 是医用物资但包不了伤口，先收着");
        continue;
      }
      triedCount += 1;
      const torn = yield* tearAndVerify(ctx, inHand, options, budget);
      if (!torn.ok) {
        if (torn.noOption === true) noOptionCount += 1;
        notes.push(boxName + "：" + torn.reason);
        yield ctx.emit("撕不开 " + boxName, "warn");
        continue;
      }
      tornCount += 1;
      ragsGained += torn.gained;
      yield ctx.emit("撕成布条 " + boxName, "gain");
      yield* doBandage();
    }
  };

  // 0) 包里已经有现成敷料：先直接包，别绕。
  if (dressingCount(startRaw) > 0) {
    yield* doBandage();
    if (openNow().length === 0) {
      return ctx.done(
        "用包里的现成敷料包上了 " + sealedParts.join("、") + "（回读 state.injuries 确认 bandaged=true）"
      );
    }
  }

  // 1) 新的一程（本版主角）：先从周边容器里找现成的绷带 / 布条 / 布料。
  //    只有这一程一件都没拿到，才回退到撕身上的衣服。
  if (openNow().length > 0) {
    yield* runBoxPass(searchRadius, "身边翻箱");
  }

  /**
   * 试一件背包里的候选：脱（穿在身上的先探到 onUnEquip）→ 撕 → 立刻包。
   * 每一步都会 yield；没试成的分支也各自 emit 一行，绝不留「什么都不做就返回」的路。
   */
  const tryPick = function* (pick) {
    const pickId = Number(pick.id || 0);
    const name = nameOf(pick);
    const where = pick.equipped === true ? "身上的 " : "包里的 ";
    let item = itemById(ctx.raw() || {}, pickId) || pick.item || null;

    if (!item) {
      notes.push(where + name + " 已经不在了");
      yield ctx.emit("找不到 " + name, "warn");
      return { ok: false };
    }

    // 穿在身上的：先探到 onUnEquip 才脱，脱完回读 equipped === false。
    if (item.equipped === true) {
      const off = yield* unequipAndVerify(ctx, item, options, budget);
      if (!off.ok) {
        notes.push("脱不下" + where + name + "（" + off.reason + "），这件跳过");
        yield ctx.emit("脱不下 " + name, "warn");
        return { ok: false };
      }
      yield ctx.emit("脱下 " + name, "act");
      item = itemById(ctx.raw() || {}, pickId) || pick.item || null;
      if (!item) {
        notes.push("脱下 " + name + " 之后它在快照里不见了");
        yield ctx.emit("丢了 " + name, "warn");
        return { ok: false };
      }
    }

    const torn = yield* tearAndVerify(ctx, item, options, budget);
    if (!torn.ok) {
      if (torn.noOption === true) noOptionCount += 1;
      notes.push(where + name + "：" + torn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
      return { ok: false };
    }
    tornCount += 1;
    ragsGained += torn.gained;
    yield ctx.emit("撕成布条 " + name, "gain");

    yield* doBandage();
    return { ok: true };
  };

  // 2) 回退到老逻辑：容器里没货，就撕身上 / 包里的棉布衣物。
  let rounds = 0;
  while (openNow().length > 0 && budget.left() > 0) {
    // ── 保险丝一：每圈开头先让出一帧 ──
    yield ctx.emit("", "act");

    rounds += 1;
    if (rounds > MAX_ROUNDS) {
      notes.push("候选轮数撞到上限 " + MAX_ROUNDS + "，先收工（去重可能出了岔子）");
      break;
    }
    if (tornCount >= options.maxTakes) break;

    const loopRaw = ctx.raw() || {};
    if (bittenNow(loopRaw)) {
      yield ctx.emit("僵尸贴到身上了，撕布先停", "warn");
      break;
    }
    // 收队线：僵尸进 6 米就不干活了 —— 唯一例外是手上还在流血、必须就地止伤。
    if (threatNear(loopRaw) && !bleedingNow(loopRaw)) {
      const metres = tileText(nearestZombie(loopRaw));
      retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），撕衣收队";
      notes.push(retreatNote + "（没有正在流血的伤口，先保命）");
      yield ctx.emit("僵尸 " + metres + " 米，先收队", "warn");
      break;
    }

    const pool = candidateRows(ctx.raw() || {});
    if (!pool.whitelist && !warnedFallback && pool.rows.length > 0) {
      warnedFallback = true;
      notes.push("棉布白名单里一件也没有，退回全量扫菜单（扫不到撕开项就记成不能撕）");
      yield ctx.emit("白名单空了，逐件试菜单", "act");
    }

    // 挑第一件没试过的：键由 candidateKeyOf 给，id 是 0 / NaN 也记得上。
    let pick = null;
    for (const row of pool.rows) {
      if (triedKeys.has(candidateKeyOf(row))) continue;
      pick = row;
      break;
    }
    if (!pick) {
      notes.push("背包里可撕的棉布衣物已经全部试过");
      break;
    }
    // 一挑中就立刻记账 —— 在任何可能中途返回的分支之前，绝不留「挑中但没记」的缝。
    triedKeys.add(candidateKeyOf(pick));
    triedCount += 1;
    yield* tryPick(pick);
  }

  // 3) 最后一程：还包不上，才走远去翻 12 格外的箱子。
  //    理由：走远比在屋里撕衣服风险大，远箱只能是最后的去处。
  if (openNow().length > 0 && budget.left() > 0) {
    yield* runBoxPass(radius, "远处翻箱");
  }

  // 4) 收尾：布的来路一个字都不许含糊。
  const rawNow = ctx.raw() || {};
  const remaining = openNow();
  const ragNow = ragCount(rawNow);
  const gainedTotal = Math.max(ragsGained, ragsGained + Math.max(0, ragNow - startRags));

  const bits = [];
  if (boxTaken > 0) {
    bits.push(
      "从容器里拿到了 " + boxTaken + " 件（医疗 " + boxMedical + "、布料 " + boxFabric
      + "，每件都回读背包确认在手上）"
    );
    if (tornCount > 0) {
      bits.push("另外把 " + tornCount + " 件衣服撕成了 " + gainedTotal + " 条布");
    }
  } else if (tornCount > 0) {
    bits.push(
      "容器里一件现成的都没拿到（"
      + (boxSeenKeys.size > 0 ? "看到 " + boxSeenKeys.size + " 件，全没拿进包" : tileText(searchRadius) + " 格内没有这样的容器")
      + "），回退撕了身上的衣服：" + tornCount + " 件，得 " + gainedTotal + " 条布"
    );
  } else {
    bits.push(
      "容器里一件现成的都没有（"
      + (boxSeenKeys.size > 0 ? "看到 " + boxSeenKeys.size + " 件，一件没拿进包" : tileText(searchRadius) + " 格内没有这样的容器")
      + "），身上的衣服也一件没撕成（试了 " + triedCount + " 件，其中 " + noOptionCount + " 件菜单里没有撕开项"
      + (boxFails > 0 ? "，另有 " + boxFails + " 次搬运失败" : "") + "）"
    );
  }

  if (sealedParts.length > 0) {
    bits.push(
      "包上了 " + sealedParts.length + " 处（" + sealedParts.join("、")
      + "，回读 state.injuries 确认 bandaged=true）"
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
    if (boxTaken === 0 && tornCount === 0 && sealedParts.length === 0) {
      bits.push(
        "一条布也没得到，" + remaining.length + " 处伤口仍未包扎：" + left.join("、")
        + "；原因是 " + why
      );
    } else {
      bits.push("剩下 " + remaining.length + " 处仍未包扎：" + left.join("、") + "；原因是 " + why);
    }
  } else {
    bits.push("敞着的部位全部包上了，收工");
  }

  if (notes.length > 0) bits.push("过程：" + notes.join("；"));
  if (retreatNote !== "") bits.push("全程步行（run:false），" + retreatNote);
  bits.push(outlookText(rawNow, radius));
  if (budget.left() <= 0) bits.push("步数用完了，先停在这里");

  return ctx.done(bits.join("；"));
}
