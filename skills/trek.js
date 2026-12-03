/**
 * skills/trek.js —— 长途移动：一段一段自己走完，替代「一句话一句 nav_head」。
 *
 * ── 为什么需要它（现场账本）──────────────────────────────────────
 * 一、nav_goto 到大目标（例如 3000 格外的坐标）经常直接回 nav_failed ——
 *    它要的是「目标那一格」本身可站立、可寻路，落点被墙 / 矮栏 / 门槛吃掉就整趟否掉。
 * 二、nav_head 的 dist 大于 20 时常立刻返回却几乎没位移：那是「意图被接受」的回执，
 *    不是「人已经走了」的证明。所以步长必须自己压在 20 格以内，位移必须自己回读。
 * 三、grid_survey 在一个 90×40 格的矩形里试了 8 段、被挡 10 次、两条轴都被墙顶住就收工，
 *    而那里其实是室外开阔地 —— 它被判「走不通」是因为把「一脚没走成」直接当成了「这一侧是墙」。
 * 四、两趟都在 (3255,5700) 这类地方收工报「被墙挡住」，
 *    可同一帧 sectors 显示八个方向里七向 firstWallDist=1 / blockedBy:\"solid\"，
 *    而 E / S / W 三向 clearDist=20 完全空旷；手动 nav_head 带 allowHop:true 就能跨矮栅栏走出去。
 *    也就是说：那不是墙，是**矮栅栏与院墙围出来的一格**。
 *
 * ── 这一版定死的五件事 ────────────────────────────────────────
 * ① **矮栏与窗不算墙**：每一脚 nav_head 都带 allowHop:true、allowWindow:true，
 *    并关掉 threatGuard / bleedGuard（那两道锁会在手无寸铁、伤口流血时把人钉在原地）；
 *    赤脚磨伤仍然不许跑（见第 25 代），只慢走。
 * ② **「被挡」只认真挡**：位移不到本段一半，且回读后仍在原地附近（<2 格）= 真挡；
 *    位移偏少但方向仍朝目标（离目标确实近了）就照常走下一段，**不记障碍**、不换向。
 * ③ **换向改成「贴墙滑行」**：真挡时先试与目标方位垂直的两侧（各 6~10 格），
 *    哪边回读有真位移就往那边滑，滑完再重新朝目标走；连续 8 次真挡才如实收工。
 * ④ **入口信号优先于终点，但只认真能进出的入口（第 26 代改）**：每段之后扫 sectors，
 *    任一方向出现 doorDist / windowDist / indoorOutdoorToggleDist 只算**候选**；
 *    候选一律先过 lib.doors.entryVerdict（锁着没钥匙 / 被钉死 / 窗不能翻 / 不在同一层
 *    全部当场丢掉，继续朝原目标走），只有核过的入口才允许替换 goal。
 * ⑤ **赤脚自检（第 23 代）**：出发前先看 shoesCondition / barefoot。
 *    赤脚（barefoot === true 或 shoesCondition === null）且目标直线距离 > 60 格 →
 *    **整趟拒绝**，ctx.done 里如实报「赤脚，不走这种长途（目标 K 格）」。
 *    现场死因：赤脚赶路五百多格 → 脚磨穿 → 感染 → 无布可包 → 掉血到 0；
 *    穿上 Base.Socks_Heavy 也没用（裸脚字段仍是 true，袜子不填鞋槽）。
 *    60 格以内的赤脚短途仍然走，但只慢走、一段 ≤ 20 格。
 *
 * ── 第 24 代：挑方位时避开僵尸群，而不是只看罗盘 ──────────────
 * 现场：连续三趟 trek 都在 2119–2146 / 6028–6040 一带被 zombie_at_arm 打断。
 * 同一时刻的僵尸群稳稳压在西北 / 西侧 4.5–11 米（其中两只 targetsPlayer 在 7.2 / 7.6 米），
 * 而正北 / 东北 / 东 20 格完全空旷 —— 可身体每一段都朝僵尸堆那一侧走。
 * 原因不是没有判据，是**挑方向的唯一一票投给了「离目标最近」**：
 * 本技能只看「我 → 目标」的 8 向罗盘，那条航线上有什么它一个字都不看。
 * 于是「朝目标走」在尸群眼里就等于「朝尸群走」。
 * → 每一段挑方位前，先问一次 lib.threats.avoidBearing(raw, goal, {span, tickMs})：
 *   一、**目标方位 ±45° 之内**有真威胁（只认 targetsPlayer / meleeReachable / 同屋，
 *      隔墙的直线距离不算），且它离脚下不到 12 米 —— 那就是「正对着它走」；
 *   二、正对着走这一脚的落点离最近的真威胁不到 6 米 —— 会从它身边擦过去；
 *   三、这时在 ±45° / ±90° 的偏转里挑**落点最空、且仍朝目标推进至少 0.5 格**的那一条。
 *      推进量是一票（偏 45° 比偏 90° 多走一截），扇区净空只是平局时的参考。
 *   偏过去时打一行浮字，把「哪边有几只、多远、落点离开它们多远」说清楚，观众看得见。
 *   这一脚既然已经偏开了，就**不再走贴墙滑行**（那是「前面是墙」的处置，不是「前面是僵尸」）。
 * 四、**连续两次因僵尸被打断的方向降权**：本段结束后，只要
 *   （a）`settleLeg` 因为 2 米内僵尸提前收手，或
 *   （b）这一脚没走满一半、且结束那一刻最近的真威胁已在 3 米内，或
 *   （c）recentActions 里本段之后出现被 cancelled / preempted 的挥砍动作（zombie_at_arm 那一类），
 *   就给这个方位记一笔（lib.threats.noteZombieStop）；连着两次就进入降权名单，
 *   下一次挑方位时避开它，改用下一条仍朝目标推进的偏转。
 *   （b）刻意要求「没走满」：走满了一脚、只是旁边 3 米有僵尸跟着，那是方向问题，
 *   交给 avoidBearing 下一段避开，不算「被打断」—— 否则正常逃跑也会被记成被咬。
 *   反过来，**这个方位干干净净走完一段就清零**（「连续」才算数），
 *   账本本身也按 raw.tick 在 4 分钟后过期 —— 换到别的街区，不该还被上一个街区的僵尸拖累。
 *   连着 3 段都在同一侧被咬断就如实收工（stopBy = \"harass\"），不拿人命去赌一条咬人的路。
 * 五、收尾报告里带一句「绕僵尸绕了几段、哪个方向被降权」。
 *
 * ── 第 25 代：被追近了可以小跑 1–2 段 ────────────────────────
 * 现场：僵尸 5.04 米、同速，而本技能每一段都写死 run:false —— 于是它永远追得上，
 * 一段里被 zombie_at_arm / zombie_closing 打断连续 5 次，长路一步没走成。
 * 只看方位、不看速度，等于把「保持距离」这件事交给对手决定。
 * → 慢走仍是默认（省体力、赤脚也安全），只在**下面三条同时成立**时这一段才 run:true：
 *   一、state.endurance > 0.35 —— 体力不够就不许跑（体力常年是 1，所以这条几乎总放行）；
 *   二、最近的真威胁在 12 米以内 —— 口径仍是 lib.threats.realNearest（隔墙的不算）；
 *   三、不是赤脚 —— barefoot === true 或 shoesCondition === null 时**永远**不许 run:true。
 * 另外夹了两道上限，防止一路狂奔把体力耗干：
 *   · **连续小跑最多 2 段**，之后强制回一段慢走（慢走这一段也算「换气」，下一段够条件可以再跑）；
 *   · 威胁退到 12 米外、或体力掉到 0.35 及以下，下一段自动回落成慢走 —— 不需要任何人下命令。
 * 贴墙滑行那几脚**一律慢走**：那是「前面是墙」时横着挪，跑起来只会撞得更狠。
 * 其余硬规矩一个字没动：2 米内放弃整趟、2~6 米只提醒、门窗入口优先、
 * 一段 ≤ 20 格、连续 8 次真挡 / 连续 3 段被咬 / 段数 / 时间预算照旧收手。
 *
 * ── 第 26 代：入口信号必须先过门口判据 ────────────────────────
 * 现场铁证：人在 (2159.5,6092.5) 的屋里，终点是 (2073,5959) 的超市（还有 130 多格），
 * 而 trek 把 goal 换成了 window:2159,6093 —— 那一扇在 doors 快照里写着
 * locked:true、climbable:false；于是一步没走就判「到了入口」，
 * 收尾报「找到入口，全程走了 0 格、0 段」。整趟长路被一扇根本翻不过去的窗吞掉。
 * 根因不是判据缺失，是**判据没被问过**：入口信号只读 sectors 的 windowDist / doorDist，
 * 拿到「这一边有扇窗」就当成了「这一扇窗能过」。
 * 从这一代起，sectors 的入口信号只算**候选**，替换 goal 之前必须先核：
 *   一、候选那一格上（±1.5 格）真有门窗 → 一律问 lib.doors.entryVerdict：
 *      locked（锁着、身上没有对得上的钥匙）、barricade（被钉死）、
 *      climbable:false（翻不过去）、别的楼层 —— 全是「不能进」，当场丢掉，
 *      **继续朝原目标走**，并打一行浮字说清是哪一种不能进；
 *   二、那扇门窗压根不在 doors 快照里、而且快照本来就没覆盖到那儿（半径之外）→
 *      「看不清能不能过」也算不能进。看不见的门窗不许赌，这是 lib/doors 的老规矩；
 *   三、室内外切换点（indoorOutdoorToggleDist）本来就是「一格门槛」，
 *      快照里那一圈没有门窗板 → 那是没有门板的开口，可以当入口；
 *   四、候选还得**朝原目标推进**（比现在离终点更近），站在脚下（<1 格）的不算。
 * 走途中还加了两道回收：
 *   · 已经在追的入口，每圈用最新快照再核一次；**明确判死**就丢掉、退回原目标继续走
 *     （快照里看不见了不算判死 —— 缺数据不是证据，不许把人扔在半路）；
 *   · 「脚下就是入口、一步都没走」的，丢掉当废并拉黑：那救不了这趟路。
 * 丢掉三次之后本趟不再听入口信号，只朝终点走；另加一个「没有产生位移」的回合上限
 * （idleSpins，走成一段就清零），保证入口来回换也不会变成死循环 ——
 * 每圈仍然要么消耗一段、要么有上界。
 *
 * ── 第 27 代：赶路可以整趟不听入口信号（skipEntrances）──────────
 * 现场账本（这一次改的原因）：从 (2099,6032) 走回 (2073,5959) 的超市，直线 158 格。
 *   trek 跑了两趟：第一趟走了 86 格，停在 (2099,6032) 的一扇**窗**上；
 *   第二趟只走了 7 格，就停在 (2097,6026) 的一扇**门**上。
 *   每碰到一扇门窗，goal 就被换成门口那两格；一到跟前（≤4 格）就当「找到入口」收工。
 *   于是一条 158 格的路被切成几十趟，每趟都从「走 7 格」重新开始，永远走不到超市。
 * 根因是**定位错了，不是判据错了**：第 26 代的 entryVerdict 只负责证明
 *   「这扇门窗真的能过」，它从来没有说过「这趟的任务就是进这栋楼」。
 *   赶路和进楼是两件不同的事 —— 长距离赶路要的是「别停」，
 *   进楼是到站之后下一步的事（break_in / enter_and_loot 那些技能的事）。
 * → 新增参数 **skipEntrances**（默认 false，旧行为一字不动）：
 *   为 true 时本趟**完全不听** sectors 的门口 / 窗口 / 室内外门槛信号 ——
 *   不扫候选、不核判据、不换 goal、也不做「已经在追的入口」那套每圈回收；
 *   goal 从第一段到最后一段都只是 targetX/targetY，一段一段走过去。
 *   收尾报告里会写明「整趟没听入口信号」，免得前台以为它忘了找门。
 *   其余一切照旧：僵尸避让、小跑、贴墙滑行、真挡上限、赤脚自检、段数与时间预算。
 *
 * ── 第 28 代（软层第 61 代）：贴身圈里不发位移，让 guard 的 peel 跑完 ──────
 * 现场铁证（本代，逐帧）：僵尸 0.62 米、什么都不发的时候，guard 的 clear_pocket
 * peel 相把距离从 0.62 米一路拉到 7.31 米（生命 100%、damageEvents 0、newBleedEvents 0）；
 * 而只要**本技能**发一条 nav_head，事件流里立刻出现「打断了一个正在进行的长动作
 * grabbed_hold_peel」，相序从头再来，距离当场回到 0.43 米，control.lastRelease.reason
 * 反复是 \"nav_failed\"。也就是说：贴身圈里这一腿的净位移是**负的**，
 * 换来的只有「把正在起作用的姿态 abort 掉」。
 *
 * 病根与 guard 第 59 代那笔账一模一样：技能层的位移命令和反射层的战斗姿态
 * 共用同一个身体方向盘，谁在贴身圈里发位移，谁就把对方 abort 掉。
 * → 从这一代起，**每一处位移之前**（主腿的 nav_head 与贴墙滑行的每一脚，两处都要）
 *   先过一次贴身闸，判据与让路协程一个字都不在本文件里：
 *   · 判据 lib.armBandThreat(raw)：同层 + 站着（knockedDown !== true）+ 真威胁
 *     （lib.threats 的口径）+ distance <= lib.ARM_REACH；或者 cerebellum 正停在
 *     peel / retreat 这类撤离相（control.combat.phaseName）。两条取或；
 *   · 让路 lib.holdForGuard(ctx, {budget})：**只 emit 空浮字推进回合，绝不碰身体**，
 *     最长 6 拍（4Hz ≈ 1.5 秒），贴身圈一空就立刻返回。
 *   命中时这一腿**不发**；6 拍后仍在圈里就如实 ctx.done（stopBy = \"armBand\"），
 *   把方向盘整块交回 guard —— 再发一次位移只是把 peel 的相序再 abort 一次。
 *   本文件里**不许**出现 1.7 这个数字，也不许自写第二份判据（那就是「同一帧两处相反结论」的老病）。
 *   其余规矩一个字没动：段数 / 时间预算 / 真挡上限 / 赤脚自检 / 僵尸避让 / 小跑三道门。
 *
 * ── 主循环（每一圈 = 一段 = 一次 nav_head）──────────────────────
 *   ① 读 state.x / state.y，算出「我 → 当前目标」的 8 向罗盘方位；
 *   ② 先问 avoidBearing：正对着的那条道有 12 米内真威胁、落点会擦身而过 → 换成偏转方位；
 *      否则照旧用 chooseTurn（含 avoidRepeatDir 的「被挡两次降权」与被僵尸咬断的降权）；
 *   ③ 决定这一脚是慢走还是小跑（第 25 代那三条 + 两道上限）；
 *   ④ **贴身闸**（第 28 代）：lib.armBandThreat 命中 → 不发位移，让位最多 6 拍；
 *      6 拍后仍在圈里 → 如实收队，方向盘交回 guard；
 *   ⑤ nav_head{dir, dist: 本段格数, run: 慢走/小跑, allowHop:true, allowWindow:true,
 *      threatGuard:false, bleedGuard:false}；步长 = min(legTiles, 离目标还剩多少)；
 *   ⑥ 回读坐标量真实位移，按上面 ② 分档；被僵尸咬断的一脚单独记账，不算「被墙挡」；
 *   ⑦ 真挡 → 贴墙滑行（上面 ③，慢走，滑行的每一脚同样先过贴身闸），再重新朝目标走；
 *      偏离僵尸的那一脚不滑行；
 *   ⑧ 连续 8 次真挡 → 如实 ctx.done「被墙挡住：在 (x,y)，目标 (tx,ty)，还差 N 格」；
 *   ⑨ 每 10 段打一次浮字「离目标还差 N 格（方向 X）」；
 *   ⑩ 真实直线距离 ≤ 4 格 = 到了，报「到了 (x,y)，全程走了 N 格、M 段」。
 *
 * ── 三条硬规矩 ────────────────────────────────────────────────
 * 一、**z 只取 state.z 的真实值**，绝不写死 0。
 * 二、**绝对不许死循环**：`while (legs < maxLegs)` 每圈至少消耗一段（滑行也算段），
 *    段内等待有回合上限，整趟还有 maxMs 时间预算兜底，另外连续 8 次真挡就收手。
 *    第 24 代额外夹了一道：连着 3 段被僵尸咬断也收手 —— 同样是「有上界的收手」，不是死循环。
 *    第 26 代的入口丢弃 / 拉黑也有上界（丢 3 次就不再听入口信号，另有 IDLE_SPIN_LIMIT）。
 *    第 27 代的 skipEntrances 只是把整条入口分支关掉，收手条件一条都没减少。
 *    第 28 代的贴身闸等满 6 拍就收队，本身就是一个上界（不会无限等）。
 * 三、**时间不靠 Date**：raw 顶层的 tick 是毫秒时间戳，control.frame 是帧号，
 *    两者都取不到就按「每次等待 = 一帧 = 250ms」自己累加。
 */

