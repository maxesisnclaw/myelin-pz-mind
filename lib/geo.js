/**
 * Pure helpers shared by every module in this repository.
 * Angles follow the game's plane: +x east, +y south, so atan2(dy, dx) = 0 points east.
 */

const COMPASS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];
const HALF = Math.sqrt(0.5);

/** 八个方位的单位向量，和 COMPASS 用同一套命名（N 是 y 减小）。 */
const COMPASS_UNIT = {
  E: { x: 1, y: 0 },
  SE: { x: HALF, y: HALF },
  S: { x: 0, y: 1 },
  SW: { x: -HALF, y: HALF },
  W: { x: -1, y: 0 },
  NW: { x: -HALF, y: -HALF },
  N: { x: 0, y: -1 },
  NE: { x: HALF, y: -HALF }
};

export function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

export function distanceBetween(origin, target) {
  return Math.hypot(target.x - origin.x, target.y - origin.y);
}

export function compassOf(dx, dy) {
  const step = Math.PI / 4;
  const index = ((Math.round(Math.atan2(dy, dx) / step) % 8) + 8) % 8;
  return COMPASS[index];
}

export function compassList() {
  return COMPASS.slice();
}

/** 方位词 → COMPASS 下标；认不出来的方向按正东算，绝不返回 NaN。 */
export function compassIndex(dir) {
  const index = COMPASS.indexOf(String(dir === undefined || dir === null ? "" : dir).toUpperCase());
  return index < 0 ? 0 : index;
}

export function compassAt(index) {
  const value = Number(index);
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return COMPASS[((safe % 8) + 8) % 8];
}

/** 从某个方位转 steps 个 45°（正数顺时针，也就是 compassOf 的角度增大方向）。 */
export function compassTurn(dir, steps) {
  return compassAt(compassIndex(dir) + (Number(steps) || 0));
}

export function unitVector(dir) {
  const key = String(dir === undefined || dir === null ? "" : dir).toUpperCase();
  return COMPASS_UNIT[key] || COMPASS_UNIT.N;
}

export function bearingBetween(origin, target) {
  return compassOf(target.x - origin.x, target.y - origin.y);
}

/**
 * 朝目标推进时该试的方位，按顺序排好：主方位 → 左右各 45° → 左右各 90° → 再往外。
 *
 * ── 为什么需要「一串方位」而不是「一个方位」──────────────
 * nav_head 收的是方位，不是落点，所以被挡住的永远是「那一格」而不是「那个方向」：
 * 正北那一步被墙吃掉时，正北偏东 45° 往往一步就走得动。
 * 同一现场实测 nav_goto 连发三次全 nav_failed，而 nav_head 每段都成功；
 * 于是「朝目标走」的正确做法是：一个方位推不动，就换下一个方位继续朝目标推，
 * 而不是回到同一个点上重试同一脚。
 *
 * 返回值永远是 8 个不重复的 COMPASS 字母，第一个就是直线方位。
 */
export function approachDirs(from, to) {
  const origin = { x: Number(from && from.x) || 0, y: Number(from && from.y) || 0 };
  const goal = { x: Number(to && to.x) || 0, y: Number(to && to.y) || 0 };
  const base = bearingBetween(origin, goal);
  const turns = [0, 1, -1, 2, -2, 3, -3, 4];
  const out = [];
  for (const turn of turns) {
    const dir = compassTurn(base, turn);
    if (out.indexOf(dir) < 0) out.push(dir);
  }
  return out;
}

export function nearestOf(points, origin) {
  let best = null;
  let bestDistance = Infinity;
  for (const point of points) {
    const distance = distanceBetween(origin, point);
    if (distance < bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }
  return best === null ? null : { point: best, distance: bestDistance };
}

/** Compass direction that walks away from the mass of the given points; `fallback` when they cancel out. */
export function awayFrom(origin, points, fallback) {
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    const deltaX = origin.x - point.x;
    const deltaY = origin.y - point.y;
    const length = Math.hypot(deltaX, deltaY);
    if (length === 0) continue;
    sumX += deltaX / length;
    sumY += deltaY / length;
  }
  if (Math.hypot(sumX, sumY) < 0.05) return fallback || "N";
  return compassOf(sumX, sumY);
}

