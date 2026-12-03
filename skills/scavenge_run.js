/**
 * skills/scavenge_run.js —— 空手开局的第一条完整链路：找楼 → 找门 → 进屋 → 翻柜子 → 出屋 → 再找楼。
 *
 * ── 为什么单独写这一条 ─────────────────────────────────────────
 * 新角色身上只有身份证和钥匙圈：空手、没吃没喝、负重上限 8 公斤。
 * 这种局面下真正缺的不是「更好的逃跑参数」，而是「进一栋楼把东西搜出来」这条链路：
 * 街上零散搜刮每两站就被游荡僵尸顶掉航点，一趟永远搜不完，
 * 于是一整局没拿到过水、食物、绷带，也就没有武器。
 *
 * 所以这个技能把整条链路写成一个协程：
 *   1) 就近挑一个没被封住的入口 —— 门优先（开着的、近的排前面），其次能翻的窗；
 *   2) 门口一步都没有的时候**主动去找楼**（见下节），而不是原地收工；
 *   3) 走到门口、开门、走进 insideSquare，再用 isOutside 验收「真的进屋了」；
 *   4) 屋里把 lootRadius 内的容器逐个打开，按 近战武器 > 食物 > 饮料 > 绷带/纱布/可撕衣物 拿，
 *      空容器直接记下跳过，装不下就换下一件，一直拿到接近负重上限或没有目标；
 *   5) 拿到第一把能打的近战武器就顺手握上（空着手把整栋楼搜完等于白搜）；
 *   6) 这栋楼翻空了就**出屋**，然后接着找下一栋（最多 maxBuildings 栋，见下节）。
 *
 * ── 这一版修的账：一次 next() 里干了太多活，被 5 毫秒预算打断 ──────
 * 现场：人在出生屋 laundry（第 0 层，10 个容器、负重 8.91/12），
 * 跑 scavenge_run(maxBuildings:2, maxLegs:4, lootRadius:6, maxTakes:10, maxWeightRatio:0.85)，
 * 没多久就被 '#next: execution exceeded 5 ms' 打断 —— 技能被自己的重活干掉了。
 * 根因：**pickBest 是「一口气算完整间屋子」的写法**。
 *   · 每个 loot 回合都把「全部容器 × 全部物品」重新扫一遍；
 *   · 每件东西都重跑一遍 gradeOf：meleeScore、isMedical（正则）、MEDICAL_WORDS（正则）、
 *     isDrinkItem、holdsFluid（正则）、isTearable、subScore → densityOf → scoreOf / energyOf；
 *   · 这个双重循环里**一次 yield 都没有**，于是整段工作量全压在同一个 resume 里。
 * 沙盒对每个 resume 有 5ms 硬预算，装不下就中断 —— 这跟「路被堵」无关，纯粹是一次干太多。
 *
 * 现在的规矩（以后新增扫描逻辑照这个办）：
 *   一、**扫描本身是协程**：scanBest 逐容器、逐物品往前推，游标就活在生成器里，
 *       每看 SCAN_ITEMS_PER_RESUME 件就让出一次 emit（只打浮字、不碰身体，见 lib/wait.js），
 *       所以同一个 resume 里的工作量有硬上界，跟屋子里摆了多少东西无关；
 *   二、**判过的东西不重判**：gradeOf 的结果按 item id 记在 grade memo 里（整趟共用，带硬上限），
 *       同一件牛奶不会被第 8 个回合再跑一遍正则；
 *   三、**扫描有硬上界**：一次扫描最多看 SCAN_ITEM_CAP 件，memo 最多存 GRADE_MEMO_CAP 条；
 *   四、**参数也有硬上界**：maxLegs / maxBuildings / maxTakes / lootRadius 超界的传参一律夹住，
 *       谁传个 999 进来都不许把循环拖成无底洞。
 * 判据一个都没改：拿什么、什么算饮料、门窗能不能过，全跟上一版逐字一致。
 * 改的只是「什么时候干活、干多少就停一下」。
 *
 * ── 另一条同类账：循环里的「continue」也要算工作量 ────────────────
 * leaveBuilding 的窗 / 门候选表里，判词不过的分支是 mergeVerdict + continue，中间没有 yield。
 * 它是有界的（EXIT_CANDIDATES / EXIT_DOOR_LIMIT / EXIT_PASSES 三道闸），一次最多几十条，
 * 所以留着不动 —— 但**任何新增的「逐候选重算」都必须像 scanBest 一样先算清上界**，
 * 没上界的循环一律不许写进这个文件。
 *
 * ── 这一版修的账：进出两段用了两把尺子 ───────────────────────────
 * 判据早就搬到 lib/doors.js（全仓唯一一份）：锁着又没对得上钥匙的门直接跳过、
 * 能翻的窗优先于锁门、失败要分清是哪一种。
 * 可**只有「进屋」那一段搬了过去**，出屋那一段还留着自己写的 exitWindows / exitDoors：
 *   · exitDoors 不看 locked，锁着没钥匙的门照样被走过去 door_toggle(open) 硬试；
 *   · 出不去时收尾只会写「被堵在屋里出不去」，分不清是「门锁着没钥匙」还是「门窗全被钉死」——
 *     前者该换楼，后者等撬棍，处置完全不同。
 * 现在的规矩（一次都不许绕开）：
 *   · 挑门窗只有一个入口：lib/doors.pickEntries（收尾用 lib/doors.failureText 翻译）；
 *   · 走到跟前再核一次 lib/doors.entryVerdict —— 走动这几帧里门可能刚被关上、刚被钉死；
 *   · **判 locked 的门一步都不走、一条 unlock 都不发**；unlock 只在判词是 key
 *     （身上真有钥匙、且对得上这扇门）时才允许发一次；
 *   · 窗一律 climb_window(objectKey)，门一律 door_toggle；
 *   · 出不去时的收尾原样带上是哪一种：门锁着没钥匙 3 扇 / 门窗全被钉死 1 处。
 *
 * ── 上一版修的账：把「意图被拒」当成「容器是空的」 ───────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored = true、7 件货
 * （火腿 1560 卡、橘子酱、桃子、牛奶 amount = 1、巧克力奶 0.25），lootRadius 传 7，
 * 技能却报「搜了 1 栋楼（1 栋是空的），被堵在屋里出不去，人在 (2153, 6090)」。
 * 同一时刻 control.armed = false、paused = true、frame = 0、intent = null，
 * 连续两次 nav_approach 都回 intent_lost。
 * 根因：**所有 syscall 失败被压成了同一件事**。
 *   · 走不到冰箱 → 立刻把容器写进 badBoxes 永久跳过 → 整栋楼没有候选 → 判成「空楼」；
 *   · 离屋的每一个动作同样被拒 → 收尾写「被堵在屋里出不去」。
 * 可桥根本没接管，身体一步都没动过，这些结论一条都不成立。
 * 现在的规矩（把「意图被拒」和「真的够不到」彻底分开）：
 *   · 意图被拒单独计数：**不进 badBoxes、不算空楼、不算门窗不通、不算走不动**，只记一笔；
 *   · 累计 LOST_LIMIT 次就收工，收尾直说「身体动不了」，并带上 control 的实况；
 *   · 收尾报告一律把「意图丢失 N 次」如实写出来，不许藏。
 *
 * ── 这一版修的账：armed = false 被当成「桥没接管」，白烧一整趟 ──────
 * 本地抄的那套 bridgeDown 里有一句「control.armed === false → 桥没接管」，
 * LOST_WORDS 里还带着 /armed/ 关键字。两处都会误伤：
 *   · armed 只说明 cerebellum 此刻有没有抓着方向盘，不是「桥不接指令」的证据 ——
 *     手动接管、意图刚被释放（lastRelease = nav_arrived / dead）、反射层短暂放权
 *     都会让它变 false，而 nav_approach / transfer_item / door_toggle 照样被接受、照样落地；
 *   · /armed/ 会让普通错误的原文（「手被占住」之类）被当成桥拒绝，
 *     把「够不到」洗成「身体动不了」。
 * lib/bridge.js 的文件头记过这笔账：现场 armed = false、intent = null、paused = false，
 * 而 transfer_item 回 ok:true，四件食物**真的**进了背包。
 *
 * 现在本文件对「桥到底还接不接指令」**一个字都不自己抄**，全部走 lib.bridge 的唯一出口：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * 旧的 LOST_WORDS、bridgeDown、isIntentLost、resultText 副本和 controlOf 全部删除。
 * armed = false 从此只打一行提示，照常进屋、照常翻柜子。
 *
 * ── 这一版修的账：能喝的牛奶被判成危险食物 ─────────────────────
 * gradeOf 原来「energyOf > 0 就直接按 isSafeFood 定生死」，而牛奶 / 巧克力奶没有
 * food 字段，isSafeFood 恒为 false，于是一瓶能喝的奶永远拿不到。
 * 现在：有 food 字段才按食物判（lib/value 的 isFoodItem / isEdibleFood），
 * 纯液体（fluid.amount > 0 且非毒液）直接判饮料（isDrinkItem）。
 *
 * ── 这一版修的账：在已经搜空的屋子里原地收工 ────────────────────
 * 现场铁证：人站在一间 hall 里（屋子里唯一那个柜子 itemCount = 0），连跑两趟都是
 * 「本来就在屋里，翻了 1 轮，没有值得拿的东西」，人一步没动，而门外还有整条街没搜。
 * 根因是 loot 循环一遇到 pick === null 就 break 到收尾、直接 ctx.done ——
 * 「在屋内」和「继续侦察」被压成同一件事，于是「屋里没东西」就等于「这趟收工」。
 * 现在的规矩（三件分开的事）：
 *   · **离屋**（leaveBuilding）：优先翻 barricaded !== true 的窗，最近的先试；
 *     翻窗一共只给两次机会，两次都翻不出去就改用门；每一步之后都用 isOutside 回读验收，
 *     不是「桥说 ok」就算到了室外。
 *   · 门窗都不在视野里时（门的快照半径只有 5 格，大厅中间就是瞎的），
 *     在屋里朝最开阔的方向挪一段换视野，最多三轮；连挪都挪不动就认栽。
 *   · **再找楼**：只有确认已经在室外之后，才把这一趟剩下的预算交给 huntEntrance，
 *     再走最多 maxLegs 段。进屋 → 翻空 → 出屋 → 继续找楼的循环允许重复，
 *     但总进屋次数封顶 maxBuildings（默认 3 栋），绝不无限绕圈。
 *   · **失败兜底**：翻窗两次不行改用门，门也出不去就如实 ctx.done 说
 *     「被堵在屋里出不去」并给出脚下的坐标 —— 不许死循环，也不许假装搜完了。
 *   · 收尾必须写清「搜了几栋楼、其中几栋是空的、最后走了几段」。
 *
 * ── 为什么要「走一段再回读」────────────────────────────────────
 * 现场：Larry 空手站在 (2170,6101) 室外，doors 快照里唯一的一扇门 (2174,6096)
 * 和那扇窗 (2173,6085) 都是 barricaded=true，技能试了 1 个候选就报「都没能进去」，
 * 一步都没往外走 —— 街区里明明还有别的楼。
 * 根因是视野：**doors 快照半径只有 5 格**，站在空地上就等于瞎的，
 * maxDist 传 14 也好 40 也好，快照里根本没有那么远的门。
 * 所以「视野」只能靠移动换来：
 *   · 每段 8~10 格，方向按 sectors 挑：净空大的优先，有墙/门/窗迹象的再加一笔，
 *     这条道上的僵尸和「已经走过的方位」都扣分，正对面（刚走过来的方向）额外扣分；
 *   · 落点先 nav_goto，被墙吃掉就退化成 nav_head（只给方位、不挑落点），
 *     位移一律回读，量不到就是这一段没走成，把这个方位记成走不通；
 *   · 每段结束都回读 doors，扫到能进的门或能翻的窗就进屋；
 *   · 连续 4~5 段都扫不到（或两段都推不动）才放弃，并在收尾里如实写走了几段、多少格。
 *
 * ── 两条硬规矩 ───────────────────────────────────────────────
 * 一、**每一步都回读快照**：raw 每秒刷 4 次，容器会空、门会关、僵尸会动。
 *    循环里没有任何「拿开局那一帧记下来的坐标」。
 * 二、**有僵尸就撤**：只要有一只 targetsPlayer 或 meleeReachable，立刻中止并返回「有僵尸，撤」。
 *    这比 lib.threats 的同房间判据更严（那边只算真能碰到的），是故意的：
 *    5% 血量、空手、身上两处还在流血的时候，赌一只「已经朝我来」的僵尸不值得。
 *    想让它硬着头皮搜，把 abortOnThreat 传 false。
 *
 * ── 导航护栏必须显式关掉 ──────────────────────────────────────
 * 桥自己的 navGuard 在 2.8 格内有站着僵尸时**根本不允许起步**（lib.flee 记过这条血债）。
 * 找楼、离屋这一步附近本来就常有人，所以所有移动意图都带 threatGuard:false / bleedGuard:false，
 * 「什么时候该停」的裁决权留给本技能的 threatOf。
 *
 * ── 搬运回读 ─────────────────────────────────────────────────
 * transfer_item 只是「意图被接受」，ISInventoryTransferAction 要几帧才落地，
 * 立刻回读永远是 false。这条账在 loot_matching / sweep_area 里已经记过两次，
 * 这里照同一份判据：等 8 回合，还没落地就再催一次同一笔（重复下达等于续租，不会多搬一件），
 * 再等 4 回合；等也等了、催也催了还不在背包里，才算一次 miss，连续 3 次才收手。
 *
 * ── 毒药不算饮料 ─────────────────────────────────────────────
 * 现场：扫街一趟报「水 3 件」，其中两件是漂白剂（Base.Bleach）和
 * 染发剂（Base.HairDyeCommon），都标着 fluid.poisonous = true、amount = 1。
 * 根因是「液体量 > 0 就算饮料」这个判据在好几个文件里各抄了一份。
 * 现在这里的 gradeOf 也不再自己下判断：有毒 / 被污染的液体一律不判成饮料，
 * 也不是食物（lib/value.js 的 energyOf 已经不给毒液算热量），
 * 只有「消毒酒精」这类名字对上医疗词的才按医疗搬。
 */

