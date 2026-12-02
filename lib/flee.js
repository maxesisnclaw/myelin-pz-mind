/**
 * 撤离方案：guard / tactics / motion 共用同一份输出，全仓唯一一份。
 *
 * ── 事故一（第 3 代）────────────────────────────────────────────
 * 一只有西瓜刀的僵尸，距离从未离开 0.5m，从 09:13 贴到 09:22，8 分钟把血啃到 0。
 * 根因之一是意图互相取消：guard 逃 6 格、tactics 逃 16 格、motion 逃 4 格，
 * 4Hz 下每 250ms 一个新意图顶掉上一个，位移永远被打断。
 * → 现在方向与步长只由本文件决定，四个槽位下发字面相同的意图，桥按「续租」处理。
 *
 * ── 事故二（第 4 代，真正致命的那个）──────────────────────────
 * 遥测里 09:11–09:22 僵尸一直在 0.49~0.59m，控制的 events 写着：
 *   navigate/head plan=started
 *   nav_interrupted_threat: a standing zombie within 2.8 tiles (nearest 0.49): walk interrupted
 *   nav_failed: head blocked_by_zombies
 *   release: nav_failed
 * 也就是说：**桥自己的导航护栏在 2.8 格内有站着的僵尸时根本不允许起步**。
 * 我们算得多准都没用，逃跑令一秒被拒四次（navGuard.interrupts 累计 108）。
 * → 撤离动作必须显式带 threatGuard:false / bleedGuard:false，
 *   把「什么时候该跑」的裁决权从上锁的导航层拿回反射层。
 *   同时改成 nav_goto 一个具体落点（nav_head 只有方向，没有收这些开关的余地）。
 *
 * ── 事故三（第 6 代）──────────────────────────────────────────
 * 现场：Jared Huey 空手站在 Muldraugh 街边，周围长期有 5-10 米游荡僵尸，
 * 身边一圈 N/NE/SE/NW 全是矮栏（净空 4）。遥测里逃跑令一遍遍长这样：
 *   navigate/goto plan=started → release: preempted / nav_failed → 再算一遍 → 还是那一格。
 * 根因两条，都在「上一次失败」这件事上：
 *   一、失败判据是 reason 里含 "nav"，而 **"nav_arrived" 也含 "nav"**——
 *      于是成功到达被当成撞墙，guard 刚跑到安全处就被判「跑不动」，回头切脱身姿态。
 *      漏掉的另一半是：站着的僵尸把路堵死时的 reason 是 blocked_by_zombies，
 *      它不含 "nav"，反而不算失败。
 *   二、失败之后只在「最优方位」和「最优+1」之间来回跳，靠的是同一份扇区数据，
 *      同一个被墙堵住的落点会被算出无数次，身体永远迈不出第一步。
 * → 一、失败判据改成：含 fail / block / unreach / stuck / no_path / timeout / interrupt，
 *      且不含 arriv / reach / ok / done。到达就是到达。
 *   二、候选方位排成一个环，每次**新的**失败（lastRelease.frame 变了）换下一个安全方位。
 *
 * ── 事故四（第 9 代，本次修的）────────────────────────────────
 * 现场：Jared Huey 空手站在 Muldraugh 街区，几十只僵尸围过来，
 *       血量 100% → 70% → 44% → 26%，逃跑方位一直在「东」和「西」之间来回摆。
 * 根因还是那份「离最近僵尸的反方向」：
 *   一、它只看一只僵尸、只算一条线，不看整圈。反方向常常正好是一排矮栏、
 *      或是另一伙僵尸，人一头撞上去；下一帧最近僵尸换了边，落点又翻到对面，
 *      于是身体在两条同样走不通的路之间来回被赶。
 *   二、没有任何「上一次往哪跑」的记忆，相邻两次决策可以选到正相反的方向，
 *      摆动本身就被算法允许，甚至被算法鼓励。
 * → 一、方位改用综合评分（八条全算，不再只算一条）：
 *      净空 clearDist（越大越好，计分封顶 OPEN_CAP）
 *      − 该扇区僵尸数（每只一档，且只要有僵尸再扣一笔）
 *      + 该扇区僵尸的最近距离（越远越好，满了等于这条道是空的）
 *      + 背离票数最高方位的加权项（AWAY_BONUS，只当倾向，不独占方向）。
 *      净空 < MIN_CLEAR 的方位照样只作最后备胎。
 *   二、方向锁：一次决策定下的方位至少保持 HOLD_FRAMES（4Hz 约 2 秒），
 *      同一帧内重复调用答案完全一致（三处下发同一份意图＝续租，不是互相取消）。
 *      只有「这条道被僵尸堵住 / 净空塌了」「别的方位明显好一大截（SWITCH_MARGIN）」
 *      「导航刚驳回这个方位」才提前换。
 *   三、反方向禁选：紧接着的上一次决策（STALE_FRAMES 之内）如果选的是对面，
 *      本次给对面最高罚分，只有整圈都走不通时才会回头。
 *      ——东↔西的摆动到此为止。
 *
 * ── 事故五（第 10 代，本次加的）：撤离「原地打转」的判据 ──────────
 * 现场：Jared Huey 两处流血（左手、右前臂）、零敷料，血量 40% → 26% → 23.6%，
 *       二十分钟一步没挪，navGuard.interrupts 累计 130+，
 *       lastRelease 一直是 preempted —— 每一次新的撤离令都顶掉上一次撤离令。
 * 根因不在方向算法（第 9 代已经把它修到不摆了），而在**没有回头路**：
 *       街区常驻 50+ 僵尸，「血量 ≤ 40 且 12 米内有僵尸」永远成立，
 *       于是撤离令 4Hz 重下、每帧顶掉身体上正在跑的任何东西，
 *       包括「去找敷料」这一步。方向算得再对，只要走不出去就是在流血。
 * → 本文件新增 escapeStalled()：把「撤离已经连续失败」变成可读的判据
 *     · 打断计数增量：STALL_WINDOW_MS 内 navGuard.interrupts 涨了 STALL_INTERRUPTS 次；
 *     · 慢性驳回：累计打断超过 CHRONIC_INTERRUPTS（这一带导航层长期在拒绝起步）；
 *     · 刚被顶掉/驳回：lastRelease 属于 nav_* / preempted / blocked 一类。
 *   裁决权留给反射层（guard），这里只如实报告，不替它做决定。
 * → 另加 meleeContact()：严格的 meleeReachable 判据，
 *   给「只有真贴脸才允许抢回身体逃跑」这条规则用。
 *
 * ── 事故六（第 16 代，本次加的）：闸门 —— 没有真威胁就不许推着人走 ──────
 * 现场：三只僵尸全部 targetsPlayer:false / sameBuilding:false / meleeReachable:false，
 *       最近 18.12 米；按 lib.threats.hostileOf 一只真实威胁都没有，nearestOf(raw) = Infinity。
 *       可 control.intent 一直是 {kind:"navigate", stance:"head", anchor:{dir:"W", dist:16}}，
 *       seq 从 4025 一路涨到 4138 —— 有反射在每帧下发逃跑令，人被推着走。
 * 根因在上层：reflex/tactics.js 与 reflex/motion.js 把 signals.threats.hostileNearest
 *       的 null 用 Number() 转成了 0（那一处单独修，判据统一到 lib/threats）。
 * 但本文件是最后一道保险，不能假设上层永远算得对：
 *   → 新增 shouldFlee(raw) 闸门，plan() / action() 开头先过它：
 *       · nearestOf(raw) 不是有限数（场上没有任何真实威胁）→ 返回 null；
 *       · nearestOf(raw) 是有限数但 > FLEE_TRIGGER（20 格）→ 也返回 null，
 *         20 格外的僵尸不需要逃，逃跑令只会把身体从正在做的事上拽下来。
 *   → 返回 null 就是「这一帧不许推身体」，调用方（guard / tactics / motion）
 *     必须能安全地处理 null，绝不许下发任何 nav 动作。
 *   哪怕上层数值判定再出一次错，只要场上没有真的锁定玩家的僵尸，
 *   身体就不会被推着走。
 *
 * ── 事故七（第 20 代，本次加的）：撤离意图的稳定性 —— 别每 250ms 改一次落点 ──
 * 现场：最近僵尸距离在 0.54m → 6.85m → 3.94m → 0.82m 之间反复摆动长达 15 分钟，
 *       人始终在同一个街区原地打转；同时 zombieKills 全程为 0 ——
 *       每一次新落的撤离令都把引擎自己刚发起的 zombie_at_arm / 挥砍顶成 cancelled。
 * 根因：第 9 代的方向锁只稳住了「朝哪边」，没稳住「落在哪一格」。
 *       goalOf() 每帧按扇区净空重算落点，扇区 clearDist 抖一格，落点就换一格，
 *       于是 4Hz 下依旧是一条**新**的 nav_goto：人刚朝东迈两步就被改成朝东偏北，
 *       身体永远在起跑线上重新起步，刀也永远砍不出去。
 * → 本节给 action() 加一层「同线续租」裁决（判据只看 raw，不看调用者）：
 *   一、runningFleeIntent(raw)：身体上正在跑的那条意图是不是撤离 / 导航意图
 *       —— kind / stance 像 navigate / goto / head / approach，
 *       且带 anchor.dir 或 anchor / params 里的 x、y；
 *       params.skill 非空的一律不算（那是技能自己的导航，不是撤离）。
 *       朝向优先用「当前位置 → 落点」的方位角，取不到才退回 anchor.dir 的刻度。
 *   二、算出本次新落点的朝向，与它的夹角 < SAME_LINE_DEG（45°）就算「同一条线」：
 *       · 默认直接返回 null —— 什么都不下发，原有意图自己跑完，这就是续租；
 *       · 三个例外必须朝**原来那个落点**重发同一个意图（落点与参数一字不动，
 *         桥按续租处理，既不改道也不中断连续位移）：
 *         (a) 已经贴身：pinned / meleeContact 为真；
 *         (b) 威胁进了 CLOSE_RANGE（2.5 格）：guard 的贴身线在这一段给的是
 *             interrupt:true，空动作会被当成「站住」，正好把还在跑的那一步掐掉；
 *         (c) 租约将尽：control.leaseRemainingMs ≤ LEASE_RENEW_MS，不续就停在半路。
 *   三、只有夹角 ≥ 45°（真的该换方向了）或当前根本没有意图时，才下发新动作。
 *   —— 至此「同一象限内反复微调落点」从算法上被禁止。
 */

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

