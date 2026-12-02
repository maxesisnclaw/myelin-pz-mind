/**
 * 敷料的唯一清点口径：guard 用它决定「还值不值得派人去找布」，技能用它判断
 * 「这一趟出去是不是注定空手而归」。全仓一份，不要在各处自己数。
 *
 * ── 为什么必须单独成文件 ────────────────────────────────────────
 * 第 6 代的现场：背包只有 IDcard 和 KeyRing，货架上只有 Nails / Plank / Hat_DustMask，
 * barbecue 是空的，容器半径 4 长期 count = 0，两件 Wound 衣物 equipped=true 且撕不动。
 * 也就是说 make_bandage 与 find_dressing 在物理上不可能成功，
 * 可 guard 每 4 秒派一次，每派一次就顶掉自己刚下发的长途 nav ——
 * 血 100% → 39% → 22% → 7% → 0，一步没走出去。
 *
 * 「能不能拿到布」必须是一个可计算、可共享的事实，而不是每一处的猜测：
 * 清点一次，guard 和技能读同一份答案。
 *
 * 口径（宁可少数，不许虚报——虚报就是派人出去空转）：
 *   · 可撕衣物：只认引擎给的 rippable（true / "RipClothing"），不按名字猜；
 *   · 现成敷料：medical.canBandage 为真，或名字/全名里带绷带、纱布、布条、碎布一类字样；
 *   · 范围：背包全算（含装备中的衣物），容器只算 radius 以内（默认 8 格）。
 */

/** 默认搜索半径（格）：和 guard 的容器半径同口径。 */
const CONTAINER_RADIUS = 8;

/** 能直接当敷料用的名字特征（引擎的 medical.canBandage 之外的口子）。 */
const DRESSING_HINT = /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

function itemsOf(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function containersOf(raw) {
  return lib.asList(((raw || {}).containers || {}).containers);
}

function radiusOf(options) {
  const value = Number((options || {}).radius);
  return Number.isFinite(value) && value > 0 ? value : CONTAINER_RADIUS;
}

/** 这件东西能不能直接包伤口（绷带 / 创可贴 / 纱布 / 碎布条）。 */
export function isDressingItem(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return DRESSING_HINT.test(text);
}

/**
 * 这件东西能不能撕成布条。只认引擎的 rippable：
 * 现场的 Wound 衣物看起来像衣服，但 rippable=false，按名字猜就会派人去撕一件撕不动的衣服。
 */
export function isRippableCloth(item) {
  if (!item) return false;
  if (item.rippable === true) return true;
  return String(item.rippable || "") === "RipClothing";
}

/** 背包里有几件可撕衣物（含穿在身上的）。 */
export function carriedClothCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isRippableCloth(item)) count += 1;
  }
  return count;
}

/** 背包里有几件现成敷料。 */
export function carriedDressingCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isDressingItem(item)) count += 1;
  }
  return count;
}

/**
 * 附近容器里的补给：可撕衣物几件、现成敷料几件、装着这些东西的容器有几个、最近多远。
 * 半径外的一律不算——「二十米外那栋楼里也许有绷带」不是现在能拿到的东西。
 */
export function containerSources(raw, options) {
  const radius = radiusOf(options);
  let cloth = 0;
  let dressing = 0;
  let boxes = 0;
  let nearest = null;
  for (const box of containersOf(raw)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    let hit = false;
    for (const item of lib.asList(box.items)) {
      if (isDressingItem(item)) {
        dressing += 1;
        hit = true;
        continue;
      }
      if (isRippableCloth(item)) {
        cloth += 1;
        hit = true;
      }
    }
    if (!hit) continue;
    boxes += 1;
    if (Number.isFinite(distance) && (nearest === null || distance < nearest)) nearest = distance;
  }
  return { cloth: cloth, dressing: dressing, boxes: boxes, nearest: nearest, radius: radius };
}

/**
 * 现场一共能拿到几份「布」：背包里的可撕衣物 + 附近容器里的可撕衣物 / 绷带 / 纱布。
 * 返回 0 就意味着「这人根本撕不出布」——任何找敷料、撕布条的派发都注定空转。
 */
export function clothSourceCount(raw, options) {
  const near = containerSources(raw, options);
  return carriedClothCount(raw) + near.cloth + near.dressing;
}

/** 到底有没有可能弄到敷料：包里已有现成的，或者现场还有一份布可撕可捡。 */
export function canObtainDressing(raw, options) {
  if (carriedDressingCount(raw) > 0) return true;
  return clothSourceCount(raw, options) > 0;
}

