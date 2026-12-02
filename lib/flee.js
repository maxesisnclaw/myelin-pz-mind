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
 * ── 事故三（第 6 代，本次修的）────────────────────────────────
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
 *   二、候选方位排成一个环：背离僵尸的方位只要分数不比最优差太多就提到最前（那才是「往后跑」），
 *      然后净空 ≥ 6 的排前面、拥挤的沉底。
 *      每一次**新的**失败（lastRelease.frame 变了）把环往前推一格，落点依次换成下一个安全方位，
 *      不再每帧撞同一堵墙；同一个 frame 之内的重复调用答案完全一致，
 *      所以 guard / tactics / motion 下发的仍然是同一份意图（续租，不是互相取消）。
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
/** 扇区净空低于这个值就算「被顶住」，轮换时沉底处理。 */
const TIGHT_CLEAR = 6;
/** 净空小于这个值的扇区直接不考虑（走一步就撞墙）。 */
const MIN_CLEAR = 2;
/** 上一次导航失败在这个毫秒窗口内，就换下一个方向试，不要原地重复同一个失败。 */
const FAIL_WINDOW_MS = 2000;
/** 连时间戳都拿不到时，按帧推进轮换（每这么多帧一格，约 3 秒）。 */
const ROTATE_FRAMES = 12;
/** 背离僵尸的方位只要不差这么多，就优先用它。 */
const AWAY_TOLERANCE = 0.5;

/** 成功类理由：这些绝不能算「走不通」。 */
const SUCCESS_WORDS = ["arriv", "reach", "ok", "done", "complet"];
/** 失败类理由关键词。blocked_by_zombies 这种不含 nav 的也要认。 */
const FAILURE_WORDS = ["fail", "block", "unreach", "stuck", "no_path", "nopath", "timeout", "interrupt"];

/**
 * 连续失败的轮换记忆。
 * direction() 对同一份快照仍然给出同一个答案（三处每帧各调一次，答案必须稳定，
 * 否则意图互相取消）；只有出现**一次新的失败**（lastRelease.frame 变了）才把指针推一格。
 */
let failureSeen = -1;
let rotateSteps = 0;

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function distanceOf(zombie) {
  const distance = Number(zombie && zombie.distance);
  return Number.isFinite(distance) ? distance : Infinity;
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

/** 有没有僵尸真的贴在身上。 */
export function pinned(raw) {
  for (const zombie of hostilesOf(raw)) {
    if (zombie.meleeReachable === true) return true;
    if (distanceOf(zombie) < PINNED_RANGE) return true;
  }
  return false;
}

/**
 * 扇区打分：净空越大越好，里面有僵尸要重罚。
 * 「净空 20 格但里面站着 2 只」不该胜过「净空 8 格但一只也没有」。
 */
function scoreOf(entry) {
  if (!entry) return null;
  const clear = Number(entry.clearDist);
  if (!Number.isFinite(clear)) return null;
  const zombies = Number(entry.zombies) || 0;
  return { score: clear - 6 * zombies - (zombies > 0 ? 5 : 0), clear: clear, zombies: zombies };
}

/** 能走的扇区，按「值得跑」从高到低。 */
function ranking(raw) {
  const sectors = listOf(((raw || {}).sectors || {}).sectors);
  const scored = [];
  for (const entry of sectors) {
    const value = scoreOf(entry);
    if (value === null) continue;
    if (value.clear < MIN_CLEAR) continue;
    scored.push({
      dir: String(entry.dir || "").toUpperCase(),
      score: value.score,
      clear: value.clear,
      zombies: value.zombies
    });
  }
  scored.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return right.clear - left.clear;
  });
  return scored;
}

function frameOf(raw) {
  const control = (raw || {}).control || {};
  const state = (raw || {}).state || {};
  const frame = Number(control.frame);
  if (Number.isFinite(frame)) return frame;
  const seq = Number(state.actionSeq);
  return Number.isFinite(seq) ? seq : 0;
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

/** 单次失败的指纹：同一次失败只应该让轮换指针前进一格。 */
function failureMark(raw) {
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  const frame = Number(release.frame);
  if (Number.isFinite(frame)) return frame;
  const atMs = Number(release.atMs);
  if (Number.isFinite(atMs)) return atMs;
  // 连时间戳都没有：退回按帧推进，至少不会永远同一个落点。
  return Math.floor(frameOf(raw) / ROTATE_FRAMES);
}

/**
 * 候选方位环。
 *   1) ranked 本身按「值得跑」排好；
 *   2) 背离僵尸的方位只要分数不比最优差太多，就提到最前——那才是真正的「往后跑」；
 *   3) 净空 ≥ TIGHT_CLEAR 的排前面，被顶住的沉底：轮换时先换到宽敞那边。
 */
function candidateRing(ranked, votes) {
  const dirs = ranked.map((row) => row.dir);
  if (votes.length > 0 && ranked.length > 0) {
    const awayDir = String(votes[0].dir || "").toUpperCase();
    const index = dirs.indexOf(awayDir);
    if (index > 0 && ranked[index].score >= ranked[0].score - AWAY_TOLERANCE) {
      dirs.splice(index, 1);
      dirs.unshift(awayDir);
    }
  }
  const clearOf = {};
  for (const row of ranked) clearOf[row.dir] = row.clear;
  const roomy = [];
  const tight = [];
  for (const dir of dirs) {
    if ((clearOf[dir] || 0) >= TIGHT_CLEAR) roomy.push(dir);
    else tight.push(dir);
  }
  return roomy.concat(tight);
}

/**
 * 撤离方位（COMPASS 字母）。
 * 同一份 raw、同一次失败之内一定得到同一个答案；只有新的失败才会把落点换成下一个安全方位。
 */
export function direction(raw) {
  const state = (raw || {}).state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const votes = lib.awayVotes(origin, hostilesOf(raw));
  const ranked = ranking(raw);
  const ring = candidateRing(ranked, votes);

  if (navFailure(raw)) {
    const mark = failureMark(raw);
    if (mark !== failureSeen) {
      failureSeen = mark;
      rotateSteps = rotateSteps >= 512 ? 1 : rotateSteps + 1;
    }
    if (ring.length > 0) return ring[rotateSteps % ring.length];
  } else {
    // 没在失败窗口里：指针归零，下一次失败从「仅次于最优」的方位重新开始。
    failureSeen = -1;
    rotateSteps = 0;
  }

  if (ring.length > 0) return ring[0];

  // 一个能走的扇区都没有（全被挡死）：退到净空最大的那个，再退到背离方位。
  if (typeof lib.openestSector === "function") {
    const openest = lib.openestSector(listOf(((raw || {}).sectors || {}).sectors), { minClear: 0 });
    if (openest && openest.dir) return String(openest.dir).toUpperCase();
  }
  if (votes.length > 0) return String(votes[0].dir).toUpperCase();
  return "N";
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
 */
export function plan(raw) {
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

/** 直接可执行的撤离动作：nav_goto 具体落点，关掉会拦路的两个导航护栏。 */
export function action(raw) {
  const value = plan(raw);
  const state = (raw || {}).state || {};
  return {
    name: "nav_goto",
    params: {
      x: value.goal.x,
      y: value.goal.y,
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

export const CONSTANTS = {
  FLEE_DIST: FLEE_DIST,
  PINNED_RANGE: PINNED_RANGE,
  TIGHT_CLEAR: TIGHT_CLEAR,
  MIN_CLEAR: MIN_CLEAR,
  FAIL_WINDOW_MS: FAIL_WINDOW_MS,
  ROTATE_FRAMES: ROTATE_FRAMES
};
