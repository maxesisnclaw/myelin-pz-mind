/**
 * reflex/guard.js —— 贴脸保命反射（第 64 代：已经在跑的那一段位移，让给它跑完）。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★★ 第 64 代：**位移被自己人 abort 的净产出是零 —— 已经在跑的那一段让给它跑完。**
 *
 * 现场铁证（本代实测，照抄黑盒）：
 *   · 坐标 x 2243 → 2264 → 2278 → 2277 来回摆动，整整四十分钟；
 *   · 每一次摆动都伴随黑盒事件「打断了一个正在进行的长动作 unarmed_exit_run」；
 *   · control.events 里连续三组 release:preempted + intent:navigate/head plan=started，
 *     相邻两组间隔约 700ms —— 等于每 ~3 帧就有一脚位移被下一脚顶掉；
 *   · 同一时刻 control.combat 还挂着 clear_pocket / phaseName=peel / fused /
 *     too_many:4 / retreatFrames 211 / targetId 11397，而 control.pocket 里
 *     tracked:0、nearestStanding:null —— **口袋是空的，那是残影**；
 *     control.armed=false、leaseRemainingMs=0、intent=null，
 *     没有任何真实租约在跑，全靠 guard 每秒重发在动。
 *
 * 病因（结构性互踢）：本文件的 unarmedExitStep 每秒下发一次 nav_head，
 * 上层技能（skills/march.js）也下发 nav_head，两者同为 navigate/head 指令，
 * 在引擎里互相 preempt。走 21 格、退回 14 格、再走 1 格 —— 净位移为零。
 *
 * 判据（只改「要不要重发位移」这一件事，写死）：
 *   ownMove = movingAlready(raw) && (ownMoveRecent(memo, raw) || !closing)
 *   即：身体正在跑一段位移，且最近 CLOSING_FRAMES(6) 帧里最近僵尸的距离
 *   没有缩水超过 CLOSING_EPS(0.4) 米 → 这一帧**绝不重发** nav_head，返回
 *   { interrupt:false, reason:"motion_already_running", action:null }，
 *   把这段位移让给它跑完（黑盒按 reason 对账）。
 *   威胁真的在收近（closing 为 true）或身体停了（activeMove 回到 idle / 到达）
 *   → 立刻按原样拿回方向盘，一个字节的旧行为都没少。
 *   新判据的位置写死：invokeFirearmBand **之后**、unarmedExitStep **之前**。
 *
 * 取舍（写死，别再讨论）：位移被自己人反复 abort 的净产出是零，
 * 而**僵尸的走路速度并不会因为我们 abort 而变慢** —— 它一直在走，我们一直在原地换脚。
 * 让一段已经在跑的位移跑完，是这一档里唯一能产生净位移的选项。
 * 安全边界一寸没动：ARM_REACH(1.7) 贴身圈的 combat_stance 通道、
 * unarmedShoveStep 保命推搡、urgentTreatStep 加急包扎、criticalCraftStep
 * 全部排在本判据**之前**，一个字都没改（贴到身上时它先返回，本判据根本轮不到）。
 *
 * 顺带接上一条**从未落地**的线（tactics 的让路闸）：
 *   reflex/tactics.js 的 guardInExitMode 读 memo.guardCloseMode === "exit"，
 *   而全仓没有任何地方写过这个键 —— 那条让路闸一直是死的。
 *   本代在 unarmedExitStep **真正下发脱离动作**的那一行写
 *   memo.guardCloseMode = "exit"；并在贴身圈内（< ARM_REACH）、
 *   以及最近僵尸 > FLEE_LINE 且身体已经停下时清成空串。
 *   于是 tactics 见到 exit 就不再另挑方向，见到清空就重新接手。
 *   （> FLEE_LINE 但**身体仍在跑**时刻意不清 —— 那正是要进一步跑完的那一段腿，
 *     在 3.5~5 米这条缝里让 tactics 换方向，等于把本代修的互踢原地复活。）
 * ══════════════════════════════════════════════════════════════════
 *
 * reflex/guard.js 历史（第 63 代：门一关就算安全，不许把人从屋里拽出去）。
 *
 * ── ★★ 第 63 代：**人在屋里、门关着、威胁全在墙外 → 不发任何撤离** ──────────
 * 现场铁证（第 62 代逐帧，照抄黑盒）：
 *   (1) enter_building 回「门在 (2133,5908)，站在 (2134,5909)，状态确认室内，房间 hall，
 *       门已经关上，僵尸视线被墙体截断」——人真的进屋、真的把门关上了；
 *   (2) 紧接着 transfer_item 连发两次都回 accepted:true，物品始终没落地
 *       （inventory 从 7 件变 8 件，只多了原本就在包里的辣酱罐头）——动作落地前被 abort；
 *   (3) 黑盒紧接着是「打断了一个正在进行的长动作 unarmed_exit_run」，
 *       state.isOutside 变回 true、x 从 2134 变成 2139.45 —— **反射把人拽回了街上**；
 *   (4) 那一帧 state.nearestZombies 最近三只：
 *       5.01 米 visible:false targetsPlayer:false sameBuilding:false sameRoom:false ← 墙外失明
 *       5.93 米 visible:false                                                    ← 墙外失明
 *       11.59 米 visible:true targetsPlayer:true                                  ← 还在 11 米外
 *
 * 病因：撤离分支只问「最近距离是不是落在 1.7~5 米」，从来不问「我在不在屋里、
 * 这几米中间有没有墙」。而门一关视线就断，这是这个世界里**唯一**能让空手角色
 * 重新拿到安全窗口的机制（手册：绕转角 / 穿灌木 / 进屋关门拉窗帘才切得断追踪）。
 * 把它堵掉 = 角色永远在街上被追、永远翻不了一个柜子、永远拿不到第一把武器
 * —— 这就是「进屋拿不到东西」的根因：不是搬不动，是手还没落地就被推回街上。
 *
 * 取舍（写死，别再讨论）：
 *   · 判据**不在本文件里另写一份** —— 一律问 lib.threats.indoorSafe(raw)
 *     （第 63 代新出口，口径是 visible / sameBuilding / sameRoom / meleeReachable，
 *      贴身线只从 lib/reach 取）；本文件只负责「什么时候问」。
 *   · 命中时只返回 keepStance（interrupt:false + action:null）＝「这一帧我什么都不发」，
 *     方向盘交给技能：进楼翻柜子、搬东西、包扎全靠这个窗口。
 *   · **贴身那一档一寸不让**：本判定排在贴身圈分支**之后**，并且自己先挡掉
 *     info.nearest < ARM_REACH；只要有一只 visible:true 且距离 <= ARM_REACH、
 *     或 sameRoom / meleeReachable，lib.threats 就判不安全 —— 下面的推搡 /
 *     grab_fight / 撤离逻辑逐字不变、立刻生效。
 *   · 取不到 lib.indoorSafe 时返回 false（老路照走）：缺数据不许假装安全。
 *   · unarmedExitStep 里另加一道同样的前置闸 —— 那一支专门负责「走到它看不见的地方」，
 *     在屋里发它就是把刚关上的门重新推开。
 *
 * ── 顺带修掉一个会在 4Hz 里抛异常的空引用（第 63 代）──────────────────────
 * criticalCraftStep 的浮字里用了 metresText(...)，而本文件从来没有定义过它 ——
 * 只在「流血加急 + 没干净敷料 + 手上真在做布 + 除节流外」的那一帧会抛 ReferenceError，
 * 正好是第 62 代最需要它闭嘴的那条路径。这次补上唯一一份实现（见 metresText）。
 *
 * ── ★★ 第 62 代：本代被咬死的真根因（逐帧铁证，照抄黑盒轨迹）──────────
 * 那一代最后 20 秒，人从 100% 掉到 0，伤口从 0 处长到 6 处。轨迹里的关键三行：
 *
 *   [-3.8s] [skill] start stock_dressings {"need":6,"tearWorn":true,...}
 *            ← 我起手去撕衣服做干净布条（包里 0 件干净敷料）
 *   [-2.3s] [reflex] guard INTERRUPT skill=stock_dressings reason=unarmed_exit_run
 *            -> nav_head {"dir":"E","dist":20,"run":true}     ← **guard 把它掐了**
 *   [ 0.0s] 生命 0.8%，流血 6 处，僵尸 3.67 米（从头到尾没咬到人）
 *
 * 也就是说：**人不是被僵尸咬死的，是流血流死的；而唯一能止血的那只手，
 * 被 guard 自己一帧一帧掐掉了。**
 *
 * 为什么本代这个组合是**结构性**无解（两重闸门叠加）：
 *   ① `urgentTreatStep` 的第一句就是 `if (!hasCleanDressing(raw)) return null;`
 *      —— 包里一件干净敷料都没有时，加急止血整条分支**直接不存在**；
 *   ② 于是控制流一路落到下面的撤离分支：空手 + 僵尸在 1.7~5 米这一档，
 *      每 UNARMED_EXIT_GAP_FRAMES(4 帧) 无条件发一次 unarmed_exit_run。
 *   两个事实叠起来 = 「想包但没布 → 去撕布 → 被撤离打断 → 想包但没布」的死循环，
 *   而失血时钟一直是 1.2~1.4% 生命/秒。第 58 代死于同样的时钟（敷料在包里却没拿出来），
 *   第 59 代修好了「有布却不包」，本代暴露的是下一层：**没布的时候根本没人去做布**。
 *
 * 取舍（写死，别再讨论）：重伤时两只时钟谁快听谁的。
 *   · 6 处流血 ≈ 1.4% 生命/秒 → **40~50 秒流干**；
 *   · 一只 4 米外的僵尸走过来要三秒，咬一口 ≈ 掉 10~20 点并多一处伤口
 *     —— 它慢，但正在逼近。
 *   所以在「流血已达加急线 + 没有干净敷料 + 身上有可撕的布」这个组合下，
 *   **撕布是唯一有正收益的动作**，撤离是没有收益的动作（跑不治流血）。
 *   guard 必须闭嘴，让那只手把布撕出来。
 *
 * 落地（criticalCraftStep，只做三件事）：
 *   一、只在 `bleedingCount >= TREAT_URGENT_WOUNDS`（3 处）或 `health <= TREAT_URGENT_HEALTH`
 *       （60%）时才可能生效，且 `hasCleanDressing(raw) === false`（有布就不拦，直接去包）；
 *   二、身上确实有可撕的布（`rippableWorn` / `rippable` 任一命中）才生效 ——
 *       没有布的时候让手去撕空气是浪费，那种情况仍按老路撤离；
 *   三、**只在僵尸还没贴上身子（> CONTACT_DIST 1.3 米）时生效**，并且只保持
 *       `keepStance`（不重发 combat_stance，避免把正在进行的长动作 abort 掉）。
 *       一旦贴到 1.3 米以内，本函数立刻返回 null，保命推搡/撤离照旧拿回方向盘
 *       —— 站着被咬比流血流得快，这一条一寸不让。
 *   另外它**不认自己是「正在跑什么动作」的唯一证据**：必须从 `state.currentActions`
 *   里真的读到一条撕布/包扎类的动作；读不到（还没起手，或动作已结束）就返回 null，
 *   一切照旧。这样安全底线不依赖「谁上一步发了什么」。
 *
 * ── 第 60 代：加急包扎排在贴身圈之前（本代保留，别回退）──────────
 * 第 58 代的实测轨迹（原文保留在下面「第 58 代的第二种死法」一节）：
 *   生命 73.9% 流血 4 处 有敷料 1 件 最近僵尸 0.41m
 *   → 生命 23.9% 流血 5 处 有敷料 1 件 最近僵尸 1.07m
 *   → 生命  0.2% 流血 5 处 有敷料 1 件 最近僵尸 10.31m   ← 僵尸早退了，人还是流干了
 *
 * 当时的诊断是「闸门太远（5 米）」，第 59 代加了加急线（3 处 / 60% / 35%）。
 * 真正的死角是两重叠加的：
 *   ① **位置**：urgentTreatStep 的调用点在 `if (info.nearest < ARM_REACH) {...}` 之后。
 *      只要最近僵尸在 1.7 米以内，圈内分支每帧提前 return，包扎那一行永远执行不到；
 *   ② **闸门**：它自己的判据写着 `info.nearest < clear` 就返回 null，加急档 clear = 2.0。
 *      哪怕把调用点挪到圈前面，1.7 米以内它仍然自己返回 null。
 * 落地：加急包扎整体挪到贴身圈之前；圈内改问「peel 还推得动吗」
 * （trackPeelProgress / peelStalled，连续 8 帧 ≈ 2 秒没进展才放行 bandage）；
 * 包完 TREAT_IN_POCKET_HOLD_FRAMES(8 帧) 内只 keepStance，不重发姿态。
 *
 * ── 第 61 代：空手时禁止 peel，只留最小限度的 shove ──────────────────
 * 第 59 代现场：木锤 condition 8/8 → 0/8 用了约一小时，**报废之后仍被当成「有武器」**，
 * guard 一帧接一帧续租 clear_pocket（peel）：15 次挥砍 / 24 次命中 / **零伤害**；
 * 人被自己那套推打顶着**漂了一百多米**；endurance 1.0 → 0.3；
 * 僵尸被推开 7~20 米，**30 秒后必然重连**，于是又推一次。
 *
 * 结论（写死）：**空手推打是最差的选项。** 它①零杀伤②烧耐力③造噪音，
 * 换来的只是 7~20 米距离 —— 30 秒后必然还回去。
 * **空手时唯一有效的动作是把距离拉到它看不见的地方**（lib/flee.js 的 unarmedExit）。
 *
 * ── 第 60 代的历史（咬伤可逆 + 敷料判据，本次没动，别回退）────────────
 * 一、**「伤口被咬就等死」是错的。** 第 59 代当场回读到：
 *      包扎前 Torso_Lower：bleeding:true, bitten:true, woundInfected:true, bandaged:false
 *      撕抹胸拿到干净 Base.RippedSheets → bandage{emergency:true} accepted →
 *      下一帧同一部位：bleeding:false, **bitten:false**, bandaged:true,
 *      pain 50.09 → 20.91（woundInfected 仍 true，那是要抗生素的另一件事）。
 *    现在 biteTreatStep：只有咬伤、血还厚时，僵尸 > 6 米就当场包。
 *
 * 二、**摘要那句「有敷料 N 件」不可信。** 同一帧摘要写「有敷料 2 件」，
 *    包里唯一两件是 Base.RippedSheetsDirty（脏布条）与 Base.DishCloth（抹布），
 *    bandage 回 queued:[] + untreatedForLackOfBandages —— 一件都用不上。
 *
 * ── 第 59 代的血账（那条活锁，第 60 代已堵）──────────────────────
 *   [-11.0s] 1.37m  guard -> nav_head {"dir":"N","dist":12,"run":true}   ← abort 掉 combat_stance
 *   [-10.8s] 0.93m  guard -> combat_stance clear_pocket                   ← abort 掉 nav_head
 *   [-9.3s]  1.55m  guard -> nav_head run:true                            ← 又一次 abort
 *   [-8.3s]  0.45m  guard -> combat_stance clear_pocket                   ← 又一次 abort
 *   距离全程在 0.15~1.82 米之间摆动，**每跨过一次 1.3 米就换一次分支**。
 *   对比同一套姿态在无人打扰时：0.89 米 → 4.85 米、只掉 0.4% 血。
 *   **手是有效的，被打断才致死。**
 *
 * ── 第 58 代的第二种死法（流血，比咬伤更安静）────────────────────
 *   [-14.7s] 生命 73.9%  流血 4 处  有敷料 1 件  最近僵尸 0.41m
 *   [-5.2s]  生命 23.9%  流血 5 处  有敷料 1 件  最近僵尸 1.07m
 *   [-0.2s]  生命  0.2%  流血 5 处  有敷料 1 件  最近僵尸 10.31m
 *   **结论：失血的时钟比僵尸的时钟快得多。**
 *
 * ── 仍然成立的铁律（一条都没放宽）─────────────────────────────────
 * 一、**ARM_REACH(1.7 米) 以内，只允许返回 combat_stance，绝不发 nav_head。**
 *     · 手里能致死 → grab_fight（续租 clear_pocket 打）—— 行为与上一代**完全一致**
 *     · 打不疼 / 空手 → **保命推搡**（unarmed_shove_keep_alive）
 *     · 被夹住 → 先试挣脱窗口（shove，也是姿态），然后仍然是姿态
 *     · 唯一例外：**加急包扎（bandage，不产生位移）**，且必须先过
 *       「peel 连续 2 秒没进展」这道闸；包完的 2 秒里只 keepStance，之后回到姿态
 *     · 其余一切 → 「继续持有姿态」，什么都不发
 * 二、**血流成河时，包扎优先于拉开距离。**（第 62 代再往前一步：**没布时，做布优先**）
 * 三、**只有咬伤时守 6 米这条线**（第 60 代）。
 * 四、**屋里关门就是安全**（第 63 代）：室内 + 威胁全部隔墙 = 不许发任何外出位移。
 * 五、**已经在跑的位移让给它跑完**（第 64 代）：身体在动 + 威胁没在收近 = 绝不重发。
 *
 * ── 保留的硬规则（别回退）────────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：绝不站桩换血（第 43~56 代）。
 * 三、只有 minDamage >= 0.9 的武器才允许 grab_fight_armed 贴脸打（第 55 代）。
 *    枪是 ranged，killPowerOf 恒 0 —— 这个口径正确，枪走 invokeFirearmBand 独立通路。
 *    ★ 空手分支一律排在 invokeFirearmBand **之后**。
 * 四、姿态靠**续租**维持，新鲜度只认自己下发的帧账 —— 绝不看 control.combat.stance。
 * 五、「有没有绷带」只认引擎字段（第 55 / 59 / 60 代血账）。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资、开枪全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸 —— 贴身圈的唯一边界
const CONTACT_DIST = 1.3;       // 米：僵尸在咬人，身体被顶住走不动（只用于统计与逃脱窗口）
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/**
 * 保命推搡的**持有窗口**（米）＝ ARM_REACH。
 *
 * 第 56 代：0.9 → 1.3（僵尸挤在门口时距离本来就在 0.4~1.1 米跳）。
 * 第 58 代：1.3 → 1.7（1.3~1.7 米是空洞，那里只能发 nav_head，而 1.56 米发 nav_head 的
 *           实测结果是距离崩到 0.39 米）。
 * 第 59 代：常量不动，**把闸门真的接上它**。
 * 第 61 代：名字从 PEEL_HOLD_DIST 的含义扩成「保命推搡的窗口」。
 */