export const SKILL_META = {
  name: "scavenge_run",
  description:
    "Find a building, get inside, empty the containers within a few tiles by priority: " +
    "melee weapon > food > drink > bandage / gauze / tearable clothing — then walk back outside " +
    "(climb the nearest usable window, or step out through a door and verify isOutside) " +
    "and go find the next building instead of finishing on the spot. The enter → empty → leave → " +
    "scout loop repeats but the number of buildings entered is capped by maxBuildings. Every door " +
    "or window, on the way in and on the way out, is chosen by lib/doors (pickEntries / entryVerdict): " +
    "barricaded entries and doors that are locked without a matching carried key are never walked to " +
    "and never unlocked, windows are climbed with climb_window, doors are opened with door_toggle, and " +
    "the final report spells out whether the way was blocked by 'locked without a key' or by " +
    "'everything boarded up'. When the 5-tile door snapshot has no usable entry, it scouts first: " +
    "walk 8-10 tiles in the most open direction, re-read the doors after every leg, and only give up " +
    "after maxLegs legs. Whether the bridge still takes orders is decided only by lib/bridge: a " +
    "rejected intent is never treated as an unreachable container, an empty building or a blocked door, " +
    "and the run stops early only when the game is paused (control.paused = true) or the error text " +
    "itself says intent_lost / 'intent rejected'. control.armed = false is NOT a stop condition — " +
    "intents were accepted and items landed while it was false — it only prints one hint line. " +
    "Container scanning is incremental (a few items per resume, grading memoised by item id) so a " +
    "single resume stays far below the 5 ms sandbox budget no matter how much furniture stands around, " +
    "and maxLegs / maxBuildings / maxTakes / lootRadius are all clamped to hard caps. " +
    "Aborts at once if any zombie targets the player or is within melee reach. Poisonous or tainted " +
    "fluids (bleach, hair dye) are never taken as drink, while milk (fluid only, no food field) is a " +
    "proper drink.",
  params: {
    maxDist: "how far to accept a door or window, in tiles (default 14). The door snapshot itself only reaches 5 tiles, so scouting is what really expands the view.",
    maxLegs: "how many 8-10 tile scouting legs to walk per hunt when nothing usable is nearby before giving up (default 5, hard cap 12)",
    maxBuildings: "hard cap on how many buildings may be entered in one run (default 3, hard cap 6), so the enter → empty → leave → scout loop cannot circle forever",
    lootRadius: "only take from containers within this many tiles inside (default 6, floor 4, hard cap 12)",
    maxTakes: "stop after this many pick-ups across the whole run (default 8, hard cap 60)",
    maxWeightRatio: "stop looting at this fraction of carrying capacity (default 0.85)",
    abortOnThreat: "abort as soon as a zombie targets the player or is in melee reach (default true)"
  }
};

/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/** 进屋后等「状态真的翻成室内」最多几个回合。 */
const ENTER_ROUNDS = 8;
/** 回读确认搬运落地最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 允许跨过软性负重预算的极限重量（创可贴、药片、绷带一类）。 */
const TINY_ITEM = 0.25;
/** 找门找窗的默认半径（格）。 */
const DEFAULT_MAX_DIST = 14;
/** 屋里翻柜子的默认半径（格）。 */
const DEFAULT_LOOT_RADIUS = 6;
/** 最多试几个门 / 窗，试不通就换地方。 */
const MAX_CANDIDATES = 4;
/** 一趟最多进几栋楼（防止「进屋 → 翻空 → 出屋 → 再找楼」无限绕圈）。 */
const DEFAULT_MAX_BUILDINGS = 3;

/**
 * 一次 resume 里最多给几件东西打分（含空容器的登记），到这个数就让出一次 emit。
 * 5ms 的预算装得下的量级：一件东西的 gradeOf 是好几次小正则匹配，6 件是几十微秒。
 */
const SCAN_ITEMS_PER_RESUME = 6;
/** 一次扫描最多看这么多件：容器列表万一异常膨胀，扫描也必须自己停下来。 */
const SCAN_ITEM_CAP = 400;
/** grade 记忆表最多存多少条，超过就整表清空重来（硬上界，别让记忆表自己长成负担）。 */
const GRADE_MEMO_CAP = 300;
/** 参数硬上界：谁传个超大数进来，都不许把循环拖成无底洞。 */
const MAX_LEGS_CAP = 12;
const MAX_BUILDINGS_CAP = 6;
const MAX_TAKES_CAP = 60;
const MAX_LOOT_RADIUS_CAP = 12;
/** 一栋楼里翻柜子的回合上限（硬上界，和解法里的 maxTakes 一起夹）。 */
const MAX_LOOT_ROUNDS = 140;

/** 找楼时每一段走多少格：8 格是导航还敢接的尺度，10 格是一段能换来的最大便宜。 */
const LEG_MIN = 8;
const LEG_MAX = 10;
/** 默认走几段还没扫到入口就收工。 */
const DEFAULT_MAX_LEGS = 5;
/** 扇区净空低于这个值就当场撞墙，不值得往那边走。 */
const SCOUT_MIN_CLEAR = 3;
/** 扇区里这个距离内有实心墙，就算「那边有楼」。 */
const STRUCTURE_RANGE = 16;
/** 有建筑迹象的方位加多少分。 */
const STRUCTURE_BONUS = 8;
/** 净空计分上限（格）：20 格以上视同一样宽敞。 */
const OPEN_CAP = 20;
/** 这条道上一只僵尸扣多少分。 */
const SCOUT_ZOMBIE_COST = 5;
/** 这条道上的僵尸近于这个距离（格），再扣一笔。 */
const SCOUT_ZOMBIE_NEAR = 8;
const SCOUT_ZOMBIE_PENALTY = 6;
/** 这个方位已经走过一次，扣多少分（保证一段一段换地方，不在两条路上来回摆）。 */
const VISIT_PENALTY = 7;
/** 正对面（刚走过来的方向）额外扣分。 */
const BACKTRACK_PENALTY = 3;
/** 那一侧刚刚证明「入口全不通」，扣多少分（别在进不去的楼前反复凑）。 */
const DEAD_DIR_PENALTY = 6;
/** 一段至少挪这么远才算走成了；量不到就是被墙 / 矮栏吃掉。 */
const MIN_LEG_PROGRESS = 1.5;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 6;
/** 连续这么多段都推不动，就认「这一带走不出去」。 */
const STALL_LEGS = 2;
/** nav_goto 落点走法的租约与容差。 */
const GOTO_TIMEOUT_MS = 20000;
const GOTO_ARRIVAL = 2;

