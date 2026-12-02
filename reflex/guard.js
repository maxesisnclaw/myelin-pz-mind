/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 立刻跑，方向/落点/开关全部取自 lib/flee（扁平导出：lib.action）。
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
 * 17) 派补给动作之前必须先问「现场真的还有布可拿」：lib.clothSourceCount(raw, {radius: 12})
 *     与 lib.carriedDressingCount(raw) 都是 0 时，一帧都不许派、不许打断，
 *     只把带数字的原因写进 reason / log（第 17 代）。手里已有现成敷料时，第一个动作就是 bandage。
 *
 * ── 血债记录 ────────────────────────────────────────────────
 * 第 3 代：贴身 8 分钟被啃死。每帧下的逃跑令都不同（6 / 16 / 4 格，方向算法三套），
 *         4Hz 互相取消，位移永远被打断。→ 逃跑参数统一到 lib/flee。
 * 第 4 代：桥的导航护栏在 2.8 格内有站立僵尸时直接 nav_failed blocked_by_zombies，
 *         navGuard.interrupts 累计 108 次，18.56 格一步没走，人从 0.49m 被咬到 0。
 *         → 撤离必须 nav_goto + threatGuard:false / bleedGuard:false。
 * 第 6 代：把 nav_arrived 误判成撞墙（reason 里含 "nav"），刚跑到安全处就切脱身姿态站桩。
 *         → 判据统一交给 lib.navFailure。
 * 第 8 代：Jared Huey 双伤流血、零敷料，guard 只在有敷料时才下令，人一直流到差点死。
 *         → 新增「零敷料 → 主动去找」。
 *
 * ── 第 10 代：撤离死锁 ────────────────────────────────────────
 * 「血量 ≤ 40 且 12 米内有僵尸 → 撤离」在街区里恒真，于是每帧下一个新撤离令，
 * 每下一个就顶掉身体上正在跑的一切，位移永远走不出第一步。
 * → 撤离前先问「撤离还走得成吗」（lib.escapeStalled），走不成就放弃撤离，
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
 *   三、敷料来源清点统一走 lib/clothSourceCount / canObtainDressing：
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
 * ── 第 17 代：身边的人被「自救」追着跑了 75 格 ──────────
 * 现场遥测：Elbert Daugherty，健康 100% → 65.8%，右臂 UpperArm_R 流血、已感染，
 * 打断记录里连续多次 bleed_self_rescue_make_bandage，而 make_bandage 每次都只回
 * 「附近没有能撕成布条的衣服」——因为真正的布在 **75 格外的洗衣房**
 * obj:2159,6086,0:2:0（三件 rippable="RipClothing"），12 格内一份布都没有。
 * 也就是说这条自救线在物理上不可能成功，却每 4 秒无条件下发一次、每次 interrupt，
 * 把正在跑的赶路和正在打的战斗姿态一次次顶掉：人一路流着血被追着往反方向跑了 75 格，
 * 战斗姿态被改成 peel_retreat，挥砍数恒为 0。
 * 病因有两处：一、下发之前没人问「现场真的还有布吗」；二、nextTreatAction 在
 * 「身上没有可撕衣物、身边也没有装着布的容器」时仍然兜底派 make_bandage，
 * 那一趟注定空手而归 —— 空转不是努力，空转是拿命换。
 * → 一、新增唯一闸门 dressingCounts()：布源清点只走两个权威口径
 *      lib.clothSourceCount(raw, {radius: 12}) 与 lib.carriedDressingCount(raw)
 *      （拿不到时用同口径本地副本）。两者都是 0 → 本帧不派动作、不打断，
 *      只把「为什么什么都没做」写进 reason
 *      （bleeding_no_cloth_source(clothSource=0,carriedDressing=0,radius=12)）并留一份 log 明细，
 *      静默必须有账，不许再无声无息。
 *   二、只有「存在布源」或「手里已有现成敷料」时才真正下发；手里有敷料时第一个动作就是
 *      bandage，绝不绕去撕衣服或翻箱子。
 *   三、make_bandage 只在身上真有可撕衣物时才派；布在附近容器里就派 find_dressing，
 *      每三轮换一次 house_raid —— 不再用一条注定失败的路线顶替另一条。
 *   四、重派间隔从 4 秒改成 12 秒（TREAT_RETRY_MS / RETRY_MIN_MS），15 秒卡死保护
 *      （SEARCH_ESCALATE_MS）原样保留：允许继续努力，但不许连续顶掉正在进行的动作。
 *   五、没有布可拿时，粘性处理窗口立即作废：它不许再挡着逃跑。
 *   六、绝不为了找布去顶掉一条正在打的战斗意图（combat_stance 这类）。
 *   七、布源清点半径 8 → 12 格：和调用处的口径对齐，也把「十几格外那件能撕的衣服」算进来。
 *
 * ── 第 18 代（本次改的）：清点判据挂错了地方，手上有布也判成「零布源」──
 * 现场证据：Elbert Daugherty 生命 63.2%，背包里 Base.DressKnees_Straps 与
 *           Base.Vest_DefaultTEXTURE_TINT 都写着 rippable = "RipClothing"，
 *           右键菜单 path [2] 就是「撕开衣服」（fn = ISInventoryPaneContextMenu.OnNewCraft），
 *           可这条流血闸门依旧每帧走静默分支，报零布源，于是一直不自救。
 * 病因：软仓的 lib 是**扁平命名空间** —— 清点函数直接挂成 lib.clothSourceCount /
 *       lib.carriedDressingCount / lib.carriedClothCount / lib.containerSources，
 *       根本不存在 lib.dressing 这种按文件分组的子对象。旧代码写 lib.dressing.clothSourceCount，
 *       取用恒为 undefined → 全部退回本地兜底 → 兜底又只认「函数在」的那条路，
 *       结果 clothSource 恒为 0，背包里的真布永远进不了账。
 *       （lib/menu.js 顶部早就记过这条教训，这里再犯了一次。）
 * → 一、所有取用改成扁平调用：lib.clothSourceCount / carriedDressingCount / carriedClothCount /
 *      containerSources / isDressingItem / isRippableCloth；撤离与威胁判据同样改走
 *      lib.action / lib.pinned / lib.meleeContact / lib.escapeStalled / lib.navFailure。
 *      每一个都带 typeof 保护。
 *   二、函数缺失时退回**只认引擎字段**的本地判据（medical.canBandage、rippable === true
 *      或 "RipClothing"），绝不因为判据没注册就宣布「没有布」。
 *   三、新增最后一道复核：本地也数出 0 件可撕衣物，才允许报零布源
 *      —— 也就是说，「零布源」这个结论现在必须两个独立口径都同意。
 *   四、修正 lib.nearestOf 的误用：扁平空间里这个名字归 lib/geo.js（点集最近邻），
 *      不是 lib/flee 里那个「最近的威胁」。直接调会把 raw 当点集算，必须本地按
 *      hostile 判据自己扫一遍。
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

