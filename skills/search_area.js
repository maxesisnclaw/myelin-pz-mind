export const SKILL_META = {
  name: "search_area",
  description:
    "Sweep a neighbourhood building by building: pick an unvisited building's exterior:true door/window, walk to it, " +
    "open the door or climb in (climb_window twice), run loot_building indoors, then leave through an exterior exit " +
    "(screened by lib.exitSafetyPlan, see leaveBuilding). Visited buildings and blocked door/window keys live in " +
    "MODULE-LEVEL tables, so they survive across run() calls — a fresh run no longer forgets that this house was " +
    "already cleared or that this door cannot be entered. Because state.buildingId is null while outdoors, the " +
    "building identity check alone cannot tell 'this is the house I just left', so the skill additionally remembers " +
    "the last building it entered or left (ids + door tile) and skips any candidate of that building within 6 tiles; " +
    "wander hops also refuse to aim straight back at that door. A door/window that swallows 3 entry attempts is " +
    "written into blocked and the skill takes a small wander hop instead of being dragged back to the same doorway. " +
    "The last few tiles into a confirmed exterior door/window use a short dash (run:true, threatGuard:false) via " +
    "lib.entryDashPlan so nav's 4.5-tile threat abort cannot bounce the player out of the doorway; long legs stay " +
    "quiet with threatGuard:true. Leaving is gated: every exterior opening is screened BEFORE the door opens or the " +
    "window is climbed, counting only zombies with sameBuilding!==true (neighbours behind this building's walls are " +
    "ignored); a crowded opening is skipped for the next exterior opening, and when every one of them is crowded the " +
    "skill refuses to step outside and reports '外面尸群太密，留在屋里' from inside. The exit candidate list is EVERY " +
    "exterior:true opening in the doors snapshot — the snapshot itself is the radius cap, there is no extra fixed " +
    "tile cut, so an exterior door the bridge already reported can never be thrown away a second time by the skill. " +
    "A window only counts as an exit when climbable===true (locked + climbable:false windows cannot be climbed); a " +
    "locked door must be openable (haveKey / canUnlock). Floor is an ordering preference (same floor first, basis " +
    "z = max(own floor, door floor) just like lib.exitSafetyPlan), never a hard reject. With no usable exterior " +
    "opening it walks to lib.interiorWaypoints beacons and re-reads the snapshot — interior doors are beacons, never " +
    "exits — and only then gives up, reporting the nearest exterior opening's distance + objectKey from the snapshot " +
    "so the next generation can see what was actually there. When there is no entry candidate the skill takes SHORT " +
    "hops (5 tiles per hop, hard cap 6, lib.nearestExplorableLandmark as the aiming point: junkyards with 0 containers " +
    "are excluded) and re-picks after EVERY hop. Stops on: backpack acquired, maxBuildings searched, or 3+ standing " +
    "zombies within 6 tiles unless a dasheable entrance is right there.",
  params: {
    maxBuildings: "how many buildings to fully search (default 6)",
    maxContainers: "containers per building handed to loot_building (default 12)",
    maxItems: "items per building handed to loot_building (default 10)",
  },
};

// 每个动作都「连做两次」的窗口：引擎里第一次 climb_window 经常只挂上窗台/被地面挡住，
// 第二次才是真正翻过去；第二次即使被拒（已经进了屋）也只是 no-op，代价极小。
const ENTER_TRIES = 2;
const LEAVE_ATTEMPTS = 3;

// ── 探路额度：小步走，多走几段 ────────────────────────────────────────────────
// 硬事实：原始 doors 快照是固定 5 格半径（实测 doors.radius = 5）。人站在空地/街心时
// doors.doors 直接是空数组，pickEntry 必然 null —— 这不是「这一片没楼」，只是「五格内没楼」。
//
// 第 69 代实测就是这么把整代走废的：
//   从 (2152,6088) 起，每段 nav_head 走 14 格，于是那 14 格之内协程看不到任何新快照，
//   路过好几排民居 doors 候选一次都没冒出来，人一路被推到 (2081,6053) 的空街，
//   半小时一栋楼没进。步长长于快照半径 = 走过去的房子全都在盲区里。
//
// 现在的规则只有一条：每段的步长必须小于等于快照半径那一档 —— 走 5 格就回到循环顶部，
// 重读 5 格门窗快照、重新 pickEntry，任何一栋房子只要进半径就立刻被抓住。
// 步数不够就多给几段：WANDER_LIMIT 24 段 × 5 格 ≈ 120 格的有效行程，
// 而且这 120 格是「边走边挑入口」的，不是闭着眼一口气冲出去。
const WANDER_LIMIT = 24;
const WANDER_HOPS = 5;     // 每段步长：≤ doors 快照半径（5）
const WANDER_HOP_MAX = 6;  // 硬上限，任何一段都不许超过它

// ── 跨 run 持久表（模块顶层，绝不在 run() 里清空）─────────────────────────────
// 第 74 代实测死循环（本代最烧时间的循环，现场 (2151,6095) 室外、15 只僵尸全在 21m 外）：
//   visited{} / blocked{} 原来是 run() 里的局部对象，于是每次重新 run 记忆归零；
//   而人在室外时 state.buildingId === null，pickEntry 里的 sameBuildingAs 判不出
//   「这扇门就是我刚搜完的那栋楼」，出生楼被反复当成「新楼」。control.events 反复是：
//     navigate/goto 到 door:2152,6094 → door_toggle 开门 → navigate/head 出去
//     → door_auto_close 把门带上 → 又被拉回同一个门口……
//   同一个门口来回拉锯几十次，每次收工都是「进屋搜了 0 栋」。
//
// 所以三张表全部提到模块顶层：它们记的是「这座城镇里我试过什么」，不是「这一趟我试过什么」。
//   VISITED —— 真正进屋过 / 刚离开的楼（building key）；
//   BLOCKED —— 确认进不去的门窗（objectKey，跨帧稳定）；
//   STRIKES —— 每个门口累计撞了几次，撞满 STRIKE_LIMIT 就进 BLOCKED。
// 记忆能跨 run，才不会出现「每跑一次就重新往同一个门口撞一趟」的拉锯。
const VISITED = {};   // 楼 key（keyOfEntry）→ true
const BLOCKED = {};   // 开口 key（entryKeyOf）→ true
const STRIKES = {};   // 开口 key → 尝试次数
const STRIKE_LIMIT = 3;