/** 目标逃跑步长：够远，一次跑到丢目标。 */
const FLEE_DIST = 22;
/** 贴脸半径。 */
const PINNED_RANGE = 1.5;
/** 扇区净空低于这个值就算「被顶住」，只当最后备胎。 */
const MIN_CLEAR = 2;
/** 上一次导航失败在这个毫秒窗口内，就换下一个方向试，不要原地重复同一个失败。 */
const FAIL_WINDOW_MS = 2000;
/** 连时间戳都拿不到时，按帧推进轮换（每这么多帧一格）。 */
const ROTATE_FRAMES = 12;

/**
 * 撤离闸门的触发半径（格）：最近的真实威胁超过这个距离就不需要逃。
 * 现场证据：僵尸全在 18 米外、没有一只锁定玩家时，逃跑令仍然每帧下发，
 * 把身体从正在做的事上一路拽走。20 格是「这一带真的有人冲着我来」的尺度。
 */
const FLEE_TRIGGER = 20;

/** 评分：每只僵尸扣多少（相当于「用几格净空换一只僵尸」）。 */
const ZOMBIE_COST = 6;
/** 扇区里只要有僵尸，再额外扣一笔。 */
const CROWD_COST = 5;
/** 净空计分上限：20 格以上视同一样宽敞。 */
const OPEN_CAP = 20;
/** 该扇区僵尸最近距离的计分权重（每远离 1 格加多少分）。 */
const BREATH_SCALE = 0.5;
/** 最近距离计分上限（格）。 */
const BREATH_CAP = 20;
/** 背离僵尸群的那个方位加多少分：只是倾向，不足以压过更空的方位。 */
const AWAY_BONUS = 3;
/** hostiles 太少时，用这个半径内的僵尸补票，才知道「大多数人从哪边来」。 */
const THREAT_SENSE = 16;

