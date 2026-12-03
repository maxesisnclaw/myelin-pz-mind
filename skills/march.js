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
 * ── 「被打断」怎么认（只认引擎自己写下的字段，不猜）──────────────
 * 一段 nav_head 发出去、回读坐标之后，满足下面任意一条就算这一脚是被近距离战斗吃掉的：
 *   ① `control.combat.stance` 非空，且 `control.combat.phaseName` 还停在打 / peel 的相位上
 *      （hold、swing、chop、shove、retreat、peel… 都算「还在打」；
 *        只有 idle / done / exit / released / none 这类收手相位不算）——
 *      意思是 cerebellum 此刻正握着身体清口袋，我这一脚肯定没走成；
 *   ② `state.activeMove.status` 不是 idle / 空，但回读坐标几乎没动 ——
 *      身体被别的动作钉在原地；
 *   ③ `state.nearestZombies` 里有 `targetsPlayer === true` 且 `distance < 3` ——
 *      已经锁定我的僵尸贴到 3 米以内。
 * 三条都是即时快照，所以「被打断」和「真的走不动」不会混：真挡（③ 之外的零位移）
 * 才去换方位。
 *
 * ── 等待怎么等（不许碰身体）────────────────────────────────────
 * 唯一安全的等待是 lib/wait 的老结论：**协程里要推进回合只能 yield 点东西，
 * emit 只打浮字、不碰身体**。任何 nav_* / door_toggle 之类的意图都会把
 * 正在挥的那一刀顶掉 —— 那正是 idle 反射反复关门打断包扎那次事故。
 * 所以这里用 `yield ctx.emit("", "act")` 空转，最多 20 轮（4Hz → 约 5 秒），
 * 每轮重新读一次 raw，检查两件事：
 *   · `control.combat.stance` 是否已清空；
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
 *     或 cerebellum 停在 peel / retreat 这类撤离相（control.combat.phaseName）。两条取或；
 *   · 让路 lib.holdForGuard(ctx, {budget})：**只 emit 空浮字推进回合，绝不碰身体**，
 *     最长 lib.ARM_BAND_WAIT_ROUNDS = 6 拍（4Hz ≈ 1.5 秒），圈一空立刻返回；
 *   · 等满 6 拍还在圈里就如实 ctx.done（stopBy = \"armBand\"），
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
    "After every leg the coordinate is read back, and if that leg was eaten by close-range fighting " +
    "(control.combat.stance non-empty with control.combat.phaseName still in a fighting / peel phase, or " +
    "state.activeMove not idle while the coordinate barely moved, or a state.nearestZombies entry with " +
    "targetsPlayer === true inside 3 m) the run simply waits in place — up to 20 silent rounds of ctx.emit, " +
    "re-reading the snapshot each round — until control.combat.stance is cleared and the nearest real threat " +
    "(lib.threats.realNearest, wall-through distances never count) is farther than 5 m, then carries on with the " +
    "next leg toward the same goal instead of finishing the whole skill. trek ends the trip on the first " +
    "interruption, which is why a 158-tile walk used to be chopped into dozens of manually restarted runs. " +
    "**Arm-band gate**: before every single nav_head, lib.armBandThreat(raw) is asked first, and whenever a " +
    "standing same-floor real threat is inside lib.ARM_REACH or cerebellum is still in a peel / retreat phase, " +
    "that leg is not issued at all — the skill waits up to 6 silent rounds (lib.holdForGuard, emit only, body " +
    "never touched) and, if the pocket is still not clear, ends honestly with 'let the reflex handle it'. " +
    "Issuing displacement inside that circle only aborts the guard's running peel and pulls the zombie back to " +
    "arm's length (7.3 m of retreat collapsed to 0.43 m that way). " +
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
/** targetsPlayer 的僵尸贴到这么近（米）就算「正在被咬」，这一脚肯定走不成。 */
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

/** 收手的相位名：这些说明 cerebellum 已经把战斗姿态放掉了，不再握着身体。 */
const PHASE_FINISHED = /^(idle|done|finished|exit|exited|released|none|null|off|standdown|stand_?down)$/i;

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

/** 距离写成人话：4.37 → \"4.4\"；量不到就写「很远处」。 */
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

/** 现在还挂着战斗姿态吗（清空 = \"\"）。 */
function combatStance(raw) {
  const combat = ((raw || {}).control || {}).combat || {};
  const stance = combat.stance;
  if (stance === undefined || stance === null) return "";
  return String(stance);
}

