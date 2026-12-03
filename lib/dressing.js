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
 *          四处流血从 42.5% 一路流到 0.4%。
 * 病因：这件抹布**既没有 clothing 字段，也没有 rippable 字段**。
 *
 * ── 第 10 / 18 代：虚报布源同样杀死人，只是死法更慢 ──────────────
 * 长袜 Base.Socks_Long 的右键菜单里根本没有「撕开衣服」，却被「看着像衣服」的名字兜底
 * 判成布源 → guard 的 hasClothSources 恒真、永远不进冷却。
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
 * ── 第 21 / 22 代：候选口径一宽一窄的两次翻车 ───────────────────
 * 第 21 代把「有槽位就算候选」放宽到全部衣物，结果四次盲探右键菜单全空
 * （袜带 / 皮带 / 穿着中的四角裤都没有「撕开衣服」）；第 22 代补了材质白名单
 * （isTearableCloth）与真敷料 RippedSheets，撕不撕得动由技能逐个探针验收。
 *
 * ── 第 23 代：鞋的口径必须和 lib/barefoot 同一把尺子 ──────────────
 * 现场实测两条事实：
 *   一、当时角色开局 barefoot:true、shoesCondition:null；
 *      把 Base.Socks_Heavy（bodyLocation 为 base:socks）wear_item 穿上**成功**之后，
 *      state.barefoot 仍是 true、state.shoesCondition 仍是 null
 *      —— 袜子占袜子槽，**不填鞋槽**，穿袜不等于有鞋；
 *   二、那栋楼三处容器（货架、垃圾桶）翻遍只有一双厚袜，没有鞋。
 * 于是本文件的鞋清点跟着收紧：
 *   · isShoeItem 只认**鞋槽**（bodyLocation 含 shoes / boots），
 *     槽位是 base:socks 的一律剔除，名字像鞋也不算；
 *   · 新增 isSockItem / sockItems / socksOnly —— 把「只找到袜子」单独说出来，
 *     免得下一轮又拿一双厚袜当一双鞋、把找鞋的路提前收工。
 *
 * ── 第 31 代：窗帘 / 床单 / 毯子也是布源 ──────────────────────────
 * 死链：赤脚开局 → 14 个容器翻遍没鞋 → 脚磨伤只能慢走 → 甩不开僵尸被抓起伤颈 →
 *      Neck 局部 health 归零 + 感染 → 全程零绷带零药 → 血量从 100% 单向掉到 0。
 * 第 13 / 14 / 15 代连续三次死在同一条链上，卡点全在清点：
 * 判「现场没有布」→ guard 一帧都不许派活（第 17 条）→ 伤口永远敞着。
 * 可现场明明还有两种布没被数进去：
 *   一、容器里的 **床单 / 毯子 / 枕套**（Base.Sheet / Base.Blanket / Base.PillowCase）——
 *      和 T 恤一样能撕成布条，只是白名单里漏了 curtain / blanket；
 *   二、**窗户上挂着的窗帘**：doors 快照里 type=window 且 hasCurtain:true 的那一扇，
 *      取下来就是一块床单，床单再撕就是绷带。
 * → 新增 isCurtainItem / isSheetCloth / curtainWindows / curtainSourceCount，
 *   并把窗帘窗口数并入 clothSourceCount、containerSources、describe、sourceText；
 *   棉布白名单（可撕 / 名字兜底两档）补上 curtain / blanket / 床单 / 毯子 / 被单。
 *   取窗帘这一步由 skills/find_dressing.js 执行（探针只读扫菜单，回读背包验收），
 *   本文件只负责「现场还有没有这种东西」这一件事。
 *
 * ── 第 32 代（**已被第 55 代实测推翻，见下一段，别照这条办事**）──
 * 当时写下的是：「抹布本身就是敷料，根本不用先撕；抹布（DishCloth / DishTowel / 抹布 /
 * 洗碗布 / 破布）直接当绷带用，所以 DRESSING_HINT 要把这一档补进去。」
 * 这条结论是错的。它让 carriedDressingCount 把抹布数成敷料，
 * 于是两处把关同时松开，第 55 代 7 处流血流到死。
 *
 * ── 第 55 代现场反证：**抹布不等于绷带**（本次改的就是这一笔）──────
 * 铁证：背包里两块 Base.DishCloth（抹布，drainable.usesLeft 分别是 0.3 和 0.7），
 *      遥测每一帧都写「有敷料 2 件」，同一时刻：
 *        bandage{emergency:true}
 *        → {"ok":true,"data":{"ok":true,"queued":[],
 *           "untreatedForLackOfBandages":["Torso_Upper"],"emergency":true}}
 *      `queued` 是空的、报的是 untreatedForLackOfBandages ——
 *      **引擎的 bandage 原语根本没用那两块抹布，一帧都没包上**，
 *      之后 7 处流血一路流到死。
 *
 * 也就是说：名字里带「布」不等于 bandage 原语会用。判据必须分两档，永远不许合成一个数：
 *   ① **绷带类**（引擎承认的，bandage 原语真的会消耗）：
 *      · item.medical.canBandage === true（引擎权威字段，最优先）；
 *      · 名字 / 全名命中 Base.Bandage / Base.RippedSheets / Sterilized / Gauze /
 *        绷带 / 创可贴 / 纱布 / 布条。
 *      → 只有这一档进 carriedDressingCount，也只有这一档能当作「手里有敷料」的证据。
 *   ② **布候选**（名字像布，但 bandage 原语不认，必须先撕成 Base.RippedSheets）：
 *      · Base.DishCloth / DishTowel / HandTowel / WashCloth / Rag、
 *        抹布 / 洗碗布 / 擦碗布 / 毛巾 / 浴巾 / 破布 / 碎布。
 *      → 单独走 clothCandidateCount 报出来（「手里没有真绷带，只有 M 块抹布类布料，得先撕」），
 *        绝不拿它去告诉 guard「手里有敷料」。
 *
 * 因为 bandage 原语不可靠，止血的正确路线钉死在知识库 knowledge/bandage_reality.md：
 *   bandage 先试一次 → 回 untreatedForLackOfBandages 就去找可撕的布 →
 *   走「撕开衣服」菜单撕成 Base.RippedSheets（探针只认 fn OnNewCraft，回读背包验收）→
 *   再 bandage，最后回读 state.injuries 里 bandaged === true 才算包上。
 * 本文件只负责「手上到底有没有真绷带、还有没有布可撕」这一件事。
 *
 * ── 第 34 代：赤脚判据与 lib/barefoot 收成同一条，缺数据一律按有鞋 ──
 * 现场实测（当前这一代）：`state.shoesCondition = 24`（鞋就在脚上），
 * 而 `state.barefoot` 这个键在 state 里**压根不存在**（不是 true，也不是 false）。
 * 本文件原来的 barefootOf 只有一句「`shoesCondition === null` 就算赤脚」，
 * 于是「读不到鞋槽」被写成「赤脚」：撤离降速、一趟压成 20 格、排一趟找鞋、
 * 摘要写「赤脚磨伤」—— 全都发生在一个穿着鞋的人身上。
 * → 一、barefootOf 改成和 lib/barefoot.barefootNow() **逐字同一条**判据：
 *      ① 鞋槽是有限数字 → 它说了算（> 0 有鞋、≤ 0 磨穿）；
 *      ② 数字不成立时才看 `state.barefoot === true`；
 *      ③ 其余（null / undefined / 键不存在 / 不是数字）→ **按有鞋**。
 *   二、socksOnly().barefoot 跟着改：原来写的是 `shoesOn(raw) !== true`
 *      （读不到就报「赤脚」），现在一律走 barefootOf，不再和 lib/barefoot 打架。
 *   三、shoeText 补一档「读不到鞋槽 → 按有鞋算」，不再把它说成「赤脚」。
 *   唯一的实现只有 lib/barefoot 那一份；本文件优先取它（lib.barefootNow），
 *   取不到时才走一段字面相同的本地副本 —— 绝不另留第二条判据。
 *
 * ── 第 56 代现场实测：**毛巾撕不动**（本次改的第二笔）────────────
 * 只读菜单探针（永不匹配的 expectFn，桥回显真实 fn）实测 Base.BathTowel：
 *   itemId 1724449620，name 毛巾，category Item，weight 0.3，
 *   drainable{usesLeft:1}，equipped false
 *   path[1] OnPrimaryWeapon / path[2] OnSecondWeapon /
 *   path[3] onDropItems   / path[4] onPlaceItemOnGround
 *   path[5] 及之后一律 no option at path —— **菜单里根本没有「撕开衣服」**。
 *
 * 而旧白名单里有 `towel`，于是 isTearableCloth(毛巾) === true：
 *   · skills/stock_dressings.js 为它白跑一趟（探 [1..8] 全空，记「这件不能撕」）；
 *   · 收尾还写着「N 格内没有放着绷带/布条/抹布/窗帘布的容器」，
 *     而毛巾就在身上、恰恰从没被当成过布源 —— 两句话互相打脸。
 * → 所以 `towel` / `毛巾` / `浴巾` 从**可撕白名单**（TEARABLE_TYPE_HINT /
 *   TEARABLE_NAME_HINT）里移出，并在 isTearableCloth 里加一道 TOWEL_NOT_TEARABLE 硬挡。
 *
 * 分寸（一个字都不许多走）：
 *   · 毛巾**仍然是布**：继续留在 CLOTH_DRESSING_HINT（布候选）、CLOTH_ALLOW_TYPE /
 *     CLOTH_ALLOW_NAME（名字兜底）、SHEET_TYPE_HINT / SHEET_NAME_HINT（拆窗帘验收）里。
 *     它只是「这块布撕不动」，不是「这不是布」；
 *   · 唯一能翻案的还是引擎自己的字段：rippable / rippableWorn 写着 RipClothing / RipSheets
 *     时照样算可撕（engineRippable 的判断排在毛巾硬挡之前）。
 *
 * ── 第 56 代现场实测：**穿在身上的衣服没有撕的入口，必须先脱** ──────
 * 长袖 T 恤 itemId 114459988，equipped:true 时 path[1..8] 是
 *   OpenHandcraftWindow / onInspectClothing / onUnEquip / onDropItems /
 *   onPlaceItemOnGround / onPutItems / 子菜单头 / no option
 * —— 没有撕开项，此时字段是 rippableWorn:"RipClothing"。
 * 执行 onUnEquip 之后字段变成 rippable:"RipClothing"，菜单重排为
 *   onWearItems / OnNewCraft / OpenHandcraftWindow / onInspectClothing，
 * 撕的入口在 [2]，并对它下发撕布成功。
 * 所以本文件对穿戴件只承认一件事：**它是一块「要先脱才能撕」的布**，
 * 具体「探 onUnEquip → 重探菜单 → 找 OnNewCraft」的活由
 * skills/stock_dressings.js（tearWorn 参数）与 skills/make_bandage.js 负责。
 *
 * 口径（宁可少数不许虚报，但也绝不许把真布判没了）：
 *   · 绷带贴图不是布，也不是敷料；用光的（usesLeft <= 0）不是敷料；
 *   · 引擎显式 rippable:false 不是布；
 *   · 引擎显式可撕（rippable / rippableWorn）是布，穿在身上也算（但要先脱）；
 *   · 有穿戴槽位的衣物一律算「可以试着撕」的候选（撕没撕成由技能回读验收）；
 *   · **可撕的棉布类**另有 isTearableCloth 白名单，皮带 / 袜带 / 皮革 / 金属不算；
 *     **毛巾 / 浴巾 / 浴巾类一律不算**（第 56 代实测：菜单里没有撕开衣服）；
 *   · **现成敷料只认绷带类**：medical.canBandage 为真，或名字/全名里带
 *     bandage / RippedSheets / Sterilized / Gauze / 绷带 / 创可贴 / 纱布 / 布条，
 *     **但穿在身上的不算、槽位是 base:bandage 的贴图不算、用光的不算**；
 *   · **抹布 / 毛巾 / 破布这一档不是敷料**（第 55 代铁证），它只进 clothCandidateCount，
 *     要包伤口必须先撕成 RippedSheets；
 *   · 脏绷带（名字带 dirty / 脏）单独算，不当成「干净敷料」；
 *   · 鞋只认鞋槽衣物；袜子单独算袜子，永远不冒充鞋；
 *   · 窗帘只认 hasCurtain === true 的窗（缺字段不算），并被单独数出来。
 */

