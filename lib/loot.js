/**
 * 选货表：一件东西值不值得搬、几类货谁先谁后 —— 全仓唯一一份。
 *
 * ── 为什么需要这张表 ────────────────────────────────────────────
 * 负重上限只有 12 公斤（背包也不会改变它），台面上却有 2880 卡的大米和 10 卡的胡萝卜罐头同时摆着。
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
 * ── 这一版修的账：isWater 把空杯子也算成水，判档跟着搬 ─────────────
 * 现场铁证（building 18 搜完回读背包）：Base.PlasticCup / GlassTumbler ×2 /
 * GlassWine / HotWaterBottle 共 6 件，fluid.amount 全是 0，
 * 却被报成「水 5」「水 7」并搬了两趟（第一趟 8 件里 7 件是空杯，第二趟 6 件里 5 件是空杯），
 * 每趟白占约 1.1 公斤负重和 5~7 个搬运回合；同一栋楼里真正有水的只有
 * Base.JuiceBoxOrange(amount 0.2) 与 Base.WineBox(amount 1)。
 *
 * 根因不是含糊，而是**同一个文件里两句话打架**：
 *   文件头写着「water 档 = 真的装着能喝的水：fluid.amount > 0 且 poisonous / tainted 都不是」，
 *   而 isWater 的最后一行是 `return lib.holdsFluid(item);` ——
 *   「能装液体的空容器」于是也算水，空纸杯（4e6）排在螺丝刀（3e6）之前。
 * 判档只要还留着「能装水就算水」的成分，这个错就会从别的入口再复发一次。
 *
 * 现在的规矩（判据只有一份，就在这里，谁都不许另写）：
 *   ① `isDrinkableFluid` / `holdsDrinkable` —— **真的装着能喝液体**：
 *      fluid.amount > 0 且不是 poisonous / tainted；快照把液体摊在 item.amount 上时看 amount > 0。
 *      水、果汁、牛奶、巧克力奶都算；空杯子（amount = 0）不算，毒液不算。
 *   ② `isWater(item)` === `holdsDrinkable(item)` —— **窄口径，空容器一律返回 false**。
 *      它保留这个名字只是因为外部调用方还这么叫；实现就是 holdsDrinkable，不另写一份。
 *   ③ `isEmptyFluidHolder(item)` —— **能装液体、此刻一滴都没有**：
 *      holdsFluid 为真且 fluidOf(item) <= 0（空杯、空玻璃杯、空壶、空热水瓶）。
 *   ④ tierOf 见到空容器**一律不进 water 档**：
 *      · 纯空壳（空纸杯、空玻璃杯、空酒瓶、空热水瓶）→ return null（垃圾档）：
 *        它不该占一次搬运、也不该占一份负重。真正需要空瓶的时候，
 *        由 find_water / fill_water 显式去拿，不靠搜刮顺手搬回来；
 *      · 唯一例外还是「锅还是锅」：空着但本身是趁手家伙的（Base.Saucepan 平底锅，
 *        maxDamage 0.7）走 tool 档 —— 它被拿是因为能打，**不是因为能装水**。
 *   ⑤ water 档 = `isDrinkable(item)` = holdsDrinkable —— 只认真装着能喝的液体。
 *      「本身是水源、但此刻空着」的容器（isWaterSource）**不再进 water 档**：
 *      空的就是空的，一条规则管到底；isWaterSource 只作为档内排序提示保留。
 *   ⑥ capacity 5 的小容器（PhotosAlbum 这类）在 tierOf 里照旧走 container 档
 *      （最低优先级）—— 这个函数从来不管背包，「什么算背包」是调用方的事。
 *
 * 已经在背包里的空容器也不能占负重：`emptyCarriedOf(raw)` 给出「该放下哪几个」
 * （留一个容量最大的当装水的家伙，其余按重量降序卸掉），判据是 isEmptyContainer；
 * 它现在也不再给「本身是水源」的空容器开例外 —— 空着就是空着，同样只留一个。
 * 具体的搬运动作在 skills/scavenge_run.js 的 shedEmpties 里。
 *
 * ── 上一版再补的三笔：水档的口径只剩一条，锅还是锅 ────────────────
 * ① `holdsDrinkable(item)` —— 窄口径：只认真的装着能喝的东西（fluid.amount > 0 且非毒液，
 *    没有 fluid 字段时看摊在 item.amount 上的液量）；
 * ② water 档 = holdsDrinkable —— 唯一实现，只此一处；
 * ③ `isWaterSource(item)`（fluid.waterSource === true）只是**排序提示**，不是搬运资格：
 *    空着的水源容器不再因为「能接水」被搬回来（见最上面那条账）。
 * 另外两条同一笔账里钉住的：
 *   · **空容器不再一律判 null 之外的例外只有工具**：空着却仍是趁手家伙的走 tool 档，
 *     其余纯空壳（空杯、空瓶、空壶）一律垃圾档；
 *   · 水档内部的次序把**干净水**排最前（fluid.cleanWater === true），然后是有热量的饮料
 *     （果汁、牛奶），同一小类里液体越多越先拿、同量先拿轻的。
 * 技能侧一个字都不许另写：house_raid / sweep_area / enter_and_loot 的 tierOf
 * 全部转交本文件，scavenge_run 的 gradeOf 走 isDrinkable —— 空杯子进不了任何候选池。
 *
 * ── 再上一版修的账：毒液冒充水 ──────────────────────────────────
 * 现场：一趟扫街报「水 3 件」，其中两件是漂白剂（Base.Bleach）与
 * 染发剂（Base.HairDyeCommon），都标着 fluid.poisonous = true、amount = 1。
 * 根因：isWater 只看「液体量 > 0」，凡是装着液体的都算水；后备的 holdsFluid 又让
 * 「能装水的容器」也进同一档，于是一瓶毒药和一瓶干净水在表里完全等价。
 *
 * 现在的规矩（一条都不许绕过）：
 *   1) water 档 = **真的装着能喝的水**：fluid.amount > 0 且 poisonous / tainted 都不是；
 *   2) 空容器不算 water 档，连搬运资格都没有（见最上面那条账）；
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
 * 根因不在单个判据，而在「每回合都要把每本容器重新判一遍」：厨房里 14 本罐头架摆的是**同几种货**，
 * 按物品 id 记忆等于把同一种罐头拆 14 遍正则。
 *
 * 所以这里补上两样东西（判据一个字都没动，只换「记忆的粒度」）：
 *   · `fillBoxKey(rec)`：给一本容器算一个**签名**（它里面出现的 fullType 去重后排序拼接）。
 *     签名相同的容器，装的货就是同一批 —— 技能据此一回合只解剖一本，
 *     第 8 本罐头架直接跳过（见 skills/scavenge_run.js 的 collectTargets）。
 *   · `candKeyOf(item, prefix)`：判档记忆的键从「物品 id」换成「容器签名 + 名字」。
 *     物品 id 每件都不同，名字才代表「这是什么东西」：同一罐番茄罐头不管在
 *     哪个箱子、哪一栋楼，安全性判据完全一样，判一次就够了。
 *
 * 唯一的例外是「里面还有没有液体」：它是会随实例变的，而它现在决定
 * **water 档还是垃圾档**（见最上面那条账），所以 candKeyOf 给液体容器加一个
 * `#wet` / `#dry` 后缀 —— 装了水的杯子和空杯子绝不能共用同一条记忆，
 * 否则第一只空杯子被判成垃圾之后，后面那瓶真水也会被当成垃圾跳过。
 * 其余会变的量（耐久）仍然只在排序分里现算，不进记忆。
 *
 * ── 这一版修的账：五个档位里没有「背包」，最硬的瓶颈从来没进过候选池 ──
 * 现场：scavenge_run 跑完一趟，搜了 2 栋楼、看过 185 件、拿了 8 件
 * （3 件武器、3 件食物、2 件饮料），**背包一件都没拿** ——
 * 因为 scavenge_run 的 gradeOf 判定链里没有任何一条命中
 * 「category = Container 且 item.bag 存在」，背包在判档那一步就是 null，直接被跳过。
 * 而负重上限**恒为 12**（空手开局就是 12，背包也不会改变它），6.18 就已经过半：
 * 真正的瓶颈不是「上限不够高」，而是**没有一个能替人分担重量的容器** ——
 * 每一公斤都实打实压在 12 上。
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
 *
 * ── 这一版修的账：背包从来不抬高负重上限（现场实测定论）─────────
 * 现场实测（knowledge/backpack.md，一趟一次做完）：穿书包
 * （bag{capacity:15, weightReduction:70}）**前后 state.maxWeight 都是 12**，
 * 一个字都没动；把 5 件货塞进 `inv:<背包itemId>` 之后，
 * inventoryWeight 从 12.27 掉到 9.61。所以「背包抬上限」是假的。
 *
 * 背包真正给的是两样东西，**没有「更高的上限」这一样**：
 *   · bag.capacity        —— 能塞几件（书包 15；这是额度，不是公斤上限）；
 *   · bag.weightReduction —— 重量折扣（70 表示塞进去的货只按 30% 计重）。
 * 收益路径只有一条：把货塞进 `inv:<背包id>` → 同样的行李更轻 → 同一条 maxWeight
 * 线上还能再装东西。任何写着「负重上限 a → b」的注释 / 浮字 / 报告都是错的，一句话都不许留。
 *
 * 于是本文件补上几个只读辅助（既有判据一个字没改）：
 *   · bagKeyOf(item)             —— 背包容器 key（bag.key 已经直接给；没给就拼 inv:<itemId>）；
 *   · stowedCount(raw, bagKey)   —— 包容器里已经塞了几件（它们仍在 inventory.items 里）；
 *   · bagText(item)              —— 「背包容量 15，重物按 30% 计」这句话的**唯一**实现，
 *                                   报告 / 浮字一律调它，绝不出现上限变了的说法；
 *   · stowCandidates(raw, bagItem, opts) —— 该塞进包的候选（按重量降序），
 *                                   绝不碰手上武器、身上穿着的、钥匙圈 / 钥匙 / 身份证、
 *                                   敷料、以及装着能喝的水的容器。
 * 真正的塞货动作（transfer_item + 等落地 + 回读 inventoryWeight）是协程的活，
 * 在 skills/scavenge_run.js 的 stowIntoBag 里；这里只回答「塞什么」。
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

/** 塞货候选的默认件数上限（一次硬上界，别把「塞包」变成热路径）。 */
const STOW_DEFAULT_LIMIT = 6;
/** 塞货候选的硬上界：谁传个 99 进来，也只挑这么几件。 */
const STOW_LIMIT_CAP = 24;

