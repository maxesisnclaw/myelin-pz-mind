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
 *
 * ── 第 10 / 18 代：虚报布源同样杀死人，只是死法更慢 ──────────────
 * 长袜 Base.Socks_Long 的右键菜单里根本没有「撕开衣服」，却被「看着像衣服」的名字兜底
 * 判成布源 → guard 的 hasClothSources 恒真、永远不进冷却 → 血 60%→43%→29%→15%→0。
 * 于是兜底改成白名单，硬拒绝（袜 / 鞋 / 手套 / 帽 / 雨衣 / 皮革 / 腰带 …）排在最前。
 *
 * ── 第 20 代：两个「假敷料 / 假零布源」，一正一反要了两条命 ──────
 * 一、Base.Bandage_LeftHand / _Blood 是缠在手上、equipped:true、bodyLocation base:bandage、
 *    weight 0 的**绷带贴图**，名字里有 bandage 就被算成敷料 → carriedDressingCount=2 →
 *    guard 以为手里有绷带，每帧直接下 bandage 原语，把「去找布」整条路关上。
 *    → isDressingItem 从此排除穿在身上的、槽位是 base:bandage 的贴图。
 * 二、真正能撕的穿戴件，引擎写的是 rippableWorn:"RipClothing"，旧判据只看 rippable，
 *    于是身上唯一的布被判成 0 件。→ 先认 rippableWorn。
 *
 * ── 第 21 代：判据太严，把「能撕的衣服」整片判没了 ──────────────
 * 现场真值：state.injuries 里 Foot_L 与 Foot_R 双双 scratched:true、bandaged:false、
 *          woundInfected:true、health:0（脚已经烂到 0 血），血 57% → 42.6%；
 *          bandage 原语回 untreatedForLackOfBandages:[Foot_L,Foot_R]（包里没有布条了）；
 *          背包 11 件：Base.Boxers_White（equipped）、Base.Garter、Base.Hat_Sweatband ×2、
 *          Base.Belt2 ×2（一件 equipped）、两张绷带贴图、身份证、钥匙圈、一块猪排。
 * 病因：这些衣物**都没有 rippable / rippableWorn 字段**，名字也进不了白名单
 *      （hat / belt 还在硬拒绝里），于是 carriedClothCount = 0 →
 *      guard 的 dressingCounts 判「现场零布源」→ 4Hz 只写一笔 idle、一次都没派 make_bandage。
 * → 判据从「猜它像不像布」改成「它是不是一件可以试着撕的衣物」：
 *      有穿戴槽位、槽位不是 base:bandage、引擎没有显式 rippable:false 的都算候选。
 *   新增统一判据 isTearCandidate，isRippableCloth 收敛到它，
 *   carriedClothCount / wornClothCount / clothSourceCount 因此都能看见这几件候选。
 *   排序收进 tearOrder：没穿在身上的先撕，穿在身上的排后面，内衣最后。
 *
 * ── 第 22 代（本次改的）：候选太宽，于是四次盲探全撞空 ────────────
 * 现场实测 —— 对「任何衣物」都去扫右键菜单找「撕开衣服」，四次全空，
 * 而且菜单里满是长得像的项：
 *   袜带   (itemId 553402069) path[3] = onPlaceItemOnGround
 *   皮带   (644974478)        path[1] = onWearItems / path[2] = ISEntityUI.OpenHandcraftWindow
 *                             path[4] = onPlaceItemOnGround / path[5] = 子菜单头
 *   穿着中四角裤 (735792996)   path[3] = 「放置物品」
 * 结论：**「撕开衣服」不是每件衣物都有**，只有布料类（棉花 / 布）才出现在菜单里，
 *      而且索引每次都不同。第 21 代「有槽位就算候选」的宽判据就是这四次空转的来源。
 * → 新增一道材质白名单（只在**真正可撕**的东西上花探针）：
 *      · TEARABLE_TYPE_HINT：Boxers / Tshirt / Shirt / Dress / Skirt / Socks / Sheet /
 *        Towel / Scarf / Sweater / Pants / Underwear / Blanket / PillowCase / DishCloth …；
 *      · TEARABLE_REJECT：皮革 / 金属 / 皮带 / 袜带 / 防汗带 / 腰带 / 手套 / 鞋 / 盔 / 伤口贴图。
 *    isTearableCloth  = 过白名单；tearableClothCandidates 给出背包里的候选（含 id/name/
 *    equipped/fullType/order），tearableClothCount 给它一个数。
 *    isTearCandidate 保持第 21 代的宽口径不动（别的技能仍按宽口径判断「有没有布源」），
 *    撕不撕得动由 skills/make_bandage.js 逐个索引比对 fn 去确认。
 *    另外把 RippedSheets 认成真敷料 —— 撕下来的布条就是绷带，以前它既不算敷料也不算布。
 *
 * ── 第 22 代（本次新增的下半段）：这条链的**终点判据** ────────────
 * 现场全过程：开局赤脚（shoesCondition null）→ 五百多格 → Foot_L / Foot_R
 * 从 scratched 走到 health:0 + woundInfected:true → 每回合掉 2~3% 血 →
 * bandage 回 untreatedForLackOfBandages → 背包里只剩四角裤 / 袜带 / 皮带 /
 * 防汗带 / 手上旧绷带贴图，**全都没有「撕开衣服」** → 血 7.7% 归零。
 * 也就是说脚一烂到 health:0 + 感染，这一世已经没有翻盘动作了；能救命的窗口
 * 只有「磨穿之前把鞋穿上」。所以新增 footDeathRisk / footDeathParts / footDeathNote，
 * 给 reflex/guard 一个能在任何动作之前先问一句的判据。
 *
 * 口径（宁可少数不许虚报，但也绝不许把真布判没了）：
 *   · 绷带贴图不是布，也不是敷料；
 *   · 引擎显式 rippable:false 不是布；
 *   · 引擎显式可撕（rippable / rippableWorn）是布，穿在身上也算；
 *   · 有穿戴槽位的衣物一律算「可以试着撕」的候选（撕没撕成由技能回读验收）；
 *   · **可撕的棉布类**另有 isTearableCloth 白名单，皮带 / 袜带 / 皮革 / 金属不算；
 *   · 现成敷料：medical.canBandage 为真，或名字/全名里带绷带纱布碎布里 / RippedSheets，
 *     **但穿在身上的不算、槽位是 base:bandage 的贴图不算**；
 *   · 范围：背包全算，容器只算 radius 以内（默认 8 格）。
 */

