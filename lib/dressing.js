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
 *
 * ── 第 10 代：虚报布源同样杀死人，只是死法更慢 ──────────────────
 * 现场遥测：背包里 Base.Socks_Long（长袜，category Clothing，
 *          clothing.bodyLocation = "base:socks"，**没有 rippable 字段**）。
 *          对着它连点四次右键菜单，可选项只有「制作 / 检查 / 穿上 / 扔掉」，
 *          根本没有「撕开衣服」—— 它撕不成布。
 *          但名字兜底里写着 sock，于是 clothSourceCount = 1，
 *          guard 的 hasClothSources 恒真、永远不进冷却，每轮都派 make_bandage；
 *          血 60% → 43% → 29% → 15% → 0。
 *
 * ── 第 18 代：兜底从「猜」改成「白名单」─────────────
 * 第 10 代只把 sock 从一条正则里删掉，兜底仍然靠「看着像衣服」的类型词
 * （shirt / pants / jeans …）在猜——同一条长袜换个名字照样能混进来，
 * 而任何一件只写名字的穿戴件都可能把「手边有布」判成真，让自救空转。
 * → 兜底只认**真正能撕的布制品**：抹布 DishCloth、毛巾 Towel、床单 Sheet、
 *   枕套 Pillowcase、破布 Rag。其余一律不算布，除非引擎自己给了
 *   rippable === true 或 "RipClothing"（引擎最权威，显式标记照旧生效）。
 *   硬拒绝排在最前，且覆盖中英双写：袜 / 鞋 / 手套 / 帽 / 夹克 / 雨衣 / 皮革，
 *   外加 Wound 衣物（第 6 代那两件撕不动的伤口贴图）。
 *
 * ── 第 20 代（本次改的）：两个「假敷料 / 假零布源」，一正一反要了两条命 ──
 * 现场真值：Foot_R bleeding:true、bandaged:false、bleedingTime 8.49、pain 39.83，
 *          血 57% → 46.6%；bandage 原语回 untreatedForLackOfBandages:[Foot_R, Foot_L]；
 *          背包里唯一真布源是穿在身上的「衬衫 (伐木工)」，
 *          它写的是 **rippableWorn:"RipClothing"**（不是 rippable）。
 * 一、**假敷料**：Base.Bandage_LeftHand / Base.Bandage_LeftHand_Blood 是缠在手上的
 *    绷带**贴图**（category Clothing、bodyLocation base:bandage、equipped:true、weight 0）。
 *    名字里有 bandage，于是 isDressingItem 认它们 → carriedDressingCount = 2 → 
 *    guard 以为手里有绷带，每帧直接下 bandage 原语，把「去找布」这条路整条关上，
 *    人一路流到 46.6% 而没有任何搜索在跑。
 *    → isDressingItem 从此排除**穿在身上的**和槽位是 base:bandage 的贴图：
 *      穿在身上的东西拿不下来、也用不上，它不是敷料。
 * 二、**假零布源**：clothLikeItem 对 equipped === true 一律 false（第 10 / 18 代用命换来的：
 *    穿上的长袜撕不动），可引擎给真正能撕的穿戴件写的是 rippableWorn。
 *    旧判据只看 rippable → 身上唯一的布被判成 0 件 → guard 判「零布源」，闭嘴。
 *    → isRippableCloth 先认 rippableWorn（引擎显式标记，穿在身上也算布），
 *      再走原来的 rippable / 白名单三档。名字兜底对穿戴件仍然一律拒绝 ——
 *      「看着像衣服」永远不许再当布。
 *
 * 口径（宁可少数不许虚报，但也绝不许把真布判没了）：
 *   · rippableWorn 显式为 true / "RipClothing" → 是布（穿在身上的可撕衣物）；
 *   · rippable 显式为 true / "RipClothing" → 是布（拿在手里 / 在容器里的）；
 *   · rippable 显式为 false 或其他非空值 → 不是布（第 6 代 Wound 衣物的教训）；
 *   · rippable 字段整个缺失 → 先过硬拒绝，再只认白名单布制品，穿在身上的不算；
 *   · 现成敷料：medical.canBandage 为真，或名字/全名里带绷带纱布碎布里字样，
 *     **但穿在身上的不算、槽位是 base:bandage 的贴图不算**；
 *   · 范围：背包全算，容器只算 radius 以内（默认 8 格）。
 */

/** 默认搜索半径（格）：和 guard 的容器半径同口径。 */
const CONTAINER_RADIUS = 8;

/** 能直接当敷料用的名字特征（引擎的 medical.canBandage 之外的口子）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/**
 * 名字兜底的白名单（第 18 代）：只有这几样布制品，在引擎没给 rippable 字段时才算布。
 * Base.DishCloth 抹布就是第 9 代用命换来的那一条，必须留着；
 * 但白名单之外的一切（长袜、手套、雨衣 …）都不再靠「像衣服」被猜成布。
 */
