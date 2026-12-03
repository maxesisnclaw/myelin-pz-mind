// 门窗的唯一事实来源。三个不同的用途必须用三张不同的表，混用就是第 68 代被困楼里 10 游戏小时的根因：
//   entryCandidates   —— 进屋用（从外面挑一扇能进去的门窗）；
//   exteriorExits     —— 离楼用（只认 exterior:true 的通外开口）；
//   interiorWaypoints —— 楼内路标（内部门只在楼里当走位目标，绝不当出口）。
//
// 第 68 代实测（09:03 → 19:20 一直没出楼）：人在 z1（二楼），doors 快照里两扇门
// door:2156,6090,1:3 与 door:2154,6091,1:5 全是 exterior:false 的内部门，
// 旧 exitCandidates 把内部门排在 bucket 3/4 里当出口，travel 于是 nav_goto 到内部门格、
// 开门、往外迈两格 —— 当然还在楼里。同一帧里通外的门在一楼 z0，根本不在 5 格半径内。
//
// 第 73 代死因（同样是因为这张表，但多了一个缺口）：角色躲在 hall（墙外 15 只，隔墙安全），
// 离楼流程找不到通外门，反复开内部门在大厅/卫生间之间撞了 60 秒，最后一步踏到室外 (2099,6004)，
// 15 只僵尸就在 0.2 格内，7 口咬伤感染致死。挑对出口还不够 —— 还必须问一句「门外现在站着什么」，
// 见文件末尾 exitSafetyPlan()。
//
// 铁律：
//   1. 离楼只看 exterior:true。exterior:false 或字段缺失一律不是出口。
//   2. 内部门只可以当「走到楼下 / 走到外墙」的路标（navigator 走位用），绝不可以当出口去开门。
//   3. 门比窗优先（不用跳、没有坠落伤），同层优先（不用先跨楼层），再按距离。
//   4. 封死（barricaded）、上锁且撬不开、climbable:false 的开口直接剔除，不进任何表。
//   5. 开任何通外开口之前先过 exitSafetyPlan：门外尸群太密就不许出门（屋里有墙才是安全的）。
const UNKNOWN_DIST = 99;

export function nearbyDoors(raw) {
  return Array.isArray(raw && raw.doors && raw.doors.doors) ? raw.doors.doors : [];
}

function playerFloor(raw) {
  const state = (raw && raw.state) || {};
  return Math.round(Number(state.z) || 0);
}

// 原始 entry -> 规整后的开口。不做任何可用性判断，只做字段归一（字段名写错 = 又一个静默 bug）。
function shape(entry, playerZ) {
  const z = Math.round(Number(entry.z) || 0);
  const dist = Number(entry.distance);
  const inside = entry.insideSquare && typeof entry.insideSquare === "object" ? entry.insideSquare : null;
  const insideX = inside ? Number(inside.x) : NaN;
  const insideY = inside ? Number(inside.y) : NaN;
  return {
    objectKey: entry.objectKey,
    type: entry.type,
    open: entry.open === true,
    locked: entry.locked === true,
    exterior: entry.exterior === true,
    climbable: entry.climbable !== false,
    barricaded: entry.barricaded === true,
    // 锁钥两件事必须一起归一透传：entryCandidates 在原始字段上放行了「锁着但能开」的门，
    // 但 entryDashPlan 判「能不能进」时读的是这里。少传就等于所有上锁的门都被判死，
    // 冲刺判据会静默退化成「永不冲刺」——同一类字段名 bug 的老病，别再犯一次。
    haveKey: entry.haveKey === true,
    canUnlock: entry.canUnlock === true,
    buildingId: entry.buildingId === undefined ? null : entry.buildingId,
    buildingDefId: entry.buildingDefId === undefined ? null : entry.buildingDefId,
    x: Number(entry.x) || 0,
    y: Number(entry.y) || 0,
    z,
    // insideSquare 是「门的里侧格」，往外推格子要靠它反推门的朝向。
    insideX: Number.isFinite(insideX) ? insideX : null,
    insideY: Number.isFinite(insideY) ? insideY : null,
    distance: Number.isFinite(dist) ? dist : UNKNOWN_DIST,
    sameFloor: z === playerZ,
  };
}