export const SKILL_META = {
  name: "trek",
  description:
    "Long-haul walk to a far tile, one bearing leg at a time. Every leg is nav_head{dir, dist: legTiles(=20 max), " +
    "allowHop:true, allowWindow:true, threatGuard:false, bleedGuard:false} towards the 8-way compass bearing " +
    "of the current goal, so low fences and openable windows stop counting as walls. **Arm-band gate (the reflex " +
    "keeps the wheel while it is peeling)**: before every single nav_head — the main leg and each wall-slide leg " +
    "alike — lib.armBandThreat(raw) is asked first, and whenever a standing same-floor real threat is inside " +
    "lib.ARM_REACH or cerebellum is still in a peel / retreat phase, that leg is not issued at all: the skill " +
    "lets the guard work by waiting up to 6 silent rounds (about 1.5 s, lib.holdForGuard, emit only, body never " +
    "touched), and if the pocket is still not clear it ends the run honestly and hands the wheel back to the " +
    "reflex. Issuing a displacement order inside that circle only aborts the running peel and pulls the zombie " +
    "back to arm's length, which is exactly how a retreat from 7.3 m collapsed to 0.43 m. **skipEntrances=true " +
    "keeps the goal fixed (latest)**: with that flag the whole run ignores every sectors door / window / " +
    "indoorOutdoorToggle hint — nothing is scanned, nothing is verified, the goal is never swapped for a doorway " +
    "and no entrance recheck runs — because walking a long way and entering a building are two different jobs " +
    "(the field case: a 158-tile grocery trip was cut into dozens of 7-tile runs that each 'arrived at an " +
    "entrance'). Default false keeps the older behaviour. **Entrance hints are only candidates by default**: " +
    "after every leg the sectors are scanned for doorDist / windowDist / indoorOutdoorToggleDist, but a hint may " +
    "only replace the goal after lib.doors.entryVerdict confirms the entry is really usable — barricaded entries, " +
    "doors locked without a matching carried key, windows that cannot be climbed, entries on another floor, and " +
    "entries the doors snapshot cannot even see are dropped on the spot and the walk simply continues towards the " +
    "original goal (an indoorOutdoorToggle threshold with no door or window slab is a passable opening and does " +
    "count). A candidate must also still advance towards the original goal to be worth a detour. An entrance that " +
    "turns out locked while walking is dropped and the original goal resumes, an 'entrance' already underfoot " +
    "without a single leg walked is dropped as useless, and after three drops entrances are ignored for the rest " +
    "of the run. **Sprint in short bursts**: a leg is walked at run:false by default, but when state.endurance > " +
    "0.35 and the nearest real threat is within 12 m, that leg is issued with run:true to open the gap — at most " +
    "two running legs in a row (the next leg is forced back to a walk), and it falls back to walking " +
    "automatically as soon as the threat is farther than 12 m or endurance drops to 0.35 or below. Barefoot " +
    "(state.barefoot === true or state.shoesCondition === null) never runs, ever; wall-slide legs are always " +
    "walked as well. **Zombie-aware bearing**: before each leg lib.threats.avoidBearing is asked first — when a " +
    "real threat (targetsPlayer / meleeReachable / same room only, never wall-through straight distances) sits " +
    "within 12 m inside ±45° of the goal bearing and the straight leg would pass within 6 m of it, the leg is " +
    "turned to the ±45°/±90° bearing whose landing is farthest from that crowd while still advancing at least " +
    "half a tile towards the goal. A bearing that got interrupted by zombies twice in a row (the leg was cut " +
    "short by a zombie inside 2 m, or it fell short of half its length while a real threat was already inside " +
    "3 m, or a cancelled zombie_at_arm / melee action appeared right after the leg) is demoted and skipped next " +
    "time; one clean leg clears the count and the ledger expires after four minutes of raw.tick. Three legs in a " +
    "row bitten off on the same side ends the run honestly. **Barefoot self-check first**: when barefoot and the " +
    "goal is farther than 60 tiles away, the whole run is refused on the spot — walking five hundred tiles " +
    "barefoot is how the feet wear through, get infected and bleed the body to zero, and socks do not help " +
    "because they do not fill the shoe slot. Barefoot trips within 60 tiles still run, but strictly at run:false " +
    "in legs of at most 20 tiles. The coordinate is read back after each leg: a leg only counts as walked when " +
    "the real displacement reaches half of the leg length; a leg that moved a little but still got closer to the " +
    "goal simply continues to the next leg and records no obstacle; a leg that both fell short and left the " +
    "walker within 2 tiles of where it started is a true block, and a true block first tries the two directions " +
    "perpendicular to the goal bearing and slides along whichever one really moves, then re-aims. Eight true " +
    "blocks in a row end the run with an honest 'wall in the way' report. Emits remaining tiles every 10 legs, " +
    "stops and reports inside 4 tiles of the goal, gives up the whole run when a zombie is within 2 m while 2-6 m " +
    "is only mentioned, always takes z from state.z, and is bounded by both maxLegs and a maxMs time budget so " +
    "it can never loop forever.",
  params: {
    targetX: "target tile x (required)",
    targetY: "target tile y (required)",
    legTiles: "tiles per leg, always clamped to 1..20 (default 12)",
    maxLegs: "hard cap on legs for this run, slide legs included (default 120)",
    maxMs: "hard time budget for this run in milliseconds (default 300000)",
    avoidRepeatDir:
      "demote a direction after it was blocked twice in a row and stop preferring it (default true)",
    avoidZombies:
      "turn the leg away from a zombie crowd sitting inside ±45° of the goal bearing and within 12 m (default true)",
    sprintWhenChased:
      "allow short run:true legs while a real threat is inside 12 m and endurance stays above 0.35, at most two in a row (default true)",
    skipEntrances:
      "ignore every sectors door / window / indoorOutdoorToggle hint for the whole run and keep walking straight at targetX/targetY (default false); use it for long hauls, where entering a building is a separate job"
  }
};