/** 方向锁：定下来的方位至少保持这么多帧（4Hz ≈ 2 秒）不乱改。 */
const HOLD_FRAMES = 8;
/** 同上，毫秒兜底。 */
const HOLD_MS = 1800;
/** 超过这么久没做新决策，就不再拿上一次的方位做「反方向禁选」的依据。 */
const STALE_FRAMES = 20;
/** 换向门槛：别的方位得比正在跑的这条好这么多分，才值得打断。 */
const SWITCH_MARGIN = 12;

/**
 * 撤离意图的稳定性（第 20 代）：
 *   夹角小于它就算「还在同一条撤离线上」，不再下发新落点。
 *   八向罗盘一格正好 45°，所以「< 45°」等价于「同一个象限」。
 */
const SAME_LINE_DEG = 45;
/**
 * 险情线：真实威胁进到这个距离时，反射层（guard）会给 interrupt:true，
 * 这一帧必须带着动作回去，否则等于把人按在原地 —— 但动作仍然是原来那个落点。
 */
const CLOSE_RANGE = 2.5;
/**
 * 租约续期线：意图租约只剩这么多毫秒时必须重发同一个意图。
 * 不续的话身体会停在半路，下一帧又从零起步 —— 那就等于没修。
 */
const LEASE_RENEW_MS = 800;
/** 落点离身体不到这么多格时算不出朝向：那说明这条意图已经走完了。 */
const MIN_GOAL_SPAN = 0.5;
/** 八个方位的角度刻度，与 lib.geo 的 COMPASS 同序（E 为 0°，顺时针）。 */
const COMPASS_ORDER = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];
/**
 * 导航 / 撤离意图的识别。kind 与 stance 都算：桥的写法是 navigate/goto、navigate/head，
 * 也有把动作名塞进 stance 的版本。
 */
const NAV_INTENT_HINT = /navigate|goto|head|approach|walk|move|flee|escape|travel/i;

/** 成功类理由：这些绝不能算「走不通」。 */
const SUCCESS_WORDS = ["arriv", "reach", "ok", "done", "complet"];
/** 失败类理由关键词。blocked_by_zombies 这种不含 nav 的也要认。 */
const FAILURE_WORDS = ["fail", "block", "unreach", "stuck", "no_path", "nopath", "timeout", "interrupt"];