/**
 * 上一次下发补给动作之后，这么久之内不重复下发（身体忙时才算数）。
 * 第 17 代：4 秒 → 12 秒。4 秒的重派就是在「连续顶掉正在进行的动作」。
 */
const RETRY_MIN_MS = 12000;
/** 流血且零敷料持续这么久、身体又被别人占着，才值得把它抢过来（15 秒卡死保护，保留）。 */
const SEARCH_ESCALATE_MS = 15000;

/** 粘性处理窗口：一旦判定撤离走不通，这么久之内不许任何撤离令把处理令顶掉。 */
const STICKY_TREAT_MS = 18000;
/**
 * 窗口内重新下发处理令的最小间隔（身体必须是空的，否则不动）。
 * 第 17 代：4 秒 → 12 秒，和 RETRY_MIN_MS 同口径。
 */
const TREAT_RETRY_MS = 12000;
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
/**
 * 现场明明还有布、只是这一轮没奏效时的短冷却（第 17 代）。
 * 45 秒的静默是给「物理上不可能」准备的；手里真有布的时候静默 45 秒等于放任流血。
 */
const MATERIAL_RETRY_COOLDOWN_MS = 12000;
/** 主动进屋搜刮的最小间隔：最后的补给路线，绝不能被 4Hz 重启。 */
const LOOT_RETRY_MS = 25000;
/** 判定「身边有没有可翻的容器」用的半径（格）。 */
const CONTAINER_RADIUS = 8;
/**
 * 数「现场还能不能弄到布」时容器只算这个半径以内的（格），与 lib 的清点同口径。
 * 第 17 代：8 → 12。75 格外的洗衣房仍然不算「现在能拿到的布」，但十几格外那件能撕的
 * 衣服应该算进来——之前它既不算布源、技能也够不着，等于白扔。
 */
const CLOTH_SOURCE_RADIUS = 12;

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

/** 能直接当敷料用的名字特征（引擎 medical.canBandage 之外的口子，与 lib 的清点同口径）。 */
const CLOTH_DRESSING_HINT = /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i;

