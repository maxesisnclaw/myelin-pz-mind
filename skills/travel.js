export const SKILL_META = {
  name: "travel",
  description:
    "Walk quietly (run:false) to target coordinates or along a heading, dodging zombies via sector clearance " +
    "and delegating close packs to 60Hz peel_retreat before resuming. Every combat stance goes through " +
    "lib.requestStance (the skill-side gate): a false answer is NOT a failure, it just means someone already " +
    "holds the stance or the switch window has not elapsed, so the walk carries on. Indoors (including upper " +
    "floors) it first runs a leave-building flow that only accepts lib.exteriorExits (exterior:true openings): " +
    "every opening is screened by lib.exitSafetyPlan (zombies with sameBuilding!==true only) BEFORE the door is " +
    "opened or the window climbed — a crowded opening is skipped, and when every opening is crowded the skill " +
    "refuses to step outside at all and stops inside with reason '外面尸群太密，留在屋里'. Only then does it walk " +
    "to the opening, open/climb it, step to the tile outside and verify isOutside. When the 5-tile door snapshot " +
    "holds no exterior opening it treats lib.interiorWaypoints (interior doors on the same floor) purely as " +
    "walking beacons, shifts position and re-reads the snapshot, descending a floor when no beacon is left; if " +
    "that still finds nothing it fails with an explicit reason instead of opening an interior door and pretending " +
    "it is an exit. Two nav_head legs with <2 tiles of real displacement while still indoors also force that " +
    "flow instead of spinning. stopNearBuilding:true stops once another building's door/window is reachable, " +
    "after skipLegs.",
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
// \"peeled\"，人一次次被从门口投送出去）。统一成 6 格后，甩完立刻还在原街区，赶路继续。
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

// 门外那一格：优先用 insideSquare 反推门/窗的朝向（outside = 门 − 里侧格，延伸两格），
// 只有里侧格缺失时才退回「从当前位置朝开口方向继续延伸」。旧版只用后一种，
// 人站在门侧后方时算出来的「外面」会落在墙里，然后 isOutside 复核永远不过。
function outwardTile(fromX, fromY, exit) {
  let dx = NaN;
  let dy = NaN;
  const insideX = Number(exit.insideX);
  const insideY = Number(exit.insideY);
  if (Number.isFinite(insideX) && Number.isFinite(insideY)) {
    dx = exit.x - insideX;
    dy = exit.y - insideY;
  }
  if (!(Math.hypot(dx, dy) > 0.001)) {
    dx = exit.x - fromX;
    dy = exit.y - fromY;
  }
  const len = Math.hypot(dx, dy);
  if (!(len > 0.001)) return { x: Math.round(exit.x), y: Math.round(exit.y) };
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

// ── 离楼 ───────────────────────────────────────────────────────────────────
// 出口只有一张表：lib.exteriorExits（exterior:true 的通外门 / 可攀外窗）。
// 第 68 代在 z1 被内部门坑掉 10 个游戏小时：旧 lib.exitCandidates 把 exterior:false 的内部门
// 排在 bucket 3/4 里当出口，travel 于是 nav_goto 到内部门格 → 开门 → 朝外迈两格 —— 当然还在楼里，
// 而同一帧真正的通外门在一楼 z0，压根不在 5 格半径内。技能这边必须逐条照做 lib/doors.js 的铁律：
//   1) 快照里有通外开口 → 先过门外尸群闸（lib.exitSafetyPlan），逐个试（门先于窗、同层先于跨层），
//      开门/翻窗后真的走到门外格，再读 state.isOutside 复核；失败的开口按 objectKey 记账，
//      不在原地反复撞同一扇。
//   2) 一扇通外开口都没有 → 内部门只当路标（lib.interiorWaypoints）：nav_goto 到最近的
//      内部门/走廊格，换个位置重新拍门窗快照再查；同层路标走完了还查不到，就下一层楼再查
//      （通外门基本都在 z0）。
//   3) 路标走到头、楼层下到底、仍然没有通外开口 → 明确失败返回原因。绝不拿内部门当出口去开门，
//      更不会朝着内部门「往外迈两步」假装出楼。
//
// ── 第 73 代：出门前必须数一眼门外（本文件最重要的一条闸）────────────────────────
// 实测死因：角色躲在 hall（墙外 15 只，隔墙安全），离楼流程因为上面第 68 代的老 bug 找不到通外门，
// 反复开内部门在大厅/卫生间之间撞了 60 秒，最后一步踏到室外 (2099,6004)，15 只僵尸就在 0.2 格内，
// 7 口咬伤感染致死。挑对出口只是必要条件 —— 还必须回答「门外现在站着什么」：
// 屋里隔墙是安全的，门外是开阔地，同一个距离数值在推门那一刻就从「隔墙」变成「被围」。
// 所以每扇通外开口在真正开门/翻窗前都要过 lib.exitSafetyPlan(raw, exit)：
//   · safe    → 照常开门/翻窗/走到门外；
//   · crowded → 这道门根本不下发（连走过去都不去，免得站在门槛上），换下一个通外开口；
//   · 全部 crowded → 直接失败返回 { ok:false, reason:"外面尸群太密，留在屋里" }，绝不硬走出去。
// 闸门的统计只数 sameBuilding !== true 的僵尸（同栋隔墙邻居算进来，人就永远不敢出门）。
// 而且闸门判两次：走到开口以后、真正开门之前再判一次 —— 走这几格的时间里尸群是会动的。
const LEAVE_ROUNDS = 4;       // 最多几轮「试开口 / 换位置再查」
const LEAVE_TAKE_FIRST = 2;   // 第一轮试几个通外开口
const LEAVE_TAKE_MORE = 3;    // 之后每轮试几个
const CROWDED_REFUSAL = "外面尸群太密，留在屋里";

function safetyOf(ctx, exit) {
  return lib.exitSafetyPlan(ctx.raw() || {}, exit);
}

// 试一扇通外门/窗：先过门外尸群闸 → 走到 → （再判一次）→ 解锁/开 → 窗连翻两次 → 走到门外格 → 复核。
// 返回 { ok:true } / { ok:false, crowded:true, why } / { ok:false, why }。
function* tryExteriorExit(ctx, exit) {
  const label = exit.type === "door" ? "门" : "窗";
  const at = "(" + Math.round(exit.x) + "," + Math.round(exit.y) + ",z" + exit.z + ")";

  const gate = safetyOf(ctx, exit);
  if (gate.crowded) {
    // 连走过去都不去：站在门槛上等尸群贴脸是最差的位置，直接换下一个开口。
    return { ok: false, crowded: true, why: at + " " + label + "外" + gate.reason };
  }

  const pos = lib.playerPos(ctx.raw() || {});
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
      return { ok: false, why: "走不到通外" + label + " " + at };
    }
  }

  // 走到门口了，开门之前再判一次：这几格路走过去要好几秒，尸群会动。
  const regate = safetyOf(ctx, exit);
  if (regate.crowded) {
    return { ok: false, crowded: true, why: at + " " + label + "外" + regate.reason };
  }

  const fresh = freshEntry(ctx.raw() || {}, exit.objectKey) || exit;
  if (fresh.locked === true && fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "unlock" });
  }
  if (fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "open" });
  }
  if (exit.type === "window") {
    // 引擎里第一次 climb_window 经常只挂上窗台，第二次才真翻过去；第二次被拒也只是 no-op。
    yield ctx.call("climb_window", { objectKey: exit.objectKey });
    yield ctx.call("climb_window", { objectKey: exit.objectKey });
    yield* lib.waitQuiet(ctx, 2);
  }

  if (isOutsideNow(ctx)) {
    return { ok: true, via: exit.type === "door" ? "走通外门离楼" : "翻外窗离楼" };
  }

  // 迈出门槛之前的最后一道闸：门已经开了，但人还在门里 —— 这一步决定生死。
  const lastGate = safetyOf(ctx, exit);
  if (lastGate.crowded) {
    return { ok: false, crowded: true, why: at + " " + label + "开了，但" + lastGate.reason };
  }

  const herePos = lib.playerPos(ctx.raw() || {});
  const outTile = outwardTile(herePos.x, herePos.y, exit);
  if (Math.round(herePos.x) !== outTile.x || Math.round(herePos.y) !== outTile.y) {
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
    return { ok: true, via: exit.type === "door" ? "走通外门离楼" : "翻外窗离楼" };
  }
  return { ok: false, why: "通外" + label + " " + at + " 开了、也走到门外格，isOutside 仍为 false" };
}

