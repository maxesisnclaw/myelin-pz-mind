/**
 * skills/march.js —— 会被战斗打断、然后**自己续上**的长途行进协程。
 *
 * ── 为什么要另起一个 march，而不是继续用 trek ────────────────
 * 实战账本：拿螺丝刀清怪时，reflex 每几秒就下一次 combat_stance 接管身体，
 * 于是正在跑的 trek 被一次次打断；而 **trek 被打断就直接 ctx.done 收工** ——
 * 一条 158 格的路被切成几十趟，每一趟都得由高层手动重开，实际进度几乎是零。
 * 问题不在「被打断」这件事（近距离有僵尸，本来就该先打完），
 * 而在「打断结束之后没有人把走路这件事捡回来」。
 * march 就是干这件事的：**段被战斗吃掉不算失败，等战斗收手，然后接着朝目标走下一段。**
 *
 * ── 和 trek 的分别（写在这里，也写进 SKILL_META.description）──────
 *   一、**被打断 ≠ 结束**。trek 每一段被打断都是本趟的结局；march 把它记一笔，
 *      原地等，等到控制权回来就继续。只有「连续 10 段都被打断」或「时间预算用完」
 *      才算诚实地收工。
 *   二、**目标固定，不做入口探测**。trek 会扫 sectors 的门 / 窗 / 室内外门槛，
 *      核过之后把 goal 换成那一格（第 26、27 代那一整套）。
 *      march 一次都不扫：targetX/targetY 从头到尾就是终点。
 *      赶路是赶路，进楼是 break_in / enter_and_loot 的事，两者不混。
 *   三、**永远不跑**。trek 第 25 代会「被追近时小跑 1~2 段」；march 每一脚都是 run:false ——
 *      它本来就是给「边打边走」的场景用的，跑起来既吵又费体力，还会把整条街引过来。
 *      裸脚规则照旧沿用 trek：赤脚 + 目标超过 60 格 = 整趟拒绝（走出去就是脚烂、感染、掉血到 0）。
 *   四、**没有僵尸避让的那一套花活**（avoidBearing / 贴墙滑行 / 降权账本）。
 *      这一版只做两件事：朝目标一段段走；被战斗打断就等、然后续上。
 *      前面挡路的方位仍会转 45° 换一条道（8 向罗盘轮转），但仅此而已。
 *
 * ── 「被打断」怎么认（只读引擎字段，判据全在 lib，本文件不另写一份）──────
 * 一段 nav_head 发出去、回读坐标之后，满足下面任意一条就算这一脚是被近距离战斗吃掉的：
 *   ① **lib.combatHold(raw).held === true** —— cerebellum 此刻**真的**握着身体在打：
 *      control.combat.stance 非空、相位不是收手相（idle / done / exit / released…），
 *      **而且有一份活着的租约**（control.intent 非空 / leaseRemainingMs > 0 / armed === true
 *      三取一），**而且** control.combat.targetId 是正数、那只僵尸**此刻真的还在
 *      state.nearestZombies 里**。三条缺一，那就是一场早已结束的贴身留下的残影，不算打断。
 *   ② state.activeMove.status 不是 idle / 空，但回读坐标几乎没动 ——
 *      身体被别的动作钉在原地；
 *   ③ **lib.threats.realNearest** 给出的最近真威胁落在 3 米以内（隔墙的直线距离不算）——
 *      能咬到我的僵尸贴到 3 米内。口径一律走 lib.threats，本文件不自己遍历原数组。
 * 三条都是即时快照，所以「被打断」和「真的走不动」不会混：真挡（③ 之外的零位移）
 * 才去换方位。
 *
 * ── ★ 第 3 代（软层第 63 代）：① 号判据为什么必须复用 lib/reach 的出口 ──────
 * 现场铁证（本代逐帧，照抄）：
 *   · control.combat = { stance:"clear_pocket", phase:5, phaseName:"finish",
 *                        targetId:**11413**, bareHanded:true }，
 *   · control.armed === **false**、control.intent === **null**、leaseRemainingMs === **0**，
 *   · state.nearestZombies 最近一只 **47.84 米**、targetsPlayer:false、visible:false，
 *     **列表里根本没有 11413**（列表是 4134 / 1881 / 7215 …）。
 * 旧判据是「stance 非空 + 相名不在收手列表」，于是每一段都被判成「被近距离战斗打断」：
 * march 报「已走 97 格、10 段，连着 10 段都被近距离战斗打断」，然后自己收工 ——
 * 而那条街上 47 米内一个能咬人的都没有。**这不是缺判据，是本文件没复用 lib/reach
 * 第 62 代就已经修好的那份出口。**
 * 所以从这一代起：
 *   · ①号判据只问 lib.combatHold().held，本文件**不再**自己读 control.combat 判「在打」
 *     （那份 PHASE_FINISHED 正则也一并删掉了）；
 *   · ③号判据只问 lib.threats.realNearest，本文件**不再**自己遍历 nearestZombies；
 *   · lib 里那两个出口都取不到（病态加载顺序）时，①按 false 处理 —— 缺数据的方向是
 *     「别把整趟赶路钉死」，真正的贴身还有贴身闸（lib.armBandThreat 的 1.7 米硬线）
 *     与 ③号判据两道独立的门把守，安全线一寸都没放宽。
 *
 * ── 等待怎么等（不许碰身体）────────────────────────────────────
 * 唯一安全的等待是 lib/wait 的老结论：**协程里要推进回合只能 yield 点东西，
 * emit 只打浮字、不碰身体**。任何 nav_* / door_toggle 之类的意图都会把
 * 正在挥的那一刀顶掉 —— 那正是 idle 反射反复关门打断包扎那次事故。
 * 所以这里用 `yield ctx.emit("", "act")` 空转，最多 20 轮（4Hz → 约 5 秒），
 * 每轮重新读一次 raw，检查两件事：
 *   · lib.combatHold(raw).held 是否已为 false（真有没人握着身体在打了）；
 *   · 最近的**真威胁**（lib.threats.realNearest，隔墙的直线距离不算）是否已远于 5 米。
 * 两条同时成立 = 战斗收手，立刻续走；20 轮还没散也照样续走（不把整趟路堵死在这里），
 * 只是这一脚记住是「没等到干净就走的」。
 *
 * ── 第 2 代（软层第 61 代）：贴身圈里的位移一律不发，让 guard 把 peel 跑完 ──
 * 现场铁证：僵尸 0.62 米、**什么都不发**的时候，guard 的 clear_pocket peel 相
 * 把距离从 0.62 米一路拉到 7.31 米（生命 100%、damageEvents 0、newBleedEvents 0）；
 * 而只要技能层发一条 nav_head（本代实测是 trek 的那一脚），事件流里立刻出现
 * 「打断了一个正在进行的长动作 grabbed_hold_peel」，相序从头再来，
 * 距离当场回到 0.43 米。也就是说：贴身圈里这一腿的净位移是**负的**，
 * 唯一确定的后果是把正在起作用的姿态 abort 掉。
 *
 * 病根与 guard 第 59 代那笔账一模一样：技能层的位移命令与反射层的战斗姿态
 * 共用同一个身体方向盘。所以规矩必须在**所有产生位移的层**都成立 ——
 * march 的 nav_head 也是位移，一样要过这道闸：
 *   · 判据 lib.armBandThreat(raw)：同层 + 站着（knockedDown !== true）+
 *     真威胁（lib.threats 的口径）+ distance <= lib.ARM_REACH；
 *     或 cerebellum 真的停在 peel / retreat 这类撤离相（活租约 + 目标还在快照里）。两条取或；
 *   · 让路 lib.holdForGuard(ctx, {budget})：**只 emit 空浮字推进回合，绝不碰身体**，
 *     最长 lib.ARM_BAND_WAIT_ROUNDS = 6 拍（4Hz ≈ 1.5 秒），圈一空立刻返回；
 *   · 等满 6 拍还在圈里就如实 ctx.done（stopBy = "armBand"），
 *     收尾写明「贴身圈没清空，让给反射处理」—— 再发一次位移只是再 abort 一次。
 * 本文件里**不许**出现 1.7 这个数字，也不许自写第二份判据。
 *
 * ── 主循环（每一圈 = 一段 = 一次 nav_head）────────────────────────
 *   ① 回读坐标，算「我 → 目标」的 8 向罗盘方位，步长 = min(legTiles, 离目标还剩多少)；
 *   ② **贴身闸**（第 2 代）：lib.armBandThreat 命中 → 这一腿不发，让位最多 6 拍；
 *      等满仍在圈里 → 如实收队，方向盘交回 guard；
 *   ③ nav_head{dir, dist, run:false, allowHop:true, allowWindow:true,
 *      threatGuard:false, bleedGuard:false}；
 *   ④ 段内边等边回读（静默，只 emit），位移到本段一半就收，连续 8 回合没新位移也收；
 *   ⑤ 回读真实净位移；是被战斗打断的 → 计数 +1，等待，续走（见上）；
 *   ⑥ 净位移够半段 = 这一段走成了：打断计数清零，方位回到直指目标；
 *   ⑦ 有一点位移但不够半段 = 仍在推进：不记挡，接着走；
 *   ⑧ 一动没动又不是被战斗打断 = 真挡：下一次转过 45° 换条道，8 向轮一圈；
 *   ⑨ 连续 10 次被打断 → 停在原地如实报「被尸群缠住，停在 (x,y)」；
 *   ⑩ 离目标 ≤ 3 格 = 到了。
 *
 * ── 两条硬规矩 ────────────────────────────────────────────────
 * 一、**绝对不许死循环**：每一圈至少消耗一段（legs 递增），段内等待有回合上限（160），
 *    战斗等待有回合上限（20），贴身闸等满 6 拍就收队（本身也是上界），
 *    整趟还有 maxLegs 段数与 maxMs 时间预算两道闸。
 * 二、**时间不靠 Date**：raw.tick 优先，其次 control.frame × 250ms，
 *    两者都取不到就按「每个等待回合 = 一帧 = 250ms」自己累加。
 *    z 只取 state.z 的真实值，绝不写死 0。
 */