const PEEL_HOLD_DIST = ARM_REACH;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。这也是「续租」的节拍。 */
const GLUE_HOLD_FRAMES = 4;
/**
 * 贴身持有最多这么多帧（4Hz → 6 秒）没有进展 —— 第 59 代把它降级成纯审计字段
 * （「没进展就投降」那条分支会掉进 nav_head，是活锁的一半来源）。
 */
const GLUE_HOLD_MAX = 24;
/** 持有窗口按**进展**续期：距离比本次持有的最小值又拉开这么多米，就重新起算。 */
const GLUE_PROGRESS_EPS = 0.3;
/** 没有进展时，先让普通撤离跑这么多帧（4Hz → 1 秒）再重新起算。 */
const GLUE_BREAK_GAP = 4;
/**
 * ★ 第 55 代：手里有致死武器、已经贴到 GRAB_DIST 以内 → 进 clear_pocket。
 * 最多连续这么多帧（4Hz → 5 秒）没有进展就让路，然后重新起算。
 */
const GRAB_FIGHT_MAX = 20;
const CORNERED_CROWD = 2;       // 贴身圈里挤这么多只 = 被夹住
const CORNERED_MIN_HEALTH = 10; // 低于这个血量就别还手了，先赌一把跑
/** 角斗的硬时限：最多连续这么多帧（4Hz → 2 秒）挂在 combat_stance 上。 */
const CORNERED_FIGHT_FRAMES = 8;
/** 强制脱离窗口：这么多帧里只许撤离，不许再续租战斗姿态。 */
const CORNERED_BREAK_FRAMES = 8;
/** 血量在这条线以下，即使被夹住也不许站桩硬换。 */
const CORNERED_FIGHT_MIN_HEALTH = 55;
/** 被抓住时的挣脱窗口。 */
const SHOVE_BREAK_FRAMES = 4;
const SHOVE_COOLDOWN_FRAMES = 8;
const FLEE_LINE = 5;            // 米：这条线以内都要撤离
const FLEE_COOLDOWN_FRAMES = 4;
const STANCE_STICKY_FRAMES = 8;
const FIGHT_MIN_HEALTH = 70;
/** 常规止血的安全距离（米）：没伤到要命的程度时，僵尸退这么远才值得站着包。 */
const TREAT_CLEAR_DIST = 5;
/**
 * ★★ 第 59 代：**失血加急的三条线**。
 *
 * 5 处流血的实测失血速度约 1.2% 生命/秒。一只僵尸从 4 米走到贴身要三秒。
 * 所以「等僵尸退到 5 米外再包」在重伤时是自杀。重伤时正确的取舍是**先包再跑**。
 */
const TREAT_URGENT_WOUNDS = 3;      // 未包扎流血 >= 3 处 = 加急
const TREAT_URGENT_HEALTH = 60;     // 生命 <= 60% = 加急
const TREAT_URGENT_CLEAR = 2.0;     // 加急时的安全距离（米）：基本只要求「嘴不在身上」
const TREAT_DESPERATE_HEALTH = 35;  // 生命 <= 35% = 拼命
const TREAT_DESPERATE_CLEAR = 8.0;  // 拼命时宁可站着包，僵尸多远都不许再换成逃跑
/** 加急止血的最短重发间隔（4Hz → 1 秒），避免每帧刷一条 bandage。 */
const TREAT_REISSUE_FRAMES = 4;
/**
 * ★★ 第 60 代补账：**贴身圈内的两条包扎闸门**。
 *
 * TREAT_PEEL_STALL_FRAMES —— 「peel 已经推不动」的判据（4Hz → 2 秒）。
 * TREAT_IN_POCKET_HOLD_FRAMES —— 圈内下发过 bandage 之后，这几帧**只持有姿态、
 *   不重发 combat_stance**（4Hz → 2 秒），否则会 abort 掉正在跑的 bandage。
 */
const TREAT_PEEL_STALL_FRAMES = 8;
const TREAT_IN_POCKET_HOLD_FRAMES = 8;
/**
 * ★★ 第 60 代：**包咬伤的安全距离（米）**。bitten 是可逆字段（干净布条包上就 true→false），
 * >= 6 米就动手；与撤离线（<= 5 米）刻意不重叠。
 */
const BITE_TREAT_CLEAR = 6.0;
const STUCK_FRAMES = 8;         // 上一脚过了这么多帧才有资格判「跑不动」
const STUCK_MOVE = 1.2;         // 位移少于这么多格 = 基本没挪
const STUCK_TTL = 48;           // 拉黑的有效帧数
/** 航向锁存的有效帧数（4Hz → 8 秒）：逃生一旦选定方向就咬住它。 */
const FLEE_HEADING_TTL = 32;
/** 威胁趋势：这么多帧里最近距离缩水超过 CLOSING_EPS 米 = 真的在逼近。 */
const CLOSING_FRAMES = 6;
const CLOSING_EPS = 0.4;
/** 自己刚下发的撤离在这么多帧内算「还是我在跑」——只认自己的账。 */
const OWN_MOVE_FRAMES = 2;
const LOW_ENDURANCE_TAG = "low_endurance_walk";
/** 贴身（<= ARM_REACH）强制步行的标记。 */
const GRAB_WALK_TAG = "grab_walk";
/** 握着上膛的枪、僵尸落在枪的交战带里 → 把方向盘让给上层技能。 */
const GUN_ENGAGE_REASON = "gun_hold_fire_band";

/* ── 第 61 代：空手那两条路的记账口径（都是审计字段，判据只看距离）── */

/**
 * 一段贴合里最多承认几次「保命推搡」（4Hz → 3 次 ≈ 3 秒）。
 * 它不是安全闸门（安全闸门只有距离），而是**审计闸门**：
 * 超过这个数就换成 unarmed_shove_capped_keep_alive 记账。
 */
const UNARMED_SHOVE_BUDGET = 3;
/** 空手脱离的最小重发间隔（4Hz → 1 秒）：让正在跑的那 16~20 格走完。 */
const UNARMED_EXIT_GAP_FRAMES = 4;
/** 空手脱离的两个原因标记（黑盒 + 观众都能直接看懂跑没跑）。 */
const UNARMED_EXIT_RUN = "unarmed_exit_run";
const UNARMED_EXIT_WALK = "unarmed_exit_walk";