/** 离屋时找门窗的半径（格）：门的快照本来只有 5 格，放宽一点不亏。 */
const EXIT_RADIUS = 8;
/** 离屋时等「真的到室外了」最多几回合。 */
const EXIT_ROUNDS = 6;
/** 离屋时一次挑几个候选（翻窗优先，所以窗被挤掉就白等了，给宽一点）。 */
const EXIT_CANDIDATES = 8;
/** 翻窗一共只给两次机会，两次都翻不出去就改用门。 */
const EXIT_CLIMB_LIMIT = 2;
/** 离屋时门最多试几扇。 */
const EXIT_DOOR_LIMIT = 3;
/** 离屋走门的落点租约。 */
const EXIT_GOTO_MS = 12000;
/** 门内那一格推不出来时，朝门外硬走多远（格）。 */
const EXIT_HEAD_DIST = 3;
/** 门窗一个都不在视野里时，在屋里换几轮位置找出口。 */
const EXIT_PASSES = 3;
/** 在屋里换视野时挪几格。 */
const EXIT_ROOM_LEG = 5;

/**
 * 意图被拒累计到这个次数就认「桥真的不接指令」，收工并如实报出去。
 * 现场那一次是连续两次 nav_approach 都回 intent_lost（paused = true），
 * 再试第三次也不会好，所以不拖到天荒地老。
 * 注意：判据是 lib.bridge.isBridgeRefusal —— armed = false 不算，
 * 所以这里只统计「桥亲口说的」那几次。
 */
const LOST_LIMIT = 3;

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常干活。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常搜";

/** 拿东西的次序：武器 > 食物 > 饮料 > 医疗（数字越大越先拿）。 */
const GRADE_RANK = { weapon: 4, food: 3, water: 2, medical: 1 };
const GRADE_LABEL = { weapon: "武器", food: "食物", water: "饮料", medical: "医疗" };
const GRADE_ORDER = ["weapon", "food", "water", "medical"];

/** 八个方位字母，用来校验 sectors 里拿到的东西。 */
const DIR_SET = { N: true, NE: true, E: true, SE: true, S: true, SW: true, W: true, NW: true };
const DIR_TEXT = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 取一个可能不存在的坐标：不是数字就返回 null，绝不悄悄变成 0。 */
function squareOf(value) {
  if (!value || typeof value !== "object") return null;
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

/** 方位字母 → 中文；优先用 lib.flee 里唯一的一份。 */
function dirText(dir) {
  const shared = lib.flee;
  if (shared && typeof shared.dirText === "function") return shared.dirText(dir);
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/** lib.loot 的唯一入口：只在调用时取，绝不在模块顶层读它的表（加载顺序会踩空）。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

function weaponOf() {
  const shared = lib.weapon;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.value 的唯一入口：食物 / 饮料 / 毒液的判据都在那边（加载顺序会踩空，调用时取）。 */
function valueOf() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/**
 * 门窗判据（lib/doors.js）的唯一入口。
 * 优先命名空间 lib.doors，取不到就退回扁平的 lib 本身 ——
 * 导出都在同一个 lib 对象上，两条路给的是同一套函数，技能里不许再各抄一份判据。
 */
function doorsOf() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.pickEntries === "function") return shared;
  return lib;
}

/**
 * 桥判据（lib/bridge.js）的唯一入口。
 * 「桥到底还接不接指令」只此一份：armed = false 不算硬停，只认 paused 与 intent_lost。
 * 本文件一个字母都不许自己抄一份 —— 抄一份就会得出两套互相矛盾的结论。
 */
function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  const shared = doorsOf();
  if (shared && typeof shared.kindOf === "function") return shared.kindOf(row);
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/**
 * 这一扇门 / 窗值不值得走过去试 —— 判据只在 lib/doors.entryVerdict 这一处。
 * ok:false 的 reason 就是收尾要说的那种失败（barricade / locked / unreachable / blocked / far / other）。
 * 被 pickEntries 判 locked 的门（锁着、身上没有对得上的钥匙）在这里一样出局：
 * 一步都不走、一条 unlock 都不发。
 * 连判据都取不到时按最保守的口径办：认不出的一律不去。
 */
function verdictOf(raw, row, options) {
  const shared = doorsOf();
  if (shared && typeof shared.entryVerdict === "function") {
    const verdict = shared.entryVerdict(raw, row, options);
    if (verdict && typeof verdict === "object") return verdict;
  }
  return { ok: false, reason: "other" };
}

/** 失败种类的短标签；取不到 lib.doors 时用同一套中文。 */
function failLabel(reason) {
  const shared = doorsOf();
  const table = shared && shared.FAIL_LABEL;
  if (table && typeof table === "object" && typeof table[String(reason)] === "string") {
    return table[String(reason)];
  }
  const local = {
    barricade: "门窗全被钉死",
    locked: "门锁着没钥匙",
    unreachable: "够不到",
    blocked: "打不开",
    far: "离得太远",
    other: "认不出入口"
  };
  return local[String(reason)] || "进不去";
}