/** 撤离「原地打转」的观测窗口：这么久之内打断次数涨够数，就等于这条路不通。 */
const STALL_WINDOW_MS = 20000;
/** 窗口内累计打断阈值。 */
const STALL_INTERRUPTS = 6;
/** 累计打断涨到这个数：这一带导航层长期在驳回（现场实测 130+）。 */
const CHRONIC_INTERRUPTS = 60;
/** 上一次意图被顶掉／驳回发生在这个窗口内，算「刚撞过墙」。 */
const STALL_RELEASE_MS = 3000;
/** 顶掉／驳回类措辞。preempted 也在内：4Hz 互相取消的现场就是它。 */
const STALL_HINT = /nav|block|fail|stuck|unreach|timeout|interrupt|preempt|reject/;

/**
 * 跨帧记忆：上一次决策选了什么、什么时候选的、哪个方位刚被导航驳回。
 * 热加载会清空这份记忆，代价只是重新决策一次，不会退化成摆动。
 */
let committedDir = null;
let committedFrame = null;
let committedAt = 0;
let bannedDir = null;
let failureSeen = null;

/** 打断计数的观测窗口。热加载后重新起算，最坏结果只是晚 20 秒发现「走不出去」。 */
let interruptsBase = null;
let interruptsWindowAt = 0;
let interruptsWorst = 0;

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function distanceOf(zombie) {
  const distance = Number(zombie && zombie.distance);
  return Number.isFinite(distance) ? distance : Infinity;
}

/**
 * 只认「真的是个数字」的字段。Number(null) === 0 的老债不许再犯：
 * 意图里的 x / y / leaseRemainingMs 缺失时必须是「不知道」，不是 0。
 */
function numberOrNull(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** 真实威胁：优先 lib.threats（唯一的家），取不到时用同规则的本地副本。 */
export function hostilesOf(raw) {
  const zombies = listOf(((raw || {}).state || {}).nearestZombies);
  const shared = lib.threats;
  if (shared && typeof shared.hostileOf === "function") return shared.hostileOf(zombies);
  return zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
}

/** 真实威胁里最近的距离；一只都没有是 Infinity。 */
export function nearestOf(raw) {
  let best = Infinity;
  for (const zombie of hostilesOf(raw)) {
    const distance = distanceOf(zombie);
    if (distance < best) best = distance;
  }
  return best;
}

/**
 * 撤离闸门（防御纵深，最后一道保险）。
 *
 * 只有「场上确实存在真实威胁，而且近到值得跑」才放行：
 *   · nearestOf(raw) 不是有限数 → 一只真威胁都没有（现场：三只僵尸全部
 *     targetsPlayer:false / sameBuilding:false / meleeReachable:false，最近 18.12 米），
 *     这时候任何逃跑动作都只是把身体从正在做的事上拽下来 → false；
 *   · nearestOf(raw) 是有限数但 > FLEE_TRIGGER → 20 格外的僵尸不需要逃 → false。
 *
 * 判据只认 lib.threats（追我 / 够得到 / 同屋），隔墙的直线距离一律不参与。
 */
export function shouldFlee(raw) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest)) return false;
  return nearest <= FLEE_TRIGGER;
}

/** 有没有僵尸真的贴在身上。 */
export function pinned(raw) {
  for (const zombie of hostilesOf(raw)) {
    if (zombie.meleeReachable === true) return true;
    if (distanceOf(zombie) < PINNED_RANGE) return true;
  }
  return false;
}

/**
 * 严格的「伸手就够得到」：只认引擎的 meleeReachable，不掺直线距离。
 * 这是粘性窗口里唯一允许抢回身体逃跑的判据——墙那边、街对面都不算。
 */
export function meleeContact(raw) {
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (zombie && zombie.meleeReachable === true) return true;
  }
  return false;
}

function originOf(raw) {
  const state = (raw || {}).state || {};
  return { x: Number(state.x) || 0, y: Number(state.y) || 0 };
}

/** 方位字母 → 角度刻度（E 为 0°，顺时针每格 45°）；认不出来返回 null。 */
function compassDegreesOf(dir) {
  const key = String(dir === undefined || dir === null ? "" : dir).toUpperCase();
  const index = COMPASS_ORDER.indexOf(key);
  if (index < 0) return null;
  return index * SAME_LINE_DEG;
}

/** 「从 origin 指向 goal」的方位角（度）。落点太近或字段不合法时返回 null。 */
function headingOfVector(origin, goal) {
  if (!origin || !goal) return null;
  const dx = Number(goal.x) - Number(origin.x);
  const dy = Number(goal.y) - Number(origin.y);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  if (!(Math.hypot(dx, dy) > MIN_GOAL_SPAN)) return null;
  return (Math.atan2(dy, dx) * 180) / Math.PI;
}

