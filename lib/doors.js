const UNKNOWN_DIST = 99;

export function nearbyDoors(raw) {
  return Array.isArray(raw && raw.doors && raw.doors.doors) ? raw.doors.doors : [];
}

function shapeDoor(entry, playerZ) {
  const z = Math.round(Number(entry.z) || 0);
  const dist = Number(entry.distance);
  const ins = entry.insideSquare && typeof entry.insideSquare === "object" ? entry.insideSquare : null;
  const outSq = entry.outsideSquare && typeof entry.outsideSquare === "object" ? entry.outsideSquare : null;
  return {
    objectKey: entry.objectKey,
    type: entry.type,
    open: entry.open === true,
    locked: entry.locked === true,
    barricaded: entry.barricaded === true,
    climbable: entry.climbable !== false,
    exterior: entry.exterior === true,
    haveKey: entry.haveKey === true,
    canUnlock: entry.canUnlock === true,
    buildingDefId: entry.buildingDefId === undefined ? null : entry.buildingDefId,
    x: Number(entry.x) || 0,
    y: Number(entry.y) || 0,
    z,
    insideX: ins && Number.isFinite(Number(ins.x)) ? Number(ins.x) : null,
    insideY: ins && Number.isFinite(Number(ins.y)) ? Number(ins.y) : null,
    outsideX: outSq && Number.isFinite(Number(outSq.x)) ? Number(outSq.x) : null,
    outsideY: outSq && Number.isFinite(Number(outSq.y)) ? Number(outSq.y) : null,
    distance: Number.isFinite(dist) ? dist : UNKNOWN_DIST,
    sameFloor: z === playerZ,
  };
}

export function entryCandidates(raw) {
  const playerZ = Math.round(Number(raw && raw.state && raw.state.z) || 0);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string" || entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWin = entry.type === "window";
    if (!isDoor && !isWin) continue;
    if (entry.locked === true && entry.open !== true && (!isDoor || (entry.haveKey !== true && entry.canUnlock !== true))) continue;
    if (isWin && entry.climbable === false) continue;
    const shaped = shapeDoor(entry, playerZ);
    shaped.rank = isDoor ? (entry.open === true ? 0 : entry.locked === true ? 2 : 1) : 3;
    out.push(shaped);
  }
  out.sort((left, right) => left.rank - right.rank || left.distance - right.distance);
  return out;
}