/** 「门锁着没钥匙 4 扇，门窗全被钉死 2 处」这种一句话；一条都没命中返回空串。 */
function failureText(votes) {
  const shared = doorsOf();
  if (shared && typeof shared.countReasons === "function" && typeof shared.failureText === "function") {
    return String(shared.failureText(shared.countReasons(votes)) || "");
  }
  const counts = {};
  const order = ["barricade", "locked", "unreachable", "blocked", "far", "other"];
  for (const key of Object.keys(votes || {})) {
    const reason = String(votes[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
  }
  const parts = [];
  for (const reason of order) {
    if (num(counts[reason], 0) > 0) parts.push(failLabel(reason) + " " + num(counts[reason], 0));
  }
  return parts.join("，");
}

/** 这个失败原因说明「这一侧是死路」吗（被钉死、锁着没钥匙、打不开）。 */
function isDeadReason(reason) {
  const text = String(reason || "");
  return text === "barricade" || text === "locked" || text === "blocked";
}

/**
 * 记一条入口的失败原因。同一扇门在不同段落里可能给出不同的判词
 * （先「离得太远」，走近了才是「门锁着没钥匙」），所以实质判词不许被 far 盖掉。
 */
function mergeVerdict(votes, objectKey, reason) {
  const key = String(objectKey === null || objectKey === undefined ? "" : objectKey);
  if (key === "") return votes;
  const next = String(reason || "other");
  const have = votes[key];
  if (have === undefined || have === "far" || next !== "far") votes[key] = next;
  return votes;
}

/** 把 lib/doors.pickEntries 交回来的 rejected 全并进账本。 */
function mergeRejected(votes, rejected) {
  for (const one of lib.asList(rejected)) {
    if (!one) continue;
    mergeVerdict(votes, one.objectKey, one.reason);
  }
  return votes;
}

/**
 * 桥现在还能接指令吗（别再发任何意图）。
 * 判据只在 lib.bridge.bridgeDown：**只有 control.paused === true 算**。
 * armed === false 明确不算 —— 它只说明 cerebellum 此刻没抓着方向盘，
 * 一次性意图（nav_approach / transfer_item / door_toggle）照样会被接受。
 * 取不到 lib.bridge 时按同一口径保守判，绝不退回旧的「armed 硬停」。
 */
function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/**
 * 把一次 syscall 的结果压成一句能放进报告的原文。
 * 唯一实现在 lib.bridge.resultText；取不到时只读 error 的本体，绝不编。
 */
function resultText(result) {
  const shared = bridgeOf();
  if (shared && typeof shared.resultText === "function") return String(shared.resultText(result) || "");
  if (!result || !result.error) return "";
  return String(result.error);
}

/**
 * 这一次拒绝是「桥根本不接指令」还是「真的够不到」？
 * 判据只在 lib.bridge.isBridgeRefusal：只认 error 原文有 intent_lost / intent rejected，
 * 或者 control.paused === true。armed = false 不再有任何分量。
 */
function isIntentLost(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") return shared.isBridgeRefusal(result, raw) === true;
  return bridgeDown(raw);
}

/** armed=false 的人话提示；armed 为真时返回空串（唯一实现在 lib.bridge）。 */
function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

/** 收队那句话：只说实况，不编。唯一实现在 lib.bridge.refusalText。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") return String(shared.refusalText(raw, result) || "");
  return "桥没接管，身体动不了";
}

/** 记一次意图被拒；返回累计次数。 */
function recordLost(lost, code) {
  if (!lost || typeof lost !== "object") return 0;
  lost.count = Math.max(0, num(lost.count, 0)) + 1;
  const text = String(code || "");
  lost.code = text.length > 60 ? text.slice(0, 60) : text;
  return lost.count;
}

/**
 * 收队那句话（桥真的不接指令版）：把丢了几次意图放前面，
 * 后面接 lib.bridge.refusalText —— 实况（armed / paused / 故障）与 armed 提示都在那边，
 * 本文件不再自己拼一份，免得两处口径漂。
 */
function lostText(lost, raw) {
  const count = Math.max(0, Math.round(num(lost && lost.count, 0)));
  const code = lost && lost.code ? String(lost.code) : "";
  const base = refusalText(raw, code !== "" ? { error: code } : null);
  if (count <= 0) return base;
  return "意图丢失 " + count + " 次；" + base;
}

/**
 * 有毒 / 被污染的液体（漂白剂、染发剂、脏水）：既不是饮料，也不是热量。
 * 唯一定义在 lib/value.js 的 isToxicFluid；这里在调用时取，取不到用同规则的副本。
 */
function isToxicFluid(item) {
  const value = valueOf();
  if (value && typeof value.isToxicFluid === "function") return value.isToxicFluid(item);
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/** 这件东西有没有 food 字段（有才是「食物」，牛奶只有 fluid 字段）。 */
function isFoodItem(item) {
  const value = valueOf();
  if (value && typeof value.isFoodItem === "function") return value.isFoodItem(item);
  return Boolean(item && item.food);
}

/** 有 food 字段、且安全能吃（生肉 / 腐烂 / 发焦 / 有毒一律不算）。 */
function isEdibleFood(item) {
  const value = valueOf();
  if (value && typeof value.isEdibleFood === "function") return value.isEdibleFood(item);
  if (!isFoodItem(item)) return false;
  return lib.isSafeFood(item);
}

/** 纯液体饮料：没有 food 字段、装着能喝的液体（牛奶、巧克力奶、干净水）。 */
function isDrinkItem(item) {
  const value = valueOf();
  if (value && typeof value.isDrinkItem === "function") return value.isDrinkItem(item);
  if (!item || item.food) return false;
  return lib.fluidOf(item) > 0 && !isToxicFluid(item);
}

/** 这件东西能不能撕成布条（口罩、眼镜不算，撕不出有用的东西）。 */
function isTearable(item) {
  if (String((item && item.category) || "") !== "Clothing") return false;
  const location = String(((item.clothing || {}).bodyLocation) || "");
  if (/mask|eyes|glasses|eyewear/i.test(location)) return false;
  return true;
}

/**
 * 这一件属于哪一档；null 表示不值得专门搬一次。
 * 次序按本技能的要求：武器 > 食物 > 饮料 > 医疗（含可撕衣物），
 * 所以没有直接用 lib.loot 的默认表（那份是 医疗 > 布料 > 水 > 工具 > 食物）。
 *
 * 注意：这个函数是全仓最贵的几个小函数之一（好几组正则），
 * 所以它只在 memoGrade 里被调用，同一件东西一趟只算一次。
 */
function gradeOf(item) {
  if (!item) return null;
  const weapon = weaponOf();
  const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 0;
  if (score > 0) return "weapon";

  // 有 food 字段：走「能不能吃」，安全才拿，不安全就整件跳过（生肉、腐烂、下毒）。
  if (isFoodItem(item)) return isEdibleFood(item) ? "food" : null;

  const toxic = isToxicFluid(item) && lib.fluidOf(item) > 0;

  // 医疗先行于普通饮料：消毒酒精这类「液体但是医用」的按医疗搬。
  const shared = lootOf();
  if (shared && typeof shared.isMedical === "function" && shared.isMedical(item)) return "medical";
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (MEDICAL_WORDS.test(text)) return "medical";

  // 纯液体（牛奶、巧克力奶、干净水）：毒液不算。
  if (!toxic && isDrinkItem(item)) return "water";

  // 到这一步才轮到空容器：能装水，照旧可能被拿。
  if (!toxic && lib.holdsFluid(item)) return "water";

  if (isTearable(item)) return "medical";
  return null;
}

/**
 * 打过分的记忆表：{ map: {itemId → 档位或 ""}, size: n }。
 * 空串代表「判过、不值得拿」—— 和「没算过」必须分得开，否则同一件垃圾会被反复算。
 * 整趟共用一份，所以第二栋楼里的同一件货不用再跑一遍正则。
 */
function newGradeMemo() {
  return { map: {}, size: 0 };
}

/** 取这一件的档位（null = 不值得拿）；没算过就算一次并记下来。 */
function memoGrade(memo, item) {
  const store = memo && typeof memo === "object" && memo.map ? memo : newGradeMemo();
  const key = String(item && item.id);
  const hit = store.map[key];
  if (hit !== undefined) return hit === "" ? null : hit;
  const grade = gradeOf(item);
  // 记忆表自己也有硬上界：存满了就整表清空，绝不让它无限长大。
  if (store.size >= GRADE_MEMO_CAP) {
    store.map = {};
    store.size = 0;
  }
  store.map[key] = grade === null ? "" : grade;
  store.size += 1;
  return grade;
}

/** 同一档内部的排序分：永远小于 1e6，保证跨档时优先级说了算。 */
function subScore(grade, item) {
  const weight = Math.max(0.01, lib.weightOf(item));
  if (grade === "weapon") {
    const weapon = weaponOf();
    const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 1;
    return score * 1000 + 1 / weight;
  }
  if (grade === "food") return Math.min(999999, lib.densityOf(item));
  if (grade === "water") {
    // 真装着能喝的液体（含牛奶）永远排在空容器前面；毒液根本进不了这一档。
    const litres = isToxicFluid(item) ? 0 : lib.fluidOf(item);
    if (litres > 0) return 3000 + litres * 400 + 100 / weight;
    return 300 + 100 / weight;
  }
  const canBandage = item.medical && item.medical.canBandage === true;
  return (canBandage ? 4000 : 0) + 200 / weight;
}

/** 现在装不装得下：硬线是真实 maxWeight，软线是预算；够轻的小件允许跨过软线。 */
function fits(entry, carried, budget, maxWeight) {
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return entry.weight <= TINY_ITEM;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  const shared = lootOf();
  if (shared && typeof shared.carriedItem === "function") return shared.carriedItem(raw, id);
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/**
 * 真的站在室外了吗（离屋这一步唯一可靠的验收判据）。
 * 不看「桥说 ok」，也不看「我走到门那一格了」，只看 state.isOutside。
 */
function outsideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside !== true) return false;
  return !insideOf(raw);
}

/** 手里已经握着能打的东西了吗。 */
function armed(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  const weapon = weaponOf();
  if (weapon && typeof weapon.usableForCombat === "function") return weapon.usableForCombat(held);
  return true;
}

/**
 * 真正必须撤的那种僵尸：已经锁定我，或者伸手就够得到。
 * 返回最近的一只（distance 取不到就是 Infinity），一只都没有返回 null。
 */
function threatOf(raw) {
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let hit = null;
  for (const zombie of zombies) {
    if (!zombie) continue;
    const urgent = zombie.targetsPlayer === true || zombie.meleeReachable === true;
    if (!urgent) continue;
    const distance = Number(zombie.distance);
    const safe = Number.isFinite(distance) ? distance : Infinity;
    if (hit === null || safe < hit.distance) {
      hit = { distance: safe, melee: zombie.meleeReachable === true, id: zombie.id };
    }
  }
  return hit;
}

/** 收队那句话：以「有僵尸，撤」开头，后面补上离多远、手上有几件。 */
function threatText(threat, taken, takes) {
  const how = threat.melee ? "已经够得着我" : "盯上我了";
  const where = Number.isFinite(threat.distance) ? threat.distance.toFixed(1) + " 米，" : "";
  const got = taken > 0 ? "，身上 " + taken + " 件（" + takenText(takes) + "）" : "";
  return "有僵尸，撤（" + where + how + "）" + got;
}

/** 「武器 1、食物 2」这种摘要；一件都没拿时返回空串。 */
function takenText(takes) {
  const parts = [];
  for (const grade of GRADE_ORDER) {
    const count = num(takes && takes[grade], 0);
    if (count > 0) parts.push(GRADE_LABEL[grade] + " " + count);
  }
  return parts.join("、");
}

/**
 * 当前快照里的候选入口 + 每个被筛掉的原因。
 * 筛选全部交给 lib/doors.pickEntries：被钉死的、锁着又没对应钥匙的、别的楼层的、太远的
 * 在筛选阶段就出局 —— 交回来的 list 里每一个都值得走一趟，
 * rejected 里的每一条都算一次失败原因，收尾照 failureText 说话。
 * 返回 { list, rejected, total }。
 */
function entrances(raw, maxDist, floor) {
  const shared = doorsOf();
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw, { maxDist: maxDist, z: floor, limit: MAX_CANDIDATES })
    : null;
  const counts = (picked && picked.counts) || {};
  return {
    list: lib.asList(picked && picked.list),
    rejected: lib.asList(picked && picked.rejected),
    total: num(counts.total, 0)
  };
}

/** 快照里这一扇门 / 窗的当前状态；找不到就返回 null（门可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/**
 * 走一个入口：门就开门再走进 insideSquare；窗就翻过去。
 * 返回 { ok:true, row }，或 { ok:false, reason }，reason 就是 lib/doors 的分类
 * （barricade / locked / unreachable / blocked），收尾报告照这个分类说话。
 *
 * 第三种失败单独标出来：{ ok:false, reason:"bridge", lost:true, code } ——
 * 这是「桥根本不接指令」，不是「这扇门不行」。调用方拿它单独计数，
 * 绝不许把它并进「门窗不通」的账本里。
 *
 * 走到门口之后一律用 lib/doors.entryVerdict 再核一次：这几帧里门可能刚被关上、
 * 刚被钉死；判 locked（锁着又没对得上的钥匙）就一步都不多走、一条 unlock 都不发。
 */
function* enter(ctx, row) {
  const raw0 = ctx.raw() || {};
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(raw0, 0);
  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) {
    if (isIntentLost(approach, ctx.raw() || {})) {
      return { ok: false, reason: "bridge", lost: true, code: resultText(approach) };
    }
    return { ok: false, reason: "unreachable" };
  }

  // 走动这几帧里门的状态可能变了，一律以最新快照 + 同一份判据为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  const verdict = verdictOf(ctx.raw() || {}, live, { z: z });
  if (verdict.ok !== true) return { ok: false, reason: String(verdict.reason || "other") };

  const kind = kindOf(live) || kindOf(row);
  if (kind === "window") {
    let climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    if (!climb || climb.ok !== true) {
      if (isIntentLost(climb, ctx.raw() || {})) {
        return { ok: false, reason: "bridge", lost: true, code: resultText(climb) };
      }
      // 关着 / 卡住的窗：先打开再翻一次。
      yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    }
    if (!climb || climb.ok !== true) {
      if (isIntentLost(climb, ctx.raw() || {})) {
        return { ok: false, reason: "bridge", lost: true, code: resultText(climb) };
      }
      return { ok: false, reason: "blocked" };
    }
  } else {
    // 只有判词是 key —— 身上真握着对得上的钥匙 —— 才允许发这一次 unlock。
    if (live.locked === true && verdict.reason === "key") {
      const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
      if (!unlocked || unlocked.ok !== true) {
        if (isIntentLost(unlocked, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(unlocked) };
        }
        return { ok: false, reason: "locked" };
      }
      const after = doorRow(ctx.raw() || {}, live.objectKey);
      if (after && after.locked === true) return { ok: false, reason: "locked" };
    }
    if (live.open !== true) {
      const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      if (!opened || opened.ok !== true) {
        if (isIntentLost(opened, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(opened) };
        }
        return { ok: false, reason: "blocked" };
      }
    }
    const square = live.insideSquare || row.insideSquare;
    if (square) {
      // 两道导航护栏都关掉：身上两处流血时 bleedGuard 会让人一步都迈不进去，
      // 2.8 格内有站着僵尸时 threatGuard 直接驳回起步。
      // 真正的危险由 threatOf 每回合判，不需要导航再拦一次。
      const walked = yield ctx.call("nav_goto", {
        x: Number(square.x),
        y: Number(square.y),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
        run: false,
        arrivalRadius: 1,
        threatGuard: false,
        bleedGuard: false
      });
      if (!walked || walked.ok !== true) {
        if (isIntentLost(walked, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(walked) };
        }
        return { ok: false, reason: "unreachable" };
      }
    }
  }

  // 验收：状态真的翻成室内才算进屋了。门开了却没迈进去，算「够不到」。
  const inNow = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
  if (inNow) return { ok: true, row: live };
  return { ok: false, reason: "unreachable" };
}