/** 方位字母 → 中文，只给浮字和报告用。 */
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

/** 到达判定：真实直线距离进 4 格就算到了。 */
const ARRIVE_RADIUS = 4;

/** 一段的格数：默认 12，硬顶 20（nav_head 收得了的尺度）。 */
const DEFAULT_LEG_TILES = 12;
const LEG_TILE_CAP = 20;

/** 段数与时间双保险。 */
const DEFAULT_MAX_LEGS = 120;
const DEFAULT_MAX_MS = 300000;

/** 僵尸红线（米）：2 米内放弃整趟，2~6 米只提醒一次、照常走。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;

/** 连续这么多次「真挡」，才如实报告「被墙挡住」。 */
const BLOCK_LIMIT = 8;

/** 回读到原地不到 2 格 = 这一脚其实没挪窝（真挡的第二个条件）。 */
const NEAR_ORIGIN = 2;
/** 位移不足一半、但离目标至少近了这么多格，就算「方向仍对」，照常走下一段。 */
const PARTIAL_GAIN = 0.5;

/** 贴墙滑行：与目标方位垂直的两侧各滑这么长（格）。 */
const SLIDE_MIN = 6;
const SLIDE_MAX = 10;
/** 滑行侧回读到这么多真位移，才认「这一边是通的」。 */
const SLIDE_MIN_PROGRESS = 2;
const SLIDE_MOVE_RATIO = 0.3;

/** 同一方向连续被挡这么多次就降权（avoidRepeatDir）。 */
const REPEAT_LIMIT = 2;

/** 段内等待的耐心：每格给 8 回合（4Hz → 2 秒一格，够一个跛脚的人走完），再封顶。 */
const ROUNDS_PER_TILE = 8;
const LEG_ROUNDS_MAX = 160;
/** 刚下发意图的几回合里人还没迈开腿，这段时间不许算「停住了」。 */
const START_GRACE = 6;
/** 连续这么多回合完全没有新位移 = 这一脚已经停了。 */
const STILL_ROUNDS = 8;
/** 位移小于这个值就当没有动的细节噪声。 */
const PROGRESS_EPS = 0.1;
/** 一帧大约多少毫秒（快照 4Hz），只用来在拿不到 tick 时估时间。 */
const FRAME_MS = 250;

/**
 * 赤脚长途的红线（第 23 代）：目标比这更远就整趟拒绝。
 * 现场：赤脚走了五百多格把脚走烂、感染、掉血到死；而 60 格以内还有点救。
 */
const BAREFOOT_LONG_TRIP = 60;

/**
 * 第 25 代：小跑的三道门（米 / 体力）。
 * ENDURANCE_MIN：体力掉到这个值以下就不许跑 —— 跑到 0 会连慢走都走不动。
 * THREAT_RANGE：真威胁在这个距离以内才值得跑；它自己退到 12 米外就自动回慢走。
 * LEG_CAP：连续最多小跑这么多段，之后强制回一段慢走，避免一路狂奔把体力耗干。
 */
const SPRINT_ENDURANCE_MIN = 0.35;
const SPRINT_THREAT_RANGE = 12;
const SPRINT_LEG_CAP = 2;

/**
 * 第 24 代：这一脚**没走满**、且走完时最近的真威胁还在这么近（米），才算「被僵尸咬断」。
 * 3 米 ≒ 一格半，僵尸转身两步就够到；7 米开外的路过不算。
 * 少了「没走满」这一条，正常逃跑（人在移动、僵尸在 3 米后跟着）会被误记成被咬。
 */
const STOP_NEAR = 3;
/** 连着这么多段都在同一侧被僵尸咬断，就如实收手（不拿人命赌一条咬人的路）。 */
const AVOID_STOP_LIMIT = 3;

/**
 * 第 26 代：入口判据的三个常数。
 * ENTRY_MATCH_TILES：sectors 说的那一格与 doors 快照里那扇门窗对得上的容差（格）。
 *   候选坐标是「原点 + 方位 × 距离」四舍五入出来的，差一格以内很正常；
 *   **容差只用来把候选绑到某一扇具体的门窗上，绝不用来放行** —— 绑上了还要回去问 entryVerdict。
 * ENTRANCE_DROP_LIMIT：本趟丢掉几个入口之后就不再听入口信号（只朝终点走）。
 * IDLE_SPIN_LIMIT：连着几次「没走出一步」的入口处置之后收手（入口来回换也不许变成死循环）。
 */
const ENTRY_MATCH_TILES = 1.5;
const ENTRANCE_DROP_LIMIT = 3;
const IDLE_SPIN_LIMIT = 12;

/** 「这一脚是被僵尸打断的」用的动作名与结局。 */
const MELEE_ACTION_HINT = /zombie_at_arm|ISMelee|ISAttack|critical_melee_escape/i;
const BITTEN_OUTCOME = /cancel|preempt|abort|interrupt|supersed|replac/i;

/**
 * 换方向的顺序（单位：转几个 45°，正数是顺时针）。
 * 默认：直走 → 偏 45° → 偏 90° → 反偏 45° → 反偏 90° → 掉头 135°。
 */
const TURNS_FREE = [0, 1, 2, -1, -2, 3];
const TURNS_PLUS_BLOCKED = [0, -1, -2, 1, 2, -3];
const TURNS_BOTH_BLOCKED = [0, 3, -3, 1, -1, 2];

/**
 * sectors 里的入口信号：门最值钱，其次是室内外过渡那一格（院子门 / 门槛），
 * 最后才是要翻的可开窗。penalty 把「种类」折算成几格的代价，和距离一起比。
 */
const SIGNAL_KINDS = [
  { key: "door", label: "门", penalty: 0, fields: ["doorDist"] },
  { key: "toggle", label: "进出屋的门槛", penalty: 1.5, fields: ["indoorOutdoorToggleDist"] },
  { key: "window", label: "可翻的窗", penalty: 3, fields: ["windowDist", "windowDest"] }
];

/**
 * 入口被否时的人话（第 26 代）。刻意不复用 lib/doors.FAIL_LABEL 的整句：
 * 那里写的是「门锁着没钥匙」，套在一扇窗上就说不通了；这里的每一句都只说「为什么过不去」。
 */
