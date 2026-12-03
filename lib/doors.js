// 门窗的唯一事实来源。三个不同的用途必须用三张不同的表，混用就是第 68 代被困楼里 10 游戏小时的根因：
//   entryCandidates   —— 进屋用（从外面挑一扇能进去的门窗）；
//   exteriorExits     —— 离楼用（只认 exterior:true 的通外开口）；
//   interiorWaypoints —— 楼内路标（内部门只在楼里当走位目标，绝不当出口）。
//
// 第 68 代实测（09:03 → 19:20 一直没出楼）：人在 z1（二楼），doors 快照里两扇门
// door:2156,6090,1:3 与 door:2154,6091,1:5 全是 exterior:false 的内部门，
// 旧 exitCandidates 把内部门排在 bucket 3/4 里当出口，travel 于是 nav_goto 到内部门格、
// 开门、往外迈两格 —— 当然还在楼里。同一帧里通外的门在一楼 z0，根本不在 5 格半径内。
//
// 铁律：
//   1. 离楼只看 exterior:true。exterior:false 或字段缺失一律不是出口。
//   2. 内部门只可以当「走到楼下 / 走到外墙」的路标（navigator 走位用），绝不可以当出口去开门。
//   3. 门比窗优先（不用跳、没有坠落伤），同层优先（不用先跨楼层），再按距离。
//   4. 封死（barricaded）、上锁且撬不开、climbable:false 的开口直接剔除，不进任何表。
const UNKNOWN_DIST = 99;

export function nearbyDoors(raw) {
  return Array.isArray(raw && raw.doors && raw.doors.doors) ? raw.doors.doors : [];
}

function playerFloor(raw) {
  const state = (raw && raw.state) || {};
  return Math.round(Number(state.z) || 0);
}

// 原始 entry -> 规整后的开口。不做任何可用性判断，只做字段归一（字段名写错 = 又一个静默 bug）。
function shape(entry, playerZ) {
  const z = Math.round(Number(entry.z) || 0);
  const dist = Number(entry.distance);
  const inside = entry.insideSquare && typeof entry.insideSquare === "object" ? entry.insideSquare : null;
  const insideX = inside ? Number(inside.x) : NaN;
  const insideY = inside ? Number(inside.y) : NaN;
  return {
    objectKey: entry.objectKey,
    type: entry.type,
    open: entry.open === true,
    locked: entry.locked === true,
    exterior: entry.exterior === true,
    climbable: entry.climbable !== false,
    barricaded: entry.barricaded === true,
    buildingId: entry.buildingId === undefined ? null : entry.buildingId,
    buildingDefId: entry.buildingDefId === undefined ? null : entry.buildingDefId,
    x: Number(entry.x) || 0,
    y: Number(entry.y) || 0,
    z,
    // insideSquare 是「门的里侧格」，往外推格子要靠它反推门的朝向。
    insideX: Number.isFinite(insideX) ? insideX : null,
    insideY: Number.isFinite(insideY) ? insideY : null,
    distance: Number.isFinite(dist) ? dist : UNKNOWN_DIST,
    sameFloor: z === playerZ,
  };
}

// ── 进屋用：从外面挑一扇能进去的门窗（行为与旧版逐条一致，只是改走 shape）─────────────
export function entryCandidates(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWindow = entry.type === "window";
    if (!isDoor && !isWindow) continue;
    if (entry.locked === true && entry.open !== true) {
      if (isDoor && entry.haveKey !== true && entry.canUnlock !== true) continue;
      if (isWindow) continue;
    }
    if (isWindow && entry.climbable === false) continue;
    const shaped = shape(entry, playerZ);
    shaped.rank = isDoor ? (entry.open === true ? 0 : entry.locked === true ? 2 : 1) : 3;
    out.push(shaped);
  }
  out.sort((left, right) => left.rank - right.rank || left.distance - right.distance);
  return out;
}