/**
 * 量位移：桥可能只回执「意图被接受」，所以量到没动时先让几帧再量一次
 * —— lib.waitUntil 只打浮字、不碰身体，不会顶掉正在跑的移动。
 */
function* settle(ctx, before) {
  let moved = lib.distanceBetween(before, posOf(ctx.raw()));
  if (moved >= MIN_LEG_PROGRESS) return moved;
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(
      ctx,
      () => lib.distanceBetween(before, posOf(ctx.raw())) >= MIN_LEG_PROGRESS,
      SETTLE_ROUNDS
    );
    return lib.distanceBetween(before, posOf(ctx.raw()));
  }
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    yield ctx.emit("", "act");
  }
  return lib.distanceBetween(before, posOf(ctx.raw()));
}

/**
 * 这一帧里入口全不通时，哪几侧是「刚证明的此路不通」：
 * 扇区里记着门 / 窗距离（或者墙就在近处）的方位，说明楼就在那一侧。
 * 那栋楼刚被判定进不去，下一段就别再往那边凑 —— 但只扣分、不硬禁。
 */
function deadDirsOf(raw) {
  const out = {};
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (DIR_SET[dir] !== true) continue;
    const doorDist = Number(entry.doorDist);
    const windowDist = Number(entry.windowDist);
    const wall = Number(entry.firstWallDist);
    const building =
      Number.isFinite(doorDist) ||
      Number.isFinite(windowDist) ||
      (Number.isFinite(wall) && wall <= STRUCTURE_RANGE);
    if (building) out[dir] = true;
  }
  return out;
}

/**
 * 挑一个「值得走一段」的方位。口径：
 *   净空大的加分（撞不到墙）、扇区里有实心墙 / 门 / 窗的再加一笔（那边有楼）、
 *   这条道上的僵尸扣分、已经走过的方位扣分、正对面（刚走过来的方向）额外扣分、
 *   刚证明入口全不通的那一侧也扣分。
 * 离屋时「在店里换一片视野」也复用它（传空的 memory）。
 */
function pickScoutDir(raw, memory) {
  const visited = (memory && memory.visited) || {};
  const badDirs = (memory && memory.badDirs) || {};
  const deadDirs = (memory && memory.deadDirs) || {};
  const lastDir = (memory && memory.lastDir) || null;
  const rows = [];
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (DIR_SET[dir] !== true) continue;
    if (badDirs[dir] === true) continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear) || clear < SCOUT_MIN_CLEAR) continue;
    const zombies = Math.max(0, Number(entry.zombies) || 0);
    const wall = Number(entry.firstWallDist);
    const structure =
      (Number.isFinite(wall) && wall <= STRUCTURE_RANGE) ||
      Number.isFinite(Number(entry.doorDist)) ||
      Number.isFinite(Number(entry.windowDist));
    const nearest = Number(entry.nearestZombie);
    let score = Math.min(clear, OPEN_CAP) * 0.6 - SCOUT_ZOMBIE_COST * zombies;
    if (structure) score += STRUCTURE_BONUS;
    if (Number.isFinite(nearest) && nearest < SCOUT_ZOMBIE_NEAR) score -= SCOUT_ZOMBIE_PENALTY;
    score -= VISIT_PENALTY * num(visited[dir], 0);
    if (deadDirs[dir] === true) score -= DEAD_DIR_PENALTY;
    if (lastDir && typeof lib.compassTurn === "function" && dir === lib.compassTurn(lastDir, 4)) {
      score -= BACKTRACK_PENALTY;
    }
    rows.push({ dir: dir, score: score, clear: clear });
  }
  if (rows.length === 0) {
    const shared = lib.flee;
    const guess =
      shared && typeof shared.direction === "function" ? String(shared.direction(raw) || "") : "";
    const dir = guess.toUpperCase();
    if (DIR_SET[dir] === true && badDirs[dir] !== true) return dir;
    return null;
  }
  rows.sort((left, right) => right.score - left.score || right.clear - left.clear);
  return rows[0].dir;
}

/**
 * 走一段：先 nav_goto 一个 8~10 格外的落点（两道导航护栏显式关掉），
 * 落点被墙 / 矮栏吃掉就退化成 nav_head —— 方位不挑落点，被挡住的永远是「那一格」。
 * 返回这一段的真实位移（回读得到才算数）。
 * 位移量不到、而两条意图本身都是「桥根本不接指令」时，返回 { lost:true, code } ——
 * 那不是「这一侧走不动」，不许写进 badDirs。
 */
function* walkLeg(ctx, dir, fallbackRaw) {
  const raw = ctx.raw() || fallbackRaw || {};
  const before = posOf(raw);
  const floor = floorOf(raw, 0);
  const stamina = lib.clamp(num((raw.state || {}).endurance, 1), 0, 1);
  const span = Math.round(lib.clamp(LEG_MIN + (LEG_MAX - LEG_MIN) * stamina, LEG_MIN, LEG_MAX));
  const unit = lib.unitVector(dir);
  const target = {
    x: Math.round(before.x + unit.x * span),
    y: Math.round(before.y + unit.y * span)
  };

  const walked = yield ctx.call("nav_goto", {
    x: target.x,
    y: target.y,
    z: floor,
    run: false,
    allowHop: true,
    allowWindow: false,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: GOTO_ARRIVAL,
    timeoutMs: GOTO_TIMEOUT_MS
  });
  let moved = yield* settle(ctx, before);
  if (moved >= MIN_LEG_PROGRESS) return { moved: moved, via: "goto" };
  if (isIntentLost(walked, ctx.raw() || {})) {
    return { moved: 0, via: "none", lost: true, code: resultText(walked) };
  }

  const headed = yield ctx.call("nav_head", { dir: dir, dist: span });
  moved = yield* settle(ctx, before);
  if (moved >= MIN_LEG_PROGRESS) return { moved: moved, via: "head" };
  if (isIntentLost(headed, ctx.raw() || {})) {
    return { moved: 0, via: "none", lost: true, code: resultText(headed) };
  }
  return { moved: moved, via: "none" };
}

/**
 * 找入口：先在当前 doors 快照里试候选；一个都没有 / 全试不通，就朝开阔方向走一段，
 * 每段结束回读一次 doors，直到扫到能进的门或能翻的窗，或者走满 maxLegs 段。
 * 当前快照里所有门都锁着没钥匙 / 都被钉死时，这栋楼就是此路不通：
 * 一条腿都不多试，把那一侧的方位记成死路，立刻接着走下一段。
 */
function* huntEntrance(ctx, options) {
  const abortOnThreat = options.abortOnThreat;
  const maxDist = options.maxDist;
  const maxLegs = Math.max(1, Math.min(MAX_LEGS_CAP, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS))));
  const takes = options.takes;
  const lost = options.lost || { count: 0, code: "" };
  const visited = {};
  const badDirs = {};
  const deadDirs = {};
  const verdicts = {};
  let legs = 0;
  let walked = 0;
  let lastDir = null;
  let stalls = 0;

  const giveUp = () => {
    return { bridgeOut: true, text: lostText(lost, ctx.raw() || {}), legs: legs, walked: walked, verdicts: verdicts };
  };

  for (let attempt = 0; attempt <= maxLegs && attempt <= MAX_LEGS_CAP; attempt += 1) {
    const raw = ctx.raw() || {};
    if (abortOnThreat) {
      const threat = threatOf(raw);
      if (threat) {
        return { aborted: true, text: threatText(threat, 0, takes), legs: legs, walked: walked };
      }
    }
    if (insideOf(raw)) return { used: null, inside: true, legs: legs, walked: walked, verdicts: verdicts };

    const found = entrances(raw, maxDist, floorOf(raw, 0));
    const frameVotes = {};
    mergeRejected(frameVotes, found.rejected);
    mergeRejected(verdicts, found.rejected);

    for (const row of found.list) {
      if (abortOnThreat) {
        const near = threatOf(ctx.raw() || {});
        if (near) {
          return { aborted: true, text: threatText(near, 0, takes), legs: legs, walked: walked };
        }
      }
      const result = yield* enter(ctx, row);
      if (result && result.ok === true) {
        return { used: result.row || row, legs: legs, walked: walked, verdicts: verdicts };
      }
      // 桥根本不接指令：这不是「这扇门不行」，不进账本、不算这栋楼的门窗不通。
      if (result && result.lost === true) {
        recordLost(lost, result.code);
        yield ctx.emit("指令被拒，这不算门的问题", "warn");
        if (lost.count >= LOST_LIMIT) return giveUp();
        continue;
      }
      const reason = String((result && result.reason) || "other");
      mergeVerdict(frameVotes, row.objectKey, reason);
      mergeVerdict(verdicts, row.objectKey, reason);
      const what = kindOf(row) === "window" ? "这扇窗" : "这扇门";
      yield ctx.emit(what + failLabel(reason) + "，换下一个", "warn");
    }

    // 这一带入口全不通（全被钉死 / 全锁着没钥匙 / 够不到）：不在这栋楼前反复试，立刻走下一段。
    if (found.list.length === 0 && found.total > 0) {
      const why = failureText(frameVotes);
      if (why !== "") yield ctx.emit("这一带门窗都不通（" + why + "），换下一段路", "warn");
      let dead = false;
      for (const key of Object.keys(frameVotes)) {
        if (isDeadReason(frameVotes[key])) dead = true;
      }
      if (dead) {
        const sides = deadDirsOf(raw);
        for (const dir of Object.keys(sides)) deadDirs[dir] = true;
      }
    }

    // 走满 maxLegs 段就收工，别把整局耗在找门上。
    if (attempt >= maxLegs) break;

    const dir = pickScoutDir(raw, {
      visited: visited,
      badDirs: badDirs,
      deadDirs: deadDirs,
      lastDir: lastDir
    });
    if (dir === null) break; // 整圈都走不通

    const leg = yield* walkLeg(ctx, dir, raw);
    if (leg && leg.lost === true) {
      // 桥根本不接指令：位移量不到不是被墙吃掉，记一笔就走人，别把这个方位记成走不通。
      recordLost(lost, leg.code);
      yield ctx.emit("指令被拒，这段路不算走不动", "warn");
      if (lost.count >= LOST_LIMIT) return giveUp();
      break;
    }
    legs += 1;
    visited[dir] = num(visited[dir], 0) + 1;
    lastDir = dir;
    if (leg.moved >= MIN_LEG_PROGRESS) {
      walked += leg.moved;
      stalls = 0;
      yield ctx.emit("附近没门，往" + dirText(dir) + "走了 " + Math.round(leg.moved) + " 格找楼", "act");
    } else {
      stalls += 1;
      badDirs[dir] = true;
      yield ctx.emit("往" + dirText(dir) + "走不动，换个方向", "warn");
      if (stalls >= STALL_LEGS) break;
    }
  }

  return { used: null, inside: false, legs: legs, walked: walked, verdicts: verdicts };
}