const CLOTH_ALLOW_TYPE =
  /dish_?cloth|towel|pillow_?case|(^|[._\s])sheets?([._\s]|$)|(^|[._\s])rags?([._\s]|$)/i;
const CLOTH_ALLOW_NAME = /抹布|毛巾|浴巾|床单|枕套|枕巾|破布|碎布/i;

/**
 * 硬拒绝（第 10 / 18 代）：名字里带这些的一律不算布，且**优先于白名单**。
 * 现场依据：长袜 Base.Socks_Long 的右键菜单里没有「撕开衣服」，只有
 * 制作 / 检查 / 穿上 / 扔掉。它还会被穿上、被换，但永远撕不出布条。
 * 拆两行：穿戴类 + 防水硬壳类（撕不动或撕了没用），再带上 Wound 衣物。
 */
const CLOTH_HARD_REJECT_A =
  /sock|tights|stocking|nylon|\bshoe|boot|sneaker|trainer|sandal|slipper|glove|mitten|\bhat\b|\bcap\b|helmet|mask/i;
const CLOTH_HARD_REJECT_B =
  /rain|leather|jacket|coat|apron|belt|wound|\bbag\b|backpack|袜|鞋|靴|手套|帽|头盔|口罩|雨衣|夹克|外套|大衣|皮革|腰带|背包|伤口/i;

/** 槽位是这里的，是「绷带贴图」而不是能用的绷带（第 20 代）。 */
const BANDAGE_SLOT_HINT = /bandage/i;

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

/** 这件东西是不是「穿在身上 / 缠在身上」的贴图（第 20 代）。 */
function wornOverlay(item) {
  if (!item) return false;
  if (item.equipped === true) return true;
  const clothing = item.clothing;
  if (clothing && typeof clothing === "object") {
    if (BANDAGE_SLOT_HINT.test(String(clothing.bodyLocation || ""))) return true;
  }
  return false;
}

/**
 * 这件东西能不能**现在**拿来包伤口（绷带 / 创可贴 / 纱布 / 碎布条）。
 *
 * 第 20 代：穿在身上的、槽位是 base:bandage 的贴图一律不算。
 * Base.Bandage_LeftHand 这种 weight 0 的穿戴件名字里带 bandage，
 * 旧判据把它当成「手里有两卷绷带」，于是 guard 干脆不去找布，只反复下 bandage 原语，
 * 人一路流血。穿在身上的东西拿不下来、也用不上 —— 它不是敷料。
 */
export function isDressingItem(item) {
  if (!item) return false;
  if (wornOverlay(item)) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/**
 * 这件东西像不像一块「能撕出布条的布」（名字兜底，不看引擎标记）。
 * 第 9 代：Base.DishCloth 既没 clothing 也没 rippable，全靠这一条才认得出来。
 * 第 10 / 18 代：硬拒绝排在最前面，白名单只收真正能撕的布制品 ——
 * 长袜就是被「看着像衣服」的旧兜底误判成布的，从此它进不来。
 * 第 20 代：穿在身上的继续不认 —— 这一档只管「没被引擎标记」的东西，
 *          引擎显式给了 rippableWorn 的穿戴件走 isRippableCloth 的第一档。
 */
export function clothLikeItem(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  const type = String((item && item.fullType) || "");
  const name = String((item && item.name) || "");
  const text = type + " " + name;
  if (CLOTH_HARD_REJECT_A.test(text)) return false;
  if (CLOTH_HARD_REJECT_B.test(text)) return false;
  if (CLOTH_ALLOW_TYPE.test(type)) return true;
  return CLOTH_ALLOW_NAME.test(name);
}

/**
 * 穿在身上的可撕衣物：引擎写的是 rippableWorn（"RipClothing" 或 true）。
 * 第 20 代：这是「衬衫 (伐木工)」—— 现场唯一的真布源 —— 唯一的入口。
 */
export function isWornRippableCloth(item) {
  if (!item) return false;
  if (!item.rippableWorn) return false;
  if (item.rippableWorn === true) return true;
  return String(item.rippableWorn) === "RipClothing";
}

/**
 * 这件东西能不能撕成布条。顺序是四代用命换来的：
 *   1) rippableWorn 显式 true / "RipClothing" → 能撕，穿在身上也算（第 20 代）；
 *   2) rippable 显式 true / "RipClothing" → 能撕（引擎最权威）；
 *   3) rippable 显式 false 或其他非空值 → 绝不能撕（第 6 代那两件 Wound 衣物）；
 *   4) 只有 rippable 字段整个缺失时，才用白名单认布制品 —— 抹布在这一档，
 *      长袜也在这一档，但它被硬拒绝挡掉了（现场验证：右键菜单里没有「撕开衣服」）。
 */
export function isRippableCloth(item) {
  if (!item) return false;
  if (isWornRippableCloth(item)) return true;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  if (item.rippable !== undefined && item.rippable !== null && item.rippable !== "") return false;
  return clothLikeItem(item);
}

/** 背包里有几件可撕衣物 / 布制品（含身上穿着的可撕衣物，第 20 代）。 */
export function carriedClothCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isRippableCloth(item)) count += 1;
  }
  return count;
}