/** 默认搜索半径（格）：和 guard 的容器半径同口径。 */
const CONTAINER_RADIUS = 8;

/** 能直接当敷料用的名字特征（引擎的 medical.canBandage 之外的口子）。 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/**
 * 名字兜底的白名单：只有这几样布制品，在既没有引擎标记、又没有穿戴槽位时才算布。
 * Base.DishCloth 抹布就是第 9 代用命换来的那一条，必须留着。
 */
const CLOTH_ALLOW_TYPE =
  /dish_?cloth|towel|pillow_?case|(^|[._\s])sheets?([._\s]|$)|(^|[._\s])rags?([._\s]|$)/i;
const CLOTH_ALLOW_NAME = /抹布|毛巾|浴巾|床单|枕套|枕巾|破布|碎布/i;

/**
 * 没有穿戴槽位、也没有引擎标记时的硬拒绝（第 18 / 21 代）。
 * 第 21 代起，带 bodyLocation 的衣物不再走这里（它走 isTearCandidate 的候选档），
 * 这一档只拦「名字看着像布其实不是布」的零散物品：鞋、手套、雨衣、皮革、伤口贴图。
 */
const CLOTH_HARD_REJECT_A =
  /sock|tights|stocking|nylon|\bshoe|boot|sneaker|trainer|sandal|slipper|glove|mitten|\bhat\b|\bcap\b|helmet|mask/i;