/** 一份给护栏和摘要共用的明细。 */
export function describe(raw, options) {
  const near = containerSources(raw, options);
  const carriedCloth = carriedClothCount(raw);
  const carriedDressing = carriedDressingCount(raw);
  const clothSource = carriedCloth + near.cloth + near.dressing;
  return {
    clothSource: clothSource,
    carriedCloth: carriedCloth,
    carriedDressing: carriedDressing,
    containerCloth: near.cloth,
    containerDressing: near.dressing,
    boxes: near.boxes,
    nearest: near.nearest,
    radius: near.radius,
    obtainable: carriedDressing > 0 || clothSource > 0
  };
}

/** 一句话说清补给现状（给浮字和日志用）。 */
export function sourceText(raw, options) {
  const info = describe(raw, options);
  if (info.carriedDressing > 0) return "包里有 " + info.carriedDressing + " 件敷料";
  if (info.clothSource > 0) {
    const inBoxes = info.containerCloth + info.containerDressing;
    return "可撕布料 " + info.clothSource + " 件（包里 " + info.carriedCloth + "，附近容器 " + inBoxes + "）";
  }
  return "撕不出布：包里 0 件可撕衣物，附近 " + info.radius + " 格内也没有可撕衣物或绷带";
}

/* ────────────────────────────────────────────────────────────────
 * 鞋：赤脚找鞋的唯一清点口径（与上面的敷料清点是同一件事的两半）
 *
 * 第 7 代的死因不在包扎：state.shoesCondition 全程 null，Foot_L / Foot_R
 * 一路 scratched 到 woundInfected，Foot_R 局部 health 0 —— 赤脚跑步把脚磨烂了。
 * 第 8 代 Joanna Dollar 开局又是赤脚（shoesCondition = null，脚还没伤）。
 * 所以「现场有没有能穿的鞋、哪双最值得穿」必须和「有没有布」一样可计算、可共享：
 * 判据只认引擎字段，绝不按「看着像鞋」猜 —— 背包里的长袜 Base.Socks_* 就不是鞋。
 *
 * 三件事在这里定义，技能（以及将来的护栏）读同一份：
 *   · isShoeItem —— 这到底是不是鞋（clothing.bodyLocation 的脚部槽位最权威）；
 *   · shoeScore  —— 哪双更值得穿（耐久比例为主，鞋底厚/护甲加分，破洞扣分，磨穿的算 0）；
 *   · shoeState  —— 现在脚上到底有没有鞋（shoesCondition 为 null 就是赤脚）。
 * ──────────────────────────────────────────────────────────────── */

/** 鞋的默认搜索半径（格）：比找布略大，因为鞋往往在卧室衣柜而不是手边货架。 */
const SHOE_RADIUS = 8;

/** 穿戴槽位里代表「脚」的写法：base:shoes / base:feet / base:foot。 */
const SHOE_SLOT_HINT = /shoes|feet|foot/i;
/** 全名里的鞋类特征：Base.Shoes_Black / Base.Boots_Combat / Trainers … */
const SHOE_TYPE_HINT = /shoes?_|boots?_|sneaker|trainer|sandal|slipper|footwear/i;
/** 名字里的鞋类特征（中文现场：运动鞋 / 靴子）。 */
const SHOE_NAME_HINT = /鞋|靴|sneaker|boot|shoe/i;
/** 名字像鞋但其实不是鞋的东西：鞋带、鞋垫。 */
const SHOE_NAME_REJECT = /鞋带|鞋垫|laces?\b|insole/i;

function shoeRadiusOf(options) {
  const opts = options || {};
  const value = Number(opts.maxDist);
  if (Number.isFinite(value) && value > 0) return value;
  const fromRadius = Number(opts.radius);
  if (Number.isFinite(fromRadius) && fromRadius > 0) return fromRadius;
  return SHOE_RADIUS;
}

/** 装备槽位（小写）；不是衣物或没有槽位信息时返回空串。 */
export function shoeSlotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "").toLowerCase();
}

/**
 * 这件东西能不能当鞋穿。
 * 顺序很重要：引擎给了 bodyLocation 就以它为准 —— 袜子是 base:socks，
 * 名字里的「鞋」在这条路上永远不该翻案；只有完全没槽位信息时才退回名字判据。
 */
