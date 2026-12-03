const COMPASS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];
const COMPASS_VEC = {
  E: { dx: 1, dy: 0 },
  SE: { dx: 0.707, dy: 0.707 },
  S: { dx: 0, dy: 1 },
  SW: { dx: -0.707, dy: 0.707 },
  W: { dx: -1, dy: 0 },
  NW: { dx: -0.707, dy: -0.707 },
  N: { dx: 0, dy: -1 },
  NE: { dx: 0.707, dy: -0.707 },
};

export function asList(value) {
  return Array.isArray(value) ? value : [];
}

export function numOf(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function dist2d(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

export function dirBetween(fromX, fromY, toX, toY) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (Math.hypot(dx, dy) < 0.001) return "N";
  const angle = Math.atan2(dy, dx);
  const index = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
  return COMPASS[index];
}

export function dirVector(dir) {
  return COMPASS_VEC[dir] || { dx: 0, dy: 0 };
}

export function turnDir(dir, steps) {
  const base = COMPASS.indexOf(dir);
  if (base < 0) return "N";
  return COMPASS[(((base + steps) % 8) + 8) % 8];
}

export function oppositeDir(dir) {
  return turnDir(dir, 4);
}

export function clockHour(raw) {
  const state = (raw && raw.state) || {};
  if (typeof state.timeOfDay === "number" && Number.isFinite(state.timeOfDay)) {
    return state.timeOfDay;
  }
  const text = typeof state.gameTime === "string" ? state.gameTime : "";
  const match = /(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (match) return Number(match[1]) + Number(match[2]) / 60;
  return 12;
}

export function isEveningHour(raw) {
  const hour = clockHour(raw);
  return hour >= 18.5 || hour < 6;
}

export function isNightHour(raw) {
  const hour = clockHour(raw);
  return hour >= 20 || hour < 6;
}

export function isPlayerAsleep(raw) {
  return Boolean(raw && raw.state && raw.state.isAsleep === true);
}

export function playerPos(raw) {
  const state = (raw && raw.state) || {};
  return {
    x: numOf(state.x, 0),
    y: numOf(state.y, 0),
    z: Math.round(numOf(state.z, 0)),
    isOutside: state.isOutside !== false,
    roomName: typeof state.roomName === "string" ? state.roomName.trim() : "",
    buildingId: state.buildingId === undefined ? null : state.buildingId,
    buildingDefId: state.buildingDefId === undefined ? null : state.buildingDefId,
  };
}

export function woundSummary(raw) {
  const injuries = asList(raw && raw.state && raw.state.injuries);
  let unbandaged = 0;
  let bleeding = 0;
  let dirty = 0;
  let glass = 0;
  let bitten = 0;
  let deep = 0;
  const parts = [];
  for (const item of injuries) {
    if (!item || typeof item !== "object") continue;
    const isBleeding = item.bleeding === true || numOf(item.bleedingTime, 0) > 0;
    const isBitten = item.bitten === true;
    const isDeep = item.deepWounded === true || numOf(item.deepWoundTime, 0) > 0;
    const isScratched = item.scratched === true || item.cut === true || item.burnt === true;
    const isBandaged = item.bandaged === true;
    const isDirty = isBandaged && (item.bandageDirty === true || numOf(item.bandageLife, 1) <= 0);
    const hasGlass = item.haveGlass === true;
    const needsCover = isBleeding || isBitten || isDeep || isScratched;
    if (needsCover && !isBandaged) unbandaged += 1;
    if (isBleeding && !isBandaged) bleeding += 1;
    if (isDirty) dirty += 1;
    if (hasGlass) glass += 1;
    if (isBitten) bitten += 1;
    if (isDeep) deep += 1;
    if (needsCover || isDirty || hasGlass) parts.push(String(item.part || "unknown"));
  }
  return { unbandaged, bleeding, dirty, glass, bitten, deep, total: injuries.length, parts };
}
