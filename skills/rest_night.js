export const SKILL_META = {
  name: "rest_night",
  description:
    "Verify indoor safety, close exterior doors and pull curtains, pick the best indoor bed directly from raw.beds, walk to it (crossing floors automatically), call sleep, and wait quietly until waking.",
  params: {
    allowDayNap: "allow sleeping during daytime even at moderate fatigue (default false)",
    maxSleepTicks: "maximum quiet ticks while asleep (default 200)",
  },
};

const BED_QUALITY = { goodBed: 3, averageBed: 2, badBed: 1 };

function pickIndoorBed(raw) {
  const pos = lib.playerPos(raw);
  const beds = Array.isArray(raw && raw.beds && raw.beds.beds) ? raw.beds.beds : [];
  const candidates = [];
  for (const bed of beds) {
    if (!bed || typeof bed.objectKey !== "string") continue;
    if (bed.inside !== true) continue;
    const sameBld = pos.buildingDefId !== null && bed.buildingDefId !== null && String(bed.buildingDefId) === String(pos.buildingDefId);
    candidates.push({
      bed,
      sameBld: sameBld ? 1 : 0,
      quality: BED_QUALITY[bed.bedType] || 1,
      dist: lib.numOf(bed.distance, 99),
    });
  }
  candidates.sort((left, right) => right.sameBld - left.sameBld || right.quality - left.quality || left.dist - right.dist);
  return candidates.map((entry) => entry.bed);
}

export function* run(params, ctx) {
  const opts = params || {};
  const maxSleepTicks = Math.max(40, Math.min(360, Math.round(lib.numOf(opts.maxSleepTicks, 200))));
  let raw = ctx.raw() || {};
  const fatigueBefore = lib.vitalsPct(raw).fatiguePct;

  if (lib.isPlayerAsleep(raw)) {
    yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
    return ctx.done("已自然醒来，当前疲劳 " + Math.round(lib.vitalsPct(ctx.raw() || {}).fatiguePct) + "%");
  }

  let pos = lib.playerPos(raw);
  if (pos.isOutside) return ctx.done("目前在室外，无法睡觉；请先用 enter_building 进屋");
  if (opts.allowDayNap !== true && !lib.isEveningHour(raw) && fatigueBefore < 55) {
    return ctx.done("白天且疲劳较低(" + Math.round(fatigueBefore) + "%)，暂无需入睡");
  }
  if (!lib.isIndoorSafe(raw)) return ctx.done("屋内存在未隔墙威胁，不安全，中止入睡");

  for (const door of lib.openExteriorDoors(raw).slice(0, 3)) {
    yield ctx.call("door_toggle", { objectKey: door.objectKey, op: "close" });
  }
  for (const win of lib.openCurtainWindows(ctx.raw()).slice(0, 4)) {
    yield ctx.call("door_toggle", { objectKey: win.objectKey, op: "curtain_toggle" });
  }

  raw = ctx.raw() || {};
  let beds = pickIndoorBed(raw);
  if (beds.length === 0) {
    const bedroomName = pos.buildingRooms.find((rm) => /bedroom/i.test(rm)) || "";
    if (bedroomName !== "" && !/bedroom/i.test(pos.roomName)) {
      const navParams = { roomName: bedroomName, run: false, threatGuard: true };
      if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
      yield ctx.call("nav_room", navParams);
      beds = pickIndoorBed(ctx.raw() || {});
    }
  }
  if (beds.length === 0) {
    return ctx.done("附近 16 格室内未检测到可用床位/沙发");
  }

  let chosen = null;
  let refusalReason = "";
  for (let i = 0; i < beds.length && i < 4; i += 1) {
    const bed = beds[i];
    if (!lib.isIndoorSafe(ctx.raw() || {})) return ctx.done("走向床位途中发现室内威胁，中止入睡");
    if (lib.numOf(bed.distance, 99) > 2.2 || Math.round(lib.numOf(bed.z, 0)) !== Math.round(lib.playerPos(ctx.raw() || {}).z)) {
      yield ctx.call("nav_approach", { x: bed.x, y: bed.y, z: Math.round(lib.numOf(bed.z, 0)), run: false, threatGuard: true });
    }
    const reply = yield ctx.call("sleep", { objectKey: bed.objectKey });
    if (reply && reply.ok) {
      chosen = bed;
      break;
    }
    const err = String((reply && reply.error) || "refused");
    if (/not_safe|pain_blocks|panic_blocks/.test(err)) {
      refusalReason = err;
      break;
    }
    refusalReason = err;
  }

  if (chosen === null) {
    return ctx.done("找到床位但引擎拒绝入睡：" + refusalReason);
  }

  yield ctx.emit("上床睡觉(" + chosen.bedType + ")", "act");
  const fellAsleep = yield* lib.waitUntil(ctx, (snap) => lib.isPlayerAsleep(snap), 28);
  if (!fellAsleep) {
    return ctx.done("已走到床位 " + chosen.objectKey + " 但未进入睡眠（可能太清醒、疼痛或惊恐）");
  }

  yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
  const endState = (ctx.raw() && ctx.raw().state) || {};
  return ctx.done(
    "自然醒来！第 " + (endState.gameDay || "?") + " 天，疲劳 " +
    Math.round(fatigueBefore) + "% -> " + Math.round(lib.vitalsPct(ctx.raw() || {}).fatiguePct) + "%"
  );
}