/** 空容器最多留几个：装水还得有个家伙，一个都别全扔光。 */
export const KEEP_EMPTY_CONTAINERS = 1;
/** 一次最多劝人卸几个空容器（默认值）。 */
const SHED_DEFAULT_LIMIT = 4;
/** 卸空容器的硬上界：谁传个 99 进来，也只挑这么几个。 */
const SHED_LIMIT_CAP = 8;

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

/** 这容器里现在装着能喝的水吗（有毒 / 污染的液体不算）。窄口径：只看液体量。 */
export function isDrinkableFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  if (num(fluid.amount) <= 0) return false;
  return !isToxicFluid(item);
}

/**
 * **窄口径**：这件东西里真的装着能喝的东西吗（不看「它本身是不是水源」）。
 *
 * 认的两种形状（快照写法不统一）：
 *   · fluid 子对象：amount > 0 且不是毒液 / 污染液（水、果汁、牛奶、巧克力奶）；
 *   · 液体摊在 item 自己身上：item.amount > 0（没有 fluid 字段时的兜底）。
 * **空容器（amount = 0）一律不算** —— 现场那 6 个空杯子就是这样混进 water 档的，
 * 白占 1.1 公斤负重。毒液也不算：漂白剂装得再满也不能喝。
 *
 * 这是全仓唯一一份「能不能喝」的判据：isWater、isDrinkable、tierOf 都只是它的别名或调用方。
 */
