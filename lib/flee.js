/**
 * 撤离方案：guard / tactics / motion 共用同一份输出，全仓唯一一份。
 *
 * ── 事故一（第 3 代）────────────────────────────────────────────
 * 一只有西瓜刀的僵尸，距离从未离开 0.5m，从 09:13 贴到 09:22，8 分钟把血啃到 0。
 * 根因之一是意图互相取消：guard 逃 6 格、tactics 逃 16 格、motion 逃 4 格，
 * 4Hz 下每 250ms 一个新意图顶掉上一个，位移永远被打断。
 * → 现在方向与步长只由本文件决定，四个槽位下发字面相同的意图，桥按「续租」处理。
 *
 * ── 事故二（第 4 代，本次真正致命的那个）──────────────────────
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
/** 扇区净空低于这个值就算「被顶住」，需要轮换候选。 */
const TIGHT_CLEAR = 6;
/** 净空小于这个值的扇区直接不考虑（走一步就撞墙）。 */
const MIN_CLEAR = 2;
/** 每这么多帧换一次轮换候选（约 3 秒），避免一直朝同一个死角撞。 */
const ROTATE_FRAMES = 12;
/** 上一次导航失败在这个毫秒窗口内，就换下一个方向试，不要原地重复同一个失败。 */
const FAIL_WINDOW_MS = 2000;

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

function sectorOf(sectors, dir) {
  if (dir === null || dir === undefined) return null;
  const key = String(dir).toUpperCase();
  for (const entry of listOf(sectors)) {
    if (!entry) continue;
    if (String(entry.dir || "").toUpperCase() === key) return entry;
  }
  return null;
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

/** 刚刚是不是刚被导航层驳回？那说明这条路走不通，换一个方向再试。 */
function recentNavFailure(raw) {
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  const reason = String(release.reason || "");
  if (!(reason.indexOf("nav") >= 0 || reason.indexOf("blocked") >= 0)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= FAIL_WINDOW_MS;
}

/** 撤离方位（COMPASS 字母）。同样的 raw 一定得到同样的答案。 */
export function direction(raw) {
  const state = (raw || {}).state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const sectors = listOf(((raw || {}).sectors || {}).sectors);
  const votes = lib.awayVotes(origin, hostilesOf(raw));
  const ranked = ranking(raw);

  let chosen = null;
  if (ranked.length > 0) chosen = ranked[0].dir;

  // 背离僵尸的方向只要不比最优差太多就用它——那才是真正的「往后跑」。
  if (votes.length > 0) {
    const awayDir = votes[0].dir;
    const awayRow = ranked.find((row) => row.dir === String(awayDir).toUpperCase());
    const bestScore = ranked.length > 0 ? ranked[0].score : -Infinity;
    if (awayRow && awayRow.score >= bestScore - 0.5) chosen = awayRow.dir;
  }

  // 刚被驳回：换排行里的下一个，别原地重复同一个失败。
  if (recentNavFailure(raw) && ranked.length > 1) {
    const index = ranked.findIndex((row) => row.dir === chosen);
    chosen = ranked[(index + 1) % ranked.length].dir;
  }

  // 被墙角/栅栏顶住：所有扇区都不足 6 格净空时按帧轮换，绝不每帧朝同一个死角顶。
  const chosenRow = ranked.find((row) => row.dir === chosen);
  if (chosenRow && chosenRow.clear < TIGHT_CLEAR && votes.length > 1) {
    const span = Math.min(votes.length, 3);
    const index = Math.abs(Math.floor(frameOf(raw) / ROTATE_FRAMES)) % span;
    const rotated = String(votes[index].dir).toUpperCase();
    if (sectorOf(sectors, rotated) !== null) chosen = rotated;
  }

  if (chosen === null && votes.length > 0) chosen = String(votes[0].dir).toUpperCase();
  return chosen === null ? "N" : chosen;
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
  MIN_CLEAR: MIN_CLEAR
};