/* ── ★★ 第 64 代：**已经在跑的位移让给它跑完** ───────────────────── */

/**
 * 这一帧「身体本来就在动、而且威胁没在收近」时写进 reason 的唯一标记。
 * 黑盒对账：出现 motion_already_running 就说明这一帧 guard **没有**下发 nav_head，
 * 正在跑的那段位移（不管是谁发的）不会被 preempt 掉。
 */
const MOTION_ALREADY_RUNNING = "motion_already_running";

/**
 * 移动状态的「已经结束」词表：这些值一律**不算**在动。
 *
 * 现场（本代 inspect_raw）：state.activeMove 只有 {status} 一个字段，
 * 停着的时候是 "idle"；nav 跑完时 control.navigator.status 是 "arrived"
 * （control.events 里对应 nav_arrived + headShortfall 0.45 那一笔）。
 * 旧判据是 `status !== "idle"` —— 于是 "arrived" 被当成「还在跑」，
 * 到达之后还会多闭嘴一帧。这里改成「只认明确的结束态」，未知词一律当在动
 * （宁可少发一脚，也不许把正在跑的位移顶掉）。
 */
const MOVE_DONE_STATUS = /^(idle|arrived|reached|failed|done|finished|stopped|stopping|cancelled|canceled|complete|completed|aborted|blocked|none|null)$/i;

/**
 * ★★ 第 64 代：**「空手脱离」锁存态在 memo 里的键** —— 与 reflex/tactics.js 的
 * GUARD_CLOSE_MODE_KEY / GUARD_CLOSE_MODE_EXIT 逐字同一份。
 *
 * 现场：tactics 的 guardInExitMode 一直在读 memo.guardCloseMode === "exit"，
 * 而全仓没有任何地方写过这个键，那条让路闸从落地起就是死的。
 * 本代由 unarmedExitStep 在**真正下发脱离动作**时写 "exit"，
 * 并由 clearCloseModeIfSettled 在两个条件下清成空串（见那个函数的注释）。
 */
const GUARD_CLOSE_MODE_KEY = "guardCloseMode";
const GUARD_CLOSE_MODE_EXIT = "exit";

/* ── ★★ 第 63 代：室内安全窗口（门一关视线就断）────────────────────── */

/**
 * 「室内 + 威胁全部隔墙」时写进 reason 的唯一标记。
 * 黑盒靠它核对：出现 indoor_walled_off_hold 就是 guard **主动闭嘴**，
 * 把方向盘让给技能去翻柜子 / 搬东西 / 包扎；出现 indoor_walled_off_exit_blocked
 * 就是「本来会发 unarmed_exit_run，被这道闸挡下来了」。
 */
const INDOOR_HOLD_REASON = "indoor_walled_off_hold";
const INDOOR_BLOCK_REASON = "indoor_walled_off_exit_blocked";
/** 同一条浮字的重发间隔（4Hz → 2 秒一条），避免每帧刷。 */
const INDOOR_HOLD_LOG_FRAMES = 8;

/* ── ★★ 第 62 代：流血加急时，「做布」这只手不许被打断 ────────────── */

/**
 * 撕布 / 包扎类动作的名字特征（引擎写进 state.currentActions 的 type / className / name）。
 * 只用来回答一个问题：「我现在手上是不是正在做布 / 正在包？」——
 * 判错方向的代价是**放弃一个正在止血的动作**，所以宁可宽一点也要认出来。
 */
const CRAFT_ACTION_HINT =
  /rip|tear|cloth|sheet|bandage|dressing|craft|fabric|撕|布条|绷带/i;

/**
 * 身上有没有**可以撕成干净布条**的东西（引擎字段，不猜名字）：
 *   · item.rippable —— 容器里 / 手上就写着能撕；
 *   · item.rippableWorn —— 穿在身上、能撕下来（第 59 代实测一件长袖T恤撕出 4 条）。
 * 只看这两面旗，别的一律不算：这是唯一一份判据。
 */
function hasRippableCloth(raw) {
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items)
    ? raw.inventory.items
    : [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    if (typeof item.rippable === "string" && item.rippable !== "") return true;
    if (typeof item.rippableWorn === "string" && item.rippableWorn !== "") return true;
    if (item.rippable === true || item.rippableWorn === true) return true;
  }
  return false;
}

/**
 * 手上是不是**真的**正在做布 / 正在包。
 * 只读 state.currentActions（引擎自己写的动作队列），读不到就是「没有」。
 * 返回那条动作的名字（给浮字与账本用），没有就返回空串。
 */
function runningCraftAction(raw) {
  const actions = raw && raw.state && raw.state.currentActions;
  if (!Array.isArray(actions)) return "";
  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    if (!action || typeof action !== "object") continue;
    const label = String(action.type || action.className || action.name || action.actionType || "");
    if (label === "") continue;
    if (CRAFT_ACTION_HINT.test(label)) return label;
  }
  return "";
}

/**
 * 距离写成一格小数，只给浮字与账本用；量不到返回空串。
 *
 * ★ 第 63 代补：criticalCraftStep 从第 62 代起就在调 metresText(...)，
 *   而本文件从来没有定义过它 —— 只有在「流血加急 + 没干净敷料 + 手上真在做布 +
 *   已过浮字节流」的那一帧才会抛 ReferenceError，而那正是第 62 代最需要
 *   guard 闭嘴的一条路径。现在这里只放唯一一份实现。
 */
function metresText(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/**
 * ★★ 第 62 代：**流血加急 + 没有干净敷料 + 手上正在做布 → 谁都不许碰方向盘。**
 *
 * 这一支存在的全部理由写在文件头「第 62 代」那一节：本代最后 20 秒，
 * 6 处流血、包里 0 件干净敷料，人起了手去撕衣服（stock_dressings），
 * 而 guard 自己在 -2.3 秒用 unarmed_exit_run 把它掐了 —— 掐一次是白撕一次，
 * 于是 bleeding 一路涨到 6 处、生命归零，**而僵尸从头到尾没咬到人**。
 *
 * 判据（六条全过才生效，缺一条都按老路走）：
 *   一、`bleedingCount >= TREAT_URGENT_WOUNDS` 或 `health <= TREAT_URGENT_HEALTH`；
 *   二、`hasCleanDressing(raw) === false` —— 有布的话 urgentTreatStep 早就去包了，
 *      根本轮不到这里；
 *   三、`hasRippableCloth(raw) === true` —— 身上真有布可撕；
 *   四、`runningCraftAction(raw) !== ""` —— 手上**真的**正在做（不猜）；
 *   五、`info.nearest > CONTACT_DIST`（1.3 米）—— 还没被咬住。贴着身子时
 *      站着不动比流血死得快，这一条是硬底线，一寸不让；
 *   六、重发节流 `CRAFT_GRACE_REISSUE_FRAMES`，避免每帧刷同一条浮字。
 *
 * 生效时只返回 `keepStance`（**绝不重发 combat_stance**）：
 * 重发姿态会把正在跑的撕布/包扎 abort 掉，那就是本代死亡的直接原因。
 */
function criticalCraftStep(memo, view, raw, info, health) {
  const wounds = bleedingCount(view, raw);
  const urgent = wounds >= TREAT_URGENT_WOUNDS || health <= TREAT_URGENT_HEALTH;
  if (!urgent) return null;
  if (hasCleanDressing(raw)) return null;               // 有布 → 交给 urgentTreatStep
  if (!hasRippableCloth(raw)) return null;              // 没布可撕 → 老路撤离
  const craft = runningCraftAction(raw);
  if (craft === "") return null;                        // 没在做 → 老路撤离
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest <= CONTACT_DIST) return null;        // 被咬住了 → 保命优先

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const last = Number(memo.guardCraftGraceFrame);
  if (Number.isFinite(last) && now - last < CRAFT_GRACE_REISSUE_FRAMES) {
    return keepStance("bleeding_craft_hold");
  }
  memo.guardCraftGraceFrame = now;

  return keepStance(
    "bleeding_craft_hold_counter_" + wounds + "_" + metresText(info.nearest) + "m"
  );
}

/** criticalCraftStep 的重发节流（4Hz → 2 秒一条浮字/账）。 */
const CRAFT_GRACE_REISSUE_FRAMES = 8;

/** 整帧唯一一次僵尸扫描：nearest / 贴身圈计数 / 最近那只的细节。 */
function scan(raw, view) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));

  let nearest = Infinity;
  let crowd = 0;
  let contact = 0;
  let best = null;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
    if (distance <= 2.5) crowd += 1;
    if (distance <= CONTACT_DIST) contact += 1;
    if (best === null || distance < best.distance) {
      best = {
        distance: distance,
        knockedDown: zombie.knockedDown === true,
        meleeReachable: zombie.meleeReachable === true,
      };
    }
  }

  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    nearest = threats.hostileNearest;
  }

  return { nearest: nearest, crowd: crowd, contact: contact, best: best };
}

function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

function healthOf(view, raw) {
  const rawHealth = Number(raw && raw.state && raw.state.bodyHealth);
  if (Number.isFinite(rawHealth)) return rawHealth;
  const v = Number(view && view.signals && view.signals.vitals && view.signals.vitals.health);
  return Number.isFinite(v) ? v : 100;
}

/**
 * ★★ 第 64 代改写：**身体到底是不是在跑一段位移 —— 不管这段位移是谁发的。**
 *
 * 旧实现只问 `state.activeMove.status !== "idle"`，两个毛病：
 *   ① 它只在 `activeMove` 一个字段上找证据，而 navigator 那边其实也写着状态；
 *   ② "arrived" / "reached" 这种**已经结束**的状态会被当成「还在动」，
 *      于是到达之后 guard 还会多闭嘴一帧。
 *
 * 新口径（本代）：
 *   一、state.activeMove.status 不是空串、也不在 MOVE_DONE_STATUS 里 → 在动；
 *   二、否则看 control.navigator：status 不在结束词表里 → 在动
 *       （navigator.blockedBy 非空 = 这一脚被挡死，明确**不算**在动，
 *        这样「身体证明挪不动 → 拉黑换方向」那套老机制照旧有效）。
 * 其余一律当「没在动」——guard 该发的照发。
 *
 * ★ 安全底线不依赖这个判据：本函数只决定 guard「要不要再发一脚」，
 *   贴身圈的所有分支都排在它前面，威胁一收近（closing）它立刻失效。
 */
function movingAlready(raw) {
  const move = raw && raw.state && raw.state.activeMove;
  const status = move && typeof move.status === "string" ? move.status.trim() : "";
  if (status !== "" && !MOVE_DONE_STATUS.test(status)) return true;

  const nav = raw && raw.control && raw.control.navigator;
  if (nav && typeof nav === "object") {
    const blocked = typeof nav.blockedBy === "string" ? nav.blockedBy.trim() : "";
    if (blocked === "") {
      const verb = typeof nav.status === "string" ? nav.status.trim() : "";
      if (verb !== "" && !MOVE_DONE_STATUS.test(verb)) return true;
    }
  }
  return false;
}

/** 这段正在跑的移动，是不是反射自己刚下发的那一脚（只认 2 帧内）。 */
function ownMoveRecent(memo, raw) {
  const frame = frameOf(raw);
  const last = Number(memo.guardFleeFrame);
  if (!Number.isFinite(frame) || !Number.isFinite(last)) return false;
  const age = frame - last;
  return age >= 0 && age <= OWN_MOVE_FRAMES;
}

/**
 * ★★ 第 64 代：**空手脱离锁存态的清账** —— 把 tactics 那条一直没接上的让路闸接活。
 *
 * reflex/tactics.js 的 guardInExitMode 读 memo.guardCloseMode === "exit"，
 * 而全仓从来没有写过这个键，那条闸从落地起就是死的。本代两点成对：
 *   · unarmedExitStep **真正下发脱离动作**时写 "exit"（见那一支）；
 *   · 这里在下面两个条件下清成空串，让 tactics 重新接手：
 *       一、贴身圈内（nearest < ARM_REACH）—— 脱离态结束，接下来归推搡 / 快打；
 *       二、最近僵尸 > FLEE_LINE（或量不到）**而且身体已经停下** —— 那一段腿跑完了。
 *
 * ★ 刻意**不**在「> FLEE_LINE 但身体仍在跑」时清：3.5~5 米这条缝正好是
 *   tactics 的 ENGAGE_LINE(3.5) 与 FLEE_LINE(5) 之间的地带，那一段腿还没走完，
 *   此时清掉锁存等于把本代修的互踢原地复活。
 */
