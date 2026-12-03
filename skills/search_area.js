export const SKILL_META = {
  name: "search_area",
  description:
    "Sweep a neighbourhood building by building: pick an unvisited building's exterior:true door/window, walk to it, " +
    "open the door or climb in (climb_window twice), run loot_building indoors, then leave through an exterior exit " +
    "(climb twice + nav_goto one tile outside + verify isOutside). Keeps its own visited{} of building ids so the same " +
    "house is never cleared twice. Stops on: backpack acquired, maxBuildings searched, or 3+ standing zombies within 6 tiles.",
  params: {
    maxBuildings: "how many buildings to fully search (default 6)",
    maxContainers: "containers per building handed to loot_building (default 12)",
    maxItems: "items per building handed to loot_building (default 10)",
  },
};

// 每个动作都「连做两次」的窗口：引擎里第一次 climb_window 经常只挂上窗台/被地面挡住，
// 第二次才是真正翻过去；第二次即使被拒（已经进了屋）也只是 no-op，代价极小。
const ENTER_TRIES = 2;
const LEAVE_ATTEMPTS = 2;

// 一栋楼的稳定身份：优先 buildingId，其次 buildingDefId，最后退到门口格坐标。
// 只拿坐标当 key 的同栋楼会有几扇门就几个 key，所以只在两个 id 都缺失时才用它。
function keyOfEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const bid = entry.buildingId;
  if (bid !== null && bid !== undefined && String(bid) !== "") return "b:" + String(bid);
  const did = entry.buildingDefId;
  if (did !== null && did !== undefined && String(did) !== "") return "d:" + String(did);
  const x = Number(entry.x);
  const y = Number(entry.y);
  if (Number.isFinite(x) && Number.isFinite(y)) return "t:" + Math.round(x) + "," + Math.round(y);
  return null;
}

function sameBuildingAs(entry, pos) {
  if (!entry || !pos) return false;
  if (
    pos.buildingId !== null && pos.buildingId !== undefined &&
    entry.buildingId !== null && entry.buildingId !== undefined
  ) {
    return String(entry.buildingId) === String(pos.buildingId);
  }
  if (
    pos.buildingDefId !== null && pos.buildingDefId !== undefined &&
    entry.buildingDefId !== null && entry.buildingDefId !== undefined
  ) {
    return String(entry.buildingDefId) === String(pos.buildingDefId);
  }
  return false;
}

// 「下一栋」的入口：只认 exterior:true（通外），跳过已访问的楼，也跳过人当前所在这一栋。
// 顺带把「人就在这栋里」的门窗记成已访问，免得出来以后又一头扎回同一栋。
function pickEntry(raw, visited) {
  const pos = lib.playerPos(raw);
  const entries = lib.entryCandidates(raw); // 已按 门(开)→门→窗 排序，同档按距离
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.exterior !== true) continue;
    const key = keyOfEntry(entry);
    if (key !== null && visited[key] === true) continue;
    if (sameBuildingAs(entry, pos)) {
      if (key !== null) visited[key] = true;
      continue;
    }
    return { entry, key };
  }
  return null;
}

function freshDoor(raw, objectKey) {
  const list = lib.nearbyDoors(raw);
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (entry && entry.objectKey === objectKey) return entry;
  }
  return null;
}