const ENTRY_FAIL_LABEL = {
  barricade: "被钉死",
  locked: "锁着没钥匙",
  blocked: "翻不过 / 打不开",
  far: "不在同一层",
  unreachable: "够不到",
  other: "认不出来",
  hidden: "快照里看不见这扇门窗",
  unverified: "离得太远看不清能不能过"
};

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function clampInt(value, fallback, low, high) {
  const number = Math.round(num(value, fallback));
  return Math.min(high, Math.max(low, number));
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，只取真实值，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function dirText(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "前";
}

/** 距离写成人话：4.37 → \"4.4\"；量不到就写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/** 最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/**
 * 最近的一只**真威胁**（米）：只认 targetsPlayer / meleeReachable / 同屋，口径全仓唯一，
 * 就在 lib.threats。隔着墙的直线距离不算 —— 那是 lib.threats 开头记过的那次事故。
 * lib.threats 读不到时退回「所有僵尸里最近的」，宁可按近处处理，也不许因此停下判断。
 */
function nearestRealThreat(raw) {
  const threats = lib.threats;
  if (threats && typeof threats.realNearest === "function") {
    const found = threats.realNearest(((raw || {}).state || {}).nearestZombies);
    return Number.isFinite(found.distance) ? found.distance : Infinity;
  }
  return nearestZombie(raw);
}

/**
 * 现在是不是赤脚（第 23 代）。只认引擎字段，绝不猜：
 *   state.barefoot === true，或 state.shoesCondition === null。
 * **穿袜子不会改变这两个字段** —— 现场实测穿上 Base.Socks_Heavy 之后仍是 true / null，
 * 所以穿上袜子也照样算赤脚，长途一样拒绝，小跑也一样禁止（第 25 代）。
 * 字段整个缺失（undefined）不算赤脚：缺数据不许凭空把人拦下来。
 */
function barefootNow(raw) {
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return true;
  return state.shoesCondition === null;
}

/** 这一帧的体力（state.endurance）；取不到就当 0，宁可不跑。 */
function enduranceOf(raw) {
  const value = Number(((raw || {}).state || {}).endurance);
  return Number.isFinite(value) ? value : 0;
}

/**
 * 第 25 代：这一段该不该跑起来。三条门缺一不可，另加两道上限：
 *   ① 体力 > 0.35（体力常年是 1，所以这条几乎总放行；真跑掉了就自动停）；
 *   ② 最近的真威胁在 12 米以内（lib.threats 的口径，隔墙的不算）；
 *   ③ 不赤脚 —— 赤脚永远不许 run:true，没有任何例外；
 *   ④ 连续小跑还没到 2 段（sprintLegs 是「连着跑了几段」，走一段慢走就清零）。
 * 威胁退到 12 米外、或体力掉到 0.35，这里下一次就自己返回 false —— 回落不需要谁下命令。
 */
function canSprint(raw, sprintLegs) {
  if (sprintLegs >= SPRINT_LEG_CAP) return false;
  if (barefootNow(raw)) return false;
  if (!(enduranceOf(raw) > SPRINT_ENDURANCE_MIN)) return false;
  return nearestRealThreat(raw) < SPRINT_THREAT_RANGE;
}

/**
 * 这一帧的时间戳（毫秒）。raw 顶层 tick 优先，其次 state.tick，再其次 control.frame × 帧长；
 * 都取不到就返回 NaN，交给累加估算兜底。绝不用 Date。
 */
function stampMs(raw) {
  const root = raw || {};
  const direct = Number(root.tick);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inner = Number((root.state || {}).tick);
  if (Number.isFinite(inner) && inner > 0) return inner;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame >= 0) return frame * FRAME_MS;
  return NaN;
}

/**
 * 时间预算：测量值（tick / frame）与累加估算（每个等待回合算一帧）取较大者。
 */
function makeBudget(ctx, maxMs) {
  const startMs = stampMs(ctx.raw() || {});
  let estimated = 0;

  const elapsed = () => {
    const measured = stampMs(ctx.raw() || {});
    if (Number.isFinite(startMs) && Number.isFinite(measured)) {
      const span = measured - startMs;
      if (Number.isFinite(span) && span > 0) return Math.max(estimated, span);
    }
    return estimated;
  };

  return {
    limit: maxMs,
    spend: (ms) => {
      estimated += Math.max(0, num(ms, FRAME_MS));
    },
    elapsed: elapsed,
    exceeded: () => elapsed() >= maxMs
  };
}

/** sectors 的扇区数组：raw.sectors 既可能是数组，也可能是带 .sectors 的盒子。 */
function sectorList(raw) {
  const box = (raw || {}).sectors;
  if (Array.isArray(box)) return box;
  if (box && Array.isArray(box.sectors)) return box.sectors;
  return [];
}

/** 扇形统计的圆心（survey 的原点，可能和脚下这一格差一点）；取不到就用脚下。 */
function sectorOrigin(raw) {
  const box = (raw || {}).sectors;
  const origin = box && box.origin ? box.origin : null;
  if (origin) {
    const x = Number(origin.x);
    const y = Number(origin.y);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  }
  return posOf(raw);
}

/* ── 门口判据：全仓唯一一份在 lib/doors，这里只负责问它（第 26 代）──────── */

/**
 * 门口判据的唯一入口：优先命名空间 lib.doors，取不到就退回扁平的 lib 本身。
 * 两条路是同一套函数 —— 本技能不许自己再写第二份「锁着就跳过」的兜底判据，
 * 那正是「同一帧两处相反结论」的病根。
 */
function entryRulesOf() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.entryVerdict === "function") return shared;
  return lib;
}

/** 这一行是门还是窗；认不出来返回空串（判据同 lib/doors.kindOf）。 */
function kindOfRow(row) {
  if (!row) return "";
  const rules = entryRulesOf();
  if (rules && typeof rules.kindOf === "function") {
    const kind = rules.kindOf(row);
    if (kind === "window" || kind === "door") return kind;
    if (kind === "") return "";
  }
  const type = String(row.type || "");
  const klass = String(row.class || "");
  if (type === "window" || klass === "IsoWindow") return "window";
  if (type === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 不能进的原因写成人话。 */
function failLabelOf(reason) {
  const key = String(reason === undefined || reason === null ? "" : reason);
  return ENTRY_FAIL_LABEL[key] || "进不去";
}

/**
 * 这一扇门窗能不能过 —— 只问 lib/doors.entryVerdict。
 * 判据取不到时退回最保守的三条否决（被钉死 / 翻不过的窗 / 锁着，没钥匙一律按过不去算）：
 * 宁可少走一趟，也不许再拿一扇翻不过去的窗当入口。
 */
function verdictOfRow(raw, row, floor) {
  const rules = entryRulesOf();
  if (rules && typeof rules.entryVerdict === "function") {
    const verdict = rules.entryVerdict(raw, row, { z: floor });
    if (verdict && typeof verdict === "object" && typeof verdict.ok === "boolean") return verdict;
  }
  if (!row) return { ok: false, reason: "other" };
  if (row.barricaded === true) return { ok: false, reason: "barricade" };
  const kind = kindOfRow(row);
  if (kind === "window") {
    if (row.climbable === false) return { ok: false, reason: "blocked" };
    return { ok: true, reason: "window" };
  }
  if (kind !== "door") return { ok: false, reason: "other" };
  if (row.locked === true) return { ok: false, reason: "locked" };
  return { ok: true, reason: "door" };
}

/** doors 快照里离这一格最近的那扇门窗（同层、容差 ENTRY_MATCH_TILES）；没有就返回 null。 */
function entryRowNear(raw, tile, floor) {
  let best = null;
  let bestDelta = Infinity;
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (kindOfRow(row) === "") continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    const rowX = Number(row.x);
    const rowY = Number(row.y);
    if (!Number.isFinite(rowX) || !Number.isFinite(rowY)) continue;
    const delta = lib.distanceBetween({ x: rowX, y: rowY }, tile);
    if (!(delta <= ENTRY_MATCH_TILES)) continue;
    if (delta < bestDelta) {
      bestDelta = delta;
      best = row;
    }
  }
  return best;
}

/** doors 快照覆盖到这一格了吗（半径 / 楼层都对得上才算覆盖）。 */
function snapshotCovers(raw, tile, floor) {
  const box = (raw || {}).doors || {};
  if (box.ok === false) return false;
  const radius = Number(box.radius);
  if (!(radius > 0)) return false;
  const boxZ = Number(box.z);
  if (Number.isFinite(boxZ) && boxZ !== floor) return false;
  return lib.distanceBetween(posOf(raw), tile) <= radius;
}

/**
 * 核一个候选入口（第 26 代的核心）：
 *   一、那一格上真有门窗 → 问 verdictOfRow；过不去就如实说清是哪一种；
 *   二、室内外切换点 + 快照里那一圈没有门窗板 → 那是没有门板的开口，可以当入口；
 *   三、sectors 说有门窗、快照里看不见 →
 *      · 快照本来就没覆盖到那儿：看不清，按不能进算（看不见的门窗不许赌）；
 *      · 覆盖到了却什么都没有：这条线索是假的，也按不能进算。
 * 返回 { ok, reason, label, row, objectKey }。ok === true 才允许替换 goal。
 */
function verifyEntry(raw, candidate, floor) {
  const tile = { x: candidate.x, y: candidate.y };
  const row = entryRowNear(raw, tile, floor);
  if (row !== null) {
    const verdict = verdictOfRow(raw, row, floor);
    const kind = kindOfRow(row);
    const objectKey = row.objectKey === undefined || row.objectKey === null ? "" : String(row.objectKey);
    if (verdict.ok === true) {
      return {
        ok: true,
        reason: "",
        label: kind === "window" ? "窗" : "门",
        row: row,
        objectKey: objectKey
      };
    }
    const reason = String(verdict.reason || "other");
    return { ok: false, reason: reason, label: failLabelOf(reason), row: row, objectKey: objectKey };
  }

  if (candidate.kind === "toggle") {
    // 室内外切换点本来就是「一格门槛」，快照里没有门板 = 这里是没有门板的开口。
    return { ok: true, reason: "", label: candidate.label, row: null, objectKey: "" };
  }

  const reason = snapshotCovers(raw, tile, floor) ? "hidden" : "unverified";
  return { ok: false, reason: reason, label: failLabelOf(reason), row: null, objectKey: "" };
}

/**
 * 走途中再看一眼已经在追的那个入口（只读最新快照）。
 * **只有快照里那扇门窗明确判死**才返回一句人话；看不见 / 状态没变一律返回空串 ——
 * 走近了反而从快照里消失的入口不许丢，缺数据不是证据，不许把人扔在半路。
 */
function recheckEntrance(raw, entrance, floor) {
  if (!entrance) return "";
  const key = entrance.objectKey === undefined || entrance.objectKey === null
    ? ""
    : String(entrance.objectKey);
  let row = null;
  if (key !== "") {
    for (const one of lib.asList(((raw || {}).doors || {}).doors)) {
      if (one && String(one.objectKey) === key) {
        row = one;
        break;
      }
    }
  }
  if (row === null) row = entryRowNear(raw, { x: entrance.x, y: entrance.y }, floor);
  if (row === null) return "";
  const verdict = verdictOfRow(raw, row, floor);
  if (verdict.ok === true) return "";
  return failLabelOf(verdict.reason);
}

/**
 * 扫 sectors 找入口候选，并从「最像入口」的那一头开始逐个核（第 26 代）。
 *
 * sectors 只负责指方向：「这一边 20 格内有扇门 / 一扇窗 / 一个室内外门槛」。
 * 它**不是通行许可**，也不是拒绝 —— 能不能过一律回去问 verifyEntry（最后落到 lib/doors）。
 * 排序仍是「距离 + 种类代价」；被否掉的候选进 rejected（供上层打一行浮字说原因），
 * 第一个核过的才作为 signal 返回；一个都没有就是 null，调用方照旧朝原目标走。
 *
 * 第 27 代：skipEntrances 为 true 时调用方根本不会调到这里（整趟不听入口信号）。
 *
 * options: { here, goal, floor, banned }
 *   · goal   —— 原终点：候选必须朝它**推进**（比现在离终点更近）才值得换目标；
 *   · banned —— 本趟已被否掉 / 已丢掉的那些候选（键是 objectKey 或 \"tile:x,y\"）。
 * 返回 { signal: null | 候选, rejected: [{ key, label, why, distance }] }。
 */
function entranceSignal(raw, options) {
  const opts = options || {};
  const out = { signal: null, rejected: [] };
  const entries = sectorList(raw);
  if (entries.length === 0) return out;

  const origin = sectorOrigin(raw);
  const here = opts.here || posOf(raw);
  const goal = opts.goal || here;
  const banned = opts.banned || {};
  const floor = Number.isFinite(Number(opts.floor)) ? Number(opts.floor) : floorOf(raw, 0);
  const remaining = lib.distanceBetween(here, goal);

  const candidates = [];
  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir === undefined || entry.dir === null ? "" : entry.dir).toUpperCase();
    if (dir === "") continue;
    const unit = lib.unitVector(dir);

    for (const kind of SIGNAL_KINDS) {
      let distance = Infinity;
      for (const field of kind.fields) {
        const value = entry[field];
        if (value === null || value === undefined) continue;
        const number = Number(value);
        if (Number.isFinite(number) && number > 0 && number < distance) distance = number;
      }
      if (!Number.isFinite(distance)) continue;

      const x = Math.round(origin.x + unit.x * distance);
      const y = Math.round(origin.y + unit.y * distance);
      candidates.push({
        score: distance + kind.penalty,
        kind: kind.key,
        label: kind.label,
        dir: dir,
        distance: distance,
        x: x,
        y: y,
        key: "tile:" + x + "," + y,
        objectKey: "",
        row: null
      });
    }
  }
  if (candidates.length === 0) return out;
  candidates.sort((left, right) => left.score - right.score);

  for (const candidate of candidates) {
    // 站在脚下那一格不算入口（走也走不到它）；必须在 1 格以外。
    if (!(candidate.distance >= 1)) continue;
    // 必须朝原终点推进：换一个比现在离终点更远的目标就不是「入口优先」了。
    if (!(candidate.distance < remaining)) continue;
    if (banned[candidate.key] === true) continue;

    const check = verifyEntry(raw, candidate, floor);
    if (check.ok !== true) {
      out.rejected.push({
        key: candidate.key,
        label: candidate.label,
        why: check.label,
        distance: candidate.distance
      });
      continue;
    }
    candidate.row = check.row;
    candidate.objectKey = check.objectKey;
    if (check.label !== "") candidate.label = check.label;
    if (check.objectKey !== "") candidate.key = check.objectKey;
    if (banned[candidate.key] === true) continue;
    out.signal = candidate;
    return out;
  }
  return out;
}

