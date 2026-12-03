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