// 楼内换位置：只借内部门/走廊当路标（lib.interiorWaypoints，永远不当出口）。
// 返回 { moved, how }；moved=false 就代表「楼里已经没地方可换」，由调用方明确失败。
function* shiftInside(ctx, visitedSpots) {
  const raw = ctx.raw() || {};
  const pos = lib.playerPos(raw);

  let aim = null;
  const marks = lib.interiorWaypoints(raw);
  for (let i = 0; i < marks.length; i += 1) {
    const mark = marks[i];
    const key = Math.round(mark.x) + "," + Math.round(mark.y) + ",z" + Math.round(mark.z);
    if (visitedSpots[key] === true) continue;
    if (lib.dist2d(mark.x, mark.y, pos.x, pos.y) < 1.2) {
      visitedSpots[key] = true; // 脚下这扇门没有信息量，换下一扇
      continue;
    }
    aim = mark;
    visitedSpots[key] = true;
    break;
  }

  if (aim !== null) {
    const at = "(" + Math.round(aim.x) + "," + Math.round(aim.y) + ",z" + Math.round(aim.z) + ")";
    const res = yield ctx.call("nav_goto", {
      x: aim.x,
      y: aim.y,
      z: aim.z,
      run: false,
      allowHop: true,
      allowWindow: false,
      threatGuard: true,
      bleedGuard: true,
      timeoutMs: 14000,
      arrivalRadius: 1.4,
    });
    let after = lib.playerPos(ctx.raw() || {});
    if (!res || res.ok !== true || lib.dist2d(after.x, after.y, pos.x, pos.y) < 1.0) {
      // 内部门可能关着/贴墙，nav_goto 到门格会失败：退成「走到门边伸手可及」也行，
      // 只要人真的挪了，下一帧的 5 格快照就是新的。
      yield ctx.call("nav_approach", { x: aim.x, y: aim.y, z: aim.z, run: false, threatGuard: true });
      after = lib.playerPos(ctx.raw() || {});
    }
    const moved = lib.dist2d(after.x, after.y, pos.x, pos.y);
    if (moved >= 1.0 || after.z !== pos.z) {
      return { moved: true, how: "沿楼内路标挪到 " + at + "（" + Math.round(moved * 10) / 10 + " 格）" };
    }
    return { moved: false, how: "走不到楼内路标 " + at + "（挪动 " + Math.round(moved * 10) / 10 + " 格）" };
  }

  if (pos.z > 0) {
    // 同层一扇内门路标都没有：先下楼（楼梯由导航器自己找），通外门基本都在 z0。
    const res = yield ctx.call("nav_goto", {
      x: pos.x,
      y: pos.y,
      z: pos.z - 1,
      run: false,
      threatGuard: true,
      bleedGuard: true,
      timeoutMs: 16000,
      arrivalRadius: 1.6,
    });
    const after = lib.playerPos(ctx.raw() || {});
    if (after.z < pos.z) return { moved: true, how: "下到 z" + after.z };
    const ok = res && res.ok === true;
    return { moved: false, how: ok ? "导航说下楼成功但人还在 z" + after.z : "找不到下楼的楼梯" };
  }

  return { moved: false, how: "楼内已经没有可走的内部门/走廊路标" };
}