/**
 * 离屋的候选：跟进屋用同一份判据（lib/doors.pickEntries）。
 * 被钉死的、锁着又没有对得上钥匙的、别的楼层的、太远的，在筛选阶段就出局；
 * 每一条出局的原因都并进 verdicts —— 收尾才能用 failureText 如实说清
 * 到底是「门锁着没钥匙」还是「门窗全被钉死」。
 * 翻窗排在门前（安静、不惊动屋里），门里又是开着的、近的先走。
 */
function exitEntries(raw, radius, verdicts) {
  const shared = doorsOf();
  const floor = floorOf(raw, 0);
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw, { maxDist: radius, z: floor, limit: EXIT_CANDIDATES })
    : null;
  mergeRejected(verdicts, picked && picked.rejected);

  const windows = [];
  const doors = [];
  for (const row of lib.asList(picked && picked.list)) {
    if (!row) continue;
    const distance = Number(row.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    const kind = kindOf(row);
    if (kind === "window") windows.push({ row: row, distance: near });
    else if (kind === "door") doors.push({ row: row, distance: near, shut: row.open === true ? 0 : 1 });
  }
  windows.sort((left, right) => left.distance - right.distance);
  doors.sort((left, right) => left.shut - right.shut || left.distance - right.distance);
  return { windows: windows, doors: doors };
}

/**
 * 门外那一格（可能不止一个）：门坐标朝外挪一格、两格。
 * 「朝外」的方向 = 从 insideSquare 指向门（有 insideSquare 就用它，
 * 没有就用「我脚下 → 门」这条线，反正我是从屋里往门口走）。
 * 门框挤住时再补两个正对轴线的落脚点，别只剩一格斜的能站。
 */
function outsideSpots(row, from, count) {
  const out = [];
  const doorX = Number(row && row.x);
  const doorY = Number(row && row.y);
  if (!Number.isFinite(doorX) || !Number.isFinite(doorY)) return out;
  const span = Math.max(1, Math.round(num(count, 2)));
  const inside = squareOf(row && row.insideSquare);
  const origin = inside || { x: num(from && from.x, doorX), y: num(from && from.y, doorY) };

  let ux = doorX - origin.x;
  let uy = doorY - origin.y;
  const length = Math.hypot(ux, uy);
  if (length > 0.001) {
    ux /= length;
    uy /= length;
  } else {
    ux = 0;
    uy = 1;
  }

  const push = (x, y) => {
    const rx = Math.round(Number(x));
    const ry = Math.round(Number(y));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
    if (rx === Math.round(doorX) && ry === Math.round(doorY)) return;
    for (const spot of out) {
      if (spot.x === rx && spot.y === ry) return;
    }
    out.push({ x: rx, y: ry });
  };

  for (let step = 1; step <= span; step += 1) push(doorX + ux * step, doorY + uy * step);
  const signX = ux < 0 ? -1 : 1;
  const signY = uy < 0 ? -1 : 1;
  if (Math.abs(ux) >= Math.abs(uy)) {
    push(doorX + signX, doorY);
    push(doorX + signX * 2, doorY);
  } else {
    push(doorX, doorY + signY);
    push(doorX, doorY + signY * 2);
  }
  return out;
}

/**
 * 离屋：把「在屋内」和「继续侦察」拆开的那一半 —— 屋子翻空了必须真的走出去。
 *
 * 顺序（每一级都回读验收，不信「桥说 ok」）：
 *   ① 翻窗：候选来自 lib/doors.pickEntries（被钉死 / 翻不过去 / 别的楼层的已经出局），
 *      最近的先试；翻窗一共只给 EXIT_CLIMB_LIMIT 次机会，两次都翻不出去就改用门。
 *   ② 走门：同样来自 pickEntries —— 锁着又没对得上钥匙的门根本不在候选里，
 *      所以这里不会再有「走过去 unlock 硬试」；开着的排前面，关着的先 door_toggle(open)；
 *      落点取 outsideSpots（门的外侧格），走不过去就朝门外 nav_head 一段。
 *   ③ 门窗都不在视野里（门的快照半径只有 5 格，大厅中间就是瞎的）：
 *      在屋里朝最开阔的方向挪 EXIT_ROOM_LEG 格换一片视野，最多 EXIT_PASSES 轮。
 *
 * 返回 { ok, how, notes, verdicts }。ok === false 表示门窗全试过、人还在屋里，
 * 这时 verdicts 里存着每一处入口是被判成「门锁着没钥匙」还是「门窗全被钉死」。
 * how === "bridge" 表示中途被「桥根本不接指令」挡下了：这不是「被堵在屋里」，身体根本没动过。
 *
 * 每一轮 pass 只做「重新取一次候选 + 试一个出口」，候选表本身有硬上界
 * （EXIT_CANDIDATES / EXIT_CLIMB_LIMIT / EXIT_DOOR_LIMIT / EXIT_PASSES），
 * 所以这里不会出现「一次 resume 里重算几十遍」的情况。
 */
function* leaveBuilding(ctx, options) {
  const opts = options || {};
  const radius = Math.max(EXIT_RADIUS, num(opts.radius, EXIT_RADIUS));
  const lost = opts.lost && typeof opts.lost === "object" ? opts.lost : { count: 0, code: "" };
  const notes = [];
  const verdicts = {};
  let climbed = 0;

  /** 这一次拒绝是「桥根本不接指令」吗；是就记一笔，累计到上限就返回 true（该收工了）。 */
  const stuck = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    return lost.count >= LOST_LIMIT;
  };

  for (let pass = 0; pass < EXIT_PASSES; pass += 1) {
    const rawNow = ctx.raw() || {};
    if (outsideOf(rawNow)) return { ok: true, how: "outside", notes: notes, verdicts: verdicts };
    const hereFloor = floorOf(rawNow, 0);
    const cand = exitEntries(rawNow, radius, verdicts);

    // ① 窗 —— 最近的先试，两次翻不出去就交给门。
    for (const one of cand.windows) {
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : hereFloor;
      const verdict = verdictOf(ctx.raw() || {}, row, { z: hereFloor });
      if (verdict.ok !== true) {
        mergeVerdict(verdicts, row.objectKey, verdict.reason);
        continue;
      }
      const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
      if (!approach || approach.ok !== true) {
        if (stuck(approach)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        notes.push("窗够不到");
        continue;
      }
      let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("翻窗出来了", "act");
          return { ok: true, how: "window", notes: notes, verdicts: verdicts };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      // 关着 / 卡住的窗：推开再翻一次 —— 这是同一扇窗的第二次，也是最后一次。
      const pushed = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      if (pushed && pushed.ok !== true && stuck(pushed)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("推开窗翻出来了", "act");
          return { ok: true, how: "window", notes: notes, verdicts: verdicts };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      mergeVerdict(verdicts, row.objectKey, "blocked");
      notes.push("这扇窗翻不出去");
      yield ctx.emit("这扇窗翻不出去", "warn");
    }

    // ② 门 —— 窗全不行（或者压根没有窗）才轮到它。
    let tried = 0;
    for (const one of cand.doors) {
      if (tried >= EXIT_DOOR_LIMIT) break;
      if (outsideOf(ctx.raw() || {})) return { ok: true, how: "door", notes: notes, verdicts: verdicts };
      tried += 1;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : hereFloor;

      let live = doorRow(ctx.raw() || {}, row.objectKey) || row;
      // 判据同一份：锁着又没对得上钥匙的门一步都不走，unlock 只在判词是 key 时才发。
      const verdict = verdictOf(ctx.raw() || {}, live, { z: hereFloor });
      if (verdict.ok !== true) {
        const reason = String(verdict.reason || "other");
        mergeVerdict(verdicts, live.objectKey, reason);
        notes.push("这扇门" + failLabel(reason));
        yield ctx.emit("这扇门" + failLabel(reason) + "，换下一个", "warn");
        continue;
      }
      if (live.locked === true && verdict.reason === "key") {
        const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
        if (unlocked && unlocked.ok !== true && stuck(unlocked)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        live = doorRow(ctx.raw() || {}, live.objectKey) || live;
        if (live.locked === true) {
          mergeVerdict(verdicts, live.objectKey, "locked");
          notes.push("这扇门" + failLabel("locked"));
          continue;
        }
      }
      if (live.open !== true) {
        const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
        if (opened && opened.ok !== true && stuck(opened)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        live = doorRow(ctx.raw() || {}, live.objectKey) || live;
        if (live.open !== true) {
          mergeVerdict(verdicts, live.objectKey, "blocked");
          notes.push("门打不开");
          continue;
        }
      }

      let out = false;
      const spots = outsideSpots(live, posOf(ctx.raw() || {}), 2);
      for (const spot of spots) {
        const walked = yield ctx.call("nav_goto", {
          x: spot.x,
          y: spot.y,
          z: z,
          run: false,
          allowHop: true,
          allowWindow: true,
          threatGuard: false,
          bleedGuard: false,
          arrivalRadius: 1.2,
          timeoutMs: EXIT_GOTO_MS
        });
        out = yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS);
        if (out) break;
        if (stuck(walked)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
      }
      if (!out) {
        // 落点被吃掉：朝门外硬走一段。方位不挑落点，被挡住的永远是那一格。
        const insideSquare = squareOf(live.insideSquare) || posOf(ctx.raw() || {});
        const dir = lib.bearingBetween(insideSquare, { x: Number(live.x), y: Number(live.y) });
        const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_HEAD_DIST });
        out = yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS);
        if (!out && stuck(headed)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
      }
      if (out) {
        yield ctx.emit("从门出来了", "act");
        return { ok: true, how: "door", notes: notes, verdicts: verdicts };
      }
      mergeVerdict(verdicts, live.objectKey, "unreachable");
      notes.push("这扇门出不去");
    }

    // ③ 门窗都不在视野里：在屋里换一片地方再找一次。
    if (pass + 1 >= EXIT_PASSES) break;
    const dir = pickScoutDir(ctx.raw() || {}, {});
    if (dir === null) break;
    const before = posOf(ctx.raw() || {});
    const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_ROOM_LEG });
    const moved = yield* settle(ctx, before);
    if (moved < MIN_LEG_PROGRESS) {
      // 连挪都挪不动：可能是被墙夹住，也可能桥根本不接指令 —— 后者不许记成「出不去」。
      if (stuck(headed)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      break;
    }
    if (outsideOf(ctx.raw() || {})) return { ok: true, how: "walk", notes: notes, verdicts: verdicts };
    yield ctx.emit("屋里换个位置找出口", "act");
  }

  return { ok: false, how: "none", notes: notes, verdicts: verdicts };
}