// ── 进屋用：从外面挑一扇能进去的门窗（行为与旧版逐条一致，只是改走 shape）─────────────
export function entryCandidates(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWindow = entry.type === "window";
    if (!isDoor && !isWindow) continue;
    if (entry.locked === true && entry.open !== true) {
      if (isDoor && entry.haveKey !== true && entry.canUnlock !== true) continue;
      if (isWindow) continue;
    }
    if (isWindow && entry.climbable === false) continue;
    const shaped = shape(entry, playerZ);
    shaped.rank = isDoor ? (entry.open === true ? 0 : entry.locked === true ? 2 : 1) : 3;
    out.push(shaped);
  }
  out.sort((left, right) => left.rank - right.rank || left.distance - right.distance);
  return out;
}

// ── 离楼用：只认 exterior:true 的通外门 / 可翻外窗 ────────────────────────────────
// score 越小越先试：门(0) < 窗(20)，同层(+0) < 需要跨楼层(+10)，关着的锁门(+3)，
// 然后按距离。字段与旧 exitCandidates 保持同名（x/y/z/distance/sameFloor/open/locked），
// 另外多给 insideX/insideY，让技能能算出「门外那一格」在哪一侧。
export function exteriorExits(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.exterior !== true) continue; // 离楼只看通外开口
    if (entry.barricaded === true) continue;
    const isDoor = entry.type === "door";
    const isWindow = entry.type === "window";
    if (!isDoor && !isWindow) continue;
    const open = entry.open === true;
    const locked = entry.locked === true;
    if (isDoor) {
      if (!open && locked && entry.haveKey !== true && entry.canUnlock !== true) continue;
    } else {
      if (entry.climbable === false) continue;
      if (!open && locked && entry.canUnlock !== true) continue;
    }
    const shaped = shape(entry, playerZ);
    shaped.tier = (isDoor ? 0 : 20) + (shaped.sameFloor ? 0 : 10) + (!open && locked ? 3 : 0);
    shaped.score = shaped.tier * 100 + Math.min(shaped.distance, 40);
    out.push(shaped);
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

// 5 格半径内到底有没有通外开口（技能用来决定「继续找门」还是「先下楼 / 直接失败」）。
export function hasExteriorExit(raw) {
  return exteriorExits(raw).length > 0;
}

// ── 楼内路标：内部门只在楼里当走位目标（例如「先走到楼梯口/门厅，再下楼」）──────────
// 永远不从这张表里选出口；技能拿它只做 nav_goto 的落点。
export function interiorWaypoints(raw) {
  const playerZ = playerFloor(raw);
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.exterior === true) continue; // 通外开口不归路标管
    if (entry.type !== "door") continue;   // 内窗不当路标：翻窗会掉装备、也会暴露
    if (entry.barricaded === true) continue;
    const open = entry.open === true;
    const locked = entry.locked === true;
    if (!open && locked && entry.haveKey !== true && entry.canUnlock !== true) continue;
    const shaped = shape(entry, playerZ);
    if (!shaped.sameFloor) continue; // 只当同层路标
    out.push(shaped);
  }
  out.sort((left, right) => left.distance - right.distance);
  return out;
}

// ── 兼容保留：通外开口 + 内部门放在同一张表里，只适合探索/观察 ─────────────────────
// 绝不能拿它当离楼出口（第 68 代就是这么被内部门困住的）。离楼请用 exteriorExits()。
export function exitCandidates(raw) {
  const out = [];
  for (const entry of exteriorExits(raw)) {
    out.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open: entry.open,
      locked: entry.locked,
      exterior: true,
      x: entry.x,
      y: entry.y,
      z: entry.z,
      insideX: entry.insideX,
      insideY: entry.insideY,
      distance: entry.distance,
      sameFloor: entry.sameFloor,
      tier: "exterior",
      bucket: entry.tier,
      score: entry.score,
    });
  }
  const base = 300;
  const inner = interiorWaypoints(raw);
  for (let i = 0; i < inner.length; i += 1) {
    const entry = inner[i];
    out.push({
      objectKey: entry.objectKey,
      type: entry.type,
      open: entry.open,
      locked: entry.locked,
      exterior: false,
      x: entry.x,
      y: entry.y,
      z: entry.z,
      insideX: entry.insideX,
      insideY: entry.insideY,
      distance: entry.distance,
      sameFloor: entry.sameFloor,
      tier: "interior",
      bucket: 3,
      score: base + Math.min(entry.distance, 40) + i,
    });
  }
  out.sort((left, right) => left.score - right.score);
  return out;
}