// 「刚离开的楼」记忆：只靠 id 不够（室外 buildingId 是 null），还得记住门口那一格坐标。
//   · RECENT_BUILDING_RADIUS：同一个门口 6 格内 = 还是那栋楼的门口，直接跳过，不把身体拉回去；
//   · RECENT_BUILDING_AVOID：10 格内探路时不许正对着这扇门走（绕 ±1 个方位）。
const RECENT_BUILDING_RADIUS = 6;
const RECENT_BUILDING_AVOID = 10;
const LAST_BLD = { idKey: "", defKey: "", tileKey: "", x: 0, y: 0, z: 0 };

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

// 单个开口的身份：objectKey 最可靠（同一扇门/窗跨帧稳定），没有就退回楼的 key。
function entryKeyOf(entry) {
  if (!entry || typeof entry !== "object") return "";
  if (typeof entry.objectKey === "string" && entry.objectKey !== "") return "o:" + entry.objectKey;
  const key = keyOfEntry(entry);
  return key === null ? "" : key;
}

// 门口格的身份：用来数「同一个门口格撞了几次」。
function tileKeyOf(entry) {
  if (!entry || typeof entry !== "object") return "";
  const x = Number(entry.x);
  const y = Number(entry.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return "";
  return Math.round(x) + "," + Math.round(y) + ",z" + Math.round(Number(entry.z) || 0);
}

// 计「撞了几次」用的 key：objectKey 优先（同一扇门），没有 objectKey 才退回门口格。
function strikeKeyOf(entry) {
  const openKey = entryKeyOf(entry);
  if (openKey !== "") return openKey;
  return tileKeyOf(entry);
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

// ── 「刚离开的楼」记忆的读写 ─────────────────────────────────────────────────
// buildingDefId 是「房型」不是「这一栋」（同款民居共用一个 defId），所以判同一栋时
// 两边都有 buildingId 就只比 buildingId，都没有才退到 defId —— 免得把隔壁同款民居也跳掉。
function rememberBuilding(src, x, y, z) {
  const safe = src && typeof src === "object" ? src : {};
  const bid = safe.buildingId;
  const did = safe.buildingDefId;
  LAST_BLD.idKey =
    bid !== null && bid !== undefined && String(bid) !== "" ? "b:" + String(bid) : "";
  LAST_BLD.defKey =
    did !== null && did !== undefined && String(did) !== "" ? "d:" + String(did) : "";
  LAST_BLD.tileKey = tileKeyOf(safe);
  LAST_BLD.x = lib.numOf(x, lib.numOf(safe.x, 0));
  LAST_BLD.y = lib.numOf(y, lib.numOf(safe.y, 0));
  LAST_BLD.z = Math.round(lib.numOf(z, lib.numOf(safe.z, 0)));
}

function identityMatchesLast(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (LAST_BLD.tileKey === "") return false;
  const bid = entry.buildingId;
  const entryId = bid !== null && bid !== undefined && String(bid) !== "" ? "b:" + String(bid) : "";
  if (entryId !== "" && LAST_BLD.idKey !== "") return entryId === LAST_BLD.idKey;
  const did = entry.buildingDefId;
  const entryDef = did !== null && did !== undefined && String(did) !== "" ? "d:" + String(did) : "";
  if (entryDef !== "" && LAST_BLD.defKey !== "") return entryDef === LAST_BLD.defKey;
  return false;
}

// 这扇开口是不是「我刚进过/刚离开的那栋楼的门口」：同栋 + 离我或离我出来的那扇门 < 6 格。
// 人在室外时 state.buildingId 是 null，sameBuildingAs 判不出来 —— 这条就是补那个缺口的。
function recentlyLeftBuild(entry, pos) {
  if (!identityMatchesLast(entry)) return false;
  const entryX = lib.numOf(entry.x, 0);
  const entryY = lib.numOf(entry.y, 0);
  const here = lib.dist2d(lib.numOf(pos.x, 0), lib.numOf(pos.y, 0), entryX, entryY);
  const fromDoor = lib.dist2d(LAST_BLD.x, LAST_BLD.y, entryX, entryY);
  return Math.min(here, fromDoor) < RECENT_BUILDING_RADIUS;
}

// 「下一栋」的入口：只认 exterior:true（通外），跳过已搜过的楼、跳过进不去的开口，
// 也跳过人当前所在这一栋、以及刚进去/刚出来的那一栋的门口。
// 顺带把「人就在这栋里」的门窗记成已访问，免得出来以后又一头扎回同一栋。
// skipped 只用于给前台写人话理由（为什么这 5 格里没有一扇门可用）。
function pickEntry(raw) {
  const pos = lib.playerPos(raw);
  const entries = lib.entryCandidates(raw); // 已按 门(开)→门→窗 排序，同档按距离
  const skipped = { searched: 0, recent: 0, blocked: 0, inside: 0 };
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!entry || entry.exterior !== true) continue;
    const openKey = entryKeyOf(entry);
    if (openKey !== "" && BLOCKED[openKey] === true) {
      skipped.blocked += 1;
      continue; // 撞够次数/确认进不去的门别再走
    }
    const key = keyOfEntry(entry);
    if (key !== null && VISITED[key] === true) {
      skipped.searched += 1;
      continue;
    }
    if (sameBuildingAs(entry, pos)) {
      if (key !== null) VISITED[key] = true;
      skipped.inside += 1;
      continue;
    }
    if (recentlyLeftBuild(entry, pos)) {
      skipped.recent += 1;
      continue; // 刚搜完/刚出来的那栋楼的门口：不回头
    }
    return { entry, key, skipped };
  }
  return { entry: null, key: null, skipped };
}

