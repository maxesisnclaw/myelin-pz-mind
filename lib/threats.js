const ALL_DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

export function activeThreats(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];

  const reachable = [];
  let walledCount = 0;

  for (const zombie of list) {
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;

    // Indoors: a zombie in another building and neither visible nor melee-reachable is walled off.
    if (!outside) {
      const sameBld = zombie.sameBuilding === true || zombie.sameRoom === true;
      const seen = zombie.visible === true || zombie.meleeReachable === true;
      if (!sameBld && !seen && dist > 1.2) {
        walledCount += 1;
        continue;
      }
    }
    reachable.push({
      id: zombie.id,
      dist,
      x: Number(zombie.x) || 0,
      y: Number(zombie.y) || 0,
      knockedDown: zombie.knockedDown === true || zombie.prone === true,
      targetsPlayer: zombie.targetsPlayer === true,
      visible: zombie.visible === true,
      meleeReachable: zombie.meleeReachable === true,
      sameBuilding: zombie.sameBuilding === true,
    });
  }

  reachable.sort((left, right) => left.dist - right.dist);
  const standing = reachable.filter((entry) => !entry.knockedDown);
  const chasing = standing.filter((entry) => entry.targetsPlayer);

  return {
    list: reachable,
    standing,
    chasing,
    walledCount,
    nearest: reachable.length > 0 ? reachable[0] : null,
    nearestStanding: standing.length > 0 ? standing[0] : null,
    nearestDist: reachable.length > 0 ? reachable[0].dist : Infinity,
    nearestStandingDist: standing.length > 0 ? standing[0].dist : Infinity,
    standingWithin: (radius) => standing.filter((entry) => entry.dist <= radius).length,
    chasingWithin: (radius) => chasing.filter((entry) => entry.dist <= radius).length,
  };
}

export function isIndoorSafe(raw) {
  const state = (raw && raw.state) || {};
  if (state.isOutside !== false) return false;
  const threats = activeThreats(raw);
  return threats.nearestDist > 10;
}

// ── 「够不着又不来」的僵尸口袋 ───────────────────────────────────────────────
// 第 65 代实测（黑匣子）：角色在小学门厅搜柜子，僵尸 3987 停在 1.72m，
// targetsPlayer:false、visible:false、sameBuilding:true。guard 每个 250ms 快照都看到
// 「2.2m 内有站立僵尸」，于是每轮下发一次 clear_pocket；可管钳 weaponReach 只有 1.1，
// cerebellum 够不到，也不会去打一个不主动上前的目标（control.combat = stance clear_pocket /
// phase 0 idle / targetId -1 / swings 0），姿态在原地空转；而每次下发都是一次 interrupt，
// 正在跑的 loot_building 被连续打断 3 次，柜子永远搜不完。
//
// 判据的两个方向都必须写对：
//   - 距离 > reach + REACH_SLACK 且 targetsPlayer !== true  =>  既走不进打击范围，也没有靠近的
//     意愿。它不会自己送上门，清不掉也不必撤；对一个必然 0 挥砍的目标下发姿态只会打断技能，
//     此时唯一正确的动作是把方向盘还给正在跑的那个技能。
//   - targetsPlayer === true  =>  它会自己走进 reach，届时正常开打。这一条优先级最高，
//     「够不着」的静默绝不能把正在冲过来的僵尸一起吞掉。
// REACH_SLACK 是给跨步/推搡留的余量：贴着 reach 边缘的目标多半「再迈半步就能打」，仍按能打处理。
export const REACH_SLACK = 0.25;

const DEFAULT_REACH = 1.0;
const POCKET_RADIUS = 3.0;