export function openExteriorDoors(raw) {
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || entry.type !== "door" || entry.open !== true) continue;
    if (typeof entry.objectKey !== "string") continue;
    const dist = Number(entry.distance);
    if (Number.isFinite(dist) && dist > 6) continue;
    if (entry.exterior === false) continue;
    out.push(entry);
  }
  out.sort((left, right) => (Number(left.distance) || 99) - (Number(right.distance) || 99));
  return out;
}

export function openCurtainWindows(raw) {
  const out = [];
  for (const entry of nearbyDoors(raw)) {
    if (!entry || typeof entry.objectKey !== "string") continue;
    if (entry.hasCurtain !== true) continue;
    if (entry.curtainOpen === false) continue;
    const dist = Number(entry.distance);
    if (Number.isFinite(dist) && dist > 6) continue;
    out.push(entry);
  }
  out.sort((left, right) => (Number(left.distance) || 99) - (Number(right.distance) || 99));
  return out;
}

// ── 短程进屋冲刺：门口最后 8 格改用 run:true + threatGuard:false ─────────────────
// 第 71 代现场：消防局门口 (2074,6264)，门 open:true / locked:false / exterior:true，
// 角色就站在 1.83 格内，可整整一小时一次都没进屋。control.events 原文的死循环：
//   seq 916 与 seq 930 都是 nav_interrupted_threat
//     「two or more standing zombies within 4.5 tiles ahead or closing: walk interrupted」
//   → nav_detour_begin mode=evade，peeled travelled 9.92 tiles（被推出 20~30 格）
//   → reflex/guard 立刻下发 combat/clear_pocket → preempted → navigate/goto → 又被中止 → 循环。
// 根因既不是门也不是导航，而是两套安全机制同时对「走最后 8 格」生效：
//   a) nav 自己的 threatGuard：前方 4.5 格内 2 只站立僵尸就中止步行（它不知道人正要进屋）；
//   b) guard 的 peel：同一批僵尸又让它夺权，把角色推出去半个街区。
// 于是「越安全越进不了屋」：走到门口被推走 → 走回来 → 再推走，人永远晾在开阔地里。
// 短距进屋必须反着读：这 8 格本来就是终点，而「开门进屋、随手关门」本身就是最有效的脱战手段
// （墙一挡视线就断，动静也过不了墙）。在门口犹豫的每一秒才是真正的危险。
// 所以在且仅在下列情形放宽：
//   · 目标是 8 格内的、已确认可通的外墙门/窗（exterior:true、没封死、没锁死或能开、窗可攀、同层）；
//   · 且门前确实有尸群（12 格内 >= 2 只站立，或最近一只 <= 6 格）。
// 这三条一条都不满足时，返回值仍然是原来的 run:false + threatGuard:true：
//   · 超过 8 格的赶路一律 threatGuard:true 不动摇 —— 长距离奔跑的噪音半径极大，
//     会把整条街的僵尸都引过来，比门前那两秒危险得多；
//   · 门前没人时也照样安静走过去，不制造无谓噪音；
//   · bleedGuard 永远 true（冲刺不等于放任流血），这个函数也不碰它。
// 另外 door_toggle 开门、climb_window 翻窗都必须紧跟着真的进屋（调用方负责），
// 光冲到门口不进去只是把噪音白送出去。
export const DASH_MAX_DIST = 8.0;
const DASH_CROWD_RADIUS = 12.0;   // 「门前有尸群」的统计半径
const DASH_TRIGGER_COUNT = 2;     // 与 nav threatGuard 的 2 只同量级
const DASH_TRIGGER_NEAR = 6.0;    // 哪怕只有 1 只，贴到 6 格内也算门前有尸群

function floorOf(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : fallback;
}

// 门前到底是「有尸群」还是「风和日丽」：只数本层站立僵尸（跨楼层的够不着）。
// 这是「要不要为这几格跑起来」的判断，不是「能不能开打/要不要撤」——后者归 lib.activeThreats。
function dashCrowd(raw) {
  const state = (raw && raw.state) || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  let standing = 0;
  let nearest = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    const z = zombie.floor === undefined || zombie.floor === null ? playerZ : Math.round(Number(zombie.floor));
    if (z !== playerZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (zombie.knockedDown === true || zombie.prone === true) continue;
    if (dist < nearest) nearest = dist;
    if (dist <= DASH_CROWD_RADIUS) standing += 1;
  }
  return { standing, nearest };
}