// ── 探路方向 ────────────────────────────────────────────────────────────────
// 首选最近「有容器可搜」地标的方向，但下面三种情况会改写它：
//   1) 那个扇区贴脸有实心障碍；
//   2) 那个扇区是尸群扇区（第 72 代实测：sectors.SE zombies=10 / nearestZombie=6.76，
//      人被 peel 甩来甩去，整代一栋楼都没进）；
//   3) 根本没有合格地标（城区边缘整片废车场把民居挤出最近 12 个名字时就是这个场景）。
// 地标方向太凶时不放弃前进，而是先绕一次：lib.pickTravelDir 对僵尸扇区扣分极重，
// 会给出一个「大方向还对、但躲开那片尸群」的相邻方位。绕完还是凶就走 pickCalmDir；
// 全都凶就用绕路方向硬推一段（每段只有 5 格，下一帧立刻重判，代价可控）。
function nearestLandmark(raw) {
  // 只用「有容器可搜」的地标（废车场 0 容器，空手勿去，见 knowledge/engine_facts.md 第 2 条）。
  return lib.nearestExplorableLandmark(raw, []);
}

function dirTooHot(raw, dir) {
  if (!dir) return true;
  const sec = lib.sectorMap(raw)[dir];
  if (!sec) return false; // 没数据就不判死，宁可试一步
  const clear = lib.numOf(sec.clearDist, 20);
  const solid = String(sec.blockedBy || "") === "solid";
  if (solid && clear < 3) return true; // 两步内就是实心墙，推不过去
  const zombies = lib.numOf(sec.zombies, 0);
  const nearZ = Number(sec.nearestZombie);
  if (zombies > 0 && Number.isFinite(nearZ) && nearZ < 6) return true;
  // 密集扇区（3 只以上、最近的还在 9 格内）不往里推：那不是「路过」，那是终点在尸群里。
  if (zombies >= 3 && (!Number.isFinite(nearZ) || nearZ < 9)) return true;
  return false;
}

function wanderDir(raw) {
  const pos = lib.playerPos(raw);
  const mark = nearestLandmark(raw);
  const lmDir = mark
    ? lib.dirBetween(pos.x, pos.y, lib.numOf(mark.x, pos.x), lib.numOf(mark.y, pos.y))
    : lib.nearestLandmarkDir(raw, []);

  if (lmDir && !dirTooHot(raw, lmDir)) return lmDir;

  // 直着对准地标太凶：沿同一大方向绕一次（pickTravelDir 对僵尸扇区扣分很重）。
  let refined = "";
  if (mark) {
    refined = lib.pickTravelDir(raw, lib.numOf(mark.x, 0), lib.numOf(mark.y, 0));
    if (refined && !dirTooHot(raw, refined)) return refined;
  }

  // 没有合格地标可参考（或地标方向整片都是尸群）：挑僵尸最少、有墙能挡的一侧。
  const calm = lib.pickCalmDir(raw, {});
  if (calm && !dirTooHot(raw, calm)) return calm;

  // 再退一步：朝有墙/有门的方向（能早点把视线切断）。
  const shelter = lib.pickShelterDir(raw, {});
  if (shelter && !dirTooHot(raw, shelter)) return shelter;

  // 全都凶：优先用那个「朝地标方向的绕路」，至少还在往目标挪；不行才交回逃生/兜底方向。
  return refined || calm || shelter || lib.pickEscapeDir(raw, null) || "N";
}

// 探路时不许正对着「刚离开的那扇门」走：那正是把身体拉回门口的第一步。
// 只在地标方向恰好等于「回那扇门」时生效，且只转一个方位，不改变大方向。
function avoidLastLeft(raw, dir) {
  if (!dir || LAST_BLD.tileKey === "") return dir;
  const pos = lib.playerPos(raw);
  const gap = lib.dist2d(pos.x, pos.y, LAST_BLD.x, LAST_BLD.y);
  if (!(gap < RECENT_BUILDING_AVOID)) return dir;
  const toward = lib.dirBetween(pos.x, pos.y, LAST_BLD.x, LAST_BLD.y);
  if (!toward || dir !== toward) return dir;
  const right = lib.turnDir(dir, 1);
  if (right && right !== dir && !dirTooHot(raw, right)) return right;
  const left = lib.turnDir(dir, -1);
  if (left && left !== dir && !dirTooHot(raw, left)) return left;
  return lib.turnDir(dir, 2);
}

// 一段探路的真实步长：永远 ≤ WANDER_HOP_MAX（≤ 快照半径那一档），不许出现「一步远过眼睛」。
function hopDist(want) {
  const raw = lib.numOf(want, WANDER_HOPS);
  const clamped = Math.min(WANDER_HOP_MAX, raw);
  return Math.max(1, Math.round(clamped));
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

function round1(value) {
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num * 10) / 10 : value;
}

