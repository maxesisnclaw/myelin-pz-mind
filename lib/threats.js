/**
 * 「谁真的能碰到我」——全仓唯一一份判据。
 *
 * 事故：raw 里的 distance 是**直线距离**，墙外、窗外、隔壁房间的僵尸也会被算到身上。
 * 现场抓到的样本：distance 0.89~1.67，而同一个对象同时是
 *   sameBuilding=false、sameRoom=false、meleeReachable=false、visible=false、targetsPlayer=false。
 * guard 只看 distance < 1.2 就 interrupt，motion 只看 distance < 3.5 就撤退，
 * 于是人没有一个僵尸也每帧被"看不见的威胁"推着走（卧室 → 走廊 → 储藏间 → 浴室），
 * 正在跑的长动作被连续打断。
 *
 * 规则（三者取或）：
 *   1) meleeReachable === true —— 伸手就够得到。
 *   2) sameBuilding === true 且 sameRoom === true —— 同一间房里，躲不掉。
 *   3) targetsPlayer === true —— 它已经锁定我了，墙不墙的先按威胁算。
 * 其余一律是隔墙/隔窗的直线距离，只做提示，不抢身体。
 *
 * 第二次事故（这次加的东西）：被两三只围住时，旧撤退方向是「把人往反方向推 6 格」，
 * 并且完全没看那个方向是不是墙/栅栏。现场：僵尸贴到 0.51m，西面 3 格就是矮栏，
 * 每帧只挪一点、反复被抓，健康从 100 掉到 3。所以这里补上：
 *   - escapePlan()：先按「多数僵尸从哪边压过来」投票，再核对扇区净空；
 *     投出来的方向被堵住就换净空最大的扇区，并且用 nav_goto 走一个远端落点。
 *   - 距离够了（默认 15 格）才收手，不再 4 米就停下来包扎。
 */

/** 一帧里最多考虑几只僵尸：远处的只是参考，越近的票越重。 */
const CONSIDER_LIMIT = 8;

/** 贴脸半径：同一空间里小于这个距离就必须跑。 */
const MELEE_RANGE = 1.2;

/** 逃生方向被当成「墙」的净空阈值。低于这个值说明往前几步就撞上了。 */
const BLOCKED_CLEAR = 6;

/** 净空至少这么大才算「明确开阔」，可以优先于票数直接选它。 */
const OPEN_CLEAR = 14;

/** 默认要跑出的距离（格）。旧值 6 格不够：尸群推进比人跑得快时等于原地踏步。 */
const ESCAPE_DISTANCE = 16;

/** 找落点时在目标距离上打几个候选点（近一点的先试）。 */
const GOAL_FRACTIONS = [1, 0.85, 0.7, 0.5];

function distanceOf(zombie) {
  const distance = Number(zombie && zombie.distance);
  return Number.isFinite(distance) ? distance : Infinity;
}

function listOf(zombies) {
  return Array.isArray(zombies) ? zombies : [];
}