/** 默认搜索半径（格）：和 guard 的容器半径同口径。 */
const CONTAINER_RADIUS = 8;

/**
 * ① **绷带类**的名字特征：bandage 原语真的会消耗的东西。
 *
 * 第 55 代改写：这一档只留引擎认的，抹布 / 洗碗布 / 擦碗布 / 破布 / 碎布
 * 全部移出（它们进下面的 CLOTH_DRESSING_HINT）。
 * 铁证见文件头：两块 Base.DishCloth 被算成敷料，bandage 回 queued:[] +
 * untreatedForLackOfBandages，7 处流血流到死。
 */
const BANDAGE_TYPE_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|sterilized|绷带|创可贴|纱布|布条/i;

/**
 * ② **布候选**的名字特征：名字像布、但 bandage 原语不认，必须先撕成 RippedSheets。
 * 这一档只给 clothCandidateCount / 撕布技能用，**永远不进 carriedDressingCount**。
 * 英文 fullType（DishCloth / DishTowel / Washcloth）与中文 name（抹布 / 洗碗布）都要命中。
 *
 * 第 56 代：毛巾（towel / 毛巾 / 浴巾）**继续留在这里** —— 它是布，只是撕不动
 * （不是可撕的布源，见 TOWEL_NOT_TEARABLE）。
 */