/** 身上穿着的可撕衣物有几件（guard 用来说清「布在身上还是在地上」）。 */
export function wornClothCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (item && item.equipped === true && isWornRippableCloth(item)) count += 1;
  }
  return count;
}

/** 背包里有几件现成敷料（穿在身上的贴图不算，第 20 代）。 */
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
 * 现场一共能拿到几份布：背包里的可撕衣物 / 布制品（含身上穿着的）+ 附近容器里的同类与现成敷料。
 * 返回 0 意味着「这人根本撕不出布」，任何找敷料的派发都注定空转；
 * 反过来，这个值也不许把撕不成的东西（长袜、手上缠的绷带贴图）算进来 ——
 * 第 10 / 18 / 20 代就是虚报或漏报这一份布，让自救在空转里把血耗到 0。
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
    wornCloth: wornClothCount(raw),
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
    return "可撕布料 " + info.clothSource + " 件（包里/身上 " + info.carriedCloth
      + "，其中穿着 " + info.wornCloth + "，附近 " + inBoxes + "）";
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

/* ────────────────────────────────────────────────────────────────
 * 光脚本身：第 11 代的死法是「光脚全速跑 → 脚磨烂 → 只能慢走 → 被追上」。
 *
 * 现场实测：血量 100% → 93.9%，Foot_L（health 90.87 / pain 7.04）与
 * Foot_R（health 82.95 / pain 4.52）双双 scratched = true，状态被系统标成
 * 「赤脚磨伤(只能慢走)」；而 state.shoesCondition 是 null —— 鞋根本没有。
 * 也就是说每一条撤离动作都带着 run:true，每跑一步都在把脚往那条死路上推。
 *
 * 所以「现在是不是光脚」「光脚的脚现在有多危险」必须和上面的敷料清点、找鞋清点一样，
 * 是一个可计算、可共享、只认引擎字段的事实：
 *   · barefootOf —— 唯一的光脚判据：state.shoesCondition 为 null（引擎明说没穿鞋），
 *                   或快照里直接给了 state.barefoot === true。
 *                   字段整个缺失不算光脚 —— 不许凭缺失猜，也不许凭缺失断定没事。
 *   · footAtRisk —— 光脚 + 脚下这一带真的有东西（12 格内有僵尸，或身体正带着奔跑意图）。
 *                   反射层据此把「继续跑」降级成慢走：宁可慢，也别把脚磨烂。
 * ──────────────────────────────────────────────────────────────── */

/**
 * 判定「脚下这一带有人」的半径（格）：与 reflex/guard 派 find_shoes 的口径同一个数，
 * 也正好是「鼻子能闻到」的距离 —— 12 格之外的僵尸还不需要为它省脚。
 */
const FOOT_RISK_RANGE = 12;

/** 最近僵尸的距离（格）。只认真正的 number：Number(null) === 0 的老债不许再犯。 */
export function nearestZombieOf(raw) {
  const state = (raw || {}).state || {};
  let best = Infinity;
  for (const zombie of lib.asList(state.nearestZombies)) {
    if (!zombie) continue;
    const distance = typeof zombie.distance === "number" && Number.isFinite(zombie.distance)
      ? zombie.distance
      : null;
    if (distance !== null && distance < best) best = distance;
  }
  return best;
}

/**
 * 身体此刻是不是带着「奔跑意图」。
 * 桥把意图写成 control.intent.params.run = true；技能自己的导航可能再包一层
 * params.params.run。另外 state.running === true 也算 —— 反正都是「这一步会跑起来」。
 */
export function runIntentOf(raw) {
  const root = raw || {};
  const intent = (root.control || {}).intent;
  if (intent && typeof intent === "object") {
    const params = (intent.params && typeof intent.params === "object") ? intent.params : {};
    if (params.run === true) return true;
    const inner = (params.params && typeof params.params === "object") ? params.params : {};
    if (inner.run === true) return true;
  }
  return (root.state || {}).running === true;
}

/**
 * 现在是不是光着脚。
 * 两个判据都只认引擎：state.barefoot === true，或 state.shoesCondition === null。
 * 字段缺失（undefined）不算光脚 —— 缺数据不许凭空把人降成慢走。
 */
export function barefootOf(raw) {
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return true;
  return state.shoesCondition === null;
}

/**
 * 光脚的脚现在有多危险：光脚 + （12 格内有僵尸 或 身体带着奔跑意图）。
 * 这是「不穿鞋不许全速跑」这条反射唯一的判据，也是「该不该顺手找双鞋」的依据。
 */
export function footAtRisk(raw) {
  if (!barefootOf(raw)) return false;
  if (runIntentOf(raw)) return true;
  return nearestZombieOf(raw) < FOOT_RISK_RANGE;
}

export const CONSTANTS = {
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  SHOE_RADIUS: SHOE_RADIUS,
  FOOT_RISK_RANGE: FOOT_RISK_RANGE
};