export function holdsDrinkable(item) {
  if (!item) return false;
  const fluid = item.fluid;
  if (fluid && typeof fluid === "object") {
    const shared = lib.value;
    if (shared && typeof shared.isDrinkableFluid === "function") {
      // 有 fluid 字段就交给唯一实现判；它说没有可饮液体，就是空容器，不再往下猜。
      return shared.isDrinkableFluid(item) === true;
    }
    if (num(fluid.amount) > 0) return !isToxicFluid(item);
    return false;
  }
  const amount = Number(item.amount);
  if (Number.isFinite(amount)) return amount > 0 && !isToxicFluid(item);
  return false;
}

/**
 * 这件东西**本身就是水源**吗（fluid.waterSource === true）。
 *
 * 现场那 5 个杯子（PlasticCup / GlassTumbler / GlassWine / HotWaterBottle）
 * 的 fluid.waterSource 全是 false、amount 也全是 0 —— 它们是空壳，不是水源。
 *
 * 注意它现在的分工：**只是水档内部的排序提示，不是搬运资格**。
 * 「本身是水源但此刻空着」的容器不会因此被打包带走（空的就是空的，
 * 见文件头最上面那条账）；需要空瓶的时候由 find_water / fill_water 显式去拿。
 * 毒液一律不算（一瓶漂白剂不叫水源）。
 */
