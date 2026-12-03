/**
 * Lightweight retreat helper. Walking outpaces normal zombies quietly;
 * only sprint when a zombie is within arm's reach to avoid pulling the whole street.
 */
const DIR_TEXT = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };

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
  return nearestOf(raw) <= 5;
}

export function direction(raw) {
  const state = (raw && raw.state) || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const hostiles = hostilesOf(raw);
  return lib.awayFrom(origin, hostiles, "N");
}

export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

export function action(raw) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest) || nearest > 5) return null;
  const urgent = nearest < 1.6;
  return {
    name: "nav_head",
    params: {
      dir: direction(raw),
      dist: urgent ? 6 : 8,
      run: urgent,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}
