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

// ── 探路目标：0 容器的地标不配当路标（第 72 代实测）──────────────────────────
// 引擎事实（knowledge/engine_facts.md 第 2 条）：废车场默认 0 容器 —— 桥不扫车厢，空手勿去。
// 第 72 代现场：从 (2159,6113) 出发，最近的 5 个地标全是 kind=junkyard「废车场/汽修」，
// nearestLandmarkDir 把它们当成「建筑方向」，search_area 的探路一路朝东南推，
// 而同一帧 sectors.SE 是 zombies=10 / nearestZombie=6.76 的尸群扇区。
// 结果人被 peel 甩来甩去，一栋楼都没进 —— 空手走进 11 只僵尸的废车场是最坏的终点。
// 地标列表本身按 kind 各自保留最近一个，所以城区边缘整片废车场会把民居/学校/超市
// 全挤出最近的 12 个名字；这不是偶然，必须在这里硬剔除。
const NO_LOOT_KINDS = ["junkyard"];
const NO_LOOT_NAME = /废车场|junkyard|wreck\s*(yard|cars?)?|scrapyard/i;

// 这个地标值不值得花力气走过去：有容器可搜的才算。
// 种类缺失/名字没见过时按「可用」处理（判死一个真能搜的地标，代价比多走一趟大）。
export function isExplorableLandmark(mark) {
  if (!mark || typeof mark !== "object") return false;
  const kind = String(mark.kind || "").toLowerCase();
  if (kind !== "" && NO_LOOT_KINDS.indexOf(kind) >= 0) return false;
  const name = typeof mark.name === "string" ? mark.name : "";
  if (name !== "" && NO_LOOT_NAME.test(name)) return false;
  return true;
}

// 最近的一个「有容器可搜」的地标对象；没有就返回 null。
// 技能要拿地标本身（坐标、名字）时用它，不要自己再抄一遍过滤逻辑。
export function nearestExplorableLandmark(raw, kinds, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const allowNoLoot = options.allowNoLoot === true;
  const marks = asList(raw && raw.landmarks);
  if (marks.length === 0) return null;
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
    if (!allowNoLoot && !isExplorableLandmark(mk)) continue;
    const dist = numOf(mk.distance, dist2d(pos.x, pos.y, numOf(mk.x, pos.x), numOf(mk.y, pos.y)));
    if (dist < bestDist) {
      bestDist = dist;
      best = mk;
    }
  }
  return best;
}

// 荒野兜底：20 格内一堵墙都没有（sectors 全是 none）时，朝最近的「可搜」地标推。
// 废车场（0 容器）已被排除，剩下的都是民居/城镇方向。
// kinds 传空数组 = 不限种类；传具体列表时也仍然跳过 0 容器种类（opts.allowNoLoot 可放行）。
export function nearestLandmarkDir(raw, kinds, opts) {
  const best = nearestExplorableLandmark(raw, kinds, opts);
  if (!best) return "";
  const pos = playerPos(raw);
  return dirBetween(pos.x, pos.y, numOf(best.x, pos.x), numOf(best.y, pos.y));
}

// ── 「最安静的那一边」：没有合格地标时的兜底方向 ─────────────────────────────
// 判据完全来自 sectors（8 向、20 格），优先级：
//   1) 那个方向的僵尸越少越好（zombies 权重最大，密度就是命）；
//   2) 最近那只僵尸越远越好（nearestZombie < 10 明显扣分）；
//   3) 「有墙可挡」加分：blockedBy 是 wall/solid 且 firstWallDist 不远 ——
//      转角或障碍后面视线一断，追着的僵尸就散了；但墙贴到 2 格以内反而没路可走，轻罚；
//   4) 可走余量（clearDist）小幅加分，别把身体顶进只差一步就撞死的死角。
// 找不到任何扇区数据时返回 ""（调用方再退回 pickEscapeDir）。
export function pickCalmDir(raw, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const excluded = asList(options.exclude).map((d) => String(d).toUpperCase());
  const list = asList(raw && raw.sectors && raw.sectors.sectors);

  let bestDir = "";
  let bestScore = -1e9;

  for (const sec of list) {
    if (!sec || typeof sec.dir !== "string") continue;
    const dir = sec.dir.toUpperCase();
    if (excluded.indexOf(dir) >= 0) continue;

    const zombies = Math.max(0, numOf(sec.zombies, 0));
    const nearestZ = Number(sec.nearestZombie);
    const blocked = String(sec.blockedBy || "").toLowerCase();
    const wallRaw = Number(sec.firstWallDist);
    const wallDist = Number.isFinite(wallRaw) ? wallRaw : Infinity;
    const clear = Math.min(20, Math.max(0, numOf(sec.clearDist, 20)));

    let score = 40 - Math.min(30, zombies) * 14;
    if (Number.isFinite(nearestZ)) score -= Math.max(0, 10 - nearestZ) * 5;

    if (blocked === "wall" || blocked === "solid") {
      const hide = Math.min(12, wallDist);
      score += 18 - hide * 0.8;                  // 墙/障碍越近越早能躲开视线
      if (wallDist < 2) score -= 10;             // 贴脸障碍 = 没路可走
    }
    score += Math.min(clear, 14) * 0.8;          // 挤得出去的余量

    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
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