export function isWaterSource(item) {
  const fluid = item && item.fluid;
  if (!fluid || typeof fluid !== "object") return false;
  if (fluid.waterSource !== true) return false;
  return !isToxicFluid(item);
}

/**
 * 干净水（fluid.cleanWater === true 且不是毒液）：水档里排最前。
 * 判据只是一个字段读取，顺序上的意义见 subScore 的 water 那一支。
 */
export function isCleanWater(item) {
  const fluid = item && item.fluid;
  if (!fluid || typeof fluid !== "object") return false;
  if (fluid.cleanWater !== true) return false;
  return !isToxicFluid(item);
}

/**
 * 这件东西**值不值得为「水」搬一次** —— 全仓唯一一份「水档」判据。
 *
 * 只有一种形状算水：`holdsDrinkable` —— **真的装着能喝的东西**
 * （fluid.amount > 0 且非毒液；没有 fluid 字段时看摊在 item.amount 上的液量）。
 * 空杯子（amount = 0）、空玻璃杯、空热水瓶一律不算；
 * 「本身是水源但此刻空着」的容器也不算（isWaterSource 只是排序提示，见它的注释）。
 * 现场那 6 个空杯子两条都不满足，所以它们进不了 water 档，
 * 也不会再占掉一次搬运和一份负重。
 */
export function isDrinkable(item) {
  if (!item) return false;
  return holdsDrinkable(item);
}

/**
 * 这只容器的装液能力（升）；不是容器返回 0。
 * fluid.capacity 优先；读不到但名字 / 类型像容器（holdsFluid）时按 1 升算，
 * 只用来排「留哪个装水」的先后，不参与任何负重或热量计算。
 */
export function fluidCapacityOf(item) {
  const fluid = item && item.fluid;
  const capacity = num(fluid && fluid.capacity);
  if (capacity > 0) return capacity;
  return lib.holdsFluid(item) ? 1 : 0;
}

/**
 * **能装液体、此刻一滴都没有**的容器（空纸杯、空玻璃杯、空酒瓶、空热水瓶、空壶）。
 *
 * 判据就是文件头那条字面意思：`holdsFluid` 为真，而 `fluidOf(item) <= 0`。
 * 它和 isDrinkable 是互补的一对：一个问「里面有没有能喝的」，一个问「是不是空壳」。
 * 两样都不做任何业务裁剪（不看 equipped / food / bag）—— 那些取舍留给调用方：
 *   · tierOf 用它把空容器挡在 water 档之外（纯空壳 return null）；
 *   · emptyCarriedOf 用它 + isEmptyContainer 决定「背包里哪些该放下」。
 */
export function isEmptyFluidHolder(item) {
  if (!item) return false;
  if (lib.holdsFluid(item) !== true) return false;
  return lib.fluidOf(item) <= 0;
}

/**
 * 空容器：能装液体、此刻却一滴能喝的都没有（空杯、空瓶、空马克杯、空壶）。
 *
 * 排除的几类（都不是「空容器」这件事）：
 *   · 身上穿着的（equipped）—— 那是装备，不是水壶；
 *   · 有 food 字段的 —— 那是吃的，归食物档；
 *   · 带 bag 的（背包 / 钥匙圈）—— 那是容器装备，判据在 isBackpack；
 *   · 里面还有能喝的液体 —— 那是 water 档（isDrinkable）。
 * **不再**排开「本身是水源」的空容器：空着就是空着（见文件头最上面那条账），
 * 这样「该放下哪几个」的口径和「值不值得搬」是同一句话。
 * 判据只此一份：tierOf 用它 + isEmptyFluidHolder 把纯空壳归垃圾档（同时是工具/武器的除外），
 * 技能也用它决定「背包里哪些该放下」。
 */