export function exteriorExits(raw) {
  const playerZ = Math.round(Number(raw && raw.state && raw.state.z) || 0);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string" || entry.exterior !== true || entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWin = entry.type === "window";
    if (!isDoor && !isWin) continue;
    if (isDoor && !entry.open && entry.locked && entry.haveKey !== true && entry.canUnlock !== true) continue;
    if (isWin && (entry.climbable === false || (!entry.open && entry.locked && entry.canUnlock !== true))) continue;
    const shaped = shapeDoor(entry, playerZ);
    shaped.score = ((isDoor ? 0 : 20) + (shaped.sameFloor ? 0 : 10) + (!entry.open && entry.locked ? 3 : 0)) * 100 + Math.min(shaped.distance, 40);
    out.push(shaped);
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

export function openExteriorDoors(raw) {
  return nearbyDoors(raw)
    .filter((entry) => entry && entry.type === "door" && entry.open === true && typeof entry.objectKey === "string" && entry.exterior !== false && lib.numOf(entry.distance, 99) <= 6)
    .sort((left, right) => lib.numOf(left.distance, 99) - lib.numOf(right.distance, 99));
}

export function openCurtainWindows(raw) {
  return nearbyDoors(raw)
    .filter((entry) => entry && typeof entry.objectKey === "string" && entry.hasCurtain === true && entry.curtainOpen !== false && lib.numOf(entry.distance, 99) <= 6)
    .sort((left, right) => lib.numOf(left.distance, 99) - lib.numOf(right.distance, 99));
}

export function outsideTileOf(door, pos) {
  if (door && door.insideX !== null && door.insideY !== null) {
    const dx = Math.sign(door.x - door.insideX);
    const dy = Math.sign(door.y - door.insideY);
    if (dx !== 0 || dy !== 0) return { x: Math.floor(door.x) + dx * 2, y: Math.floor(door.y) + dy * 2, z: door.z };
  }
  const dx = door.x - (pos ? pos.x : door.x);
  const dy = door.y - (pos ? pos.y : door.y);
  const len = Math.hypot(dx, dy);
  if (len > 0.2) return { x: Math.round(door.x + (dx / len) * 2), y: Math.round(door.y + (dy / len) * 2), z: door.z };
  return { x: Math.floor(door.x), y: Math.floor(door.y) + 2, z: door.z };
}

export function* exitBuildingFlow(ctx, options) {
  const opts = options || {};
  const force = opts.force === true;
  const maxOutdoor = lib.numOf(opts.maxOutdoorZombies, 2);
  const checkRadius = lib.numOf(opts.checkRadius, 6);

  let raw = ctx.raw() || {};
  let pos = lib.playerPos(raw);
  if (pos.isOutside) {
    return { ok: true, exited: true, summary: "已在室外 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")" };
  }

  // Always descend to ground floor (z=0) first; never climb out of an upper-floor window.
  if (pos.z > 0) {
    const rooms = Array.isArray(pos.buildingRooms) ? pos.buildingRooms : [];
    const groundHints = ["livingroom", "hall", "kitchen", "diningroom", "foyer", "garage", "lobby"];
    let descended = false;
    for (const hint of groundHints) {
      if (rooms.length > 0 && !rooms.includes(hint)) continue;
      const navParams = { roomName: hint, z: 0, run: false, threatGuard: true };
      if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
      yield ctx.call("nav_room", navParams);
      pos = lib.playerPos(ctx.raw() || {});
      if (pos.isOutside || pos.z === 0) {
        descended = true;
        break;
      }
    }
    if (!descended && pos.z > 0) {
      yield ctx.call("nav_goto", { x: Math.round(pos.x), y: Math.round(pos.y), z: 0, run: false, threatGuard: true });
      pos = lib.playerPos(ctx.raw() || {});
    }
    if (pos.isOutside) {
      return { ok: true, exited: true, summary: "已下楼并走出室外 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")" };
    }
    if (pos.z > 0) {
      return { ok: false, exited: false, summary: "仍在楼上(z" + pos.z + " " + (pos.roomName || "") + ")，未能找到下楼路线" };
    }
  }

  // Strictly require exterior === true; never treat interior doors as building exits.
  const findGroundExits = (snap) => {
    return exteriorExits(snap).filter((entry) => Math.round(entry.z) === 0);
  };

  let exits = findGroundExits(ctx.raw() || {});
  if (exits.length === 0) {
    const rooms = Array.isArray(pos.buildingRooms) ? pos.buildingRooms : [];
    const patrolHints = ["hall", "foyer", "livingroom", "kitchen", "garage", "diningroom"];
    let patrolled = 0;
    for (const hint of patrolHints) {
      if (patrolled >= 3) break;
      if (rooms.length > 0 && !rooms.includes(hint)) continue;
      if (pos.roomName && pos.roomName === hint) continue;
      const navParams = { roomName: hint, z: 0, run: false, threatGuard: true };
      if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
      patrolled += 1;
      yield ctx.call("nav_room", navParams);
      pos = lib.playerPos(ctx.raw() || {});
      exits = findGroundExits(ctx.raw() || {});
      if (exits.length > 0 || pos.isOutside) break;
    }
  }

  raw = ctx.raw() || {};
  pos = lib.playerPos(raw);
  if (pos.isOutside) {
    return { ok: true, exited: true, summary: "已走出室外 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")" };
  }
  if (exits.length === 0) {
    return { ok: false, exited: false, summary: "一楼附近未发现可通外门窗(" + (pos.roomName || "室内") + ")" };
  }

  const exit = exits[0];
  yield ctx.call("nav_approach", { x: exit.x, y: exit.y, z: 0, run: false, threatGuard: true });
  raw = ctx.raw() || {};
  const outdoorCount = lib.outdoorNearCount(raw, checkRadius);
  if (!force && outdoorCount >= maxOutdoor) {
    return {
      ok: false,
      exited: false,
      summary: "门外" + checkRadius + "格内有 " + outdoorCount + " 只站立僵尸（>= " + maxOutdoor + "），已停在室内门边等待决策",
    };
  }

  if (exit.type === "door") {
    if (exit.locked && !exit.open) yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "unlock" });
    if (!exit.open) yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "open" });
    const pNow = lib.playerPos(ctx.raw() || {});
    const outTile = outsideTileOf(exit, pNow);
    if (outTile && typeof outTile.x === "number" && typeof outTile.y === "number") {
      yield ctx.call("nav_goto", { x: outTile.x, y: outTile.y, z: 0, run: false, threatGuard: !force });
    } else {
      const outDir = lib.dirBetween(pNow.x, pNow.y, exit.x, exit.y);
      yield ctx.call("nav_head", { dir: outDir, dist: 5, run: false, threatGuard: !force });
    }
  } else {
    yield ctx.call("climb_window", { objectKey: exit.objectKey });
    yield* lib.waitUntil(ctx, (snap) => lib.playerPos(snap).isOutside, 36);
  }

  const afterPos = lib.playerPos(ctx.raw() || {});
  if (afterPos.isOutside) {
    return { ok: true, exited: true, summary: "已安全走出建筑，当前室外(" + Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")，周边" + checkRadius + "格僵尸 " + lib.outdoorNearCount(ctx.raw(), checkRadius) + " 只" };
  }
  return { ok: false, exited: false, summary: "尝试从 " + exit.objectKey + " 出门后仍在室内(" + (afterPos.roomName || "z0") + ")，门外僵尸 " + lib.outdoorNearCount(ctx.raw(), checkRadius) + " 只" };
}
