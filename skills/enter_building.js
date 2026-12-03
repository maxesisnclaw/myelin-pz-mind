export const SKILL_META = {
  name: "enter_building",
  description:
    "Enter the nearest reachable building via door (unlocking if key available) or unlocked window, close exterior door and optionally pull curtains, then report indoor threats and state.buildingRooms without starting combat.",
  params: {
    buildingDefId: "optional buildingDefId to enter",
    x: "optional target X inside/near the building",
    y: "optional target Y inside/near the building",
    closeDoor: "close open exterior door immediately after entering (default true)",
    pullCurtains: "close open window curtains after entering (default false)",
  },
};

export function* run(params, ctx) {
  const opts = params || {};
  let raw = ctx.raw() || {};
  let pos = lib.playerPos(raw);

  if (pos.isOutside) {
    if (typeof opts.buildingDefId === "number") {
      yield ctx.call("nav_enter", { buildingDefId: opts.buildingDefId, run: false, threatGuard: true });
    } else if (typeof opts.x === "number" && typeof opts.y === "number") {
      yield ctx.call("nav_enter", { x: opts.x, y: opts.y, run: false, threatGuard: true });
    }
    raw = ctx.raw() || {};
    pos = lib.playerPos(raw);

    if (pos.isOutside) {
      const candidates = lib.entryCandidates(raw).filter((entry) => Math.round(entry.z) === Math.round(pos.z));
      if (candidates.length === 0) {
        return ctx.done("附近未发现可通门窗（可先靠近建筑外墙再尝试）");
      }
      for (let i = 0; i < candidates.length && i < 3; i += 1) {
        const entry = candidates[i];
        const standX = typeof entry.outsideX === "number" ? entry.outsideX : entry.x;
        const standY = typeof entry.outsideY === "number" ? entry.outsideY : entry.y;
        yield ctx.call("nav_approach", { x: standX, y: standY, z: entry.z, run: false, threatGuard: true });
        if (!lib.playerPos(ctx.raw() || {}).isOutside) break;

        if (entry.type === "door") {
          if (entry.locked && !entry.open) yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "unlock" });
          if (!entry.open) yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
          if (typeof entry.insideX === "number" && typeof entry.insideY === "number") {
            yield ctx.call("nav_goto", { x: entry.insideX, y: entry.insideY, z: entry.z, run: false, threatGuard: true });
          } else {
            yield ctx.call("nav_enter", { x: entry.x, y: entry.y, run: false, threatGuard: true });
          }
        } else {
          if (!entry.open) yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
          yield ctx.call("climb_window", { objectKey: entry.objectKey });
          yield* lib.waitUntil(ctx, (snap) => !lib.playerPos(snap).isOutside, 24);
        }
        if (!lib.playerPos(ctx.raw() || {}).isOutside) break;
      }
    }
  }

  raw = ctx.raw() || {};
  pos = lib.playerPos(raw);
  if (pos.isOutside) {
    return ctx.done("未能进入建筑（仍在室外 " + Math.round(pos.x) + "," + Math.round(pos.y) + "），可能门锁或受阻");
  }

  if (opts.closeDoor !== false) {
    for (const door of lib.openExteriorDoors(raw).slice(0, 2)) {
      yield ctx.call("door_toggle", { objectKey: door.objectKey, op: "close" });
    }
  }
  if (opts.pullCurtains === true) {
    for (const win of lib.openCurtainWindows(ctx.raw()).slice(0, 4)) {
      yield ctx.call("door_toggle", { objectKey: win.objectKey, op: "curtain_toggle" });
    }
  }

  const endRaw = ctx.raw() || {};
  const endPos = lib.playerPos(endRaw);
  const threats = lib.activeThreats(endRaw);
  const rooms = endPos.buildingRooms.length > 0 ? endPos.buildingRooms.join(",") : (endPos.roomName || "无名房");
  const nearText = Number.isFinite(threats.nearestStandingDist) ? Math.round(threats.nearestStandingDist * 10) / 10 + "m" : "无";
  yield ctx.emit("进入建筑并关好外门", "act");
  return ctx.done(
    "已进入建筑；房间:" + (endPos.roomName || "室内") + " 建筑房间[" + rooms + "]，室内站立威胁" +
    threats.standing.length + "只(最近" + nearText + ")，门外6格" + lib.outdoorNearCount(endRaw, 6) + "只"
  );
}