export function isEmptyContainer(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (item.food) return false;
  if (bagOf(item) !== null) return false;
  if (isDrinkable(item)) return false;
  return fluidCapacityOf(item) > 0;
}

export function isMedical(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && typeof medical === "object") return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return MEDICAL_WORDS.test(text);
}

/**
 * 「跟水有关」吗：**只认真的装着能喝液体**（= isDrinkable / holdsDrinkable）。
 *
 * 这一版把最后那行 `return lib.holdsFluid(item)` 删掉了 —— 就是它让空纸杯、
 * 空玻璃杯、空热水瓶进了 water 档（4e6 分，排在螺丝刀 3e6 之前），
 * 连续两趟搜刮都在搬空杯子，每次白占 1.1 公斤和 5~7 个搬运回合。
 * 现在是窄口径的**别名**：实现只有 holdsDrinkable 一份，绝不另写一遍「液体量 > 0」。
 * 想知道「这是个空壳」请调 isEmptyFluidHolder，不要再用 isWater 反过来推。
 */
export function isWater(item) {
  if (!item) return false;
  return holdsDrinkable(item);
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
 * 这一件是不是「空壳」—— 能装液体却一滴都没有（tierOf 用，判据不在这里另写）。
 *
 * 三类东西不参与这个判断，各有各的归宿：
 *   · 有 food 字段的 —— 吃的归食物档，别在空容器这一步就判死；
 *   · 带 bag 的 —— 背包 / 钥匙圈归容器档，判据在 isBackpack；
 *   · 身上穿着的 —— 那是装备。
 * 其余的一律用两个现成判据的并集：isEmptyFluidHolder（holdsFluid 且 fluidOf <= 0）
 * 或 isEmptyContainer（能装液体、此刻没东西）。
 */
function emptyShellOf(item) {
  if (!item) return false;
  if (item.food) return false;
  if (bagOf(item) !== null) return false;
  if (item.equipped === true) return false;
  if (isEmptyFluidHolder(item)) return true;
  return isEmptyContainer(item);
}

/**
 * 类别判定；返回 null 表示这件东西不值得专门搬一次。
 *
 * water 档只认 isDrinkable（= 真的装着能喝液体）——
 * **空杯子不是水**（现场：6 个空杯子当水搬进背包，白占 1.1 公斤）。
 * 空容器一律不进 water 档：纯空壳返回 null（垃圾档），谁都不许搬 ——
 * 它不该占一次搬运，也不该占一份负重；真正需要空瓶时由 find_water / fill_water
 * 显式去拿。空着却仍是趁手家伙的（平底锅，有 weapon 数据 / 工具词）走 tool 档 ——
 * 「空着」不等于「没用」，但它被拿是因为能打，不是因为能装水。
 *
 * 注意：这里**不判背包**。背包是「穿在身上的容器」，优先级由调用方给
 * （scavenge_run 用 lib.loot.isBackpack 在 gradeOf 里单独开一档，排在武器之上），
 * 本函数继续把带 bag 的东西（包括 capacity 5 的 PhotosAlbum 这类小容器）
 * 归在最低的 container 档 —— 别的技能的行为一个字都不动。
 */
export function tierOf(item) {
  if (!item) return null;
  // 医疗先行：消毒酒精这类「有毒但医用」的液体按医疗搬，不当饮用水。
  if (isMedical(item)) return "medical";
  // 漂白剂、染发剂这类 poisonous / tainted 液体：不是水，也不是食物，干脆不搬。
  if (isToxicFluid(item) && num(lib.fluidOf(item)) > 0) return null;
  // 布料第二：一块抹布就是一条绷带的原料，排在水前面。
  if (isFabric(item)) return "fabric";
  // 水：只有真装着能喝的东西（holdsDrinkable）才算。空的一律不算。
  if (isDrinkable(item)) return "water";
  // 空容器（空纸杯、空玻璃杯、空酒瓶、空热水瓶、空壶）：
  // 不进 water 档，return null —— 白占一次搬运和一份负重，谁都不许搬。
  // 唯一的例外是「锅还是锅」：空着但本身是趁手的家伙（Base.Saucepan 平底锅，
  // maxDamage 0.7），走 tool 档；被拿是因为能打，不是因为能装水。
  if (emptyShellOf(item)) {
    if (!isTool(item)) return null;
    const weapon = item.weapon;
    // 坏到 condition 0 的武器不值得占负重（和下面 tool 那一段同一条线）。
    if (weapon && Number.isFinite(Number(weapon.condition)) && Number(weapon.condition) <= 0) return null;
    return "tool";
  }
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
    // 这一档里只剩下「真的装着能喝的东西」：空容器与空着的水源容器都进不来
    // （见 tierOf / 文件头最上面那条账），所以次序只有两条：
    // 干净水（cleanWater）> 有热量的饮料（果汁、牛奶），同一小类里液体越多越先拿、同量先拿轻的。
    const litres = Math.max(0, lib.fluidOf(item));
    const clean = isCleanWater(item) ? 6000 : 0;
    return clean + 3000 + litres * 400 + 100 / weight;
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
 * 见文件头最后几条账。这里只回答两个问题：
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
 *
 * 「穿上之后负重上限会不会变高」这个问题**不存在**：现场实测（knowledge/backpack.md）
 * 穿书包前后 state.maxWeight 都是 12，一个字都没动。背包给的是容量与重量折扣，
 * 收益全在「把货塞进 inv:<id>，同样的行李更轻」这一条路上（见 bagText / stowCandidates）。
 * 所以这里不核算上限，也不猜游戏怎么算上限。
 *
 * 注意：tierOf 不走这里。带 bag 的东西（包括 capacity 5 的 PhotosAlbum 这类小容器）
 * 在 tierOf 里一律是 container 档（最低优先级）；「要不要当背包背上」是调用方
 * （scavenge_run 的 gradeOf）单独一档的事。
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
 * reduction 是**重量折扣百分比**（70 = 塞进去的货只按 30% 计重），
 * 它和 capacity 一起构成背包的全部收益；maxWeight 不在这里，也不会因为背包变。
 *
 * score 只用于**同一档内部**排先后（容量大的先拿，减重高的打平手时优先），
 * 永远小于 1e6，所以跨档比较仍旧由调用方的 rank 说了算。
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

/* ══ 背包：容器 key、报告文字、该塞什么 ══════════════════════════════
 *
 * 见文件头「背包从来不抬高负重上限」那一条。这里几样东西全是只读的：
 *   bagKeyOf / stowedCount / bagText / stowCandidates。
 * 「塞」这个动作本身不在这里 —— transfer_item 是异步落地的，要等、要回读，
 * 那是协程的活（skills/scavenge_run.js 的 stowIntoBag）。
 */

/**
 * 背包容器 key。
 * 快照里 bag.key 已经直接给（钥匙圈实测就是 inv:358824759），有就用它；
 * 没给就按同一套写法拼 inv:<itemId> —— 知识库记的就是这个格式。
 * 读不到 id 返回空串（不知道就别发搬运令）。
 */
export function bagKeyOf(item) {
  if (!item) return "";
  const bag = bagOf(item);
  if (bag !== null) {
    const key = String(bag.key || "");
    if (key !== "") return key;
  }
  const id = Number(item && item.id);
  return Number.isFinite(id) ? "inv:" + id : "";
}

/**
 * 背包容器里已经塞了几件。
 * 注意 inventory.items 是**扁平**的：塞进包的东西仍然在这个数组里，
 * 只是 container 变成 inv:<id>。所以「在身上」≠「container === "inventory"」。
 */
export function stowedCount(raw, bagKey) {
  const key = String(bagKey || "");
  if (key === "") return 0;
  let count = 0;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    if (String(item.container || "") === key) count += 1;
  }
  return count;
}

/**
 * 「背包容量 15，重物按 30% 计」—— 报告与浮字共用的**唯一**一句话。
 *
 * 30% 来自 weightReduction 70（塞进去的货只按 30% 计重）；
 * 这句话里没有「负重上限」四个字，因为背包根本不动 state.maxWeight。
 * 不是背包返回空串（调用方据此闭嘴）。
 */
export function bagText(item) {
  const info = bagInfoOf(item);
  if (info === null) return "";
  const reduction = Math.min(100, Math.max(0, num(info.reduction)));
  const ratio = Math.round(100 - reduction);
  return "背包容量 " + Math.round(num(info.capacity)) + "，重物按 " + ratio + "% 计";
}

/** 绝不能塞进包的东西（钥匙圈 / 钥匙 / 身份证）：门口的门窗判据要能读到它们。 */
const STOW_SKIP_TEXT = /keyring|key ?ring|\bkeys?\b|id ?card|idcard|身份证|钥匙/i;

/**
 * 该塞进背包的候选，按重量降序（重的先塞，省下的公斤才多）。
 *
 * 四条硬排除，一条都不许放宽（都不是「值不值得」的问题，是「塞了就出事」）：
 *   ① 手上那把武器（state.equippedWeapon 对应的 id）—— 手要留着打人；
 *   ② 身上穿着的（equipped === true）、收藏的（favorite）—— 扒下来就出事；
 *   ③ 钥匙圈 / 钥匙 / 身份证 —— 门口的门窗判据全靠它们；带 bag 的挂件一律不塞；
 *   ④ 敷料（lib.dressing.isDressingItem）与装着能喝的水的容器（isDrinkable）——
 *      要用时得能立刻掏到。空容器不在这一条里：它本来就不该被搬回来。
 * 另外只塞 container === "inventory" 的东西（已经在别的容器里的不折腾），
 * 零重量的不塞（塞了也省不下公斤）。
 *
 * options: { limit } —— 一次最多几件（默认 6，硬上界 24）。
 * 返回 [{ id, name, weight, item }]，已按重量降序、同重按 id 升序（稳定）。
 */
export function stowCandidates(raw, bagItem, options) {
  const opts = options || {};
  const want = Number(opts.limit);
  const limit = Number.isFinite(want) && want > 0
    ? Math.min(STOW_LIMIT_CAP, Math.round(want))
    : STOW_DEFAULT_LIMIT;
  const bag = bagOf(bagItem);
  if (bag === null) return [];
  const bagId = Number(bagItem && bagItem.id);
  const heldId = Number(((((raw || {}).state || {}).equippedWeapon) || {}).id);

  const rows = [];
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    const id = Number(item.id);
    if (!Number.isFinite(id)) continue;
    if (Number.isFinite(bagId) && id === bagId) continue; // 包自己
    if (String(item.container || "") !== "inventory") continue; // 已经在别的容器里
    if (item.equipped === true) continue; // ② 身上穿着的
    if (item.favorite === true) continue; // ② 收藏的
    if (Number.isFinite(heldId) && id === heldId) continue; // ① 手上那把武器
    if (bagOf(item) !== null) continue; // ③ 钥匙圈 / 别的包：还要用它们
    const text = String(item.fullType || "") + " " + String(item.name || "");
    if (STOW_SKIP_TEXT.test(text)) continue; // ③ 钥匙 / 身份证
    const dressing = lib.dressing;
    if (dressing && typeof dressing.isDressingItem === "function" && dressing.isDressingItem(item)) continue; // ④ 敷料
    if (isDrinkable(item)) continue; // ④ 装着能喝的水
    const weight = lib.weightOf(item);
    if (!(weight > 0)) continue; // 零重量：塞了也省不下公斤
    rows.push({
      id: id,
      name: String(item.name || item.fullType || "东西"),
      weight: weight,
      item: item
    });
  }

  rows.sort(function (left, right) {
    if (right.weight !== left.weight) return right.weight - left.weight;
    return left.id - right.id;
  });
  return rows.slice(0, limit);
}

