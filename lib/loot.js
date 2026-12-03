/**
 * 选货表：一件东西值不值得搬、几类货谁先谁后 —— 全仓唯一一份。
 *
 * ── 为什么需要这张表 ────────────────────────────────────────────
 * 背包只有 12 公斤，台面上却有 2880 卡的大米和 10 卡的胡萝卜罐头同时摆着。
 * 最早按「每公斤热量」排，扫完整栋楼只捡回一罐豌豆；
 * 而 18% 血量、七处流血的时候，一条绷带比三罐豆子值钱得多。
 * 所以现在是两层判据：**类别优先级 → 类别内价值**。
 *
 * ── 为什么单独成文件 ────────────────────────────────────────────
 * sweep_area 在街上走方环，house_raid 在楼里翻房间，场地完全不同，
 * 但「先拿什么」必须是同一套判据：否则同一罐头的价值在街上和在屋里不一样，
 * 人会一会儿挑水一会儿挑豆子。次序由调用方给（rankFromOrder），
 * 默认 TIER_RANK = 医疗 > 布料 > 水 > 工具 > 食物 > 容器。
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
 *
 * ── 这一版修的账：洗衣房里两块抹布被当成空气 ──────────────────
 * 现场：house_raid 在洗衣房收队，报告「没找到能拿的东西」，
 * 而同一间屋里摆着两块 Base.DishCloth 抹布和 Base.Socks 长袜 ——
 * 抹布撕开就是碎布条（能包伤口），可它们既不是医疗（没有 medical 字段、
 * 名字也不含「碎布」）、不是水、不是工具、不是食物，tierOf 只好返回 null，
 * 候选池直接把它们筛掉，于是人空着手从救命的东西旁边走过去。
 * 第 7 代的死因之一就是「撕不出布」—— 不是撕不出，是根本不捡。
 *
 * 所以新增 fabric 档（布料 / 可撕衣物），位置钉死在 medical 之后、water 之前：
 *   · 医疗永远第一（真的敷料、消毒水优先于原材料）；
 *   · 布料第二（一块 0.05 公斤的抹布，价值高于一瓶水 —— 它是一条绷带的原料）；
 *   · 之后的次序照旧：水 > 工具 > 食物 > 容器。
 * 判据（isFabric）：
 *   · equipped === true 的不算（身上穿着的别扒）；
 *   · category === "Clothing"，或者 fullType 以 Base. 开头且 fullType / 名字里
 *     出现可撕衣物的关键词（Tshirt、Shirt、Jeans、Trousers、Socks、Sheet、Towel、
 *     DishCloth、Rag、Underwear、Hoodie、Skirt、Dress、Blouse、Sweater、抹布、衬衫、
 *     牛仔、裤、袜、毛巾、床单、内衣 …）；
 *   · 名字含 Rain / Leather / Jacket / Coat（雨衣、皮革、皮衣、夹克、外套、大衣）
 *     一律排除 —— 防水外套和皮衣撕不出能用的布条，还占负重；
 *   · 鞋帽（鞋、靴、帽、头盔、眼镜）和工具/武器不算布 —— 顺带挡住
 *     Base.SheetMetalSnips（金属剪）这种「名字里带 sheet」的撞词。
 * 同档排序按 100 / 重量：先拿轻的（抹布 0.05 公斤排在 0.5 公斤的长裤前面）。
 * 布料里重量 <= 0.5 公斤的允许跨过软性负重预算，硬线仍是真实 maxWeight。
 *
 * ── 这一版修的账：容器越多，翻柜子越慢 ────────────────────────
 * 现场：出生屋 laundry（10 个容器）先被打断过一次，改成增量扫描之后，
 * 在 kitchen（14 个容器）里**又**被打断（'#next: execution exceeded 5 ms'）。
 * 根因不在单个判据，而在「每回合都要把每本容器重新判一遍」：
 * 厨房里 14 本罐头架摆的是**同几种货**，按物品 id 记忆等于把同一种罐头拆 14 遍正则。
 *
 * 所以这里补上两样东西（判据一个字都没动，只换「记忆的粒度」）：
 *   · `fillBoxKey(rec)`：给一本容器算一个**签名**（它里面出现的 fullType 去重后排序拼接）。
 *     签名相同的容器，装的货就是同一批 —— 技能据此一回合只解剖一本，
 *     第 8 本罐头架直接跳过（见 skills/scavenge_run.js 的 collectTargets）。
 *   · `candKeyOf(item, prefix)`：判档记忆的键从「物品 id」换成「容器签名 + 名字」。
 *     物品 id 每件都不同，名字才代表「这是什么东西」：同一罐番茄罐头不管在
 *     哪个箱子、哪一栋楼，安全性判据完全一样，判一次就够了。
 *     唯一会变的字段（还剩多少液体、耐久）在排序分里现算，不进记忆。
 * 这两样都只在调用时被读，且签名长度有硬上界（BOX_KEY_ITEMS 件），
 * 谁也不许让 「记忆」自己长成新的负担。
 *
 * ── 这一版修的账：五个档位里没有「背包」，最硬的瓶颈从来没进过候选池 ──
 * 现场：scavenge_run 跑完一趟，搜了 2 栋楼、看过 185 件、拿了 8 件
 * （3 件武器、3 件食物、2 件饮料），**背包一件都没拿** ——
 * 因为 scavenge_run 的 gradeOf 判定链里没有任何一条命中
 * 「category = Container 且 item.bag 存在」，背包在判档那一步就是 null，直接被跳过。
 * 而角色负重上限只有 12（空手开局），6.18 就已经过半：没有背包是当前最大瓶颈。
 * 另一头的账必须同时记着：钥匙圈同样是 category = Container + bag，
 * 它 bag{capacity:1, weightReduction:85} —— 减重 85% 看着比所有背包都香，
 * 可它只是个挂腰上的小袋，装不下东西也背不到背上
 * （grab_bag 的四条硬线就是被它撞出来的）。
 *
 * 所以这里的背包判据不按「有没有 bag」，按**容量**（isBackpack / bagInfoOf）：
 *   · bag.capacity 读不到 → 不算（缺数据不猜，和 grab_bag 同一条尺子）；
 *   · capacity <= POUCH_CAPACITY（钥匙圈 1、钱包 2）→ 挂腰小袋，不算背包；
 *   · capacity < BAG_MIN_CAPACITY（5，与 grab_bag 的 minCapacity 默认值一致）
 *     → 小挎包一级，装了也白装，不算；
 *   · bag.canBeEquipped 明确 false → 游戏不让穿，不算；
 *   · category 不是 Container 却带 bag → 只有真写着 back / shoulder 挂点才算。
 * 判据一个字都不涉及排序：谁先拿谁后拿仍由调用方给的 rank 说了算
 * （scavenge_run 把背包排在武器之上），这里只回答「这是不是一个背包」。
 */

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;
const TOOL_WORDS =
  /knife|axe|machete|hammer|crowbar|screwdriver|saw|wrench|tinopener|canopener|bottleopener|scissors|shovel|spear|cleaver|club|bat\b|刀|斧|锤|撬棍|螺丝刀|锯|扳手|管钳|开罐器|剪刀|铲|撬/i;