/** 两个方位角之间的夹角（0~180°）。取不到数值时按「完全不是一条线」处理。 */
function angleGap(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return 180;
  const diff = Math.abs(left - right) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** 意图自带的落点：anchor.x/y 优先，其次 params.x/y（nav_goto 的形状）。 */
function goalOfIntent(intent) {
  if (!intent || typeof intent !== "object") return null;
  const boxes = [intent.anchor, intent.params];
  for (let index = 0; index < boxes.length; index += 1) {
    const box = boxes[index];
    if (!box || typeof box !== "object") continue;
    const x = numberOrNull(box.x);
    const y = numberOrNull(box.y);
    if (x !== null && y !== null) return { x: x, y: y };
  }
  return null;
}

/**
 * 身体此刻正在跑的那条意图，是不是一条**撤离 / 导航**意图，朝向是多少。
 * 返回 { heading, goal, dir, lease }；不是导航意图 / 没有可用方向时返回 null。
 *
 * 一、kind 或 stance 得像 navigate / goto / head / approach 之类；
 * 二、params.skill 非空的一律不算 —— 那是技能自己的导航（去翻箱子、去睡觉），
 *    不是撤离，挡了它只会让技能永远走不完；
 * 三、朝向优先用「当前位置 → 落点」的方位角（连不是八向对齐的落点也能量），
 *    没有落点时才退回 anchor.dir 的 45° 刻度。
 */
export function runningFleeIntent(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return null;
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (!NAV_INTENT_HINT.test(kind + " " + stance)) return null;

  const params = (intent.params && typeof intent.params === "object") ? intent.params : {};
  if (String(params.skill || "") !== "") return null;

  const anchor = (intent.anchor && typeof intent.anchor === "object") ? intent.anchor : {};
  const goal = goalOfIntent(intent);
  let heading = headingOfVector(originOf(raw), goal);
  if (heading === null) heading = compassDegreesOf(anchor.dir);
  if (heading === null) return null;

  const dirText = String(anchor.dir || "").toUpperCase();
  return {
    heading: heading,
    goal: goal,
    dir: DIR_TEXT[dirText] ? dirText : null,
    lease: numberOrNull(control.leaseRemainingMs)
  };
}

/**
 * 僵尸群大致的来向（背离它们的方位）。
 * 真正的威胁（在追人 / 贴脸 / 同屋）够两只就只信它们；
 * 不够两只时用 THREAT_SENSE 内的可见僵尸补票——否则一大群正在压过来的
 * 游荡僵尸一票都不投，方位判断会瞎掉一半。
 */
function awayDirOf(raw) {
  const state = (raw || {}).state || {};
  const hostiles = hostilesOf(raw);
  let pool = hostiles;
  if (hostiles.length < 2) {
    const nearby = listOf(state.nearestZombies).filter((zombie) => {
      if (!zombie) return false;
      const distance = distanceOf(zombie);
      return Number.isFinite(distance) && distance <= THREAT_SENSE;
    });
    if (nearby.length > 0) pool = nearby;
  }
  if (pool.length === 0 || typeof lib.awayVotes !== "function") return null;
  const votes = lib.awayVotes(originOf(raw), pool);
  if (listOf(votes).length === 0) return null;
  const dir = String(votes[0].dir || "").toUpperCase();
  return DIR_TEXT[dir] ? dir : null;
}

/** 该方位僵尸最近距离的加分：越远越好；这条道里没僵尸就等于满分。 */
function breathBonus(nearest, zombies) {
  if (!Number.isFinite(nearest)) {
    return zombies > 0 ? 0 : BREATH_SCALE * BREATH_CAP;
  }
  return BREATH_SCALE * Math.min(Math.max(nearest, 0), BREATH_CAP);
}

/**
 * 八个方位的综合评分。每行：
 *   { dir, score, clear, zombies, nearest, usable }
 * 评分口径：空（clearDist）+ 这条道上的僵尸少 + 这些僵尸离得远 + 是不是背离来向。
 */
export function sectorScores(raw) {
  const sectors = listOf(((raw || {}).sectors || {}).sectors);
  const away = awayDirOf(raw);
  const rows = [];
  for (const entry of sectors) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (!DIR_TEXT[dir]) continue;
    const clearRaw = Number(entry.clearDist);
    if (!Number.isFinite(clearRaw)) continue;
    const clear = Math.max(clearRaw, 0);
    const zombies = Math.max(Number(entry.zombies) || 0, 0);
    const nearestRaw = Number(entry.nearestZombie);
    const nearest = Number.isFinite(nearestRaw) ? nearestRaw : null;
    const score = Math.min(clear, OPEN_CAP)
      - ZOMBIE_COST * zombies
      - (zombies > 0 ? CROWD_COST : 0)
      + breathBonus(nearest, zombies)
      + (away && dir === away ? AWAY_BONUS : 0);
    rows.push({
      dir: dir,
      score: score,
      clear: clear,
      zombies: zombies,
      nearest: nearest,
      usable: clear >= MIN_CLEAR
    });
  }
  return rows;
}

