/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 立刻跑，方向/落点/开关全部取自 lib.flee。
 *  2) 跑不动（撤离刚被驳回） → 换成脱身姿态，别拿同一个动作反复撞墙。
 *  3) 流血且真的安全（8 格外）+ 身上有敷料 → 包扎。没有敷料就别白下令。
 *  4) 流血 + 一件敷料都没有 → 必须有一条真正能拿到布的路线在走。
 *  5) 正在找敷料（确实有一条搜索在跑）而真实威胁进了 4 米 → 放弃找，先跑。
 *     搜索根本没在跑时，这一条绝不许触发——第 7 代就是被它每 4Hz 抢走身体的。
 *  6) 血量见底时，「离僵尸远点」高于一切——前提是撤离真的走得成。
 *  7) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  8) 敷料快失效 → 换绷带（绷带寿命掉到 0 伤口会重新敞开）。
 *  9) 包扎这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 * 10) 伤口已经不流血了，就别再拿「处理伤口」占着身体。
 * 11) 耐力见底时不许派找布料的活：那不是救人，是让人走两步就趴下。
 * 12) 绝不顶掉一条正在跑的 nav_* 意图（除非 pinned / meleeReachable）——
 *     第 6 代就是每 4 秒把自己派的 find_dressing 和长途 nav 互相顶掉，一步没走出去。
 * 13) 物理上撕不出布时不许派人去找布：直接进冷却，别再空转。
 * 14) 赤脚 + 脚上有伤 → 一切移动只许慢走，连续走满 40 格站定歇 5 秒（第 7 代的死因）。
 * 15) 手上正在搬东西 / 握武器（ISInventoryTransferAction / ISEquipWeaponAction）时，
 *     除了「濒死 + 僵尸真的够得到」，任何分支都不许 interrupt —— 空手站在武器旁边
 *     是最没有意义的死法（第 7 代实测：桥 accepted:true，背包却永远只有身份证和钥匙圈）。
 * 16) **引擎自己正在挥砍时，这一帧绝不许开口**：currentActions / recentActions 最近 2 条里
 *     出现 zombie_at_arm / ISMeleeAction / ISAttackAction / critical_melee_escape 且 outcome
 *     未结束 → 只返回 { interrupt:false, action:null }，绝不发 nav_* 或 combat_stance。
 * 17) **流着血、身上又没有一件能直接包的敷料 → 由 guard 自己派人去撕布条**：
 *     存在 bleeding 且未包扎的伤口、又没有任何 medical.canBandage 的东西时，
 *     下发 make_bandage，并且在这条技能跑起来之后替它挡住整段 guard。
 *     第 8 代整段 death spiral 里没有一个槽位调用过 make_bandage —— 因为每个槽位都在等「有敷料」。
 * 18) 血 ≤ 40 且还有没包的流血伤口 → 收集 / 搜刮 / 开门 / 握武器类的活一律拦掉，
 *     只准撤离和撕布条。17、18 两条都带 15 秒卡死保护，绝不允许「一次卡死把护栏永久静音」。
 *
 * ── 血债记录 ────────────────────────────────────────────────
 * 第 3 代：贴身 8 分钟被啃死。每帧下的逃跑令都不同（6 / 16 / 4 格，方向算法三套），
 *         4Hz 互相取消，位移永远被打断。→ 逃跑参数统一到 lib.flee。
 * 第 4 代：桥的导航护栏在 2.8 格内有站立僵尸时直接 nav_failed blocked_by_zombies，
 *         navGuard.interrupts 累计 108 次，18.56 格一步没走，人从 0.49m 被咬到 0。
 *         → 撤离必须 nav_goto + threatGuard:false / bleedGuard:false。
 * 第 6 代：把 nav_arrived 误判成撞墙（reason 里含 "nav"），刚跑到安全处就切脱身姿态站桩。
 *         → 判据统一交给 lib.flee.navFailure。
 * 第 8 代：Jared Huey 双伤流血、零敷料，guard 只在有敷料时才下令，人一直流到差点死。
 *         → 新增「零敷料 → 主动去找」。
 *
 * ── 第 10 代：撤离死锁 ────────────────────────────────────────
 * 「血量 ≤ 40 且 12 米内有僵尸 → 撤离」在街区里恒真，于是每帧下一个新撤离令，
 * 每下一个就顶掉身体上正在跑的一切，位移永远走不出第一步。
 * → 撤离前先问「撤离还走得成吗」（lib.flee.escapeStalled），走不成就放弃撤离，
 *   改做真正能救命的处理伤口，并给 18 秒粘性窗口，窗口内不许撤离令顶掉它。
 *
 * ── 第 11 代：粘性窗口把自己也锁死了 ──────────────────────────
 * 窗口只认 bleeding 布尔、且不看耐力，导致血量在回升、endurance = 0 时仍每 4 秒
 * 重发 hold_find_dressing，把人工下的 nav_goto 一路顶掉。
 * → 窗口只在「存在 bleedingTime > 0 的伤口或最近 10 秒血量下降」时成立；
 *   endurance < 0.15 时不下发任何要走路的技能。
 *
 * ── 第 12 代：流血时的「沉默」和「空转」一起治 ──────────────────
 * 现场：Stanford Kirk 两处前臂咬伤、零敷料，血 100% → 39% → 22% → 6.5% → 0，
 * 最后 16 分钟一步没动，四周都堵(最空 0 格)。
 * → 一、按现场决定走哪条路（身边有装着东西的容器才翻箱，没容器就撕衣物）；
 *   二、连续失败进冷却；三、宽限收到 RETRY_MIN_MS。
 *
 * ── 第 13 代：把「真正的死因」写进判据 ──────────────────────
 * 现场遥测：health 100 → 39 → 22 → 7 → 0，两处前臂咬伤 bleedingTime 一直 > 0；
 * containers 半径 4 长期 count = 0；进楼后 garagestorage 的 metal_shelves 只有
 * Nails / Plank / Hat_DustMask，barbecue 为空；背包 items 只有 IDcard、KeyRing
 * 和两件 equipped=true 且 rippable=false 的 Wound 衣物；endurance 全程 ≥ 0.5。
 * 也就是说：**make_bandage 与 find_dressing 在物理上不可能成功**，
 * 可它们每 4 秒被派一次，每派一次就顶掉自己刚下发的长途 nav ——
 * 人从 100% 流到 0，一步没走出去。这不是体力问题，也不是方向问题，是「派活」的问题。
 * → 一、粘性窗口带冷却：窗口内每次下发都计数，已下发 ≥ 2 次且
 *      （a）最近 10 秒血量仍在下降，或（b）现场没有任何可撕布料与绷带，
 *      就进入 SEARCH_COOLDOWN_MS = 45 秒冷却；冷却期内这条线只返回
 *      { interrupt:false, action:null }，绝不抢身体、绝不发 run_skill。
 *   二、任何分支都不得顶掉一条正在执行的 nav_* 意图，除非 pinned 或 meleeReachable：
 *      身体在走路就先让它走完，不许 4Hz 重下一道令把它顶掉。
 *   三、敷料来源清点统一走 lib.dressing（clothSourceCount / canObtainDressing）：
 *      数出来是 0 就不许派「找敷料 / 撕布条 / 进屋搜刮」，直接进冷却。
 *      ——空转不是努力，空转是把人钉在原地流血。
 *
 * ── 第 14 代：赤脚跑步把脚磨烂了 ───────────────────────────────
 * 现场遥测：第 7 代血量 100% → 60%，全程 state.shoesCondition = null，
 * Foot_L 与 Foot_R 一路 scratched = true、woundInfected = true，
 * Foot_R 疼痛 20.36、局部 health 0；背包只有 IDcard / KeyRing / 一把房屋钥匙，一双鞋都没有。
 * 结论：这不是被咬死的，是赤脚跑步磨出来的——跑一步就加深一次伤口和感染。
 * → 一、新增一条**仅次于濒死**的规则（排在贴身逃跑与低血撤离之后，
 *      排在包扎 / 找敷料 / 吃喝之前）：
 *      barefoot && feetWound 时，任何 nav_* / run_skill 移动动作的 run 一律强制为 false（慢走）；
 *   二、连续赤脚移动累计超过 BAREFOOT_REST_DIST = 40 格，就站定歇 BAREFOOT_REST_MS = 5 秒，
 *      里程清零再继续（歇脚时顺手包扎是唯一例外，反正站着不动）；
 *   三、只改参数、绝不顶掉正在执行的 nav_* 意图：规则排在 nav_in_flight 让路之后，
 *      4/6 代那种「每 4 秒换一道令、原地打转」绝不重演；
 *   四、逃跑不算磨脚里程：保命那几步回头再算，不能因为护脚就不跑。
 *
 * ── 第 15 代：一条恒真的规则把整具身体抢成了废人 ──────────
 * 现场遥测：Larry Colburn 生命 49.7%，Hand_L 一处流血（bleedingTime 1.05），
 * 赤脚 + Foot_L / Foot_R 磨伤，背包只有 IDcard / KeyRing / 房屋钥匙三件，
 * equippedWeapon = null，state.currentActions 为空，最近僵尸 24.87 米，室内 garagestorage。
 * 实测证据链：containers 里 obj:2257,6017,0:2:0 有耐久 10/10 的单手斧，
 * obj:2257,6016,0:2:0 有管钳；对两件各下发过一次 transfer_item，
 * 桥都回 accepted:true、queued ISInventoryTransferAction，
 * 可随后 inventory.items 始终只有 3 件，人空手站在货架 2 米处被咬到 50%。
 * interrupt 日志里反复出现 dressing_search_abort。
 * 病因：第 3 条注释写着「正在找敷料时」，实现却只判
 * `bleeding.length > 0 && nearest <= ABORT_RANGE` —— 完全没检查是否真有搜索在跑。
 * 身上有一处流血 + 4 米内有任何僵尸（街区里恒真）→ 每 4Hz 抢身体下发 fleeAction，
 * 把 transfer_item / equip_weapon / nav_approach / run_skill 全部顶掉。
 * → 一、dressing_search_abort 现在四条同时成立才许触发：
 *      (a) 存在流血伤口；(b) dressingSearchAt 距今 ≤ SEARCH_ESCALATE_MS；
 *      (c) 身体此刻跑的确实是 find_dressing / make_bandage / house_raid 这类补给技能
 *          （从 control.intent 或 state.currentActions 判断）；
 *      (d) 真实威胁 ≤ ABORT_RANGE。任一条不成立就跳过，继续往下走正常逻辑。
 *   二、新增禁令：state.currentActions 里有 ISInventoryTransferAction /
 *      ISEquipWeaponAction 时，除了「濒死 + 僵尸 meleeReachable」，任何分支都不许 interrupt。
 *      带 LANDING_GRACE_MS 卡死保护：一条动作挂过 12 秒还没完，说明它自己卡死了，
 *      不能再为它把整个 guard 静音（否则一次卡死的搬运就能让人永远不敢逃）。
 *
 * ── 第 16 代：斧头挥到一半就被自己人拉走 ──────────────
 * 第 7 代铁证：单手斧 10/10 在手上整整 60 分钟，zombieKills = 0，一次都没挥出去。
 * 现场签名：僵尸距离在 0.54m 到 6.85m 之间反复摆动 15 分钟却始终不死 ——
 * 那就是「挥到一半被拉走」的签名：引擎自己已经发起了 zombie_at_arm /
 * critical_melee_escape，而 guard 每 2-3 秒下发一次 nav_head 把它顶掉。
 * 落地保护名单（第 15 代）只覆盖 ISInventoryTransferAction / ISEquipWeaponAction /
 * ISOpenCloseDoor，唯独没认近战——可近战恰恰是最需要「这一帧别插嘴」的动作：
 * 一次挥砍约半秒，被顶掉一次就等于白挨一次咬。
 * → 一、新增独立闸门 meleeGate()，排在濒死逃生（0）之后、落地保护（0.2）之前：
 *      state.currentActions 或 state.recentActions 最近 2 条里出现
 *      zombie_at_arm / ISMeleeAction / ISAttackAction / critical_melee_escape
 *      且 outcome 未结束（records 里没有 outcome 的，按「还在跑」处理）时，
 *      本帧一律只返回 { interrupt:false, action:null }，绝不发任何 nav_* 或 combat_stance。
 *   二、唯一例外：血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住 —— 那时逃跑仍然优先。
 *      健康值只认真正的 number（Number(null) === 0 的老债不许再犯）。
 *   三、带 MELEE_GRACE_MS = 12 秒卡死保护：同一条挥砍记录挂过 12 秒还没变，
 *      说明它自己卡住了，不能再为它把整个 guard 静音。
 *   四、只屏蔽「动作」，不屏蔽状态：不把「僵尸在靠近」这类描述算进来，
 *      否则整段交战都会被静音，那是另一种死法。
 *
 * ── 第 17 代（本次改的两条）：流血自救 + 低血撤离硬闸门 ─────────────
 * 现场铁证（第 8 代，约 19 分钟，击杀 0）：
 *   13:58 颈部与上臂被咬出血，血量 94.4% → 88.1% → … → 0.4%，每 20 秒掉 6.3%，
 *   摘要全程写着「无敷料(撕不出布)」；软仓里明明有 skills/make_bandage.js
 *   （拿可撕衣物 → 菜单「撕开衣服」→ bandage），可这 8 分钟的 death spiral 里
 *   **没有任何槽位调用过它** —— guard 只在「有现成绷带」时才下令，没有就把伤口晾着。
 *   同一段时间最近僵尸距离在 1.3 ~ 9 米反复跳动：
 *   人一边流血，一边还在僵尸堆里来回找楼。而 make_bandage 本身是可用的
 *   （maxDist 5、tries 5 参数有效），缺的只有「谁来触发它」。
 *
 * → 一、流血自救闸门 selfRescueGate()，位置在濒死逃生（0）之后、
 *      近战保护（0.1）/ 落地保护（0.2）/ nav 让路（0.5）之前：
 *      · 触发条件：存在 bleeding === true 且 bandaged !== true 的伤口，
 *        背包里没有任何能直接包扎的敷料（medical.canBandage 与感知层的 supply.dressing 都算），
 *        附近容器里也没有现成敷料（那种局面该由原来的 find_dressing 路线去取，不抢）；
 *      · 动作为 { name:"run_skill", params:{ skill:"make_bandage", params:{ maxDist:5, maxTakes:3 } } }；
 *      · 技能跑起来之后，整段 guard 替它挡住：本帧只返回 { interrupt:false, action:null }，
 *        绝不发第二个动作（这是「早退」，所以 guard 后面那些分支在这一帧根本不会跑）；
 *      · 唯一让路条件：真实威胁 ≤ 1.5 格 **且** 血量 ≤ 15 —— 那时先跑路；
 *      · 卡死保护 SELF_RESCUE_STUCK_MS = 15 秒：同一条自救挂了 15 秒还没把伤口包上，
 *        就解除静音、清掉这一轮记忆重新决断，绝不允许「一次卡死把整个 guard 永久静音」；
 *        另加 SELF_RESCUE_RETRY_MS = 4 秒重派间隔，绝不 4Hz 重下；
 *      · 手上正有一条搬运 / 挥砍在落地时，只让路不顶掉（那不是它能插嘴的地方）；
 *      · 耐力 < 0.15 不派这种要走路的活（第 11 代的债：那不是救人，是让人走两步就趴下）；
 *      · 真实威胁已经进了 ABORT_RANGE（4 格）时不下发：make_bandage 自己就要求 4 格内无僵尸，
 *        派出去只会空转，这一帧让给下面的贴身逃跑 / 搜索作废分支。
 *   二、低血撤离硬闸门 lowBloodGate()，做成对所有出口动作的统一过滤（step 的最后一层）：
 *      · 条件：血量 ≤ 40（state.bodyHealth，感知层同值）**且** 仍有未包扎的流血伤口；
 *      · 拦掉：run_skill 里 skill 为 house_raid / sweep_area / scavenge_run / loot_matching /
 *        arm_up / enter_and_loot 的一律不许下发，door_toggle / equip_weapon /
 *        transfer_item（开门、握武器、搬东西）同样不许；
 *      · 换上的动作只可能是：lib.flee 的 nav_goto 撤离 → 没有威胁就 make_bandage → 都没有就闭嘴；
 *      · 刻意保留 bandage 与 find_dressing：前者是原子救命动作（绷带已经在手上，
 *        却因为「只许撤离」不让人包，那是另一种死法），后者是「绷带就在几格外的箱子里」
 *        时唯一正确的路；
 *      · 同带卡死保护：整条自救持续时间超过 15 秒就重新起算，永不把自己锁死。
 *   三、两条闸门都只读本帧 raw / view，不新增任何跨槽位状态；
 *      记忆两边都写（mem + 模块级兜底），热加载丢了最多多派一次。
 */

