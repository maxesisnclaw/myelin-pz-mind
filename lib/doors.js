export function nearbyDoors(raw) {
  return Array.isArray(raw && raw.doors && raw.doors.doors) ? raw.doors.doors : [];
}

export function entryCandidates(raw) {
  const list = nearbyDoors(raw);
  const candidates = [];
  for (const entry of list) {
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
    const dist = Number(entry.distance);
    const rank = isDoor ? (entry.open === true ? 0 : entry.locked === true ? 2 : 1) : 3;
    candidates.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open: entry.open === true,
      locked: entry.locked === true,
      exterior: entry.exterior === true,
      buildingId: entry.buildingId === undefined ? null : entry.buildingId,
      buildingDefId: entry.buildingDefId === undefined ? null : entry.buildingDefId,
      x: Number(entry.x) || 0,
      y: Number(entry.y) || 0,
      z: Math.round(Number(entry.z) || 0),
      distance: Number.isFinite(dist) ? dist : 99,
      rank,
    });
  }
  candidates.sort((left, right) => left.rank - right.rank || left.distance - right.distance);
  return candidates;
}

// 「离楼」专用候选：从室内往外走时，通外的门/可翻的窗优先，同层优先，距离次之。
// 上锁且不可撬的窗、封死的门、爬不上去的窗（climbable:false）直接剔除，避免走进死循环。
export function exitCandidates(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const out = [];

  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWindow = entry.type === "window";
    if (!isDoor && !isWindow) continue;

    const open = entry.open === true;
    const locked = entry.locked === true;
    const z = Math.round(Number(entry.z) || 0);
    const dist = Number(entry.distance);
    const distance = Number.isFinite(dist) ? dist : 99;
    let bucket;

    if (isDoor) {
      const usable = open || !locked || entry.haveKey === true || entry.canUnlock === true;
      if (!usable) continue;
      if (entry.exterior === true) bucket = open ? 0 : 1;
      else bucket = open ? 3 : 4;
    } else {
      if (entry.climbable === false) continue;
      if (locked && !open) {
        if (entry.canUnlock !== true) continue;
        bucket = entry.exterior === true ? 5 : 8;
      } else {
        bucket = entry.exterior === true ? 2 : 7;
      }
    }

    const sameFloor = z === playerZ;
    out.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open,
      locked,
      exterior: entry.exterior === true,
      x: Number(entry.x) || 0,
      y: Number(entry.y) || 0,
      z,
      distance,
      sameFloor,
      bucket,
      score: bucket * 100 + (sameFloor ? 0 : 30) + Math.min(distance, 20),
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