function clearCloseModeIfSettled(memo, info, moving) {
  if (memo[GUARD_CLOSE_MODE_KEY] !== GUARD_CLOSE_MODE_EXIT) return;
  const nearest = info ? Number(info.nearest) : NaN;
  if (Number.isFinite(nearest) && nearest < ARM_REACH) {
    memo[GUARD_CLOSE_MODE_KEY] = "";
    return;
  }
  const outOfBand = !Number.isFinite(nearest) || nearest > FLEE_LINE;
  if (outOfBand && moving !== true) memo[GUARD_CLOSE_MODE_KEY] = "";
}

/**
 * 当前挂在身上的战斗姿态名（没有就是空串）。
 *
 * ★ 第 56 代警告：**这个字段只能用来显示，绝不能用来判断「姿态还在起作用」**。
 * combat_stance 带租约，租约到期身体就停了，可这个字段仍留着上一次写下的旧值。
 * 新鲜度一律看 memo 里「我自己上次下发是第几帧」。
 * （第 62 代给这条警告补了一个现场实例：见 lib/reach.js「残影门」一节。
 *   第 64 代再来一个：本代 control.combat 挂着 clear_pocket/peel/fused/too_many:4/
 *   retreatFrames 211，而 control.pocket 里 tracked:0、nearestStanding:null ——
 *   口袋是空的，那整套姿态全是残影。判据一个字都不许读它。）
 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死 —— 只管**近战**。
 * 唯一入口是 lib.weapon 的 canKillHeld(raw)（minDamage >= 0.9，枪一律 false）。
 *
 * 空手 / 武器报废（condition 0）在这里都是 false —— 第 61 代的空手分支全靠它分流。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib) return false;
  if (typeof lib.canKillHeld === "function") return lib.canKillHeld(raw) === true;
  if (typeof lib.usableForCombat === "function") return lib.usableForCombat(held) === true;
  return false;
}

/**
 * 第 61 代：取 lib/flee 里的**空手脱离**入口。
 *
 * lib 是**扁平命名空间**（knowledge/lib_namespace.md），所以先取扁平的 lib.unarmedExit，
 * 再退一步取 lib.flee.unarmedExit，两处都没有就返回 null —— 那意味着这一代拿不到空手判据，
 * 调用方退回上一代的老路（静默步行撤离），绝不自己另写一套阈值。
 */
function fleeApi() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return { unarmedExit: null };
  const nested = ns.flee && typeof ns.flee === "object" ? ns.flee : null;
  if (typeof ns.unarmedExit === "function") return { unarmedExit: ns.unarmedExit };
  if (nested !== null && typeof nested.unarmedExit === "function") {
    return { unarmedExit: nested.unarmedExit };
  }
  return { unarmedExit: null };
}

/**
 * ★★ 第 63 代：这一帧算不算「人在室内，而且所有威胁都被墙挡着」。
 *
 * **判据只有一份，住在 lib/threats.indoorSafe(raw)**；本文件绝不另写一份肉眼判断
 * （口径逐条写在 lib/threats.js 的 walledOffZombie：meleeReachable / sameRoom /
 *  楼层不同 / sameBuilding / visible / 贴身线 —— 贴身线还是从 lib/reach 取）。
 *
 * 取用顺序：扁平 lib.indoorSafe → 退一步 lib.threats.indoorSafe；
 * 两处都取不到、或调用抛错 → 返回 **false**（缺数据不许假装安全，老路撤离照走）。
 */
function indoorSafeOf(raw) {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return false;
  if (typeof ns.indoorSafe === "function") {
    try {
      return ns.indoorSafe(raw) === true;
    } catch (error) {
      return false;
    }
  }
  const nested = ns.threats && typeof ns.threats === "object" ? ns.threats : null;
  if (nested !== null && typeof nested.indoorSafe === "function") {
    try {
      return nested.indoorSafe(raw) === true;
    } catch (error) {
      return false;
    }
  }
  return false;
}

/**
 * ★★ 第 63 代的唯一出口：**室内安全窗口。**
 *
 * 现场证据与取舍写在文件头「第 63 代」那一节，这里只写判据顺序：
 *   一、`info.nearest` 必须是真数字（说不清就不抢方向盘）；
 *   二、`info.nearest >= ARM_REACH` —— 贴身圈归下面那一段处理，
 *      这一档一寸不让（推搡 / grab_fight / 撤离逐字不变）；
 *   三、`lib.threats.indoorSafe(raw) === true` —— 人在室内、而且**每一只**僵尸
 *      都被墙挡着（visible:false / sameBuilding:false / 别的楼层，且没有一只
 *      同屋、够得到、或贴着窗）；
 *   四、浮字节流 INDOOR_HOLD_LOG_FRAMES，避免每帧刷同一条。
 *
 * 生效时返回 keepStance（interrupt:false + action:null）＝ 这一帧什么都不发：
 * 门一关视线就断，这是世界里唯一能让空手角色重新拿到安全窗口的机制，
 * 而进屋翻柜子、搬货架上的武器、撕布包扎，全都发生在这一帧之后。
 */
function indoorHoldStep(memo, raw, info) {
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest < ARM_REACH) return null;          // 贴身圈：让下面的保命分支接手
  if (!indoorSafeOf(raw)) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const last = Number(memo.guardIndoorHoldFrame);
  const fresh = Number.isFinite(last) && now - last < INDOOR_HOLD_LOG_FRAMES;
  memo.guardIndoorHoldFrame = now;
  if (fresh) return keepStance(INDOOR_HOLD_REASON);

  return keepStance(INDOOR_HOLD_REASON + "_" + metresText(info.nearest) + "m");
}

/**
 * 上膛的枪在场时，不许拿撤离命令去顶它（第 58 代新增，本版保留）。
 *
 * 握着已上膛的霰弹枪和 25 发子弹，一只僵尸从 1.56 米贴到 0.39 米把血咬到 27%，
 * 一枪没放。原因不是没有枪，是**枪在近战判据里等于空手**（这条口径正确、必须保留），
 * 于是 guard 在 3~5 米上一律发撤离命令，把任何开火尝试都顶掉。
 *
 * ★ 安全边界：这条**只在 2.5 米以外**生效（fireBand 自己会回 too_close），
 *   而 ARM_REACH 圈内的分支排在它前面，贴身保命那条路一寸都没动。
 * ★ 第 61 代：空手脱离（unarmedExitStep）排在它**之后** —— 握枪的人先看枪。
 * ★ 第 64 代：「已经在跑的位移」那条判据也排在它**之后**（先看枪，再看腿）。
 */
function invokeFirearmBand(raw, info) {
  if (typeof lib === "undefined" || !lib) return false;
  if (typeof lib.fireBand !== "function") return false;
  let band = "";
  try {
    band = String(lib.fireBand(raw, info.nearest) || "");
  } catch (error) {
    return false;
  }
  return band === "fire";
}

/** 威胁趋势：正数表示这一小段时间里距离缩水了多少米。 */
function threatDelta(memo, raw, nearest) {
  if (!Number.isFinite(nearest)) return 0;
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const prev = memo.guardThreatTrack;
  memo.guardThreatTrack = { d: nearest, frame: now };
  if (prev === null || typeof prev !== "object") return 0;
  const before = Number(prev.d);
  const then = Number(prev.frame);
  if (!Number.isFinite(before) || !Number.isFinite(then)) return 0;
  const span = now - then;
  if (span <= 0 || span > CLOSING_FRAMES) return 0;
  return before - nearest;
}

/**
 * 有没有**还敞着、会拖死人的**伤口 —— 只用来约束「非贴身」的还手。
 *
 * ★ 第 60 代改口径：**已经包上的咬伤不再算伤口**（bitten 是可逆的，已逐帧验证）。
 * 但**还在流血 / 还没包的咬伤**照旧一律拦住；
 * woundInfected 仍算（那是要抗生素的、真会持续掉血的状态），这条一个字没放宽。
 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    const bandaged = injury.bandaged === true;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bleeding === true && !bandaged) return true;
    if (injury.bitten === true && !bandaged) return true;
  }
  if (injuries.length > 0) return false;
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && (w.infected === true || ((w.bleeding === true || w.bitten === true) && w.bandaged !== true)));
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && w.bleeding === true && w.bandaged !== true);
}

/**
 * 数一数**还没包扎的流血伤口**有几处。
 *
 * 为什么要数而不是只判「有没有」：止血的紧迫程度完全由处数决定。
 * 1 处流血可以边退边等安全窗口；3 处以上必须立刻停下包，
 * 因为失血速度是叠加的（5 处实测约 1.2% 生命/秒，四分钟流干；
 * 第 62 代 6 处实测约 1.4% 生命/秒，40~50 秒流干）。
 *
 * 两个来源都看：raw.state.injuries（引擎原值，最权威）优先，
 * view.signals.wounds 兜底（软层压缩后的摘要）。
 */
function bleedingCount(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  let count = 0;
  let authoritative = false;
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    authoritative = true;
    if (injury.bleeding === true && injury.bandaged !== true) count += 1;
  }
  if (authoritative) return count;

  const wounds = (view && view.signals && view.signals.wounds) || [];
  if (!Array.isArray(wounds)) return 0;
  for (let i = 0; i < wounds.length; i += 1) {
    const wound = wounds[i];
    if (wound && wound.bleeding === true && wound.bandaged !== true) count += 1;
  }
  return count;
}

/**
 * ★★ 第 60 代：数一数**还没包扎的咬伤**有几处（bitten === true 且 bandaged !== true）。
 *
 * 第 59 代逐帧铁证（这是本函数存在的全部理由）：
 *   bandage{emergency:true} 之前 Torso_Lower: bleeding:true, bitten:true, bandaged:false
 *   → 撕出干净 Base.RippedSheets → bandage accepted →
 *   下一帧 Torso_Lower: bleeding:false, **bitten:false**, bandaged:true, pain 50.09 → 20.91。
 * 旧代码只数 bleeding，于是「只有咬伤、没在流血」的伤口一条分支都不会碰它。
 */
function biteCount(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  let count = 0;
  let authoritative = false;
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    authoritative = true;
    if (injury.bitten === true && injury.bandaged !== true) count += 1;
  }
  if (authoritative) return count;

  const wounds = (view && view.signals && view.signals.wounds) || [];
  if (!Array.isArray(wounds)) return 0;
  for (let i = 0; i < wounds.length; i += 1) {
    const wound = wounds[i];
    if (wound && wound.bitten === true && wound.bandaged !== true) count += 1;
  }
  return count;
}

/** 引擎显式说是脏的（名字 / 全名带 dirty / soiled）：引擎不收它当干净敷料。 */
const DIRTY_DRESSING_HINT = /dirty|soiled|bloody|血污|肮脏|脏/i;
/** 本地兜底只认这两种绷带类名字（抹布 / 洗碗布 / 毛巾一律不在里面）。 */
const CLEAN_DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|sterilized|绷带|创可贴|纱布|布条/i;

/**
 * 背包里到底有几件**引擎真的会用的干净敷料**（唯一入口，三层回退）。
 *
 * ★ 第 60 代改写（本代实测的现场账）：同一帧摘要写「有敷料 2 件」，
 *   而包里那两件是 `Base.RippedSheetsDirty`（脏布条）与 `Base.DishCloth`（抹布），
 *   bandage 回 queued:[] + untreatedForLackOfBandages —— 一件都用不上。所以：
 *     · 抹布（DishCloth / DishTowel / HandTowel / WashCloth）**不算**；
 *     · 脏的（名字带脏）**不算**；穿在身上的 base:bandage 贴图**不算**；
 *     · 用光的（drainable.usesLeft <= 0）**不算**。
 *
 * 三层顺序写死（lib 是扁平命名空间）：
 *   ① 扁平 `lib.carriedDressingCount(raw)`；② 逐件 `lib.isDressingItem`；
 *   ③ 本地兜底：只认绷带类名字 + 引擎 medical.canBandage，并排掉脏 / 贴图 / 用光。
 * 「取不到」时返回 0（宁可安静，也不许刷一发注定失败的 bandage）。
 */
