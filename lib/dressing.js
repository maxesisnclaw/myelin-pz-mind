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

export const CONSTANTS = { CONTAINER_RADIUS: CONTAINER_RADIUS };