const CLOTH_HARD_REJECT_B =
  /rain|leather|jacket|coat|apron|belt|wound|袜|鞋|靴|手套|帽|头盔|口罩|雨衣|夹克|外套|大衣|皮革|腰带|伤口/i;

/** 槽位是这里的，是「绷带贴图」而不是能用的绷带，也不是布（第 20 代）。 */
const BANDAGE_SLOT_HINT = /bandage/i;

/** 引擎的「可以撕成布条」写法。 */
const RIP_CLOTHING = "RipClothing";

/** category 是这些的，就算衣物（引擎写的就是 Clothing）。 */
const CLOTHING_CATEGORY = /^(clothing|clothes|apparel|garment)$/i;

/**
 * 第 22 代：**真正可撕**的棉布类衣物（fullType 白名单）。
 * 现场依据：袜带 / 皮带 / 穿着中的四角裤的右键菜单里全都没有「撕开衣服」，
 * 只有 onPlaceItemOnGround / onWearItems / ISEntityUI.OpenHandcraftWindow / 子菜单头。
 */
const TEARABLE_TYPE_HINT =
  /boxer|t_?shirt|shirt|blouse|dress|skirt|sock|sheet|towel|scarf|sweater|jumper|cardigan|sweatshirt|hoodie|pants|trouser|jeans|shorts|underwear|panties|robe|camisole|tank_?top|\bvest\b|blanket|pillow_?case|dish_?cloth|(^|[._\s])rags?([._\s]|$)/i;

/** 第 22 代：中文名字口径（引擎字段缺失时兜底）。 */
const TEARABLE_NAME_HINT =
  /四角裤|内裤|T恤|恤|衬衫|连衣裙|裙子|短裙|长裙|袜子|长袜|床单|毛巾|浴巾|抹布|围巾|毛衣|背心|裤子|长裤|短裤|枕头|窗帘|破布|碎布/i;

/**
 * 第 22 代：**一定没有「撕开衣服」**的东西 —— 皮革 / 金属 / 皮带 / 袜带 /
 * 防汗带 / 腰带 / 手套 / 鞋 / 头盔 / 口罩 / 伤口贴图。
 * 这些不是「省一点探针」，是现场四次空撞的当事物，一律不进候选池。
 */
const TEARABLE_REJECT =
  /leather|metal|chainmail|\bbelt\b|garter|sweatband|waistband|suspender|strap|harness|kevlar|armor|helmet|mask|glove|mitten|\bboot|shoe|sneaker|glasses|goggles|watch|jewel|wound|bandage|皮带|腰带|袜带|防汗带|皮革|金属|铁|伤口|绷带/i;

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

function clothingOf(item) {
  const clothing = item && item.clothing;
  return clothing && typeof clothing === "object" ? clothing : null;
}

/** 穿戴槽位（原样，未小写）；没有槽位信息时返回空串。 */
function slotOf(item) {
  const clothing = clothingOf(item);
  if (!clothing) return "";
  return String(clothing.bodyLocation || "");
}

function engineRippable(item) {
  if (!item) return false;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === RIP_CLOTHING) return true;
  if (item.rippableWorn === true) return true;
  if (String(item.rippableWorn || "") === RIP_CLOTHING) return true;
  return false;
}

function engineStatesUnrippable(item) {
  if (!item) return false;
  const value = item.rippable;
  if (value === undefined || value === null || value === "") return false;
  return value !== true && String(value) !== RIP_CLOTHING;
}

/** 这是「绷带贴图」吗（base:bandage 槽位）。它既不是敷料，也不是布。 */
export function isBandageOverlay(item) {
  return BANDAGE_SLOT_HINT.test(slotOf(item));
}

/** 这件东西是不是「穿在身上 / 缠在身上」的贴图（第 20 代）。 */
function wornOverlay(item) {
  if (!item) return false;
  if (item.equipped === true) return true;
  return isBandageOverlay(item);
}