const CLOTH_DRESSING_HINT =
  /dish_?cloth|dish_?towel|hand_?towel|wash_?cloth|(^|[._\s])rags?([._\s]|$)|抹布|洗碗布|擦碗布|毛巾|浴巾|破布|碎布/i;

/** 脏绷带：包上去要冒感染风险，单独算一档，不当成「干净敷料」。 */
const DIRTY_HINT = /dirty|soiled|血污|脏/i;

/**
 * 名字兜底的白名单：只有这几样布制品，在既没有引擎标记、又没有穿戴槽位时才算布。
 * Base.DishCloth 抹布就是第 9 代用命换来的那一条，必须留着 ——
 * 它是**布源**（能撕），不是敷料（第 55 代）。
 * 第 31 代补：窗帘 / 床单以外的毯子、被子 —— 它们全是能撕的棉布。
 * 第 56 代：towel / 毛巾 / 浴巾 留在这一档（它们是布），
 * 但**不进 isTearableCloth** —— 实测菜单里没有「撕开衣服」。
 */
const CLOTH_ALLOW_TYPE =
  /dish_?cloth|towel|pillow_?case|blanket|curtain|(^|[._\s])sheets?([._\s]|$)|(^|[._\s])rags?([._\s]|$)/i;
const CLOTH_ALLOW_NAME = /抹布|毛巾|浴巾|床单|被单|被子|毯子|窗帘|枕套|枕巾|破布|碎布/i;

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
 * 第 31 代补 curtain（窗帘）与 blanket（毯子）—— 这两样一直在现场，却从来没被数过。
 *
 * 第 56 代：**移出 `towel`**。现场只读探针实测 Base.BathTowel（毛巾，itemId 1724449620）
 * 的 path[1..4] 只有 OnPrimaryWeapon / OnSecondWeapon / onDropItems / onPlaceItemOnGround，
 * path[5] 之后一律 no option —— 菜单里没有「撕开衣服」。
 * 它继续留在 CLOTH_DRESSING_HINT / CLOTH_ALLOW_TYPE 里（是布），但不在这里（撕不动）。
 */
const TEARABLE_TYPE_HINT =
  /boxer|t_?shirt|shirt|blouse|dress|skirt|sock|sheet|scarf|sweater|jumper|cardigan|sweatshirt|hoodie|pants|trouser|jeans|shorts|underwear|panties|robe|camisole|tank_?top|\bvest\b|blanket|curtain|pillow_?case|dish_?cloth|(^|[._\s])rags?([._\s]|$)/i;

/**
 * 第 22 代：中文名字口径（引擎字段缺失时兜底）。第 31 代补 毯子 / 被子 / 被单。
 * 第 56 代：**移出 毛巾 / 浴巾**（同上，实测撕不动）。
 */
const TEARABLE_NAME_HINT =
  /四角裤|内裤|T恤|恤|衬衫|连衣裙|裙子|短裙|长裙|袜子|长袜|床单|被单|被子|毯子|抹布|围巾|毛衣|背心|裤子|长裤|短裤|枕头|窗帘|帘子|破布|碎布/i;

/**
 * 第 22 代：**一定没有「撕开衣服」**的东西 —— 皮革 / 金属 / 皮带 / 袜带 /
 * 防汗带 / 腰带 / 手套 / 鞋 / 头盔 / 口罩 / 伤口贴图。
 */
const TEARABLE_REJECT =
  /leather|metal|chainmail|\bbelt\b|garter|sweatband|waistband|suspender|strap|harness|kevlar|armor|helmet|mask|glove|mitten|\bboot|shoe|sneaker|glasses|goggles|watch|jewel|wound|bandage|皮带|腰带|袜带|防汗带|皮革|金属|铁|伤口|绷带/i;

/**
 * 第 56 代新增：**毛巾类撕不动**的硬挡（只作用于 isTearableCloth）。
 *
 * 现场实测（Base.BathTowel，itemId 1724449620，equipped:false）：
 *   菜单只有 OnPrimaryWeapon / OnSecondWeapon / onDropItems / onPlaceItemOnGround，
 *   path[5] 起一律 no option at path —— 没有「撕开衣服」。
 * 它盖住 Base.BathTowel / DishTowel / HandTowel / WashCloth 与中文 毛巾 / 浴巾 / 擦碗布，
 * **但只挡「可撕」这一档**：布候选（isClothCandidate）、名字兜底（clothLikeItem）、
 * 床单档（isSheetCloth）里照旧算布。
 * 引擎明确写 rippable / rippableWorn 时不算被挡（判断顺序在 isTearableCloth）。
 */
const TOWEL_NOT_TEARABLE = /towel|毛巾|浴巾|擦碗布/i;

/* ── 第 31 代：窗帘 / 床单 / 毯子的名字口径 ────────────────────── */

/** 物品档的窗帘（玩家收下来的 Base.Curtains* 之类）。 */
const CURTAIN_TYPE_HINT = /curtain/i;
const CURTAIN_NAME_HINT = /窗帘|帘子|帷幔/i;