// 给技能用的唯一判据。返回的对象同时是「要不要冲刺」和「nav 参数该怎么填」：
//   dash=true  → run:true、threatGuard:false（短冲刺进屋）
//   dash=false → run:false、threatGuard:true（安静步行 + 保留 nav 威胁守卫）
// 调用方不要自己再拼一遍条件，否则又会散成三处互不一致的阈值。
export function entryDashPlan(raw, entry) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const state = safeRaw.state || {};
  const plan = {
    dash: false,
    run: false,
    threatGuard: true,
    distance: Infinity,
    standing: 0,
    nearest: Infinity,
    passable: false,
    reason: "默认：安静步行 + 保留 nav 威胁守卫",
  };
  if (!entry || typeof entry !== "object") return plan;

  const entryX = Number(entry.x);
  const entryY = Number(entry.y);
  if (!Number.isFinite(entryX) || !Number.isFinite(entryY)) return plan;

  const originX = Number.isFinite(Number(state.x)) ? Number(state.x) : 0;
  const originY = Number.isFinite(Number(state.y)) ? Number(state.y) : 0;
  const playerZ = Math.round(Number(state.z) || 0);
  const entryZ = floorOf(entry.z, playerZ);
  const crowd = dashCrowd(safeRaw);
  plan.distance = Math.hypot(entryX - originX, entryY - originY);
  plan.standing = crowd.standing;
  plan.nearest = crowd.nearest;

  if (entry.exterior !== true) {
    plan.reason = "不是通外开口，不冲刺";
    return plan;
  }
  if (entry.barricaded === true) {
    plan.reason = "开口被封死了，冲刺也进不去";
    return plan;
  }
  if (entry.type === "window" && entry.climbable === false) {
    plan.reason = "窗不可攀爬，冲刺没有意义";
    return plan;
  }
  if (entry.locked === true && entry.open !== true) {
    const isDoor = entry.type === "door";
    const canOpen = isDoor && (entry.haveKey === true || entry.canUnlock === true);
    if (!canOpen) {
      plan.reason = "锁着又开不了，冲刺没有意义";
      return plan;
    }
  }
  plan.passable = true;

  if (entryZ !== playerZ) {
    plan.reason = "开口在别的楼层（z" + entryZ + "），交给导航走楼梯，不冲刺";
    return plan;
  }
  if (!(plan.distance <= DASH_MAX_DIST)) {
    plan.reason = "距离 " + Math.round(plan.distance) + " 格 > " + DASH_MAX_DIST + " 格，长距离赶路保持安静步行 + 威胁守卫";
    return plan;
  }
  if (crowd.standing < DASH_TRIGGER_COUNT && !(crowd.nearest <= DASH_TRIGGER_NEAR)) {
    plan.reason = "门前没什么人（" + crowd.standing + " 只站立），安静走过去，不制造噪音";
    return plan;
  }

  plan.dash = true;
  plan.run = true;
  plan.threatGuard = false;
  const nearText = Number.isFinite(crowd.nearest) ? "最近 " + Math.round(crowd.nearest * 10) / 10 + " 格" : "最近距离未知";
  plan.reason =
    Math.round(plan.distance) + " 格内的可通外墙开口 + 门前尸群（" + crowd.standing + " 只站立，" + nearText +
    "）：短距离冲刺进屋，关掉 nav 威胁守卫，免得 4.5 格中止与 guard 的 peel 叠成死循环";
  return plan;
}