// 从当前位置朝开口外侧再迈两格（穿门/翻窗后真正踏到室外的那一格）。
function outwardTile(fromX, fromY, exit) {
  const dx = exit.x - fromX;
  const dy = exit.y - fromY;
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

function hasBackBag(raw) {
  const state = (raw && raw.state) || {};
  const bag = state.backBag;
  if (bag && typeof bag === "object") {
    const cap = Number(bag.capacity);
    if (Number.isFinite(cap)) return cap >= 5;
    return true;
  }
  return lib.currentBackBag(raw) !== null;
}

// ── 进屋 ────────────────────────────────────────────────────────────────────
// 走到入口格 → （锁门先解锁）开门 → 门用 nav_enter，窗用 climb_window 连两次。
// 翻完还在室外且窗口给了里侧格，就再 nav_goto 一步进屋（insideSquare 有时与窗同格，跳过）。
function* enterBy(ctx, entry) {
  const navRes = yield ctx.call("nav_goto", {
    x: entry.x,
    y: entry.y,
    z: entry.z,
    run: false,
    allowHop: true,
    allowWindow: entry.type === "window",
    threatGuard: true,
    bleedGuard: true,
    timeoutMs: 16000,
    arrivalRadius: 1.4,
  });
  if (!navRes || navRes.ok !== true) {
    const approach = yield ctx.call("nav_approach", { x: entry.x, y: entry.y, z: entry.z, run: false, threatGuard: true });
    if (!approach || approach.ok !== true) {
      return { ok: false, reason: "走不到入口 (" + Math.round(entry.x) + "," + Math.round(entry.y) + ")" };
    }
  }

  const fresh = freshDoor(ctx.raw() || {}, entry.objectKey) || entry;
  if (fresh.locked === true && fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "unlock" });
  }
  if (fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
  }

  if (entry.type === "door") {
    yield ctx.call("nav_enter", { x: entry.x, y: entry.y, run: false, threatGuard: true });
  } else {
    for (let i = 0; i < ENTER_TRIES; i += 1) {
      yield ctx.call("climb_window", { objectKey: entry.objectKey });
    }
    yield* lib.waitQuiet(ctx, 4);
  }

  if (isOutsideNow(ctx)) {
    const insideX = entry.insideX;
    const insideY = entry.insideY;
    const differs = insideX !== null && insideY !== null &&
      (Math.round(insideX) !== Math.round(entry.x) || Math.round(insideY) !== Math.round(entry.y));
    if (differs) {
      yield ctx.call("nav_goto", {
        x: insideX,
        y: insideY,
        z: entry.z,
        run: false,
        allowHop: true,
        threatGuard: true,
        bleedGuard: true,
        timeoutMs: 8000,
        arrivalRadius: 1.2,
      });
    }
  }
  if (isOutsideNow(ctx)) {
    return { ok: false, reason: "开门/翻窗后仍在室外" };
  }
  return { ok: true, key: keyOfEntry(entry) };
}

// ── 离楼 ────────────────────────────────────────────────────────────────────
// 只用 lib.exteriorExits（exterior:true 的通外开口）。门比窗优先、同层优先。
// 顺序：走到开口 → 解锁/开 → 窗连翻两次 → nav_goto 到窗外/门外两格 → 读 state.isOutside 复核。
// 复核不过就换下一个开口，两轮都没出去就带原因返回失败，由调用方决定不再恋战。
function* leaveBuilding(ctx) {
  let lastReason = "附近没有可用通外门窗";
  for (let attempt = 0; attempt < LEAVE_ATTEMPTS; attempt += 1) {
    if (isOutsideNow(ctx)) return { ok: true, via: "已在室外" };

    const exits = lib.exteriorExits(ctx.raw() || {});
    const take = attempt === 0 ? 2 : 3;

    for (let i = 0; i < exits.length && i < take; i += 1) {
      const exit = exits[i];
      if (isOutsideNow(ctx)) return { ok: true, via: "已在室外" };

      const navRes = yield ctx.call("nav_goto", {
        x: exit.x,
        y: exit.y,
        z: exit.z,
        run: false,
        allowHop: true,
        allowWindow: exit.type === "window",
        threatGuard: true,
        bleedGuard: true,
        timeoutMs: 14000,
        arrivalRadius: 1.4,
      });
      if (!navRes || navRes.ok !== true) {
        const approach = yield ctx.call("nav_approach", { x: exit.x, y: exit.y, z: exit.z, run: false, threatGuard: true });
        if (!approach || approach.ok !== true) {
          lastReason = "走不到出口 (" + Math.round(exit.x) + "," + Math.round(exit.y) + ")";
          continue;
        }
      }

      const fresh = freshDoor(ctx.raw() || {}, exit.objectKey) || exit;
      if (fresh.locked === true && fresh.open !== true) {
        yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "unlock" });
      }
      if (fresh.open !== true) {
        yield ctx.call("door_toggle", { objectKey: exit.objectKey, op: "open" });
      }

      if (exit.type === "window") {
        for (let k = 0; k < ENTER_TRIES; k += 1) {
          yield ctx.call("climb_window", { objectKey: exit.objectKey });
        }
        yield* lib.waitQuiet(ctx, 4);
      }

      const herePos = lib.playerPos(ctx.raw() || {});
      const out = outwardTile(herePos.x, herePos.y, exit);
      if (Math.round(herePos.x) !== out.x || Math.round(herePos.y) !== out.y) {
        yield ctx.call("nav_goto", {
          x: out.x,
          y: out.y,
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
        return { ok: true, via: exit.type === "door" ? "走门离楼" : "翻窗离楼" };
      }
      lastReason = (exit.type === "door" ? "门" : "窗") + " (" + Math.round(exit.x) + "," + Math.round(exit.y) + ") 过去了还是没出去";
    }
  }
  return { ok: false, reason: lastReason };
}

function coordsOf(pos) {
  return "(" + Math.round(pos.x) + "," + Math.round(pos.y) + ")";
}