/**
 * 床单 / 毯子 / 枕套 / 毛巾：都能撕成布条。
 * 第 56 代注：这一档是「拆窗帘拿到了什么布」的**验收**口径（不是可撕资格），
 * 所以 towel 照样留着 —— 毛巾是布，只是撕不动（撕不撕得动由可撕白名单回答）。
 */
const SHEET_TYPE_HINT = /blanket|towel|pillow_?case|(^|[._\s])sheets?([._\s]|$)|curtain/i;
const SHEET_NAME_HINT = /床单|被单|被子|毯子|毛巾|浴巾|枕套|枕巾|窗帘|帘子/i;

/** 名字像布其实给不出布：窗帘杆 / 挂钩。 */
const CURTAIN_REJECT = /rod|rail|hook|bracket|杆|钩|架/i;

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
  if (String(item.rippable || "") === "RipSheets") return true;
  if (item.rippableWorn === true) return true;
  if (String(item.rippableWorn || "") === RIP_CLOTHING) return true;
  if (String(item.rippableWorn || "") === "RipSheets") return true;
  return false;
}

function engineStatesUnrippable(item) {
  if (!item) return false;
  const value = item.rippable;
  if (value === undefined || value === null || value === "") return false;
  return value !== true && String(value) !== RIP_CLOTHING && String(value) !== "RipSheets";
}

/**
 * 这件东西是不是已经用光了（drainable.usesLeft <= 0）。
 * 第 32 代：一块用光的布包不住伤口，别拿它骗 guard 说「手里有敷料」。
 * 字段缺失 / 不是数字时一律按「没用过」处理 —— 缺数据不许把救命的东西判没。
 */
function drainableEmpty(item) {
  const drainable = item && item.drainable;
  if (!drainable || typeof drainable !== "object") return false;
  const left = drainable.usesLeft;
  if (left === undefined || left === null || left === "") return false;
  const value = Number(left);
  if (!Number.isFinite(value)) return false;
  return value <= 0;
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
 * 这件东西是不是**引擎承认的绷带类** —— 也就是 bandage 原语真的会消耗的东西。
 *
 * 判据只有两条（按顺序）：
 *   ① item.medical.canBandage === true —— 引擎自己的权威字段；
 *   ② 名字 / 全名命中 BANDAGE_TYPE_HINT（bandage / RippedSheets / Sterilized / Gauze /
 *      绷带 / 创可贴 / 纱布 / 布条）。
 * 排除：穿在身上的贴图（第 20 代）、base:bandage 槽位、已经用光的（usesLeft <= 0）。
 *
 * **抹布 / 毛巾 / 破布一律不在这里**（第 55 代铁证：bandage 原语不认它们，
 * 回 queued:[] + untreatedForLackOfBandages）。它们走 isClothCandidate。
 */
export function isBandageClass(item) {
  if (!item) return false;
  if (wornOverlay(item)) return false;
  if (drainableEmpty(item)) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return BANDAGE_TYPE_HINT.test(textOf(item));
}

/**
 * 这件东西能不能**现在**拿来包伤口 —— 窄口径：只有绷带类算。
 *
 * 第 55 代改写（名字保留是为了不动调用方，语义收窄）：
 * 旧实现把抹布 / 洗碗布 / 擦碗布 / 破布也算进来，于是 carriedDressingCount 虚报，
 * guard 与技能一起以为「手里有敷料」，而 bandage 原语一帧都没包上，7 处流血流到死。
 * 现在它就是 isBandageClass 的别名：**抹布不是敷料**，要先撕成 RippedSheets。
 */
export function isDressingItem(item) {
  return isBandageClass(item);
}

/** 这是不是「脏绷带」（名字带 dirty / 脏）：能包，但要冒感染风险，单独算一档。 */
export function isDirtyDressing(item) {
  if (!isBandageClass(item)) return false;
  return DIRTY_HINT.test(textOf(item));
}

/**
 * 这件东西是不是**布候选**：名字像布，但 bandage 原语不认，必须先撕成 RippedSheets。
 *
 * 第 55 代新增。判据：不是绷带类、不是穿在身上的贴图、没用光、
 * 名字 / 全名命中 CLOTH_DRESSING_HINT（DishCloth / DishTowel / HandTowel / WashCloth / Rag /
 * 抹布 / 洗碗布 / 擦碗布 / 毛巾 / 浴巾 / 破布 / 碎布），
 * 并且不被「名字像布其实不是布」的硬拒绝（袜 / 鞋 / 手套 / 皮革 / 雨衣）拦住。
 *
 * 它的唯一用途是「如实说清楚手里那块布还得先撕」，**不许拿它冒充敷料**。
 * 第 56 代：毛巾在这一档里照旧算布（它只是撕不动，不是不是布）。
 */
export function isClothCandidate(item) {
  if (!item) return false;
  if (wornOverlay(item)) return false;
  if (drainableEmpty(item)) return false;
  if (isBandageClass(item)) return false;
  const text = textOf(item);
  if (CLOTH_HARD_REJECT_A.test(text)) return false;
  if (CLOTH_HARD_REJECT_B.test(text)) return false;
  return CLOTH_DRESSING_HINT.test(text);
}

/**
 * 这件东西像不像一块「能撕出布条的布」（名字兜底，不看引擎标记、不看穿戴槽位）。
 * 第 9 代：Base.DishCloth 既没 clothing 也没 rippable，全靠这一条才认得出来。
 * 第 31 代：窗帘（Curtains*）与毯子（Blanket）也走这一条。
 * 第 55 代：它认的是**布源**身份，和「能不能直接包」是两件事，别混。
 * 第 56 代：毛巾在这里仍然是布；能不能撕另由 isTearableCloth 判（毛巾：不能）。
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
 * 第 56 代实测提醒：**穿着的时候菜单里没有「撕开衣服」**，字段也是 rippableWorn；
 * 必须先 onUnEquip，之后同一件 item 的字段才变成 rippable:"RipClothing"、菜单里出现 OnNewCraft。
 * 所以这个函数只回答「它是一件要先脱才能撕的布」，不代表现在就能撕。
 */
export function isWornRippableCloth(item) {
  if (!item) return false;
  if (item.rippableWorn === true) return true;
  return String(item.rippableWorn || "") === RIP_CLOTHING;
}

/**
 * 这件东西能不能撕成布条 —— **宽口径**的候选判据（第 21 代）。
 * 真要派人去撕时必须先过 isTearableCloth 的棉布白名单（第 22 代），
 * 毛巾会在那里被挡下来（第 56 代实测：撕不动）。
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
 * 第 56 代：**毛巾 / 浴巾 / 擦碗布一律不算**。
 * 现场实测 Base.BathTowel（itemId 1724449620）的右键菜单只有
 * OnPrimaryWeapon / OnSecondWeapon / onDropItems / onPlaceItemOnGround，
 * path[5] 之后 no option —— 根本没有「撕开衣服」。
 * 旧白名单里的 `towel` 让它被当成布源，害得 skills/stock_dressings.js 白跑一趟。
 *
 * 唯一能翻案的还是引擎自己的字段：rippable / rippableWorn 写了
 * RipClothing / RipSheets 时照样算可撕（engineRippable 排在毛巾硬挡之前）。
 */
export function isTearableCloth(item) {
  if (!item) return false;
  if (isBandageOverlay(item)) return false;
  const text = textOf(item);
  if (engineStatesUnrippable(item)) return false;
  if (engineRippable(item)) return true;
  if (TEARABLE_REJECT.test(text)) return false;
  // 第 56 代：毛巾类撕不动（实测菜单里没有撕开衣服），挡在材质白名单之前。
  if (TOWEL_NOT_TEARABLE.test(text)) return false;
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
 * 第 55 代：绷带类（真能直接包的）不进这张表 —— 它们直接用。
 * 抹布这一类**进**这张表：它不是敷料，但它是最典型的「撕成布条」的原料
 * （撕不撕得动由 skills/make_bandage.js 的菜单探针 + 回读验收回答，本文件不猜）。
 * 第 56 代：**毛巾不进** —— 实测菜单里没有撕开衣服（见 isTearableCloth）。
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

/* ────────────────────────────────────────────────────────────────
 * 第 55 代：**敷料清点分成两个数，永远不许合成一个**。
 *
 * 铁证：两块 Base.DishCloth（usesLeft 0.3 / 0.7）被算成「有敷料 2 件」，
 *      同一帧 bandage{emergency:true} 回
 *        {"queued":[],"untreatedForLackOfBandages":["Torso_Upper"]}
 *      —— 引擎一帧都没包上，之后 7 处流血一路流到死。
 *
 *   · carriedDressingCount      —— 只数**引擎承认的绷带类**（干净、能用）。
 *                                  guard 的「有真绷带就包」只看这一个数。
 *   · carriedClothCandidateCount —— 抹布 / 毛巾 / 破布这一档，**必须先撕**。
 *                                  单独报，绝不拿去冒充敷料。
 *   · carriedDirtyDressingCount  —— 脏绷带，另外报（能包，但冒感染风险）。
 * ──────────────────────────────────────────────────────────────── */

/**
 * 背包里有几件**真绷带**（引擎承认的绷带类，且不是脏的）。
 * 第 20 代：穿在身上的贴图不算；第 32 代：用光的不算；
 * 第 55 代：**抹布 / 毛巾 / 破布不算**（它们不是敷料，走 clothCandidateCount）。
 *
 * 这就是 guard 的唯一依据：这个数为 0 时，「手里有敷料」这句话一个字都不许说。
 */
export function carriedDressingCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (!isDressingItem(item)) continue;
    if (isDirtyDressing(item)) continue;
    count += 1;
  }
  return count;
}

