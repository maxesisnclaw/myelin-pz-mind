const ALL_DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const CONTACT_DIST = 1.2;

export function activeThreats(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const reachable = [];
  let walledCount = 0;
  let sameBuildingWalled = 0;
  let nearestSameBuildingWalledDist = Infinity;

  for (const zombie of list) {
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;

    const sameBuildingDanger = zombie.sameBuilding === true && (dist <= 4.5 || zombie.targetsPlayer === true);
    const open = zombie.sameRoom === true || zombie.meleeReachable === true || (zombie.visible === true && zombie.sameBuilding === true) || sameBuildingDanger;
    if (!outside && !open && dist > CONTACT_DIST) {
      walledCount += 1;
      if (zombie.sameBuilding === true) {
        sameBuildingWalled += 1;
        if (dist < nearestSameBuildingWalledDist) nearestSameBuildingWalledDist = dist;
      }
      continue;
    }
    reachable.push({
      id: zombie.id,
      dist,
      x: Number(zombie.x) || 0,
      y: Number(zombie.y) || 0,
      knockedDown: zombie.knockedDown === true || zombie.prone === true,
      targetsPlayer: zombie.targetsPlayer === true,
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
    sameBuildingWalled,
    nearestSameBuildingWalledDist,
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
  const threats = activeThreats(raw);
  return state.isOutside === false && threats.nearestDist > 10 && threats.sameBuildingWalled === 0;
}

export function outdoorNearCount(raw, radius, refX, refY) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const limit = Number.isFinite(Number(radius)) && Number(radius) > 0 ? Number(radius) : 6;
  const hasRef = Number.isFinite(Number(refX)) && Number.isFinite(Number(refY));
  let count = 0;

  for (const zombie of list) {
    if (!zombie || typeof zombie !== "object" || zombie.knockedDown === true || zombie.prone === true) continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    if (!outside && (zombie.sameRoom === true || zombie.sameBuilding === true)) continue;
    const dist = hasRef && Number.isFinite(Number(zombie.x)) && Number.isFinite(Number(zombie.y))
      ? Math.hypot(Number(zombie.x) - Number(refX), Number(zombie.y) - Number(refY))
      : Number(zombie.distance);
    if (Number.isFinite(dist) && dist <= limit) count += 1;
  }
  return count;
}

export function sectorMap(raw) {
  const map = {};
  const list = Array.isArray(raw && raw.sectors && raw.sectors.sectors) ? raw.sectors.sectors : [];
  for (const item of list) {
    if (item && typeof item.dir === "string") map[item.dir.toUpperCase()] = item;
  }
  return map;
}

export function pickEscapeDir(raw, preferDir) {
  const state = (raw && raw.state) || {};
  const px = Number(state.x) || 0;
  const py = Number(state.y) || 0;
  const sectors = sectorMap(raw);
  const threats = activeThreats(raw);
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < threats.list.length && i < 8; i += 1) {
    const zombie = threats.list[i];
    if (zombie.dist > 18) break;
    const weight = 1 / Math.max(0.5, zombie.dist);
    sumX += (zombie.x - px) * weight;
    sumY += (zombie.y - py) * weight;
  }
  const len = Math.hypot(sumX, sumY);
  const awayX = len > 0.001 ? -sumX / len : 0;
  const awayY = len > 0.001 ? -sumY / len : 0;
  const pref = preferDir ? lib.dirVector(preferDir) : { dx: 0, dy: 0 };

  let bestDir = "N";
  let bestScore = -1e9;
  for (const dir of ALL_DIRS) {
    const sec = sectors[dir];
    const clear = sec ? Math.min(20, Number(sec.clearDist) || 0) : 10;
    const zombies = sec ? Number(sec.zombies) || 0 : 0;
    const nearZ = sec && typeof sec.nearestZombie === "number" ? sec.nearestZombie : 25;
    const blocked = sec && (sec.blockedBy === "solid" || sec.blockedBy === "wall") && clear < 4;
    const vec = lib.dirVector(dir);
    let score = clear * 2.2 - zombies * 18 - (blocked ? 35 : 0) + (vec.dx * awayX + vec.dy * awayY) * 16 + (vec.dx * pref.dx + vec.dy * pref.dy) * 5;
    if (nearZ < 10) score -= (10 - nearZ) * 4;
    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
}