function cleanDressingCount(raw) {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns !== null) {
    if (typeof ns.carriedDressingCount === "function") {
      try {
        const read = Number(ns.carriedDressingCount(raw));
        if (Number.isFinite(read)) return Math.max(0, read);
      } catch (error) {
        // 掉到下一层
      }
    }
    if (typeof ns.isDressingItem === "function") {
      const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
      let count = 0;
      try {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (!item) continue;
          if (ns.isDressingItem(item) !== true) continue;
          if (typeof ns.isDirtyDressing === "function" && ns.isDirtyDressing(item) === true) continue;
          count += 1;
        }
        return count;
      } catch (error) {
        // 掉到下一层
      }
    }
  }

  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  let count = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    // 穿在身上的一律不算：那是装备，不是手上能用的敷料。
    if (item.equipped === true) continue;
    // base:bandage 槽位 = 缠在身上的绷带贴图（第 20 代：被算成敷料，于是整条找布的路被关掉）。
    const clothing = item.clothing;
    const slot = clothing && typeof clothing === "object" ? String(clothing.bodyLocation || "") : "";
    if (slot !== "" && /bandage/i.test(slot)) continue;
    // 用光的布包不住伤口。
    const drainable = item.drainable;
    if (drainable && typeof drainable === "object") {
      const left = Number(drainable.usesLeft);
      if (Number.isFinite(left) && left <= 0) continue;
    }
    const text = String(item.fullType || "") + " " + String(item.name || "");
    if (DIRTY_DRESSING_HINT.test(text)) continue;
    const medical = item.medical;
    if (medical && medical.canBandage === true) {
      count += 1;
      continue;
    }
    if (CLEAN_DRESSING_HINT.test(text)) count += 1;
  }
  return count;
}

/** 手里有没有一件引擎真的会用的干净敷料 —— hasCleanDressing 的唯一实现。 */
function hasCleanDressing(raw) {
  return cleanDressingCount(raw) > 0;
}

/** 非贴身还手：血量够、伤口干净、武器真能打死东西、只一只、且已在近战距离。 */
function mayTradeBlows(view, raw, info) {
  if (info.crowd > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  if (!canKillNow(raw)) return false;
  const best = info.best;
  if (best === null) return false;
  return best.meleeReachable === true || best.knockedDown === true || best.distance <= 1.2;
}

function stuckBook(memo, raw) {
  const frame = frameOf(raw);
  let book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") {
    book = {};
    memo.guardStuckDirs = book;
  }
  if (Number.isFinite(frame)) {
    for (const dir of Object.keys(book)) {
      const bannedAt = Number(book[dir]);
      if (!Number.isFinite(bannedAt) || frame - bannedAt > STUCK_TTL) delete book[dir];
    }
  }
  return book;
}

function anyBanned(memo, raw) {
  const book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  const frame = frameOf(raw);
  for (const dir of Object.keys(book)) {
    const bannedAt = Number(book[dir]);
    if (!Number.isFinite(frame)) return true;
    if (Number.isFinite(bannedAt) && frame - bannedAt <= STUCK_TTL) return true;
  }
  return false;
}

/** 账本存的是帧号数字，判据只许是「键存在」（第 49 代的老坑）。 */
function isBanned(memo, dir) {
  const book = memo && memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  return book[dir] !== undefined;
}

/**
 * 对账：上一脚发出去之后人到底挪没挪。
 * guardEscapeBlocked 是**持久锁存**，只有「真的挪动了」才清零。
 * 第 59 代起它只在 ARM_REACH 之外有意义（圈内不再发 nav_head）。
 */
function reconcileStuck(memo, raw) {
  const attempt = memo.guardEscapeAttempt;
  if (attempt === null || typeof attempt !== "object") return "";
  const dir = String(attempt.dir || "");
  if (dir === "") {
    memo.guardEscapeAttempt = null;
    return "";
  }
  const here = posOf(raw);
  if (here === null) return "";

  const dx = here.x - Number(attempt.x);
  const dy = here.y - Number(attempt.y);
  const moved = Math.sqrt(dx * dx + dy * dy);

  if (moved >= STUCK_MOVE) {
    delete stuckBook(memo, raw)[dir];
    memo.guardEscapeAttempt = null;
    memo.guardEscapeBlocked = false;
    return "";
  }

  const frame = frameOf(raw);
  const since = Number(attempt.frame);
  const elapsed = Number.isFinite(frame) && Number.isFinite(since) ? frame - since : NaN;
  if (!Number.isFinite(elapsed) || elapsed < STUCK_FRAMES) return "";

  stuckBook(memo, raw)[dir] = Number.isFinite(frame) ? frame : 0;
  memo.guardEscapeAttempt = null;
  memo.guardEscapeBlocked = true;
  return dir;
}

/** 逃生航向锁存 —— 不许每帧改主意（第 49 代：SW 冲到 4.79 米后改选 N，净位移为零）。 */
function headingOf(memo, raw, ranked, preferred) {
  const list = Array.isArray(ranked) ? ranked : [];
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const usable = (dir) => {
    if (typeof dir !== "string" || dir === "") return false;
    if (isBanned(memo, dir)) return false;
    return list.length === 0 || list.indexOf(dir) >= 0;
  };

  const head = memo.guardFleeHeading;
  if (head !== null && typeof head === "object") {
    const age = now - Number(head.frame || 0);
    if (usable(head.dir) && Number.isFinite(age) && age <= FLEE_HEADING_TTL) return head.dir;
  }

  let dir = "";
  if (usable(preferred)) dir = preferred;
  if (dir === "") {
    for (let i = 0; i < list.length; i += 1) {
      if (isBanned(memo, list[i])) continue;
      dir = list[i];
      break;
    }
  }
  if (dir === "" && list.length > 0) dir = list[0];
  if (dir === "") dir = typeof preferred === "string" && preferred !== "" ? preferred : "N";

  memo.guardFleeHeading = { dir: dir, frame: now };
  return dir;
}

/** 发出撤离意图并记账。同一条方向、仍然没挪动的重发不许刷新帧号。 */
function issueEscape(memo, raw, action) {
  const params = (action && action.params) || {};
  const ranked = lib.flee && typeof lib.flee.escapeRanked === "function"
    ? lib.flee.escapeRanked(raw, { banned: stuckBook(memo, raw) })
    : [];
  const dir = headingOf(memo, raw, ranked, String(params.dir || ""));

  const here = posOf(raw);
  if (here !== null) {
    const previous = memo.guardEscapeAttempt;
    let keep = false;
    if (previous && typeof previous === "object" && String(previous.dir || "") === dir) {
      const px = here.x - Number(previous.x);
      const py = here.y - Number(previous.y);
      keep = Math.sqrt(px * px + py * py) < STUCK_MOVE;
    }
    if (!keep) {
      const frame = frameOf(raw);
      memo.guardEscapeAttempt = {
        dir: dir,
        x: here.x,
        y: here.y,
        frame: Number.isFinite(frame) ? frame : 0,
      };
    }
  }
  return { name: "nav_head", params: Object.assign({}, params, { dir: dir }) };
}

/** 这一脚该冲还是该走 —— 唯一口径在 lib.flee.escapePace（背后是 lib/stamina）。 */
function paceOf(raw) {
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  if (!flee || typeof flee.escapePace !== "function") return { run: true, tag: "", endurance: null };
  let verdict = null;
  try {
    verdict = flee.escapePace(raw);
  } catch (error) {
    return { run: true, tag: "", endurance: null };
  }
  if (!verdict || typeof verdict !== "object") return { run: true, tag: "", endurance: null };
  if (verdict.run === false) {
    const tag = typeof verdict.tag === "string" && verdict.tag !== "" ? verdict.tag : LOW_ENDURANCE_TAG;
    return { run: false, tag: tag, endurance: verdict.endurance };
  }
  return { run: true, tag: "", endurance: verdict.endurance };
}

/**
 * 在 **ARM_REACH(1.7) 以内**无条件降成步行（第 59 代把门槛从 CONTACT_DIST 提上来）。
 *
 * 冲刺在贴身圈净位移为 0 这条已经实证三遍（1.56 / 1.37 / 1.55 米 → 0.39 / 0.45 米），
 * 省下的耐力留给真正的脱离。
 */
function paceForContact(pace, info) {
  if (pace && pace.run === false) return pace;
  if (!Number.isFinite(info.nearest) || info.nearest > ARM_REACH) return pace;
  return { run: false, tag: GRAB_WALK_TAG, endurance: pace ? pace.endurance : null };
}

function escapeReason(base, pace) {
  if (!pace || pace.run !== false || pace.tag === "") return base;
  return base + "|" + pace.tag;
}

function walkDistOf(flee) {
  if (flee && flee.CONSTANTS && Number.isFinite(flee.CONSTANTS.WALK_TILES)) {
    return flee.CONSTANTS.WALK_TILES;
  }
  return 8;
}

function applyPace(action, pace) {
  if (!action || !action.params || !pace || pace.run !== false) return action;
  if (action.params.run !== true) return action;
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  return {
    name: action.name,
    params: Object.assign({}, action.params, {
      run: false,
      dist: walkDistOf(flee),
    }),
  };
}

/** 切战斗姿态；同一姿态在粘滞窗口内不重复下发。 */
function stanceAction(memo, raw, reason) {
  const frame = frameOf(raw);
  const lastFrame = Number(memo.guardStanceFrame);
  const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
    ? true
    : frame - lastFrame >= STANCE_STICKY_FRAMES;
  if (!fresh) return { interrupt: true, reason: "", action: null };
  memo.guardStanceFrame = frame;
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 「继续持有姿态」的唯一出口（第 59 代新增）。
 *
 * 用途：ARM_REACH 圈内，所有需要「什么都不发、但也不许别人抢方向盘」的场合。
 * 返回 interrupt:false + action:null，意思是**这一帧不动作**，
 * 让上一次下发的 combat_stance 租约继续跑完 —— 而不是掉进「默认路径：能跑就跑」
 * 再发一个会 abort 姿态的 nav_head。
 *
 * ★ 第 62 代：criticalCraftStep 也走这条出口 —— 它会返回 interrupt:false，
 *   于是**不会**打断正在跑的长动作（撕布 / 包扎）。这是本代修 bug 的关键：
 *   keepStance 的语义是「我什么都不发」，不是「我发一个空的姿态」。
 * ★ 第 63 代：indoorHoldStep 走同一条出口 —— 门一关，技能拿方向盘去翻柜子。
 * ★ 第 64 代：motionHold（motion_already_running）也走同一条出口 ——
 *   这一帧绝不重发 nav_head，正在跑的那段位移继续跑。
 */
function keepStance(reason) {
  return { interrupt: false, reason: reason, action: null };
}

/**
 * 姿态续租的唯一出口（第 56 代）：距离上一次**由我自己**下发过去了多少帧。
 *
 * 这里刻意**不看** stanceOf(raw)。快照里的姿态名是上一次写下的旧值，租约到期后
 * 身体就停了，字段却还留着 "clear_pocket" —— 拿它判「还在跑」就是第 55 代那 10 秒不动。
 */
function stanceFresh(memo, slot, raw, window) {
  const frame = frameOf(raw);
  const last = Number(memo[slot]);
  if (!Number.isFinite(frame) || !Number.isFinite(last)) return false;
  const age = frame - last;
  if (age < 0) return false;
  return age < window;
}

/**
 * 按进展给持有窗口续期（保命推搡与 grab_fight 共用同一套算法，只是账本槽位不同）。
 * 返回 { since, closest }。距离比本次最小值得又拉开 GLUE_PROGRESS_EPS 米 = 真的在生效 → 重新起算。
 */
function renewHold(memo, sinceSlot, closestSlot, raw, nearest) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  let since = Number(memo[sinceSlot]);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo[sinceSlot] = now;
    memo[closestSlot] = nearest;
    return { since: now, closest: nearest };
  }

  let closest = Number(memo[closestSlot]);
  if (!Number.isFinite(closest) || closest <= 0) {
    memo[closestSlot] = nearest;
    closest = nearest;
  }
  if (nearest < closest) {
    memo[closestSlot] = nearest;      // 被拉近不是进展，只把基准下修
    closest = nearest;
  } else if (nearest >= closest + GLUE_PROGRESS_EPS) {
    memo[closestSlot] = nearest;      // 真的拉开了：续期
    memo[sinceSlot] = now;
    since = now;
  }
  return { since: since, closest: closest };
}