/**
 * 每一段的 nav_head 参数，全仓只在这里拼一次：
 * 矮栅栏能跨（allowHop）、可开的窗能翻（allowWindow），两道护栏都关掉。
 * run 只有第 25 代那三条门全过才会是 true；调用方不传（或传 false）就是慢走，
 * 贴墙滑行那几脚一律走这条默认（横着挪时跑起来只会撞得更狠）。
 */
function headParams(dir, dist, run) {
  return {
    dir: dir,
    dist: dist,
    run: run === true,
    allowHop: true,
    allowWindow: true,
    bleedGuard: false,
    threatGuard: false
  };
}

/* ── 第 28 代（软层第 61 代）：贴身让路闸 —— 只接线，判据与协程都在 lib/reach ── */

/**
 * 每一处位移（主腿的 nav_head、贴墙滑行的每一脚）之前都必须先过这道闸。
 *
 * 现场铁证：僵尸 0.62 米、什么都不发的时候，guard 的 clear_pocket peel 相把距离
 * 从 0.62 米拉到 7.31 米（生命 100%、零新增流血）；只要本技能发一条 nav_head，
 * 事件流里立刻出现「打断了一个正在进行的长动作 grabbed_hold_peel」，
 * 相序从头再来，距离回到 0.43 米。贴身圈里发位移的净收益是负的 —— 换来的只有姿态被 abort。
 *
 * 判据与让路一个字都不在这里：lib.armBandThreat（同层 + 站着 + 真威胁 +
 * distance <= lib.ARM_REACH，或 cerebellum 停在 peel / retreat 撤离相）与
 * lib.holdForGuard（**只 emit 空浮字推进回合、绝不碰身体**，最长 lib.ARM_BAND_WAIT_ROUNDS = 6 拍）。
 * 本文件里**不许**出现 1.7 这个数字，也不许自写第二份判据 —— 那正是「同一帧两处相反结论」的老病。
 *
 * 返回 { ok, cleared, waited, why }：
 *   · ok === true  → 贴身圈是空的（或刚好被 guard 清掉了），这一腿可以发；
 *   · ok === false → 等满 6 拍仍在圈里，调用方**必须**如实收队（stopBy = \"armBand\"），
 *                    把方向盘整块交回 guard。
 */
function* armBandGate(ctx, budget, note) {
  const judge = typeof lib.armBandThreat === "function" ? lib.armBandThreat : null;
  const hold = typeof lib.holdForGuard === "function" ? lib.holdForGuard : null;
  if (judge === null || hold === null) {
    // 判据取不到（加载顺序的最后一道兜底）：缺数据不许凭空把人钉在原地，按原样走。
    return { ok: true, cleared: true, waited: 0, why: "" };
  }

  const first = judge(ctx.raw() || {});
  if (first.busy !== true) return { ok: true, cleared: true, waited: 0, why: first.why };

  const why = first.why === "" ? "贴身圈里有东西" : first.why;
  // 同一个局面只喊一次，免得 4Hz 上反复刷同一句浮字。
  if (!note || note.text !== why) {
    if (note) note.text = why;
    yield ctx.emit("贴身圈没清空（" + why + "），这一腿先不发，让 guard 把姿态跑完", "warn");
  }

  const released = yield* hold(ctx, { budget: budget });
  const cleared = released.cleared === true;
  const finalWhy = released.why !== "" ? released.why : why;
  return { ok: cleared, cleared: cleared, waited: released.waited, why: finalWhy };
}

