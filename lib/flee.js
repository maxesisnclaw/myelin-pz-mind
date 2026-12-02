/**
 * 撤离方案：guard / tactics / motion 共用同一份输出，全仓唯一一份。
 *
 * 事故（第 3 代，开场 1 分钟被咬死）：一只有西瓜刀的僵尸，温度从未离开 0.5m，
 * 从 09:13 一直贴到 09:22 —— 8 分钟。血从 100% 掉到 0，7 处流血，击杀 0。
 *
 * 根因不是「没跑」，而是**跑的意图每帧都在换**：
 *   guard   僵尸 < 1.2 就 nav_head dist 6 run:true；
 *   tactics 僵尸 < 6 就 nav_head dist 16 run:true，方向按向量平均；
 *   motion  僵尸 < 3.5 就 nav_head dist 4 run:false，方向按向量平均。
 * 求值顺序是 guard → tactics → motion，每个槽位都给出**参数不同**的动作，
 * 4Hz 每秒四次换四个不同的意图，等于每 250ms 把逃跑动作取消重来一次。
 * 位移永远被下一个意图打断，人就在原地被啃。
 *
 * 规矩：方向只由这一个函数算，步长固定 FLEE_DIST —— 三个槽位下发的意图字面相同，
 * 桥按「续租」处理，逃跑动作才能真正跑完一趟。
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

/** 固定逃跑步长：够远，一次跑到丢目标，绝不按每帧微调。 */
const FLEE_DIST = 22;
/** 贴脸半径。 */
const PINNED_RANGE = 1.5;
/** 最好的扇区净空低于这个值就算「被顶住了」，需要轮换。 */
const TIGHT_CLEAR = 6;
/** 每这么多帧换一次轮换候选（约 3 秒），避免一直朝同一个死角撞。 */
const ROTATE_FRAMES = 12;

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
 * 扇区打分：净空越大越好，里面有僵尸要重罚（-6/只，另有 -5 底罚）。
 * 「净空 20 格但里面站着 2 只」不该胜过「净空 8 格但一只也没有」。
 */
function scoreOf(entry) {
  if (!entry) return null;
  const clear = Number(entry.clearDist);
  if (!Number.isFinite(clear)) return null;
  const zombies = Number(entry.zombies) || 0;
  return { score: clear - 6 * zombies - (zombies > 0 ? 5 : 0), clear: clear };
}

function frameOf(raw) {
  const control = (raw || {}).control || {};
  const state = (raw || {}).state || {};
  const frame = Number(control.frame);
  if (Number.isFinite(frame)) return frame;
  const seq = Number(state.actionSeq);
  return Number.isFinite(seq) ? seq : 0;
}

/** 撤离方位（COMPASS 字母）。同样的 raw 一定得到同样的答案。 */
export function direction(raw) {
  const state = (raw || {}).state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const hostile = hostilesOf(raw);
  const sectors = listOf(((raw || {}).sectors || {}).sectors);
  const votes = lib.awayVotes(origin, hostile);

  let bestDir = null;
  let bestScore = -Infinity;
  let bestClear = -1;
  for (const entry of sectors) {
    const scored = scoreOf(entry);
    if (scored === null) continue;
    if (scored.score > bestScore || (scored.score === bestScore && scored.clear > bestClear)) {
      bestScore = scored.score;
      bestDir = entry.dir;
      bestClear = scored.clear;
    }
  }

  const awayDir = votes.length > 0 ? votes[0].dir : null;
  const awayScored = scoreOf(sectorOf(sectors, awayDir));
  let chosen = bestDir;
  // 背离僵尸的方向只要不比最优差太多，就用它——那才是真正的「往后跑」。
  if (awayDir !== null && awayScored !== null && awayScored.score >= bestScore - 0.5) {
    chosen = awayDir;
  }

  // 被墙角/栅栏顶住：最好的扇区也不到 6 格净空时，按帧数在投票候选里轮换，
  // 绝不每帧朝同一个死角原地顶。同一帧内所有槽位算出同一个答案。
  const chosenClear = scoreOf(sectorOf(sectors, chosen));
  if (chosenClear !== null && chosenClear.clear < TIGHT_CLEAR && votes.length > 1) {
    const span = Math.min(votes.length, 3);
    const index = Math.abs(Math.floor(frameOf(raw) / ROTATE_FRAMES)) % span;
    const rotated = votes[index].dir;
    if (sectorOf(sectors, rotated) !== null) chosen = rotated;
  }

  if (chosen === null) chosen = awayDir;
  return chosen === null ? "N" : chosen;
}

/** 方位字母 → nav_head 要的中文。 */
export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/**
 * 撤离方案。dist / run 固定，方向由 direction() 唯一决定 ——
 * 三个反射槽位拿到的 action 字面完全一致，重复下发只是续租。
 */
export function plan(raw) {
  const dir = direction(raw);
  return {
    dir: dirText(dir),
    compass: dir,
    dist: FLEE_DIST,
    run: true
  };
}

/** 直接可用的 nav_head 参数。 */
export function action(raw) {
  const planValue = plan(raw);
  return { name: "nav_head", params: { dir: planValue.dir, dist: planValue.dist, run: planValue.run } };
}

export const CONSTANTS = {
  FLEE_DIST: FLEE_DIST,
  PINNED_RANGE: PINNED_RANGE,
  TIGHT_CLEAR: TIGHT_CLEAR
};