/**
 * 当前这一帧里最值得拿的一件 —— **增量版**，是一个协程。
 *
 * 为什么不能像以前那样写成普通函数：以前是「一次 resume 里把全部容器 × 全部物品扫完」，
 * 每件都要跑一遍 gradeOf 的几组正则，在 laundry（10 个容器）这种正常场面里
 * 就足以撞上沙盒的 5ms 上限，技能直接被 '#next: execution exceeded 5 ms' 打断。
 *
 * 现在的推进方式：
 *   · 容器游标 index、物品游标 pick 都活在生成器里，所以跨 resume 不会重扫；
 *   · 每处理 SCAN_ITEMS_PER_RESUME 件（含空容器登记）就让出一次 emit
 *     —— 只打浮字、不碰身体（见 lib/wait.js），既不打断搬运也不打断移动；
 *   · 一次扫描最多看 SCAN_ITEM_CAP 件：容器列表异常膨胀时扫描自己停下来；
 *   · 档位走 memoGrade，同一件东西一趟只算一次正则。
 * 语义和旧 pickBest 逐字一致：空容器登记进 badBoxes / stats.empty，
 * 打完分但不合负重算 stats.unfit，取分数最高的一件（null = 这间屋子没有候选）。
 */
function* scanBest(ctx, cfg) {
  const raw = ctx.raw() || {};
  const boxes = lib.asList(((raw || {}).containers || {}).containers);
  const radius = num(cfg.radius, 0);
  const carried = num(cfg.carried, 0);
  const budget = Number.isFinite(Number(cfg.budget)) ? Number(cfg.budget) : carried;
  const maxWeight = Number.isFinite(Number(cfg.maxWeight)) ? Number(cfg.maxWeight) : carried;
  const bad = cfg.badBoxes || {};
  const floor = Number.isFinite(Number(cfg.floor)) ? Number(cfg.floor) : null;
  const stats = cfg.stats || { seen: 0, unfit: 0, empty: 0 };
  const memo = cfg.grades && typeof cfg.grades === "object" ? cfg.grades : newGradeMemo();

  let best = null;
  let seenItems = 0;
  let work = 0;

  for (let index = 0; index < boxes.length; index += 1) {
    if (seenItems >= SCAN_ITEM_CAP) break;
    const box = boxes[index];
    if (!box) continue;
    const key = String(box.containerKey);
    if (bad[key] === true) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    if (floor !== null && Number.isFinite(Number(box.z)) && Number(box.z) !== floor) continue;

    const items = lib.asList(box.items);
    // 空容器：已经翻干净了，记下就不再试。
    if (items.length === 0) {
      bad[key] = true;
      stats.empty += 1;
      work += 1;
      if (work >= SCAN_ITEMS_PER_RESUME) {
        work = 0;
        yield ctx.emit("", "act");
      }
      continue;
    }

    for (let pick = 0; pick < items.length && seenItems < SCAN_ITEM_CAP; pick += 1) {
      const item = items[pick];
      seenItems += 1;
      const grade = memoGrade(memo, item);
      if (grade !== null) {
        stats.seen += 1;
        const entry = {
          box: box,
          item: item,
          grade: grade,
          weight: lib.weightOf(item),
          distance: Number.isFinite(distance) ? distance : 0
        };
        if (!fits(entry, carried, budget, maxWeight)) {
          stats.unfit += 1;
        } else {
          entry.score = num(GRADE_RANK[grade], 0) * 1e6 + subScore(grade, item);
          if (best === null || entry.score > best.score) best = entry;
        }
      }
      work += 1;
      if (work >= SCAN_ITEMS_PER_RESUME) {
        work = 0;
        yield ctx.emit("", "act");
      }
    }
  }
  return best;
}

/** 握上这把武器：每次重新下发、重新回读，握不上就明说。 */
function* equipNow(ctx, itemId, name) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = yield ctx.call("equip_weapon", { itemId: itemId });
    const after = ctx.raw() || {};
    const held = (after.state || {}).equippedWeapon;
    if (held && (held.id === undefined || held.id === null
      ? String(held.name || "") === String(name)
      : Number(held.id) === Number(itemId))) {
      yield ctx.emit("握紧 " + name, "act");
      return true;
    }
    if (!result || result.ok !== true) continue;
  }
  return false;
}

/**
 * 屋里翻柜子这一段（一栋楼一轮）。只负责「把这一栋能拿的拿完」，不负责收工：
 * 翻空是常态，翻空了由调用方离屋、接着找下一栋。
 *
 * nav_approach 被拒 ≠ 这个容器是空的 / 够不到：只有「桥根本不接指令」才单独计数，
 * 容器一个都不拉黑；累计到 LOST_LIMIT 就带着 bridgeOut 交回调用方，
 * 由它说「身体动不了」。真的够不到才进 badBoxes。
 *
 * 每一回合的活是「扫一遍到最好的一件 → 走过去 → 搬一件」，扫描本身是 scanBest 协程，
 * 所以单次 resume 的工作量有上界；回合数另有 maxRounds 硬上界。
 */
function* lootPhase(ctx, cfg) {
  const abortOnThreat = cfg.abortOnThreat;
  const maxTakes = Math.max(1, Math.min(MAX_TAKES_CAP, Math.round(num(cfg.maxTakes, 8))));
  const maxWeight = num(cfg.maxWeight, 8);
  const budget = Number.isFinite(Number(cfg.budget)) ? Number(cfg.budget) : maxWeight;
  const takes = cfg.takes;
  const badBoxes = cfg.badBoxes || {};
  const lost = cfg.lost && typeof cfg.lost === "object" ? cfg.lost : { count: 0, code: "" };
  const grades = cfg.grades && typeof cfg.grades === "object" ? cfg.grades : newGradeMemo();
  const already = Math.max(0, Math.round(num(cfg.taken, 0)));
  const stats = { seen: 0, unfit: 0, empty: 0 };

  let carried = num(cfg.carried, 0);
  let taken = 0;
  let misses = 0;
  let rounds = 0;
  let full = false;
  let leftEarly = false;
  let aborted = false;
  let threat = null;
  let bridgeOut = false;
  let lostHere = 0;
  const maxRounds = Math.min(MAX_LOOT_ROUNDS, Math.max(4, (maxTakes - already) * 2 + 4));

  /** 记一次意图被拒；返回 true 表示该收工了（桥不会自己好起来）。 */
  const refused = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    lostHere += 1;
    return lost.count >= LOST_LIMIT;
  };

  while (rounds < maxRounds && already + taken < maxTakes) {
    rounds += 1;
    const raw = ctx.raw() || {};
    const state = raw.state || {};

    // 每一回合都重新看威胁：门可能被撞开，僵尸可能刚锁定我。
    if (abortOnThreat) {
      const near = threatOf(raw);
      if (near) {
        aborted = true;
        threat = near;
        break;
      }
    }

    // 掉出楼外了（被赶出去 / 走错楼层）：这一栋就到此为止，别在街上空手翻。
    if (!insideOf(raw)) {
      leftEarly = true;
      break;
    }

    carried = num(state.inventoryWeight, carried);
    if (carried >= maxWeight - 1e-6) {
      full = true;
      break; // 顶到硬线，装不下了
    }

    // 扫描是多段推进的协程：本回合只推进若干件，随时可以被护栏打断。
    const pick = yield* scanBest(ctx, {
      radius: cfg.lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      badBoxes: badBoxes,
      floor: num(state.z, 0),
      stats: stats,
      grades: grades
    });
    if (pick === null) break; // 屋内已无候选：交给调用方去离屋，不是收工

    const itemId = pick.item.id;
    const name = String(pick.item.name || pick.item.fullType || "东西");
    const label = GRADE_LABEL[pick.grade] || "";
    const boxKey = String(pick.box.containerKey);

    // 太远就先走过去。走不过去有两种完全不同的原因，必须分开记：
    //   真的够不到 → 这个容器记下跳过（真的白跑一趟）；
    //   桥根本不接指令 → 一个容器都不拉黑，单独计数。
    if (pick.distance > REACH) {
      const boxZ = Number.isFinite(Number(pick.box.z)) ? Number(pick.box.z) : num(state.z, 0);
      const approach = yield ctx.call("nav_approach", {
        x: Number(pick.box.x),
        y: Number(pick.box.y),
        z: boxZ
      });
      if (!approach || approach.ok !== true) {
        if (isIntentLost(approach, ctx.raw() || {})) {
          yield ctx.emit("指令被拒，这不算够不到", "warn");
          if (refused(approach)) {
            bridgeOut = true;
            break;
          }
          continue;
        }
        badBoxes[boxKey] = true;
        continue;
      }
    }

    const request = { itemId: itemId, from: pick.box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) {
      if (isIntentLost(result, ctx.raw() || {})) {
        if (refused(result)) {
          bridgeOut = true;
          break;
        }
        continue;
      }
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运是异步落地的：允许等，还没落地就催一次同一笔。
    let landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    if (!landed) {
      yield ctx.call("transfer_item", request);
      landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), RETRY_ROUNDS);
    }

    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      // 只有游戏暂停才算「搬运被桥耽误」；armed 与否不影响一次性搬运是否落地。
      if (bridgeDown(after)) {
        recordLost(lost, "搬运动作没落地（游戏暂停）");
        lostHere += 1;
        if (lost.count >= LOST_LIMIT) {
          bridgeOut = true;
          break;
        }
        continue;
      }
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    misses = 0;
    carried = num((after.state || {}).inventoryWeight, carried + pick.weight);
    taken += 1;
    takes[pick.grade] = num(takes[pick.grade], 0) + 1;
    yield ctx.emit("+1 " + name + (label ? "（" + label + "）" : ""), "gain");

    // 拿到能打的近战武器就顺手握上 —— 空着手把整栋楼搜完等于白搜。
    if (pick.grade === "weapon" && !armed(after)) {
      const got = yield* equipNow(ctx, itemId, name);
      if (!got) yield ctx.emit("握不住 " + name, "warn");
    }
  }

  return {
    taken: taken,
    carried: carried,
    rounds: rounds,
    stats: stats,
    aborted: aborted,
    threat: threat,
    full: full,
    leftEarly: leftEarly,
    bridgeOut: bridgeOut,
    lostHere: lostHere
  };
}