// ── 小步探路（一段 5 格，走完立刻重看门窗）────────────────────────────────────
// 抽成协程是因为「门口撞够次数、先离开这一带」也要复用同一套走法，
// 不能另抄一份 nav_head 参数（抄一份 = 以后只改一处，另一处静默漂移）。
function* wanderHop(ctx, raw, label) {
  const dir = avoidLastLeft(raw, wanderDir(raw));
  const mark = nearestLandmark(raw);
  const where = mark && mark.name
    ? "（对准 " + mark.name + " " + Math.round(lib.numOf(mark.distance, 0)) + " 格）"
    : "";
  const dist = hopDist(WANDER_HOPS);
  yield ctx.emit(label + "朝 " + dir + " 走 " + dist + " 格" + where + "，走完立刻重看门窗", "act");
  const walked = yield ctx.call("nav_head", {
    dir,
    dist,
    run: false,
    allowHop: true,
    allowWindow: false,
    threatGuard: true,
    bleedGuard: true,
  });
  if (!walked || walked.ok !== true) {
    // 这个方向推不动（墙/栅栏/路堵），换一条能挣开的路，别在原地白耗一段额度。
    // 同样只走一小步：绕路也要保持「走几步就重看门窗」的节奏。
    const alt = lib.pickEscapeDir(raw, null);
    if (alt && alt !== dir) {
      yield ctx.call("nav_head", {
        dir: alt,
        dist: hopDist(WANDER_HOPS),
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: true,
        bleedGuard: true,
      });
    }
    return false;
  }
  return true;
}

// ── 进屋 ────────────────────────────────────────────────────────────────────
// 走到入口格 → （锁门先解锁）开门 → 门用 nav_enter，窗用 climb_window 连两次。
// 翻完还在室外且窗口给了里侧格，就再 nav_goto 一步进屋（insideSquare 有时与窗同格，跳过）。
//
// ── 第 71 代：最后 8 格改成「短冲刺进屋」─────────────────────────────────────
// 实测死循环（消防局门口 (2074,6264)，门 open:true / locked:false / exterior:true，
// 人就在 1.83 格内，一小时一次都没进屋）：
//   control.events seq 916 与 930 都是 nav_interrupted_threat
//     「two or more standing zombies within 4.5 tiles ahead or closing: walk interrupted」
//   → nav_detour_begin mode=evade + peeled travelled 9.92 tiles（人被推出 20~30 格）
//   → reflex/guard 立刻下发 combat/clear_pocket → preempted → navigate/goto → 又被中止 → 循环。
// 也就是说：nav 自己的 threatGuard（前方 4.5 格内 2 只站立僵尸就中止步行）和 guard 的 peel
// 针对同一批僵尸同时生效，叠成「走到门口就被推出去」的死圈，人永远晾在开阔地里。
// 短距进屋必须反着读：这 8 格就是终点，而「开门进屋 + 随手关门」本身就是最有效的脱战手段
// （墙一挡视线就断，动静也传不过墙）。在门口犹豫的每一秒才是真正的危险。
// 判据全部集中在 lib.entryDashPlan（lib/doors.js）：8 格内 + 已确认可通的外墙门/窗 + 门前确有尸群
// 才返回 dash=true（run:true / threatGuard:false）；长距离赶路、门前没人、锁死封死的开口
// 一律回落到 run:false / threatGuard:true，安静步行。bleedGuard 在任何情况下都是 true。
function* enterBy(ctx, entry) {
  const plan = lib.entryDashPlan(ctx.raw() || {}, entry);
  if (plan.dash) {
    yield ctx.emit(
      "门口有尸群，" + Math.round(plan.distance) + " 格冲刺进屋（这几格关掉导航威胁中止，进屋关门才是真脱战）",
      "act"
    );
  }

  const navRes = yield ctx.call("nav_goto", {
    x: entry.x,
    y: entry.y,
    z: entry.z,
    run: plan.run,
    allowHop: true,
    allowWindow: entry.type === "window",
    threatGuard: plan.threatGuard,
    bleedGuard: true,
    timeoutMs: plan.dash ? 7000 : 16000, // 冲刺必须是短动作，冲不到就退回安静走法
    arrivalRadius: plan.dash ? 1.2 : 1.4,
  });
  if (!navRes || navRes.ok !== true) {
    const approach = yield ctx.call("nav_approach", {
      x: entry.x,
      y: entry.y,
      z: entry.z,
      run: false,
      threatGuard: plan.threatGuard,
    });
    if (!approach || approach.ok !== true) {
      return { ok: false, reason: "走不到入口 (" + Math.round(entry.x) + "," + Math.round(entry.y) + ")" };
    }
  }

  // 抵达即进屋：开门 / 翻窗紧跟着做，绝不在门口站着犹豫（冲刺的噪音已经付出去了，
  // 只有真的跨进门、把门带上，视线和声音才算被墙切断）。
  const fresh = freshDoor(ctx.raw() || {}, entry.objectKey) || entry;
  if (fresh.locked === true && fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "unlock" });
  }
  if (fresh.open !== true) {
    yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
  }

  if (entry.type === "door") {
    yield ctx.call("nav_enter", { x: entry.x, y: entry.y, run: false, threatGuard: plan.threatGuard });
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
        threatGuard: plan.threatGuard, // 已经跨过门槛，别再让 4.5 格中止把人推回街上
        bleedGuard: true,
        timeoutMs: 8000,
        arrivalRadius: 1.2,
      });
    }
  }
  if (isOutsideNow(ctx)) {
    return { ok: false, reason: "开门/翻窗后仍在室外" };
  }
  // 真的进屋了：把这栋楼记成「最近进过的楼」（出来以后靠它 + 6 格判据不再回头）。
  const inside = lib.playerPos(ctx.raw() || {});
  rememberBuilding(entry, entry.x, entry.y, entry.z);
  return { ok: true, key: keyOfEntry(entry), at: { x: inside.x, y: inside.y } };
}