/**
 * cerebellum 此刻是不是还握着身体在打（① 号判据）。
 * stance 非空 + phaseName 不是收手相位；phaseName 整个缺失时按「还在打」算
 * （stance 没放，就说明身体不归我）。
 */
function fightingNow(raw) {
  if (combatStance(raw) === "") return false;
  const phase = String(((((raw || {}).control || {}).combat || {}).phaseName) || "");
  if (phase === "") return true;
  return !PHASE_FINISHED.test(phase);
}

/** 移动意图还没结束吗（state.activeMove.status 不是 idle / 空）。 */
function moveBusy(raw) {
  const status = String(((raw || {}).state || {}).activeMove && ((raw || {}).state || {}).activeMove.status || "");
  return status !== "" && status.toLowerCase() !== "idle";
}

/** ③ 号判据：有没有已经锁定我的僵尸贴到 THREAT_CLOSE_M 以内。 */
function stalkedClose(raw) {
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie || zombie.targetsPlayer !== true) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < THREAT_CLOSE_M) return true;
  }
  return false;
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
 *   ① 战斗姿态还挂着、相位还在打（fightingNow）；
 *   ② 移动意图不是 idle，但回读坐标几乎没动（moveBusy + 位移 < PROGRESS_EPS）；
 *   ③ 有僵尸 targetsPlayer 且贴到 3 米内（stalkedClose）。
 * before 是这一段出发时的坐标，②用它量「有没有动」。
 */
function interruptedNow(raw, before) {
  if (fightingNow(raw)) return true;
  if (moveBusy(raw) && lib.distanceBetween(before, posOf(raw)) < PROGRESS_EPS) return true;
  return stalkedClose(raw);
}

/** 打断原因写成人话，浮字用。 */
function interruptWhy(raw, before) {
  if (fightingNow(raw)) {
    const combat = (((raw || {}).control || {}).combat) || {};
    return "战斗姿态（" + String(combat.stance || "") + " / " + String(combat.phaseName || "打") + "）";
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
 * distance <= lib.ARM_REACH，或 cerebellum 停在 peel / retreat 撤离相）与
 * lib.holdForGuard（**只 emit 空浮字推进回合、绝不碰身体**，最长 lib.ARM_BAND_WAIT_ROUNDS = 6 拍）。
 * 本文件里**不许**出现 1.7 这个数字，也不许自写第二份判据。
 *
 * 返回 { ok, cleared, waited, why }：ok === false = 等满 6 拍仍在圈里，
 * 调用方必须如实收队（stopBy = \"armBand\"），把方向盘整块交回 guard。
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
 * 收手的条件：位移够本段一半 / 被战斗接管（fightingNow）/ 连续 8 回合没有新位移 / 回合到顶。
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
    // 战斗已经接管身体：这一脚必然走不成了，立刻收手去走等待流程，不要空耗耐心。
    if (fightingNow(raw)) {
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
 *   · control.combat.stance 已清空；
 *   · 最近的真威胁已远于 THREAT_SAFE_M（5 米）。
 * 20 轮还没散也返回（cleared = false），由调用方决定继续走 —— 不许把整趟路堵死在这里。
 * 返回 { cleared, rounds, stance, threat }。
 */
function* waitOutCombat(ctx, budget) {
  let rounds = 0;
  let cleared = false;
  let stance = combatStance(ctx.raw() || {});
  let threat = nearestRealThreat(ctx.raw() || {});

  while (rounds < WAIT_ROUNDS) {
    const raw = ctx.raw() || {};
    stance = combatStance(raw);
    threat = nearestRealThreat(raw);
    const stanceClear = stance === "";
    const threatFar = !(threat < THREAT_SAFE_M);
    if (stanceClear && threatFar) {
      cleared = true;
      break;
    }
    if (budget.exceeded()) break;

    budget.spend(FRAME_MS);
    rounds += 1;
    yield ctx.emit("", "act");
  }

  return { cleared: cleared, rounds: rounds, stance: stance, threat: threat };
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
    const after = posOf(afterRaw);
    const half = Math.max(0.5, span * 0.5);

    // ④ 这一脚是被近距离战斗吃掉的吗？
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
    blocked += 1;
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
  return ctx.done(
    "段数到顶，还没到：停在 " + endText + "，目标 " + goalText + " 还差 " + Math.round(left) +
      " 格（已走 " + walkedText + "、" + legsText + resumeNote + "，其中 " + blocked +
      " 段被挡" + wallNote + "）"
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