function findRow(rows, dir) {
  if (!dir) return null;
  for (const row of rows) {
    if (row && row.dir === dir) return row;
  }
  return null;
}

/**
 * 挑方位：先看「禁令级别」，再看分数。
 *   ban=4 → 刚跑过来的正对面（摆动源头，绝不再选）
 *   ban=2 → 刚被导航驳回的那个方位
 *   ban=1 → 净空不够，只当最后备胎
 * 罚分相同的行里比综合分，分也一样就比净空。
 */
function chooseRow(rows, previousDir, blockedDir) {
  const opposite = previousDir && typeof lib.compassTurn === "function"
    ? lib.compassTurn(previousDir, 4)
    : null;
  let best = null;
  let bestBan = Infinity;
  let bestScore = -Infinity;
  let bestClear = -Infinity;
  for (const row of rows) {
    if (!row) continue;
    let ban = 0;
    if (opposite && row.dir === opposite) ban += 4;
    if (blockedDir && row.dir === blockedDir) ban += 2;
    if (!row.usable) ban += 1;
    const better = ban < bestBan
      || (ban === bestBan && (row.score > bestScore
        || (row.score === bestScore && row.clear > bestClear)));
    if (better) {
      best = row;
      bestBan = ban;
      bestScore = row.score;
      bestClear = row.clear;
    }
  }
  return best;
}

/** 正在跑的这条道是不是塌了：扇区没了、净空不足、或者僵尸已经站进这条道上。 */
function collapsed(row) {
  if (!row) return true;
  if (!row.usable) return true;
  if (Number.isFinite(row.nearest) && row.nearest <= PINNED_RANGE) return true;
  return false;
}

/** 有没有别的方位明显好过正在跑的这条（值得打断）。 */
function betterByFar(rows, held) {
  if (!held) return false;
  let best = -Infinity;
  for (const row of rows) {
    if (!row || !row.usable) continue;
    if (row.dir === held.dir) continue;
    if (row.score > best) best = row.score;
  }
  return Number.isFinite(best) && best - held.score >= SWITCH_MARGIN;
}

function frameIdOf(raw) {
  const control = (raw || {}).control || {};
  const state = (raw || {}).state || {};
  const frame = Number(control.frame);
  if (Number.isFinite(frame)) return frame;
  const seq = Number(state.actionSeq);
  return Number.isFinite(seq) ? seq : null;
}

function clockOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

/** 方向锁还有效吗：同一帧一定有效，锁定窗口内也有效。 */
function holdFresh(frame, clock) {
  if (committedFrame === null) {
    return clock > 0 && committedAt > 0 && clock - committedAt <= HOLD_MS;
  }
  if (Number.isFinite(frame)) {
    if (frame === committedFrame) return true;
    if (frame - committedFrame <= HOLD_FRAMES) return true;
  }
  return clock > 0 && committedAt > 0 && clock - committedAt <= HOLD_MS;
}

/** 这条 release 理由是不是「没走到」。到达、抵达、完成一律不算。 */
export function isFailureReason(reason) {
  const text = String(reason || "").toLowerCase();
  if (text === "") return false;
  for (const word of SUCCESS_WORDS) {
    if (text.indexOf(word) >= 0) return false;
  }
  for (const word of FAILURE_WORDS) {
    if (text.indexOf(word) >= 0) return true;
  }
  return false;
}

/**
 * 刚刚是不是刚被导航层驳回？那说明这条路走不通，换一个方向再试。
 * 注意：到达（nav_arrived）**不是**驳回，不能再被当成撞墙。
 */
