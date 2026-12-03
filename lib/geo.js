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

// ── 时钟：4Hz × 每代常驻，字符串解析必须只做一次 ─────────────────────────────
// 优先级：state.timeOfDay（已经是 0..24 的数字，直接可用，零解析）
//      → state.gameTime（"1993-07-09 21:02"，只在缺 timeOfDay 时才解析，
//        并用模块级缓存按 gameTime 字符串比较：分钟才变一次，等于一分钟内最多跑一次正则）。
const parsedClock = { text: "\u0000", hour: 12 };

function hourFromText(text) {
  if (text === parsedClock.text) return parsedClock.hour;
  const match = /(\d{1,2}):(\d{2})\s*$/.exec(text);
  const hour = match ? Number(match[1]) + Number(match[2]) / 60 : 12;
  parsedClock.text = text;
  parsedClock.hour = hour;
  return hour;
}

export function clockHour(raw) {
  const state = (raw && raw.state) || {};
  const tod = state.timeOfDay;
  if (typeof tod === "number" && Number.isFinite(tod)) return tod;
  const text = typeof state.gameTime === "string" ? state.gameTime : "";
  if (text === "") return 12;
  return hourFromText(text);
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

// ── 傍晚进屋：第 65/67 代最直接的死因，写成硬事实 ────────────────────────────
// 这两代都不是被打死的：16:19 才开始找房子，紧接着 peel_retreat 反复把身体抛出去 20 格，
// 18:30 天全黑时人还在开阔地，20:00 漂进荒野（最近建筑 187 格），整夜无处可睡，
// 最后是脱水 + 疲惫耗死在空地上。所以「太阳还亮着就该往建筑挪」不交给技能的记忆，写在这里。
//
// 15:30 之后 + 人在室外 = 傍晚冲刺（evening rush）。15:30 之前、或已经进屋，一律不介入，
// 绝不干扰白天的搜刮与远征。
const EVENING_RUSH_START = 15.5;  // 15:30 必须已经在往最近的建筑推进
const EVENING_WARN_HOUR = 16.5;   // 16:30 还没进门 = 严重预警
const EVENING_DARK_HOUR = 18.5;   // 18:30 天全黑，基本没有机会了

// "" = 不在冲刺时段；"rush" = 15:30~16:30；"warn" = 16:30~18:30；"dark" = 18:30 之后。
export function eveningRushPhase(raw) {
  const hour = clockHour(raw);
  if (hour >= EVENING_DARK_HOUR) return "dark";
  if (hour >= EVENING_WARN_HOUR) return "warn";
  if (hour >= EVENING_RUSH_START) return "rush";
  return "";
}

// 硬判定：过了 15:30 且人确实在室外 → true。字段缺失按「不知道」处理（返回 false），
// 因为「以为自己在室外」而在屋里朝墙撞是没有意义的动作。
export function isEveningRush(raw) {
  const state = (raw && raw.state) || {};
  if (state.isOutside !== true) return false;
  if (state.isAsleep === true) return false;
  if (state.playerDead === true) return false;
  return clockHour(raw) >= EVENING_RUSH_START;
}

// ── 选一个「朝建筑走」的方向 ───────────────────────────────────────────────
// 只读 leaders 之外最便宜的信息源：sectors（8 向、20 格内）。
// 判据按优先级叠分：
//   - blockedBy === "wall"（楼房外墙）比 "solid"（树/石头/矮栏）更值钱；
//   - 那个方向有 doorDist / indoorOutdoorToggleDist（门口、室内外交界）= 真的能进去，大幅加分；
//   - 墙越近越好（firstWallDist 小），因为「一直朝它挪」很快就会到；
//   - zombies 越多越不选，nearestZombie 太近直接大幅扣分（宁可绕一步也不要一头撞进尸群）。
// opts.exclude 用来禁掉「推了几次却卡住」的方向。找不到任何墙时返回 ""，由调用方退回地标方向。
const SHELTER_BLOCK_BONUS = { wall: 42, solid: 26 };

export function pickShelterDir(raw, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const excluded = asList(options.exclude);
  const list = asList(raw && raw.sectors && raw.sectors.sectors);

  let bestDir = "";
  let bestScore = -1e9;

  for (const sec of list) {
    if (!sec || typeof sec.dir !== "string") continue;
    const dir = sec.dir.toUpperCase();
    if (excluded.indexOf(dir) >= 0) continue;

    const blocked = String(sec.blockedBy || "").toLowerCase();
    const blockBonus = SHELTER_BLOCK_BONUS[blocked] !== undefined ? SHELTER_BLOCK_BONUS[blocked] : 0;
    const doorDist = Number(sec.doorDist);
    const toggleDist = Number(sec.indoorOutdoorToggleDist);
    const windowDist = Number(sec.windowDist);
    const hasDoor = Number.isFinite(doorDist) && doorDist > 0;
    const hasToggle = Number.isFinite(toggleDist) && toggleDist > 0;
    const hasWindow = Number.isFinite(windowDist) && windowDist > 0;
    // 这个方向既没墙也没门/交界，就不叫「靠建筑」，不参与。
    if (blockBonus <= 0 && !hasDoor && !hasToggle) continue;

    const wallRaw = Number(sec.firstWallDist);
    const wallDist = Number.isFinite(wallRaw) ? wallRaw : Math.min(20, numOf(sec.clearDist, 20));
    const zombies = Math.max(0, numOf(sec.zombies, 0));
    const nearestZ = Number(sec.nearestZombie);
    const hasNearest = Number.isFinite(nearestZ);

    let score = blockBonus;
    if (hasDoor) score += 30 - Math.min(24, doorDist * 2);       // 有门：最理想，越近越好
    if (hasToggle) score += 16 - Math.min(12, toggleDist);       // 室内外交界（门厅/台阶）
    if (hasWindow) score += 6;                                    // 可翻窗是次优入口
    score -= Math.max(0, Math.min(20, wallDist)) * 0.9;           // 墙越近越好
    score -= Math.min(30, zombies) * 10;                          // 那个方向僵尸少才走
    if (hasNearest && nearestZ < 8) score -= (8 - nearestZ) * 4;  // 最近那只太近就避开

    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
}

// 荒野兜底：20 格内一堵墙都没有（sectors 全是 none）时，朝最近的地标推。
// 地标都是建筑（学校/超市/警局/消防局/诊所/教堂/废车场），方向可信，距离靠技能去走完。
export function nearestLandmarkDir(raw, kinds) {
  const marks = asList(raw && raw.landmarks);
  if (marks.length === 0) return "";
  const want = asList(kinds).map((k) => String(k).toLowerCase());
  const pos = playerPos(raw);

  let best = null;
  let bestDist = Infinity;
  for (const mk of marks) {
    if (!mk || typeof mk !== "object") continue;
    if (want.length > 0) {
      const kind = String(mk.kind || "").toLowerCase();
      if (want.indexOf(kind) < 0) continue;
    }
    const dist = numOf(mk.distance, dist2d(pos.x, pos.y, numOf(mk.x, pos.x), numOf(mk.y, pos.y)));
    if (dist < bestDist) {
      bestDist = dist;
      best = mk;
    }
  }
  if (!best) return "";
  return dirBetween(pos.x, pos.y, numOf(best.x, pos.x), numOf(best.y, pos.y));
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