/** 可撕成布条的衣物关键词（fullType 已做下划线 / 驼峰拆分，见 fabricText）。 */
const FABRIC_WORDS =
  /dish ?cloth|towel|sheets?\b|t ?shirt|shirt|jeans|trousers|socks?|underwear|hoodie|skirt|dresses?\b|blouse|sweater|jumper|rags?\b|抹布|衬衫|牛仔|裤|袜|毛巾|床单|内衣/i;

/** 防水 / 皮革外套：撕不出能用的布条，一律不算布料。 */
const FABRIC_EXCLUDE = /\brain|leather|jacket|coat|雨衣|雨披|皮革|皮衣|夹克|外套|大衣/i;

/** 鞋帽不是布：撕不出东西，别为它占负重。 */
const NOT_FABRIC_WEAR = /\b(shoe|shoes|boot|boots|sandal|sandals|sneaker|sneakers|trainer|trainers|slipper|slippers|helmet|hat|hats|cap|beret|glasses|goggles|mask)\b|鞋|靴|帽|头盔|眼镜/i;

/** 医疗/布料以外的小件，允许跨过软性预算的极限重量。 */
const TINY_ITEM = 0.25;

/** 布料档里轻到「顺手就能塞进包」的极限重量（公斤）。 */
const FABRIC_FREE_WEIGHT = 0.5;

