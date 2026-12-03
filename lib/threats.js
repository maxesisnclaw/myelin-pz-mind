const ALL_DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// ── 「谁能真的伤到我」的过滤（这是本文件的第一道闸）────────────────────────────
// 血案：室内 office，state.nearestZombies 里最近一只 7.4m、meleeReachable:false、
// sameRoom:false、sameBuilding:false，可 guard 仍每隔几秒下发一次 clear_pocket
// （reason=guard_fight）把导航/搜楼打断。更早一代还有「僵尸 1.72m 但 meleeReachable:false
// → clear_pocket targetId=-1、swings 0，每轮重开姿态」的空转死循环。
//
// 根因是 distance 是直线格数，而墙不参与计算：
//   - 旧判据在室内只要 sameBuilding === true 就放行，于是「同栋楼隔壁房间、隔一道墙、看不见、
//     也打不到」的僵尸照样进入 standing，nearestStandingDist 被压到 2m 以内，guard 的
//     2.2m / 3.0m 触发线就永不松开，任何正在跑的技能都被反复夺权。
//   - 反过来，室外是开阔地：同层任何距离的僵尸都必须算（夜里、背对着看不见 ≠ 打不到），
//     千万不能拿 visible 去过滤室外，否则赶路时会漏掉从侧后方贴上来的。
//
// 所以过滤只针对室内，判据按 nearestZombies 自带的字段写，三选一即可放行：
//   sameRoom        —— 同一个房间，中间没墙；
//   meleeReachable  —— 引擎说够得着，这已经是能伤到人的最强证据；
//   visible && sameBuilding —— 同层同栋且视线通畅（门厅、门口、走廊），中间没有墙。
// 另外留一条兜底：CONTACT_DIST 以内的贴脸僵尸无论如何都保留——它已经在伸手可及的距离里，
// 几何字段缺失或误报时宁可多防一手，也不要因为过滤掉而挨咬。
const CONTACT_DIST = 1.2;

const DEFAULT_REACH = 1.0;
const POCKET_RADIUS = 3.0;

export function activeThreats(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const reach = meleeReachOf(raw);
  const strikeBand = baseReach(reach) + REACH_SLACK;

  const reachable = [];
  let walledCount = 0;
  let screenedCount = 0;

  for (const zombie of list) {
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) {
      // 不同楼层（楼上/楼下）永远是隔开的，两条腿都够不着。
      screenedCount += 1;
      continue;
    }
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;

    const sameRoom = zombie.sameRoom === true;
    const sameBuilding = zombie.sameBuilding === true;
    const visible = zombie.visible === true;
    const meleeReachable = zombie.meleeReachable === true;
    const targetsPlayer = zombie.targetsPlayer === true;

    if (!outside) {
      const contact = dist <= CONTACT_DIST;
      const open = sameRoom || meleeReachable || (visible && sameBuilding);
      if (!open && !contact) {
        walledCount += 1;
        continue;
      }
    }

    // closing：这只僵尸会自己走进打击范围（追人 + 中间没有墙挡着），值得为它开打。
    // 室外只要 targetsPlayer 就算（开阔地，它直接走过来）；室内还要求同一空间或已经够得着，
    // 否则就是隔着窗/墙扑腾的那类，为它下发 clear_pocket 只会换来 swings 0 的空转。
    const closing = targetsPlayer && (outside || sameRoom || sameBuilding || meleeReachable || dist <= CONTACT_DIST);

    reachable.push({
      id: zombie.id,
      dist,
      x: Number(zombie.x) || 0,
      y: Number(zombie.y) || 0,
      knockedDown: zombie.knockedDown === true || zombie.prone === true,
      targetsPlayer,
      visible,
      meleeReachable,
      sameRoom,
      sameBuilding,
      closing,
    });
  }

  reachable.sort((left, right) => left.dist - right.dist);
  const standing = reachable.filter((entry) => !entry.knockedDown);
  const chasing = standing.filter((entry) => entry.targetsPlayer);

  // fightable：真能在这一轮打到、或者马上会自己走进来的。guard 只在存在 fightable 时才开打。
  const fightable = standing.filter((entry) => isFightableEntry(entry, strikeBand));

  return {
    list: reachable,
    standing,
    chasing,
    fightable,
    reach,
    strikeBand,
    walledCount,
    screenedCount,
    nearest: reachable.length > 0 ? reachable[0] : null,
    nearestStanding: standing.length > 0 ? standing[0] : null,
    nearestDist: reachable.length > 0 ? reachable[0].dist : Infinity,
    nearestStandingDist: standing.length > 0 ? standing[0].dist : Infinity,
    nearestFightableDist: fightable.length > 0 ? fightable[0].dist : Infinity,
    standingWithin: (radius) => standing.filter((entry) => entry.dist <= radius).length,
    chasingWithin: (radius) => chasing.filter((entry) => entry.dist <= radius).length,
    fightableWithin: (radius) => fightable.filter((entry) => entry.dist <= radius).length,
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

// 这一只现在能不能真打到 / 会不会自己走进来：
//   已经够得着、已经在打击带内、或者追人且中间没有墙（closing）。三者任一即可开打。
export function isFightableEntry(entry, strikeBand) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.meleeReachable === true) return true;
  if (entry.closing === true) return true;
  const dist = distanceOf(entry);
  if (!Number.isFinite(dist)) return true; // 缺字段时宁可多防一手
  return dist <= baseReach(strikeBand);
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