/** 一只有多远才算可以停下来包扎 / 找敷料。 */
const TREAT_RANGE = 8;
/** 找敷料时，真实威胁进到这个距离就当场作废、先跑。 */
const ABORT_RANGE = 4;
/** 血量低于这个值、附近还有僵尸时，不包扎，先跑——前提是撤离真的走得成。 */
const CRITICAL_HEALTH = 40;
/** 血量低于这个值、附近还有僵尸时，连吃喝都不做。 */
const PANIC_HEALTH = 25;
/** 撤离被驳回多久之内算「刚刚撞过墙」，这时改换姿态而不是重复同一个动作。 */
const REJECT_WINDOW_MS = 2500;

/** 上一次下发补给动作之后，这么久之内不重复下发（身体忙时才算数）。 */
const RETRY_MIN_MS = 2500;
/** 流血且零敷料持续这么久、身体又被别人占着，才值得把它抢过来。 */
const SEARCH_ESCALATE_MS = 15000;

/** 粘性处理窗口：一旦判定撤离走不通，这么久之内不许任何撤离令把处理令顶掉。 */
const STICKY_TREAT_MS = 18000;
/** 窗口内重新下发处理令的最小间隔（身体必须是空的，否则不动）。 */
const TREAT_RETRY_MS = 4000;
/** 只有血量掉到这个值以下、并且僵尸真的够得到，才允许抢回身体逃跑。 */
const ESCAPE_OVERRIDE_HEALTH = 15;

/**
 * 搬东西 / 握武器这类「落地型」动作的保护时长。
 * 期间除了濒死贴身，任何分支都不许 interrupt；但挂过这么久还没完，
 * 就说明这条动作自己卡死了，不能再为它把整个 guard 静音。
 */
const LANDING_GRACE_MS = 12000;

/**
 * 近战保护（第 16 代）的四个数字。
 * 挥砍约半秒，MELEE_GRACE_MS 只是「同一条记录挂了多久就认为它自己卡死」的上限；
 * 围攻例外只在「血 ≤ 15 且 2.5 格内 ≥ 2 只」时成立——那时这一刀已经救不了命了。
 */
const MELEE_GRACE_MS = 12000;
const MELEE_ESCAPE_HEALTH = 15;
const SURROUND_RANGE = 2.5;
const SURROUND_MIN = 2;
/** 只回看最近两条历史记录：更早的跟此刻手上的活无关。 */
const MELEE_RECENT_WINDOW = 2;
/** 4Hz 一帧约 250ms：拿不到毫秒时钟时，用桥的 frame 折算一个。 */
const FRAME_MS = 250;

/**
 * 流血自救（第 17 代）的五个数字。
 * 第 8 代：颈部与上臂被咬出血，血量 94.4% → 0.4%，每 20 秒掉 6.3%，
 * 摘要全程「无敷料(撕不出布)」，而 make_bandage 在整段 8 分钟里一次都没被调用过。
 * 15 秒是「这条自救自己卡住了」的上限，4 秒是重派间隔——
 * 既不像 4Hz 那样每帧重下，也不至于一卡就再也不试。
 */
const SELF_RESCUE_RETRY_MS = 4000;
const SELF_RESCUE_STUCK_MS = 15000;
/** 唯一允许「先跑路」的条件：真实威胁 ≤ 1.5 格 **且** 血 ≤ 15。 */
const SELF_RESCUE_FLEE_RANGE = 1.5;
const SELF_RESCUE_FLEE_HEALTH = 15;
/** 真实威胁进了这个距离就别派撕布条的活：技能自己要求 4 格内无僵尸。 */
const SELF_RESCUE_ABORT_RANGE = ABORT_RANGE;
/** 撕布条只要 5 格内、最多 3 件（现场验证过的参数）。 */
const SELF_RESCUE_MAX_DIST = 5;
const SELF_RESCUE_MAX_TAKES = 3;

/** 低血撤离硬闸门的血量线（第 17 代）：与 CRITICAL_HEALTH 同值，单独命名便于读。 */
const LOW_BLOOD_HEALTH = 40;

/** 血量观测窗口：这么久之内血量有下降，才算伤口真的还在掉血。 */
const HEALTH_DROP_WINDOW_MS = 10000;
/** 血量下降多少才算「在掉血」。血量按 0.1 粒度走，任何可见下降都算。 */
const HEALTH_DROP_EPS = 0.05;
/** 血量样本保留多久（比观测窗口略长，够 prune 就行）。 */
const HEALTH_HISTORY_MS = 12000;
/** 样本条数上限：4Hz × 12 秒 ≈ 48，留一倍余量。 */
const MAX_HEALTH_SAMPLES = 96;

/** 耐力下限：低于这个值不许派任何「找布料 / 撕衣服」这类要走路的活。 */
const MIN_ENDURANCE = 0.15;

/** 窗口内连续几次补给派发之后还没止血，就换一条完全不同的路。 */
const SEARCH_FAIL_LIMIT = 2;
/** 派发这条路走不通之后的冷却：这么久之内不再重派同一类搜索，也不许抢身体。 */
const SEARCH_COOLDOWN_MS = 45000;
/** 主动进屋搜刮的最小间隔：最后的补给路线，绝不能被 4Hz 重启。 */
const LOOT_RETRY_MS = 25000;
/** 判定「身边有没有可翻的容器」用的半径（格）。 */
const CONTAINER_RADIUS = 8;
/** 数「现场还能不能弄到布」时，容器只算这个半径以内的（格），与 lib.dressing 同口径。 */
const CLOTH_SOURCE_RADIUS = 8;