/** 背包里有几件脏绷带（能包，但冒感染风险，单独报）。 */
export function carriedDirtyDressingCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isDirtyDressing(item)) count += 1;
  }
  return count;
}

/** 背包里有几块「名字像布、但 bandage 原语不认」的东西（抹布 / 毛巾 / 破布…）。 */
export function carriedClothCandidateCount(raw) {
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isClothCandidate(item)) count += 1;
  }
  return count;
}

/** 那几块布的名字（收尾 / 浮字用，最多取 4 个名字，别再遍历一遍）。 */
export function carriedClothCandidateNames(raw) {
  const names = [];
  for (const item of itemsOf(raw)) {
    if (!isClothCandidate(item)) continue;
    names.push(String((item && (item.name || item.fullType)) || "布"));
    if (names.length >= 4) break;
  }
  return names;
}

/** 一句话说清「手里到底有没有真绷带」：这是全仓唯一该说这句话的地方。 */
export function dressingText(raw, options) {
  const info = describe(raw, options);
  if (info.carriedDressing > 0) {
    const dirty = info.dirtyDressing > 0 ? "（另有脏绷带 " + info.dirtyDressing + " 件）" : "";
    return "手里有 " + info.carriedDressing + " 件真绷带" + dirty;
  }
  if (info.clothCandidates > 0) {
    const names = carriedClothCandidateNames(raw);
    const which = names.length > 0 ? "（" + names.join("、") + "）" : "";
    return "手里没有真绷带，只有 " + info.clothCandidates + " 块布" + which + "，得先撕成布条";
  }
  if (info.dirtyDressing > 0) return "手里只有脏绷带 " + info.dirtyDressing + " 件";
  return "手里没有真绷带";
}

/* ────────────────────────────────────────────────────────────────
 * 第 31 代：窗帘 / 床单 / 毯子 —— 现场一直有、却从来没被数过的布源。
 *
 * 现场铁证（第 13 / 14 / 15 代连续三次致死）：
 *   赤脚开局 → 14 个容器翻遍没有鞋 → Foot_L 磨伤 → 只能慢走 → 甩不开僵尸 →
 *   Neck 被抓 scratched + woundInfected、局部 health 归零 →
 *   全程零绷带零药，血量从 100% 单向掉到 12.5% 再归零，反复 low_health_escape 却从不处理伤口。
 * 而这类现场旁边往往就有挂着窗帘的窗户：取下来是一块床单，床单能撕成绷带。
 * 所以「现场还有没有布」这一问必须把窗帘算进去，否则 guard 的第 17 条会把人钉死在原地。
 * ──────────────────────────────────────────────────────────────── */

/** 这件东西是不是「窗帘」（物品档；收下来之后进背包的那种）。 */
export function isCurtainItem(item) {
  if (!item) return false;
  const text = textOf(item);
  if (CURTAIN_REJECT.test(text)) return false;
  if (CURTAIN_TYPE_HINT.test(String(item.fullType || ""))) return true;
  return CURTAIN_NAME_HINT.test(String(item.name || ""));
}

