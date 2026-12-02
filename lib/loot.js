/**
 * 选货表：一件东西值不值得搬、几类货谁先谁后 —— 全仓唯一一份。
 *
 * ── 为什么需要这张表 ────────────────────────────────────────────
 * 背包只有 12 公斤，台面上却有 2880 卡的大米和 10 卡的胡萝卜罐头同时摆着。
 * 最早按「每公斤热量」排，扫完整栋楼只捡回一罐豌豆；
 * 而 18% 血量、七处流血的时候，一条绷带比三罐豆子值钱得多。
 * 所以现在是两层判据：**类别优先级 → 类别内价值**。医疗永远第一，食物垫底。
 *
 * ── 为什么单独成文件 ────────────────────────────────────────────
 * sweep_area 在街上走方环，house_raid 在楼里翻房间，场地完全不同，
 * 但「先拿什么」必须是同一套判据：否则同一罐头的价值在街上和在屋里不一样，
 * 人会一会儿挑水一会儿挑豆子。次序由调用方给（rankFromOrder），
 * 默认 TIER_RANK = 医疗 > 水 > 工具 > 食物 > 容器。
 *
 * 搬运的回读辅助（carriedIds / carriedItem）也在这里：
 * transfer_item 是异步落地的（ISInventoryTransferAction 要几帧），
 * 立刻回读永远是 false，每个技能都要用同一份「东西真的进包了吗」的判据。
 * 把它们复制几份，就会出现「这边说搬成了、那边说没搬成」的撕裂。
 *
 * ── 这一版修的账：毒液冒充水 ──────────────────────────────────
 * 现场：一趟扫街报「水 3 件」，其中两件是漂白剂（Base.Bleach）与
 * 染发剂（Base.HairDyeCommon），都标着 fluid.poisonous = true、amount = 1。
 * 根因：isWater 只看「液体量 > 0」，凡是装着液体的都算水；后备的 holdsFluid 又让
 * 「能装水的容器」也进同一档，于是一瓶毒药和一瓶干净水在表里完全等价。
 *
 * 现在的规矩（一条都不许绕过）：
 *   1) water 档 = **真的装着能喝的水**：fluid.amount > 0 且 poisonous / tainted 都不是；
 *   2) 空容器（空马克杯、空盘子这类 holdsFluid）仍然算 water 档（它确实有用），
 *      但排序分明显更低 —— 眼下没水的东西不该压过一瓶真水；
 *   3) poisonous / tainted 的液体在 tierOf 里直接返回 null：不是水、不是食物，不搬。
 *      唯一例外是 medical 档先行 —— 消毒酒精这类有毒液体是医用物资，按医疗搬。
 */

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;
const TOOL_WORDS =
  /knife|axe|machete|hammer|crowbar|screwdriver|saw|wrench|tinopener|canopener|bottleopener|scissors|shovel|spear|cleaver|club|bat\b|刀|斧|锤|撬棍|螺丝刀|锯|扳手|管钳|开罐器|剪刀|铲|撬/i;

/** 医疗/水以外的小件，允许跨过软性预算的极限重量。 */
const TINY_ITEM = 0.25;

/** 类别标签，摘要里用。 */
export const TIER_LABEL = { medical: "医疗", water: "水", tool: "工具", food: "食物", container: "容器" };

/** 摘要里的阅读顺序（固定按这个顺序报，和实际先拿谁无关）。 */
export const TIER_ORDER = ["medical", "water", "tool", "food", "container"];

/** 默认优先级：医疗 5 > 水 4 > 工具 3 > 食物 2 > 容器 1。 */
export const TIER_RANK = { medical: 5, water: 4, tool: 3, food: 2, container: 1 };

/**
 * 「先拿谁」的次序表 → {医疗: n, 水: n-1, …}，数字越大越先拿。
 * 调用方要别的次序（比如把容器排在食物前）就自己造一张，不要改这里的默认值。
 */
export function rankFromOrder(order) {
  const list = lib.asList(order);
  const rank = {};
  for (let index = 0; index < list.length; index += 1) {
    const tier = String(list[index] || "");
    if (tier !== "") rank[tier] = list.length - index;
  }
  return rank;
}

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * 有毒 / 被污染的液体（漂白剂、染发剂、脏水）。
 * 唯一判据在 lib/value.js 的 isToxicFluid；这里只在调用时取，取不到用同规则的本地副本。
 */
export function isToxicFluid(item) {
  const shared = lib.value;
  if (shared && typeof shared.isToxicFluid === "function") return shared.isToxicFluid(item);
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/** 这容器里现在装着能喝的水吗（有毒 / 污染的液体不算）。 */
export function isDrinkableFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  if (num(fluid.amount) <= 0) return false;
  return !isToxicFluid(item);
}

export function isMedical(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && typeof medical === "object") return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return MEDICAL_WORDS.test(text);
}

/**
 * water 档：真装着能喝的水，或者空着但能装水（空马克杯、空盘子）。
 * 毒液永远不算水 —— 不管它装得多满。
 */