/**
 * 赤脚护栏的三个数字。
 * 第 7 代：shoesCondition 全程 null，双脚 scratched + woundInfected，Foot_R 局部 health 0，
 * 人还在 run:true 一路狂奔 —— 每跑一步都在加深伤口和感染。
 * 40 格是「磨到该停一停」的量级，5 秒是站着回一口气、让脚别再持续受力。
 */
const BAREFOOT_REST_DIST = 40;
const BAREFOOT_REST_MS = 5000;
/** 单帧位移超过这个值才算「真的走了一格」，噪声不算。 */
const BAREFOOT_MOVE_STEP_MIN = 0.5;
/** 单帧位移上限：防止坐标跳变 / 传送把里程一次刷爆。 */
const BAREFOOT_MAX_STEP = 8;

/** 能直接当敷料用的名字特征（引擎 medical.canBandage 之外的口子，与 lib.dressing 同口径）。 */
const CLOTH_DRESSING_HINT = /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/** 脚部伤口的部位名：Foot_L / Foot_R，也兼容 foot / Foot 之类写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;
/** 这几个标记任意一个为真，就是「脚上有伤」。 */
const FOOT_WOUND_FLAGS = ["scratched", "cut", "bitten", "deepWounded", "woundInfected", "infected"];

/** nav_* 意图的识别：kind / stance / 锚点任一像导航，就算身体正在走路。 */
const NAV_INTENT_HINT = /nav|goto|head|approach|enter|room|walk|move|flee|escape|travel|patrol/i;

/**
 * 「补给类技能」的名字特征。第 15 代：dressing_search_abort 只有在
 * 身体真的跑着这类技能时才有意义——否则它就是在替一个不存在的动作让路，
 * 顺带把 transfer_item / equip_weapon / nav 全顶掉。
 */
const SUPPLY_SKILL_HINT = /find_dressing|make_bandage|house_raid|swap_bandage|treat_wounds|loot_matching|enter_and_loot|scavenge/i;

/**
 * 「落地型」动作：搬一件东西进背包、把武器握到手上。
 * 这两件事被顶掉一次就等于白干一次，桥那边只看到 accepted:true，背包永远是空的。
 */
const LANDING_ACTION_HINT = /ISInventoryTransferAction|ISEquipWeaponAction|InventoryTransfer|EquipWeapon/i;

/**
 * 「正在挥砍」的动作名特征（第 16 代）。
 * 只认引擎真的在执行的攻击动作，不认「有僵尸靠近」这类描述性状态 ——
 * 后者会让人在整段交战里都被静音，那是另一种死法。
 * 注意它同时覆盖本文件 0) 那条濒死逃生自己的 reason（critical_melee_escape）：
 * 那条意图若被桥记进 recentActions 且 outcome 还没结束，也说明这一刀 / 这一步还在跑。
 */
const MELEE_ACTION_HINT = /zombie_at_arm|ISMeleeAction|ISAttackAction|ISMeleeAttack/i;
/** 已经结束的 outcome：这些不是「正在做」，不该再为它让路。 */
const SETTLED_MELEE_OUTCOME = /done|complet|cancel|abort|fail|interrupt|reject|releas|preempt|supersed|replac/i;

/**
 * 「这一帧跑的是不是撕布条 / 包扎这条自救线」（第 17 代）。
 * 先看 control.intent 的 kind / stance / params.skill，再看 state.currentActions 的动作名：
 * make_bandage 内部会先搬运衣物、再走菜单 ISInventoryPaneContextMenu.OnNewCraft（撕开衣服），
 * 所以这三个词都算。
 */
const SELF_RESCUE_SKILL_HINT = /make_bandage|OnNewCraft|tear|rip/i;

/**
 * 低血撤离硬闸门（第 17 代）拦的「收集 / 搜刮 / 握武器」技能名。
 * 现场：第 8 代一边每 20 秒掉 6.3% 血，一边还在僵尸堆里来回找楼（距离 1.3 ~ 9 米反复跳）。
 * 这些活没有一个能止血，却每一个都要走很多路。
 */
const FORAGE_SKILL_BLOCK = /house_raid|sweep_area|scavenge_run|loot_matching|arm_up|enter_and_loot/i;
/** 同一闸门要拦的原子动作：开门、握武器、搬东西。 */
const LOW_BLOOD_ACTION_BLOCK = /door_toggle|equip_weapon|transfer_item|InventoryTransfer|EquipWeapon|OpenCloseDoor/i;

/**
 * 跨帧记忆。mem 不保证持久（见 idle.js 的教训），所以模块级留一份兜底，
 * 两边都写、先读 mem：热加载丢掉记忆最多是多搜一趟，不会变成每帧重启技能。
 */
const fallbackMemory = {
  dressingBleedSince: null,
  dressingSearchAt: null,
  dressingAttempts: null,
  treatHoldUntil: null,
  treatHoldCount: 0,
  treatRetryAt: null,
  treatDispatchCount: 0,
  searchFail: 0,
  searchCooldownUntil: null,
  lootAt: null,
  healthPrev: null,
  barefootTravel: 0,
  barefootRestUntil: null,
  bodyActionSince: null,
  selfRescueAt: null,
  selfRescueSince: null
};

/**
 * 血量样本。粘性窗口要不要成立，靠它判断「还在不在掉血」。
 * 热加载会清空这份历史，代价只是这一帧判不出下降——绝不该因此误开窗口，
 * 因为窗口还要求存在 bleedingTime > 0 的伤口。
 */
const healthSamples = [];

/**
 * 上一帧的格子坐标，只用来算赤脚走了多少格。
 * 放模块级而不是 mem：坐标是「这一秒和上一秒」的关系，热加载丢一次只是少记一步，
 * 而 mem 里空值会被 Number(null) = 0 读成「站在原点」，那会算出一次假位移。
 */
const footTrace = { x: null, y: null, z: null };

/**
 * 「这一刀在飞多久了」的观测记忆（第 16 代）。
 * 热加载会清空它，代价只是重新起算 12 秒，不会退化成永久静音。
 */
const meleeTrace = { sig: null, at: 0 };

/** 进冷却的原因，只用来写 reason（mem 只存数字）。 */
let cooldownReason = "";

function recall(mem, key) {
  if (mem && typeof mem === "object") {
    const fromMem = Number(mem[key]);
    if (Number.isFinite(fromMem)) return fromMem;
  }
  const fromModule = Number(fallbackMemory[key]);
  return Number.isFinite(fromModule) ? fromModule : null;
}

function remember(mem, key, value) {
  const next = Number.isFinite(Number(value)) ? Number(value) : null;
  fallbackMemory[key] = next;
  if (mem && typeof mem === "object") mem[key] = next;
  return next;
}

/** 撤离动作与方向：统一走 lib.flee。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  // 注册延迟时的兜底：方向别走「背向即最优」的死角，步长别只挪半步，护栏要关。
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const hostile = zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
  const dir = lib.awayFrom(
    { x: Number(state.x) || 0, y: Number(state.y) || 0 },
    hostile.length > 0 ? hostile : zombies,
    "N"
  );
  const unit = lib.unitVector(dir);
  return {
    name: "nav_goto",
    params: {
      x: Math.round((Number(state.x) || 0) + unit.x * 20),
      y: Math.round((Number(state.y) || 0) + unit.y * 20),
      z: Number(state.z) || 0,
      run: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false
    }
  };
}

/** 真实威胁距离：只认 lib.flee / lib.threats 的判据，隔墙的不参与。 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number") return threats.hostileNearest;
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") return shared.nearestOf(raw);
  return typeof threats.nearest === "number" ? threats.nearest : Infinity;
}

/**
 * 僵尸是不是真的伸手就够得到。只认引擎的 meleeReachable：
 * 墙那边、街对面、隔窗的直线距离一律不算——这条判据会用来抢回身体，
 * 用直线距离就是在没有僵尸的地方把人从绷带上拽起来。
 */
function meleeNow(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.meleeContact === "function") return shared.meleeContact(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  for (const zombie of zombies) {
    if (zombie && zombie.meleeReachable === true) return true;
  }
  return false;
}

/**
 * 身体现在是不是正在跑一条 nav_* 意图。
 * 第 6 代最贵的一课：guard 每 4 秒把自己派的 find_dressing 顶到长途 nav 上面，
 * 两条令互相取消，位移永远是零。身体在走路，就先让它走完。
 */
function navIntentRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (NAV_INTENT_HINT.test(kind) || NAV_INTENT_HINT.test(stance)) return true;
  const anchor = intent.anchor || {};
  if (anchor.dir !== undefined && anchor.dir !== null) return true;
  if (Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.y))) return true;
  return false;
}

/**
 * 一条动作记录（字符串或对象）里的文字。
 * currentActions 的元素形状不稳定（可能是 "ISInventoryTransferAction" 这样的字符串，
 * 也可能是 { name / type / actionType } 这样的对象），所以把所有字符串字段都扫一遍；
 * 只扫一层、最多 24 个键，4Hz 也不会吃掉 5ms 预算。
 */
function actionLabel(entry) {
  if (entry === null || entry === undefined) return "";
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object") return "";
  let text = "";
  const keys = Object.keys(entry);
  const limit = keys.length < 24 ? keys.length : 24;
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index];
    const value = entry[key];
    if (typeof value === "string") {
      text += " " + value;
    } else if (typeof value === "number" && /name|type|kind|action/i.test(key)) {
      text += " " + String(value);
    }
  }
  return text;
}

/**
 * 身体此刻跑的到底是不是补给类技能（find_dressing / make_bandage / house_raid …）。
 * 先看 control.intent（当前意图：kind / stance / params.skill），再看 state.currentActions。
 * 第 15 代：dressing_search_abort 必须先过这一关，否则它只是在替一个不存在的搜索让路。
 */
function supplySkillRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const text = String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "");
    if (SUPPLY_SKILL_HINT.test(text)) return true;
  }
  const state = (raw || {}).state || {};
  for (const entry of lib.asList(state.currentActions)) {
    if (SUPPLY_SKILL_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 手上是不是正有一条「搬东西 / 握武器」在落地。
 * 第 15 代实测：两次 transfer_item 桥都回 accepted:true、queued ISInventoryTransferAction，
 * 可背包始终只有身份证和钥匙圈——因为这条动作每 4Hz 被 dressing_search_abort 顶掉一次。
 */
function bodyActionInFlight(raw) {
  const state = (raw || {}).state || {};
  for (const entry of lib.asList(state.currentActions)) {
    if (LANDING_ACTION_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 这一帧要不要为「正在落地的那件东西」让路。
 * 让路期间除了濒死贴身逃生，任何分支都不许 interrupt；
 * 但同一条动作挂过 LANDING_GRACE_MS 还没完，就说明它自己卡死了，
 * 不能再为它把整个 guard 静音（否则一次卡死的搬运就能让人永远不敢逃）。
 */
function bodyActionLanding(mem, clock, raw) {
  if (!bodyActionInFlight(raw)) {
    remember(mem, "bodyActionSince", null);
    return false;
  }
  const since = recall(mem, "bodyActionSince");
  if (since === null || !(since > 0) || !(clock > 0)) {
    // 没有可信时钟：记不了时长，就先当它还在落地（宁可让一次路，也不要顶掉它）。
    if (clock > 0) remember(mem, "bodyActionSince", clock);
    return true;
  }
  if (clock < since) {
    remember(mem, "bodyActionSince", clock);
    return true;
  }
  if (clock - since > LANDING_GRACE_MS) return false;
  return true;
}

/* ── 近战保护（第 16 代）──────────────────────────────────────── */

/** 只认「真的是个数字」的字段：Number(null) === 0 的老债不许再犯一次。 */
function strictNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算（4Hz ≈ 250ms 一帧）。 */
function meleeClockOf(raw) {
  const tick = Number((raw || {}).tick);
  if (Number.isFinite(tick) && tick > 0) return tick;
  const frame = Number(((raw || {}).control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

/** 自救 / 冷却都用同一个时钟：tick 优先，其次桥的 frame 折算。 */
function clockNow(raw) {
  return meleeClockOf(raw);
}

/** 当前动作列表里有没有一条挥砍。 */
function meleeCurrent(raw) {
  const state = (raw || {}).state || {};
  for (const entry of lib.asList(state.currentActions)) {
    if (!entry) continue;
    if (MELEE_ACTION_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 最近两条历史记录里，有没有一条挥砍还没结束。
 * cancelled / aborted / preempted 这类 outcome 说明它已经被人顶掉了，不是「正在挥」；
 * 没有 outcome 字段的记录（或字符串记录）一律当作还在跑 —— 宁可多让一帧，也别把刀拉走。
 */
function meleeRecent(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > MELEE_RECENT_WINDOW ? recent.length - MELEE_RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (!MELEE_ACTION_HINT.test(actionLabel(entry))) continue;
    if (typeof entry !== "object") return true;
    const outcome = String(entry.outcome || entry.status || "").toLowerCase();
    if (outcome === "" || !SETTLED_MELEE_OUTCOME.test(outcome)) return true;
  }
  return false;
}

function meleeInFlight(raw) {
  return meleeCurrent(raw) || meleeRecent(raw);
}

/** 这一刀的指纹：同一条记录只要没换过，就不该无限期静音。 */
function meleeSignature(raw) {
  const state = (raw || {}).state || {};
  let text = "";
  for (const entry of lib.asList(state.currentActions)) {
    if (!entry) continue;
    text += "|c:" + actionLabel(entry);
  }
  const recent = lib.asList(state.recentActions);
  const from = recent.length > MELEE_RECENT_WINDOW ? recent.length - MELEE_RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|r:" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionLabel(entry);
    } else {
      text += "|r:" + String(entry);
    }
  }
  return text;
}

/** 2.5 格内被几只真实威胁围着。只认 hostile 标记，隔墙的不算。 */
function surroundedCount(raw) {
  const state = (raw || {}).state || {};
  let count = 0;
  for (const zombie of lib.asList(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = strictNumber(zombie.distance);
    if (distance !== null && distance <= SURROUND_RANGE) count += 1;
  }
  return count;
}

/** 血量：感知层投影优先，取不到退回原始 state；只认真正的 number。 */
function healthStrict(view, raw) {
  const fromView = strictNumber(vitalsOf(view).health);
  if (fromView !== null) return fromView;
  const state = (raw || {}).state || {};
  const body = strictNumber(state.bodyHealth);
  if (body !== null) return body;
  return strictNumber(state.health);
}

/**
 * 这一帧要不要为「正在挥的那一刀」闭嘴。
 * 返回 true 就是「本帧绝不发 nav_* / combat_stance」。唯一例外：
 * 血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住 —— 那时这一刀已经救不了命，逃跑仍然优先。
 * 卡死保护：同一条挥砍记录挂过 MELEE_GRACE_MS 还没变，就不再为它静音整个 guard。
 */
function meleeGate(view, raw) {
  if (!meleeInFlight(raw)) {
    meleeTrace.sig = null;
    meleeTrace.at = 0;
    return false;
  }

  const sig = meleeSignature(raw);
  const clock = meleeClockOf(raw);

  if (meleeTrace.sig !== sig || !(clock > 0) || !(meleeTrace.at > 0) || clock < meleeTrace.at) {
    meleeTrace.sig = sig;
    meleeTrace.at = clock > 0 ? clock : 0;
  }

  // 唯一例外：濒死 + 被围住。此时逃跑比这一刀重要。
  const health = healthStrict(view, raw);
  if (health !== null && health <= MELEE_ESCAPE_HEALTH && surroundedCount(raw) >= SURROUND_MIN) {
    return false;
  }

  if (clock > 0 && meleeTrace.at > 0 && clock - meleeTrace.at > MELEE_GRACE_MS) return false;
  return true;
}

/* ── 流血自救（第 17 代）──────────────────────────────────────── */

/**
 * 还有没有「在流血、又没包上」的伤口。
 * 感知层的 wounds 是唯一口径（它就是从 state.injuries 投出来的），取不到时退回原始 injuries。
 */
function bleedingUnbandagedNow(view, raw) {
  const fromView = view && view.signals && view.signals.wounds;
  if (Array.isArray(fromView) && fromView.length > 0) {
    for (const wound of fromView) {
      if (!wound) continue;
      if (wound.bleeding === true && wound.bandaged !== true) return true;
    }
    return false;
  }
  for (const wound of lib.asList(((raw || {}).state || {}).injuries)) {
    if (!wound) continue;
    if (wound.bleeding === true && wound.bandaged !== true) return true;
  }
  return false;
}

/**
 * 身上有没有能直接包扎的敷料。
 * 引擎的 medical.canBandage 是最硬的判据；名字特征也算（现场绷带常常只在内嵌名字里），
 * 那一半统一走感知层的 supply.dressing，别在这里另立口径。
 */
function directDressingNow(view, raw) {
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    const medical = item.medical;
    if (medical && medical.canBandage === true) return true;
  }
  return dressingAvailable(view, raw);
}

/**
 * 附近容器里有没有现成的敷料。
 * 有的话这一帧就不许抢：那种局面该由原来的 find_dressing 路线走过去取，
 * make_bandage 只会撕衣服，箱子里的绷带它拿不到。
 */
function containerDressingNow(raw) {
  const shared = lib.dressing;
  if (shared && typeof shared.containerSources === "function") {
    const near = shared.containerSources(raw);
    if (near && Number(near.dressing) > 0) return true;
  }
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > CLOTH_SOURCE_RADIUS) continue;
    for (const item of lib.asList(box.items)) {
      const medical = item && item.medical;
      if (medical && medical.canBandage === true) return true;
    }
  }
  return false;
}

/**
 * 身体此刻跑的是不是「撕布条 / 包扎」这条自救线。
 * 先看 control.intent（kind / stance / params.skill），再看 state.currentActions：
 * make_bandage 内部要搬运衣物、再走菜单 ISInventoryPaneContextMenu.OnNewCraft（撕开衣服），
 * 这几个词都算它在干活。
 */
function selfRescueRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const text = String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "");
    if (SELF_RESCUE_SKILL_HINT.test(text)) return true;
  }
  for (const entry of lib.asList(((raw || {}).state || {}).currentActions)) {
    if (entry && SELF_RESCUE_SKILL_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/** 自救动作：拿一件可撕衣物、撕成布条、再包上（参数是现场验证过的那一组）。 */
function selfRescueAction() {
  return {
    name: "run_skill",
    params: {
      skill: "make_bandage",
      params: { maxDist: SELF_RESCUE_MAX_DIST, maxTakes: SELF_RESCUE_MAX_TAKES }
    }
  };
}

/** 这一轮自救结束（伤口包好了 / 有敷料了 / 卡死了）：把计时清干净。 */
function clearSelfRescue(mem) {
  remember(mem, "selfRescueAt", null);
  remember(mem, "selfRescueSince", null);
}

/**
 * 流血自救闸门（第 17 代）。位置：濒死逃生（0）之后，其它所有闸门之前。
 *
 * 第 8 代的 death spiral：颈部与上臂咬伤，血量 94.4% → 0.4%，每 20 秒掉 6.3%，
 * 摘要全程「无敷料(撕不出布)」；make_bandage 明明可用（maxDist 5、tries 5），
 * 可整段 8 分钟没有任何槽位调用过它 —— 因为每个槽位都在等「身上有现成绷带」。
 * 这条闸门就是那个「谁来触发」。
 *
 * 返回 null 表示「这一帧不归我管」（继续往下走正常逻辑）；
 * 返回动作对象表示「这一帧由我说话」，step 会立刻早退，
 * 所以 guard 后面那些分支在这一帧根本不会跑 —— 这就是「不被其它闸门顶掉」。
 *
 * 让路条件只有两个：
 *   · 真实威胁 ≤ 1.5 格 **且** 血量 ≤ 15（先跑路）；
 *   · 真实威胁已经进了 4 格（技能自己要求 4 格内无僵尸，派出去只会空转）。
 */
function selfRescueGate(view, raw, mem, nearest, health) {
  if (!bleedingUnbandagedNow(view, raw)) {
    clearSelfRescue(mem);
    return null;
  }
  // 有现成敷料 / 附近容器里有绷带：交给正常的分支（bandage / find_dressing）去处理。
  if (directDressingNow(view, raw) || containerDressingNow(raw)) {
    clearSelfRescue(mem);
    return null;
  }

  const state = (raw || {}).state || {};
  if (state.playerDead === true || state.isAsleep === true) return null;

  // 唯一允许先跑路的局面：真威胁 ≤ 1.5 格且血 ≤ 15。
  if (Number.isFinite(nearest) && nearest <= SELF_RESCUE_FLEE_RANGE
    && health !== null && health <= SELF_RESCUE_FLEE_HEALTH) {
    return null;
  }

  const clock = clockNow(raw);
  const since = recall(mem, "selfRescueSince");

  // 一、自救正在跑：这一帧只让路，绝不发第二个动作。
  if (selfRescueRunning(raw)) {
    if (since === null) remember(mem, "selfRescueSince", clock > 0 ? clock : null);
    if (clock > 0 && since !== null && since > 0 && clock - since > SELF_RESCUE_STUCK_MS) {
      // 卡死保护：同一条自救挂了 15 秒还没把伤口包上，说明它自己卡住了，
      // 不能再为它把整个 guard 静音。清掉这一轮记忆，下一帧重新决断。
      clearSelfRescue(mem);
      return { interrupt: false, action: null, reason: "bleed_self_rescue_stuck" };
    }
    return { interrupt: false, action: null, reason: "bleed_self_rescue_running" };
  }

  // 二、整段自救持续时间也有上限：超了就重新起算，决不允许永久静音。
  if (clock > 0 && since !== null && since > 0 && clock - since > SELF_RESCUE_STUCK_MS) {
    clearSelfRescue(mem);
  }

  // 三、真实威胁已经进到 4 格：make_bandage 自己就会放弃（它要求 4 格内无僵尸），
  //    这一帧让给下面的贴身逃跑 / 搜索作废分支，别拿一条注定空转的令占着身体。
  if (Number.isFinite(nearest) && nearest <= SELF_RESCUE_ABORT_RANGE) return null;

  // 四、手上正有一条搬运 / 挥砍在落地：这一帧只让路，等它完了立刻接手。
  if (bodyActionInFlight(raw) || meleeInFlight(raw)) {
    return { interrupt: false, action: null, reason: "bleed_self_rescue_waiting_body" };
  }

  // 五、耐力见底时不派要走路的活（第 11 代的债）：那不是救人，是让人走两步就趴下。
  const endurance = enduranceOf(view, raw);
  if (endurance !== null && endurance < MIN_ENDURANCE) {
    return { interrupt: false, action: null, reason: "bleed_self_rescue_exhausted" };
  }

  // 六、重派间隔：绝不 4Hz 重下同一条自救令。
  const lastAt = recall(mem, "selfRescueAt");
  if (clock > 0 && lastAt !== null && lastAt > 0 && clock - lastAt < SELF_RESCUE_RETRY_MS) {
    return { interrupt: false, action: null, reason: "bleed_self_rescue_cooldown" };
  }

  remember(mem, "selfRescueAt", clock > 0 ? clock : null);
  if (recall(mem, "selfRescueSince") === null) remember(mem, "selfRescueSince", clock > 0 ? clock : null);

  const bodyFree = !hasIntent(raw) && !busyDoing(raw);
  return {
    interrupt: !bodyFree,
    reason: "bleed_self_rescue_make_bandage",
    action: selfRescueAction()
  };
}

/* ── 低血撤离硬闸门（第 17 代）──────────────────────────────────── */

/**
 * 是不是「血见底 + 还在流血」。
 * 这时任何一个收集 / 搜刮 / 开门 / 握武器的动作都是在流血上做文章：
 * 第 8 代就是一边每 20 秒掉 6.3% 血，一边还在僵尸堆里来回找楼（距离 1.3 ~ 9 米反复跳）。
 */
function lowBloodCrisis(view, raw) {
  const health = healthStrict(view, raw);
  if (health === null || !(health <= LOW_BLOOD_HEALTH)) return false;
  return bleedingUnbandagedNow(view, raw);
}

/** 这条动作是不是低血时被一律拦掉的那一类。 */
function lowBloodForbidden(action) {
  if (!action || typeof action !== "object") return false;
  const name = String(action.name || "");
  const params = (action.params && typeof action.params === "object") ? action.params : {};
  const skill = String(params.skill || "");
  if (name === "run_skill" && FORAGE_SKILL_BLOCK.test(skill)) return true;
  if (FORAGE_SKILL_BLOCK.test(name)) return true;
  return LOW_BLOOD_ACTION_BLOCK.test(name);
}

/**
 * 拦掉之后换成什么。只可能是三样：
 *   · lib.flee 的 nav_goto 撤离（真有威胁时）；
 *   · make_bandage（没有敷料、只能撕布条时）；
 *   · null（都不适用就干脆闭嘴，绝不硬塞一个空转的动作）。
 * 刻意把 bandage 与 find_dressing 留在允许范围里：前者是原子救命动作，
 * 后者是「绷带就在几格外的箱子里」时唯一正确的路。
 */
function lowBloodReplace(view, raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") {
    const flee = shared.action(raw);
    if (flee) return flee;
  }
  if (!directDressingNow(view, raw) && !containerDressingNow(raw)) return selfRescueAction();
  return null;
}

/**
 * 低血撤离硬闸门：对所有出口动作的统一过滤（step 的最后一层）。
 * 血 ≤ 40 且还有没包的流血伤口时，house_raid / sweep_area / scavenge_run /
 * loot_matching / arm_up / enter_and_loot 以及 door_toggle / equip_weapon /
 * transfer_item 一律不许下发；换成撤离或撕布条，都没有就闭嘴。
 */
function lowBloodGate(result, view, raw) {
  if (!result || typeof result !== "object") return result;
  const action = result.action;
  if (!action) return result;
  if (!lowBloodCrisis(view, raw)) return result;
  if (!lowBloodForbidden(action)) return result;

  const replacement = lowBloodReplace(view, raw);
  if (!replacement) {
    return { interrupt: false, action: null, reason: "low_blood_no_chores" };
  }
  return {
    interrupt: result.interrupt === true,
    reason: "low_blood_escape_only",
    action: replacement
  };
}

/**
 * 撤离到底还走不走得成。优先 lib.flee.escapeStalled；
 * 取不到时用同口径的本地副本（窗口增量 + 累计值 + 顶掉类 lastRelease）。
 */
function stalledNow(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.escapeStalled === "function") {
    const value = shared.escapeStalled(raw);
    if (value && typeof value === "object") return value;
  }
  const control = (raw || {}).control || {};
  const meter = control.navGuard || {};
  const total = Number(meter.interrupts);
  const release = control.lastRelease || {};
  const reason = String(release.reason || "").toLowerCase();
  const hot = reason !== "" && !/arriv|reach|ok|done|complet/.test(reason)
    && /nav|block|fail|stuck|unreach|timeout|interrupt|preempt|reject/.test(reason);
  const chronic = Number.isFinite(total) && total >= 60;
  return { stalled: chronic || hot, gain: 0, worst: 0, chronic: chronic, hot: hot, interrupts: Number.isFinite(total) ? total : null };
}

function pinnedNow(view, raw) {
  if (view && view.signals && typeof view.signals.pinned === "boolean") return view.signals.pinned;
  const shared = lib.flee;
  if (shared && typeof shared.pinned === "function") return shared.pinned(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  for (const zombie of zombies) {
    if (!zombie) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < 1.5
      && (zombie.targetsPlayer === true || (zombie.sameBuilding === true && zombie.sameRoom === true))) {
      return true;
    }
  }
  return false;
}

/** 这条 release 理由是不是真的「没走到」：到达、抵达、完成都不算（本地兜底副本）。 */
function looksLikeFailure(reason) {
  const text = String(reason || "").toLowerCase();
  if (text === "") return false;
  if (/arriv|reach|ok|done|complet/.test(text)) return false;
  return /fail|block|unreach|stuck|no_path|nopath|timeout|interrupt/.test(text);
}

/**
 * 上一次撤离是被导航层驳回的吗？（nav_failed / blocked_by_zombies / interrupted …）
 * nav_arrived 是成功，绝不能再被当成撞墙。
 */
function recentlyRejected(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.navFailure === "function") {
    return shared.navFailure(raw, REJECT_WINDOW_MS);
  }
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  if (!looksLikeFailure(release.reason)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= REJECT_WINDOW_MS;
}

/** 跑不动时换脱身姿态：贴着僵尸硬挤是挤不出去的。 */
function peelAction() {
  return { name: "combat_stance", params: { stance: "peel_retreat" } };
}

function bleedingWounds(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.filter((wound) => wound.bleeding && !wound.bandaged);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/** 身体是不是正忙着手上的活。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  return status !== "" && status !== "idle";
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

/**
 * 耐力。感知层投影优先，取不到就退回原始 state.endurance。
 * 拿不到数值时返回 null —— 缺数据不能当成「没体力」，否则会把人永久钉在原地。
 */
function enduranceOf(view, raw) {
  const fromView = Number(vitalsOf(view).endurance);
  if (Number.isFinite(fromView)) return fromView;
  const fromState = Number(((raw || {}).state || {}).endurance);
  return Number.isFinite(fromState) ? fromState : null;
}

/**
 * 赤脚 + 脚上有伤。优先读感知层的 signals.vitals（唯一口径），
 * 取不到就直接读原始 state：shoesCondition 为 null（或 0）算赤脚，
 * Foot_L / Foot_R 上 scratched / cut / bitten / woundInfected 任一为真算脚伤。
 * 字段整个缺失时不猜——宁可这一帧不动这条规则，也不要凭空把人降成慢走。
 */
function feetNow(view, raw) {
  const vitals = vitalsOf(view);
  if (typeof vitals.barefoot === "boolean" && typeof vitals.feetWound === "boolean") {
    return { barefoot: vitals.barefoot, feetWound: vitals.feetWound };
  }
  const state = (raw || {}).state || {};
  const condition = state.shoesCondition;
  let barefoot = false;
  if (condition === null) {
    barefoot = true;
  } else if (condition !== undefined) {
    const value = Number(condition);
    if (Number.isFinite(value) && value <= 0) barefoot = true;
  }
  let feetWound = false;
  for (const injury of lib.asList(state.injuries)) {
    if (!injury) continue;
    if (!FOOT_PART_HINT.test(String(injury.part || ""))) continue;
    for (const flag of FOOT_WOUND_FLAGS) {
      if (injury[flag] === true) {
        feetWound = true;
        break;
      }
    }
    if (feetWound) break;
  }
  return { barefoot: barefoot, feetWound: feetWound };
}

/**
 * 赤脚走过的格数（累计）。count 为 false 时只更新坐标、不加里程：
 * 逃跑那几步不算磨脚——保命优先，回头再补歇。
 * 换楼层（z 变了）不算走路：楼梯不是磨脚的那一段。
 */
function footTravelNow(mem, raw, count) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  const z = Number(state.z);
  let travel = recall(mem, "barefootTravel");
  if (travel === null) travel = 0;

  const prevX = footTrace.x;
  const prevY = footTrace.y;
  const prevZ = footTrace.z;
  footTrace.x = Number.isFinite(x) ? x : null;
  footTrace.y = Number.isFinite(y) ? y : null;
  footTrace.z = Number.isFinite(z) ? z : null;

  if (!count) return travel;
  if (prevX === null || prevY === null || !Number.isFinite(x) || !Number.isFinite(y)) return travel;
  if (prevZ !== null && Number.isFinite(z) && prevZ !== z) return travel;

  const dx = x - prevX;
  const dy = y - prevY;
  const step = Math.sqrt(dx * dx + dy * dy);
  if (!(step > BAREFOOT_MOVE_STEP_MIN)) return travel;

  travel += Math.min(step, BAREFOOT_MAX_STEP);
  remember(mem, "barefootTravel", travel);
  return travel;
}

/** 正在歇脚吗。没有 tick 就量不出时间：宁可放过这一帧，也不能把人永久钉在原地。 */
function barefootResting(mem, clock) {
  const until = recall(mem, "barefootRestUntil");
  if (until === null || !(until > 0)) return false;
  if (!(clock > 0)) {
    remember(mem, "barefootRestUntil", null);
    return false;
  }
  return clock < until;
}

/** 站定歇脚：里程清零，5 秒后重新起步。 */
function startBarefootRest(mem, clock) {
  remember(mem, "barefootRestUntil", clock > 0 ? clock + BAREFOOT_REST_MS : null);
  remember(mem, "barefootTravel", 0);
  return true;
}

/**
 * 把一条移动动作降成慢走：nav_* 与 run_skill 的 run 强制为 false。
 * 只改参数、不改动作名——第 4/6 代的原地打转就是「换了一道令」造成的，
 * 这里绝不允许出现第二个意图。
 */
function slowDownAction(action) {
  if (!action || typeof action !== "object") return action;
  const name = String(action.name || "");
  const isNav = /^nav_/.test(name);
  const isSkill = name === "run_skill";
  if (!isNav && !isSkill) return action;
  const params = action.params;
  if (!params || typeof params !== "object") return action;

  const inner = params.params;
  const innerRuns = inner && typeof inner === "object" && inner.run === true;
  if (params.run !== true && !innerRuns) return action;

  const next = Object.assign({}, params, { run: false });
  if (innerRuns) next.params = Object.assign({}, inner, { run: false });
  return { name: name, params: next };
}

/**
 * 伤口到底还在不在掉血。引擎的 bleeding 标记在不再渗血之后还会留一阵，
 * 所以这里只认两件事：
 *   · 存在 bleedingTime > 0 的伤口（还在流）；
 *   · 最近 HEALTH_DROP_WINDOW_MS 内 bodyHealth 有下降（还在失血）。
 */
function woundLosingBlood(view, raw) {
  const wounds = (view && view.signals && view.signals.wounds);
  if (Array.isArray(wounds) && wounds.length > 0) {
    for (const wound of wounds) {
      const time = Number(wound && wound.bleedingTime);
      if (Number.isFinite(time) && time > 0) return true;
    }
    return false;
  }
  const injuries = lib.asList(((raw || {}).state || {}).injuries);
  for (const wound of injuries) {
    const time = Number(wound && wound.bleedingTime);
    if (Number.isFinite(time) && time > 0) return true;
  }
  return false;
}

/** 最近 10 秒内血量有没有真的下降（回升、持平都不算）。 */
function healthDropping(mem, clock, health) {
  if (!Number.isFinite(health)) return false;
  let peak = -Infinity;
  for (const sample of healthSamples) {
    if (clock > 0 && sample.at > 0 && clock - sample.at > HEALTH_DROP_WINDOW_MS) continue;
    if (sample.value > peak) peak = sample.value;
  }
  if (Number.isFinite(peak) && peak - health >= HEALTH_DROP_EPS) return true;
  // 没有 tick 的时候退化成「和上一帧比」：宁可多开一次窗口，也不要错过真在流血的人。
  const previous = recall(mem, "healthPrev");
  if (previous !== null && previous - health >= HEALTH_DROP_EPS) return true;
  return false;
}

/** 记一帧血量，供下一帧判断「还在不在掉血」。 */
function noteHealth(mem, clock, health) {
  if (!Number.isFinite(health)) return;
  if (clock > 0) {
    healthSamples.push({ at: clock, value: health });
    while (healthSamples.length > 0 && clock - healthSamples[0].at > HEALTH_HISTORY_MS) {
      healthSamples.shift();
    }
    if (healthSamples.length > MAX_HEALTH_SAMPLES) {
      healthSamples.splice(0, healthSamples.length - MAX_HEALTH_SAMPLES);
    }
  }
  remember(mem, "healthPrev", health);
}

function supplyOf(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  let food = false;
  let drink = false;
  let dressing = false;
  for (const item of items) {
    if (item.equipped === true) continue;
    const foodData = item.food;
    if (foodData && foodData.rotten !== true && foodData.burnt !== true) food = true;
    const fluid = item.fluid;
    if (fluid && Number(fluid.amount) > 0) drink = true;
    const medical = item.medical;
    if (medical && medical.canBandage === true) dressing = true;
  }
  return { food: food, drink: drink, dressing: dressing };
}

/**
 * 身上有没有能直接用来包扎的东西。
 * 优先用感知层的统一投影（signals.supply，名字特征也算），取不到时才退回本地判断。
 */
function dressingAvailable(view, raw) {
  const supply = view && view.signals && view.signals.supply;
  if (supply && typeof supply.dressing === "number") return supply.dressing > 0;
  return supplyOf(raw).dressing;
}

/** 有几件能撕成布条的衣物（find_dressing / make_bandage 的次优路径）。 */
function clothAvailable(view) {
  const supply = view && view.signals && view.signals.supply;
  if (supply && typeof supply.cloth === "number") return supply.cloth > 0;
  return false;
}

/** 本地兜底：这件东西算不算「能拿到的一份布」（现成敷料或可撕衣物）。 */
function localClothPiece(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return CLOTH_DRESSING_HINT.test(text);
}

/**
 * 本地兜底的敷料来源清点：背包全算，容器只算 CLOTH_SOURCE_RADIUS 以内。
 * 与 lib.dressing.clothSourceCount 同口径，只为「lib 还没注册」这一种情形存在。
 */
function localClothSource(raw) {
  let count = 0;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (localClothPiece(item)) count += 1;
  }
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > CLOTH_SOURCE_RADIUS) continue;
    for (const item of lib.asList(box.items)) {
      if (localClothPiece(item)) count += 1;
    }
  }
  return count;
}

/**
 * 现场还能弄到几份布：背包里的可撕衣物 + 附近容器里的可撕衣物 / 绷带 / 纱布。
 * 0 就是「这人根本撕不出布」——任何找布、撕布的派发都注定空转。
 */
function clothSourceNow(view, raw) {
  const supply = view && view.signals && view.signals.supply;
  if (supply && typeof supply.clothSource === "number" && Number.isFinite(supply.clothSource)) {
    return Math.max(0, Math.round(supply.clothSource));
  }
  const shared = lib.dressing;
  if (shared && typeof shared.clothSourceCount === "function") {
    const value = Number(shared.clothSourceCount(raw));
    if (Number.isFinite(value)) return Math.max(0, Math.round(value));
  }
  return localClothSource(raw);
}

/** 到底有没有可能弄到敷料（现成的，或者现场还有一份布可撕可捡）。 */
function obtainableNow(view, raw) {
  if (dressingAvailable(view, raw)) return true;
  const shared = lib.dressing;
  if (shared && typeof shared.canObtainDressing === "function") {
    if (shared.canObtainDressing(raw) === true) return true;
  }
  return clothSourceNow(view, raw) > 0;
}

/** 已经包上、但快要失效的绷带。 */
function fadingBandage(raw) {
  const state = (raw || {}).state || {};
  const wounds = Array.isArray(state.injuries) ? state.injuries : [];
  for (const wound of wounds) {
    if (wound.bandaged !== true) continue;
    const life = Number(wound.bandageLife);
    if (!Number.isFinite(life)) continue;
    if (life <= 0.9) return wound;
  }
  return null;
}

/**
 * 身边有几件「装着东西、还能翻」的容器。
 * 这是第 6 代最贵的一课：现场 containers.count = 0 时，find_dressing 每一步都注定失败，
 * 派它出去等于把人钉在原地。有没有容器，决定该走哪条路。
 */
function stockedContainers(raw, radius) {
  const box = (raw && raw.containers) || {};
  const list = lib.asList(box.containers);
  let count = 0;
  for (const container of list) {
    if (!container) continue;
    const distance = Number(container.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (lib.asList(container.items).length > 0) count += 1;
  }
  return count;
}

/** 找敷料：先包里找、再翻附近容器、最后兜一圈。 */
function searchDressingAction() {
  return {
    name: "run_skill",
    params: {
      skill: "find_dressing",
      params: { maxDist: 6, maxSweep: 8, preferCloth: true }
    }
  };
}

/** 撕衣服做布条：唯一不依赖容器的补给路线。 */
function makeBandageAction() {
  return {
    name: "run_skill",
    params: {
      skill: "make_bandage",
      params: { maxDist: 6, maxTakes: 3, tries: 5 }
    }
  };
}

/** 进屋搜刮：真正能走到有布的地方的路线（门 / 窗 → 室内容器 → 医疗优先）。 */
function houseRaidAction() {
  return {
    name: "run_skill",
    params: {
      skill: "house_raid",
      params: { maxDist: 24 }
    }
  };
}

/**
 * 流血且没有敷料时，这一帧该派哪条补给路线。
 * 判据是**现场有没有布**，不是「上次派过什么」：
 *   · 有敷料 → 直接包；
 *   · 现场一份布都弄不到 → 返回 null（调用方据此进冷却，不许空转）；
 *   · 有可撕衣物 → 撕了再包；
 *   · 身边有装着东西的容器 → 翻箱（find_dressing），每三轮换一次进屋搜刮。
 */
function nextTreatAction(view, raw, attempts) {
  if (dressingAvailable(view, raw)) {
    return { name: "bandage", params: { emergency: true } };
  }
  if (!obtainableNow(view, raw)) return null;
  if (clothAvailable(view)) return makeBandageAction();
  const round = Number.isFinite(Number(attempts)) ? Number(attempts) : 0;
  const stocked = stockedContainers(raw, CONTAINER_RADIUS);
  if (stocked > 0) {
    if (round > 0 && round % 3 === 2) return houseRaidAction();
    return searchDressingAction();
  }
  if (round > 0 && round % 3 === 2) return houseRaidAction();
  return makeBandageAction();
}

/** 粘性处理窗口还有效吗。 */
function treatHoldActive(mem, clock) {
  const until = recall(mem, "treatHoldUntil");
  if (until === null) return false;
  if (!(clock > 0)) return true;
  return clock < until;
}

/** 开一个粘性窗口：从这一刻起 STICKY_TREAT_MS 之内不撤离。 */
function grantTreatHold(mem, clock) {
  const until = clock > 0 ? clock + STICKY_TREAT_MS : null;
  remember(mem, "treatHoldUntil", until);
  const count = recall(mem, "treatHoldCount");
  remember(mem, "treatHoldCount", (Number.isFinite(count) ? count : 0) + 1);
  // 新一轮窗口：允许立刻下发一次处理令，派发计数从零开始。
  remember(mem, "treatRetryAt", null);
  remember(mem, "treatDispatchCount", 0);
  return until;
}

function clearTreatHold(mem) {
  remember(mem, "treatHoldUntil", null);
  remember(mem, "treatHoldCount", 0);
  remember(mem, "treatRetryAt", null);
  remember(mem, "treatDispatchCount", 0);
}

/** 限流状态：这一帧是不是还在「不许重派」的窗口里。 */
function coolingNow(mem, clock, key) {
  const at = recall(mem, key);
  if (at === null) return false;
  if (!(clock > 0)) return true;
  return clock < at;
}

/**
 * 进冷却：这么久之内这条线只许返回 { interrupt:false, action:null }。
 * 第 6 代的死法就是「派不出去的活还在派」——冷却不是放弃，是别再自己顶自己。
 */
function startCooldown(mem, clock, why) {
  remember(mem, "searchCooldownUntil", clock > 0 ? clock + SEARCH_COOLDOWN_MS : null);
  remember(mem, "searchFail", 0);
  remember(mem, "treatDispatchCount", 0);
  remember(mem, "treatRetryAt", null);
  cooldownReason = String(why || "");
  return true;
}

/** 把这条线的记忆清干净（伤口处理好了 / 敷料到手了）。 */
function clearSearchMemory(mem) {
  remember(mem, "dressingBleedSince", null);
  remember(mem, "dressingAttempts", null);
  remember(mem, "searchFail", 0);
  remember(mem, "searchCooldownUntil", null);
  remember(mem, "treatDispatchCount", 0);
  cooldownReason = "";
}

/**
 * 「流着血、身上又一件敷料都没有」这个状态已经持续多久（毫秒）。
 * 第一次看到就从现在起算，返回 0。
 */
function dressingBleedFor(mem, now) {
  const since = recall(mem, "dressingBleedSince");
  if (since === null) {
    remember(mem, "dressingBleedSince", now);
    return 0;
  }
  if (!(now > 0) || !(since > 0)) return 0;
  return Math.max(0, now - since);
}

/**
 * 派一次补给动作，并记账：
 *   · dressingSearchAt / dressingAttempts —— 下一次该走哪条路、什么时候允许再派；
 *   · treatDispatchCount —— 本轮粘性窗口里已经下发了几次（≥2 次就该怀疑这条路）；
 *   · searchFail / searchCooldownUntil —— 连续派了几次还没止血。
 * 返回 null 表示「这一帧不许派」：调用方必须闭嘴，不许发 run_skill、不许抢身体。
 * 记账两边都写，热加载丢了最多多试一次。
 */
function treatDispatch(mem, clock, view, raw, bodyFree, losingByHealth) {
  const attempts = recall(mem, "dressingAttempts");
  const round = Number.isFinite(attempts) ? attempts : 0;
  const obtainable = obtainableNow(view, raw);
  const action = obtainable ? nextTreatAction(view, raw, round) : null;

  if (action === null) {
    // 物理上撕不出布 / 没有一条能翻出布的路：派出去只会空转，直接进冷却。
    startCooldown(mem, clock, obtainable ? "no_route" : "no_cloth_source");
    return null;
  }

  remember(mem, "dressingSearchAt", clock);
  remember(mem, "dressingAttempts", round + 1);

  const dispatchedRaw = recall(mem, "treatDispatchCount");
  const dispatched = (Number.isFinite(dispatchedRaw) ? dispatchedRaw : 0) + 1;
  remember(mem, "treatDispatchCount", dispatched);

  const fails = recall(mem, "searchFail");
  const next = (Number.isFinite(fails) ? fails : 0) + 1;
  remember(mem, "searchFail", next);

  // 本轮窗口里已经下发 ≥2 次，而且（a）最近 10 秒血量还在掉，或（b）现场根本没有布：
  // 这条路走不通，进冷却。第 6 代就是在这里把血从 100% 流到 0 的。
  if (dispatched >= SEARCH_FAIL_LIMIT && (losingByHealth || !obtainable || !hasClothSources(view, raw))) {
    startCooldown(mem, clock, losingByHealth ? "health_still_dropping" : "no_cloth_source");
  } else if (next >= SEARCH_FAIL_LIMIT && losingByHealth) {
    startCooldown(mem, clock, "health_still_dropping");
  }

  return {
    interrupt: !bodyFree,
    reason: dressingAvailable(view, raw)
      ? "hold_bandage_wound"
      : (bodyFree ? "bleeding_search_dressing" : "bleeding_search_dressing_urgent"),
    action: action
  };
}

/** 现场到底有没有布（容器里的也算）。这就是条件 (b)。 */
function hasClothSources(view, raw) {
  if (dressingAvailable(view, raw)) return true;
  return clothSourceNow(view, raw) > 0;
}

/**
 * 最近一次敷料派发是不是还在有效期内（条件 (b)）。
 * 没有可信时钟就一律判否：判不出来的东西不许拿来抢身体。
 */
function dressingSearchFresh(searchAt, clock) {
  if (searchAt === null || !(searchAt > 0)) return false;
  if (!(clock > 0)) return false;
  const age = clock - searchAt;
  if (!(age >= 0)) return false;
  return age <= SEARCH_ESCALATE_MS;
}

/**
 * 护栏主体。按顺序逐条判，第一条给出动作的槽位胜出。
 * 注意 0.05) 那条流血自救一旦开跑就会早退，后面所有分支这一帧都不会执行——
 * 那正是「技能在跑期间不许被其它闸门顶掉」的实现方式。
 */
function stepCore(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const pinned = pinnedNow(view, raw);
  const melee = meleeNow(raw);
  const bleeding = bleedingWounds(view);
  const vitals = vitalsOf(view);
  const health = Number(vitals.health);
  const rejected = recentlyRejected(raw);
  const rawTick = Number((raw || {}).tick);
  const clock = Number.isFinite(rawTick) ? rawTick : 0;
  const busy = busyDoing(raw);
  const intent = hasIntent(raw);
  const bodyFree = !intent && !busy;

  const endurance = enduranceOf(view, raw);
  const exhausted = endurance !== null && endurance < MIN_ENDURANCE;

  // 先把「还在不在掉血」判出来，再记本帧样本（自己不能算进自己的历史）。
  const losingByHealth = healthDropping(mem, clock, health);
  noteHealth(mem, clock, health);

  // 赤脚磨伤：先判状态，再记里程。危险时不记里程——逃跑那几步不算磨脚，
  // 但也绝不因为「要护脚」而拒绝逃跑。
  const feet = feetNow(view, raw);
  const soreFeet = feet.barefoot === true && feet.feetWound === true;
  const inDanger = pinned || melee || nearest < 2.5;
  if (!soreFeet || inDanger) remember(mem, "barefootRestUntil", null);
  const barefootTravel = footTravelNow(mem, raw, soreFeet && !inDanger);
  // 赤脚有伤时，所有移动动作只改参数（run:false），绝不换动作。
  const pace = (action) => (soreFeet ? slowDownAction(action) : action);

  // 0) 唯一允许「抢回身体去逃跑」的情形：僵尸真的够得到，且血已经掉到要命的程度。
  //    这是粘性窗口、nav 保护线、落地保护线的唯一例外——此时处理伤口已经没有意义了。
  if (melee && Number.isFinite(health) && health <= ESCAPE_OVERRIDE_HEALTH) {
    clearTreatHold(mem);
    return {
      interrupt: true,
      reason: "critical_melee_escape",
      action: pace(rejected ? peelAction() : fleeAction(raw))
    };
  }

  // 0.05) 流血自救（第 17 代）：身上流着血、又没有一件能直接包的敷料时，
  //       必须有人真的去撕一件衣服。第 8 代整整 8 分钟的 death spiral 里，
  //       全仓没有一个槽位调用过 make_bandage —— 因为每个槽位都在等「有敷料」。
  //       这条闸门仅次于濒死逃生，而且一旦开跑就替它挡住整段 guard（早退）；
  //       唯一让路条件是「真威胁 ≤ 1.5 格 且 血 ≤ 15」，那时先跑路。
  const selfRescue = selfRescueGate(view, raw, mem, nearest, healthStrict(view, raw));
  if (selfRescue) return selfRescue;

  // 0.1) 近战保护（第 16 代）：引擎自己已经挥下去的那一刀，这一帧谁也不许喊逃。
  //      第 7 代铁证：满耐久单手斧在手上 60 分钟、击杀 0；僵尸在 0.54~6.85 米之间
  //      反复摆动 15 分钟却始终不死 —— 那就是「挥到一半被拉走」的签名。
  //      落地保护名单只认搬运 / 握武器 / 开门，唯独没认近战；这里补上：
  //      currentActions 或 recentActions 最近 2 条里出现 zombie_at_arm / ISMeleeAction /
  //      ISAttackAction / critical_melee_escape 且 outcome 未结束 → 本帧只返回空动作，
  //      绝不发任何 nav_* 或 combat_stance。唯一例外：血 ≤ 15 且被 ≥2 只僵尸围在 2.5 格内。
  if (meleeGate(view, raw)) {
    return { interrupt: false, action: null, reason: "melee_action_in_flight" };
  }

  // 0.2) 手上正有一条「搬东西 / 握武器」在落地：除了上面那条濒死贴身逃生，
  //      任何分支都不许 interrupt。第 15 代的现场就是这里丢的：
  //      两次 transfer_item 桥都回 accepted:true、queued ISInventoryTransferAction，
  //      却被每 4Hz 的 dressing_search_abort 顶掉，背包永远只有身份证和钥匙圈，
  //      人空手站在有斧头的货架 2 米处被咬到 50%。空手站在武器旁边是最没有意义的死法。
  if (bodyActionLanding(mem, clock, raw)) {
    return { interrupt: false, action: null, reason: "body_action_landing" };
  }

  // 0.5) 身体正在跑一条 nav_* 意图：除了 pinned / meleeReachable，任何分支都不许顶掉它。
  //      第 6 代就是每 4 秒把自己派的 find_dressing 和长途 nav 互相顶掉，
  //      血从 100% 流到 0，一步没走出去。走路的时候就让它走完。
  if (navIntentRunning(raw) && !pinned && !melee) {
    return { interrupt: false, action: null, reason: "nav_in_flight" };
  }

  // 撤离还走不走得成？走不成的撤离令不是逃跑，是原地打转。
  const stalled = stalledNow(raw);
  const lowHealth = Number.isFinite(health) && health <= CRITICAL_HEALTH;
  const cooling = coolingNow(mem, clock, "searchCooldownUntil");

  // 伤口是真的还在掉血吗？bleeding 标记不算数。
  const losingBlood = woundLosingBlood(view, raw) || losingByHealth;
  const treatWorthy = bleeding.length > 0 && losingBlood;

  // 撤离死锁：血量见底 + 伤口真的在掉血 + 撤离连续失败 → 放弃撤离，先处理伤口。
  // 冷却期内不再开新窗口：那条线已经证明走不通了。
  if (!cooling && !treatHoldActive(mem, clock) && lowHealth && treatWorthy && stalled.stalled) {
    grantTreatHold(mem, clock);
  }

  // ── 粘性处理窗口 ──────────────────────────────────────────
  // 窗口内 guard 绝不下发撤离令，也绝不把自己的处理令顶掉。
  if (treatHoldActive(mem, clock)) {
    if (!treatWorthy) {
      // 伤口不再流血（或已经处理干净）：窗口使命完成，当帧就让路，回到正常秩序。
      clearTreatHold(mem);
    } else {
      // 冷却期：只返回空动作。绝不抢身体、绝不发 run_skill。
      // （唯一例外：手上真有敷料，包扎是不用走路的原子动作，别让绷带攥在手里流血。）
      if (cooling) {
        if (dressingAvailable(view, raw) && !busy && nearest > TREAT_RANGE) {
          return {
            interrupt: false,
            reason: "treat_hold_cooling_bandage",
            action: { name: "bandage", params: { emergency: true } }
          };
        }
        return { interrupt: false, action: null, reason: "treat_hold_cooling" };
      }
      // 手上的活还没干完就绝不下新令——包扎、撕衣服都在这条线上被顶掉过。
      if (!bodyFree) {
        return { interrupt: false, action: null, reason: "treat_hold_waiting" };
      }
      // 耐力见底时派出去找敷料，人走出去第一步就废：原地等体力回来。
      if (exhausted) {
        return { interrupt: false, action: null, reason: "treat_hold_exhausted" };
      }
      const retryAt = recall(mem, "treatRetryAt");
      if (retryAt !== null && clock > 0 && clock - retryAt < TREAT_RETRY_MS) {
        return { interrupt: false, action: null, reason: "treat_hold_cooldown" };
      }
      remember(mem, "treatRetryAt", clock);
      const dispatchedNow = treatDispatch(mem, clock, view, raw, bodyFree, losingByHealth);
      if (dispatchedNow === null) {
        return { interrupt: false, action: null, reason: "treat_hold_search_cooling" };
      }
      return Object.assign({}, dispatchedNow, { action: pace(dispatchedNow.action) });
    }
  }

  // 1) 贴身就是最高优先级。
  if (pinned || nearest < 2.5) {
    return {
      interrupt: true,
      reason: pinned ? "zombie_at_arm" : "zombie_closing",
      action: pace(rejected ? peelAction() : fleeAction(raw))
    };
  }

  // 2) 血见底时，跑比什么都重要 —— 前提是这条撤离令真的能落地。
  if (lowHealth && nearest < 12) {
    return {
      interrupt: true,
      reason: "low_health_escape",
      action: pace(rejected ? peelAction() : fleeAction(raw))
    };
  }

  // ── 2.5) 赤脚磨伤：优先级仅次于濒死（上面 0 / 1 / 2 之后，处理伤口与吃喝之前）──
  // 第 7 代：shoesCondition 全程 null，Foot_L / Foot_R 一路 scratched + woundInfected，
  // Foot_R 疼痛 20.36、局部 health 0，人还在 run:true —— 每跑一步都在加深伤口和感染。
  // 一、赤脚有伤时，任何 nav_* / run_skill 的 run 都被 pace() 强制成 false（慢走）；
  // 二、连续赤脚移动累计超过 BAREFOOT_REST_DIST 格，就站定歇 BAREFOOT_REST_MS，
  //     里程清零再继续；
  // 三、绝不顶掉正在跑的 nav_* 意图（上面 0.5 已经让过路），否则又是第 4/6 代的原地打转。
  if (soreFeet) {
    if (barefootResting(mem, clock)) {
      // 歇脚期间不走任何路；顺手包扎是唯一例外——反正站着不动，正好处理伤口。
      if (bleeding.length > 0 && dressingAvailable(view, raw) && !busy && nearest > TREAT_RANGE) {
        return {
          interrupt: false,
          reason: "barefoot_rest_bandage",
          action: { name: "bandage", params: { emergency: true } }
        };
      }
      return { interrupt: false, action: null, reason: "barefoot_feet_resting" };
    }
    if (barefootTravel >= BAREFOOT_REST_DIST) {
      startBarefootRest(mem, clock);
      return { interrupt: true, reason: "barefoot_feet_rest", action: null };
    }
  }

  const supply = supplyOf(raw);
  const dressed = dressingAvailable(view, raw);

  const searchAt = recall(mem, "dressingSearchAt");

  // 3) 正在找敷料、真实威胁却进了 4 米：这条搜索当场作废，先跑。
  //    第 15 代的死因：这条以前只判 `bleeding.length > 0 && nearest <= ABORT_RANGE`，
  //    完全没检查是否真有一条敷料搜索在跑。街区里「有流血 + 4 米内有僵尸」恒真，
  //    于是每 4Hz 抢身体下发 fleeAction，把正在执行的 transfer_item / equip_weapon /
  //    nav_approach / run_skill 全部顶掉：桥明明 accepted:true，可背包永远只有身份证和钥匙圈，
  //    人空手站在有斧头的货架 2 米处被咬到 50%。
  //    现在四条同时成立才许触发：
  //      (a) 存在流血伤口；
  //      (b) 最近一次敷料派发距今 ≤ SEARCH_ESCALATE_MS（确实刚派过搜索）；
  //      (c) 身体此刻跑的确实是 find_dressing / make_bandage / house_raid 这类补给技能；
  //      (d) 真实威胁 ≤ ABORT_RANGE。
  //    任一条不成立就跳过这一分支，继续往下走正常逻辑。
  const searchLive = dressingSearchFresh(searchAt, clock);
  if (bleeding.length > 0 && searchLive && supplySkillRunning(raw) && nearest <= ABORT_RANGE) {
    return {
      interrupt: true,
      reason: "dressing_search_abort",
      action: pace(fleeAction(raw))
    };
  }

  // 4) 流血 + 一件敷料都没有 → 必须有一条真正能拿到布的路线在走。
  //    但「物理上撕不出布」不算路线：那种情况下派活就是空转，直接进冷却并闭嘴。
  if (bleeding.length > 0 && !dressed) {
    dressingBleedFor(mem, clock);
    if (cooling) {
      // 冷却期：这条线只返回空动作。绝不抢身体、绝不发 run_skill。
      return { interrupt: false, action: null, reason: "dressing_search_cooling" };
    }
    if (!hasClothSources(view, raw)) {
      // 第 6 代：背包只有身份证和钥匙圈、货架上只有木板钉子、半径 4 格零容器。
      // make_bandage 与 find_dressing 在物理上不可能成功，派出去只是把人钉在原地。
      startCooldown(mem, clock, "no_cloth_source");
      return { interrupt: false, action: null, reason: "dressing_no_cloth_source" };
    }
    const lootCooling = coolingNow(mem, clock, "lootAt");
    const sinceDispatch = searchAt !== null && clock > 0 ? clock - searchAt : Infinity;
    const ready = bodyFree || sinceDispatch >= RETRY_MIN_MS;
    if (!busy && !lootCooling && ready) {
      // 没体力就别派要走路的活：站着回一点体力，比一个走不动的技能有用得多。
      if (exhausted) {
        return { interrupt: false, action: null, reason: "exhausted_hold_for_endurance" };
      }
      const dispatchedNow = treatDispatch(mem, clock, view, raw, bodyFree, losingByHealth);
      if (dispatchedNow === null) {
        return { interrupt: false, action: null, reason: "dressing_search_cooling" };
      }
      return Object.assign({}, dispatchedNow, { action: pace(dispatchedNow.action) });
    }
  } else {
    // 敷料到手、或伤口已经包上不再流血：把这几条记忆清干净。
    clearSearchMemory(mem);
  }

  // 5) 流血 + 真的安全 + 身上有敷料 → 包扎。没有敷料就别下空令。
  if (bleeding.length > 0 && dressed && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 6) 敷料快失效：立刻换。伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && dressed && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 7) 饥渴兜底。
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const quiet = bodyFree && nearest > 6 && !(Number.isFinite(health) && health <= PANIC_HEALTH);
  if (!quiet) return { interrupt: false, action: null };

  const parched = Number.isFinite(thirst) && thirst >= 0.6 && supply.drink;
  const starving = Number.isFinite(hunger) && hunger >= 0.6 && supply.food;

  if (parched || starving) {
    return {
      interrupt: false,
      reason: starving ? "starving_fix_vitals" : "parched_fix_vitals",
      action: {
        name: "run_skill",
        params: {
          skill: "eat_drink",
          params: { hungerThreshold: 0.5, thirstThreshold: 0.5, maxItems: 3 }
        }
      }
    };
  }

  return { interrupt: false, action: null };
}

/**
 * 对外的 step：先跑护栏主体，再过一道低血撤离硬闸门。
 *
 * 硬闸门（第 17 代）放在最后是为了覆盖**所有**出口：主体里任何一个分支
 * 想派 house_raid / sweep_area / scavenge_run / loot_matching / arm_up /
 * enter_and_loot，或者开门 / 握武器 / 搬东西，只要此刻血 ≤ 40 且还有没包的
 * 流血伤口，就一律换成撤离或撕布条。
 * 现场：第 8 代一边每 20 秒掉 6.3% 血，一边还在僵尸堆里来回找楼（距离 1.3~9 米反复跳）。
 */
export function step(view, raw, mem) {
  const result = stepCore(view, raw, mem);
  return lowBloodGate(result, view, raw);
}

export const CONSTANTS = {
  TREAT_RANGE: TREAT_RANGE,
  ABORT_RANGE: ABORT_RANGE,
  CRITICAL_HEALTH: CRITICAL_HEALTH,
  PANIC_HEALTH: PANIC_HEALTH,
  REJECT_WINDOW_MS: REJECT_WINDOW_MS,
  RETRY_MIN_MS: RETRY_MIN_MS,
  SEARCH_ESCALATE_MS: SEARCH_ESCALATE_MS,
  STICKY_TREAT_MS: STICKY_TREAT_MS,
  TREAT_RETRY_MS: TREAT_RETRY_MS,
  ESCAPE_OVERRIDE_HEALTH: ESCAPE_OVERRIDE_HEALTH,
  LANDING_GRACE_MS: LANDING_GRACE_MS,
  MELEE_GRACE_MS: MELEE_GRACE_MS,
  MELEE_ESCAPE_HEALTH: MELEE_ESCAPE_HEALTH,
  SURROUND_RANGE: SURROUND_RANGE,
  SURROUND_MIN: SURROUND_MIN,
  MELEE_RECENT_WINDOW: MELEE_RECENT_WINDOW,
  HEALTH_DROP_WINDOW_MS: HEALTH_DROP_WINDOW_MS,
  HEALTH_DROP_EPS: HEALTH_DROP_EPS,
  MIN_ENDURANCE: MIN_ENDURANCE,
  SEARCH_FAIL_LIMIT: SEARCH_FAIL_LIMIT,
  SEARCH_COOLDOWN_MS: SEARCH_COOLDOWN_MS,
  LOOT_RETRY_MS: LOOT_RETRY_MS,
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  CLOTH_SOURCE_RADIUS: CLOTH_SOURCE_RADIUS,
  BAREFOOT_REST_DIST: BAREFOOT_REST_DIST,
  BAREFOOT_REST_MS: BAREFOOT_REST_MS,
  SELF_RESCUE_RETRY_MS: SELF_RESCUE_RETRY_MS,
  SELF_RESCUE_STUCK_MS: SELF_RESCUE_STUCK_MS,
  SELF_RESCUE_FLEE_RANGE: SELF_RESCUE_FLEE_RANGE,
  SELF_RESCUE_FLEE_HEALTH: SELF_RESCUE_FLEE_HEALTH,
  SELF_RESCUE_ABORT_RANGE: SELF_RESCUE_ABORT_RANGE,
  SELF_RESCUE_MAX_DIST: SELF_RESCUE_MAX_DIST,
  SELF_RESCUE_MAX_TAKES: SELF_RESCUE_MAX_TAKES,
  LOW_BLOOD_HEALTH: LOW_BLOOD_HEALTH
};
