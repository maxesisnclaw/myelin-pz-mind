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
 * 「能不能拿到布」必须是一个可计算、可共享的事实，而不是每一处的猜测。
 *
 * ── 第 9 代：一条字符串判据把最后一根救命稻草判成了垃圾 ──────────
 * 现场遥测：背包里有 {"fullType":"Base.DishCloth","name":"抹布","category":"Item",
 *          "weight":0.3,"drainable":{"usesLeft":1}}；
 *          bandage{emergency:true} 连续回 untreatedForLackOfBandages；
 *          make_bandage 直接报「附近没有能撕成布条的衣服」；
 *          四处流血从 42.5% 一路流到 0.4%。
 * 病因：这件抹布**既没有 clothing 字段，也没有 rippable 字段**。
 *      isRippableCloth 只认 rippable === true → 抹布记 0；
 *      clothSourceCount 因此是 0 → guard 判「现场零布源」→ 闭嘴，从此再没派过活。
 * 所以名字兜底必须存在：宁可少数不许虚报，但也绝不许把真布判没了。
 *
 * ── 第 10 代：虚报布源同样杀死人，只是死法更慢 ──────────────────
 * 现场遥测：背包里 Base.Socks_Long（长袜，category Clothing，
 *          clothing.bodyLocation = "base:socks"，**没有 rippable 字段**）。
 *          对着它连点四次右键菜单，可选项只有「制作 / 检查 / 穿上 / 扔掉」，
 *          根本没有「撕开衣服」—— 它撕不成布。
 *          但 clothLikeItem 的名字兜底正则里写着 sock，于是 clothSourceCount = 1，
 *          guard 的 hasClothSources 恒真、永远不进冷却，每轮都派 make_bandage；
 *          bandage 一直回「无敷料」，右臂 + 颈部两处流血，
 *          血 60% → 43% → 29% → 15% → 0。
 * 也就是说：**虚报一份布，等于让自救在空转里把命耗光。**
 * → 新增一道硬拒绝（优先于所有名字兜底）：袜、鞋、手套、帽、头盔、
 *   夹克、外套、雨衣、皮革、围裙之外的硬壳件，一律不算布。
 *   引擎显式说 rippable 的仍然算（引擎最权威），没标记的一律按上面的硬拒绝走。
 *
 * 口径（宁可少数不许虚报，但也绝不许把真布判没了）：
 *   · rippable 显式为 true / "RipClothing" → 是布（引擎说了算）；
 *   · rippable 显式为 false 或其他非空值 → 不是布（第 6 代 Wound 衣物的教训）；
 *   · rippable 字段整个缺失 → 才用全名/名字兜底认布制品，
 *     并且必须先过硬拒绝（袜子这一档就是第 10 代的教训），穿在身上的不算；
 *   · 现成敷料：medical.canBandage 为真，或名字/全名里带绷带纱布碎布里字样；
 *   · 范围：背包全算，容器只算 radius 以内（默认 8 格）。
 */

/** 默认搜索半径（格）：和 guard 的容器半径同口径。 */
const CONTAINER_RADIUS = 8;

/** 能直接当敷料用的名字特征（引擎的 medical.canBandage 之外的口子）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/**
 * 布制品的名字特征（第 9 代新增）。只在引擎没给 rippable 字段时启用。
 * Base.DishCloth 就是这一类：它既不是 Clothing 也没有 rippable，但它是货真价实的抹布。
 * 拆成几条正则，纯粹是为了每行都短到能一眼看完。
 * 注意（第 10 代）：sock / tights / stocking **已从这里移除** —— 长袜撕不成布，
 * 留着它就会把「手边有布」这件事判成真，自救从此空转。
 */
const CLOTH_TYPE_HINT =
  /dishcloth|dish_cloth|(^|[._\s])rag(s)?([._\s]|$)|towel|pillowcase|curtain|sheet/i;
const CLOTH_TYPE_HINT_B =
  /tshirt|t-shirt|shirt|blouse|sweater|hoodie|jeans|trousers|pants|shorts|skirt|dress|underwear/i;
const CLOTH_NAME_HINT = /抹布|毛巾|浴巾|床单|枕巾|窗帘|手帕|衬衫|T恤|背心|毛衣|卫衣|牛仔|裤|裙|内衣/i;

/**
 * 硬拒绝（第 10 代）：名字里带这些的一律不算布，且**优先于所有名字兜底**。
 * 现场依据：长袜 Base.Socks_Long 的右键菜单里没有「撕开衣服」，只有
 * 制作 / 检查 / 穿上 / 扔掉。它还会被穿上、被换，但永远撕不出布条。
 * 拆两行：穿戴类 + 防水硬壳类（撕不动或撕了没用）。
 */
const CLOTH_HARD_REJECT_A =
  /sock|tights|stocking|\bshoe|boot|sneaker|trainer|glove|mitten|\bhat\b|\bcap\b|helmet|mask/i;
const CLOTH_HARD_REJECT_B =
  /rain|leather|jacket|coat|apron|belt|\bbag\b|backpack|袜|鞋|靴|手套|帽|头盔|口罩|雨衣|皮革|外套|大衣|腰带|背包/i;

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

function textOf(item) {
  const type = String((item && item.fullType) || "");
  return type + " " + String((item && item.name) || "");
}

