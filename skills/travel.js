export const SKILL_META = {
  name: "travel",
  description:
    "Walk quietly (run=false, threatGuard=true) to (x, y) or (dir, dist). Exits indoors first. Aborts on <=1.6m or >=2 within 3.5m; uses fight_single (maxDetours=2) when armed & rested vs solo zombie, else stop.",
  params: {
    x: "optional target X coordinate",
    y: "optional target Y coordinate",
    z: "optional target floor (default 0)",
    dir: "optional 8-way compass direction (N/NE/E/SE/S/SW/W/NW) when x/y omitted",
    dist: "distance in tiles when using dir (default 25)",
    arrivalRadius: "stop when within this many tiles of (x, y) (default 4)",
    maxLegs: "maximum walking legs in one call (default 6)",
    forceExit: "exit building even if outdoor zombies >= 2 (default false)",
  },
};

function formatStop(reason, raw) {
  const pos = lib.playerPos(raw);
  const threats = lib.activeThreats(raw);
  const nearText = Number.isFinite(threats.nearestStandingDist) ? Math.round(threats.nearestStandingDist * 10) / 10 + "m" : "无";
  return (
    reason + "；位置(" + Math.round(pos.x) + "," + Math.round(pos.y) + ",z" + pos.z + ")" +
    (pos.isOutside ? "室外" : "室内:" + (pos.roomName || "无名房")) +
    "，站立威胁" + threats.standing.length + "只(最近" + nearText + ")，建议安全方向 " + lib.pickEscapeDir(raw, null)
  );
}

export function* run(params, ctx) {
  const opts = params || {};
  const hasCoords = (typeof opts.x === "number" || typeof opts.targetX === "number") && Number.isFinite(opts.x) && (typeof opts.y === "number" || typeof opts.targetY === "number") && Number.isFinite(opts.y);
  const dir = typeof opts.dir === "string" && opts.dir.trim() !== "" ? opts.dir.trim().toUpperCase() : "";
  if (!hasCoords && dir === "") return ctx.done("travel 缺少目标：请提供 (x, y) 或 (dir, dist)");

  let raw = ctx.raw() || {};
  let pos = lib.playerPos(raw);
  if (!pos.isOutside) {
    const out = yield* lib.exitBuildingFlow(ctx, { force: opts.forceExit === true, maxOutdoorZombies: 2, checkRadius: 6 });
    if (!out.ok) return ctx.done("赶路前离楼未完成：" + out.summary);
  }

  const targetZ = typeof opts.z === "number" && Number.isFinite(opts.z) ? Math.round(opts.z) : 0;
  const arrival = Math.max(1.5, Math.min(20, lib.numOf(opts.arrivalRadius, 4)));
  const maxLegs = Math.max(1, Math.min(12, Math.round(lib.numOf(opts.maxLegs, 6))));
  let remainingDist = Math.max(4, Math.min(120, lib.numOf(opts.dist, 25)));
  let stalls = 0;

  for (let leg = 0; leg < maxLegs; leg += 1) {
    raw = ctx.raw() || {};
    pos = lib.playerPos(raw);
    const threats = lib.activeThreats(raw);
    if (threats.nearestStandingDist <= 1.6 || threats.standingWithin(3.5) >= 2) {
      return ctx.done(formatStop("前方僵尸贴脸或围堵，主动停步回报", raw));
    }
    const vit = lib.vitalsPct(raw);
    const hasWeapon = lib.isCombatWeapon(lib.equippedMeleeWeapon(raw));
    const soloThreat = threats.standing.length <= 1;
    const navThreat = hasWeapon && vit.endurancePct >= 45 && soloThreat
      ? { onThreat: "fight_single", maxDetours: 2 }
      : { onThreat: "stop" };

    const startX = pos.x;
    const startY = pos.y;
    let reply = null;
    if (hasCoords) {
      const gap = lib.dist2d(pos.x, pos.y, opts.x, opts.y);
      if (gap <= arrival && pos.z === targetZ) {
        yield ctx.emit("到达目标附近", "act");
        return ctx.done("已安静步行到达(" + Math.round(pos.x) + "," + Math.round(pos.y) + ",z" + pos.z + ")，距目标" + Math.round(gap) + "格");
      }
      reply = gap <= 28
        ? yield ctx.call("nav_goto", Object.assign({ x: opts.x, y: opts.y, z: targetZ, run: false, threatGuard: true, arrivalRadius: arrival }, navThreat))
        : yield ctx.call("nav_head", Object.assign({ dir: lib.dirBetween(pos.x, pos.y, opts.x, opts.y), dist: Math.min(25, Math.round(gap)), run: false, threatGuard: true }, navThreat));
    } else {
      if (remainingDist <= 2) return ctx.done("已向 " + dir + " 安静步行完成，现位于(" + Math.round(pos.x) + "," + Math.round(pos.y) + ")");
      reply = yield ctx.call("nav_head", Object.assign({ dir, dist: Math.min(22, Math.round(remainingDist)), run: false, threatGuard: true }, navThreat));
    }

    const afterRaw = ctx.raw() || {};
    const afterPos = lib.playerPos(afterRaw);
    const moved = lib.dist2d(startX, startY, afterPos.x, afterPos.y);
    if (!hasCoords) remainingDist = Math.max(0, remainingDist - moved);

    const err = String((reply && reply.error) || (reply && reply.data && reply.data.reason) || "");
    if (reply && reply.ok === false && /blocked_by_zombies|threat|zombie/i.test(err)) {
      return ctx.done(formatStop("步行遇尸群阻挡(" + err + ")，原地停步", afterRaw));
    }
    stalls = moved < 1.5 ? stalls + 1 : 0;
    if (stalls >= 2) return ctx.done(formatStop("连续" + stalls + "段位移受阻(" + (err || "卡障") + ")，停步汇报", afterRaw));
  }

  const endPos = lib.playerPos(ctx.raw() || {});
  const leftText = hasCoords ? "，距目标还剩" + Math.round(lib.dist2d(endPos.x, endPos.y, opts.x, opts.y)) + "格" : "";
  return ctx.done("阶段步行结束，现位于(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ",z" + endPos.z + ")" + leftText);
}