/**
 * 这件东西能不能**现在**拿来包伤口（绷带 / 创可贴 / 纱布 / 碎布条 / 撕下来的布条）。
 *
 * 第 20 代：穿在身上的、槽位是 base:bandage 的贴图一律不算。
 * Base.Bandage_LeftHand 这种 weight 0 的穿戴件名字里带 bandage，
 * 旧判据把它当成「手里有两卷绷带」，于是 guard 干脆不去找布，只反复下 bandage 原语，
 * 人一路流血。穿在身上的东西拿不下来、也用不上 —— 它不是敷料。
 * 第 22 代：Base.RippedSheets 认成敷料 —— 撕下来的布条本来就是绷带的替代品，
 * 以前它既不算敷料也不算布，撕成功之后手上还是「零布条」。
 */
export function isDressingItem(item) {
  if (!item) return false;
  if (wornOverlay(item)) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return DRESSING_HINT.test(textOf(item));
}

/**
 * 这件东西像不像一块「能撕出布条的布」（名字兜底，不看引擎标记、不看穿戴槽位）。
 * 第 9 代：Base.DishCloth 既没 clothing 也没 rippable，全靠这一条才认得出来。
 */
export function clothLikeItem(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (isBandageOverlay(item)) return false;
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
  if (item.rippableWorn === true) return true;
  return String(item.rippableWorn || "") === RIP_CLOTHING;
}

/**
 * 这件东西能不能撕成布条 —— **宽口径**的候选判据（第 21 代）。
 * 顺序：
 *   1) 绷带贴图（bodyLocation base:bandage）→ 永远不是布；
 *   2) 引擎显式 rippable:false / 其它非空值 → 尊重引擎，不是布（第 6 代 Wound 衣物）；
 *   3) 引擎显式可撕（rippable / rippableWorn）→ 是布，穿在身上也算（第 20 代）；
 *   4) 本身就是现成敷料（抹布 / 布条 / 绷带）→ 是布源；
 *   5) **category 是 Clothing 且有非空 bodyLocation → 是候选**（第 21 代）：
 *      袜带 Base.Garter、防汗带 Base.Hat_Sweatband、皮带 Base.Belt2、四角裤 Base.Boxers_White
 *      都是这一档。它们有没有撕成功，由 skills/make_bandage.js 回读背包验收。
 *   6) 其余退回白名单布制品（抹布 / 毛巾 / 床单 / 破布）。
 *
 * 注意：这一档仍然是**宽**口径（「有没有可能弄到布」的闸门用它），
 * 真要派人去撕时必须先过 isTearableCloth 的棉布白名单（第 22 代）。
 */
export function isTearCandidate(item) {
  if (!item) return false;
  if (isBandageOverlay(item)) return false;
  if (engineStatesUnrippable(item)) return false;
  if (engineRippable(item)) return true;
  if (isDressingItem(item)) return true;
  const slot = slotOf(item);
  if (slot !== "" && CLOTHING_CATEGORY.test(String(item.category || ""))) return true;
  return clothLikeItem(item);
}

/** 第 20 / 21 代：宽口径判据只剩这一个名字，别处一律调它。 */
export function isRippableCloth(item) {
  return isTearCandidate(item);
}

/**
 * 这件东西会不会真的出现在「撕开衣服」这条菜单里 —— **窄口径**（第 22 代）。
 *
 * 现场四次空撞的证据：皮革 / 金属 / 皮带 / 袜带 / 防汗带 / 腰带这些**根本没有**
 * ISInventoryPaneContextMenu.OnNewCraft 这一项，菜单里只有 onPlaceItemOnGround /
 * onWearItems / ISEntityUI.OpenHandcraftWindow / 子菜单头。
 * 所以「派人去撕」之前必须先按材质筛：只有棉布类（棉花 / 布）才有撕开项。
 *
 * 顺序：绷带贴图 → 不是；硬拒绝材质 → 不是；引擎显式可撕 → 是；
 *      fullType 白名单 → 是；中文名白名单 → 是；其余都不是。
 */
export function isTearableCloth(item) {
  if (!item) return false;
  if (isBandageOverlay(item)) return false;
  const text = textOf(item);
  if (TEARABLE_REJECT.test(text)) return false;
  if (engineStatesUnrippable(item)) return false;
  if (engineRippable(item)) return true;
  if (TEARABLE_TYPE_HINT.test(String(item.fullType || ""))) return true;
  return TEARABLE_NAME_HINT.test(String(item.name || ""));
}