/* ══ 背包里多余的空容器：该放下哪几个 ══════════════════════════════
 *
 * 现场那笔账（见文件头最上面）：6 个空杯子当水搬进背包，白占 1.1 公斤。
 * 判档修好之后不会再往里搬，但**已经背在身上的**也得卸下来，
 * 否则这一趟仍然背着它们走完。这里只回答「放下哪几个」，
 * 动作（transfer_item 放回箱子 / 丢地上）在 skills/scavenge_run.js 里。
 */

/**
 * 背包里多余的空容器，已按重量降序排好（重的先卸，腾出来的公斤最多）。
 *
 * 规矩：
 *   · 只挑 isEmptyContainer 的（空杯、空瓶、空壶，空着的水源容器也算）—— 判据不在这里重写；
 *   · 空着但仍然是武器的（Base.Saucepan 平底锅那类）**不卸**：
 *     它不是「空瓶子」，是手上的家伙（tierOf 也是这么把它归 tool 的）；
 *   · 留 KEEP_EMPTY_CONTAINERS（1）个容量最大的：装水还得有个家伙，
 *     一个都不留，下次找到水源就只能用嘴接；
 *   · 只碰 container === "inventory"（或没写 container）的 ——
 *     已经塞在别的袋子里的不折腾，那是另一个 key。
 *
 * options: { limit } —— 一次最多几个（默认 4，硬上界 8）。
 * 返回 [{ id, name, weight, capacity, item }]。
 */
