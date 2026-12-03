export const SKILL_META = {
  name: "travel",
  description:
    "Walk quietly (run:false) to target coordinates or along a heading, dodging zombies via sector clearance and delegating close packs to 60Hz peel_retreat before resuming. stopNearBuilding:true stops once another building's door/window is reachable, after skipLegs.",
  params: {
    targetX: "destination tile X",
    targetY: "destination tile Y",
    dir: "optional compass direction when targetX/targetY are omitted",
    stopDist: "arrival radius in tiles (default 12)",
    legDist: "tiles per walking leg (default 16)",
    maxLegs: "maximum legs before stopping (default 35)",
    skipLegs: "legs that must actually be walked before stopNearBuilding may fire (default 1)",
    stopNearBuilding: "true = stop once another building's door/window is reachable (default false)",
  },
};

function sameBuilding(entry, pos) {
  if (!entry) return false;
  const homeId = pos.buildingId;
  if (homeId !== null && homeId !== undefined && entry.buildingId !== null && entry.buildingId !== undefined) {
    if (String(entry.buildingId) === String(homeId)) return true;
  }
  const homeDef = pos.buildingDefId;
  if (homeDef !== null && homeDef !== undefined && entry.buildingDefId !== null && entry.buildingDefId !== undefined) {
    if (String(entry.buildingDefId) === String(homeDef)) return true;
  }
  return false;
}

// 只认「不是出发那栋楼」的可通门窗，并排除和起点几乎重合的那一处（出生屋的门）。
function foreignEntry(raw, startPos, herePos) {
  const candidates = lib.entryCandidates(raw);
  for (const entry of candidates) {
    if (sameBuilding(entry, startPos)) continue;
    const fromStart = lib.dist2d(entry.x, entry.y, startPos.x, startPos.y);
    const fromHere = lib.dist2d(entry.x, entry.y, herePos.x, herePos.y);
    if (fromStart < 3.0 && fromHere < 3.0) continue;
    return entry;
  }
  return null;
}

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
  const skipLegs = Math.max(0, Math.min(20, Math.round(lib.numOf(opts.skipLegs, 1))));
  const stopNearBuilding = opts.stopNearBuilding === true;

  let stuckLegs = 0;
  let peels = 0;
  let legsDone = 0;
  let movedLegs = 0;

  for (let leg = 0; leg < maxLegs; leg += 1) {
    const raw = ctx.raw() || {};
    const pos = lib.playerPos(raw);
    const remain = lib.dist2d(pos.x, pos.y, targetX, targetY);
    const nowX = pos.x;
    const nowY = pos.y;

    if (remain <= stopDist) {
      return ctx.done("已抵达目标附近 (" + Math.round(nowX) + "," + Math.round(nowY) + ")，共走 " + legsDone + " 段");
    }

    if (stopNearBuilding && legsDone >= skipLegs) {
      // 离目标还远（> stopDist*3）时收紧：必须真的挪过 skipLegs 段，才允许被「旁边的楼」留下。
      const farFromTarget = remain > stopDist * 3;
      const allowStopCheck = !farFromTarget || movedLegs >= skipLegs;
      if (allowStopCheck) {
        const entry = foreignEntry(raw, startPos, pos);
        if (entry) {
          return ctx.done(
            "已在别的建筑旁停下 (" + Math.round(entry.x) + "," + Math.round(entry.y) + ")，附近有可通门窗，共走 " +
              legsDone + " 段，距目标剩 " + Math.round(remain) + " 格"
          );
        }
      }
    }

    const threats = lib.activeThreats(raw);
    if (threats.nearestStandingDist <= 3.6 || threats.standingWithin(5.0) >= 2) {
      if (peels >= 6) {
        return ctx.done("沿途尸群过密（已脱离 " + peels + " 次），停在 (" + Math.round(nowX) + "," + Math.round(nowY) + ")");
      }
      const prefDir = lib.dirBetween(nowX, nowY, targetX, targetY);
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
    const moved = lib.dist2d(nowX, nowY, afterPos.x, afterPos.y);
    if (moved < 2.0) {
      stuckLegs += 1;
      if (stuckLegs >= 6) {
        return ctx.done("前方受阻无法继续推进，停在 (" + Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")，距目标 " + Math.round(lib.dist2d(afterPos.x, afterPos.y, targetX, targetY)) + " 格");
      }
    } else {
      stuckLegs = 0;
      movedLegs += 1;
    }
  }

  const endPos = lib.playerPos(ctx.raw());
  return ctx.done(
    "走完 " + legsDone + " 段，当前 (" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")，距目标剩 " +
    Math.round(lib.dist2d(endPos.x, endPos.y, targetX, targetY)) + " 格"
  );
}