/**
 * 这件东西是不是「一块能撕的布」的床单档：窗帘 / 床单 / 毯子 / 枕套 / 毛巾。
 * 和 isTearableCloth 的区别是：这里**不看**穿戴槽位，只看名字 —— 用来验收「拆窗帘拿到了布」。
 * 第 56 代注：毛巾留在这一档是**故意的** —— 它确实是布（验收要用），
 * 只是撕不动；「能不能撕」的唯一口径是 isTearableCloth。
 */
export function isSheetCloth(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (isBandageOverlay(item)) return false;
  const text = textOf(item);
  if (CURTAIN_REJECT.test(text)) return false;
  if (isDressingItem(item)) return true;
  if (SHEET_TYPE_HINT.test(String(item.fullType || ""))) return true;
  return SHEET_NAME_HINT.test(String(item.name || ""));
}

/** 这一扇窗的窗帘还能不能拆（引擎字段缺失一律不算，不猜）。 */
function hasCurtainFlag(row) {
  if (!row) return false;
  if (row.hasCurtain === true) return true;
  if (row.curtains === true) return true;
  if (row.curtain === true) return true;
  return false;
}

/** 这一行是不是窗（type === "window" 或 class === "IsoWindow"）。 */
function isWindowRow(row) {
  if (!row) return false;
  if (String(row.type || "") === "window") return true;
  return String(row.class || "") === "IsoWindow";
}

/**
 * 附近挂着窗帘、能拆出床单的窗户清单（按距离升序）。
 * 判据只用引擎字段：type/class 是窗、hasCurtain === true、没被钉死、同层、在半径内。
 * 返回 [{ objectKey, x, y, z, distance, open }] —— 真正去拆的是 skills/find_dressing.js。
 */
export function curtainWindows(raw, options) {
  const radius = radiusOf(options);
  const state = (raw || {}).state || {};
  const hereZ = typeof state.z === "number" && Number.isFinite(state.z) ? state.z : null;
  const out = [];
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!isWindowRow(row)) continue;
    if (!hasCurtainFlag(row)) continue;
    if (row.barricaded === true) continue;
    if (row.curtainTaken === true || row.curtainsTaken === true) continue;
    const rowZ = Number(row.z);
    if (hereZ !== null && Number.isFinite(rowZ) && rowZ !== hereZ) continue;
    const distance = Number(row.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    out.push({
      objectKey: row.objectKey === undefined ? null : String(row.objectKey),
      x: Number(row.x),
      y: Number(row.y),
      z: Number.isFinite(rowZ) ? rowZ : (hereZ === null ? 0 : hereZ),
      distance: Number.isFinite(distance) ? distance : Infinity,
      open: row.open === true
    });
  }
  out.sort(function (left, right) { return left.distance - right.distance; });
  return out;
}

/** 附近有几扇能拆窗帘的窗（这就是「现场还有多少块床单」）。 */
export function curtainSourceCount(raw, options) {
  return curtainWindows(raw, options).length;
}

/**
 * 附近容器里的补给：可撕衣物几件、真绷带几件、装着这些东西的容器有几个、
 * 挂着窗帘的窗有几扇。半径外的一律不算 ——「二十米外那栋楼里也许有绷带」不是现在能拿到的东西。
 *
 * 第 55 代：dressing 只数**真绷带**；抹布这一类落进 cloth（它们要撕才能用），
 * 所以「现场还有没有布」的口径一个字都没变小，只是「有没有现成绷带」不再虚报。
 * 第 56 代提醒：cloth 这一格是「值得去试一下的布」，毛巾也算在内 ——
 * 它撕不动这件事只有 isTearableCloth 知道，别在这一格里替它改口径。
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
      if (isDressingItem(item) && !isDirtyDressing(item)) {
        dressing += 1;
        hit = true;
        continue;
      }
      if (isTearCandidate(item) || isClothCandidate(item)) {
        cloth += 1;
        hit = true;
      }
    }
    if (!hit) continue;
    boxes += 1;
    if (Number.isFinite(distance) && (nearest === null || distance < nearest)) nearest = distance;
  }
  return {
    cloth: cloth,
    dressing: dressing,
    boxes: boxes,
    nearest: nearest,
    radius: radius,
    curtains: curtainSourceCount(raw, { radius: radius })
  };
}

/**
 * 现场一共能拿到几份布：背包里的可撕衣物 / 布制品（含身上穿着的）
 * + 附近容器里的同类与**真绷带** + **附近挂着窗帘的窗（第 31 代）**。
 */
export function clothSourceCount(raw, options) {
  const near = containerSources(raw, options);
  return carriedClothCount(raw) + near.cloth + near.dressing + near.curtains;
}

/**
 * 到底有没有可能弄到敷料。
 * 第 55 代：这里看的是「弄得到」，所以抹布类布源照样算数 ——
 * 它能撕成 RippedSheets 就凭它一条命。
 * 但**「现在手里就有能直接用的敷料」这个判断不许调它**，那个只认 carriedDressingCount。
 */
export function canObtainDressing(raw, options) {
  if (carriedDressingCount(raw) > 0) return true;
  return clothSourceCount(raw, options) > 0;
}

/**
 * 一份给护栏和摘要共用的明细。
 * 第 55 代新增三格（纯加法，旧字段含义不变）：
 *   · dirtyDressing     —— 脏绷带几件（能包，但冒感染风险）；
 *   · clothCandidates   —— 抹布 / 毛巾 / 破布这一档几件，**必须先撕**；
 *   · readyToBandage    —— 「现在这一发 bandage 有没有可能包上」，
 *                          只认真绷带（= carriedDressing > 0），不认抹布。
 */
export function describe(raw, options) {
  const near = containerSources(raw, options);
  const carriedCloth = carriedClothCount(raw);
  const carriedDressing = carriedDressingCount(raw);
  const dirtyDressing = carriedDirtyDressingCount(raw);
  const clothCandidates = carriedClothCandidateCount(raw);
  const curtains = near.curtains;
  const clothSource = carriedCloth + near.cloth + near.dressing + curtains;
  return {
    clothSource: clothSource,
    carriedCloth: carriedCloth,
    wornCloth: wornClothCount(raw),
    tearCandidates: carriedCloth,
    wornCandidates: wornClothCount(raw),
    tearableCloth: tearableClothCount(raw),
    carriedDressing: carriedDressing,
    dirtyDressing: dirtyDressing,
    clothCandidates: clothCandidates,
    readyToBandage: carriedDressing > 0,
    containerCloth: near.cloth,
    containerDressing: near.dressing,
    boxes: near.boxes,
    curtains: curtains,
    nearest: near.nearest,
    radius: near.radius,
    obtainable: carriedDressing > 0 || clothSource > 0
  };
}