export const SKILL_META = {
  name: "march",
  description:
    "Battle-resumable long walk. Walks to targetX/targetY in short 8-way compass legs, exactly like trek " +
    "(nav_head per leg, allowHop + allowWindow so low fences and openable windows stop counting as walls), but " +
    "the one decisive difference is what happens when close combat cuts a leg off: **march does not end**. " +
    "After every leg the coordinate is read back, and a leg only counts as eaten by close-range fighting when " +
    "**lib.combatHold(raw).held** is true — the combat stance is non-empty, its phase is not a stand-down phase, " +
    "there is a real live lease (control.intent non-null, or control.leaseRemainingMs > 0, or control.armed), " +
    "**and** control.combat.targetId is a positive id whose zombie is still present in state.nearestZombies. " +
    "A leftover stance from a fight that ended long ago (stale stance plus a targetId pointing at a zombie that " +
    "is no longer in the snapshot, no lease on the body) never counts as an interruption: that exact ghost made " +
    "an earlier generation report ten legs in a row eaten by combat while the nearest zombie stood 47.84 m away " +
    "and nothing held the wheel. The other two interruption signs are state.activeMove not idle while the " +
    "coordinate barely moved, and a nearest real threat (lib.threats.realNearest, wall-through straight distances " +
    "never count) inside 3 m. When a leg really was eaten the run simply waits in place — up to 20 silent rounds " +
    "of ctx.emit, re-reading the snapshot each round — until the combat hold is gone and the nearest real threat " +
    "is farther than 5 m, then carries on with the next leg towards the same goal instead of finishing the whole " +
    "skill. trek ends the trip on the first interruption, which is why a 158-tile walk used to be chopped into " +
    "dozens of manually restarted runs. **Arm-band gate**: before every single nav_head, lib.armBandThreat(raw) is " +
    "asked first, and whenever a standing same-floor real threat is inside lib.ARM_REACH or cerebellum really is " +
    "in a peel / retreat phase, that leg is not issued at all — the skill waits up to 6 silent rounds " +
    "(lib.holdForGuard, emit only, body never touched) and, if the pocket is still not clear, ends honestly with " +
    "'let the reflex handle it'. Issuing displacement inside that circle only aborts the guard's running peel and " +
    "pulls the zombie back to arm's length (7.3 m of retreat collapsed to 0.43 m that way). " +
    "**Goal is fixed: march never probes entrances** — it does not scan sectors for doors, windows or " +
    "indoorOutdoorToggle hints and never swaps the goal, because walking a long way is one job and entering a " +
    "building is another (that is break_in / enter_and_loot's job); use trek when you actually want the entrance " +
    "search. **Never runs**: every leg is issued with run:false (trek may sprint 1-2 legs when chased), because " +
    "this skill exists for walking while a pocket gets cleared — running is loud, burns endurance and drags the " +
    "whole street in. Barefoot rule is inherited from trek unchanged: barefoot (state.barefoot === true or " +
    "state.shoesCondition === null) with a goal farther than 60 tiles refuses the whole trip, since walking " +
    "hundreds of tiles barefoot wears the feet through, infects them and bleeds the body to zero. Net " +
    "displacement is always read back, never trusted from the reply: half a leg or more counts as walked, a " +
    "smaller but real move continues without recording an obstacle, and a leg that moved nowhere and was not " +
    "interrupted by combat is a true block that rotates the bearing by 45 degrees. Ten interruptions in a row, " +
    "or an exhausted maxMs budget, ends the run with an honest 'swarmed, stuck at (x,y)' report. Bounded by " +
    "maxLegs and maxMs so it can never loop forever.",
  params: {
    targetX: "target tile x (required); the goal never changes, march does no entrance probing",
    targetY: "target tile y (required)",
    legTiles: "tiles per leg, always clamped to 1..20 (default 12)",
    maxLegs: "hard cap on legs for this run (default 200)",
    maxMs: "hard time budget for this run in milliseconds (default 600000)"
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

/** 到达判定：真实直线距离进 3 格就算到了。 */
const ARRIVE_RADIUS = 3;

/** 一段的格数：默认 12，硬顶 20（nav_head 收得了的尺度）。 */
const DEFAULT_LEG_TILES = 12;
const LEG_TILE_CAP = 20;

/** 段数与时间双保险。 */
const DEFAULT_MAX_LEGS = 200;
const DEFAULT_MAX_MS = 600000;

/**
 * 战斗等待：最多空转这么多轮（20 轮 × 250ms ≈ 5 秒）。
 * 每轮只读 raw + emit 浮字，**不碰身体** —— 碰一下就会把正在挥的那一刀顶掉。
 */
const WAIT_ROUNDS = 20;
/** 最近的真威胁退到这么远（米）就算散开了；口径是 lib.threats.realNearest，隔墙的不算。 */
const THREAT_SAFE_M = 5;
/** 最近的真威胁贴到这么近（米）就算「正在被咬」，这一脚肯定走不成（口径同上）。 */
const THREAT_CLOSE_M = 3;
/** 连着这么多段都被近距离战斗打断，就如实收工（不拿人命去赌一条打不完的路）。 */
const INTERRUPT_LIMIT = 10;

/** 赤脚长途的红线（沿用 trek）：目标比这更远就整趟拒绝。 */
const BAREFOOT_LONG_TRIP = 60;

/** 段内等待的耐心：每格给 8 回合（4Hz → 2 秒一格），再封顶。 */
const ROUNDS_PER_TILE = 8;
const LEG_ROUNDS_MAX = 160;
/** 刚下发意图的几回合里人还没迈开腿，这段时间不许算「停住了」。 */
const START_GRACE = 6;
/** 连续这么多回合完全没有新位移 = 这一脚已经停了。 */
const STILL_ROUNDS = 8;
/** 位移小于这个值就当没有动的细节噪声。 */
const PROGRESS_EPS = 0.1;
/** 位移至少这么多格才算「真的有净位移」（否则既是真挡、也不清战斗计数）。 */
const PARTIAL_GAIN = 0.5;
/** 一帧大约多少毫秒（快照 4Hz），只用来在拿不到 tick 时估时间。 */
const FRAME_MS = 250;

/**
 * 换方位的顺序（单位：转几个 45°，正数是顺时针）。
 * 只在前一脚「真挡」（既没位移、又不是被战斗打断）时往下走一格；走成一段就归零。
 */
const TURNS = [0, 1, -1, 2, -2, 3, -3];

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

function dirText(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "前";
}

/** 距离写成人话：4.37 → "4.4"；量不到就写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/**
 * 最近的一只**真威胁**（米）：只认 targetsPlayer / meleeReachable / 同屋，口径全仓唯一，
 * 就在 lib.threats。隔着墙的直线距离不算 —— 那是 lib/threats 开头记过的那次事故
 * （墙外僵尸把人在卧室和浴室之间推来推去）。
 * lib.threats 读不到时退回「targetsPlayer 里最近的」，一只都没有返回 Infinity。
 */
function nearestRealThreat(raw) {
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  const threats = lib.threats;
  if (threats && typeof threats.realNearest === "function") {
    const found = threats.realNearest(zombies);
    return Number.isFinite(found.distance) ? found.distance : Infinity;
  }
  let best = Infinity;
  for (const zombie of zombies) {
    if (!zombie || zombie.targetsPlayer !== true) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/* ── 第 3 代（软层第 63 代）：①号判据只许复用 lib/reach 的出口 ────────── */

/**
 * 这一帧 cerebellum 是不是**真的**握着身体在打 —— 直接问 lib.combatHold。
 *
 * lib/reach.combatHold 一次判完三件事：相名还在打（不是 idle / done / exit 那些收手相）、
 * 身体真有一份活着的租约（intent / leaseRemainingMs / armed 三取一）、
 * 战斗目标那只僵尸**此刻真的还在 state.nearestZombies 里**。
 * 三条缺一 —— 比如本代现场那种「stance 还挂着 clear_pocket/finish、targetId 11413、
 * 而最近一只僵尸在 47.84 米且列表里没有 11413、armed:false / intent:null / lease:0」——
 * 一律只是残影，不算被打断。
 *
 * 本文件**不许**自己再读 control.combat 拼一份判据：第 63 代那 10 段自杀就是那么来的。
 * lib.combatHold 取不到（病态加载顺序）时按「没有被战斗握着」处理 —— 缺数据不许把
 * 整趟赶路钉死；真正的贴身还有贴身闸（lib.armBandThreat 的硬线）与 ③号判据两道门。
 */
function combatHoldOf(raw) {
  const judge = typeof lib.combatHold === "function" ? lib.combatHold : null;
  if (judge === null) return null;
  const hold = judge(raw || {});
  return hold && typeof hold === "object" ? hold : null;
}

/** 战斗真的还握着身体吗（①号判据的唯一入口）。 */
function combatHeld(raw) {
  const hold = combatHoldOf(raw);
  return hold !== null && hold.held === true;
}

/** 移动意图还没结束吗（state.activeMove.status 不是 idle / 空）。 */
function moveBusy(raw) {
  const state = (raw || {}).state || {};
  const status = String((state.activeMove && state.activeMove.status) || "");
  return status !== "" && status.toLowerCase() !== "idle";
}

/**
 * ③ 号判据：有没有**能咬到我的**僵尸贴到 THREAT_CLOSE_M 以内。
 *
 * 口径一律走 lib.threats.realNearest（同源：隔墙 / 隔窗的直线距离不算，
 * 只认 targetsPlayer / meleeReachable / 同屋），本文件**不自己遍历** nearestZombies ——
 * 「同一帧两处相反结论」就是这么来的。
 */
function stalkedClose(raw) {
  return nearestRealThreat(raw) < THREAT_CLOSE_M;
}

/**
 * 现在是不是赤脚（沿用 trek 第 23 代，只认引擎字段，绝不猜）：
 * state.barefoot === true，或 state.shoesCondition === null。
 * **穿袜子不会改变这两个字段** —— 现场实测穿 Base.Socks_Heavy 之后仍是 true / null。
 * 字段整个缺失（undefined）不算赤脚：缺数据不许凭空把人拦下来。
 */
function barefootNow(raw) {
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return true;
  return state.shoesCondition === null;
}

/**
 * 这一脚是不是被近距离战斗吃掉的。三条判据见文件头，任意一条成立就算：
 *   ① lib.combatHold(raw).held === true —— 战斗真的还握着身体（活租约 + 目标还在快照里）；
 *   ② 移动意图不是 idle，但回读坐标几乎没动（moveBusy + 位移 < PROGRESS_EPS）；
 *   ③ 有能咬到我的僵尸贴到 3 米内（stalkedClose，lib.threats 口径）。
 * before 是这一段出发时的坐标，②用它量「有没有动」。
 */
function interruptedNow(raw, before) {
  if (combatHeld(raw)) return true;
  if (moveBusy(raw) && lib.distanceBetween(before, posOf(raw)) < PROGRESS_EPS) return true;
  return stalkedClose(raw);
}

/** 打断原因写成人话，浮字用；只用已经判过的事实，不新增判断。 */
function interruptWhy(raw, before) {
  const hold = combatHoldOf(raw);
  if (hold !== null && hold.held === true) {
    const stance = hold.stance === "" ? "战斗" : hold.stance;
    const phase = hold.phase === "" ? "在打" : hold.phase;
    return "战斗姿态（" + stance + " / " + phase + "）";
  }
  if (moveBusy(raw) && lib.distanceBetween(before, posOf(raw)) < PROGRESS_EPS) {
    return "别的动作把移动顶掉了";
  }
  const nearest = nearestRealThreat(raw);
  return "贴到 " + metres(nearest) + " 米的僵尸";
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

/** 时间预算：测量值（tick / frame）与累加估算（每个等待回合算一帧）取较大者。 */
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

/**
 * 每一段的 nav_head 参数，全仓只在这里拼一次：
 * 矮栅栏能跨（allowHop）、可开的窗能翻（allowWindow），两道护栏都关掉
 * （那两道锁会在手无寸铁、伤口流血时把人钉在原地 —— trek 的老账）。
 * **run 恒为 false**：march 就是给「边打边走」用的，跑起来又吵又费体力。
 */
function headParams(dir, dist) {
  return {
    dir: dir,
    dist: dist,
    run: false,
    allowHop: true,
    allowWindow: true,
    bleedGuard: false,
    threatGuard: false
  };
}

/* ── 第 2 代（软层第 61 代）：贴身让路闸 —— 只接线，判据与协程都在 lib/reach ── */

/**
 * 每一处 nav_head 之前都必须先过这道闸（march 目前只有主循环这一处位移）。
 *
 * 现场铁证：僵尸 0.62 米、什么都不发的时候，guard 的 clear_pocket peel 相把距离
 * 从 0.62 米拉到 7.31 米（生命 100%、零新增流血）；只要技能层发一条 nav_head，
 * 事件流里立刻出现「打断了一个正在进行的长动作 grabbed_hold_peel」，
 * 相序从头再来，距离回到 0.43 米。贴身圈里发位移的净收益是负的 —— 换来的只有姿态被 abort。
 *
 * 判据与让路一个字都不在这里：lib.armBandThreat（同层 + 站着 + 真威胁 +
 * distance <= lib.ARM_REACH，或 cerebellum 真的停在 peel / retreat 撤离相）与
 * lib.holdForGuard（**只 emit 空浮字推进回合、绝不碰身体**，最长 lib.ARM_BAND_WAIT_ROUNDS = 6 拍）。
 * 本文件里**不许**出现 1.7 这个数字，也不许自写第二份判据。
 *
 * 返回 { ok, cleared, waited, why }：ok === false = 等满 6 拍仍在圈里，
 * 调用方必须如实收队（stopBy = "armBand"），把方向盘整块交回 guard。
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
  if (!note || note.text !== why) {
    if (note) note.text = why;
    yield ctx.emit("贴身圈没清空（" + why + "），这一腿先不发，让 guard 把姿态跑完", "warn");
  }

  const released = yield* hold(ctx, { budget: budget });
  const cleared = released.cleared === true;
  const finalWhy = released.why !== "" ? released.why : why;
  return { ok: cleared, cleared: cleared, waited: released.waited, why: finalWhy };
}

/**
 * 等这一段走完：只 emit 浮字，**不碰身体**（碰一下就把移动顶掉）。
 * 收手的条件：位移够本段一半 / 战斗真的接管了身体（lib.combatHold）/
 * 连续 8 回合没有新位移 / 回合到顶。
 * 返回 { moved, rounds, cut }，moved 是回读到的真实净位移。
 */
function* settleLeg(ctx, before, want, budget) {
  const half = Math.max(0.5, want * 0.5);
  const cap = Math.min(LEG_ROUNDS_MAX, START_GRACE + Math.ceil(want * ROUNDS_PER_TILE));

  let moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  let quiet = 0;
  let rounds = 0;
  let cut = false;

  while (rounds < cap) {
    if (moved >= half) break;
    if (budget.exceeded()) break;

    const raw = ctx.raw() || {};
    // 战斗真的接管了身体（有活租约 + 目标还在快照里）：这一脚必然走不成了，
    // 立刻收手去走等待流程，不要空耗耐心。残影不算 —— 那会把整段路钉死。
    if (combatHeld(raw)) {
      cut = true;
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
  return { moved: moved, rounds: rounds, cut: cut };
}

/**
 * 原地等战斗收手（最多 WAIT_ROUNDS 轮，每轮一帧）。
 *
 * 只读快照 + emit 浮字，**绝不下发任何移动 / 开关门意图** ——
 * lib/wait 记过两次事故：所谓「等一帧」用 nav_approach 实现，
 * 结果把正在跑的包扎和睡觉一次次顶掉。这里同样守这条规矩。
 *
 * 每一轮检查两件事，同时成立就算收手：
 *   · lib.combatHold(raw).held 已为 false（真没人握着身体在打了）；
 *   · 最近的真威胁已远于 THREAT_SAFE_M（5 米，lib.threats 口径）。
 * 20 轮还没散也返回（cleared = false），由调用方决定继续走 —— 不许把整趟路堵死在这里。
 * 返回 { cleared, rounds, held, threat }。
 */
function* waitOutCombat(ctx, budget) {
  let rounds = 0;
  let cleared = false;
  let held = combatHeld(ctx.raw() || {});
  let threat = nearestRealThreat(ctx.raw() || {});

  while (rounds < WAIT_ROUNDS) {
    const raw = ctx.raw() || {};
    held = combatHeld(raw);
    threat = nearestRealThreat(raw);
    const fightOver = held !== true;
    const threatFar = !(threat < THREAT_SAFE_M);
    if (fightOver && threatFar) {
      cleared = true;
      break;
    }
    if (budget.exceeded()) break;

    budget.spend(FRAME_MS);
    rounds += 1;
    yield ctx.emit("", "act");
  }

  return { cleared: cleared, rounds: rounds, held: held, threat: threat };
}

export function* run(params, ctx) {
  const options = params || {};
  const targetX = Number(options.targetX !== undefined ? options.targetX : options.x);
  const targetY = Number(options.targetY !== undefined ? options.targetY : options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标（targetX / targetY），原地不动");
  }

  // 目标固定：march 从头到尾只朝这一格走，不扫门口、不换 goal（那是 trek 的事）。
  const goal = { x: targetX, y: targetY };
  const goalText = "(" + Math.round(targetX) + "," + Math.round(targetY) + ")";
  const legTiles = clampInt(options.legTiles, DEFAULT_LEG_TILES, 1, LEG_TILE_CAP);
  const maxLegs = clampInt(options.maxLegs, DEFAULT_MAX_LEGS, 1, 4000);
  const maxMs = positiveOr(options.maxMs, DEFAULT_MAX_MS);

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = posOf(first);
  const startText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";
  const startRemaining = lib.distanceBetween(startPos, goal);

  // 赤脚自检（沿用 trek 第 23 代）：赤脚 + 目标大于 60 格 = 整趟拒绝。
  // 现场死因：赤脚赶路五百多格 → 脚磨穿 → 感染 → 包里 0 块布 → 掉血到 0。
  // march 本来就不跑，但赤脚走远照样磨脚，所以这条红线一个字不改地留着。
  if (barefootNow(first) && startRemaining > BAREFOOT_LONG_TRIP) {
    const goalK = Math.round(startRemaining);
    yield ctx.emit("赤脚，不走这种长途（目标 " + goalK + " 格）—— 先去找鞋", "warn");
    return ctx.done(
      "赤脚，不走这种长途（目标 " + goalK + " 格）：现在在 " + startText + "，目标 " + goalText +
        "，离 " + goalK + " 格，超过赤脚一次 " + BAREFOOT_LONG_TRIP +
        " 格的上限；没有鞋就走这么远，脚会磨穿、感染，然后一路掉血。先换上鞋（袜子不算鞋），" +
        "或者改成 " + BAREFOOT_LONG_TRIP + " 格以内的分段走"
    );
  }

  if (startRemaining <= ARRIVE_RADIUS) {
    return ctx.done("已经站在 " + startText + "，离目标 " + goalText + " 只剩 " +
      lib.roundNumber(startRemaining, 1) + " 格，不用走");
  }

  const budget = makeBudget(ctx, maxMs);

  yield ctx.emit(
    "开走：从 " + startText + " 去 " + goalText + "，还有 " + Math.round(startRemaining) +
      " 格，一段 " + legTiles + " 格慢走；被战斗打断会原地等，然后自己接着走",
    "act"
  );

  let legs = 0;
  let walked = 0;
  let interrupts = 0;
  let interruptTotal = 0;
  let waitedRounds = 0;
  let stillLegs = 0;
  let blocked = 0;
  let turnIndex = 0;
  let stopBy = "legs";
  let lastError = "";
  let lastWhy = "";

  // 第 2 代：贴身闸的账。armNote 只用来去重浮字；armWhy 是收尾报告里要如实说出的那句。
  const armNote = { text: "" };
  let armWhy = "";

  // 双保险之一：段数上限。每圈至少消耗一段，循环一定收敛。
  while (legs < maxLegs) {
    // 双保险之二：时间预算。
    if (budget.exceeded()) {
      stopBy = "time";
      break;
    }

    const raw = ctx.raw() || {};
    const here = posOf(raw);
    const remaining = lib.distanceBetween(here, goal);

    if (remaining <= ARRIVE_RADIUS) {
      stopBy = "arrived";
      break;
    }

    // ①② 算方位、发这一段：只给方位不给落点，位移全靠回读。
    const base = lib.bearingBetween(here, goal);
    const dir = lib.compassTurn(base, TURNS[turnIndex % TURNS.length]);
    const span = Math.max(1, Math.min(legTiles, Math.ceil(remaining)));
    const before = { x: here.x, y: here.y };

    // 第 2 代：抬脚之前先过贴身闸。圈里有东西 → 这一腿不发，让 guard 把 peel 跑完；
    // 等满 6 拍还在圈里就如实收队，方向盘整块交回反射。
    const gate = yield* armBandGate(ctx, budget, armNote);
    if (gate.ok !== true) {
      armWhy = gate.why;
      stopBy = "armBand";
      break;
    }

    const resp = yield ctx.call("nav_head", headParams(dir, span));
    const settled = yield* settleLeg(ctx, before, span, budget);

    legs += 1;
    walked += settled.moved;

    const afterRaw = ctx.raw() || {};
    const half = Math.max(0.5, span * 0.5);

    // ④ 这一脚是被近距离战斗吃掉的吗？（判据全在 lib：lib.combatHold + lib.threats）
    const hit = interruptedNow(afterRaw, before) || settled.cut;

    if (hit) {
      interrupts += 1;
      interruptTotal += 1;
      lastWhy = interruptWhy(afterRaw, before);
      lastError = resp && resp.error ? String(resp.error) : "";

      // ⑧ 连着 10 段都被打断：如实收工，别拿命赌一条打不完的路。
      if (interrupts >= INTERRUPT_LIMIT) {
        stopBy = "swarmed";
        break;
      }

      yield ctx.emit(
        "这一脚被" + lastWhy + "打断（连着第 " + interrupts + " 次），原地等战斗收手，不动",
        "warn"
      );

      const waited = yield* waitOutCombat(ctx, budget);
      waitedRounds += waited.rounds;

      if (waited.cleared) {
        // 战斗收手了：接着走下一段，打断计数留着（连续才算数，走成一段再清零）。
        yield ctx.emit(
          "战斗收手了（最近僵尸 " + metres(waited.threat) + " 米），接着朝目标走",
          "act"
        );
      } else {
        yield ctx.emit(
          "等了 " + waited.rounds + " 回合还没散（最近僵尸 " + metres(waited.threat) +
            " 米），不再干等，按目标续走下一段",
          "warn"
        );
      }
      turnIndex = 0;
      continue;
    }

    // ⑤ 位移够半段：这一段走成了。打断计数清零，方位回到直指目标。
    if (settled.moved >= half) {
      interrupts = 0;
      blocked = 0;
      turnIndex = 0;
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ⑥ 有一点真实净位移、仍在推进：不记挡，接着走（也说明没被缠住）。
    if (settled.moved >= PARTIAL_GAIN) {
      interrupts = 0;
      blocked = 0;
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ⑦ 一动没动、又不是被战斗打断 = 真挡：下一次转过 45° 换条道。
    // 注意：这里**不**记「被战斗打断」—— 一场早已结束的贴身留在 control.combat 里的残影
    // 不会让这一段变成打断（第 3 代修的就是这件事），它只会走这条真挡分支，转个方向再试。
    blocked += 1;
    stillLegs += 1;
    lastError = resp && resp.error ? String(resp.error) : lastError;
    turnIndex += 1;
    if (blocked === 1 || blocked % TURNS.length === 0) {
      const note = lastError !== "" ? "（" + lastError + "）" : "";
      yield ctx.emit(
        "往" + dirText(dir) + "这一脚走不动" + note + "，换 " +
          dirText(lib.compassTurn(base, TURNS[turnIndex % TURNS.length])) + " 再试",
        "warn"
      );
    }
    continue;
  }

  // ── 收尾：一律以回读到的真实坐标说话 ───────────────────────────
  const endRaw = ctx.raw() || {};
  const endPos = posOf(endRaw);
  const endText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const left = lib.distanceBetween(endPos, goal);
  const walkedText = lib.roundNumber(walked, 0) + " 格";
  const legsText = legs + " 段";
  const resumeNote = interruptTotal > 0
    ? "，被战斗打断 " + interruptTotal + " 次、每次都续上了（等子 " + waitedRounds + " 回合）"
    : "";

  if (stopBy === "arrived" || left <= ARRIVE_RADIUS) {
    return ctx.done(
      "到了 " + endText + "，全程走了 " + walkedText + "、" + legsText + resumeNote
    );
  }

  // 第 2 代：贴身圈没清空 —— 这一趟的收尾必须让前台一眼看出「方向盘已经交回反射」。
  if (stopBy === "armBand") {
    const whyNow = armWhy !== "" ? armWhy : "贴身圈里有东西";
    return ctx.done(
      "贴身圈没清空（" + whyNow + "），让给反射处理：这一腿没发，等满了让路拍数还在圈里，" +
        "再发位移只会把 guard 的 peel 顶掉。停在 " + endText + "，目标 " + goalText +
        " 还差 " + Math.round(left) + " 格（已走 " + walkedText + "、" + legsText + resumeNote + "）"
    );
  }

  if (stopBy === "swarmed") {
    return ctx.done(
      "被尸群缠住，停在 " + endText + "：连着 " + interrupts + " 段都被近距离战斗打断" +
        (lastWhy !== "" ? "（最后一次是" + lastWhy + "）" : "") +
        "，再走就是拿命赌；目标 " + goalText + " 还差 " + Math.round(left) + " 格（已走 " +
        walkedText + "、 " + legsText + "）。先把它清干净，或者换个方向再开一趟"
    );
  }

  if (stopBy === "time") {
    return ctx.done(
      "时间预算用完，先停：停在 " + endText + "，目标 " + goalText + " 还差 " +
        Math.round(left) + " 格（已走 " + walkedText + "、" + legsText + resumeNote + "）"
    );
  }

  const wallNote = lastError !== "" ? "；最后一次驳回：" + lastError : "";
  const stillNote = stillLegs > 0
    ? "，其中 " + stillLegs + " 段完全没挪窝（不是被战斗打断，是真挡或被别的动作钉住）"
    : "";
  return ctx.done(
    "段数到顶，还没到：停在 " + endText + "，目标 " + goalText + " 还差 " + Math.round(left) +
      " 格（已走 " + walkedText + "、" + legsText + resumeNote + "，其中 " + blocked +
      " 段被挡" + stillNote + wallNote + "）"
  );
}

export const CONSTANTS = {
  ARRIVE_RADIUS: ARRIVE_RADIUS,
  DEFAULT_LEG_TILES: DEFAULT_LEG_TILES,
  LEG_TILE_CAP: LEG_TILE_CAP,
  WAIT_ROUNDS: WAIT_ROUNDS,
  THREAT_SAFE_M: THREAT_SAFE_M,
  THREAT_CLOSE_M: THREAT_CLOSE_M,
  INTERRUPT_LIMIT: INTERRUPT_LIMIT,
  BAREFOOT_LONG_TRIP: BAREFOOT_LONG_TRIP,
  PARTIAL_GAIN: PARTIAL_GAIN
};