function* leaveBuilding(ctx, targetX, targetY) {
  const tried = {};          // 试过的通外开口（objectKey），不在同一扇上反复撞
  const visitedSpots = {};   // 走过的楼内路标
  let lastReason = "5 格内没有通外门窗";
  let shifts = 0;

  for (let round = 0; round < LEAVE_ROUNDS; round += 1) {
    if (isOutsideNow(ctx)) {
      return { ok: true, via: shifts > 0 ? "换过 " + shifts + " 处楼内路标后已到室外" : "已到室外" };
    }

    const raw = ctx.raw() || {};
    const exits = lib.exteriorExits(raw);
    const fresh = [];
    for (let i = 0; i < exits.length; i += 1) {
      if (tried[exits[i].objectKey] !== true) fresh.push(exits[i]);
    }

    let crowdedSeen = 0;
    let crowdedWhy = "";
    let attemptedSafe = false;

    if (fresh.length > 0) {
      // 先按门外尸群把开口分两拨：安全的先试，拥挤的连走过去都不去。
      const safeExits = [];
      for (let i = 0; i < fresh.length; i += 1) {
        const exit = fresh[i];
        const gate = safetyOf(ctx, exit);
        if (gate.crowded) {
          crowdedSeen += 1;
          crowdedWhy = gate.reason;
          continue;
        }
        safeExits.push(exit);
      }

      const take = round === 0 ? LEAVE_TAKE_FIRST : LEAVE_TAKE_MORE;
      for (let i = 0; i < safeExits.length && i < take; i += 1) {
        const exit = safeExits[i];
        tried[exit.objectKey] = true;
        attemptedSafe = true;
        const attempt = yield* tryExteriorExit(ctx, exit);
        if (attempt.ok) {
          return {
            ok: true,
            via: attempt.via + (shifts > 0 ? "（先在楼内换了 " + shifts + " 处路标）" : ""),
          };
        }
        if (attempt.crowded) {
          crowdedSeen += 1;
          crowdedWhy = attempt.why;
        } else {
          lastReason = attempt.why;
        }
        if (isOutsideNow(ctx)) return { ok: true, via: "已在室外" };
      }

      // 门外的路已经不通了：一扇安全的都没试过（全被尸群判死）就绝不硬走出去，
      // 也不为了找别的开口在楼里绕 —— 门外是同一片街，绕过去还是同一群僵尸。
      if (!attemptedSafe && crowdedSeen > 0) {
        const here = lib.playerPos(ctx.raw() || {});
        return {
          ok: false,
          reason:
            CROWDED_REFUSAL + "（" + crowdedSeen + " 扇通外开口全部被门外的尸群挡死：" + crowdedWhy + "），停在 (" +
            Math.round(here.x) + "," + Math.round(here.y) + ",z" + here.z + ")",
        };
      }
      // 这一轮的通外开口都试过了还没出去：换个位置再拍快照（可能还有别的开口在 5 格外）。
    } else {
      const doors = lib.nearbyDoors(raw).length;
      lastReason =
        "5 格内没有通外门窗（快照里 " + doors + " 扇门全是 exterior:false 的内部门）";
    }

    const shift = yield* shiftInside(ctx, visitedSpots);
    if (isOutsideNow(ctx)) {
      return { ok: true, via: shifts > 0 ? "换过 " + shifts + " 处楼内路标后已到室外" : "已到室外" };
    }
    if (!shift.moved) {
      const stuck = lib.playerPos(ctx.raw() || {});
      return {
        ok: false,
        reason:
          lastReason + "；楼内路标也走到头了（" + shift.how + "），停在 (" +
          Math.round(stuck.x) + "," + Math.round(stuck.y) + ",z" + stuck.z + ")，不再拿内部门当出口",
      };
    }
    shifts += 1;
    yield ctx.emit("楼里查不到通外门窗，" + shift.how + "，在新位置重拍门窗快照", "act");
  }

  const endPos = lib.playerPos(ctx.raw() || {});
  return {
    ok: false,
    reason:
      lastReason + "；在楼内换了 " + shifts + " 处路标仍没找到通外门窗，停在 (" +
      Math.round(endPos.x) + "," + Math.round(endPos.y) + ",z" + endPos.z + ")",
  };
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
  //    离楼被门外尸群拦下（leave.refusedInside）就停在屋里等 —— 墙里比街上安全得多。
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