// ── 离楼用：只认 exterior:true 的通外门 / 可翻外窗 ────────────────────────────────
// score 越小越先试：门(0) < 窗(20)，同层(+0) < 需要跨楼层(+10)，关着的锁门(+3)，
// 然后按距离。字段与旧 exitCandidates 保持同名（x/y/z/distance/sameFloor/open/locked），
// 另外多给 insideX/insideY，让技能能算出「门外那一格」在哪一侧。
export function exteriorExits(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.exterior !== true) continue; // 离楼只看通外开口
    if (entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWindow = entry.type === "window";
    if (!isDoor && !isWindow) continue;
    const open = entry.open === true;
    const locked = entry.locked === true;
    if (isDoor) {
      if (!open && locked && entry.haveKey !== true && entry.canUnlock !== true) continue;
    } else {
      if (entry.climbable === false) continue;
      if (!open && locked && entry.canUnlock !== true) continue;
    }
    const shaped = shape(entry, playerZ);
    shaped.tier = (isDoor ? 0 : 20) + (shaped.sameFloor ? 0 : 10) + (!open && locked ? 3 : 0);
    shaped.score = shaped.tier * 100 + Math.min(shaped.distance, 40);
    out.push(shaped);
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

// 5 格半径内到底有没有通外开口（技能用来决定「继续找门」还是「先下楼 / 直接失败」）。
export function hasExteriorExit(raw) {
  return exteriorExits(raw).length > 0;
}

// ── 楼内路标：内部门只在楼里当走位目标（例如「先走到楼梯口/门厅，再下楼」）──────────
// 永远不从这张表里选出口；技能拿它只做 nav_goto 的落点。
export function interiorWaypoints(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.exterior === true) continue; // 通外开口不归路标管
    if (entry.type !== "door") continue;   // 内窗不当路标：翻窗会掉装备、也会暴露
    if (entry.barricaded === true) continue;
    const open = entry.open === true;
    const locked = entry.locked === true;
    if (!open && locked && entry.haveKey !== true && entry.canUnlock !== true) continue;
    const shaped = shape(entry, playerZ);
    if (!shaped.sameFloor) continue; // 只当同层路标
    out.push(shaped);
  }
  out.sort((left, right) => left.distance - right.distance);
  return out;
}

// ── 兼容保留：通外开口 + 内部门放在同一张表里，只适合探索/观察 ─────────────────────
// 绝不能拿它当离楼出口（第 68 代就是这么被内部门困住的）。离楼请用 exteriorExits()。
export function exitCandidates(raw) {
  const out = [];
  for (const entry of exteriorExits(raw)) {
    out.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open: entry.open,
      locked: entry.locked,
      exterior: true,
      x: entry.x,
      y: entry.y,
      z: entry.z,
      insideX: entry.insideX,
      insideY: entry.insideY,
      distance: entry.distance,
      sameFloor: entry.sameFloor,
      tier: "exterior",
      bucket: entry.tier,
      score: entry.score,
    });
  }
  const base = 300;
  const inner = interiorWaypoints(raw);
  for (let i = 0; i < inner.length; i += 1) {
    const entry = inner[i];
    out.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open: entry.open,
      locked: entry.locked,
      exterior: false,
      x: entry.x,
      y: entry.y,
      z: entry.z,
      insideX: entry.insideX,
      insideY: entry.insideY,
      distance: entry.distance,
      sameFloor: entry.sameFloor,
      tier: "interior",
      bucket: 3,
      score: base + Math.min(entry.distance, 40) + i,
    });
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

export function openExteriorDoors(raw) {
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || entry.type !== "door" || entry.open !== true) continue;
    if (typeof entry.objectKey !== "string") continue;
    const dist = Number(entry.distance);
    if (Number.isFinite(dist) && dist > 6) continue;
    if (entry.exterior === false) continue;
    out.push(entry);
  }
  out.sort((left, right) => (Number(left.distance) || 99) - (Number(right.distance) || 99));
  return out;
}

export function openCurtainWindows(raw) {
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.hasCurtain !== true) continue;
    if (entry.curtainOpen === false) continue;
    const dist = Number(entry.distance);
    if (Number.isFinite(dist) && dist > 6) continue;
    out.push(entry);
  }
  out.sort((left, right) => (Number(left.distance) || 99) - (Number(right.distance) || 99));
  return out;
}
