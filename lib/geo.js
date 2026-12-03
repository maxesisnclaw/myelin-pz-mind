const COMPASS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];
const COMPASS_VEC = {
  E: { dx: 1, dy: 0 }, SE: { dx: 0.707, dy: 0.707 }, S: { dx: 0, dy: 1 }, SW: { dx: -0.707, dy: 0.707 },
  W: { dx: -1, dy: 0 }, NW: { dx: -0.707, dy: -0.707 }, N: { dx: 0, dy: -1 }, NE: { dx: 0.707, dy: -0.707 },
};
const parsedClock = { text: "\u0000", hour: 12 };

export function asList(value) {
  return Array.isArray(value) ? value : [];
}

export function numOf(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function clampPct(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : 0;
}

export function toPct(value, fallbackPct) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return clampPct(fallbackPct);
  return clampPct(Math.abs(parsed) <= 1 ? parsed * 100 : parsed);
}

export function vitalsPct(raw) {
  const state = (raw && raw.state) || {};
  const body = Number(state.bodyHealth);
  const ratio = Number(state.health);
  let healthPct = Number.isFinite(ratio) ? toPct(ratio, 100) : 100;
  if (Number.isFinite(body)) {
    const bothRatio = Math.abs(body) <= 1 && Number.isFinite(ratio) && Math.abs(body - ratio) < 0.01;
    healthPct = clampPct(bothRatio ? body * 100 : body);
  }
  return {
    healthPct,
    endurancePct: toPct(state.endurance, 100),
    fatiguePct: toPct(state.fatigue, 0),
    hungerPct: toPct(state.hunger, 0),
    thirstPct: toPct(state.thirst, 0),
    painPct: toPct(state.pain, 0),
  };
}

export function dist2d(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

export function dirBetween(fromX, fromY, toX, toY) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (Math.hypot(dx, dy) < 0.001) return "N";
  return COMPASS[((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8];
}

export function dirVector(dir) {
  return COMPASS_VEC[String(dir || "").toUpperCase()] || { dx: 0, dy: 0 };
}

export function turnDir(dir, steps) {
  const base = COMPASS.indexOf(String(dir || "").toUpperCase());
  return base < 0 ? "N" : COMPASS[(((base + steps) % 8) + 8) % 8];
}

export function clockHour(raw) {
  const state = (raw && raw.state) || {};
  if (typeof state.timeOfDay === "number" && Number.isFinite(state.timeOfDay)) return state.timeOfDay;
  const text = typeof state.gameTime === "string" ? state.gameTime : "";
  if (text === "") return 12;
  if (text === parsedClock.text) return parsedClock.hour;
  const match = /(\d{1,2}):(\d{2})\s*$/.exec(text);
  parsedClock.text = text;
  parsedClock.hour = match ? Number(match[1]) + Number(match[2]) / 60 : 12;
  return parsedClock.hour;
}

export function isEveningHour(raw) {
  const hour = clockHour(raw);
  return hour >= 18 || hour < 6;
}

export function isPlayerAsleep(raw) {
  return Boolean(raw && raw.state && raw.state.isAsleep === true);
}

export function buildingRoomsOf(raw) {
  const rooms = asList(raw && raw.state && raw.state.buildingRooms);
  const out = [];
  for (let i = 0; i < rooms.length && i < 32; i += 1) {
    const name = typeof rooms[i] === "string" ? rooms[i].trim() : "";
    if (name !== "" && out.indexOf(name) < 0) out.push(name);
  }
  return out;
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
    buildingRooms: buildingRoomsOf(raw),
  };
}

export function woundSummary(raw) {
  const injuries = asList(raw && raw.state && raw.state.injuries);
  let unbandaged = 0;
  let bleeding = 0;
  let dirty = 0;
  let glass = 0;
  let bitten = 0;
  for (const item of injuries) {
    if (!item || typeof item !== "object") continue;
    const isBleeding = item.bleeding === true || numOf(item.bleedingTime, 0) > 0;
    const isDeep = item.deepWounded === true || numOf(item.deepWoundTime, 0) > 0;
    const isCut = item.scratched === true || item.cut === true || item.burnt === true;
    const isBandaged = item.bandaged === true;
    if ((isBleeding || item.bitten === true || isDeep || isCut) && !isBandaged) unbandaged += 1;
    if (isBleeding && !isBandaged) bleeding += 1;
    if (isBandaged && (item.bandageDirty === true || numOf(item.bandageLife, 1) <= 0)) dirty += 1;
    if (item.haveGlass === true) glass += 1;
    if (item.bitten === true) bitten += 1;
  }
  return { unbandaged, bleeding, dirty, glass, bitten, total: injuries.length };
}