// ── 离楼候选：快照里「所有」exterior:true 的开口，不再有第二道 5 格门槛 ──────────
// 第 N 代实测废掉一整轮（诊所 buildingId 95，人站在室内 hall/office (2086,5907)）：
//   doors 快照里明明有 door:2084,5913,0:2 —— exterior:true、open:false、locked:false、距离 5.4 格，
//   技能却直接收工报「留在室内：5 格内没有通外门窗」。现场用 nav_goto 走到 (2081,5898)
//   就一次出门了，那扇 5.4 格的门完全可用。
// 根因：离楼判定沿用了「5 格半径 = 可用出口」的旧假设（那是 doors 快照自身的半径），
// 桥已经放行的门被技能又扔掉一次。快照本身就是半径上限 —— 桥给几条就看几条，
// 技能不许在上面再叠一层距离闸。
//
// 所以候选只按这三件事筛：
//   1) exterior === true（通外；内部门只当楼内路标，永远不当出口）；
//   2) 楼层：只用排序表达（同层先走、下层其次、上层最后）。
//      基准层取 z = max(自己层, 门口层)，与 lib.exitSafetyPlan 判僵尸层用的是同一个口径；
//      楼层刻意不做硬筛除 —— 「门在 z0、人在 z1」是导航器自己会带楼梯的常规场景；
//   3) 门外尸群：lib.exitSafetyPlan 的拥挤闸门（阈值一个字都不许放宽）。
// 另有两条可通行硬要求（不通就是真的出不去，不是距离问题）：
//   · 窗必须 climbable === true。locked && climbable:false 的窗翻不过去，
//     实测 2081,5901 与 2086,5901 都是这种，绝不能再当出口；
//   · 锁着的门必须能开（haveKey / canUnlock）。
// 返回结构故意与 lib.exteriorExits 同名字段（x/y/z/distance/insideX/insideY/open/locked/...），
// exitAttempt / exitSafetyPlan / outwardTile 直接可用，不用改一行闸门代码。
function openingBlock(entry) {
  if (!entry || typeof entry !== "object") return "不是开口";
  if (entry.exterior !== true) return "不通外";
  const isDoor = entry.type === "door";
  const isWindow = entry.type === "window";
  if (!isDoor && !isWindow) return "不是门窗";
  if (entry.barricaded === true) return "被钉死了";
  const open = entry.open === true;
  const locked = entry.locked === true;
  if (isWindow) {
    // 翻不过去的窗不是出口：lock着 + climbable:false 的窗连窗户纸都捅不破。
    if (entry.climbable !== true) return "窗翻不过去（climbable 不是 true）";
    if (!open && locked && entry.canUnlock !== true) return "窗锁着打不开";
    return "";
  }
  if (!open && locked && entry.haveKey !== true && entry.canUnlock !== true) return "门锁着又没钥匙";
  return "";
}

// 一条原始 doors 条目 → 离楼用的规整对象（不做筛选，只归一并算排序分）。
function shapeExit(entry, pos) {
  const x = Number(entry.x);
  const y = Number(entry.y);
  const exitZ = Math.round(lib.numOf(entry.z, pos.z));
  const inside = entry.insideSquare && typeof entry.insideSquare === "object" ? entry.insideSquare : null;
  const insideX = inside ? Number(inside.x) : NaN;
  const insideY = inside ? Number(inside.y) : NaN;
  const open = entry.open === true;
  const locked = entry.locked === true;
  const sameFloor = exitZ === pos.z;
  const distance = lib.numOf(entry.distance, lib.dist2d(pos.x, pos.y, x, y));
  // 排序：门(0) 先于 窗(20)，同层(0) 先于上下层(+10)，关着的锁门(+3)，然后按距离。
  const tier = (entry.type === "door" ? 0 : 20) + (sameFloor ? 0 : 10) + (!open && locked ? 3 : 0);
  return {
    objectKey: entry.objectKey,
    type: entry.type,
    open,
    locked,
    exterior: true,
    climbable: entry.climbable === true,
    barricaded: entry.barricaded === true,
    haveKey: entry.haveKey === true,
    canUnlock: entry.canUnlock === true,
    x,
    y,
    z: exitZ,
    insideX: Number.isFinite(insideX) ? insideX : null,
    insideY: Number.isFinite(insideY) ? insideY : null,
    distance,
    sameFloor,
    tier,
    score: tier * 100 + Math.min(distance, 40),
  };
}

// 离楼唯一候选表：快照里每一条 exterior:true 且真的能过的开口，按 门→窗 / 同层→上下层 / 近→远 排序。
function exteriorExitCandidates(raw) {
  const pos = lib.playerPos(raw);
  const list = lib.nearbyDoors(raw);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.objectKey !== "string" || entry.objectKey === "") continue;
    if (openingBlock(entry) !== "") continue;
    if (!Number.isFinite(Number(entry.x)) || !Number.isFinite(Number(entry.y))) continue;
    out.push(shapeExit(entry, pos));
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

// 快照里「最近的一条 exterior:true 开口」——包括不能用的那些（翻不过去的窗、锁死的门）。
// 只用于收工文案：下一代看到「最近的通外开口距离 X 格 / objectKey / 为什么不能用」，
// 就知道到底是快照里真的没有门，还是被某条可通行要求挡掉了。
function nearestExteriorOpening(raw) {
  const pos = lib.playerPos(raw);
  const list = lib.nearbyDoors(raw);
  let best = null;
  for (let i = 0; i < list.length; i += 1) {
    const entry = list[i];
    if (!entry || typeof entry !== "object") continue;
    if (entry.exterior !== true) continue;
    const x = lib.numOf(entry.x, pos.x);
    const y = lib.numOf(entry.y, pos.y);
    const distance = lib.numOf(entry.distance, lib.dist2d(pos.x, pos.y, x, y));
    if (best === null || distance < best.distance) {
      best = {
        objectKey: typeof entry.objectKey === "string" ? entry.objectKey : "(这条没有 objectKey)",
        type: entry.type,
        x,
        y,
        z: Math.round(lib.numOf(entry.z, pos.z)),
        distance,
        block: openingBlock(entry),
      };
    }
  }
  return best;
}