export function emptyCarriedOf(raw, options) {
  const opts = options || {};
  const want = Number(opts.limit);
  const limit = Number.isFinite(want) && want > 0
    ? Math.min(SHED_LIMIT_CAP, Math.round(want))
    : SHED_DEFAULT_LIMIT;

  const empties = [];
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    if (!isEmptyContainer(item)) continue;
    // 空着但能打架的家伙（平底锅）不是「空瓶子」，别把它当垃圾卸掉。
    if (isTool(item)) continue;
    const spot = String(item.container || "");
    if (spot !== "" && spot !== "inventory") continue;
    if (!(lib.weightOf(item) > 0)) continue; // 零重量：卸了也不减负，别白下一道令
    empties.push(item);
  }
  if (empties.length <= KEEP_EMPTY_CONTAINERS) return [];

  // 留容量最大的那个当水壶，其余都算多余。
  empties.sort(function (left, right) {
    const delta = fluidCapacityOf(right) - fluidCapacityOf(left);
    if (delta !== 0) return delta;
    return num(left.id) - num(right.id);
  });
  const spare = empties.slice(KEEP_EMPTY_CONTAINERS);
  spare.sort(function (left, right) {
    const delta = lib.weightOf(right) - lib.weightOf(left);
    if (delta !== 0) return delta;
    return num(left.id) - num(right.id);
  });

  const out = [];
  const stop = Math.min(spare.length, limit);
  for (let index = 0; index < stop; index += 1) {
    const item = spare[index];
    out.push({
      id: Number(item.id),
      name: String(item.name || item.fullType || "空容器"),
      weight: lib.weightOf(item),
      capacity: fluidCapacityOf(item),
      item: item
    });
  }
  return out;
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
 * 判档记忆键里的「液体状态」后缀：空容器与装了东西的容器不能用同一条记忆。
 *
 * 判档现在会看「里面到底有没有能喝的液体」（water 档 / 垃圾档），
 * 而记忆键只看 fullType —— 6 个空杯子和一瓶清水 fullType 完全相同。
 * 所以给液体容器加 `#wet` / `#dry`：空杯子判成垃圾之后，
 * 后面那瓶真水不会跟着被跳过。不是液体容器的东西不加后缀（键的形状一个字没变）。
 */