/**
 * 一句话说清补给现状（给浮字和日志用）。
 *
 * 第 55 代改口径：有真绷带就说「包里有 N 件真绷带」；
 * 只有抹布时**必须**说「只有 M 块抹布类布料，得先撕」，绝不写成「有敷料」——
 * 那句话骗了 guard 一整代，7 处流血流到死。
 */
export function sourceText(raw, options) {
  const info = describe(raw, options);
  if (info.carriedDressing > 0) return "包里有 " + info.carriedDressing + " 件真绷带";
  if (info.clothCandidates > 0) {
    const names = carriedClothCandidateNames(raw);
    const which = names.length > 0 ? "（" + names.join("、") + "）" : "";
    const tail = info.clothSource > 0
      ? "，另有可撕布料/窗帘共 " + info.clothSource + " 处"
      : "";
    return "没有真绷带，只有 " + info.clothCandidates + " 块布" + which + "，得先撕成布条" + tail;
  }
  if (info.clothSource > 0) {
    const inBoxes = info.containerCloth + info.containerDressing;
    return "没有真绷带，可撕布料 " + info.clothSource + " 件（包里/身上 " + info.carriedCloth
      + "，其中穿着 " + info.wornCloth + "，附近 " + inBoxes
      + "，窗帘 " + info.curtains + "）";
  }
  return "没真绷带也撕不出布：包里 0 件，附近 " + info.radius + " 格内也没有可撕衣物、绷带或窗帘";
}

/* ────────────────────────────────────────────────────────────────
 * 鞋：赤脚找鞋的口径，与上面敷料清点是同一件事的两半。
 *
 * 第 7 代：shoesCondition 全程 null，Foot_L / Foot_R 一路 scratched 到 woundInfected。
 * 所以「现场有没有鞋、哪双值得穿」必须同样可计算可共享：
 * 判据只认引擎字段，绝不按「看着像鞋」猜。
 *
 * 第 23 代：口径与 lib/barefoot 对齐 —— **只有鞋槽算鞋**。
 * 现场实测：穿上 Base.Socks_Heavy（bodyLocation 为 base:socks）之后，
 * state.barefoot 仍是 true、state.shoesCondition 仍是 null；这栋楼三个容器翻遍只有一双厚袜。
 * 所以袜子永远不算鞋，另外单独给 socksOnly 把「只找到袜子」说出来。
 * ──────────────────────────────────────────────────────────────── */

/** 鞋的默认搜索半径（格）：比找布略大，鞋往往在卧室衣柜而不是手边货架。 */
const SHOE_RADIUS = 8;

/** 鞋槽（第 23 代唯一口径）：只认 shoes / boots。 */
const SHOE_SLOT_HINT = /shoes|boots/i;
/** 袜子槽位：base:socks / base:socks_long … */
const SOCK_SLOT_HINT = /socks?|hosiery/i;
/** 名字里的袜子特征（没有槽位信息时的兜底）。 */
const SOCK_NAME_HINT = /socks?|stocking|pantyhose|长袜|厚袜|短袜|丝袜|袜子/i;
/** 名字里的鞋特征（没有槽位信息时的兜底）。 */
const SHOE_NAME_HINT = /shoe|boot|sneaker|trainer|sandal|slipper|鞋|靴/i;
/** 名字像鞋其实不是鞋：鞋带 / 鞋垫。 */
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
 * 这件东西是不是**袜子**（第 23 代）。
 * 槽位落在 socks 这一档就是袜子；穿上也没用，因为它不填鞋槽。
 */
export function isSockItem(item) {
  if (!item) return false;
  const slot = shoeSlotOf(item);
  if (slot !== "") return SOCK_SLOT_HINT.test(slot) && !SHOE_SLOT_HINT.test(slot);
  const text = textOf(item);
  if (SHOE_REJECT.test(text) || SHOE_NAME_HINT.test(text)) return false;
  return SOCK_NAME_HINT.test(String(item.name || "")) || SOCK_NAME_HINT.test(String(item.fullType || ""));
}

/**
 * 这件东西能不能当鞋穿（第 23 代唯一口径）。
 * 引擎给了 bodyLocation 就以它为准 —— 只认 shoes / boots；
 * bodyLocation 是 base:socks 的一律剔除，名字里的「鞋」不该翻案；
 * 只有完全没有槽位信息时，才退回全名 / 名字判据（并且仍然排除袜子）。
 */