/** 脚部伤口的部位名：Foot_L / Foot_R，也兼容 foot / Foot 之类写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;
/** 这几个标记任意一个为真，就是「脚上有伤」。 */
const FOOT_WOUND_FLAGS = ["scratched", "cut", "bitten", "deepWounded", "woundInfected", "infected"];

/** nav_* 意图的识别：kind / stance / 锚点任一像导航，就算身体正在走路。 */
const NAV_INTENT_HINT = /nav|goto|head|approach|enter|room|walk|move|flee|escape|travel|patrol/i;

/**
 * 「战斗意图」的识别（第 17 代）：身体正在打的仗，不许为「去找布」让路。
 * 注意它刻意不覆盖 nav_*（那是另一条让路规则），只认姿态 / 攻击类。
 */
const COMBAT_INTENT_HINT = /combat|melee|attack|stance|fight|swing|defend|peel|aim/i;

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
  dressingIdleAt: null,
  dressingIdleCloth: null,
  dressingIdleDressing: null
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

/**
 * 最近一次「因为现场没有布而什么都没做」的账（第 17 代）。
 * 静默本身不是问题，无声无息才是问题：这份明细会跟 reason 一起交给日志。
 */
let dressingIdle = {
  gate: "dressing_self_rescue",
  at: 0,
  clothSource: 0,
  carriedDressing: 0,
  carriedCloth: 0,
  boxes: 0,
  radius: CLOTH_SOURCE_RADIUS,
  reason: ""
};

/**
 * 列表兜底（第 18 代）：lib 是扁平命名空间，lib.asList 由 lib/geo.js 直接导出。
 * 注册还没到位时本地兜底，任何一条读取路径都不许因为「函数不在」就崩溃或返回假空。
 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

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

/* ── 撤离（第 18 代：扁平取用 lib/flee 的导出）───────────────────── */

/**
 * 撤离动作。唯一来源是扁平导出的 lib.action（lib/flee.js）：
 * 它内部带方向锁、同线续租和「场上没有真威胁就别推人」的闸门。
 *
 * 返回 null 有两种正当含义，调用方必须原样尊重：
 *   · 场上没有真实威胁（闸门关闭）——这一帧根本不该逃；
 *   · 身体已经跑在同一条撤离线上（同线续租）——绝不许自己再造一个落点，
 *     否则 4Hz 改落点的老病立刻复发（第 4/6/20 代）。
 */
function fleeAction(raw) {
  if (typeof lib.action === "function") {
    const value = lib.action(raw);
    return value && typeof value === "object" ? value : null;
  }
  if (typeof lib.plan === "function") {
    const planValue = lib.plan(raw);
    if (planValue && typeof planValue === "object" && planValue.goal) {
      const state = (raw || {}).state || {};
      return fleeNavTo({
        x: Number(planValue.goal.x),
        y: Number(planValue.goal.y),
        z: Number.isFinite(Number(state.z)) ? Number(state.z) : 0,
        run: planValue.run !== false
      });
    }
  }
  // 注册延迟时的兜底：方向别走「背向即最优」的死角，步长别只挪半步，护栏要关。
  if (typeof lib.awayFrom !== "function" || typeof lib.unitVector !== "function") return null;
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);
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
  return fleeNavTo({
    x: Math.round((Number(state.x) || 0) + unit.x * 20),
    y: Math.round((Number(state.y) || 0) + unit.y * 20),
    z: Number(state.z) || 0,
    run: true
  });
}

/** 一条撤离用的 nav_goto：关掉会在最该跑的时候把人钉住的导航护栏。 */
function fleeNavTo(goal) {
  return {
    name: "nav_goto",
    params: {
      x: goal.x,
      y: goal.y,
      z: goal.z,
      run: goal.run !== false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1.2,
      timeoutMs: 8000
    }
  };
}

/**
 * 一条撤离结果。action 为 null（闸门关闭 / 同线续租）时不发动作，也绝不抢身体：
 * 那一步还在跑，抢它就是第 4/6 代的原地打转。
 */
function fleeResult(raw, rejected, reason) {
  if (rejected) return { interrupt: true, reason: reason, action: peelAction() };
  const action = fleeAction(raw);
  if (!action) return { interrupt: false, action: null, reason: reason + "_leg_in_flight" };
  return { interrupt: true, reason: reason, action: action };
}

/** 把结果里的动作过一遍 pace（赤脚慢走），其余字段原样保留。 */
function paced(result, pace) {
  if (!result || !result.action) return result;
  return Object.assign({}, result, { action: pace(result.action) });
}