/**
 * 逃跑方位投票：不是把几只僵尸的「背向」加起来求平均，而是一人一票数进八个扇区。
 *
 * 为什么不用平均：两只僵尸贴在东侧 0.5m 时，平均向量指西；可西面 3 格就是矮栏，
 * 平均法看不出「西边堵死」，结果每帧往栅栏里挪半步、被反复抓住。
 * 投票则会给出真正的「多数是从哪边压过来的」，再由上层核对那个扇区的净空。
 *
 * 权重 = 1 / max(距离, 0.5)：贴脸的僵尸说话最响，远处只是参考。
 * 返回按票数（weight）从高到低排好的数组，只含真的投过票的方位。
 */
export function awayVotes(origin, points, options) {
  const opts = options || {};
  const minimum = Number.isFinite(Number(opts.minWeight)) ? Number(opts.minWeight) : 0;
  const originX = Number(origin && origin.x) || 0;
  const originY = Number(origin && origin.y) || 0;
  const bins = {};
  for (const dir of COMPASS) {
    bins[dir] = { dir: dir, votes: 0, weight: 0, nearest: Infinity };
  }

  for (const point of asList(points)) {
    if (!point) continue;
    const deltaX = originX - (Number(point.x) || 0);
    const deltaY = originY - (Number(point.y) || 0);
    const length = Math.hypot(deltaX, deltaY);
    if (!(length > 0.0001)) continue;
    const bin = bins[compassOf(deltaX, deltaY)];
    bin.votes += 1;
    bin.weight += 1 / Math.max(length, 0.5);
    if (length < bin.nearest) bin.nearest = length;
  }

  const ranked = [];
  for (const dir of COMPASS) {
    const bin = bins[dir];
    if (bin.weight <= minimum) continue;
    ranked.push(bin);
  }
  ranked.sort((left, right) => {
    if (right.weight !== left.weight) return right.weight - left.weight;
    if (right.votes !== left.votes) return right.votes - left.votes;
    return left.nearest - right.nearest;
  });
  return ranked;
}

/** 某个方位上的净空（格）。没有那个扇区、或数值不合法时返回 null。 */
export function clearDistanceOf(sectors, dir) {
  const target = String(dir === undefined || dir === null ? "" : dir).toUpperCase();
  for (const entry of asList(sectors)) {
    if (!entry) continue;
    if (String(entry.dir === undefined || entry.dir === null ? "" : entry.dir).toUpperCase() !== target) continue;
    const clear = Number(entry.clearDist);
    return Number.isFinite(clear) ? clear : null;
  }
  return null;
}

/**
 * 净空最大的扇区：先比净空，再比里面的僵尸数（一样空就走人少那边）。
 * 被墙角或栅栏顶住时用来改道，`sectors` 就是 raw.sectors.sectors。
 */
export function openestSector(sectors, options) {
  const opts = options || {};
  const minimum = Number.isFinite(Number(opts.minClear)) ? Number(opts.minClear) : -Infinity;
  const scored = [];
  for (const entry of asList(sectors)) {
    if (!entry) continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear) || clear < minimum) continue;
    scored.push({
      entry: entry,
      clear: clear,
      zombies: Number(entry.zombies) || 0
    });
  }
  if (scored.length === 0) return null;
  scored.sort((left, right) => {
    if (right.clear !== left.clear) return right.clear - left.clear;
    return left.zombies - right.zombies;
  });
  return scored[0].entry;
}

export function isWithin(point, origin, limit) {
  return distanceBetween(origin, point) <= limit;
}

export function weightRatio(current, maximum) {
  if (!Number.isFinite(maximum) || maximum <= 0) return 0;
  return clamp(current / maximum, 0, 1);
}

/** Round a possibly missing numeric field; a non-number becomes 0 instead of NaN. */
export function roundNumber(value, digits) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  const factor = 10 ** (digits === undefined ? 1 : digits);
  return Math.round(number * factor) / factor;
}

export function asList(value) {
  return Array.isArray(value) ? value : [];
}