/** 这件东西能不能直接包伤口（绷带 / 创可贴 / 纱布 / 碎布条）。 */
export function isDressingItem(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/**
 * 这件东西像不像一块「能撕出布条的布」（名字兜底，不看引擎标记）。
 * 第 9 代：Base.DishCloth 既没 clothing 也没 rippable，全靠这一条才认得出来。
 * 第 10 代：硬拒绝必须排在最前面 —— 长袜就是被兜底误判成布的。
 */
export function clothLikeItem(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  const text = textOf(item);
  if (CLOTH_HARD_REJECT_A.test(text)) return false;
  if (CLOTH_HARD_REJECT_B.test(text)) return false;
  if (CLOTH_TYPE_HINT.test(text)) return true;
  if (CLOTH_TYPE_HINT_B.test(text)) return true;
  return CLOTH_NAME_HINT.test(String((item && item.name) || ""));
}

/**
 * 这件东西能不能撕成布条。顺序是两代用命换来的：
 *   1) rippable 显式 true / "RipClothing" → 能撕（引擎最权威）；
 *   2) rippable 显式 false 或其他非空值 → 绝不能撕（第 6 代那两件 Wound 衣物）；
 *   3) 只有 rippable 字段整个缺失时，才用名字认布制品 —— 抹布在这一档，
 *      长袜也在这一档，但它在第 10 代被硬拒绝挡掉了（现场验证：撕不成布）。
 */
export function isRippableCloth(item) {
  if (!item) return false;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  if (item.rippable !== undefined && item.rippable !== null && item.rippable !== "") return false;
  return clothLikeItem(item);
}

/** 背包里有几件可撕衣物 / 布制品。 */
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
 * 附近容器里的补给：可撕衣物几件、现成敷料几件、装着这些东西的容器有几个。
 * 半径外的一律不算 ——「二十米外那栋楼里也许有绷带」不是现在能拿到的东西。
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
 * 现场一共能拿到几份布：背包里的可撕衣物 / 布制品 + 附近容器里的同类与现成敷料。
 * 返回 0 意味着「这人根本撕不出布」，任何找敷料的派发都注定空转；
 * 反过来，这个值也不许把撕不成的东西（长袜）算进来 —— 第 10 代就是虚报这一份布，
 * 让自救在空转里把血耗到 0。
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
    return "可撕布料 " + info.clothSource + " 件（包里 " + info.carriedCloth + "，附近 " + inBoxes + "）";
  }
  return "撕不出布：包里 0 件，附近 " + info.radius + " 格内也没有可撕衣物或绷带";
}

/* ────────────────────────────────────────────────────────────────
 * 鞋：赤脚找鞋的口径，与上面敷料清点是同一件事的两半。
 *
 * 第 7 代的死因不在包扎：shoesCondition 全程 null，Foot_L / Foot_R 一路 scratched
 * 到 woundInfected，Foot_R 局部 health 0 —— 赤脚跑步把脚磨烂了。
 * 第 10 代又重演了一遍：赤脚跑了 150 格，脚磨伤后只能慢走，逃不掉也打不着，
 * 最后被咬在脖子上失血而死。
 * 所以「现场有没有鞋、哪双值得穿」必须同样可计算可共享：
 * 判据只认引擎字段，绝不按「看着像鞋」猜 —— 背包里的长袜 Base.Socks_* 就不是鞋。
 * ──────────────────────────────────────────────────────────────── */

/** 鞋的默认搜索半径（格）：比找布略大，鞋往往在卧室衣柜而不是手边货架。 */
const SHOE_RADIUS = 8;

/** 穿戴槽位里代表「脚」的写法：base:shoes / base:feet / base:foot。 */
const SHOE_SLOT_HINT = /shoes|feet|foot/i;
/** 全名里的鞋类特征：Base.Shoes_Black / Base.Boots_Combat / Trainers … */
const SHOE_TYPE_HINT = /shoes?_|boots?_|sneaker|trainer|sandal|slipper|footwear/i;
/** 名字里的鞋类特征（中文现场：运动鞋 / 靴子）。 */
const SHOE_NAME_HINT = /鞋|靴|sneaker|boot|shoe/i;
/** 名字像鞋其实不是鞋：鞋带、鞋垫。 */
const SHOE_REJECT = /鞋带|鞋垫|laces?\b|insole/i;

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
 * 引擎给了 bodyLocation 就以它为准 —— 袜子是 base:socks，名字里的「鞋」不该翻案；
 * 只有完全没有槽位信息时，才退回全名 / 名字判据。
 */
export function isShoeItem(item) {
  if (!item) return false;
  if (shoeSlotOf(item) !== "") return SHOE_SLOT_HINT.test(shoeSlotOf(item));
  const type = String(item.fullType || "");
  const name = String(item.name || "");
  if (SHOE_REJECT.test(type) || SHOE_REJECT.test(name)) return false;
  if (SHOE_TYPE_HINT.test(type)) return true;
  return /^clothing$/i.test(String(item.category || "")) && SHOE_NAME_HINT.test(name);
}

/**
 * 这双鞋值不值得穿：0 分表示「穿了等于没穿」（已经磨穿的残鞋）。
 * 主判据是耐久比例；鞋底越厚（conditionMax）越扛磨，护甲加分，破洞扣分。
 */
export function shoeScore(item) {
  if (!isShoeItem(item)) return 0;
  const clothing = item && item.clothing && typeof item.clothing === "object" ? item.clothing : {};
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
 *   known=false → 快照里没有这个字段，判不出来（不许因此断定赤脚）；
 *   condition=null → 引擎明说没穿鞋；
 *   condition>0 → 穿着鞋，耐久还剩这么多；== 0 就是磨穿了。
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

/** 现场（背包 + 半径内容器）有几双能穿的鞋。0 就是附近真的没有鞋，别派人空跑。 */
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
