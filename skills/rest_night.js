export const SKILL_META = {
  name: "rest_night",
  description:
    "Secure the current indoor safehouse (close doors, pull curtains), move to a bedroom, locate a valid bed objectKey, sleep via the native sleep primitive, and wait quietly without moving until waking up.",
  params: {
    allowDayNap: "allow sleeping during daytime even at moderate fatigue (default false)",
    maxSleepTicks: "maximum quiet ticks to stay in coroutine while asleep (default 180)",
  },
};

const SLEEP_FN = "ISWorldObjectContextMenu.onSleep";

function spiralTiles(cx, cy, radius) {
  const out = [];
  for (let r = 0; r <= radius; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        out.push({ x: cx + dx, y: cy + dy });
      }
    }
  }
  return out;
}

function isMissingBed(reply) {
  const err = String((reply && reply.error) || "").toLowerCase();
  return err.indexOf("object_not_found") >= 0 || err.indexOf("not_found") >= 0;
}

export function* run(params, ctx) {
  const opts = params || {};
  const allowDayNap = opts.allowDayNap === true;
  const maxSleepTicks = Math.max(40, Math.min(300, Math.round(lib.numOf(opts.maxSleepTicks, 180))));

  let raw = ctx.raw() || {};
  const fatigueBefore = lib.numOf(raw.state && raw.state.fatigue, 0);

  if (lib.isPlayerAsleep(raw)) {
    yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
    return ctx.done("已自然醒来，当前疲劳 " + Math.round(lib.numOf((ctx.raw() && ctx.raw().state || {}).fatigue, 0) * 100) + "%");
  }

  let pos = lib.playerPos(raw);
  if (pos.isOutside) {
    return ctx.done("目前在室外，不能直接睡觉；请先用 enter_and_clear 进一栋安全屋");
  }

  if (!allowDayNap && !lib.isEveningHour(raw) && fatigueBefore < 0.55) {
    return ctx.done("现在还是白天且疲劳较低（" + Math.round(fatigueBefore * 100) + "%），暂无需睡觉");
  }

  if (!lib.isIndoorSafe(raw)) {
    return ctx.done("屋内仍有未隔墙僵尸，不安全，暂不入睡");
  }

  for (const door of lib.openExteriorDoors(raw).slice(0, 3)) {
    yield ctx.call("door_toggle", { objectKey: door.objectKey, op: "close" });
  }
  for (const win of lib.openCurtainWindows(ctx.raw()).slice(0, 4)) {
    yield ctx.call("door_toggle", { objectKey: win.objectKey, op: "curtain_toggle" });
  }

  pos = lib.playerPos(ctx.raw());
  if (!/bedroom/i.test(pos.roomName)) {
    const navParams = { roomName: "bedroom", run: false, threatGuard: true };
    if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
    yield ctx.call("nav_room", navParams);
  }

  raw = ctx.raw() || {};
  if (!lib.isIndoorSafe(raw)) {
    return ctx.done("进入卧室后发现威胁，中止入睡");
  }
  pos = lib.playerPos(raw);

  // Locate a tile that actually offers onSleep via read-only probe, then test bed:x,y,z:index (1..3).
  const tiles = spiralTiles(Math.floor(pos.x), Math.floor(pos.y), 3);
  const bedCoords = [];
  for (let i = 0; i < tiles.length && i < 18; i += 1) {
    const tile = tiles[i];
    const hit = yield* lib.probeWorldPath(ctx, tile.x, tile.y, pos.z, SLEEP_FN, null, 5);
    if (hit) {
      bedCoords.push(tile);
      break;
    }
  }
  // Also fallback to immediate tiles (0..2) if menu probe missed a sofa/bed slot.
  if (bedCoords.length === 0) {
    for (let i = 0; i < tiles.length && i < 9; i += 1) bedCoords.push(tiles[i]);
  }

  let sleepAccepted = false;
  let refusalReason = "";
  let chosenKey = "";

  for (let t = 0; t < bedCoords.length && !sleepAccepted; t += 1) {
    const coord = bedCoords[t];
    for (let idx = 1; idx <= 3; idx += 1) {
      const key = "bed:" + coord.x + "," + coord.y + "," + pos.z + ":" + idx;
      const reply = yield ctx.call("sleep", { objectKey: key });
      if (reply && reply.ok) {
        sleepAccepted = true;
        chosenKey = key;
        break;
      }
      if (!isMissingBed(reply)) {
        refusalReason = String((reply && reply.error) || "refused");
        break;
      }
    }
    if (refusalReason !== "") break;
  }

  if (!sleepAccepted) {
    return ctx.done(
      refusalReason !== ""
        ? "找到床但被引擎拒绝入睡：" + refusalReason
        : "房间周围未找到可用床位（" + (pos.roomName || "当前房间") + "），可换一间卧室或民居"
    );
  }

  yield ctx.emit("上床睡觉（" + chosenKey + "）", "act");
  const fellAsleep = yield* lib.waitUntil(ctx, (snap) => lib.isPlayerAsleep(snap), 24);
  if (!fellAsleep) {
    return ctx.done("已走到床边但未进入睡眠（可能不够困或受痛/惊恐影响）");
  }

  yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
  const endState = (ctx.raw() && ctx.raw().state) || {};
  return ctx.done(
    "一觉醒来！第 " + (endState.gameDay || "?") + " 天，疲劳 " +
    Math.round(fatigueBefore * 100) + "% -> " + Math.round(lib.numOf(endState.fatigue, 0) * 100) + "%"
  );
}