/**
 * 撕的先后顺序（越小越先撕）：没穿在身上的先撕，穿在身上的排后面，
 * 内衣（四角裤）留到最后 —— 撕完就没裤子了，但总比感染掉血强。
 */
export function tearOrder(item) {
  if (!item) return 999;
  let score = item.equipped === true ? 100 : 0;
  const slot = slotOf(item).toLowerCase();
  if (slot.indexOf("underwear") >= 0) score += 30;
  if (slot.indexOf("belt") >= 0) score += 4;
  if (slot.indexOf("hat") >= 0) score += 2;
  return score;
}

/**
 * 背包里**真正可撕**的棉布类衣物，已按 tearOrder 排好（第 22 代，唯一口径）。
 * 返回 [{ id, name, fullType, equipped, order, item }]，item 是原始快照条目。
 *
 * skills/make_bandage.js 只拿这份清单去探针右键菜单；guard 也读它，
 * 免得再拿皮带 / 袜带 / 防汗带去撞菜单。现成敷料（RippedSheets / 绷带 / 抹布）
 * 不在清单里 —— 那些直接拿去包伤口，不用撕。
 */
export function tearableClothCandidates(raw) {
  const rows = [];
  for (const item of itemsOf(raw)) {
    if (!isTearableCloth(item)) continue;
    if (item.equipped !== true && isDressingItem(item)) continue;
    rows.push({
      id: Number(item.id),
      name: String(item.name || item.fullType || "衣物"),
      fullType: String(item.fullType || ""),
      equipped: item.equipped === true,
      order: tearOrder(item),
      item: item
    });
  }
  rows.sort(function (left, right) {
    const leftOrder = Number.isFinite(left.order) ? left.order : 999;
    const rightOrder = Number.isFinite(right.order) ? right.order : 999;
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    const leftId = Number(left.id);
    const rightId = Number(right.id);
    if (Number.isFinite(leftId) && Number.isFinite(rightId) && leftId !== rightId) return leftId - rightId;
    return 0;
  });
  return rows;
}

/** 背包里有几件真正可撕的棉布类衣物（第 22 代）。 */
export function tearableClothCount(raw) {
  return tearableClothCandidates(raw).length;
}

/** 背包里有几件可撕衣物 / 布制品（含身上穿着的可撕衣物，第 21 代宽口径）。 */
export function carriedClothCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isTearCandidate(item)) count += 1;
  }
  return count;
}

/** 身上穿着的可撕衣物有几件（guard 用来说清「布在身上还是在地上」）。 */
export function wornClothCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (item && item.equipped === true && isTearCandidate(item)) count += 1;
  }
  return count;
}

/** 背包 + 身上一共有几件可以试着撕的衣物（guard 与技能共用的唯一计数口径）。 */
export function tearCandidateCount(raw) {
  return carriedClothCount(raw);
}

