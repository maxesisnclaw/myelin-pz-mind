export const SKILL_META = {
  name: "travel",
  description:
    "Walk quietly (run:false) to target coordinates or along a heading, dodging zombies via sector clearance " +
    "and delegating close packs to 60Hz peel_retreat before resuming. Every combat stance goes through " +
    "lib.requestStance (the skill-side gate): a false answer is NOT a failure, it just means someone already " +
    "holds the stance or the switch window has not elapsed, so the walk carries on. Indoors (including upper " +
    "floors) it first runs a leave-building flow: nav_goto to the nearest exterior door/climbable window " +
    "opening (stairs handled by the navigator), open or climb it, step outside, verify isOutside. Two nav_head " +
    "legs with <2 tiles of real displacement while still indoors also force that flow instead of spinning. " +
    "stopNearBuilding:true stops once another building's door/window is reachable, after skipLegs.",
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

// ── 甩怪幅度：全仓唯一值 6 格（第 66/67 代死因链之一）────────────────────────────────
// 这里曾经写死 22（途中遇怪）和 18（离楼兜底），而 reflex/guard.js 与 reflex/tactics.js 都是 6。
// 实测 peel_retreat 传 distance 22 会真的把角色甩出 14~25 格：peel 的目的是「脱离贴身」，
// 不是「逃到半个街区外」；幅度一大，同一段赶路就整段作废，同一个街区要重走几十遍，
// 尤其是「朝门口走的最后几格」会被自己的甩怪反复作废（control.lastRelease.reason 反复是
// "peeled"，人一次次被从门口投送出去）。统一成 6 格后，甩完立刻还在原街区，赶路继续。
const PEEL_DIST = 6;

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

function freshEntry(raw, objectKey) {
  const list = lib.nearbyDoors(raw);
  for (const entry of list) {
    if (entry && entry.objectKey === objectKey) return entry;
  }
  return null;
}

// 门口再往外迈两格的方向（穿门/翻窗后真正踏到室外）。
function outwardTile(fromX, fromY, exit) {
  const dx = exit.x - fromX;
  const dy = exit.y - fromY;
  const len = Math.hypot(dx, dy);
  if (!(len > 0.001)) return { x: exit.x, y: exit.y };
  return {
    x: Math.round(exit.x + (dx / len) * 2),
    y: Math.round(exit.y + (dy / len) * 2),
  };
}

function isOutsideNow(ctx) {
  return lib.playerPos(ctx.raw() || {}).isOutside === true;
}

// 姿态只有一把钥匙：lib.requestStance。技能层绝不直接 yield combat_stance —— 第 65 代实测里
// travel 直接下发 peel_retreat，494ms 就被 preempted、8ms 后又被 clear_pocket 顶掉，整段赶路原地抽搐。
// 它返回 false 不是失败，只代表「同一个姿态已经在跑 / 有别的战斗姿态握着身体 / 距上次切换不足 2.5 秒」。
// 这时：身体还被战斗姿态占着 → 别用 nav_head 抢方向盘，静等一两帧；身体是空的 → 照常赶路。
function* peelIfAllowed(ctx, raw, dir, distance, label) {
  const sent = yield* lib.requestStance(ctx, raw, "peel_retreat", { dir, distance });
  if (sent) {
    if (label) yield ctx.emit(label, "warn");
    return true;
  }
  if (lib.combatLive(ctx.raw() || {})) {
    yield* lib.waitQuiet(ctx, 2);
    return false;
  }
  return false;
}

// 离楼子流程：门口格 nav_goto（楼梯交给导航器）→ 开门/翻窗 → 迈到室外 → 校验 isOutside。
// 门窗口都不行时退到 60Hz peel_retreat（室内会自己找出口，幅度同样只用 PEEL_DIST），仍出不去就带原因返回失败。
function* leaveBuilding(ctx, targetX, targetY) {
  let via = "";
  let lastReason = "附近没有可用的通外门窗";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (isOutsideNow(ctx)) return { ok: true, via: via || "已到室外" };

    const raw = ctx.raw() || {};
    const pos = lib.playerPos(raw);
    const exits = lib.exitCandidates(raw);
    const take = attempt === 0 ? 2 : 3;

    for (let i = 0; i < exits.length && i < take; i += 1) {
      const exit = exits[i];
      const stepZ = exit.sameFloor ? pos.z : exit.z;
      let navRes = yield ctx.call("nav_goto", {
        x: exit.x,
        y: exit.y,
        z: stepZ,
        run: false,
        allowHop: true,
        allowWindow: exit.type === "window",
        threatGuard: true,
        bleedGuard: true,
        timeoutMs: 14000,
        arrivalRadius: 1.4,
      });
      if (!navRes || navRes.ok !== true) {
        navRes = yield ctx.call("nav_approach", { x: exit.x, y: exit.y, z: stepZ, run: false, threatGuard: true });
        if (!navRes || navRes.ok !== true) {
          lastReason = "走不到 " + (exit.type === "door" ? "门" : "窗") + " (" + exit.x + "," + exit.y + ",z" + exit.z + ")";
          continue;
        }
      }

      const fresh = freshEntry(ctx.raw() || {}, exit.objectKey) || exit;
      if (fresh.locked === true && fresh.open !== true) {
        yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "unlock" });
      }
      if (fresh.open !== true) {
        yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "open" });
      }
      if (exit.type === "window") {
        yield ctx.call("climb_window", { objectKey: exit.objectKey });
      }

      const herePos = lib.playerPos(ctx.raw() || {});
      const outTile = outwardTile(herePos.x, herePos.y, exit);
      if (outTile.x !== Math.round(herePos.x) || outTile.y !== Math.round(herePos.y)) {
        yield ctx.call("nav_goto", {
          x: outTile.x,
          y: outTile.y,
          z: exit.z,
          run: false,
          allowHop: true,
          allowWindow: true,
          threatGuard: true,
          bleedGuard: true,
          timeoutMs: 12000,
          arrivalRadius: 1.2,
        });
      }

      if (isOutsideNow(ctx)) {
        via = exit.type === "door" ? "走门离楼" : "翻窗离楼";
        return { ok: true, via };
      }
      lastReason = (exit.type === "door" ? "门" : "窗") + " (" + exit.x + "," + exit.y + ",z" + exit.z + ") 过去了还是没出去";
    }

    if (isOutsideNow(ctx)) return { ok: true, via: via || "已到室外" };

    const escBase = lib.playerPos(ctx.raw() || {});
    const escDir = lib.pickEscapeDir(ctx.raw() || {}, lib.dirBetween(escBase.x, escBase.y, targetX, targetY));
    const peelled = yield* peelIfAllowed(ctx, ctx.raw() || {}, escDir, PEEL_DIST, "门口走不通，交给自动脱离找出口");
    if (isOutsideNow(ctx)) return { ok: true, via: peelled ? "自动脱离找到出口" : "已到室外" };
    lastReason = lastReason + (peelled ? "；自动脱离也没能带出建筑" : "；自动脱离没拿到节奏（姿态闸门未放行）");
  }

  return { ok: false, reason: lastReason };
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
  let leaves = 0;

  // 0) 起步前先判断：人在室内（含楼上）就先离楼，绝不拿 nav_head 在屋里撞墙。
  if (!startPos.isOutside) {
    yield ctx.emit("人在室内，先离楼再赶路", "act");
    const leave = yield* leaveBuilding(ctx, targetX, targetY);
    if (!leave.ok) {
      return ctx.done("离楼失败，赶路没起步：" + leave.reason);
    }
    leaves += 1;
    yield ctx.emit(leave.via + "，开始赶路", "act");
  }

  for (let leg = 0; leg < maxLegs; leg += 1) {
    const raw = ctx.raw() || {};
    const pos = lib.playerPos(raw);
    const remain = lib.dist2d(pos.x, pos.y, targetX, targetY);
    const nowX = pos.x;
    const nowY = pos.y;

    if (remain <= stopDist) {
      return ctx.done("已抵达目标附近 (" + Math.round(nowX) + "," + Math.round(nowY) + ")，共走 " + legsDone + " 段");
    }

    // 途中被推进屋/走进屋里：同样先离楼，而不是继续原地 nav_head。
    if (!pos.isOutside) {
      if (leaves >= 3) {
        return ctx.done("反复进出建筑无法摆脱，停在 (" + Math.round(nowX) + "," + Math.round(nowY) + ")，距目标 " + Math.round(remain) + " 格");
      }
      leaves += 1;
      yield ctx.emit("又进屋了，先出来", "warn");
      const leave = yield* leaveBuilding(ctx, targetX, targetY);
      if (!leave.ok) {
        return ctx.done("被卡在室内出不来：" + leave.reason + "，当前 (" + Math.round(nowX) + "," + Math.round(nowY) + ")");
      }
      stuckLegs = 0;
      continue;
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
      // 闸门返回 false 不是失败：同一姿态在跑 / 别人握着身体 / 切换窗口没到，都不该重下发去顶掉它。
      // 幅度只用 PEEL_DIST(6)：够脱离贴身即可，甩到 20 格外等于把这一整段赶路作废。
      const sent = yield* peelIfAllowed(ctx, raw, escapeDir, PEEL_DIST, "遇怪，先甩开再赶路");
      if (sent) {
        peels += 1;
        continue;
      }
      if (lib.combatLive(ctx.raw() || {})) {
        // 战斗姿态正握着身体：本轮不抢方向盘，让 60Hz 层跑完再继续赶路。
        continue;
      }
      // 身体是空的、闸门只是说「还没到点」：照常走这一段，反射层会在需要时接手。
      yield ctx.emit("姿态闸门暂不放行，先步行拉开", "act");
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

    // 每段都校验真实位移：不只看 ok，看的是真的挪了几格。
    const afterRaw = ctx.raw() || {};
    const afterPos = lib.playerPos(afterRaw);
    const moved = lib.dist2d(nowX, nowY, afterPos.x, afterPos.y);

    if (moved < 2.0) {
      stuckLegs += 1;
      // 连续 2 段几乎没动且人还在室内 → 立刻中止 nav_head 循环，改走离楼流程。
      if (stuckLegs >= 2 && !afterPos.isOutside) {
        const remainAfter = lib.dist2d(afterPos.x, afterPos.y, targetX, targetY);
        if (leaves >= 3) {
          return ctx.done(
            "室内原地兜圈 " + legsDone + " 段（" + stuckLegs + " 段几乎没动）仍出不去，停在 (" +
              Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")，距目标剩 " + Math.round(remainAfter) + " 格"
          );
        }
        leaves += 1;
        yield ctx.emit("在屋里兜圈，改走离楼流程", "warn");
        const leave = yield* leaveBuilding(ctx, targetX, targetY);
        if (!leave.ok) {
          return ctx.done(
            "在屋里兜圈且离楼失败：" + leave.reason + "，停在 (" + Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")"
          );
        }
        stuckLegs = 0;
        yield ctx.emit(leave.via + "，继续赶路", "act");
        continue;
      }
      if (stuckLegs >= 6) {
        const remainStuck = lib.dist2d(afterPos.x, afterPos.y, targetX, targetY);
        return ctx.done(
          "前方受阻无法继续推进，停在 (" + Math.round(afterPos.x) + "," + Math.round(afterPos.y) + ")，距目标 " +
            Math.round(remainStuck) + " 格"
        );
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