export function isWater(item) {
  if (!item) return false;
  if (isToxicFluid(item)) return false;
  if (num(lib.fluidOf(item)) > 0) return true;
  return lib.holdsFluid(item);
}

export function isTool(item) {
  if (!item) return false;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (TOOL_WORDS.test(text)) return true;
  const weapon = item.weapon;
  if (weapon && num(weapon.maxDamage) >= 0.5) return true;
  return false;
}

export function isCarrier(item) {
  const bag = item && item.bag;
  if (!bag) return false;
  return num(bag.capacity) > 0 || num(bag.weightReduction) > 0;
}

/** 类别判定；返回 null 表示这件东西不值得专门搬一次。 */
export function tierOf(item) {
  if (!item) return null;
  // 医疗先行：消毒酒精这类「有毒但医用」的液体按医疗搬，不当饮用水。
  if (isMedical(item)) return "medical";
  // 漂白剂、染发剂这类 poisonous / tainted 液体：不是水，也不是食物，干脆不搬。
  if (isToxicFluid(item) && num(lib.fluidOf(item)) > 0) return null;
  if (isWater(item)) return "water";
  if (isTool(item)) {
    const weapon = item.weapon;
    // 坏到 condition 0 的武器不值得占负重。
    if (weapon && Number.isFinite(Number(weapon.condition)) && Number(weapon.condition) <= 0) return null;
    return "tool";
  }
  if (isCarrier(item)) return "container";
  if (lib.energyOf(item) > 0) return "food";
  return null;
}

/** 同一类别内部的排序分：永远小于 1e6，保证跨类别时优先级说了算。 */
export function subScore(tier, item) {
  const weight = Math.max(0.01, lib.weightOf(item));
  if (tier === "medical") {
    const pad = item.medical && item.medical.canBandage === true ? 4000 : 0;
    return pad + 200 / weight; // 同一档里先拿轻的、能直接包伤口的
  }
  if (tier === "water") {
    const litres = isToxicFluid(item) ? 0 : lib.fluidOf(item);
    if (litres > 0) return 3000 + litres * 400 + 100 / weight; // 真装着水：永远排在空容器前面
    return 300 + 100 / weight; // 空容器：能装水，但眼下没水，往后站
  }
  if (tier === "tool") {
    const weapon = item.weapon || {};
    return num(weapon.maxDamage) * 1000 + 300 / weight;
  }
  if (tier === "container") {
    const bag = item.bag || {};
    return num(bag.capacity) * 300 + num(bag.weightReduction) * 2;
  }
  return Math.min(999999, lib.densityOf(item));
}

/**
 * 现在装不装得下。硬线是真实 maxWeight，软线是预算。
 * 医疗品（以及极轻的小件）允许跨过软线，只要没顶到硬线。
 */
export function fitsNow(entry, carried, budget, maxWeight) {
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  if (entry.tier === "medical") return true;
  return entry.weight <= TINY_ITEM;
}

/** 背包里已有的物品 id 表（避免对同一件东西反复下单）。 */
export function carriedIds(raw) {
  const ids = {};
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    ids[Number(item.id)] = true;
  }
  return ids;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
export function carriedItem(raw, id) {
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/**
 * 站位后最值得拿的一件：先看类别优先级，再看类别内的价值。
 * options: { radius, held, carried, budget, maxWeight, rank, allowDangerous, stats }
 * stats 可选，顺带记下「看到多少件、其中多少件装不下」，收尾时如实报告。
 */
export function bestPick(raw, options) {
  const opts = options || {};
  const radius = Number.isFinite(Number(opts.radius)) ? Number(opts.radius) : 5;
  const held = opts.held || {};
  const carried = num(opts.carried);
  const maxWeight = Number.isFinite(Number(opts.maxWeight)) ? Number(opts.maxWeight) : carried;
  const budget = Number.isFinite(Number(opts.budget)) ? Number(opts.budget) : maxWeight;
  const rank = opts.rank || TIER_RANK;
  const allowDangerous = opts.allowDangerous === true;
  const stats = opts.stats || null;

  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    for (const item of lib.asList(box.items)) {
      if (held[Number(item.id)] === true) continue;
      const tier = tierOf(item);
      if (tier === null) continue;
      if (tier === "food" && !allowDangerous && !lib.isSafeFood(item)) continue;
      if (stats) stats.seen += 1;
      const entry = {
        box: box,
        item: item,
        tier: tier,
        weight: lib.weightOf(item),
        distance: Number.isFinite(distance) ? distance : 0,
        score: num(rank[tier]) * 1e6 + subScore(tier, item)
      };
      if (!fitsNow(entry, carried, budget, maxWeight)) {
        if (stats) stats.unfit += 1;
        continue;
      }
      if (best === null || entry.score > best.score) best = entry;
    }
  }
  return best;
}

/** 「医疗 1、水 2」这种摘要；一件都没拿时返回空串。 */
export function takenText(tierTakes) {
  const source = tierTakes || {};
  const parts = [];
  for (const tier of TIER_ORDER) {
    const count = num(source[tier]);
    if (count > 0) parts.push(TIER_LABEL[tier] + " " + count);
  }
  return parts.length > 0 ? parts.join("、") : "";
}
