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