// 收工文案里的那一句「快照里最近的通外开口是……」。
function nearestExteriorText(raw) {
  const near = nearestExteriorOpening(raw);
  const radius = lib.numOf(raw && raw.doors && raw.doors.radius, NaN);
  const scope = Number.isFinite(radius) ? "，doors 快照半径 " + radius + " 格" : "";
  if (near === null) return "快照里一条 exterior:true 的开口都没有" + scope;
  const why = near.block === "" ? "（可用）" : "，但它" + near.block;
  return "快照里最近的通外开口是 " + near.objectKey + "，距离 " + round1(near.distance) + " 格" + why + scope;
}

// ── 离楼 ────────────────────────────────────────────────────────────────────
// 出口只有一张表：exteriorExitCandidates（快照里全部 exterior:true 的通外开口，见上）。
//
// ── 第 73 代：出门前必须数一眼门外 ───────────────────────────────────────────
// 实测死因：角色躲在 hall（墙外 15 只，隔墙安全），离楼流程找不到通外门，反复开内部门在
// 大厅/卫生间之间撞了 60 秒，最后一步踏到室外 (2099,6004)，15 只僵尸就在 0.2 格内，
// 7 口咬伤感染致死。教训：挑对出口只是必要条件，真正致命的是「没人在出门前问一句门外站着什么」。
// 屋里隔墙是安全的，门外是开阔地 —— 同一个距离数值，在推门那一刻从「隔墙」变成「被围」。
// 所以每扇通外开口都要过 lib.exitSafetyPlan(raw, exit)（只数 sameBuilding !== true 的僵尸，
// 本栋隔墙邻居不算威胁，否则人永远不敢出门）：
//   · safe    → 走过去、开门/翻窗、踏到门外格、复核 isOutside；
//   · crowded → 这道门连走过去都不去（站在门槛上等尸群贴脸是最差的位置），换下一扇通外开口；
//   · 全部 crowded → 直接返回 { ok:false, crowded:true, reason:"外面尸群太密，留在屋里" }，
//                    绝不硬走出去，也不为了找别的开口在楼里绕（门外是同一片街、同一群僵尸）。
// 闸门判两次：走到门口、真正开门之前再判一次（走这几格要好几秒，尸群会动）；开门之后、
// 迈出门槛之前还有第三次。
//
// 一条可用通外开口都没有时（注意：不是「5 格内没有」），只借 lib.interiorWaypoints（同层内部门）
// 当路标换个位置重拍快照，同层路标走完了就下一层楼再查；内部门永远不当出口去开门。
// 走完路标仍然一条都没有才收工，收工文案必须带上「快照里最近的通外开口距离与 objectKey」，
// 否则下一代只看到「留在室内」四个字，根本不知道是有门但翻不过去、还是快照里真的空。
const CROWDED_REFUSAL = "外面尸群太密，留在屋里";

// 试一扇通外门/窗。返回 { ok } / { ok:false, crowded:true, why } / { ok:false, why }。
function* exitAttempt(ctx, exit) {
  const label = exit.type === "door" ? "门" : "窗";
  const at = "(" + Math.round(exit.x) + "," + Math.round(exit.y) + ")";

  const gate = lib.exitSafetyPlan(ctx.raw() || {}, exit);
  if (gate.crowded) {
    return { ok: false, crowded: true, why: at + " " + label + "外" + gate.reason };
  }

  const herePos = lib.playerPos(ctx.raw() || {});
  const gap = lib.dist2d(herePos.x, herePos.y, exit.x, exit.y);
  yield ctx.emit(
    "从 " + at + " 的" + label + "出楼（" + round1(gap) + " 格，" + gate.reason + "）",
    "act"
  );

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
      return { ok: false, why: "走不到出口 " + at };
    }
  }

  // 到门口了，开门之前再判一次。
  const regate = lib.exitSafetyPlan(ctx.raw() || {}, exit);
  if (regate.crowded) {
    return { ok: false, crowded: true, why: at + " " + label + "外" + regate.reason };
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

  if (isOutsideNow(ctx)) {
    rememberLeaving(exit);
    return { ok: true, via: exit.type === "door" ? "走门离楼" : "翻窗离楼" };
  }

  // 迈出门槛之前的最后一道闸：门已经开了，但人还在门里 —— 这一步决定生死。
  const lastGate = lib.exitSafetyPlan(ctx.raw() || {}, exit);
  if (lastGate.crowded) {
    return { ok: false, crowded: true, why: at + " " + label + "开了，但" + lastGate.reason };
  }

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
    rememberLeaving(exit);
    return { ok: true, via: exit.type === "door" ? "走门离楼" : "翻窗离楼" };
  }
  return { ok: false, why: label + " " + at + " 过去了还是没出去" };
}

// 刚踏出门槛的那一刻：记住这栋楼 + 这扇门的格子。
// 之后 pickEntry 见到「同栋且 6 格内」的开口直接跳过，探路也不许正对着它走 ——
// 这正是「刚出来又被 door_auto_close 拉回门口」那条拉锯的除根处。
function rememberLeaving(exit) {
  rememberBuilding(exit, exit.x, exit.y, exit.z);
  const key = keyOfEntry(exit);
  if (key !== null) VISITED[key] = true;
}