export function* run(params, ctx) {
  const options = params || {};
  // 参数一律夹在硬上界里：谁传个 999 进来，都不许把循环拖成无底洞。
  const maxDist = Math.max(4, num(options.maxDist, DEFAULT_MAX_DIST));
  const maxLegs = Math.max(1, Math.min(MAX_LEGS_CAP, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS))));
  const maxBuildings = Math.max(1, Math.min(MAX_BUILDINGS_CAP, Math.round(num(options.maxBuildings, DEFAULT_MAX_BUILDINGS))));
  const lootRadius = Math.max(4, Math.min(MAX_LOOT_RADIUS_CAP, num(options.lootRadius, DEFAULT_LOOT_RADIUS)));
  const maxTakes = Math.max(1, Math.min(MAX_TAKES_CAP, Math.round(num(options.maxTakes, 8))));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.85), 0.1, 1);
  const abortOnThreat = options.abortOnThreat !== false;

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const maxWeight = num(startState.maxWeight, 8);
  const budget = Math.max(0.5, maxWeight * ratio);
  let carried = num(startState.inventoryWeight, 0);

  const takes = { weapon: 0, food: 0, water: 0, medical: 0 };
  const badBoxes = {};
  /** 全趟共用的档位记忆表：同一件东西一趟只跑一遍 gradeOf 的正则。 */
  const grades = newGradeMemo();
  /** 整个技能共用一份「意图被拒」的账：丢了第几次、最后一次的原文。 */
  const lost = { count: 0, code: "" };
  let taken = 0;
  let buildings = 0;
  let emptyBuildings = 0;
  let emptyBoxes = 0;
  let seen = 0;
  let unfit = 0;
  let roundsTotal = 0;
  let legsLast = 0;
  let walkedLast = 0;
  let huntFailed = false;
  let huntVerdicts = {};

  // 出发前先看桥：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 没抓着方向盘 —— 一次性意图照样被接受 ——
  // 所以它只打一行提示，照常进屋搜刮。
  if (bridgeDown(first)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(first, null));
  }
  if (armedHint(first) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  // 出发前就看一眼：已经贴上来了就不进楼。
  const gate = abortOnThreat ? threatOf(first) : null;
  if (gate) {
    yield ctx.emit("有僵尸，撤", "warn");
    return ctx.done(threatText(gate, 0, takes));
  }

  while (buildings < maxBuildings) {
    if (!insideOf(ctx.raw() || {})) {
      // 不在屋里：先找楼。只有确认在室外才会走到这里（离屋那一步负责验收）。
      const hunt = yield* huntEntrance(ctx, {
        abortOnThreat: abortOnThreat,
        maxDist: maxDist,
        maxLegs: maxLegs,
        takes: takes,
        lost: lost
      });
      legsLast = num(hunt.legs, 0);
      walkedLast = num(hunt.walked, 0);
      if (hunt.aborted) {
        yield ctx.emit("有僵尸，撤", "warn");
        return ctx.done(hunt.text);
      }
      // 桥根本不接指令：这既不是「附近没楼」也不是「门窗不通」，如实说身体动不了。
      if (hunt.bridgeOut) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(hunt.text || lostText(lost, ctx.raw()));
      }
      if (!hunt.used && hunt.inside !== true) {
        huntVerdicts = (hunt && hunt.verdicts) || {};
        huntFailed = true;
        break;
      }
      buildings += 1;
      carried = num(((ctx.raw() || {}).state || {}).inventoryWeight, carried);
      if (hunt.used) {
        const byWindow = kindOf(hunt.used) === "window";
        yield ctx.emit(byWindow ? "翻窗进屋，开始翻柜子" : "从门进屋，开始翻柜子", "act");
      } else {
        yield ctx.emit("已经在屋里，直接翻柜子", "act");
      }
    } else {
      // 本来就在屋里：这也算进了第 buildings + 1 栋楼。
      buildings += 1;
      if (buildings === 1) yield ctx.emit("已经在屋里，直接翻柜子", "act");
    }

    const loot = yield* lootPhase(ctx, {
      abortOnThreat: abortOnThreat,
      lootRadius: lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      maxTakes: maxTakes,
      taken: taken,
      takes: takes,
      badBoxes: badBoxes,
      lost: lost,
      grades: grades
    });

    taken += loot.taken;
    carried = loot.carried;
    roundsTotal += loot.rounds;
    emptyBoxes += num(loot.stats && loot.stats.empty, 0);
    seen += num(loot.stats && loot.stats.seen, 0);
    unfit += num(loot.stats && loot.stats.unfit, 0);

    if (loot.aborted) {
      yield ctx.emit("有僵尸，撤", "warn");
      return ctx.done(threatText(loot.threat, taken, takes));
    }

    // 桥根本不接指令：这一栋既不是空的，也不该在这里编故事，直接如实收工。
    if (loot.bridgeOut) {
      yield ctx.emit("指令被拒，身体动不了", "warn");
      return ctx.done(lostText(lost, ctx.raw()));
    }

    // 这栋楼一件没拿到、又不是因为背不动、也没有被「意图被拒」搅过：才记成「空楼」。
    if (loot.taken === 0 && loot.full !== true && num(loot.lostHere, 0) === 0) emptyBuildings += 1;

    // 拿够了 / 背不动了 / 进屋次数到顶：到此为止。
    if (taken >= maxTakes) break;
    if (carried >= maxWeight - 1e-6) break;
    if (buildings >= maxBuildings) break;

    // 屋里已经翻空 —— 先离屋，再决定要不要接着找下一栋。这一步不许跳过。
    if (!insideOf(ctx.raw() || {})) {
      legsLast = 0;
      walkedLast = 0;
      continue;
    }
    const exit = yield* leaveBuilding(ctx, { radius: Math.max(maxDist, EXIT_RADIUS), lost: lost });
    if (!exit.ok) {
      // 桥根本不接指令时「出不去」是假的：身体根本没动过，别诬告这栋楼。
      if (exit.how === "bridge") {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(lostText(lost, ctx.raw()));
      }
      const here = posOf(ctx.raw() || {});
      const detail = takenText(takes);
      const got = detail !== "" ? "，拿走 " + taken + " 件（" + detail + "）" : "";
      const lostNote = lost.count > 0 ? "，意图丢失 " + lost.count + " 次" : "";
      // 到底是哪一种进不去，原样交给观众：门锁着没钥匙该换楼，门窗全被钉死等撬棍。
      const why = failureText(exit.verdicts || {});
      const tail = why !== "" ? "被堵在屋里出不去（" + why + "）" : "被堵在屋里出不去";
      return ctx.done(
        "搜了 " + buildings + " 栋楼（" + emptyBuildings + " 栋是空的）" + got + lostNote + "，" + tail +
          "，人在 (" + Math.round(here.x) + ", " + Math.round(here.y) + ")"
      );
    }
    yield ctx.emit("出屋了，接着找下一栋", "act");
    legsLast = 0;
    walkedLast = 0;
  }

  const detail = takenText(takes);
  const took = detail !== "" ? "拿走 " + taken + " 件（" + detail + "）" : "没拿到东西";

  // 第一次找楼就没进成屋：如实报走了几段、卡在哪一种入口上。
  if (huntFailed && buildings === 0) {
    const why = failureText(huntVerdicts);
    const where = legsLast > 0
      ? "走了 " + legsLast + " 段（约 " + Math.round(walkedLast) + " 格）"
      : "附近 " + Math.round(maxDist) + " 格内";
    const lostNote = lost.count > 0 ? "（意图丢失 " + lost.count + " 次）" : "";
    return ctx.done(where + "没能进屋" + (why !== "" ? "：" + why : "，没扫到能进的门窗") + lostNote);
  }

  const searched = buildings > 0
    ? "搜了 " + buildings + " 栋楼（其中 " + emptyBuildings + " 栋是空的）"
    : "一栋楼都没进";
  const parts = [searched];
  if (roundsTotal > 0) parts.push("翻了 " + roundsTotal + " 轮");
  parts.push(took);
  if (emptyBoxes > 0) parts.push(emptyBoxes + " 个柜子是空的");
  if (seen > 0 && unfit >= seen) parts.push("看到 " + seen + " 件但都装不下");
  if (armed(ctx.raw() || {})) parts.push("手上有家伙");
  if (legsLast > 0) {
    const span = walkedLast > 0 ? "（约 " + Math.round(walkedLast) + " 格）" : "";
    parts.push(
      huntFailed
        ? "最后走了 " + legsLast + " 段" + span + "没能再进下一栋"
        : "最后走了 " + legsLast + " 段" + span + "找下一栋"
    );
  }
  if (huntFailed) {
    const why = failureText(huntVerdicts);
    if (why !== "") parts.push(why);
  }
  // 意图丢失的次数一律如实写出来，一次都不许藏 —— 这是「桥到底接不接指令」的体温计。
  if (lost.count > 0) parts.push("意图丢失 " + lost.count + " 次");
  if (taken >= maxTakes) parts.push("拿够了");
  else if (carried >= maxWeight - 1e-6) parts.push("背不动了");
  else if (buildings >= maxBuildings) parts.push("进屋次数到顶");
  parts.push("负重 " + carried.toFixed(1) + "/" + maxWeight);

  return ctx.done(parts.join("，"));
}