export function* run(params, ctx) {
  const opts = params || {};
  const maxBuildings = Math.max(1, Math.min(20, Math.round(lib.numOf(opts.maxBuildings, 6))));
  const maxContainers = Math.max(1, Math.min(40, Math.round(lib.numOf(opts.maxContainers, 12))));
  const maxItems = Math.max(1, Math.min(25, Math.round(lib.numOf(opts.maxItems, 10))));

  const visited = {};
  let searched = 0;   // 真的进屋搜过的栋数
  let wandered = 0;   // 「附近没有新楼」时的探路次数上限
  let lastReason = "";

  // 硬上限：每栋楼最多花 3 步（找门/进屋 + 搜 + 出楼），绝不允许无限循环。
  const stepLimit = maxBuildings * 3;

  for (let step = 0; step < stepLimit; step += 1) {
    const raw = ctx.raw() || {};
    const pos = lib.playerPos(raw);

    // 终止 1：包到手了，本技能的目标已完成。
    if (hasBackBag(raw)) {
      const bag = lib.currentBackBag(raw);
      return ctx.done(
        "已经有背包（" + (bag && bag.name ? bag.name : "身上背的包") + "），在 " + coordsOf(pos) +
          " 收工；本轮搜了 " + searched + " 栋" + (lastReason ? "；" + lastReason : "")
      );
    }

    // 终止 3：6 格内站着 3 只以上僵尸，街区不是现在该扫的地方。
    const threats = lib.activeThreats(raw);
    const closeCount = threats.standingWithin(6);
    if (closeCount >= 3) {
      return ctx.done(
        "6 格内有 " + closeCount + " 只站立僵尸，先撤；在 " + coordsOf(pos) + "，已搜 " + searched + " 栋" +
          (lastReason ? "；" + lastReason : "")
      );
    }

    // 终止 2：栋数上限。
    if (searched >= maxBuildings) {
      return ctx.done(
        "已搜 " + searched + " 栋（上限 " + maxBuildings + "），停在 " + coordsOf(pos) +
          (lastReason ? "；" + lastReason : "")
      );
    }

    // 半路被困在楼里（反射把人推进来了 / 上一步没走干净）：先出来，这一步不出手找楼。
    if (pos.isOutside !== true) {
      yield ctx.emit("人还在屋里，先出楼再找下一栋", "act");
      const out = yield* leaveBuilding(ctx);
      if (!out.ok) {
        lastReason = "室内出不来：" + out.reason;
        break;
      }
      continue;
    }

    const pick = pickEntry(raw, visited);
    if (pick === null) {
      if (wandered >= 2) {
        lastReason = lastReason || "附近没有没搜过的建筑门窗";
        break;
      }
      wandered += 1;
      const dir = lib.nearestLandmarkDir(raw, []) || lib.pickEscapeDir(raw, null);
      yield ctx.emit("这一片没有没搜过的门窗，往 " + dir + " 走一段找新楼", "act");
      yield ctx.call("nav_head", {
        dir,
        dist: 14,
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: true,
        bleedGuard: true,
      });
      continue;
    }

    const entry = pick.entry;
    if (pick.key !== null) visited[pick.key] = true;
    yield ctx.emit(
      "第 " + (searched + 1) + " 栋：去 " + coordsOf(entry) + " 的" + (entry.type === "door" ? "门" : "窗"),
      "act"
    );

    const entered = yield* enterBy(ctx, entry);
    if (!entered.ok) {
      lastReason = "进不去 " + coordsOf(entry) + "：" + entered.reason;
      yield ctx.emit(lastReason + "，换下一栋", "warn");
      continue;
    }

    searched += 1;
    yield ctx.emit("进屋了，开始翻柜子", "act");
    const lootRes = yield ctx.call("loot_building", { maxContainers, maxItems });
    if (!lootRes || lootRes.ok === false) {
      lastReason = "楼里搜刮没跑成功";
    }

    const out = yield* leaveBuilding(ctx);
    if (!out.ok) {
      // 出不去就别在楼里耗着：这栋已记 visited，跳出循环收工（下一步交给前台决定）。
      lastReason = "搜完出不来：" + out.reason;
      yield ctx.emit("这栋出不来，先记下不再恋战", "warn");
      break;
    }
    yield ctx.emit(out.via + "，换下一栋", "gain");
  }

  const endPos = lib.playerPos(ctx.raw() || {});
  const bag = lib.currentBackBag(ctx.raw() || {});
  return ctx.done(
    "扫街收工：" + coordsOf(endPos) + "，进屋搜了 " + searched + " 栋" +
      (bag ? "，已背 " + (bag.name || "背包") : "，还没搞到背包") +
      (lastReason ? "；最后情况：" + lastReason : "")
  );
}