export function isShoeItem(item) {
  if (!item) return false;
  const slot = shoeSlotOf(item);
  if (slot !== "") {
    if (SOCK_SLOT_HINT.test(slot)) return false;
    return SHOE_SLOT_HINT.test(slot);
  }
  const type = String(item.fullType || "");
  const name = String(item.name || "");
  if (SHOE_REJECT.test(type) || SHOE_REJECT.test(name)) return false;
  if (SOCK_NAME_HINT.test(name) || SOCK_NAME_HINT.test(type)) return false;
  return SHOE_NAME_HINT.test(type) || (/^clothing$/i.test(String(item.category || "")) && SHOE_NAME_HINT.test(name));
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
 *   known=false → 快照里没有这个字段，判不出来（**不许因此断定赤脚**，见 barefootOf）；
 *   condition=null → 引擎把鞋槽写成空值（本世代实测不会出现，鞋在脚上时是数字）；
 *   condition>0 → 穿着鞋，耐久还剩这么多；<= 0 就是磨穿了（数字为负也当磨穿）。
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

/**
 * 现在脚上确实穿着一双还能用的鞋吗。
 * 只回答「读到了而且 > 0」这一件事；读不到时返回 false 表示**不知道**，
 * 真正的赤脚判定一律看 barefootOf（缺数据按有鞋算）。
 */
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

/**
 * 现场有几双袜子（背包 + 半径内容器）。鞋子不会算进来。
 * 第 23 代：这是「翻遍三处容器只有一双厚袜」那句话的数据来源。
 */
export function sockSourceCount(raw, options) {
  const radius = shoeRadiusOf(options);
  let count = 0;
  for (const item of itemsOf(raw)) {
    if (isSockItem(item)) count += 1;
  }
  for (const box of containersOf(raw)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    for (const item of lib.asList(box.items)) {
      if (isSockItem(item)) count += 1;
    }
  }
  return count;
}

/**
 * 「只找到袜子」（第 23 代）：现场有袜子、却一双真鞋都没有。
 * 返回 { socksOnly, socks, shoes, barefoot } —— guard / find_shoes 拿它把
 * 「一双厚袜不等于有鞋」如实说出来，绝不提前收工。
 *
 * 第 34 代：barefoot 那一格改成走 barefootOf（全仓唯一判据）。
 * 原来写的是 `shoesOn(raw) !== true` —— 读不到鞋槽就报「赤脚」，
 * 与 lib/barefoot 的「缺数据按有鞋」正好相反，两处口径会正面打架。
 */
export function socksOnly(raw, options) {
  const socks = sockSourceCount(raw, options);
  const shoes = shoeSourceCount(raw, options);
  return {
    socksOnly: socks > 0 && shoes === 0,
    socks: socks,
    shoes: shoes,
    barefoot: barefootOf(raw)
  };
}

/**
 * 一句话说清脚的现状（给浮字和回报用）。
 * 第 34 代补一档：读不到鞋槽数据时明说「按有鞋算」，
 * 绝不把「读不到」说成「赤脚」—— 那句话会让观众以为这人光着脚在街上走。
 */
export function shoeText(raw, options) {
  const info = shoeState(raw);
  if (info.known && info.condition !== null && info.condition > 0) {
    return "脚上有鞋（耐久 " + Math.round(info.condition) + "）";
  }
  if (info.known && info.condition !== null && info.condition <= 0) {
    return "鞋已经磨穿了，等于赤脚";
  }
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return "赤脚（引擎明说没有鞋）";

  // 读不到鞋槽：按有鞋算，顺手把附近的鞋源说清楚（有就报，没有就闭嘴）。
  const sources = shoeSourceCount(raw, options);
  const head = "读不到鞋槽数据，按有鞋算";
  if (sources > 0) return head + "（附近还有 " + sources + " 双能穿的鞋）";
  return head;
}

/* ────────────────────────────────────────────────────────────────
 * 光脚本身：第 11 代的死法是「光脚全速跑 → 脚磨烂 → 只能慢走 → 被追上」。
 *
 *   · barefootOf —— 唯一的光脚判据，与 lib/barefoot.barefootNow() 逐字同一条：
 *                   鞋槽是有限数字就以它为准（> 0 有鞋、≤ 0 磨穿）；
 *                   数字不成立时才看 state.barefoot === true；
 *                   **其余（null / undefined / 键不存在）一律按有鞋**。
 *   · footAtRisk —— 光脚 + 脚下这一带真的有东西（12 格内有僵尸，或身体正带着奔跑意图）。
 *   第 23 代补充：穿袜子不会改变这两个字段，所以袜子穿上了仍然算光脚。
 *   第 34 代补充：缺数据不算光脚 —— 本世代实测 shoesCondition=24、state 里连
 *   barefoot 这个键都没有；把它读成赤脚，就是让一个穿着鞋的人被降速、被派去找鞋。
 * ──────────────────────────────────────────────────────────────── */

/** 判定「脚下这一带有人」的半径（格）。 */
const FOOT_RISK_RANGE = 12;

/** 最近僵尸的距离（格）。只认真正的 number。 */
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

/** 身体此刻是不是带着「奔跑意图」（control.intent.params.run / state.running）。 */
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
 * 现在是不是光着脚。**全仓唯一口径**，与 lib/barefoot.barefootNow() 完全一致。
 *
 *   1) state.shoesCondition 是有限数字 → 它说了算：> 0 有鞋，≤ 0 磨穿；
 *   2) 数字这一支不成立时，才看 state.barefoot === true；
 *   3) 其余（null / undefined / 字段不存在 / 不是数字）→ **按有鞋**。
 *
 * 第 34 代的血债：旧写法只有一句「shoesCondition === null 就算赤脚」，
 * 而本世代实测 shoesCondition = 24、state 里连 barefoot 键都不存在 ——
 * 于是「读不到」被写成「赤脚」，一个穿着鞋的人被降速、被压 20 格、被派去找鞋。
 * 缺数据不是光脚的证据：宁可少护一次脚，也不许凭空把人降成慢走。
 * 真的赤脚（磨穿 / 引擎明说 barefoot）时这里照样返回 true，护脚逻辑一条都没删。
 */
export function barefootOf(raw) {
  // 唯一实现在 lib/barefoot；取得到就直接用，保证两处永远不会给出不同答案。
  if (typeof lib !== "undefined" && lib && typeof lib.barefootNow === "function") {
    return lib.barefootNow(raw) === true;
  }
  const state = (raw || {}).state || {};
  const condition = state.shoesCondition;
  if (typeof condition === "number" && Number.isFinite(condition)) return condition <= 0;
  if (state.barefoot === true) return true;
  return false;
}

/** 光脚的脚现在有多危险：光脚 + （12 格内有僵尸 或 身体带着奔跑意图）。 */
export function footAtRisk(raw) {
  if (!barefootOf(raw)) return false;
  if (runIntentOf(raw)) return true;
  return nearestZombieOf(raw) < FOOT_RISK_RANGE;
}

/* ────────────────────────────────────────────────────────────────
 * 第 22 代：赤脚 → 磨穿 → 感染 → 无布可包 → 死，这条链的**终点判据**。
 *
 * 现场铁证：当时开局 shoesCondition 就是 null，赤脚走了五百多格，
 * Foot_L / Foot_R 走到 health:0 + woundInfected:true，之后每回合掉 2~3% 血，
 * 最后 7.7% 归零。结论：唯一能救命的窗口是「磨穿之前把鞋穿上」。
 * 判据只认引擎字段，不读时钟、不写记忆。
 * 第 34 代补一句：这一档**不看鞋槽**，只读 injuries ——
 * 所以「缺数据按有鞋算」之后，脚真烂了这里照样看得见。
 * ──────────────────────────────────────────────────────────────── */

/** 脚部部位名：Foot_L / Foot_R，也兼容 foot / Foot 写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;

/** 这一处脚伤是不是「已经烂到要命」：感染标记或局部 health ≤ 0。 */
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