export function isShoeItem(item) {
  if (!item) return false;
  const type = String(item.fullType || "");
  const name = String(item.name || "");
  const slot = shoeSlotOf(item);
  if (slot !== "") return SHOE_SLOT_HINT.test(slot);
  if (SHOE_NAME_REJECT.test(type) || SHOE_NAME_REJECT.test(name)) return false;
  if (SHOE_TYPE_HINT.test(type)) return true;
  return /^clothing$/i.test(String(item.category || "")) && SHOE_NAME_HINT.test(name);
}

/**
 * 这双鞋值不值得穿：0 分表示「穿了等于没穿」（只能穿一只脚的残鞋、已经磨穿）。
 * 主判据是耐久比例；鞋底越厚（conditionMax）越扛磨，护甲（clothing.armor）加分，
 * 破洞（clothing.holes）扣分。完全没有耐久数据时给中等分，既不盲信也不判死刑。
 */
export function shoeScore(item) {
  if (!isShoeItem(item)) return 0;
  const clothing = (item && item.clothing && typeof item.clothing === "object") ? item.clothing : {};
  const condition = Number(clothing.condition);
  const conditionMax = Number(clothing.conditionMax);
  const holes = Number(clothing.holes);
  const armor = Number(clothing.armor);

  let wear = 0.5;
  if (Number.isFinite(condition) && Number.isFinite(conditionMax) && conditionMax > 0) {
    wear = Math.min(1, Math.max(0, condition / conditionMax));
    // 磨穿的鞋和赤脚没区别：穿上去 shoesCondition 还会是 0，必须当 0 分。
    if (wear <= 0) return 0;
  }
  if (Number.isFinite(holes) && holes > 0 && wear <= 0.25) return 0;

  const maxDurability = Number.isFinite(conditionMax) && conditionMax > 0 ? conditionMax : 0;
  const armorValue = Number.isFinite(armor) && armor > 0 ? armor : 0;
  const holePenalty = Number.isFinite(holes) && holes > 0 ? holes : 0;
  return wear * 100 + maxDurability + armorValue * 4 - holePenalty * 15;
}

/** 一堆东西里最值得穿的那双；没有鞋就返回 null。 */
export function bestShoeOf(items) {
  let best = null;
  let bestScore = 0;
  for (const item of lib.asList(items)) {
    const score = shoeScore(item);
    if (score <= 0) continue;
    if (best === null || score > bestScore) {
      best = item;
      bestScore = score;
    }
  }
  return best === null ? null : { item: best, score: bestScore };
}

/**
 * 脚上到底有没有鞋。三态，故意不压成布尔：
 *   known=false → 快照里根本没有这个字段，判不出来（不许因此断定赤脚，也不许断定穿好了）；
 *   condition=null → 引擎明说没穿鞋；
 *   condition>0   → 穿着鞋，耐久还剩这么多；== 0 就是磨穿了。
 */
export function shoeState(raw) {
  const state = (raw || {}).state || {};
  const value = state.shoesCondition;
  if (value === undefined) return { known: false, condition: null };
  if (value === null) return { known: true, condition: null };
  const number = Number(value);
  if (!Number.isFinite(number)) return { known: false, condition: null };
  return { known: true, condition: number };
}

/** 现在脚上确实穿着一双还能用的鞋吗。 */
export function shoesOn(raw) {
  const info = shoeState(raw);
  return info.known && info.condition !== null && info.condition > 0;
}

/** 现场（背包 + 半径内容器）有几双能穿的鞋。0 就是「附近真的没有鞋」，别派人空跑。 */
export function shoeSourceCount(raw, options) {
  const radius = shoeRadiusOf(options);
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (shoeScore(item) > 0) count += 1;
  }
  for (const box of containersOf(raw)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    for (const item of lib.asList(box.items)) {
      if (shoeScore(item) > 0) count += 1;
    }
  }
  return count;
}

/** 一句话说清脚的现状（给浮字和回报用）。 */
export function shoeText(raw, options) {
  const info = shoeState(raw);
  if (info.known && info.condition !== null && info.condition > 0) {
    return "脚上有鞋（耐久 " + Math.round(info.condition) + "）";
  }
  if (info.known && info.condition === 0) return "鞋已经磨穿了，等于赤脚";
  const sources = shoeSourceCount(raw, options);
  if (sources > 0) return "赤脚，附近有 " + sources + " 双能穿的鞋";
  return "赤脚，附近 " + shoeRadiusOf(options) + " 格内没有能穿的鞋";
}

export const CONSTANTS = {
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  SHOE_RADIUS: SHOE_RADIUS
};