// ── 离楼硬安全闸：门外现在到底站着多少 ───────────────────────────────────────
// 第 73 代死因（实测，逐帧复盘）：角色躲在 hall/bathroom 里，墙外 15 只僵尸 —— 隔着墙完全安全；
// 离楼流程找不到通外门，反复开内部门在大厅与卫生间之间撞了 60 秒，最后一步踏到室外 (2099,6004)，
// 15 只僵尸就在 0.2 格内，7 口咬伤感染致死。
// 机械根因有两层：
//   a) 离楼出口表混进了内部门（已修：出口只认 exteriorExits）；
//   b) 就算挑对了通外开口，也从来没人问过「门外现在站着什么」。屋里隔墙是安全的，门外是开阔地：
//      同一个距离数值，隔墙时代表安全，推门出去那一刻就代表被围。所以「能不能出门」必须单独判一次，
//      而且必须在真的开门/翻窗之前判。
//
// 这条判据只能用「本楼外面」的僵尸：sameBuilding === true 的那些是隔壁房间、隔着一层门/一道墙，
// 分布在别的容器里根本够不着。把隔墙邻居算进来，人就永远不敢出门 —— 这正是第 68 代被困楼里
// 10 小时的反面教材。所以第一件事就是把 sameBuilding === true 剔掉，并且单独记数（walledNeighbours）
// 只用于理由文案，绝不进威胁统计。
//
// 楼层同理：站在 z1 时，门外街上那批僵尸 floor 是 0 —— 它们才是真正的威胁；floor 比门口那一步还高
// 的（z2/z3）隔着天花板，够不到，不计入。所以基准层取 max(我所在层, 开口所在层)。
//
// 三条阈值必须全都过，任一条不过就是 crowded：
//   · 8 格内站立数 < 4        —— 门外一大片空地里站着 4 只以上，那就是口袋，不是街道；
//   · 4 格内站立数 < 2        —— 门口两步内贴两只，推门就是被夹；
//   · 楼外最近一只 > 2.0 格   —— 已经站到门槛上的那只（含趴着的），一开门就是一口。
// 归来对象：
//   safe / crowded —— 能不能出门（技能唯一该读的两个字段）
//   standing / nearStanding / nearest —— 数字，方便技能写人话理由和记账
//   walledNeighbours —— 被剔掉的同栋隔墙僵尸数（只为解释「为什么门外这么多却还算安全」）
//   reason —— 一句中文理由，可以直接拿去 emit
// 纯函数：只读 raw，不写任何状态，技能和反射都可以随时调用。
export const EXIT_CROWD_RADIUS = 8.0;
export const EXIT_NEAR_RADIUS = 4.0;
export const EXIT_MAX_STANDING = 4;       // 8 格内站立数达到 4 只 = 门外是口袋
export const EXIT_MAX_NEAR_STANDING = 2;  // 4 格内站立数达到 2 只 = 门口被夹
export const EXIT_MIN_NEAREST = 2.0;      // 楼外最近一只贴到 2 格内 = 推门就是一口

export function exitSafetyPlan(raw, exit) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const state = safeRaw.state || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const exitZNum = exit && typeof exit === "object" ? Number(exit.z) : NaN;
  const exitZ = Number.isFinite(exitZNum) ? Math.round(exitZNum) : playerZ;
  // 门口那一步所在的基准层：比它更高的僵尸隔着天花板，够不到。
  const stepZ = Math.max(playerZ, exitZ);
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];

  let standing = 0;
  let nearStanding = 0;
  let nearest = Infinity;
  let nearestStanding = Infinity;
  let walledNeighbours = 0;

  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    // 同一个楼里的邻居（隔壁房间、隔一道门）隔着墙，够不着，绝不算威胁。
    if (zombie.sameBuilding === true) {
      walledNeighbours += 1;
      continue;
    }
    const zFloor =
      zombie.floor === undefined || zombie.floor === null ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor > stepZ) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (dist < nearest) nearest = dist;
    if (zombie.knockedDown === true || zombie.prone === true) continue; // 趴着的先不算站立数
    if (dist < nearestStanding) nearestStanding = dist;
    if (dist <= EXIT_CROWD_RADIUS) standing += 1;
    if (dist <= EXIT_NEAR_RADIUS) nearStanding += 1;
  }

  const crowdedByNearest = nearest <= EXIT_MIN_NEAREST;
  const crowdedByNear = nearStanding >= EXIT_MAX_NEAR_STANDING;
  const crowdedByCount = standing >= EXIT_MAX_STANDING;
  const crowded = crowdedByNearest || crowdedByNear || crowdedByCount;

  const nearestText = Number.isFinite(nearest) ? Math.round(nearest * 10) / 10 + " 格" : "未知";
  let reason;
  if (!crowded) {
    reason =
      "门外不挤（" + EXIT_CROWD_RADIUS + " 格内 " + standing + " 只站立，最近 " + nearestText + "）";
  } else if (crowdedByNearest) {
    reason = "门外 " + nearestText + " 就有僵尸，推门就是一口";
  } else if (crowdedByNear) {
    reason = "门口 " + EXIT_NEAR_RADIUS + " 格内站着 " + nearStanding + " 只，推门就是被夹";
  } else {
    reason = "门外 " + EXIT_CROWD_RADIUS + " 格内站着 " + standing + " 只，出去就是进尸群";
  }
  if (walledNeighbours > 0) {
    reason += "（同栋隔墙的 " + walledNeighbours + " 只没算进来）";
  }

  return {
    safe: !crowded,
    crowded,
    standing,
    nearStanding,
    nearest,
    nearestStanding,
    walledNeighbours,
    radius: EXIT_CROWD_RADIUS,
    nearRadius: EXIT_NEAR_RADIUS,
    reason,
  };
}