export function navFailure(raw, windowMs) {
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  if (!isFailureReason(release.reason)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  const window = Number.isFinite(Number(windowMs)) ? Number(windowMs) : FAIL_WINDOW_MS;
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= window;
}

/**
 * 上一次意图是不是「刚被顶掉 / 刚被驳回」。
 * 这里额外认 preempted：4Hz 互相取消的现场写的就是这个词，
 * 而它不含任何 fail 字样，老的判据一律看不见。
 * 到达类理由（nav_arrived）永远不算。
 */
export function releaseStalled(raw, windowMs) {
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  const text = String(release.reason || "").toLowerCase();
  if (text === "") return false;
  for (const word of SUCCESS_WORDS) {
    if (text.indexOf(word) >= 0) return false;
  }
  if (!STALL_HINT.test(text)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  const window = Number.isFinite(Number(windowMs)) ? Number(windowMs) : STALL_RELEASE_MS;
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= window;
}

/**
 * 撤离是不是在原地打转。返回：
 *   { stalled, gain, worst, chronic, hot, interrupts }
 *   stalled   —— 综合结论：这条路现在走不出去
 *   gain      —— 当前观测窗口内打断次数增量
 *   worst     —— 本次运行里见过的最大窗口增量
 *   chronic   —— 累计打断已经很大（这一带导航层长期在驳回）
 *   hot       —— 上一次意图刚被顶掉／驳回
 * 这里只报告事实，要不要放弃撤离由反射层决定。
 */
export function escapeStalled(raw, options) {
  const opts = options || {};
  const control = (raw || {}).control || {};
  const meter = control.navGuard || {};
  const clock = clockOf(raw);
  const window = Number.isFinite(Number(opts.windowMs)) ? Number(opts.windowMs) : STALL_WINDOW_MS;
  const threshold = Number.isFinite(Number(opts.threshold)) ? Number(opts.threshold) : STALL_INTERRUPTS;

  const total = Number(meter.interrupts);
  let gain = 0;
  if (Number.isFinite(total)) {
    const stale = interruptsWindowAt > 0 && clock > 0 && clock - interruptsWindowAt > window;
    const lost = interruptsBase !== null && Number.isFinite(interruptsBase) && total < interruptsBase;
    if (interruptsBase === null || !Number.isFinite(interruptsBase) || lost || stale) {
      interruptsBase = total;
      interruptsWindowAt = clock;
      interruptsWorst = 0;
    }
    gain = Math.max(0, total - interruptsBase);
    if (gain > interruptsWorst) interruptsWorst = gain;
  }

  const hot = releaseStalled(raw);
  const chronic = Number.isFinite(total) && total >= CHRONIC_INTERRUPTS;
  const stalled = gain >= threshold || chronic || (hot && interruptsWorst >= threshold);

  return {
    stalled: stalled,
    gain: gain,
    worst: interruptsWorst,
    chronic: chronic,
    hot: hot,
    interrupts: Number.isFinite(total) ? total : null
  };
}

/** 单次失败的指纹：同一次失败只应该让轮换前进一格。 */
function failureMark(raw) {
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  const frame = Number(release.frame);
  if (Number.isFinite(frame)) return frame;
  const atMs = Number(release.atMs);
  if (Number.isFinite(atMs)) return atMs;
  // 连时间戳都没有：退回按帧推进，至少不会永远同一个落点。
  const id = frameIdOf(raw);
  return id === null ? 0 : Math.floor(id / ROTATE_FRAMES);
}

/**
 * 撤离方位（COMPASS 字母）。
 * 同一帧内、同一次驳回之内一定得到同一个答案（三处调用＝续租同一份意图）；
 * 只有「道塌了 / 明显更好的方位出现 / 导航刚驳回这个方位」才提前换向，
 * 而且换向时绝不选刚跑过来的正对面。
 */
export function direction(raw) {
  const rows = sectorScores(raw);
  const frame = frameIdOf(raw);
  const clock = clockOf(raw);

  // 一次新的驳回：记住「刚失败的是哪个方位」，并强制重新决策。
  let forceDecide = false;
  if (navFailure(raw)) {
    const mark = failureMark(raw);
    if (mark !== failureSeen) {
      failureSeen = mark;
      bannedDir = committedDir;
      forceDecide = true;
    }
  } else {
    failureSeen = null;
    bannedDir = null;
  }

  // 方向锁：跑着的这条道没塌、也不是刚被驳回，就别改主意。
  if (committedDir && !forceDecide) {
    const held = findRow(rows, committedDir);
    if (!collapsed(held) && holdFresh(frame, clock) && !betterByFar(rows, held)) {
      return committedDir;
    }
  }

  // 反方向禁选只在「紧接着的上一次决策」里生效，隔太久就不该再限制人。
  const recent = committedFrame !== null && Number.isFinite(frame)
    && frame - committedFrame <= STALE_FRAMES;
  const previous = recent ? committedDir : null;

  const chosen = chooseRow(rows, previous, bannedDir);
  let dir = chosen && DIR_TEXT[chosen.dir] ? chosen.dir : "";
  if (dir === "") {
    // 一个扇区都没有（桥没给）：退到背离来向，再退到北。
    const away = awayDirOf(raw);
    dir = away || "N";
  }

  committedDir = dir;
  committedFrame = Number.isFinite(frame) ? frame : null;
  committedAt = clock;
  return dir;
}

/** 方位字母 → nav_head 要的中文。 */
export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/** 落点：沿着撤离方位走，但不超过这个扇区的实际净空。 */
export function goalOf(raw, dir, dist) {
  const state = (raw || {}).state || {};
  const unit = lib.unitVector(dir);
  const clear = lib.clearDistanceOf(listOf(((raw || {}).sectors || {}).sectors), dir);
  const budget = Number.isFinite(clear) ? Math.max(MIN_CLEAR, clear - 1) : dist;
  const reach = Math.max(MIN_CLEAR, Math.min(Number(dist) || FLEE_DIST, budget));
  return {
    x: Math.round((Number(state.x) || 0) + unit.x * reach),
    y: Math.round((Number(state.y) || 0) + unit.y * reach)
  };
}

/**
 * 撤离方案。方向唯一、步长固定、**导航护栏关掉**——
 * 2.8 格内有僵尸就不许起步的护栏，正好在最该跑的时候把人钉在原地。
 *
 * 闸门（第 16 代）：场上没有任何真实威胁、或最近的还在 20 格外时返回 null。
 * 返回 null 不是「方向算不出来」，而是「这一帧根本不该逃」——
 * 调用方拿到 null 必须当作不许推身体处理，绝不能自己补一个默认方向。
 */
export function plan(raw) {
  if (!shouldFlee(raw)) return null;
  const dir = direction(raw);
  const goal = goalOf(raw, dir, FLEE_DIST);
  return {
    dir: dirText(dir),
    compass: dir,
    dist: FLEE_DIST,
    run: true,
    goal: goal
  };
}

/** 一条可执行的撤离动作：nav_goto 具体落点，关掉会拦路的两个导航护栏。 */
function fleesTo(raw, goal) {
  const state = (raw || {}).state || {};
  return {
    name: "nav_goto",
    params: {
      x: goal.x,
      y: goal.y,
      z: Number.isFinite(Number(state.z)) ? Number(state.z) : 0,
      run: true,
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
 * 同一条撤离线上要续租时，该朝哪个落点重发：
 * 原来那个落点优先（落点一字不动 = 桥按续租处理，绝不改道）；
 * 原来的意图只有方向没有落点，就沿那个方向补一格；都没有才退回本次新算的落点。
 */
function heldGoalOf(raw, running, value) {
  if (running.goal) return running.goal;
  if (running.dir) return goalOf(raw, running.dir, FLEE_DIST);
  return value.goal;
}

/**
 * 直接可执行的撤离动作：nav_goto 具体落点，关掉会拦路的两个导航护栏。
 *
 * 闸门（第 16 代）：plan() 说不该逃，这里就返回 null。
 * 同线续租（第 20 代）：身体上已经有一条同方向的撤离意图时，默认返回 null——
 * 什么都不下发，让那一步自己走完；只有「已经贴身 / 威胁进了 2.5 格 / 租约将尽」
 * 这三种情况，才朝**原来那个落点**重发同一个意图（落点不动＝续租，不是改道）。
 * guard / tactics / motion 三处调用都必须能安全处理 null（不许抛异常、
 * 不许把 null 当动作下发）。
 */
export function action(raw) {
  const value = plan(raw);
  if (!value) return null;

  const running = runningFleeIntent(raw);
  if (running) {
    const heading = headingOfVector(originOf(raw), value.goal);
    if (heading !== null && angleGap(heading, running.heading) < SAME_LINE_DEG) {
      // 同一条撤离线：绝不再改落点。
      // 但下面三种情形必须带着动作回去 —— 否则空动作会被反射层当成「站住」，
      // 把还在跑的那一步掐掉，那不是稳定，是站桩：
      //   (a) 已经贴身；(b) 威胁进了 CLOSE_RANGE（guard 在这一段给 interrupt:true）；
      //   (c) 租约将尽，不续就停在半路。
      const stressed = pinned(raw)
        || meleeContact(raw)
        || nearestOf(raw) <= CLOSE_RANGE;
      const expiring = running.lease !== null && running.lease <= LEASE_RENEW_MS;
      if (!stressed && !expiring) return null;
      return fleesTo(raw, heldGoalOf(raw, running, value));
    }
  }

  return fleesTo(raw, value.goal);
}

export const CONSTANTS = {
  FLEE_DIST: FLEE_DIST,
  FLEE_TRIGGER: FLEE_TRIGGER,
  PINNED_RANGE: PINNED_RANGE,
  MIN_CLEAR: MIN_CLEAR,
  FAIL_WINDOW_MS: FAIL_WINDOW_MS,
  ROTATE_FRAMES: ROTATE_FRAMES,
  ZOMBIE_COST: ZOMBIE_COST,
  CROWD_COST: CROWD_COST,
  OPEN_CAP: OPEN_CAP,
  BREATH_SCALE: BREATH_SCALE,
  BREATH_CAP: BREATH_CAP,
  AWAY_BONUS: AWAY_BONUS,
  THREAT_SENSE: THREAT_SENSE,
  HOLD_FRAMES: HOLD_FRAMES,
  HOLD_MS: HOLD_MS,
  STALE_FRAMES: STALE_FRAMES,
  SWITCH_MARGIN: SWITCH_MARGIN,
  SAME_LINE_DEG: SAME_LINE_DEG,
  CLOSE_RANGE: CLOSE_RANGE,
  LEASE_RENEW_MS: LEASE_RENEW_MS,
  MIN_GOAL_SPAN: MIN_GOAL_SPAN,
  STALL_WINDOW_MS: STALL_WINDOW_MS,
  STALL_INTERRUPTS: STALL_INTERRUPTS,
  CHRONIC_INTERRUPTS: CHRONIC_INTERRUPTS,
  STALL_RELEASE_MS: STALL_RELEASE_MS
};