function fluidStateOf(item) {
  if (!item) return "";
  const fluid = item.fluid;
  const hasFluidField = (fluid && typeof fluid === "object") || Number.isFinite(Number(item.amount));
  if (!hasFluidField) return "";
  return isDrinkable(item) ? "#wet" : "#dry";
}

/**
 * 判档记忆的键：prefix（一般是容器签名）+ 这一件是什么东西（+ 液体状态后缀）。
 * 为什么不用物品 id：id 每件都不同，14 本罐头架就要判 14 遍同一种罐头；
 * 而「这是什么货」决定的是安全性 / 档位，同一件货在哪个箱子、哪栋楼都一样。
 * 唯一会随实例变化的量（还剩多少液体）现在是**判档依据**，所以它进键（#wet / #dry）；
 * 其余会变的量（耐久）仍由排序分现算，不进记忆 —— 这样记忆永远不会给出过时的档位。
 *
 * 背包也一样安全：isBackpack 只看 bag.capacity / canBeEquipped / category，
 * 全是「这是什么东西」的属性，同一型号的包在哪都得出同一个答案。
 */
export function candKeyOf(item, prefix) {
  if (!item) return "";
  const head = prefix === undefined || prefix === null ? "" : String(prefix);
  const body = String(item.fullType || item.name || item.id || "");
  return head + "|" + body + fluidStateOf(item);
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