/** 容器签名最多看几件货：再多也不是「同一种货」，不必为了签名把整箱都拆一遍。 */
const BOX_KEY_ITEMS = 12;
/** 签名最多由几个不同的 fullType 组成，超出就截断（硬上界，别让键本身变长）。 */
const BOX_KEY_TYPES = 8;

/** 类别标签，摘要里用。 */
export const TIER_LABEL = { medical: "医疗", fabric: "布料", water: "水", tool: "工具", food: "食物", container: "容器" };

/** 摘要里的阅读顺序（固定按这个顺序报，和实际先拿谁无关）。 */
export const TIER_ORDER = ["medical", "fabric", "water", "tool", "food", "container"];

/** 默认优先级：医疗 6 > 布料 5 > 水 4 > 工具 3 > 食物 2 > 容器 1。 */
export const TIER_RANK = { medical: 6, fabric: 5, water: 4, tool: 3, food: 2, container: 1 };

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

/**
 * 匹配用的文本：fullType + 名字，下划线当空格、驼峰拆开，
 * 这样 Base.Socks_Long / Base.DishCloth / Base.SheetMetalSnips 都能按词对齐。
 */
function fabricText(item) {
  const raw = String((item && item.fullType) || "") + " " + String((item && item.name) || "");
  return raw.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

/**
 * 布料档：能撕成碎布条的衣物（抹布、袜子、旧 T 恤、床单、毛巾…）。
 * 防水外套 / 皮衣撕不出能用的布，鞋帽和工具也不算；身上穿着的（equipped）不算。
 */
export function isFabric(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  const fullType = String(item.fullType || "");
  const text = fabricText(item);
  // 防水外套、皮革：排除（名字优先，fullType 也一起看，避免 Base.Coat_Leather 这种绕过）。
  if (FABRIC_EXCLUDE.test(text)) return false;
  // 鞋帽不是布（撕不出东西，还占负重）。
  if (NOT_FABRIC_WEAR.test(text)) return false;
  // 工具 / 武器不是布：Base.SheetMetalSnips（金属剪）名字里带 sheet，别被当成床单。
  if (isTool(item)) return false;
  const clothing = String(item.category || "") === "Clothing";
  const tagged = fullType.indexOf("Base.") === 0 && FABRIC_WORDS.test(text);
  return clothing || tagged;
}

/**
 * 类别判定；返回 null 表示这件东西不值得专门搬一次。
 *
 * 注意：这里**不判背包**。背包是「穿在身上的容器」，优先级由调用方给
 * （scavenge_run 用 lib.loot.isBackpack 在 gradeOf 里单独开一档，排在武器之上），
 * 本函数继续把带 bag 的东西归在最低的 container 档 —— 别的技能的行为一个字都不动。
 */
export function tierOf(item) {
  if (!item) return null;
  // 医疗先行：消毒酒精这类「有毒但医用」的液体按医疗搬，不当饮用水。
  if (isMedical(item)) return "medical";
  // 漂白剂、染发剂这类 poisonous / tainted 液体：不是水，也不是食物，干脆不搬。
  if (isToxicFluid(item) && num(lib.fluidOf(item)) > 0) return null;
  // 布料第二：一块抹布就是一条绷带的原料，排在水前面。
  if (isFabric(item)) return "fabric";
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
  if (tier === "fabric") {
    return 100 / weight; // 布料：同档先拿轻的（抹布 0.05 公斤压过长裤 0.5 公斤）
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
 * 医疗品、轻布料（<= 0.5 公斤）以及极轻的小件允许跨过软线，只要没顶到硬线。
 */
export function fitsNow(entry, carried, budget, maxWeight) {
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  if (entry.tier === "medical") return true;
  if (entry.tier === "fabric" && entry.weight <= FABRIC_FREE_WEIGHT + 1e-6) return true;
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
 *
 * 注意：这是**同步**版本，一次调用就把整屋扫完。需要喂给协程（4Hz、5ms 预算）时
 * 用 skills/scavenge_run.js 里的增量扫描（常驻索引 + 每容器游标），别在热路径里调它。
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

/* ══ 背包：穿在身上的容器，不是手里的家伙 ══════════════════════════
 *
 * 见文件头最后一条账。这里只回答两个问题：
 *   ① isBackpack(item) —— 这件东西是不是**能背在背上**的背包；
 *   ② bagInfoOf(item)  —— 它的容量 / 减重 / 重量 / 同档排序分，不是背包给 null。
 *
 * 判据不按「有没有 bag 字段」，按**容量**：
 *   钥匙圈 bag{capacity:1, weightReduction:85} 的减重比任何背包都好看，
 *   可它只是腰带上的挂件 —— 而 grab_bag 那一趟就是被它撞出 not_equippable 的。
 *   所以 BAG_MIN_CAPACITY 与 grab_bag 的 minCapacity 默认值是同一个数（5），
 *   两个技能对「什么算背包」必须是同一句话，否则就是一个说「这是背包」、
 *   另一个说「附近没有能背的包」。
 */

/** 挂腰小袋的容量上限：钥匙圈 1、钱包 2 —— 这些是口袋垃圾，不是背包。 */
export const POUCH_CAPACITY = 2;
/** 能当背包用的最小容量（与 grab_bag 的 minCapacity 默认值一致）。 */
export const BAG_MIN_CAPACITY = 5;

/** 挂点关键词：bodyLocation 里出现 back / shoulder 才算能背。 */
const CARRY_SPOT = /back|shoulder/i;

/** 这件东西的 bag 子对象；没有 / 不是对象返回 null。 */
export function bagOf(item) {
  const bag = item && item.bag;
  return bag && typeof bag === "object" ? bag : null;
}

/** bag / item / item.clothing 三处可能写着挂点的字段合起来（快照字段名不统一）。 */
function carrySpotText(item) {
  const bag = bagOf(item) || {};
  const clothing = (item && item.clothing) || {};
  const out = [];
  for (const part of [bag.bodyLocation, item && item.bodyLocation, clothing.bodyLocation]) {
    if (typeof part === "string" && part !== "") out.push(part);
  }
  return out.join(" ");
}

/**
 * 这件东西能不能当背包背（唯一判据）。四条硬线，缺一即出局：
 *   ① 有 bag 对象、capacity 读得到（缺数据不猜）；
 *   ② capacity > POUCH_CAPACITY —— 钥匙圈 / 钱包这类挂腰小袋一律排除；
 *   ③ capacity >= BAG_MIN_CAPACITY —— 不到就是装了也白装；
 *   ④ bag.canBeEquipped 明确 false 的排除；category 不是 Container 却带 bag 的，
 *      必须真有 back / shoulder 挂点才算。
 * 全套装备的重量核算（负重上限会不会变高）不在这里判 —— 那是 wear_item 之后
 * 回读 state.maxWeight 的事，本文件不猜游戏怎么算。
 */
export function isBackpack(item) {
  if (!item) return false;
  const bag = bagOf(item);
  if (bag === null) return false;
  const capacity = Number(bag.capacity);
  if (!Number.isFinite(capacity)) return false;
  if (capacity <= POUCH_CAPACITY) return false;
  if (capacity < BAG_MIN_CAPACITY) return false;
  if (bag.canBeEquipped === false) return false;
  const category = String(item.category || "");
  if (category !== "" && category !== "Container") return CARRY_SPOT.test(carrySpotText(item));
  return true;
}

/**
 * 背包的可比数值：{ capacity, reduction, weight, score, name }；不是背包返回 null。
 *
 * score 只用于**同一档内部**排先后（容量大的先拿，减重高的打平手时优先），
 * 永远小于 1e6，所以跨档比较仍旧由调用方的 rank 说了算。
 * 注意 score 里不含 weightReduction 的原始量级（钥匙圈的 85 会盖住一切）：
 * 它被夹在 100 以内，容量才是主项 —— 而且容量不够的东西根本进不到这里。
 */
export function bagInfoOf(item) {
  if (!isBackpack(item)) return null;
  const bag = bagOf(item) || {};
  const capacity = num(bag.capacity);
  const reduction = num(bag.weightReduction);
  return {
    capacity: capacity,
    reduction: reduction,
    weight: lib.weightOf(item),
    score: capacity * 100 + Math.min(reduction, 100),
    name: String(item.name || item.fullType || "背包")
  };
}

/* ══ 容器的「货色签名」与判档记忆键 ══════════════════════════════
 *
 * 这两样都是为了把「翻柜子」的活压成有上界的量（见文件头最后几条账）。
 * 它们不判任何东西，只决定「这次要不要重新判」。
 */

/**
 * 给一本容器算货色签名，并且**原地写回** rec.candKey。
 *
 * rec 的形状由技能侧给出（常驻扫描表的槽位）：
 *   { items: 物品数组, itemCount: 有效件数, candKey: 待填 }
 * 签名 = 里面出现过的 fullType 去重、排序、用 | 拼起来（最多 BOX_KEY_TYPES 个）。
 * 装的货一样 → 签名一样 → 这一回合只解剖一本就够。
 * 件为空返回空串（调用方把它当成「没有签名」处理，不去重）。
 *
 * 硬上界：只看前 BOX_KEY_ITEMS 件、最多记 BOX_KEY_TYPES 个 fullType，
 * 所以签名成本与箱子多大无关 —— 它自己不许变成新的热路径。
 */
export function fillBoxKey(rec) {
  if (!rec || typeof rec !== "object") return "";
  const items = rec.items;
  if (!Array.isArray(items)) {
    rec.candKey = "";
    return "";
  }
  const types = [];
  const count = Math.min(num(rec.itemCount), items.length, BOX_KEY_ITEMS);
  for (let index = 0; index < count; index += 1) {
    const item = items[index];
    if (!item) continue;
    const label = String(item.fullType || item.name || "");
    if (label === "") continue;
    if (types.indexOf(label) >= 0) continue;
    if (types.length >= BOX_KEY_TYPES) break;
    types.push(label);
  }
  types.sort();
  const key = types.join("|");
  rec.candKey = key;
  return key;
}

/**
 * 判档记忆的键：prefix（一般是容器签名）+ 这一件是什么东西。
 * 为什么不用物品 id：id 每件都不同，14 本罐头架就要判 14 遍同一种罐头；
 * 而「这是什么货」决定的是安全性 / 档位，同一件货在哪个箱子、哪栋楼都一样。
 * 唯一会随实例变化的量（还剩多少液体、耐久）由排序分现算，不进记忆 —— 所以这个键是安全的。
 *
 * 背包也一样安全：isBackpack 只看 bag.capacity / canBeEquipped / category，
 * 全是「这是什么东西」的属性，同一型号的包在哪都得出同一个答案。
 */
export function candKeyOf(item, prefix) {
  if (!item) return "";
  const head = prefix === undefined || prefix === null ? "" : String(prefix);
  const body = String(item.fullType || item.name || item.id || "");
  return head + "|" + body;
}

/** 「医疗 1、布料 2、水 1」这种摘要；一件都没拿时返回空串。 */
export function takenText(tierTakes) {
  const source = tierTakes || {};
  const parts = [];
  for (const tier of TIER_ORDER) {
    const count = num(source[tier]);
    if (count > 0) parts.push(TIER_LABEL[tier] + " " + count);
  }
  return parts.length > 0 ? parts.join("、") : "";
}