// ── 「原始压力」：不做任何室内过滤的同层最近距离 ──────────────────────────────
// activeThreats 的室内过滤是给「要不要开打 / 要不要撤退」用的：隔墙够不着又不上前的僵尸
// 不该压着战斗判据。但同一个过滤对「能不能停下来做长动画」是致命的：
// 第 66 代死因就是房间显示 0 站立僵尸（都在隔壁房间、隔着一道门），于是 guard 开始 6 秒
// 缠绷带，4 只僵尸从隔壁贴到 0.5m，连咬 4 口致死。缠绷带、翻窗、开门都不能动、不能躲，
// 它们必须看「原始距离」，也就是这一只僵尸物理上离我几步。
export function pressureOf(raw, opts) {
  const options = opts && typeof opts === "object" ? opts : {};
  const radius = Number.isFinite(Number(options.radius)) && Number(options.radius) > 0 ? Number(options.radius) : 5.0;
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];

  let nearest = Infinity;
  let within = 0;
  let closing = 0;
  let nearestId = null;

  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (zombie.knockedDown === true || zombie.prone === true) continue; // 趴着的暂时咬不到，但近在眼前也没法安心包扎 → 仍计入 nearest
    if (dist < nearest) {
      nearest = dist;
      nearestId = zombie.id === undefined ? null : zombie.id;
    }
    if (dist <= radius) {
      within += 1;
      if (zombie.targetsPlayer === true) closing += 1;
    }
  }

  // 趴着的也计入 nearest（它们就躺在脚边），所以单独再扫一遍全量最近距离。
  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (dist < nearest) {
      nearest = dist;
      nearestId = zombie.id === undefined ? null : zombie.id;
    }
  }

  return { nearest, within, closing, nearestId, radius, outside };
}

// ── 「现在能不能停下来包扎」──────────────────────────────────────────────────
// 到底是两个条件同时成立才允许开工：
//   A. 危险的那个最近距离必须留出「它几步走不到我」的余量。
//      室外：同层任何僵尸都算危险（开阔地它直接走过来），要求最近 > 4.0 格。
//      室内：算「同房间 / 够得着 / 同一栋楼（门都是开的，几秒就到）/ 别的楼但贴到 2 格内（在窗外）」，
//            要求危险最近 > 3.0 格。
//   B. 没有任何僵尸正在追我并且近到「一次动画之内能走到」。
//
// 为什么 B 是硬前提（第 70 代死因）：现场 2084,6047 与 2059,6034，开阔地上 6 只 targetsPlayer:true
// 的僵尸在 5.98~11.42m 追过来，最近距离 6.0m 已经大于旧的 4.0 格门槛，guard 判 safe 连下两次
// bandage；6 秒缠绷带动画一开始就不能动、不能躲，尸群当场贴上，最后 bitten:true、infected:true，
// health 100→92。这是第 68 代「在尸群门口开始 6 秒动画」的同一类错误的室外翻版。
// 开阔地没有墙：正在追我的僵尸在 12 格内，4~6 秒就能走过来，正好覆盖一次缠绷带动画的时长。
// 记住这笔账——流血是分钟级的账，被咬是秒级的死：宁可晚包一会儿。
// 室内同理补一条：同一个空间里正在追我的僵尸进到 6 格内就不许包（隔墙的已经被 danger 判据排除）。
const BANDAGE_MIN_OPEN = 4.0;
const BANDAGE_MIN_INSIDE = 3.0;
// 追我的僵尸必须比这个距离更远，才允许开始包扎动画。
const BANDAGE_CHASE_OPEN = 12.0;
const BANDAGE_CHASE_INSIDE = 6.0;

export function bandageThreat(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const outside = state.isOutside !== false;
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const chaseRadius = outside ? BANDAGE_CHASE_OPEN : BANDAGE_CHASE_INSIDE;

  let nearest = Infinity;
  let dangerNearest = Infinity;
  let dangerCount = 0;
  let chasingNear = 0;
  let chasingNearest = Infinity;

  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (dist < nearest) nearest = dist;

    const sameSpace =
      zombie.sameRoom === true ||
      zombie.meleeReachable === true ||
      zombie.sameBuilding === true ||
      dist <= 2.0;

    // 危险：室外一律算（开阔地无处可躲），室内只算同一个空间里的。
    const danger = outside ? true : sameSpace;
    if (danger) {
      dangerCount += 1;
      if (dist < dangerNearest) dangerNearest = dist;
    }

    // 正在追我、又在「一次动画之内能走到」的距离内 → 一律不许包。
    if (zombie.targetsPlayer === true && (outside || sameSpace) && dist <= chaseRadius) {
      chasingNear += 1;
      if (dist < chasingNearest) chasingNearest = dist;
    }
  }

  const floorDist = outside ? BANDAGE_MIN_OPEN : BANDAGE_MIN_INSIDE;
  const clearEnough = dangerCount === 0 || dangerNearest > floorDist;
  const safe = clearEnough && chasingNear === 0;

  return {
    safe,
    nearest,
    dangerNearest,
    dangerCount,
    chasingNear,
    chasingNearest,
    chaseRadius,
    clearEnough,
    requiredClear: floorDist,
    outside,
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
