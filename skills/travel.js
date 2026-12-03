export const SKILL_META = {
  name: "travel",
  description:
    "Walk quietly (run:false) to target coordinates or along a heading, dodging zombies via sector clearance and delegating close packs to 60Hz peel_retreat before resuming. Set stopNearBuilding:true to stop once an enterable building is within reach.",
  params: {
    targetX: "destination tile X",
    targetY: "destination tile Y",
    dir: "optional compass direction when targetX/targetY are omitted",
    stopDist: "arrival radius in tiles (default 12)",
    legDist: "tiles per walking leg (default 16)",
    maxLegs: "maximum legs before stopping (default 35)",
    stopNearBuilding: "true = stop as soon as an enterable door/window is visible (default false)",
  },
};

export function* run(params, ctx) {
  const opts = params || {};
  const startPos = lib.playerPos(ctx.raw());
  const hasTarget = Number.isFinite(Number(opts.targetX)) && Number.isFinite(Number(opts.targetY));
  const fallbackDir = typeof opts.dir === "string" && opts.dir !== "" ? opts.dir.toUpperCase() : "N";
  const vec = lib.dirVector(fallbackDir);
  const targetX = hasTarget ? Number(opts.targetX) : startPos.x + vec.dx * 120;
  const targetY = hasTarget ? Number(opts.targetY) : startPos.y + vec.dy * 120;
  const stopDist = Math.max(3, lib.numOf(opts.stopDist, 12));
  const legDist = Math.max(6, Math.min(20, lib.numOf(opts.legDist, 16)));
  const maxLegs = Math.max(1, Math.min(80, Math.round(lib.numOf(opts.maxLegs, 35))));
  const stopNearBuilding = opts.stopNearBuilding === true;

  let stuckLegs = 0;
  let peels = 0;
  let legsDone = 0;

  for (let leg = 0; leg < maxLegs; leg += 1) {
    const raw = ctx.raw() || {};
    const pos = lib.playerPos(raw);
    const remain = lib.dist2d(pos.x, pos.y, targetX, targetY);

    if (remain <= stopDist) {
      return ctx.done("已抵达目标附近 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")，共走 " + legsDone + " 段");
    }
    if (stopNearBuilding && (!pos.isOutside || lib.entryCandidates(raw).length > 0)) {
      return ctx.done("已在建筑旁停下 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")，附近有可通门窗");
    }

    const threats = lib.activeThreats(raw);
    if (threats.nearestStandingDist <= 3.6 || threats.standingWithin(5.0) >= 2) {
      if (peels >= 6) {
        return ctx.done("沿途尸群过密（已脱离 " + peels + " 次），停在 (" + Math.round(pos.x) + "," + Math.round(pos.y) + ")");
      }
      const prefDir = lib.dirBetween(pos.x, pos.y, targetX, targetY);
      const escapeDir = lib.pickEscapeDir(raw, prefDir);
      peels += 1;
      yield ctx.emit("遇怪，先甩开再赶路", "warn");
      yield ctx.call("combat_stance", { stance: "peel_retreat", params: { dir: escapeDir, distance: 22 } });
      continue;
    }

    let walkDir = lib.pickTravelDir(raw, targetX, targetY);
    if (stuckLegs >= 2) {
      walkDir = lib.turnDir(walkDir, stuckLegs % 2 === 0 ? 2 : -2);
    }
    const stepDist = Math.min(legDist, Math.max(5, Math.round(remain)));

    const beforeX = pos.x;
    const beforeY = pos.y;
    yield ctx.call("nav_head", {
      dir: walkDir,
      dist: stepDist,
      run: false,
      allowHop: true,
      allowWindow: false,
      threatGuard: true,
      bleedGuard: true,
    });
    legsDone += 1;

    const afterPos = lib.playerPos(ctx.raw());
    const moved = lib.dist2d(beforeX, beforeY, afterPos.x, afterPos.y);
    if (moved < 2.0) {
      stuckLegs += 1;
      if (stuckLegs >= 6) {
        return ctx.done("前方受阻无法继续推进，停在 (" + Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")，距目标 " + Math.round(lib.dist2d(afterPos.x, afterPos.y, targetX, targetY)) + " 格");
      }
    } else {
      stuckLegs = 0;
    }
  }

  const endPos = lib.playerPos(ctx.raw());
  return ctx.done(
    "走完 " + legsDone + " 段，当前 (" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")，距目标剩 " +
    Math.round(lib.dist2d(endPos.x, endPos.y, targetX, targetY)) + " 格"
  );
}