/** 「同一方向连续被挡几次」的账本：普通对象，键是 COMPASS 字母。 */
function streakOf(streaks, dir) {
  const value = Number(streaks[dir]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function bumpStreak(streaks, dir) {
  if (dir === undefined || dir === null || dir === "") return;
  streaks[dir] = streakOf(streaks, dir) + 1;
}

function clearStreak(streaks, dir) {
  if (dir === undefined || dir === null || dir === "") return;
  streaks[dir] = 0;
}

/** 这一类现场该用哪张偏转表。 */
function turnTable(mem) {
  if (mem.plusBlocked === true && mem.minusBlocked === true) return TURNS_BOTH_BLOCKED;
  if (mem.plusBlocked === true) return TURNS_PLUS_BLOCKED;
  return TURNS_FREE;
}

/** 偏转候选：从「被挡几次」对应的那一格开始，把整张表绕一圈排成优先顺序。 */
function turnCandidates(blocks, mem) {
  const order = turnTable(mem);
  const index = Math.min(Math.max(0, Math.round(num(blocks, 0))), order.length - 1);
  const out = [];
  for (let step = 0; step < order.length; step += 1) {
    out.push(order[(index + step) % order.length]);
  }
  return out;
}

/**
 * 这一段该转几个 45°。avoidRepeatDir 打开时，先把「同一方向连续被挡 ≥ 2 次」的候选降权。
 * 第 24 代：被僵尸咬断两次的方向（badDirs）同样降权，优先级排在墙之后 ——
 * 墙是确定的、被咬是随机的，先避开确定的那一个没坏处。
 */
function chooseTurn(base, blocks, mem, streaks, avoidRepeat, badDirs) {
  const candidates = turnCandidates(blocks, mem);
  const hasBad = badDirs !== undefined && badDirs !== null && Object.keys(badDirs).length > 0;
  if (avoidRepeat !== true && !hasBad) return candidates[0];

  for (const turn of candidates) {
    const dir = lib.compassTurn(base, turn);
    if (hasBad && badDirs[dir] === true) continue;
    if (avoidRepeat !== true || streakOf(streaks, dir) < REPEAT_LIMIT) return turn;
  }

  // 全部候选都被降权：先挑「没被僵尸咬过」的，再挑「被挡最少」的。
  let best = candidates[0];
  let bestScore = Infinity;
  for (const turn of candidates) {
    const dir = lib.compassTurn(base, turn);
    const bite = hasBad && badDirs[dir] === true ? 100 : 0;
    const score = bite + streakOf(streaks, dir);
    if (score < bestScore) {
      bestScore = score;
      best = turn;
    }
  }
  return best;
}

/** 僵尸分档：2 米内整趟作废；2~6 米只提醒一次，不抢身体。返回新的「已提醒」状态。 */
function* warnGate(ctx, near, warned) {
  if (!(near < WARN_DIST)) return false;
  if (warned !== true) {
    yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着走", "warn");
  }
  return true;
}

/**
 * 这一脚有没有被僵尸打断的**动作证据**（第 24 代）。
 * 看 recentActions：本段开始之后，出现被 cancelled / preempted 的挥砍动作
 * （zombie_at_arm / ISMeleeAttack / critical_melee_escape 那一类）就算。
 * 只认引擎自己写下的动作记录，不靠猜。
 */
function bittenByZombie(raw, sinceTick) {
  const state = (raw || {}).state || {};
  for (const entry of lib.asList(state.recentActions)) {
    if (!entry || typeof entry !== "object") continue;
    const tick = Number(entry.tick);
    if (Number.isFinite(tick) && sinceTick > 0 && tick < sinceTick) continue;
    const label = String(entry.type || entry.name || entry.actionType || "");
    if (!MELEE_ACTION_HINT.test(label)) continue;
    const outcome = String(entry.outcome || entry.status || "");
    if (BITTEN_OUTCOME.test(outcome)) return true;
  }
  return false;
}

/**
 * 等这一段走完（只打浮字、不碰身体，不会把正在跑的移动顶掉）。
 * 返回 { moved, rounds, aborted }。
 */
function* settleLeg(ctx, before, want, budget) {
  const half = Math.max(0.5, want * 0.5);
  const cap = Math.min(LEG_ROUNDS_MAX, START_GRACE + Math.ceil(want * ROUNDS_PER_TILE));

  let moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  let quiet = 0;
  let rounds = 0;
  let aborted = false;

  while (rounds < cap) {
    if (moved >= half) break;
    if (budget.exceeded()) break;

    const raw = ctx.raw() || {};
    if (nearestZombie(raw) < ABORT_DIST) {
      aborted = true;
      break;
    }

    const now = lib.distanceBetween(before, posOf(raw));
    if (now > moved + PROGRESS_EPS) {
      moved = now;
      quiet = 0;
    } else if (moved > PROGRESS_EPS || rounds >= START_GRACE) {
      quiet += 1;
    }
    if (quiet >= STILL_ROUNDS) break;

    budget.spend(FRAME_MS);
    rounds += 1;
    yield ctx.emit("", "act");
  }

  moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  return { moved: moved, rounds: rounds, aborted: aborted };
}

/**
 * 贴墙滑行：与目标方位垂直的两侧各试一次，谁回读到真位移就往那边滑。
 * 滑行一律慢走（headParams 不传 run）：这是「前面是墙」时横着挪，跑起来只会撞得更狠。
 *
 * 第 28 代：滑行也是位移，**每一脚之前一样先过贴身闸**（armBandGate）。
 * 闸没过就带着 held = true 返回，由主循环如实收队 —— 绝不在贴身圈里发第二类位移命令。
 *
 * 返回 { moved, attempts, dir, readError, aborted, held, why }。
 */
function* slideAlong(ctx, base, span, budget, mem, streaks, avoidRepeat, armNote) {
  const plus = lib.compassTurn(base, 2);
  const minus = lib.compassTurn(base, -2);
  const sides = [];

  if (mem.plusBlocked === true && mem.minusBlocked !== true) sides.push(minus, plus);
  else if (mem.minusBlocked === true && mem.plusBlocked !== true) sides.push(plus, minus);
  else sides.push(plus, minus);

  if (avoidRepeat === true && sides.length > 1 &&
      streakOf(streaks, sides[1]) < streakOf(streaks, sides[0])) {
    sides.reverse();
  }

  const need = Math.max(SLIDE_MIN_PROGRESS, span * SLIDE_MOVE_RATIO);
  let moved = 0;
  let attempts = 0;
  let used = "";
  let readError = "";

  for (const dir of sides) {
    if (budget.exceeded()) break;

    // 第 28 代：滑行这一脚也一样，先问贴身闸（判据与让路都在 lib/reach）。
    const gate = yield* armBandGate(ctx, budget, armNote);
    if (gate.ok !== true) {
      return {
        moved: moved,
        attempts: attempts,
        dir: used,
        readError: readError,
        aborted: false,
        held: true,
        why: gate.why
      };
    }

    const before = posOf(ctx.raw() || {});
    const resp = yield ctx.call("nav_head", headParams(dir, span, false));
    const settled = yield* settleLeg(ctx, before, span, budget);
    attempts += 1;

    if (settled.aborted) {
      return {
        moved: moved,
        attempts: attempts,
        dir: used,
        readError: readError,
        aborted: true,
        held: false,
        why: ""
      };
    }

    if (settled.moved >= need) {
      moved += settled.moved;
      used = dir;
      break;
    }

    bumpStreak(streaks, dir);
    if (resp && resp.error) readError = String(resp.error);
  }

  return {
    moved: moved,
    attempts: attempts,
    dir: used,
    readError: readError,
    aborted: false,
    held: false,
    why: ""
  };
}

export function* run(params, ctx) {
  const options = params || {};
  // 目标坐标：优先 targetX/targetY，也认 x/y 的老写法。
  const targetX = Number(options.targetX !== undefined ? options.targetX : options.x);
  const targetY = Number(options.targetY !== undefined ? options.targetY : options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标（targetX / targetY），原地不动");
  }

  const originalGoal = { x: targetX, y: targetY };
  const goalText = "(" + Math.round(targetX) + "," + Math.round(targetY) + ")";
  const legTiles = clampInt(options.legTiles, DEFAULT_LEG_TILES, 1, LEG_TILE_CAP);
  const maxLegs = clampInt(options.maxLegs, DEFAULT_MAX_LEGS, 1, 4000);
  const maxMs = positiveOr(options.maxMs, DEFAULT_MAX_MS);
  const avoidRepeat = options.avoidRepeatDir !== false;
  const avoidZombies = options.avoidZombies !== false;
  const sprintAllowed = options.sprintWhenChased !== false;
  // 第 27 代：赶路模式。true = 整趟不听 sectors 的门口 / 窗 / 门槛信号，goal 永远是终点。
  const skipEntrances = options.skipEntrances === true;
  const slideSpan = Math.min(SLIDE_MAX, Math.max(SLIDE_MIN, legTiles));

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = posOf(first);
  const startFloor = floorOf(first, 0);
  const startRemaining = lib.distanceBetween(startPos, originalGoal);
  const startText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";

  // ⑤ 赤脚自检（第 23 代）：赤脚 + 目标大于 60 格 = 整趟拒绝，绝不出发。
  // 现场死因：赤脚走五百多格 → 脚磨穿 → 感染 → 包不上（包里 0 块布）→ 掉血到 0。
  // 穿上 Base.Socks_Heavy 也救不了 —— 袜子占袜子槽，barefoot / shoesCondition 一个字都不变。
  if (barefootNow(first) && startRemaining > BAREFOOT_LONG_TRIP) {
    const goalK = Math.round(startRemaining);
    yield ctx.emit(
      "赤脚，不走这种长途（目标 " + goalK + " 格）—— 先去找鞋",
      "warn"
    );
    return ctx.done(
      "赤脚，不走这种长途（目标 " + goalK + " 格）：现在在 " + startText + "，目标 " + goalText +
        "，离 " + goalK + " 格，超过赤脚一次 " + BAREFOOT_LONG_TRIP +
        " 格的上限；没有鞋就走这么远，脚会磨穿、感染、然后包不上（包里没有布）一路掉血。" +
        "先换上鞋（袜子不算鞋），或者改成 " + BAREFOOT_LONG_TRIP + " 格以内的分段慢走"
    );
  }

  if (startRemaining <= ARRIVE_RADIUS) {
    return ctx.done("已经站在 " + startText + "，离目标 " + goalText + " 只剩 " +
      lib.roundNumber(startRemaining, 1) + " 格，不用走");
  }

  const startNear = nearestZombie(first);
  if (startNear < ABORT_DIST) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，这趟先不走；在 " + startText +
      "，离目标 " + goalText + " 还差 " + Math.round(startRemaining) + " 格");
  }

  const budget = makeBudget(ctx, maxMs);
  let warned = startNear < WARN_DIST;

  yield ctx.emit(
    "走长途：从 " + startText + " 去 " + goalText + "，还有 " + Math.round(startRemaining) +
      " 格，一段 " + legTiles + " 格慢慢走（第 " + startFloor + " 层，矮栏和窗都敢过）" +
      (skipEntrances ? "，这趟不听门口信号，直奔终点" : ""),
    "act"
  );

  // 当前目标：默认是终点；核过能进的入口才允许换成那一格（第 26 代）。
  // 第 27 代：skipEntrances 为 true 时 goal 从头到尾都只是 originalGoal，一次都不换。
  let goal = { x: originalGoal.x, y: originalGoal.y };
  let goalNowText = goalText;
  let entrance = null;
  let entranceActive = false;
  // 第 26 代：被否掉 / 被丢掉的入口账本，以及「丢几次就不再听入口信号」的上限。
  const bannedEntries = {};
  const notedEntries = {};
  let entranceDrops = 0;
  let entranceDisabled = false;
  // 连着几次「入口处置完一步都没走出去」：走成一段就清零，攒满就收手（死循环的上界）。
  let idleSpins = 0;

  // 连续真挡计数、累计位移、段数；mem 记「哪一侧是临时障碍」，streaks 记「哪个方向连着被挡几次」。
  let legs = 0;
  let walked = 0;
  let blocks = 0;
  let lastError = "";
  let stopBy = "legs";
  const mem = { plusBlocked: false, minusBlocked: false };
  const streaks = {};

  // 第 28 代：贴身闸的账。armNote 只用来去重浮字；armWhy 是收尾报告里要如实说出的那句。
  const armNote = { text: "" };
  let armWhy = "";

  // 第 24 代：绕僵尸的账。
  // bittenStreak = 连着几段被僵尸咬断（干净走完一段就清零）；
  // detours = 累计偏开几段；avoidNote = 上一次打过的浮字，同一个局面只打一次；
  // lastBittenDir = 最近一次被咬断的方位，收尾报告里要说出来。
  let bittenStreak = 0;
  let detours = 0;
  let avoidNote = "";
  let lastBittenDir = "";

  // 第 25 代：小跑的账。
  // sprintLegs = 连着跑了几段（走一段慢走就清零，超过 2 段强制慢走）；
  // sprintTotal = 这一趟一共跑了几段，收尾报告里说给观众听。
  let sprintLegs = 0;
  let sprintTotal = 0;

  /**
   * 丢掉当前这个入口（第 26 代）：拉黑它的 objectKey 与格子、退回原终点、
   * 丢够 ENTRANCE_DROP_LIMIT 次之后就彻底不再听入口信号。返回被丢掉的那个，供浮字用。
   */
  const dropEntrance = () => {
    const last = entrance;
    entranceDrops += 1;
    if (last !== null && last !== undefined) {
      if (last.objectKey !== undefined && last.objectKey !== null && String(last.objectKey) !== "") {
        bannedEntries[String(last.objectKey)] = true;
      }
      bannedEntries["tile:" + last.x + "," + last.y] = true;
    }
    entrance = null;
    entranceActive = false;
    goal = { x: originalGoal.x, y: originalGoal.y };
    goalNowText = goalText;
    if (entranceDrops >= ENTRANCE_DROP_LIMIT) entranceDisabled = true;
    return last;
  };

  // 双保险之一：段数上限。每圈至少消耗一段（滑行也算），循环一定收敛。
  while (legs < maxLegs) {
    // 双保险之二：时间预算。
    if (budget.exceeded()) {
      stopBy = "time";
      break;
    }

    const raw = ctx.raw() || {};
    const here = posOf(raw);
    const floorNow = floorOf(raw, startFloor);
    const remaining = lib.distanceBetween(here, goal);

    // 第 26 代：已经在追的那个入口，每圈用最新快照再核一次。
    // 只有「门窗明确判死」（锁上 / 钉死 / 翻不过 / 换层）才丢；看不见不算证据。
    // 第 27 代：skipEntrances 时根本不会有在追的入口，这一段自然不进来。
    if (entranceActive && entrance !== null) {
      const dead = recheckEntrance(raw, entrance, floorNow);
      if (dead !== "") {
        const poor = dropEntrance();
        yield ctx.emit(
          "那个" + (poor !== null && poor !== undefined ? poor.label : "入口") + "现在" + dead +
            "，不去了，接着朝终点走",
          "warn"
        );
        idleSpins += 1;
        if (idleSpins >= IDLE_SPIN_LIMIT) {
          stopBy = "loop";
          break;
        }
        continue;
      }
    }

    // 到达判定：真实距离 ≤ 4 格。到了核过的入口也在这里收手。
    if (remaining <= ARRIVE_RADIUS) {
      // 一步没走就已经站在这个「入口」上：它救不了这趟路，当废丢掉，退回原目标继续走。
      if (entranceActive && entrance !== null && legs === 0 && walked < 1) {
        const poor = dropEntrance();
        yield ctx.emit(
          "这个" + (poor !== null && poor !== undefined ? poor.label : "入口") +
            "几乎就在脚下，走都走不到它，不算入口，改回原目标继续走",
          "warn"
        );
        idleSpins += 1;
        if (idleSpins >= IDLE_SPIN_LIMIT) {
          stopBy = "loop";
          break;
        }
        continue;
      }
      stopBy = entranceActive ? "entrance" : "arrived";
      break;
    }

    // 僵尸 2 米内放弃整趟；2~6 米只提醒不停。
    const near = nearestZombie(raw);
    if (near < ABORT_DIST) {
      stopBy = "zombie";
      break;
    }
    warned = yield* warnGate(ctx, near, warned);

    // ④ 入口信号优先于终点 —— 但只有核过能进的入口才允许替换 goal（第 26 代）。
    // 第 27 代：skipEntrances 为 true 时这一整块都不执行 —— 不扫、不核、不换 goal，
    // 目的是让长路「别停」：赶路和进楼是两件事，进楼交给 break_in / enter_and_loot。
    if (!skipEntrances && !entranceDisabled && !entranceActive) {
      const scan = entranceSignal(raw, {
        here: here,
        goal: originalGoal,
        floor: floorNow,
        banned: bannedEntries
      });
      for (const bad of scan.rejected) {
        if (notedEntries[bad.key] === true) continue;
        notedEntries[bad.key] = true;
        yield ctx.emit(
          "sectors 报的那个" + bad.label + "进不去（" + bad.why + "），不当入口，接着朝终点走",
          "warn"
        );
      }
      const signal = scan.signal;
      if (signal !== null) {
        entrance = signal;
        entranceActive = true;
        goal = { x: signal.x, y: signal.y };
        goalNowText = "(" + signal.x + "," + signal.y + ")";
        yield ctx.emit(
          "发现" + signal.label + "：在 " + goalNowText + "（" + dirText(signal.dir) + "边 " +
            Math.round(signal.distance) + " 格，快照核过能过），先不去终点，改去那儿",
          "gain"
        );
        idleSpins += 1;
        if (idleSpins >= IDLE_SPIN_LIMIT) {
          stopBy = "loop";
          break;
        }
        continue;
      }
    }

    // ①② 算方位、发这一段：只给方位不给落点，位移自己量。
    const base = lib.bearingBetween(here, goal);
    const span = Math.max(1, Math.min(legTiles, Math.ceil(remaining)));

    // 第 24 代：先问「正对着走会不会撞进尸群」。会 → 这一脚偏开。
    const legTick = num(raw.tick, 0);
    const tickNow = stampMs(raw);
    const badDirs = lib.threats && typeof lib.threats.demotedDirs === "function"
      ? lib.threats.demotedDirs(tickNow)
      : {};
    const avoid = avoidZombies && lib.threats && typeof lib.threats.avoidBearing === "function"
      ? lib.threats.avoidBearing(raw, goal, { span: span, tickMs: tickNow })
      : null;

    let turn;
    let dir;
    if (avoid !== null) {
      turn = avoid.turn;
      dir = avoid.dir;
      detours += 1;
      const note = avoid.base + ">" + avoid.dir;
      if (note !== avoidNote) {
        avoidNote = note;
        const because = avoid.baseDemoted
          ? "往" + dirText(avoid.base) + "那条道连着被僵尸咬断过"
          : dirText(avoid.base) + "方向 " + metres(avoid.wedgeNearest) + " 米内压着 " +
            avoid.wedgeCount + " 只僵尸";
        yield ctx.emit(
          because + "，这一脚偏到" + dirText(avoid.dir) + "（落点离开它们 " +
            metres(avoid.clearance) + " 米，仍朝目标走）",
          "warn"
        );
      }
    } else {
      turn = chooseTurn(base, blocks, mem, streaks, avoidRepeat, badDirs);
      dir = lib.compassTurn(base, turn);
      avoidNote = "";
    }

    // 第 25 代：被追近就小跑一段，但体力、距离、赤脚三道门 + 连续 2 段的上限全部要过。
    // 默认（不满足条件）= 慢走，和小跑只差这一个 run 参数，其余参数一个字不动。
    const sprint = sprintAllowed && canSprint(raw, sprintLegs);
    if (sprint) {
      sprintLegs += 1;
      sprintTotal += 1;
      if (sprintLegs === 1) {
        yield ctx.emit(
          "真威胁压到 " + metres(nearestRealThreat(raw)) + " 米，这一段跑起来拉开距离（体力 " +
            lib.roundNumber(enduranceOf(raw), 2) + "）",
          "warn"
        );
      }
    } else {
      // 走了一段慢走：连续小跑的计数清零，下一段够条件可以再跑。
      sprintLegs = 0;
    }

    // 第 28 代：抬脚之前先过贴身闸。圈里有东西 → 这一腿不发，让 guard 把 peel 跑完；
    // 等满 6 拍还在圈里就如实收队，方向盘整块交回反射。
    const gate = yield* armBandGate(ctx, budget, armNote);
    if (gate.ok !== true) {
      armWhy = gate.why;
      stopBy = "armBand";
      break;
    }

    const before = { x: here.x, y: here.y };
    const half = Math.max(0.5, span * 0.5);

    const resp = yield ctx.call("nav_head", headParams(dir, span, sprint));
    const settled = yield* settleLeg(ctx, before, span, budget);

    legs += 1;
    walked += settled.moved;
    // 这一脚真的走出去了：入口处置的「空转」计数清零，它只统计连着没走动的情形。
    if (settled.moved >= PARTIAL_GAIN) idleSpins = 0;

    const afterRaw = ctx.raw() || {};
    // 第 24 代：这一脚是不是被僵尸咬断的。
    // 三个入口都只读这一次回读：2 米内收手 / 被 cancelled 的挥砍动作 /
    // 「没走满一半，而且结束时真威胁已在 3 米内」。走满的一脚旁边有僵尸跟着不算 ——
    // 那是方向问题，交给下一段的 avoidBearing 处理。
    const shortLeg = settled.moved < half;
    const bitten = settled.aborted
      || bittenByZombie(afterRaw, legTick)
      || (shortLeg && nearestRealThreat(afterRaw) < STOP_NEAR);

    if (bitten) {
      // 给这个方位记一笔；连着两次就进降权名单。
      const count = lib.threats && typeof lib.threats.noteZombieStop === "function"
        ? lib.threats.noteZombieStop(dir, stampMs(afterRaw))
        : 0;
      bittenStreak += 1;
      lastBittenDir = dir;
      yield ctx.emit(
        "往" + dirText(dir) + "这一脚被僵尸咬断了（连着第 " + bittenStreak + " 段，方向记 " +
          count + " 次）",
        "warn"
      );

      if (settled.aborted) {
        stopBy = "zombie";
        break;
      }

      // 连着三段都在咬人的一侧：如实收手，不拿命去试。
      if (bittenStreak >= AVOID_STOP_LIMIT) {
        stopBy = "harass";
        break;
      }

      // 被咬断的一脚不记「墙」，下一圈重新挑方位（下一次会把咬人的方向降权）。
      continue;
    }

    // 这一脚没被咬：僵尸账清零（「连续」才算数）。
    const moved = settled.moved;
    const after = posOf(afterRaw);
    const gain = remaining - lib.distanceBetween(after, goal);
    const parked = moved < NEAR_ORIGIN;

    // ③ 本段位移够一半：这一段走成了。
    if (moved >= half) {
      bittenStreak = 0;
      blocks = 0;
      mem.plusBlocked = false;
      mem.minusBlocked = false;
      clearStreak(streaks, dir);
      if (lib.threats && typeof lib.threats.noteCleanLeg === "function") {
        lib.threats.noteCleanLeg(dir, stampMs(afterRaw));
      }
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ③ 位移偏少、但方向仍对（离目标确实近了）：照常走下一段，不记障碍。
    if (!parked && gain > PARTIAL_GAIN) {
      bittenStreak = 0;
      clearStreak(streaks, dir);
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ③ 真挡（位移不足一半且仍在原地 2 格内），或者明明挪了几格却离目标更远：记障碍。
    blocks += 1;
    bumpStreak(streaks, dir);
    if (turn > 0) mem.plusBlocked = true;
    else if (turn < 0) mem.minusBlocked = true;
    lastError = resp && resp.error ? String(resp.error) : "";

    if (blocks >= BLOCK_LIMIT) {
      stopBy = "wall";
      break;
    }

    // 第 24 代：这一脚是用「避开僵尸」换来的，就不再走贴墙滑行 ——
    // 滑行是「前面是墙」的处置（垂直两侧横着挪），对「前面是僵尸」正好是错的。
    if (avoid !== null) {
      yield ctx.emit(
        "偏到" + dirText(dir) + "这一脚也没走成（连续第 " + blocks + " 次），下一段重新挑方向",
        "warn"
      );
      continue;
    }

    // ③ 贴墙滑行：先往垂直的两侧各走一段，哪边有真位移就往那边滑（滑行一律慢走）。
    yield ctx.emit(
      "往" + dirText(dir) + "这一脚被挡（连续第 " + blocks + " 次），贴着墙横着滑一段",
      "warn"
    );
    const slide = yield* slideAlong(ctx, base, slideSpan, budget, mem, streaks, avoidRepeat, armNote);
    legs += slide.attempts;
    walked += slide.moved;
    if (slide.moved >= PARTIAL_GAIN) idleSpins = 0;

    // 第 28 代：滑行那一脚也被贴身闸拦下了 —— 同样如实收队，把方向盘交回 guard。
    if (slide.held === true) {
      armWhy = slide.why !== "" ? slide.why : armWhy;
      stopBy = "armBand";
      break;
    }

    if (slide.aborted) {
      stopBy = "zombie";
      break;
    }
    if (slide.dir !== "") {
      mem.plusBlocked = false;
      mem.minusBlocked = false;
      clearStreak(streaks, slide.dir);
      yield ctx.emit("往" + dirText(slide.dir) + "滑开了 " + lib.roundNumber(slide.moved, 0) +
        " 格，重新朝目标走", "act");
    } else {
      if (slide.readError !== "") lastError = slide.readError;
      yield ctx.emit("两侧都滑不动，下一段换个方向再试", "warn");
    }
  }

  // ── 收尾：一律以回读到的真实坐标说话 ───────────────────────────
  const endRaw = ctx.raw() || {};
  const endPos = posOf(endRaw);
  const endText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const left = lib.distanceBetween(endPos, originalGoal);
  const leftCurrent = lib.distanceBetween(endPos, goal);
  const legsText = legs + " 段";
  const walkedText = lib.roundNumber(walked, 0) + " 格";
  const barefootTag = barefootNow(endRaw) ? "（赤脚慢慢走的）" : "";
  const detourNote = detours > 0 ? "，绕开僵尸的方位 " + detours + " 段" : "";
  const sprintNote = sprintTotal > 0 ? "，被追时小跑过 " + sprintTotal + " 段" : "";
  const bittenNote = lastBittenDir !== ""
    ? "，被僵尸咬断过的是往" + dirText(lastBittenDir) + "那条道"
    : "";
  const dropNote = entranceDrops > 0 ? "，路上丢掉 " + entranceDrops + " 个进不去的入口" : "";
  // 第 27 代：明确说出「这趟根本没听入口信号」，免得前台以为它忘了找门。
  const skipNote = skipEntrances ? "，整趟没听门口信号、只朝终点走" : "";

  // ④ 到了入口：如实把入口坐标交出去，这是这趟最值钱的产出。
  if (entrance !== null && leftCurrent <= ARRIVE_RADIUS) {
    return ctx.done(
      "找到入口：" + entrance.label + "在 (" + entrance.x + "," + entrance.y + ")，已经走到跟前；" +
        "全程走了 " + walkedText + "、" + legsText + barefootTag + detourNote + sprintNote + dropNote
    );
  }

  if (left <= ARRIVE_RADIUS) {
    return ctx.done("到了 " + endText + "，全程走了 " + walkedText + "、" + legsText + barefootTag +
      detourNote + sprintNote + bittenNote + dropNote + skipNote);
  }

  const entranceNote = entrance !== null
    ? "；路上看见" + entrance.label + "在 (" + entrance.x + "," + entrance.y + ")，离那儿还差 " +
      Math.round(leftCurrent) + " 格"
    : "";

  // 第 28 代：贴身圈没清空 —— 这一趟的收尾必须让前台一眼看出「方向盘已经交回反射」。
  if (stopBy === "armBand") {
    const whyNow = armWhy !== "" ? armWhy : "贴身圈里有东西";
    return ctx.done(
      "贴身圈没清空（" + whyNow + "），让给反射处理：这一腿没发，等满了让路拍数还在圈里，" +
        "再发位移只会把 guard 的 peel 顶掉。在 " + endText + "，目标 " + goalNowText +
        "，还差 " + Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
        detourNote + sprintNote + dropNote + skipNote + bittenNote + entranceNote
    );
  }

  if (stopBy === "zombie") {
    const nearNow = nearestZombie(endRaw);
    return ctx.done(
      "僵尸贴到 " + metres(nearNow) + " 米，这趟放弃；在 " + endText + "，目标 " + goalNowText +
        "，还差 " + Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
        detourNote + sprintNote + dropNote + skipNote + bittenNote + entranceNote
    );
  }

  if (stopBy === "harass") {
    return ctx.done(
      "连着 " + bittenStreak + " 段都在往" + dirText(lastBittenDir) + "那一侧被僵尸咬断，这趟先停；在 " +
        endText + "，目标 " + goalNowText + "，还差 " + Math.round(leftCurrent) + " 格（已走 " +
        walkedText + "、" + legsText + "）" + detourNote + sprintNote + dropNote + skipNote +
        "；换个方向绕，或者先清掉这一片再走" + entranceNote
    );
  }

  if (stopBy === "wall") {
    const note = lastError !== "" ? "；最后一次驳回：" + lastError : "";
    return ctx.done(
      "被墙挡住：在 " + endText + "，目标 " + goalNowText + "，还差 " + Math.round(leftCurrent) +
        " 格（连续 " + blocks + " 次真挡）" + note + detourNote + sprintNote + dropNote + skipNote +
        entranceNote
    );
  }

  if (stopBy === "time") {
    return ctx.done(
      "时间预算用完，先停：在 " + endText + "，目标 " + goalNowText + "，还差 " +
        Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
        detourNote + sprintNote + dropNote + skipNote + entranceNote
    );
  }

  if (stopBy === "loop") {
    return ctx.done(
      "入口信号换了几轮都没走成一步，先停：在 " + endText + "，目标 " + goalNowText + "，还差 " +
        Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
        detourNote + sprintNote + dropNote + skipNote + entranceNote
    );
  }

  return ctx.done(
    "段数到顶，还没到：在 " + endText + "，目标 " + goalNowText + "，还差 " +
      Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
      detourNote + sprintNote + dropNote + skipNote + entranceNote
  );
}

export const CONSTANTS = {
  ARRIVE_RADIUS: ARRIVE_RADIUS,
  DEFAULT_LEG_TILES: DEFAULT_LEG_TILES,
  LEG_TILE_CAP: LEG_TILE_CAP,
  ABORT_DIST: ABORT_DIST,
  WARN_DIST: WARN_DIST,
  BLOCK_LIMIT: BLOCK_LIMIT,
  BAREFOOT_LONG_TRIP: BAREFOOT_LONG_TRIP,
  STOP_NEAR: STOP_NEAR,
  AVOID_STOP_LIMIT: AVOID_STOP_LIMIT,
  SPRINT_ENDURANCE_MIN: SPRINT_ENDURANCE_MIN,
  SPRINT_THREAT_RANGE: SPRINT_THREAT_RANGE,
  SPRINT_LEG_CAP: SPRINT_LEG_CAP,
  ENTRY_MATCH_TILES: ENTRY_MATCH_TILES,
  ENTRANCE_DROP_LIMIT: ENTRANCE_DROP_LIMIT,
  IDLE_SPIN_LIMIT: IDLE_SPIN_LIMIT
};