/**
 * 真实威胁距离：只认感知层投影与本地 hostile 判据，隔墙的不参与。
 *
 * 第 18 代：**不许**调 lib.nearestOf —— 扁平命名空间里这个名字归 lib/geo.js
 * （点集最近邻，签名是 (points, origin)），不是 lib/flee 里那个「最近的威胁」。
 * 拿 raw 当点集传进去只会算出垃圾或直接抛错。
 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number") return threats.hostileNearest;
  let best = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/**
 * 僵尸是不是真的伸手就够得到。只认引擎的 meleeReachable：
 * 墙那边、街对面、隔窗的直线距离一律不算——这条判据会用来抢回身体，
 * 用直线距离就是在没有僵尸的地方把人从绷带上拽起来。
 */
function meleeNow(raw) {
  if (typeof lib.meleeContact === "function") return lib.meleeContact(raw) === true;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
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
 * 身体此刻是不是正跑着一条战斗意图（combat_stance / 挥砍姿态 / 瞄准）。
 * 第 17 代：为了「去找布」把正在打的仗顶掉，是最亏的一笔交易。
 */
function combatIntentRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (COMBAT_INTENT_HINT.test(kind) || COMBAT_INTENT_HINT.test(stance)) return true;
  const params = intent.params;
  if (params && typeof params === "object") {
    if (COMBAT_INTENT_HINT.test(String(params.stance || ""))) return true;
    if (COMBAT_INTENT_HINT.test(String(params.skill || ""))) return true;
  }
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
  for (const entry of listOf(state.currentActions)) {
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
  for (const entry of listOf(state.currentActions)) {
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

/** 当前动作列表里有没有一条挥砍。 */
function meleeCurrent(raw) {
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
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
  const recent = listOf(state.recentActions);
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
  for (const entry of listOf(state.currentActions)) {
    if (!entry) continue;
    text += "|c:" + actionLabel(entry);
  }
  const recent = listOf(state.recentActions);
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
  for (const zombie of listOf(state.nearestZombies)) {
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

/**
 * 撤离到底还走不走得成。优先扁平导出的 lib.escapeStalled；
 * 取不到时用同口径的本地副本（窗口增量 + 累计值 + 顶掉类 lastRelease）。
 */
function stalledNow(raw) {
  if (typeof lib.escapeStalled === "function") {
    const value = lib.escapeStalled(raw);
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
  if (typeof lib.pinned === "function") return lib.pinned(raw) === true;
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);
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
  if (typeof lib.navFailure === "function") return lib.navFailure(raw, REJECT_WINDOW_MS) === true;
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
  for (const injury of listOf(state.injuries)) {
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
  const injuries = listOf(((raw || {}).state || {}).injuries);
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
  const items = listOf(((raw || {}).inventory || {}).items);
  let food = false;
  let drink = false;
  let dressing = false;
  for (const item of items) {
    if (item.equipped === true) continue;
    const foodData = item.food;
    if (foodData && foodData.rotten !== true && foodData.burnt !== true) food = true;
    const fluid = item.fluid;
    if (fluid && Number(fluid.amount) > 0) drink = true;
    if (itemIsDressing(item)) dressing = true;
  }
  return { food: food, drink: drink, dressing: dressing };
}

/* ── 敷料清点（第 17 代：唯一闸门；第 18 代：改成扁平取用）────────
 * 「现场到底还有没有布可拿」必须是可计算的事实，而且只能有一个口径：
 * lib.clothSourceCount(raw, {radius}) 与 lib.carriedDressingCount(raw)。
 * 这里只负责把它们取出来 + 在 lib 还没注册时用同规则本地副本兜底，绝不另立一套判据。
 *
 * 第 18 代的血债：这些函数是**扁平导出**的（lib.clothSourceCount），
 * 旧代码写成 lib.dressing.clothSourceCount → 恒 undefined → clothSource 恒 0
 * → 背包里 rippable="RipClothing" 的衣服永远点不着自救线。
 * ─────────────────────────────────────────────────────────────── */

/**
 * 这件东西能不能直接包伤口（绷带 / 创可贴 / 纱布 / 碎布条）。
 * lib.isDressingItem 不在时只认引擎字段 + 名字特征，绝不因此判「没有敷料」。
 */
function itemIsDressing(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return CLOTH_DRESSING_HINT.test(String(item.fullType || "") + " " + String(item.name || ""));
}

/**
 * 这件东西能不能撕成布条。
 * 引擎显式标记（rippable === true / "RipClothing"）是权威，直接认；
 * 字段缺失时不按名字猜（长袜那种「像布其实撕不动」的教训）——
 * 但**绝不因为判据函数不在就判 false**：函数在就用函数，不在就看引擎字段。
 */
function itemIsRippable(item) {
  if (!item) return false;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  return false;
}

/** 本地兜底：背包里几件现成敷料。 */
function localDressingCount(raw) {
  let count = 0;
  for (const item of listOf(((raw || {}).inventory || {}).items)) {
    if (itemIsDressing(item)) count += 1;
  }
  return count;
}

/**
 * 本地兜底：背包里几件可撕成布条的衣物。
 * 第 18 代：不再只认 rippable === true —— 引擎在现场写的是 "RipClothing"，
 * 只比布尔值会把这件真布整条漏掉（DressKnees_Straps / Vest 就是这样消失的）。
 */
function localCarriedClothCount(raw) {
  let count = 0;
  for (const item of listOf(((raw || {}).inventory || {}).items)) {
    if (itemIsRippable(item)) count += 1;
  }
  return count;
}

/** 本地兜底：半径内装着布或敷料的容器有几个、里面各有多少件。 */
function localContainerCloth(raw, radius) {
  let cloth = 0;
  let dressing = 0;
  let boxes = 0;
  for (const box of listOf(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    let hit = false;
    for (const item of listOf(box.items)) {
      if (itemIsDressing(item)) {
        dressing += 1;
        hit = true;
        continue;
      }
      if (itemIsRippable(item)) {
        cloth += 1;
        hit = true;
      }
    }
    if (hit) boxes += 1;
  }
  return { cloth: cloth, dressing: dressing, boxes: boxes };
}

/**
 * 现场布源全貌。返回的四个数字就是「该不该派活」的全部依据：
 *   carriedDressing —— 手里现成能包的件数（> 0 就直接 bandage，别绕）；
 *   carriedCloth    —— 身上能撕的衣物（> 0 才派 make_bandage）；
 *   boxes           —— 附近容器里真有布的容器数（> 0 才派 find_dressing）；
 *   clothSource     —— 上面全部加起来（0 就是一帧都不许派、不许打断）。
 *
 * 第 18 代的两道独立复核：
 *   一、每个权威函数都按**扁平名字**取（lib.clothSourceCount 等），并且 typeof 保护；
 *   二、权威口径说 0 的时候，本地再数一遍背包里的可撕衣物 ——
 *      本地数出有布就绝不许报零布源（宁可用上真布，也不许站着流血）。
 */
function dressingCounts(raw) {
  const radius = CLOTH_SOURCE_RADIUS;
  const options = { radius: radius };

  let carriedDressing = null;
  let carriedCloth = null;
  let containerCloth = 0;
  let containerDressing = 0;
  let boxes = 0;

  if (typeof lib.carriedDressingCount === "function") {
    const value = Number(lib.carriedDressingCount(raw));
    if (Number.isFinite(value)) carriedDressing = Math.max(0, Math.round(value));
  }
  if (typeof lib.carriedClothCount === "function") {
    const value = Number(lib.carriedClothCount(raw));
    if (Number.isFinite(value)) carriedCloth = Math.max(0, Math.round(value));
  }
  if (typeof lib.containerSources === "function") {
    const info = lib.containerSources(raw, options);
    if (info && typeof info === "object") {
      const cloth = Number(info.cloth);
      const dressing = Number(info.dressing);
      const boxCount = Number(info.boxes);
      if (Number.isFinite(cloth)) containerCloth = Math.max(0, Math.round(cloth));
      if (Number.isFinite(dressing)) containerDressing = Math.max(0, Math.round(dressing));
      if (Number.isFinite(boxCount)) boxes = Math.max(0, Math.round(boxCount));
    }
  } else {
    const local = localContainerCloth(raw, radius);
    containerCloth = local.cloth;
    containerDressing = local.dressing;
    boxes = local.boxes;
  }
  if (carriedDressing === null) carriedDressing = localDressingCount(raw);
  if (carriedCloth === null) carriedCloth = localCarriedClothCount(raw);

  let clothSource = -1;
  if (typeof lib.clothSourceCount === "function") {
    const value = Number(lib.clothSourceCount(raw, options));
    if (Number.isFinite(value)) clothSource = Math.max(0, Math.round(value));
  }
  if (clothSource < 0) clothSource = carriedCloth + containerCloth + containerDressing;

  // 第二道复核（第 18 代）：权威口径说 0，本地也要同意才许报零。
  if (carriedCloth === 0 && clothSource === 0) {
    const localCloth = localCarriedClothCount(raw);
    if (localCloth > 0) {
      carriedCloth = localCloth;
      clothSource = carriedCloth + containerCloth + containerDressing;
    }
    const localDressing = localDressingCount(raw);
    if (localDressing > 0) {
      carriedDressing = Math.max(carriedDressing, localDressing);
      clothSource = Math.max(clothSource, carriedCloth + containerCloth + containerDressing);
    }
  }

  return {
    clothSource: clothSource,
    carriedDressing: carriedDressing,
    carriedCloth: carriedCloth,
    containerCloth: containerCloth,
    containerDressing: containerDressing,
    boxes: boxes,
    radius: radius
  };
}

/** 现场还有没有值得派活的东西：布源（含附近容器）或者手里现成的敷料。 */
function hasRescueMaterial(counts) {
  if (!counts) return false;
  return counts.carriedDressing > 0 || counts.clothSource > 0;
}

/**
 * 「这一帧什么都没做」的账（第 17 代）。
 * 静默是允许的，无声无息不允许：把带数字的原因写进 reason，明细留一份给日志。
 */
function noteDressingIdle(mem, clock, counts, why) {
  const reason = String(why || "no_cloth_source");
  dressingIdle = {
    gate: "dressing_self_rescue",
    at: Number.isFinite(clock) ? clock : 0,
    clothSource: counts ? counts.clothSource : 0,
    carriedDressing: counts ? counts.carriedDressing : 0,
    carriedCloth: counts ? counts.carriedCloth : 0,
    boxes: counts ? counts.boxes : 0,
    radius: counts ? counts.radius : CLOTH_SOURCE_RADIUS,
    reason: reason
  };
  remember(mem, "dressingIdleAt", dressingIdle.at);
  remember(mem, "dressingIdleCloth", dressingIdle.clothSource);
  remember(mem, "dressingIdleDressing", dressingIdle.carriedDressing);
  if (mem && typeof mem === "object") mem.dressingIdleReason = reason;
  // 冷却线也算「还在等」：别让 45 秒冷却把原因盖成一句空话。
  if (reason !== "") cooldownReason = reason;
  return "bleeding_no_cloth_source(clothSource=" + dressingIdle.clothSource
    + ",carriedDressing=" + dressingIdle.carriedDressing
    + ",radius=" + dressingIdle.radius + ")";
}

/** 给静默返回附上那份明细（只做旁观日志，不改变动作语义）。 */
function idleResult(reason) {
  return {
    interrupt: false,
    action: null,
    reason: reason,
    log: {
      gate: dressingIdle.gate,
      at: dressingIdle.at,
      clothSource: dressingIdle.clothSource,
      carriedDressing: dressingIdle.carriedDressing,
      carriedCloth: dressingIdle.carriedCloth,
      boxes: dressingIdle.boxes,
      radius: dressingIdle.radius
    }
  };
}

/** 已经包上、但快要失效的绷带。 */
function fadingBandage(raw) {
  const state = (raw || {}).state || {};
  const wounds = listOf(state.injuries);
  for (const wound of wounds) {
    if (wound.bandaged !== true) continue;
    const life = Number(wound.bandageLife);
    if (!Number.isFinite(life)) continue;
    if (life <= 0.9) return wound;
  }
  return null;
}

/** 直接包：手上已经有现成敷料时的第一个动作，别绕。 */
function bandageAction() {
  return { name: "bandage", params: { emergency: true } };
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

/** 撕衣服做布条：唯一不依赖容器的补给路线（身上必须真有可撕衣物才配得上它）。 */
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
 * 流血且没有现成敷料时，这一帧该派哪条补给路线。
 * 判据是**现场有没有布、布在哪里**，不是「上次派过什么」：
 *   · 手里有现成敷料 → 直接 bandage（调用方一般已经先问过了）；
 *   · 现场一份布都弄不到 → 返回 null（调用方据此闭嘴，不许空转）；
 *   · 身上有可撕衣物 → make_bandage（撕了再包）；布在附近容器里 → find_dressing。
 * 第 17 代：绝不再用「身上没衣服可撕」时兜底派 make_bandage ——
 * 那一趟每次都只回「附近没有能撕成布条的衣服」，是纯粹的 4 秒一次的空转。
 */
function nextTreatAction(raw, counts, attempts) {
  const info = counts || dressingCounts(raw);
  if (info.carriedDressing > 0) return bandageAction();
  if (!hasRescueMaterial(info)) return null;
  const round = Number.isFinite(Number(attempts)) ? Number(attempts) : 0;
  const rotate = round > 0 && round % 3 === 2;
  // 身上就有能撕的衣服：直接撕，别绕去翻箱子。
  if (info.carriedCloth > 0) return makeBandageAction();
  // 布在附近容器里：翻箱；每三轮换一次进屋搜刮。
  if (info.boxes > 0) return rotate ? houseRaidAction() : searchDressingAction();
  // 12 格内确实有布，却既不在身上也不在任何附近容器里：只剩「走过去找」这一条。
  return searchDressingAction();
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
 * 第 17 代：冷却时长由调用方给 —— 物理上不可能才配 45 秒，手里有布只该等 12 秒。
 */
function startCooldown(mem, clock, why, durationMs) {
  const asked = Number(durationMs);
  const span = Number.isFinite(asked) && asked > 0 ? asked : SEARCH_COOLDOWN_MS;
  remember(mem, "searchCooldownUntil", clock > 0 ? clock + span : null);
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
 * 返回对象的 action 为 null 表示「这一帧什么都不许派」：调用方必须闭嘴，
 * 不许发 run_skill、不许抢身体。
 *
 * 第 17 代的两条硬规矩（都在这里落地，谁也绕不过去）：
 *   一、现场既没有布源、也没有现成敷料 → 一份都不许派，只留一条带数字的日志；
 *   二、已经拿着现成敷料 → 第一个动作就是 bandage，绝不再绕去撕衣服 / 翻箱子。
 */
function treatDispatch(mem, clock, counts, bodyFree, losingByHealth) {
  const info = counts || dressingCounts({});

  // 一、闸门：现场真的没有布可拿。不派、不打断，只记账。
  if (!hasRescueMaterial(info)) {
    const why = noteDressingIdle(mem, clock, info, "no_cloth_source");
    return { interrupt: false, action: null, reason: why, silent: true };
  }

  // 二、手里已有现成敷料：直接包，别绕（也不用动搜索账本）。
  if (info.carriedDressing > 0) {
    remember(mem, "dressingSearchAt", clock);
    remember(mem, "treatRetryAt", clock);
    return { interrupt: false, action: bandageAction(), reason: "bleeding_bandage_direct" };
  }

  const attempts = recall(mem, "dressingAttempts");
  const round = Number.isFinite(attempts) ? attempts : 0;
  const action = nextTreatAction(null, info, round);
  if (action === null) {
    // 理论上到不了这里（闸门已经挡过），但宁可闭嘴也不许发一道注定失败的令。
    startCooldown(mem, clock, "no_cloth_source", SEARCH_COOLDOWN_MS);
    return { interrupt: false, action: null, reason: noteDressingIdle(mem, clock, info, "no_route"), silent: true };
  }

  remember(mem, "dressingSearchAt", clock);
  remember(mem, "dressingAttempts", round + 1);

  const dispatchedRaw = recall(mem, "treatDispatchCount");
  const dispatched = (Number.isFinite(dispatchedRaw) ? dispatchedRaw : 0) + 1;
  remember(mem, "treatDispatchCount", dispatched);

  const fails = recall(mem, "searchFail");
  const next = (Number.isFinite(fails) ? fails : 0) + 1;
  remember(mem, "searchFail", next);

  // 本轮窗口里已经下发 ≥2 次、而且血量还在掉：换一条路，但只停 12 秒（手里有布，
  // 静默 45 秒就是放任流血）。物理上不可能的路线早在闸门那里就被挡掉了。
  if (dispatched >= SEARCH_FAIL_LIMIT && losingByHealth) {
    startCooldown(mem, clock, "health_still_dropping", MATERIAL_RETRY_COOLDOWN_MS);
  } else if (next >= SEARCH_FAIL_LIMIT && losingByHealth) {
    startCooldown(mem, clock, "health_still_dropping", MATERIAL_RETRY_COOLDOWN_MS);
  }

  return {
    interrupt: !bodyFree,
    reason: info.carriedCloth > 0 ? "bleeding_tear_cloth" : "bleeding_search_dressing",
    action: action
  };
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

export function step(view, raw, mem) {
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

  // 第 17 代：这一帧的敷料家底只清点一次，后面所有分岔都读同一份数字。
  // 第 18 代：这份清点改走扁平导出的 lib.clothSourceCount 等，见 dressingCounts。
  const counts = dressingCounts(raw);
  const dressed = counts.carriedDressing > 0;
  const rescueMaterial = hasRescueMaterial(counts);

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
    return paced(fleeResult(raw, rejected, "critical_melee_escape"), pace);
  }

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
    } else if (!rescueMaterial) {
      // 第 17 代：现场根本没有布可拿，这条窗口救不了任何人，却会挡住逃跑。
      // 当场作废，记一笔账，然后继续往下走正常逻辑（该跑就跑，该走路就走路）。
      clearTreatHold(mem);
      noteDressingIdle(mem, clock, counts, "treat_hold_no_cloth_source");
    } else if (dressed && !busy) {
      // 手里已经有现成敷料：直接包。任何冷却都不许挡住这一步。
      remember(mem, "treatRetryAt", clock);
      return {
        interrupt: false,
        reason: "treat_hold_bandage_direct",
        action: bandageAction()
      };
    } else {
      // 冷却期：只返回空动作。绝不抢身体、绝不发 run_skill。
      if (cooling) {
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
      const dispatchedNow = treatDispatch(mem, clock, counts, bodyFree, losingByHealth);
      if (!dispatchedNow.action) {
        return idleResult(dispatchedNow.reason);
      }
      return paced(dispatchedNow, pace);
    }
  }

  // 1) 贴身就是最高优先级。
  if (pinned || nearest < 2.5) {
    return paced(fleeResult(raw, rejected, pinned ? "zombie_at_arm" : "zombie_closing"), pace);
  }

  // 2) 血见底时，跑比什么都重要 —— 前提是这条撤离令真的能落地。
  if (lowHealth && nearest < 12) {
    return paced(fleeResult(raw, rejected, "low_health_escape"), pace);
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
      if (bleeding.length > 0 && dressed && !busy && nearest > TREAT_RANGE) {
        return {
          interrupt: false,
          reason: "barefoot_rest_bandage",
          action: bandageAction()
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
    return paced(fleeResult(raw, false, "dressing_search_abort"), pace);
  }

  // 4) 流血 + 一件现成敷料都没有 → 必须有一条真正能拿到布的路线在走。
  //    第 17 代：先过闸门。现场既没有布源、也没有现成敷料时，一帧都不许派、不许打断，
  //    只把「为什么什么都没做」写进 reason（带数字，日志里看得见）。
  //    这里就是「每 4 秒无条件下发 make_bandage 并打断一切」那条死路的封口处。
  //    第 18 代：闸门读的清点改成扁平导出的 lib.clothSourceCount，
  //    背包里 rippable="RipClothing" 的衣服现在真的会被算进来（不再误报零布源）。
  if (bleeding.length > 0 && !dressed) {
    dressingBleedFor(mem, clock);

    if (!rescueMaterial) {
      return idleResult(noteDressingIdle(mem, clock, counts, "no_cloth_source"));
    }

    // 布在手上（现成敷料）这条已经在 !dressed 里被排除；下面只剩「有布源」的情况。
    if (cooling) {
      // 冷却期：这条线只返回空动作。绝不抢身体、绝不发 run_skill。
      return { interrupt: false, action: null, reason: "dressing_search_cooling" };
    }
    const lootCooling = coolingNow(mem, clock, "lootAt");
    const sinceDispatch = searchAt !== null && clock > 0 ? clock - searchAt : Infinity;
    const ready = bodyFree || sinceDispatch >= RETRY_MIN_MS;
    if (!busy && !lootCooling && ready) {
      // 没体力就别派要走路的活：站着回一点体力，比一个走不动的技能有用得多。
      if (exhausted) {
        return { interrupt: false, action: null, reason: "exhausted_hold_for_endurance" };
      }
      // 第 17 代：绝不为了找布去顶掉一条正在打的仗。等它打完，再谈撕衣服。
      if (!bodyFree && combatIntentRunning(raw)) {
        return { interrupt: false, action: null, reason: "bleeding_search_wait_combat" };
      }
      const dispatchedNow = treatDispatch(mem, clock, counts, bodyFree, losingByHealth);
      if (!dispatchedNow.action) {
        return idleResult(dispatchedNow.reason);
      }
      return paced(dispatchedNow, pace);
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
      action: bandageAction()
    };
  }

  // 6) 敷料快失效：立刻换。伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && dressed && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: bandageAction()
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
  MATERIAL_RETRY_COOLDOWN_MS: MATERIAL_RETRY_COOLDOWN_MS,
  LOOT_RETRY_MS: LOOT_RETRY_MS,
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  CLOTH_SOURCE_RADIUS: CLOTH_SOURCE_RADIUS,
  BAREFOOT_REST_DIST: BAREFOOT_REST_DIST,
  BAREFOOT_REST_MS: BAREFOOT_REST_MS
};