/**
 * ★★ 第 60 代补账（一）：**peel 到底有没有在把距离拉开** —— 每帧记一次账。
 *
 * 为什么不能直接读 renewHold 的 since：圈内 `info.contact === 0` 时
 * clearContactLedgers 每帧把 guardGlueSince 清零（那个清零是为了推搡预算，动机没错），
 * 于是「1.3~1.7 米跟进但不挨身」这种最常见的画面里，持有窗口每帧重启、
 * 进展时钟永远是 0 —— 包扎闸门就成了第二个死角。
 *
 * 所以进展账单独记一份，语义与 renewHold 逐字一致，但**只在一段贴合真的结束
 * （越过 FLEE_LINE 5 米）时才清空** —— 2 秒的等待不会因为距离在 1.7 米上下
 * 来回跳而被无限续命，那正是第 59 代活锁的形态。
 */
function trackPeelProgress(memo, raw, info) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const nearest = info.nearest;

  if (!Number.isFinite(nearest) || nearest > FLEE_LINE) {
    memo.guardPeelProgress = null;      // 真的脱开了：下一段贴合重新先给 peel 2 秒
    return;
  }

  const book = memo.guardPeelProgress;
  if (book === null || typeof book !== "object") {
    memo.guardPeelProgress = { closest: nearest, frame: now };
    return;
  }

  const closest = Number(book.closest);
  if (!Number.isFinite(closest) || closest <= 0 || !Number.isFinite(Number(book.frame))) {
    memo.guardPeelProgress = { closest: nearest, frame: now };
    return;
  }

  if (nearest < closest) {
    book.closest = nearest;             // 被拉近不是进展，只把基准下修
  } else if (nearest >= closest + GLUE_PROGRESS_EPS) {
    book.closest = nearest;             // 真的拉开了：进展时钟续期
    book.frame = now;
  }
  // 中间带什么都不改 —— 差值不涨 = 没进展。
}

/**
 * ★★ 第 60 代补账（二）：圈内的包扎闸门 —— **peel 连续 TREAT_PEEL_STALL_FRAMES 帧没进展**。
 *
 * 没有账本 = 这一帧没有 peel 在跑（没什么可打断的）→ 允许包。
 * 有账本但进展在 2 秒内 → 优先续租姿态，包扎让路。
 */
function peelStalled(memo, raw, now) {
  const book = memo.guardPeelProgress;
  if (book === null || typeof book !== "object") return true;
  const since = Number(book.frame);
  if (!Number.isFinite(since)) return true;
  if (since > now) return false;
  return now - since >= TREAT_PEEL_STALL_FRAMES;
}

/** 刚在圈内下发过包扎 → 这几帧只持有姿态，别重发 combat_stance 把它 abort 掉。 */
function treatHoldFresh(memo, raw) {
  const frame = frameOf(raw);
  const last = Number(memo.guardTreatFrame);
  if (!Number.isFinite(frame) || !Number.isFinite(last)) return false;
  const age = frame - last;
  return age >= 0 && age < TREAT_IN_POCKET_HOLD_FRAMES;
}

/**
 * ★★ 第 55 代的核心：**手里有致死武器、已经贴到 GRAB_DIST 以内 → 打，不跑。**
 * 姿态靠续租维持，每 GLUE_HOLD_FRAMES 帧重下一次（等于续租，不是新动作）。
 *
 * ★ 第 61 代：这一段在 lethal === false 时**一个字都没变**（!lethal 直接 null）。
 */