/** 这只僵尸算不算真实威胁。 */
export function isHostile(zombie) {
  if (!zombie) return false;
  if (zombie.targetsPlayer === true) return true;
  if (zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

export function hostileOf(zombies) {
  return listOf(zombies).filter(isHostile);
}

/** 隔墙/隔窗的那些，只用来给提示。 */
export function blockedOf(zombies) {
  return listOf(zombies).filter((zombie) => !isHostile(zombie));
}

/** 真实威胁里最近的一只。没有威胁时 distance = Infinity、zombie = null。 */
export function realNearest(zombies) {
  let zombie = null;
  let distance = Infinity;
  for (const candidate of hostileOf(zombies)) {
    const value = distanceOf(candidate);
    if (value < distance) {
      zombie = candidate;
      distance = value;
    }
  }
  return { zombie: zombie, distance: distance };
}

/** 隔墙僵尸里最近的那只的直线距离；一只都没有时返回 Infinity。 */
export function blockedNearest(zombies) {
  let distance = Infinity;
  for (const zombie of blockedOf(zombies)) {
    const value = distanceOf(zombie);
    if (value < distance) distance = value;
  }
  return distance;
}

/** 有没有僵尸真的贴着身子（够得到，或者同一空间里 1.2 格内）。 */
export function touching(zombies) {
  for (const zombie of hostileOf(zombies)) {
    if (zombie.meleeReachable === true) return true;
    if (distanceOf(zombie) < MELEE_RANGE) return true;
  }
  return false;
}

/**
 * 撤离方位：只躲真实威胁，隔墙的不参与计算（否则会被墙外僵尸往墙里推）。
 * 一只真实威胁都没有时返回 null——没有威胁就不该有撤退动作。
 * 注意：这里是「大致背向」，真正逃命请用 escapePlan()，它会核对墙壁和栅栏。
 */
export function retreatDirection(origin, zombies, fallback) {
  const hostile = hostileOf(zombies);
  if (hostile.length === 0) return null;
  const point = {
    x: Number(origin && origin.x) || 0,
    y: Number(origin && origin.y) || 0
  };
  return lib.awayFrom(point, hostile, fallback || "N");
}

/** 按距离从近到远排好、只留真实威胁，最多 CONSIDER_LIMIT 只。 */
export function nearestHostiles(zombies, limit) {
  const cap = Number.isFinite(Number(limit)) ? Number(limit) : CONSIDER_LIMIT;
  return hostileOf(zombies)
    .slice()
    .sort((left, right) => distanceOf(left) - distanceOf(right))
    .slice(0, cap);
}

/**
 * 一次完整的逃生计划。输入是本帧的 raw（读 state 和 sectors），返回：
 *   { dist, withZombies, nearest, dir, chosenBy, votes, corridor: null | {dir, clear} }
 *   - dir：真正要跑的方位；corridor 非空时表示「先沿这个扇区跑出去」。
 *   - chosenBy：vote（多数投票）/ squeeze（投票方向被堵，改走最空扇区）/ open（不挤，直接走最空扇区）。
 * 一只真实威胁都没有时返回 null。
 */
export function escapePlan(raw, options) {
  const opts = options || {};
  const root = raw || {};
  const state = root.state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const zombies = nearestHostiles(state.nearestZombies);
  if (zombies.length === 0) return null;

  const sectors = lib.asList(((root.sectors || {}).sectors));
  const mode = opts.mode === "sector" ? "sector" : "vote";
  const crowdRadius = Number.isFinite(Number(opts.crowdRadius)) ? Number(opts.crowdRadius) : 4;
  const distance = Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : ESCAPE_DISTANCE;

  // 1) 多数投票：谁从哪边压过来，就背向那一边。
  const votes = lib.awayVotes(origin, zombies);
  const voteDir = votes.length > 0 ? votes[0].dir : "N";
  const voteWeight = votes.length > 0 ? votes[0].weight : 0;
  const withZombies = zombies.filter((zombie) => distanceOf(zombie) <= crowdRadius);
  const squeeze = mode === "sector" || withZombies.length >= 2;

  // 2) 票数太分散（等于被四面八方围住）或投票方向本身就撞墙 → 改看净空。
  const openest = lib.openestSector(sectors, { minClear: BLOCKED_CLEAR });
  const votedClear = lib.clearDistanceOf(sectors, voteDir);
  const voteBlocked = votedClear !== null && votedClear < BLOCKED_CLEAR;
  const scattered = votes.length >= 2 && votes[1].weight <= voteWeight * 1.06;
  const voteWeak = votedClear === null && openest !== null;

  let dir = voteDir;
  let chosenBy = "vote";
  if (openest && (voteBlocked || scattered || voteWeak || squeeze)) {
    const openClear = Number(openest.clearDist);
    // 最空的扇区确实比投票方向开阔时才改道；否则不为了「空」而跑进僵尸堆。
    if (voteBlocked || scattered || voteWeak || openClear > 5) {
      dir = String(openest.dir || voteDir).toUpperCase();
      chosenBy = squeeze ? "squeeze" : "open";
    }
  }

  // 3) nav_goto 的落点必须落在同一个扇区里，否则会被墙吃掉、导航直接失败。
  const corridor = sectors.length === 0 ? null : { dir: dir, clear: lib.clearDistanceOf(sectors, dir) };
  return {
    dist: distance,
    withZombies: withZombies.length,
    nearest: zombies.length > 0 ? distanceOf(zombies[0]) : Infinity,
    dir: dir,
    chosenBy: chosenBy,
    votes: votes,
    corridor: corridor
  };
}

/**
 * 逃跑落点。走廊够长就顺着跑满 `dist` 格；只有短走廊时贴着尽头减速停住，
 * 不会因为一次走不到 16 格就直接放弃（nav_goto 超距离会报 nav_failed）。
 */
export function escapeGoal(state, plan) {
  const origin = { x: Number(state && state.x) || 0, y: Number(state && state.y) || 0 };
  const unit = lib.unitVector(plan && plan.dir);
  const wanted = Number(plan && plan.dist) > 0 ? Number(plan.dist) : ESCAPE_DISTANCE;
  const clear = plan && plan.corridor ? Number(plan.corridor.clear) : NaN;
  const usable = Number.isFinite(clear) ? Math.min(wanted, Math.max(1, clear - 1)) : wanted;
  for (const fraction of GOAL_FRACTIONS) {
    const reach = usable * fraction;
    if (reach < 1) continue;
    const x = Math.round(origin.x + unit.x * reach);
    const y = Math.round(origin.y + unit.y * reach);
    if (x !== Math.round(origin.x) || y !== Math.round(origin.y)) return { x: x, y: y };
  }
  return {
    x: Math.round(origin.x + unit.x * usable),
    y: Math.round(origin.y + unit.y * usable)
  };
}