// 楼内换位置：只借内部门当路标（lib.interiorWaypoints），永远不当出口。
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
      visitedSpots[key] = true;
      continue;
    }
    aim = mark;
    visitedSpots[key] = true;
    break;
  }

  if (aim !== null) {
    const at = "(" + Math.round(aim.x) + "," + Math.round(aim.y) + ")";
    yield ctx.call("nav_goto", {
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
    const after = lib.playerPos(ctx.raw() || {});
    const moved = lib.dist2d(after.x, after.y, pos.x, pos.y);
    if (moved >= 1.0 || after.z !== pos.z) {
      return { moved: true, how: "沿楼内路标挪到 " + at + "，" + round1(moved) + " 格" };
    }
    return { moved: false, how: "走不到楼内路标 " + at };
  }

  if (pos.z > 0) {
    // 同层没有内门路标了：下一层楼再查（通外门基本都在 z0）。
    yield ctx.call("nav_goto", {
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
    return { moved: false, how: "找不到下楼的楼梯" };
  }

  return { moved: false, how: "楼内已经没有可走的内部门路标" };
}

function* leaveBuilding(ctx) {
  const tried = {};
  const visitedSpots = {};
  let lastReason = "快照里没有可用的通外门窗";
  let shifts = 0;

  for (let attempt = 0; attempt < LEAVE_ATTEMPTS; attempt += 1) {
    const raw = ctx.raw() || {};
    if (isOutsideNow(ctx)) {
      return { ok: true, via: shifts > 0 ? "换过 " + shifts + " 处楼内路标后已到室外" : "已在室外" };
    }

    // 候选 = 快照里全部 exterior:true 可通开口（快照本身即半径上限，不再有 5 格硬门槛）。
    const exits = exteriorExitCandidates(raw);
    const fresh = [];
    for (let i = 0; i < exits.length; i += 1) {
      if (tried[exits[i].objectKey] !== true) fresh.push(exits[i]);
    }

    let crowdedSeen = 0;
    let crowdedWhy = "";
    let attemptedSafe = false;

    if (fresh.length > 0) {
      // 先按门外尸群分两拨：安全的去试，拥挤的连走过去都不去。
      const safeExits = [];
      for (let i = 0; i < fresh.length; i += 1) {
        const gate = lib.exitSafetyPlan(raw, fresh[i]);
        if (gate.crowded) {
          crowdedSeen += 1;
          crowdedWhy = gate.reason;
          continue;
        }
        safeExits.push(fresh[i]);
      }

      const take = attempt === 0 ? 2 : 3;
      for (let i = 0; i < safeExits.length && i < take; i += 1) {
        const exit = safeExits[i];
        tried[exit.objectKey] = true;
        attemptedSafe = true;
        const res = yield* exitAttempt(ctx, exit);
        if (res.ok) {
          return { ok: true, via: res.via + (shifts > 0 ? "（先在楼内换了 " + shifts + " 处路标）" : "") };
        }
        if (res.crowded) {
          crowdedSeen += 1;
          crowdedWhy = res.why;
        } else {
          lastReason = res.why;
        }
        if (isOutsideNow(ctx)) return { ok: true, via: "已在室外" };
      }

      // 一扇安全的都没试过：门外整片都被尸群挡死，绝不硬走出去，也不在楼里绕。
      if (!attemptedSafe && crowdedSeen > 0) {
        const here = lib.playerPos(ctx.raw() || {});
        return {
          ok: false,
          crowded: true,
          reason:
            CROWDED_REFUSAL + "（" + crowdedSeen + " 扇通外开口全被门外尸群挡死：" + crowdedWhy + "），停在 (" +
            Math.round(here.x) + "," + Math.round(here.y) + ",z" + here.z + ")",
        };
      }
    } else {
      // 快照里一条能用的通外开口都没有：文案里带上「最近的那条通外开口」，
      // 让下一代一眼看出是「门太远」还是「最近那扇窗翻不过去」。
      lastReason = "没有可用的通外门窗：" + nearestExteriorText(raw);
    }

    const shift = yield* shiftInside(ctx, visitedSpots);
    if (isOutsideNow(ctx)) return { ok: true, via: "换过楼内路标后已到室外" };
    if (!shift.moved) {
      const pos = lib.playerPos(ctx.raw() || {});
      return {
        ok: false,
        reason:
          lastReason + "；换位置重拍快照还是同结果，楼内路标也走到头了（" + shift.how + "），停在 (" +
          Math.round(pos.x) + "," + Math.round(pos.y) + ",z" + pos.z + ")，不拿内部门当出口",
      };
    }
    shifts += 1;
    yield ctx.emit("没有可用的通外门窗，" + shift.how + "，换个位置再拍快照", "act");
  }

  const endRaw = ctx.raw() || {};
  const endPos = lib.playerPos(endRaw);
  return {
    ok: false,
    reason:
      lastReason + "；" + nearestExteriorText(endRaw) + "；停在 (" + Math.round(endPos.x) + "," +
      Math.round(endPos.y) + ",z" + endPos.z + ")",
  };
}

function coordsOf(pos) {
  return "(" + Math.round(pos.x) + "," + Math.round(pos.y) + ")";
}

function skipNote(skipped) {
  if (!skipped) return "";
  const bits = [];
  if (skipped.searched > 0) bits.push("已搜过 " + skipped.searched + " 栋");
  if (skipped.recent > 0) bits.push("刚搜完/刚出来 " + skipped.recent + " 栋");
  if (skipped.blocked > 0) bits.push("撞不进去 " + skipped.blocked + " 扇");
  if (skipped.inside > 0) bits.push("人就在里面 " + skipped.inside + " 扇");
  return bits.length > 0 ? "（跳过：" + bits.join("、") + "）" : "";
}

export function* run(params, ctx) {
  const opts = params || {};
  const maxBuildings = Math.max(1, Math.min(20, Math.round(lib.numOf(opts.maxBuildings, 6))));
  const maxContainers = Math.max(1, Math.min(40, Math.round(lib.numOf(opts.maxContainers, 12))));
  const maxItems = Math.max(1, Math.min(25, Math.round(lib.numOf(opts.maxItems, 10))));

  // VISITED / BLOCKED / STRIKES 是模块顶层的持久表：跨 run 不清空。
  let searched = 0;    // 本次 run 真的进屋搜过的栋数
  let wandered = 0;    // 本次 run 探路（找新楼）段数
  let lastReason = "";

  // 硬上限：每栋楼最多 3 步（找门/进屋 + 搜 + 出楼），再加满额探路额度兜底，
  // 绝不允许无限循环。探路段数多了（24），但每段只有 5 格，总行程和以前同量级。
  const stepLimit = maxBuildings * 3 + WANDER_LIMIT + 4;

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

    // 候选入口先算出来：下面「尸群太近就撤」要用它判断「近处就有可冲刺的门口」。
    // pickEntry 只是读快照 + 读/写持久表，纯计算，放到前面没有副作用。
    const pick = pickEntry(raw);
    const dashPlan = pick.entry === null ? null : lib.entryDashPlan(raw, pick.entry);

    // 终止 3：6 格内站着 3 只以上僵尸，街区不是现在该扫的地方。
    // 例外：8 格内就有一扇已确认可通的外墙门/窗（dashPlan.dash）—— 这正是「被尸群挡在门口」的
    // 场景，此时把尸群当成进屋的理由而不是撤退的理由，让人冲进去关门脱战。
    // 没有这条例外，第 71 代实测就是：门前 4 只站立僵尸 → 立刻 return done → 前台的技能链
    // 又把身体送回门口 → 再次 done，一小时下来一栋楼都没进。
    const threats = lib.activeThreats(raw);
    const closeCount = threats.standingWithin(6);
    const dashReady = dashPlan !== null && dashPlan.dash === true;
    if (closeCount >= 3 && !dashReady) {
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
        // 门外尸群太密（或者楼里根本没有可用通外开口）：就地留在屋里等，回一句明白话给前台。
        lastReason = "留在室内：" + out.reason;
        yield ctx.emit(out.reason, out.crowded ? "warn" : "act");
        break;
      }
      continue;
    }

    if (pick.entry === null) {
      // 没候选 ≠ 没楼：doors 快照只有 5 格半径，站在空地/街心时它永远是空的。
      // 所以只走「小于快照半径」的一小步（WANDER_HOPS=5），然后立刻回到循环顶部重读快照、
      // 重新 pickEntry —— 任何一栋房子只要进了 5 格半径就会被当场抓住。
      // 走 14 格的时代（第 69 代）等于蒙着眼睛穿过好几排民居，整代一栋楼都没进。
      if (wandered >= WANDER_LIMIT) {
        lastReason = lastReason ||
          "朝可搜地标走了 " + wandered + " 段（每段 ≤ " + WANDER_HOP_MAX + " 格）仍没有没搜过的建筑门窗" +
          skipNote(pick.skipped);
        break;
      }
      wandered += 1;
      const before = coordsOf(lib.playerPos(raw));
      yield* wanderHop(ctx, raw, "第 " + wandered + "/" + WANDER_LIMIT + " 段（" + before + " 五格内没有可走的门窗" +
        skipNote(pick.skipped) + "）");
      continue; // 下一帧的 5 格门窗快照就是新位置周围的，立刻重新挑入口
    }

    const entry = pick.entry;
    yield ctx.emit(
      "第 " + (searched + 1) + " 栋：去 " + coordsOf(entry) + " 的" + (entry.type === "door" ? "门" : "窗") +
        (dashReady ? "（尸群挡在门口，" + Math.round(dashPlan.distance) + " 格冲刺进屋）" : ""),
      "act"
    );

    const entered = yield* enterBy(ctx, entry);
    const strikeKey = strikeKeyOf(entry);
    if (!entered.ok) {
      // 撞一次就记一次：同一个门口累计撞满 STRIKE_LIMIT 次就不再往这儿走，
      // 并且当场走一小步离开这一带 —— 这一条就是「同一门口拉锯几十次」的止血钳。
      const strikes = lib.numOf(STRIKES[strikeKey], 0) + 1;
      if (strikeKey !== "") STRIKES[strikeKey] = strikes;
      lastReason = "进不去 " + coordsOf(entry) + "：" + entered.reason;
      const openKey = entryKeyOf(entry);
      if (strikes >= STRIKE_LIMIT) {
        if (openKey !== "") BLOCKED[openKey] = true;
        yield ctx.emit(
          lastReason + "（这个门口已经撞了 " + strikes + " 次，标记别再走），先离开这一带", "warn"
        );
        if (wandered < WANDER_LIMIT) {
          wandered += 1;
          yield* wanderHop(ctx, ctx.raw() || {}, "第 " + wandered + "/" + WANDER_LIMIT + " 段（离开撞不进去的门口）");
        }
        continue;
      }
      yield ctx.emit(lastReason + "，换下一个开口", "warn");
      continue;
    }

    // 真进屋了才记 visited（持久表：下一次 run 也不会再把这栋当新楼）。
    const visitedKey = entered.key !== null && entered.key !== undefined ? entered.key : pick.key;
    if (visitedKey !== null && visitedKey !== undefined) VISITED[visitedKey] = true;
    if (strikeKey !== "") delete STRIKES[strikeKey]; // 这扇门是能进的，把之前的不顺抹掉

    searched += 1;
    yield ctx.emit("进屋了，开始翻柜子", "act");
    const lootRes = yield ctx.call("loot_building", { maxContainers, maxItems });
    if (!lootRes || lootRes.ok === false) {
      lastReason = "楼里搜刮没跑成功";
    }

    const out = yield* leaveBuilding(ctx);
    if (!out.ok) {
      // 出不去就别在楼里耗着：这栋已记 visited，跳出循环收工（下一步交给前台决定）。
      lastReason = (out.crowded ? "留在室内：" : "搜完出不来：") + out.reason;
      yield ctx.emit(out.crowded ? out.reason : "这栋出不来，先记下不再恋战", out.crowded ? "warn" : "act");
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