function grabFightWhenArmed(memo, raw, info, lethal) {
  if (!lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGrabFightNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  const hold = renewHold(memo, "guardGrabFightSince", "guardGrabFightBest", raw, info.nearest);

  if (now - hold.since > GRAB_FIGHT_MAX) {
    memo.guardGrabFightSince = now;
    memo.guardGrabFightBest = info.nearest;
    memo.guardGrabFightNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceFresh(memo, "guardGrabFightFrame", raw, GLUE_HOLD_FRAMES)) {
    return keepStance("grab_fight_hold");
  }
  memo.guardGrabFightFrame = now;
  memo.guardStanceFrame = now;
  return {
    interrupt: true,
    reason: "grab_fight_armed",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * ★★ 第 61 代：**空手（或武器已报废）贴身时只许「最小限度的保命推搡」，不许 peel 循环。**
 *
 * 为什么把 peel 换掉（第 59 代一整代的死因，逐帧铁证）：
 *   木锤 condition 8/8 → 0/8 用了约一小时，**报废之后仍被当成有武器**，
 *   这里原本一帧接一帧无条件续租 clear_pocket：
 *   15 次挥砍 / 24 次命中 / **零伤害**，人被推着漂了一百多米，
 *   endurance 1.0 → 0.3，僵尸被推开 7~20 米后 30 秒必然重连 → 又推一次。
 *
 * 但**救命底线一寸不让**：最近僵尸仍 <= PEEL_HOLD_DIST(1.7 米) 时，
 * 身体在这一圈里挪不出净位移，唯一能换到距离的手就是推搡。所以这里
 * **仍然下发 combat_stance**，只是口径改了：它叫「保命推搡」。
 *
 * ★ 第 64 代：这一支一个字没动，而且排在「已经在跑的位移」那条判据**之前** ——
 *   贴到 1.7 米以内时永远先走这里。
 */
function unarmedShoveStep(memo, raw, info, lethal) {
  if (lethal) return null;                                        // 有致死武器走 grab_fight
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest > PEEL_HOLD_DIST) return null;                 // 圈外归 unarmedExitStep

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  renewHold(memo, "guardGlueSince", "guardGlueClosest", raw, info.nearest);

  if (stanceFresh(memo, "guardUnarmedFrame", raw, GLUE_HOLD_FRAMES)) {
    return keepStance("unarmed_shove_hold");
  }

  memo.guardUnarmedFrame = now;
  memo.guardStanceFrame = now;
  const pushes = Number(memo.guardUnarmedPushes);
  const count = (Number.isFinite(pushes) ? pushes : 0) + 1;
  memo.guardUnarmedPushes = count;

  return {
    interrupt: true,
    reason: count > UNARMED_SHOVE_BUDGET
      ? "unarmed_shove_capped_keep_alive"
      : "unarmed_shove_keep_alive",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * ★★ 第 61 代：**空手脱离** —— ARM_REACH(1.7) ~ FLEE_LINE(5) 这一段唯一允许的位移。
 *
 * 判据只有一份，住在 lib/flee.js：
 *   · 扇区必须 zombies === 0 且 clearDist >= UNARMED_CLEAR_MIN(10)；
 *   · 一脚 16~20 格；endurance > 0.35 才许跑，否则静默步行。
 * 本函数只负责「什么时候发」：限流 UNARMED_EXIT_GAP_FRAMES，
 * 并把 memo.guardFleeFrame 写成**帧号**（与 tactics 的让路闸共用同一把尺子）。
 *
 * ★ 第 62 代：调用点前面加了 criticalCraftStep —— 流血加急且手上正在做布时，
 *   这里根本不会被问到（那一支先 return keepStance 了）。
 * ★★ 第 63 代：**门口多了一道闸** —— 室内且威胁全部隔墙时一律不发（见下面那两行）。
 *   现场铁证：进屋关门之后紧接着的一次 unarmed_exit_run 把人从 x=2134 推回 x=2139.45、
 *   isOutside 变回 true，正在跑的 transfer_item 被 abort（连发两次都只回 accepted）。
 *   这一支叫「走到它看不见的地方」，可人已经在它看不见的地方了 ——
 *   在屋里发它只会把刚关上的门重新推开，把唯一的安全窗口摔了。
 * ★★ 第 64 代：**真正下发动作的那一行补写 memo.guardCloseMode = "exit"**。
 *   reflex/tactics.js 的 guardInExitMode 一直读这个键，而全仓从来没写过它 ——
 *   那条「guard 正在跑空手脱离，tactics 别另挑方向」的让路闸从落地起就是死的。
 *   这里写、clearCloseModeIfSettled 清，才是完整的一对。
 */
function unarmedExitStep(memo, raw, info, lethal) {
  if (lethal) return null;
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest < ARM_REACH) return null;      // 贴身圈内 nav_head 净位移为 0
  if (info.nearest > FLEE_LINE) return null;      // 5 米外归 reflex/motion

  /* ★★ 第 63 代：室内 + 威胁全隔墙 → 不许发「走到它看不见的地方」（它已经看不见我了）。 */
  if (indoorSafeOf(raw)) {
    const frame = frameOf(raw);
    const now = Number.isFinite(frame) ? frame : 0;
    const last = Number(memo.guardIndoorBlockFrame);
    memo.guardIndoorBlockFrame = now;
    if (!(Number.isFinite(last) && now - last < INDOOR_HOLD_LOG_FRAMES)) {
      return keepStance(INDOOR_BLOCK_REASON + "_" + metresText(info.nearest) + "m");
    }
    return null;
  }

  const api = fleeApi();
  if (api.unarmedExit === null) return null;      // 取不到判据 → 退回上一代的老路

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const last = Number(memo.guardUnarmedExitFrame);
  if (Number.isFinite(last) && now - last < UNARMED_EXIT_GAP_FRAMES) return null;

  let action = null;
  try {
    action = api.unarmedExit(raw);
  } catch (error) {
    return null;
  }
  if (!action || typeof action !== "object") return null;
  if (!action.params || typeof action.params.dir !== "string" || action.params.dir === "") return null;

  memo.guardUnarmedExitFrame = now;
  memo.guardFleeFrame = frame;                    // 帧号：tactics 的 guardEscapeRecently 用的就是它
  memo.guardUnarmedPushes = 0;                    // 这一段贴合已经结束
  /** ★★ 第 64 代：把「空手脱离锁存态」真的写下去 —— tactics 的让路闸读的就是这个键。 */
  memo[GUARD_CLOSE_MODE_KEY] = GUARD_CLOSE_MODE_EXIT;

  return {
    interrupt: true,
    reason: action.params.run === true ? UNARMED_EXIT_RUN : UNARMED_EXIT_WALK,
    action: action,
  };
}

/** 第 50 代：被「抱住」且打不疼、身体又证明挪不动时的挣脱窗口。 */
function shoveToFree(memo, raw, info, lethal, noRoute) {
  if (lethal) return null;
  if (noRoute !== true) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > CONTACT_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const next = Number(memo.guardShoveNext);
  if (Number.isFinite(next) && now < next) return null;

  memo.guardShoveNext = now + SHOVE_BREAK_FRAMES + SHOVE_COOLDOWN_FRAMES;
  memo.guardShoveFrame = now;
  memo.guardStanceFrame = Number.isFinite(frame) ? frame : memo.guardStanceFrame;
  return {
    interrupt: true,
    reason: "grabbed_shove_free",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/** 角斗的帧账本：打 CORNERED_FIGHT_FRAMES 帧，就必须进脱离窗口。 */
function corneredPhase(memo, raw) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  let book = memo.guardCornered;
  if (book === null || typeof book !== "object") {
    book = { since: now, breakUntil: -1 };
    memo.guardCornered = book;
  }

  const breakUntil = Number(book.breakUntil);
  if (Number.isFinite(breakUntil) && now < breakUntil) return "break";

  let since = Number(book.since);
  if (!Number.isFinite(since) || since < 0 || since > now) {
    book.since = now;
    since = now;
  }
  if (now - since >= CORNERED_FIGHT_FRAMES) {
    book.breakUntil = now + CORNERED_BREAK_FRAMES;
    book.since = now + CORNERED_BREAK_FRAMES;
    return "break";
  }
  return "fight";
}

/**
 * ★★ 失血加急止血（第 59 代立判据，第 60 代补上贴身圈这一半）。
 *
 * 第 58 代最后 4 分钟的逐帧遥测（这是本条存在的全部理由）：
 *   13:39  90.5%  流血 2 处  有敷料 1 件  僵尸 0.47m
 *   13:40  62.0%  流血 5 处  有敷料 1 件  僵尸 0.50m
 *   13:43  13.2%  流血 5 处  有敷料 1 件  僵尸 5.10m ← 直到这一刻才过 5 米线
 *   13:43   0.2%  流血 5 处  有敷料 1 件  僵尸 10.31m
 *
 * 也就是说：**敷料一直带在身上，僵尸也早就退了，人是流血流死的。**
 * 这一支的取舍是显式的：跑不治流血，包能。所以
 *   · 流血 >= 3 处，或生命 <= 60%  → 只要僵尸不在 2 米以内就先包；
 *   · 生命 <= 35%                  → 8 米以内一律先包，宁可站着挨一下也不许再跑。
 *
 * ★ 第 60 代补的第二半：**1.7 米以内（贴身圈）也要能包**。
 * ★ 第 62 代：`!hasCleanDressing → return null` 这一句后面紧跟着 criticalCraftStep，
 *   专门处理「想包但没布」的那一档 —— 本代就是死在这个缝里的（见文件头）。
 */
function urgentTreatStep(memo, view, raw, info, health) {
  const wounds = bleedingCount(view, raw);
  if (wounds <= 0) return null;
  if (!hasCleanDressing(raw)) return null;

  const desperate = health <= TREAT_DESPERATE_HEALTH;
  const urgent = desperate || wounds >= TREAT_URGENT_WOUNDS || health <= TREAT_URGENT_HEALTH;
  if (!urgent) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const inPocket = Number.isFinite(info.nearest) && info.nearest < ARM_REACH;
  if (inPocket) {
    // 贴身圈内：先让 peel 有机会，只有它连续 2 秒拉不开距离才把这几帧让给包扎。
    if (!peelStalled(memo, raw, now)) return null;
  } else {
    // 圈外沿用第 59 代的两条距离闸门（加急 2 米 / 拼命 8 米），一个字没改。
    const clear = desperate ? TREAT_DESPERATE_CLEAR : TREAT_URGENT_CLEAR;
    if (!Number.isFinite(info.nearest) || info.nearest < clear) return null;
  }

  const next = Number(memo.guardTreatNext);
  if (Number.isFinite(next) && now < next) return null;
  memo.guardTreatNext = now + TREAT_REISSUE_FRAMES;
  // 圈内这一包会顶掉姿态：接下来的几帧先别抢回去，等它跑完再续租 clear_pocket。
  if (inPocket) memo.guardTreatFrame = now;

  return {
    interrupt: true,
    reason: (inPocket
      ? "bleeding_in_pocket_treat_"
      : (desperate ? "bleeding_desperate_treat_" : "bleeding_urgent_treat_")) + wounds,
    action: { name: "bandage", params: { emergency: true } },
  };
}

/**
 * ★★ 第 60 代：**包咬伤**。`bitten:true` 是可逆的，只要干净敷料、只要够安全。
 *
 * 逐帧铁证（第 59 代当场）：
 *   包扎前 Torso_Lower: bleeding:true, bitten:true, woundInfected:true, bandaged:false, pain:50.09
 *   用脏布条 → bandage 回 queued:[] + untreatedForLackOfBandages（引擎不收脏的）
 *   撕抹胸得到干净 Base.RippedSheets → bandage accepted →
 *   下一帧同一部位 bitten:false, bleeding:false, bandaged:true, pain 50.09 → 20.91
 *
 * 这一支只做三件事：有未包的咬伤、有引擎真会用的干净敷料、最近僵尸 >= 6 米。
 */
function biteTreatStep(memo, view, raw, info) {
  const bites = biteCount(view, raw);
  if (bites <= 0) return null;
  if (!hasCleanDressing(raw)) return null;
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest < BITE_TREAT_CLEAR) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const next = Number(memo.guardBiteTreatNext);
  if (Number.isFinite(next) && now < next) return null;
  memo.guardBiteTreatNext = now + TREAT_REISSUE_FRAMES;

  return {
    interrupt: true,
    reason: "bite_treat_" + bites,
    action: { name: "bandage", params: { emergency: true } },
  };
}

/** 第 48 代：UI 平面兜底 —— 本帧第一件事。 */
function uiInterrupt(raw, memo) {
  if (typeof lib === "undefined" || !lib || !lib.ui) return null;
  const reflex = lib.ui.uiReflex;
  if (typeof reflex !== "function") return null;

  let verdict = null;
  try {
    verdict = reflex(raw, memo);
  } catch (error) {
    return null;
  }
  if (!verdict || typeof verdict !== "object") return null;

  const action = verdict.action;
  if (!action || typeof action !== "object") return null;
  if (typeof action.name !== "string" || action.name === "") return null;

  return { interrupt: true, reason: "ui_blocked", action: action };
}

/** 接触解除：所有贴身的账本清空，下次重新算。 */
function clearContactLedgers(memo) {
  memo.guardCornered = null;
  memo.guardEscapeBlocked = false;
  memo.guardFleeHeading = null;
  memo.guardShoveNext = 0;
  memo.guardGlueSince = 0;
  memo.guardGlueFrame = 0;
  memo.guardGlueNext = 0;
  memo.guardGlueClosest = 0;
  memo.guardGrabFightSince = 0;
  memo.guardGrabFightFrame = 0;
  memo.guardGrabFightNext = 0;
  memo.guardGrabFightBest = 0;
  /** 第 61 代：一段贴合结束 → 保命推搡的预算重新算。 */
  memo.guardUnarmedPushes = 0;
  memo.guardUnarmedFrame = 0;
  /**
   * ★ 第 60 代：guardPeelProgress / guardTreatFrame 刻意**不在这里清**。
   * 进展账要跨过「1.3~1.7 米跟进但不挨身」这种 contact === 0 的帧才说得清算不算空转，
   * 它只由 trackPeelProgress 在真正脱开（> FLEE_LINE）时清空。
   */
}

export function step(view, raw, mem) {
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。
  const uiBlocked = uiInterrupt(raw, memo);
  if (uiBlocked !== null) return uiBlocked;

  const info = scan(raw, view);
  const health = healthOf(view, raw);
  const lethal = canKillNow(raw);
  const closing = threatDelta(memo, raw, info.nearest) > CLOSING_EPS;
  const pace = paceForContact(paceOf(raw), info);

  /**
   * ★★ 第 64 代：**判据从「只认我自己刚下发的那一脚」放宽到「任何来源的位移」。**
   *
   *   ownMove = movingAlready(raw) && (ownMoveRecent(memo, raw) || !closing)
   *
   * 含义：身体正在跑一段位移，而且最近 6 帧里最近僵尸的距离没有缩水超过
   * CLOSING_EPS(0.4) 米 —— 这一帧 guard **绝不重发 nav_head**，把这段位移
   * 让给它跑完（不管它是谁发的：本文件的空手脱离，还是 skills/march.js 的路线）。
   * 一旦威胁真的在收近（closing）或者身体停了（movingAlready 为 false），
   * 立刻按原样拿回方向盘。
   *
   * 现场（文件头「第 64 代」那一节）：x 2243→2264→2278→2277 摆动四十分钟，
   * 每次伴随「打断了一个正在进行的长动作 unarmed_exit_run」，
   * control.events 里连续三组 release:preempted + intent:navigate/head plan=started，
   * 间隔约 700ms。位移被自己人反复 abort 的净产出是零，
   * 而僵尸的走路速度并不会因为我们 abort 而变慢。
   */
  const moving = movingAlready(raw);
  const ownMove = moving && (ownMoveRecent(memo, raw) || !closing);

  /* ★★ 第 64 代：空手脱离锁存态的清账（给 tactics 那条让路闸配一另一半）。 */
  clearCloseModeIfSettled(memo, info, moving);

  // ② 每帧记一次「peel 有没有把距离拉开」（贴身圈内的包扎闸门要用它）。
  trackPeelProgress(memo, raw, info);

  /* ════════════════════════════════════════════════════════════════
   * ★★ 失血加急：**排在贴身圈分支之前**（第 60 代补的那一半）。
   *
   * 第 58 代的死法是把这条分支放在贴身圈大段之后：僵尸一旦进 1.7 米，
   * 圈内分支每帧提前 return，包扎再也执行不到；而它自己的距离闸门在圈内
   * 也必然返回 null。血流成河时最危险的那几秒，恰恰是唯一包不上的几秒。
   * ════════════════════════════════════════════════════════════════ */
  const urgentTreat = urgentTreatStep(memo, view, raw, info, health);
  if (urgentTreat !== null) return urgentTreat;

  /* ════════════════════════════════════════════════════════════════
   * ★★★ 第 62 代：**想包但没布 → 让那只手把布做出来，谁都不许碰方向盘。**
   *
   * 逐帧铁证（本代最后 20 秒，照抄黑盒）：
   *   [-3.8s] [skill] start stock_dressings {need:6, tearWorn:true}   ← 起手撕衣服
   *   [-2.3s] guard INTERRUPT skill=stock_dressings reason=unarmed_exit_run
   *            -> nav_head {"dir":"E","dist":20,"run":true}           ← guard 自己掐掉
   *   [ 0.0s] 生命 0.8%，流血 6 处，僵尸 3.67 米（全程没咬到人）
   *
   * 结构原因：urgentTreatStep 第一句就是「没有干净敷料 → return null」，
   * 于是控制流一路落到撤离分支，每 4 帧无条件发一次 unarmed_exit_run。
   * 「想包但没布 → 去撕布 → 被撤离打断 → 想包但没布」由此成为死循环，
   * 而失血时钟是 1.4% 生命/秒：**人不是被咬死的，是被自己的反射按住流死的。**
   *
   * 取舍写死：流血已达加急线 + 没有干净敷料 + 身上有可撕的布 + 手上真的正在做 +
   * 僵尸还没贴上身子（> 1.3 米）→ **撕布是唯一有正收益的动作，撤离没有收益**。
   * 只返回 keepStance（interrupt:false），绝不重发姿态 —— 那正是打断它的元凶。
   * 贴到 1.3 米以内立刻让位：站着被咬死得快，这一条一寸不让。
   * ════════════════════════════════════════════════════════════════ */
  const craftGrace = criticalCraftStep(memo, view, raw, info, health);
  if (craftGrace !== null) return craftGrace;

  /* ════════════════════════════════════════════════════════════════
   * ★★ 贴身圈（ARM_REACH 1.7 米以内）：**只允许 combat_stance**。
   *
   * 第 59 代的铁律，第 60/61/62/64 代一条都没放宽：这一圈里 nav_head 的净位移是零，
   * 发它唯一的实际效果是把正在跑的姿态 abort 掉（第 58 代活锁的死因）。
   * 圈内的手只有两只：有致死武器时贴脸打（grab_fight），空手/报废武器时保命推搡。
   * 唯一的第三者就是上面那条已经判完的加急包扎（不产生位移，且必须先过
   * 「peel 推不动」的闸）。
   * ★ 第 64 代新增的「已经在跑的位移」判据排在**这一整段之后**，
   *   所以贴身档里它根本轮不到执行。
   * ════════════════════════════════════════════════════════════════ */
  if (info.nearest < ARM_REACH) {
    const stuckDir = reconcileStuck(memo, raw);
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) clearContactLedgers(memo);

    /* ★ 第 60 代补账（三）：刚在圈内下发过包扎 → 这几帧只「持有」，不重发 combat_stance。 */
    if (treatHoldFresh(memo, raw)) return keepStance("bleeding_in_pocket_treat_hold");

    // ★★ 打得死就贴脸打（并持续续租）—— 有致死武器时行为完全不变。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // ★★ 第 61 代：打不疼 / 空手 → 只许最小限度的保命推搡（禁止 peel 循环）。
    const shove = unarmedShoveStep(memo, raw, info, lethal);
    if (shove !== null) return shove;

    // 走到这里说明 lethal === true（0.9~1.7 米这一段），下面的分支与上一代逐字相同。
    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      if (phase === "break") {
        const free = shoveToFree(memo, raw, info, lethal, noRoute);
        if (free !== null) return free;

        // ★ 第 59 代：break 相**也不发 nav_head**（那两次致命 nav_head 就是从这里出去的）。
        const keep = stanceAction(memo, raw, "cornered_hold_peel");
        if (keep.interrupt && keep.action !== null) return keep;
        return keepStance("cornered_stance_hold");
      }

      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // ★ 第 59 代：原来是「默认路径：能跑就跑」（发 nav_head），圈内净位移为零 + 打断姿态。
    const keep = stanceAction(memo, raw, "arm_band_keep_stance");
    if (keep.interrupt && keep.action !== null) return keep;
    return keepStance("arm_band_stance_hold");
  }

  // 接触线外：贴身的账本不再成立。
  memo.guardCornered = null;
  memo.guardGlueSince = 0;
  memo.guardGlueFrame = 0;
  memo.guardGlueNext = 0;
  memo.guardGlueClosest = 0;
  memo.guardGrabFightSince = 0;
  memo.guardGrabFightFrame = 0;
  memo.guardGrabFightNext = 0;
  memo.guardGrabFightBest = 0;
  /** 第 61 代：出了贴身圈 → 保命推搡的预算与节拍清零（下一段贴合重新算）。 */
  memo.guardUnarmedPushes = 0;
  memo.guardUnarmedFrame = 0;
  /** 第 60 代：圈内包扎的持有窗口也不再有意义（出了圈就是普通的止血分支）。 */
  memo.guardTreatFrame = 0;

  /* ════════════════════════════════════════════════════════════════
   * ★★ 包咬伤（第 60 代新增）：只有咬伤、没在流血、血还厚的那一档（>= 6 米）。
   * ════════════════════════════════════════════════════════════════ */
  const biteTreat = biteTreatStep(memo, view, raw, info);
  if (biteTreat !== null) return biteTreat;

  /* ════════════════════════════════════════════════════════════════
   * ★★★ 第 63 代：**室内 + 威胁全部隔墙 → 什么都不发，把方向盘交给技能。**
   *
   * 现场铁证（逐帧）：
   *   (1) enter_building 成功：「门在 (2133,5908)，站在 (2134,5909)，状态确认室内，
   *       房间 hall，门已经关上，僵尸视线被墙体截断」；
   *   (2) 紧接着 transfer_item 连发两次都回 accepted:true，物品始终没落地
   *       （inventory 7 → 8 件，只多了原本就在包里的辣酱罐头）——动作落地前被 abort；
   *   (3) 黑盒紧接着是「打断了一个正在进行的长动作 unarmed_exit_run」，
   *       isOutside 变回 true、x 从 2134 变成 2139.45 —— 人被拽回室外；
   *   (4) 那一帧最近三只：5.01 米 visible:false、5.93 米 visible:false（都在墙外失明）、
   *       11.59 米 visible:true targetsPlayer:true（还在 11 米外）。
   *
   * 取舍写死：门一关视线就断，这是世界里**唯一**能让空手角色重新拿到安全窗口的
   * 机制。判据只有一份，住在 lib.threats.indoorSafe（visible / sameBuilding /
   * sameRoom / meleeReachable，贴身线从 lib/reach 取），本文件只负责「什么时候问」。
   *
   * **贴身那一档一寸不让**：本判定排在贴身圈分支**之后**，并且自己先挡掉
   * info.nearest < ARM_REACH；只要有一只 visible:true 且距离 <= ARM_REACH、或
   * sameRoom / meleeReachable，lib.threats 就判不安全 —— 上面的推搡 / grab_fight /
   * 撤离逻辑会先一步接手，逐字不变。
   * ════════════════════════════════════════════════════════════════ */
  const indoorHold = indoorHoldStep(memo, raw, info);
  if (indoorHold !== null) return indoorHold;

  // 1.7~5 米：撤离。空手时这一段改走「走到它看不见的地方」（第 61 代）。
  if (info.nearest <= FLEE_LINE) {
    // 握着上膛的枪、僵尸正好落在枪的交战带里 → 别拿撤离命令顶掉开火（第 57 代）。
    if (invokeFirearmBand(raw, info)) {
      return { interrupt: false, reason: GUN_ENGAGE_REASON, action: null };
    }

    /* ══════════════════════════════════════════════════════════════
     * ★★★ 第 64 代：**身体已经在跑、威胁没在收近 → 这一帧绝不重发位移。**
     *
     * 位置写死：invokeFirearmBand **之后**、unarmedExitStep **之前**。
     * 现场：x 2243→2264→2278→2277 摆动四十分钟，每次伴随
     * 「打断了一个正在进行的长动作 unarmed_exit_run」，
     * control.events 里连续三组 release:preempted + intent:navigate/head plan=started，
     * 间隔约 700ms —— 本文件和 skills/march.js 同为 navigate/head 指令，
     * 谁后发谁 preempt 前者，净位移为零。
     *
     * 取舍：让一段已经在跑的位移跑完，是这一档里唯一能产生净位移的选项；
     * 僵尸的走路速度不会因为我们 abort 而变慢。
     * 安全边界：closing（最近 6 帧距离缩水 > 0.4 米）或身体停下时这一支立刻失效，
     * 下面的 unarmedExitStep / 普通撤离一个字节都没变。
     * ══════════════════════════════════════════════════════════════ */
    if (ownMove) {
      return keepStance(MOTION_ALREADY_RUNNING);
    }

    // ★★ 第 61 代：空手 → 一次 16~20 格走到它看不见的地方（耐力 > 0.35 才跑）。
    // ★★ 第 63 代：室内且威胁全隔墙时 unarmedExitStep 自带一道闸，不发这一支。
    const unarmedExit = unarmedExitStep(memo, raw, info, lethal);
    if (unarmedExit !== null) return unarmedExit;

    const frame = frameOf(raw);
    const lastFlee = Number(memo.guardFleeFrame);
    const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
    if (cooled) {
      const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
      if (move) {
        memo.guardFleeFrame = frame;
        const stuck = reconcileStuck(memo, raw);
        const baseReason = stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat";
        return {
          interrupt: false,
          reason: escapeReason(baseReason, pace),
          action: issueEscape(memo, raw, applyPace(move, pace)),
        };
      }
    }
  } else {
    memo.guardFleeHeading = null;
    memo.guardShoveNext = 0;
  }

  const busy = Array.isArray(raw && raw.state && raw.state.currentActions) && raw.state.currentActions.length > 0;
  if (!busy && info.nearest > TREAT_CLEAR_DIST && hasBleeding(view) && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}

export const CONSTANTS = {
  ARM_REACH: ARM_REACH,
  CONTACT_DIST: CONTACT_DIST,
  GRAB_DIST: GRAB_DIST,
  PEEL_HOLD_DIST: PEEL_HOLD_DIST,
  /** 第 59 代：贴身圈内只发 combat_stance —— 黑盒对账用。 */
  ARM_BAND_STANCE_ONLY: true,
  /**
   * 第 61 代：空手时贴身圈内**只许保命推搡**（不再有无限 peel）。
   * 黑盒对账：reason 里出现 unarmed_shove_keep_alive / _capped 就是这条在起作用。
   */
  UNARMED_SHOVE_ONLY: true,
  UNARMED_SHOVE_BUDGET: UNARMED_SHOVE_BUDGET,
  UNARMED_EXIT_GAP_FRAMES: UNARMED_EXIT_GAP_FRAMES,
  UNARMED_EXIT_RUN: UNARMED_EXIT_RUN,
  UNARMED_EXIT_WALK: UNARMED_EXIT_WALK,
  /**
   * ★★ 第 64 代：**已经在跑的位移让给它跑完**。
   * 黑盒对账：reason 里出现 motion_already_running 就说明这一帧 guard 没有下发 nav_head，
   * 正在跑的那段位移（不管是谁发的）不会被 preempt 掉；
   * 判据是 movingAlready(raw) && (ownMoveRecent(memo, raw) || !closing)。
   */
  MOTION_ALREADY_RUNNING: MOTION_ALREADY_RUNNING,
  MOTION_HOLD: true,
  /**
   * ★★ 第 64 代：**空手脱离锁存态**（跨模块唯一通道，与 reflex/tactics.js 逐字同源）。
   * 本代之前全仓没人写过这个键，tactics 的让路闸一直是死的；现在
   * unarmedExitStep 下发动作时写 GUARD_CLOSE_MODE_EXIT，clearCloseModeIfSettled 清账。
   */
  GUARD_CLOSE_MODE_KEY: GUARD_CLOSE_MODE_KEY,
  GUARD_CLOSE_MODE_EXIT: GUARD_CLOSE_MODE_EXIT,
  /**
   * ★★ 第 63 代：**室内安全窗口**（门一关视线就断）。
   * 黑盒对账：reason 里出现 indoor_walled_off_hold_Nm 就是 guard 主动闭嘴，
   * 把方向盘让给进楼翻柜子 / 搬东西 / 包扎；
   * 出现 indoor_walled_off_exit_blocked_Nm 就是「本来会发 unarmed_exit_run、
   * 被这道闸挡下来了」（现场：x 2134 → 2139.45 那一笔）。
   */
  INDOOR_SAFE_WINDOW: true,
  INDOOR_HOLD_REASON: INDOOR_HOLD_REASON,
  INDOOR_BLOCK_REASON: INDOOR_BLOCK_REASON,
  INDOOR_HOLD_LOG_FRAMES: INDOOR_HOLD_LOG_FRAMES,
  /** 第 59 代：失血加急的三条线 —— 黑盒对账用。 */
  TREAT_URGENT_WOUNDS: TREAT_URGENT_WOUNDS,
  TREAT_URGENT_HEALTH: TREAT_URGENT_HEALTH,
  TREAT_URGENT_CLEAR: TREAT_URGENT_CLEAR,
  TREAT_DESPERATE_HEALTH: TREAT_DESPERATE_HEALTH,
  TREAT_DESPERATE_CLEAR: TREAT_DESPERATE_CLEAR,
  /**
   * ★ 第 60 代：**贴身圈内也能包扎**。
   * 黑盒对账：reason 里出现 bleeding_in_pocket_treat_N 就是它在起作用；
   * 出现 bleeding_in_pocket_treat_hold 说明包扎正在跑、姿态暂时让路。
   */
  TREAT_IN_POCKET: true,
  TREAT_PEEL_STALL_FRAMES: TREAT_PEEL_STALL_FRAMES,
  TREAT_IN_POCKET_HOLD_FRAMES: TREAT_IN_POCKET_HOLD_FRAMES,
  TREAT_REISSUE_FRAMES: TREAT_REISSUE_FRAMES,
  /** 第 60 代：包咬伤的安全线（米）—— bitten:true 可逆，>= 6 米就动手。 */
  BITE_TREAT_CLEAR: BITE_TREAT_CLEAR,
  /** 第 60 代：咬伤不再是「永久失去还手资格」（已包住的不算伤口）。 */
  BITE_REVERSIBLE: true,
  /**
   * ★★ 第 62 代：**流血加急时不许打断做布这只手**。
   * 黑盒对账：reason 里出现 bleeding_craft_hold 就是这个分支在起作用（interrupt:false），
   * 说明 guard 主动让路给 skills/stock_dressings 把干净布条撕出来。
   */
  CRAFT_GRACE: true,
  CRAFT_GRACE_REISSUE_FRAMES: CRAFT_GRACE_REISSUE_FRAMES,
  GLUE_HOLD_FRAMES: GLUE_HOLD_FRAMES,
  GLUE_HOLD_MAX: GLUE_HOLD_MAX,
  GLUE_PROGRESS_EPS: GLUE_PROGRESS_EPS,
  GLUE_BREAK_GAP: GLUE_BREAK_GAP,
  GRAB_FIGHT_MAX: GRAB_FIGHT_MAX,
  CORNERED_CROWD: CORNERED_CROWD,
  CORNERED_MIN_HEALTH: CORNERED_MIN_HEALTH,
  CORNERED_FIGHT_FRAMES: CORNERED_FIGHT_FRAMES,
  CORNERED_BREAK_FRAMES: CORNERED_BREAK_FRAMES,
  CORNERED_FIGHT_MIN_HEALTH: CORNERED_FIGHT_MIN_HEALTH,
  SHOVE_BREAK_FRAMES: SHOVE_BREAK_FRAMES,
  SHOVE_COOLDOWN_FRAMES: SHOVE_COOLDOWN_FRAMES,
  FLEE_LINE: FLEE_LINE,
  FLEE_COOLDOWN_FRAMES: FLEE_COOLDOWN_FRAMES,
  FLEE_HEADING_TTL: FLEE_HEADING_TTL,
  CLOSING_FRAMES: CLOSING_FRAMES,
  CLOSING_EPS: CLOSING_EPS,
  OWN_MOVE_FRAMES: OWN_MOVE_FRAMES,
  LOW_ENDURANCE_TAG: LOW_ENDURANCE_TAG,
  GRAB_WALK_TAG: GRAB_WALK_TAG,
  GUN_ENGAGE_REASON: GUN_ENGAGE_REASON
};