/** 其中有几件是穿在身上的（这些要先脱下来才撕得动）。 */
export function wornTearCandidateCount(raw) {
  return wornClothCount(raw);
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
      if (isTearCandidate(item)) {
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
 * 反过来，这个值也不许把撕不成的东西（手上缠的绷带贴图）算进来 ——
 * 第 10 / 18 / 20 / 21 代就是虚报或漏报这一份布，让自救在空转里把血耗到 0。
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
    tearCandidates: carriedCloth,
    wornCandidates: wornClothCount(raw),
    tearableCloth: tearableClothCount(raw),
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
  return slotOf(item).toLowerCase();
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
  const clothing = clothingOf(item) || {};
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
 * 所以每一条撤离动作都带着 run:true，每跑一步都在把脚往那条死路上推。
 *
 *   · barefootOf —— 唯一的光脚判据：state.shoesCondition 为 null（引擎明说没穿鞋），
 *                   或快照里直接给了 state.barefoot === true。
 *                   字段整个缺失不算光脚 —— 不许凭缺失猜，也不许凭缺失断定没事。
 *   · footAtRisk —— 光脚 + 脚下这一带真的有东西（12 格内有僵尸，或身体正带着奔跑意图）。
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
 */
export function footAtRisk(raw) {
  if (!barefootOf(raw)) return false;
  if (runIntentOf(raw)) return true;
  return nearestZombieOf(raw) < FOOT_RISK_RANGE;
}

/* ────────────────────────────────────────────────────────────────
 * 第 22 代：赤脚 → 磨穿 → 感染 → 无布可包 → 死，这条链的**终点判据**。
 *
 * 现场铁证（这一世的全过程）：
 *   · 开局 shoesCondition 就是 null，血 100%；
 *   · 赤脚走了五百多格，state.injuries 里 Foot_L / Foot_R 从 scratched
 *     一路走到 health:0 + woundInfected:true；
 *   · 之后每回合掉 2~3% 血，喝水、吃药、逃跑全都救不回来，最后 7.7% 归零；
 *   · bandage 原语回 untreatedForLackOfBandages:["Foot_L","Foot_R"]，
 *     而背包里剩下的四角裤 / 袜带 / 两条皮带 / 两个防汗带 / 手上旧绷带贴图，
 *     右键菜单里**全都没有「撕开衣服」**（实测只剩 onUnEquip / onDropItems /
 *     onPlaceItemOnGround / onWearItems / OpenHandcraftWindow）。
 *
 * 结论：脚烂到 health:0 + 感染时，这一世已经没有翻盘动作；
 * 唯一能救命的窗口是「磨穿之前把鞋穿上」。所以这里给 guard 一个
 * 能在任何动作之前先问一句的判据：footDeathRisk(raw) 为真时，
 * 「还在赤脚长途赶路」就是不可接受的意图。
 *
 * 判据只认引擎字段，不读时钟、不写记忆、单帧开销是几次数组遍历。
 * ──────────────────────────────────────────────────────────────── */

/** 脚部部位名：Foot_L / Foot_R，也兼容 foot / Foot 写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;

/**
 * 这一处脚伤是不是「已经烂到要命」：
 *   woundInfected === true / infected === true / 局部 health <= 0
 * 任意一条成立，就是感染掉血链的入口。
 */
function lethalFootWound(injury) {
  if (!injury) return false;
  if (injury.woundInfected === true) return true;
  if (injury.infected === true) return true;
  const value = injury.health;
  if (value === null || value === undefined || value === "") return false;
  const health = Number(value);
  return Number.isFinite(health) && health <= 0;
}

/** 现在有几处脚已经在烂（返回部位名数组，给 reason / 浮字用）。 */
export function footDeathParts(raw) {
  const parts = [];
  for (const injury of lib.asList(((raw || {}).state || {}).injuries)) {
    if (!injury) continue;
    if (!FOOT_PART_HINT.test(String(injury.part || ""))) continue;
    if (!lethalFootWound(injury)) continue;
    const part = String(injury.part || "");
    if (part === "") continue;
    if (parts.indexOf(part) >= 0) continue;
    parts.push(part);
  }
  return parts;
}

/**
 * 赤脚死亡链的终点判据（第 22 代）：
 * 任一 foot 部位 woundInfected === true 或局部 health <= 0 → true。
 * guard 拿它把「还在赤脚长途赶路」直接判成不可接受的意图。
 */
export function footDeathRisk(raw) {
  return footDeathParts(raw).length > 0;
}

/** 一行账：foot_death_risk(Foot_L、Foot_R)；没有风险时返回空串。 */
export function footDeathNote(raw) {
  const parts = footDeathParts(raw);
  if (parts.length === 0) return "";
  return "foot_death_risk(" + parts.join("、") + ")";
}

export const CONSTANTS = {
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  SHOE_RADIUS: SHOE_RADIUS,
  FOOT_RISK_RANGE: FOOT_RISK_RANGE,
  RIP_CLOTHING: RIP_CLOTHING
};