// 手上这把现在真能打到多远：优先用 cerebellum 报的 control.combat.weaponReach，
// 其次 state.meleeReach，再退回武器自身的 maxRange，最后保守取 1.0。
export function meleeReachOf(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const combat = (safeRaw.control && safeRaw.control.combat) || {};
  const state = safeRaw.state || {};
  const direct = [combat.weaponReach, state.meleeReach];
  for (let i = 0; i < direct.length; i += 1) {
    const value = Number(direct[i]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const range = weapon && weapon.weapon ? Number(weapon.weapon.maxRange) : NaN;
  if (Number.isFinite(range) && range > 0) return range;
  return DEFAULT_REACH;
}

function distanceOf(zombie) {
  if (!zombie || typeof zombie !== "object") return NaN;
  return Number(zombie.dist !== undefined ? zombie.dist : zombie.distance);
}

function baseReach(reach) {
  const value = Number(reach);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_REACH;
}

// 这只僵尸值不值得为它开打：追人的一定会走进 reach；够不着又不追的不值得。
// 距离未知时按「能打」处理——宁可多防一手，也不要因为缺字段把真威胁静默掉。
export function isEngageableTarget(zombie, reach) {
  if (!zombie || typeof zombie !== "object") return false;
  if (zombie.targetsPlayer === true) return true;
  const dist = distanceOf(zombie);
  if (!Number.isFinite(dist)) return true;
  return dist <= baseReach(reach) + REACH_SLACK;
}

// 整片口袋是不是「够不着又不来」：radius 内的站立僵尸全都够不着且不追人（且确实存在）。
// 只要混进一只会走进 reach 的，phantom 就是 false，调用方照旧按战斗/撤退逻辑处理。
export function pocketUnreachable(threats, reach, radius) {
  const limit = Number.isFinite(Number(radius)) && Number(radius) > 0 ? Number(radius) : POCKET_RADIUS;
  const weaponReach = baseReach(reach);
  const standing = threats && Array.isArray(threats.standing) ? threats.standing : [];

  let count = 0;
  let passive = 0;
  let nearestId = null;
  let nearestDist = Infinity;

  for (let i = 0; i < standing.length; i += 1) {
    const zombie = standing[i];
    if (!zombie || typeof zombie !== "object") continue;
    const dist = distanceOf(zombie);
    if (!Number.isFinite(dist) || dist > limit) continue;
    count += 1;
    if (dist < nearestDist) {
      nearestDist = dist;
      nearestId = zombie.id === undefined ? null : zombie.id;
    }
    if (!isEngageableTarget(zombie, weaponReach)) passive += 1;
  }

  return {
    phantom: count > 0 && passive === count,
    count,
    passive,
    nearestId,
    nearestDist,
    reach: weaponReach,
    radius: limit,
  };
}

export function sectorMap(raw) {
  const map = {};
  const list = Array.isArray(raw && raw.sectors && raw.sectors.sectors) ? raw.sectors.sectors : [];
  for (const item of list) {
    if (item && typeof item.dir === "string") map[item.dir.toUpperCase()] = item;
  }
  return map;
}

function threatCentroidDir(raw, threats) {
  const state = (raw && raw.state) || {};
  const px = Number(state.x) || 0;
  const py = Number(state.y) || 0;
  let sumX = 0;
  let sumY = 0;
  let weightTotal = 0;
  for (let i = 0; i < threats.list.length && i < 8; i += 1) {
    const z = threats.list[i];
    if (z.dist > 18) break;
    const weight = 1 / Math.max(0.5, z.dist);
    sumX += (z.x - px) * weight;
    sumY += (z.y - py) * weight;
    weightTotal += weight;
  }
  if (weightTotal <= 0) return { dx: 0, dy: 0 };
  const len = Math.hypot(sumX, sumY);
  return len > 0.001 ? { dx: -sumX / len, dy: -sumY / len } : { dx: 0, dy: 0 };
}

export function pickEscapeDir(raw, preferDir) {
  const sectors = sectorMap(raw);
  const threats = activeThreats(raw);
  const away = threatCentroidDir(raw, threats);
  const prefVec = preferDir ? lib.dirVector(preferDir) : { dx: 0, dy: 0 };

  let bestDir = "N";
  let bestScore = -1e9;

  for (const dir of ALL_DIRS) {
    const sec = sectors[dir];
    const clear = sec ? Math.min(20, Number(sec.clearDist) || 0) : 10;
    const zombies = sec ? Number(sec.zombies) || 0 : 0;
    const nearZ = sec && typeof sec.nearestZombie === "number" ? sec.nearestZombie : 25;
    const blockedWall = sec && sec.blockedBy === "solid" && clear < 5;
    const vec = lib.dirVector(dir);

    const awayDot = vec.dx * away.dx + vec.dy * away.dy;
    const prefDot = vec.dx * prefVec.dx + vec.dy * prefVec.dy;

    let score = clear * 2.2 - zombies * 18 - (blockedWall ? 35 : 0);
    if (nearZ < 10) score -= (10 - nearZ) * 4;
    score += awayDot * 14 + prefDot * 6;

    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
}

export function pickTravelDir(raw, targetX, targetY) {
  const pos = lib.playerPos(raw);
  const baseDir = lib.dirBetween(pos.x, pos.y, targetX, targetY);
  const sectors = sectorMap(raw);
  const offsets = [0, 1, -1, 2, -2, 3, -3, 4];

  let bestDir = baseDir;
  let bestScore = -1e9;

  for (const offset of offsets) {
    const dir = lib.turnDir(baseDir, offset);
    const sec = sectors[dir];
    const clear = sec ? Math.min(20, Number(sec.clearDist) || 0) : 16;
    const zombies = sec ? Number(sec.zombies) || 0 : 0;
    const nearZ = sec && typeof sec.nearestZombie === "number" ? sec.nearestZombie : 25;
    const wallSoon = sec && sec.blockedBy === "solid" && clear < 4;

    const alignBonus = (4 - Math.abs(offset)) * 9;
    let score = alignBonus + Math.min(clear, 16) * 1.4 - zombies * 16 - (wallSoon ? 30 : 0);
    if (nearZ < 8) score -= (8 - nearZ) * 5;

    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
}
