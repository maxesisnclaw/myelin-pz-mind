/**
 * lib/flee.js —— 撤离方向与撤离动作的唯一口径（第 43 代重写）。
 *
 * ── 这一版要修的账（两次同款死因）──────────────────────────────
 * 第 41 代与第 43 代的最后几秒，遥测几乎一模一样：
 *   僵尸 0.4~0.7 米贴身、生命 55% 左右、煎锅在手，
 *   reflex/tactics 每帧下发 `nav_head {dir:..., dist:6~8, run:false}`
 *   （步行速度并不比僵尸快，退一步它跟一步，而且每次重发都把上一段位移清零），
 *   或者切进 `combat_stance(peel_retreat)` 之后身体在 0.5 米原地站了 5 秒，
 *   伤口 1 处 → 7 处（含 Neck），生命 55% → 8%，倒地。
 *   两次的站位都在消防局外墙拐角，撤离方向和墙平行、跑两步就顶住。
 *
 * 所以这一版只改两件事，每件都对应上面的死因：
 *   一、**贴脸就冲刺**：<= 2.2 米一律 run:true、距离 12 格。
 *       噪音会引尸，但被咬死更糟 —— 离开之后再交回上层慢走。
 *       2.2~5 米维持步行 8 格（这一段步行确实能拉开，且不引尸潮）。
 *   二、**方向看空地，不只背离僵尸**：优先读 raw.sectors 里
 *       「zombies 最少 + clearDist 最长」的那一扇；只有当所有扇区
 *       都堵得很死（没有一扇能走 6 格以上）时，才退回「背离僵尸」的
 *       老算法。这样不会再朝着另一堵墙跑。
 *
 * 纯读纯算，不碰身体、不读时钟：4Hz 里就是几次字段读取。
 */

const DIR_TEXT = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };

/** 8 向的分量：屏幕坐标 y 向南增大，所以 N 是 y-1。 */
const DIR_VEC = {
  N: { x: 0, y: -1 }, NE: { x: 1, y: -1 }, E: { x: 1, y: 0 }, SE: { x: 1, y: 1 },
  S: { x: 0, y: 1 }, SW: { x: -1, y: 1 }, W: { x: -1, y: 0 }, NW: { x: -1, y: -1 },
};

/** 冲刺线：进了这条线就别再考虑「慢慢退」。 */
const SPRINT_DIST = 2.2;
/** 冲刺跑多远：一口气拉到 12 格，别停在半路又被贴上。 */
const SPRINT_TILES = 12;
/** 慢退跑多远。 */
const WALK_TILES = 8;
/** 超过这个距离根本不叫「威胁」，不产生任何动作。 */
const FLEE_RANGE = 5;
/** 一扇扇区至少还能走这么多格，才值得信它，否则退回背离算法。 */
const MIN_USABLE_CLEAR = 6;

export function isHostile(zombie) {
  if (!zombie) return false;
  if (zombie.targetsPlayer === true || zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

export function hostilesOf(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies) ? raw.state.nearestZombies : [];
  return zombies.filter(isHostile);
}

export function nearestOf(raw) {
  let best = Infinity;
  for (const zombie of hostilesOf(raw)) {
    const dist = Number(zombie.distance);
    if (Number.isFinite(dist) && dist < best) best = dist;
  }
  return best;
}

export function shouldFlee(raw) {
  return nearestOf(raw) <= FLEE_RANGE;
}

export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/** sectors 段（可以是 raw.sectors.sectors，也可以直接是数组）；拿不到给空数组。 */
function sectorsOf(raw) {
  const sectors = raw && raw.sectors;
  if (Array.isArray(sectors)) return sectors;
  if (sectors && Array.isArray(sectors.sectors)) return sectors.sectors;
  return [];
}

/**
 * 撤离方向：先看哪一扇最空，其次才是「背离僵尸」。
 * 返回 8 向罗盘字母，一定是个合法方向。
 */
export function escapeDir(raw) {
  const sectors = sectorsOf(raw);
  let bestDir = "";
  let bestClear = -Infinity;
  let bestScore = -Infinity;
  for (const sector of sectors) {
    const dir = String((sector && sector.dir) || "").toUpperCase();
    if (!DIR_VEC[dir]) continue;
    const clear = Number(sector.clearDist);
    const zombies = Number(sector.zombies);
    const open = Number.isFinite(clear) ? Math.min(clear, 20) : 0;
    const crowd = Number.isFinite(zombies) ? zombies : 0;
    // 空地越长越好，僵尸越多越差；一只僵尸抵 8 格空地。
    const score = open - crowd * 8;
    if (score > bestScore || (score === bestScore && open > bestClear)) {
      bestScore = score;
      bestClear = open;
      bestDir = dir;
    }
  }
  if (bestDir !== "" && bestClear >= MIN_USABLE_CLEAR) return bestDir;
  return direction(raw);
}

/** 背离僵尸的老算法（所有扇区都堵死时兜底）。 */
export function direction(raw) {
  const state = (raw && raw.state) || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const hostiles = hostilesOf(raw);
  return lib.awayFrom(origin, hostiles, "N");
}

/** 贴脸冲刺脱离：run:true，一口气 12 格。 */
export function escape(raw) {
  return {
    name: "nav_head",
    params: {
      dir: escapeDir(raw),
      dist: SPRINT_TILES,
      run: true,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}

/** 中距离慢退：run:false，8 格，不引尸潮。 */
export function retreat(raw) {
  return {
    name: "nav_head",
    params: {
      dir: escapeDir(raw),
      dist: WALK_TILES,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}

/**
 * 兼容旧调用点的统一入口：<= 2.2 米冲刺，2.2~5 米慢退，之外不动作。
 */
export function action(raw) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest) || nearest > FLEE_RANGE) return null;
  return nearest <= SPRINT_DIST ? escape(raw) : retreat(raw);
}
