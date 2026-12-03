// idle 是四个反射槽里优先级最低的一个：只有 guard / tactics / motion 全都不吭声时才轮到它，
// 而且它下发的动作 interrupt 恒为 false —— 它永远只能「顺手做点小事」，不许跟前台抢方向盘。
//
// 这里现在管两件事，两件事的适用场景互斥（一件只在室内隔墙安全时做，一件只在室外时做）：
//
// ① 傍晚进屋（第 65/67 代最直接的死因，硬性防线）
//    现场：16:19 才开始找房子，紧接着 peel_retreat 反复把身体抛出 20 格，18:30 天全黑时还在开阔地，
//    20:00 漂进荒野（最近建筑 187 格），整夜无处可睡 —— 不是被打死的，是被「傍晚没进屋」耗死的。
//    规则：lib.isEveningRush(raw) 为真（15:30 之后 + 人确实在室外）时，朝最近的建筑外墙推一小步
//    （nav_head，dir 由 lib.pickShelterDir 在 sectors 里挑「有墙、有门/室内外交界、僵尸少」的那一向，
//    dist 固定 5，落在要求的 4~6 区间），一直推、推到进门为止。荒野里 20 格内一堵墙都没有时，
//    退回 lib.nearestLandmarkDir 朝最近的可搜地标推（lib.geo 已剔除 0 容器的废车场，
//    剩下都是民居/城镇方向，方向可信，长距离由技能去走）；连地标都没有就
//    lib.pickCalmDir 挑「僵尸最少、有墙可挡」的一侧，绝不能站在原地不动。
//
//    闸门（缺一条就会重演「反射把身体甩出半个街区」的老病，见 knowledge/engine_facts.md 第 8 条）：
//      a) control.intent 是活着的导航/战斗租约、control.navigator 正在移动、state.activeMove 未完成
//         → 有人在开车，立刻 return null（不推、也不记账）；
//      b) 刚看到过有人开车的 ~4s 宽限期内同样让位 —— 导航是分段的，两段之间会有一个空 intent 的快照，
//         单看「此刻有没有 intent」会在缝隙里插一脚，把技能的路线顶掉；
//      c) 5m 内有站立僵尸 → 不归 idle 管，交给 guard / tactics（被贴脸时「往建筑冲」等于送死）；
//      d) 限速：两次下发之间至少隔 PUSH_GAP_TICKS（约 4s）。重复下发 nav_head 等于续租/重启，
//         不是新动作，250ms 重下一遍会让身体原地抽搐、一步都走不出去；
//      e) 卡住自愈：上一发之后位移不足 1.5 格 → 记一次 stall，连续 2 次就把这个方向禁掉一段时间，
//         换一侧再试（撞死胡同 / 撞锁门时不要在同一面墙上耗一整晚）。
//    白天（15:30 之前）一律不介入，绝不干扰正常搜刮与远征。
//
// ② 撕布条（第 64/65 代死因之一：流血时没有干净敷料）
//    干净敷料为 0、人在隔墙安全的室内时，自己把身上能撕的棉衣撕成布条备着。
//    为什么必须走右键菜单 + 闸门：撕衣/脱衣是游戏自己的菜单项（interact_invoke 调
//    ISInventoryPaneContextMenu.onUnEquip / OnNewCraft，路径写法与 skills/first_aid.js 里
//    已验证的「先脱下、再撕」完全一致）。lib/menu.js 里的 probeItemPath 是协程（要靠 ctx yield 拿回执），
//    4Hz 同步反射里用不了，所以这里不另写一套探测器，而是：
//      - 反射拿不到菜单回执 → 只能按槽位逐个试，命中的槽位记进 learned，下次（以及下一件衣服）直接命中；
//      - expectFn 不符时 bridge 只构建菜单、不执行任何一项（见 knowledge/engine_facts.md 第 6 条），
//        扫错槽位无害。
//    闸门（这是重点，否则每 250ms 重下一遍会把动画从头重开，永远撕不完）：
//      1. 两次下发之间至少隔 MIN_GAP_TICKS 个快照（30 跳 ≈ 7.5s），下发即清零时钟；
//      2. 同一件衣服（按 itemId）的同一阶段、同一槽位只点一次，绝不重复点（脱衣容错 2 次）；
//      3. 一件衣服最多下发 MAX_TRIES_PER_ITEM 次，扫完就记进 abandoned，别在一件上耗死；
//      4. 撕成功（布条出现在背包 → countCleanBandages 上升，或衣服消失）立刻清空整套闸门并记住生效槽位。
const TICK_MS = 250;
const MIN_GAP_TICKS = 30;
const MAX_UNEQUIP_SLOTS = 6;
const MAX_TEAR_SLOTS = 10;
const MAX_TRIES_PER_ITEM = 16;

const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const CRAFT_FN = "ISInventoryPaneContextMenu.OnNewCraft";

// ---- ① 傍晚进屋的参数 ----
const PUSH_DIST = 5;                 // 单次推进幅度，必须留在 4~6
const PUSH_GAP_TICKS = 16;           // ~4s 一次；5 格步行大约就是这么长时间
const DRIVE_GRACE_TICKS = 16;        // ~4s：最近一次看到「有人在开车」之后仍让位
const PUSH_CLEAR_RADIUS = 5.0;       // 5m 内有站立僵尸 → 交给 guard / tactics
const PUSH_MIN_THREAT_DIST = 4.5;
const STALL_DIST = 1.5;              // 上一发之后位移不足这个数 = 没推动
const STALL_LIMIT = 2;               // 连续两次没推动就换方向
const BAN_TICKS = 120;               // 禁掉一个方向 ~30s
// 废车场（junkyard）不在名单里：0 容器、空手勿去（knowledge/engine_facts.md 第 2 条），
// 而且 lib.nearestLandmarkDir 自己也会再过滤一遍 —— 这里不列，读起来更直白。
const LANDMARK_KINDS = ["church", "police", "school", "supermarket", "clinic", "fire", "books"];
const NAV_KIND = /navigat|nav|goto|head|approach|enter|move|travel/i;

// 生效过的菜单槽位（跨衣服、跨次复用，第一次靠扫，之后一次命中）。
const learned = { unequip: -1, tear: -1 };

const gate = {
  ticks: 9999,
  lastStamp: 0,
  lastFrame: -1,
  countAtStart: -1,
};

const work = {
  itemId: 0,
  phase: "", // "" | "unequip" | "tear"
  slot: 0,
  slotTries: 0,
  dispatches: 0,
};

const abandoned = {};
let abandonedCount = 0;

// 傍晚推进自己的时钟与账本（跟撕布条的 gate 完全分开，互不影响）。
const push = {
  ticks: 9999,
  lastStamp: 0,
  lastFrame: -1,
  drivenAt: -100000,   // 最近一次看到「有人在开车」的时刻
  lastX: null,
  lastY: null,
  stall: 0,
  banned: {},          // dir -> 解禁时刻
  bannedCount: 0,
};

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

// 4Hz 快照 -> 以 250ms 为单位的跳数；同一帧重复求值只算一次（跟 lib/bandage.js 同一套写法）。
function advanceClock(clock, raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (clock.lastStamp > 0 && stamp > clock.lastStamp) {
      const rawDelta = Math.round((stamp - clock.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(60, rawDelta > 0 ? rawDelta : 1));
      clock.ticks = Math.min(9999, clock.ticks + delta);
    }
    clock.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== clock.lastFrame) {
    clock.lastFrame = frame;
    clock.ticks = Math.min(9999, clock.ticks + 1);
  }
}

function resetWork() {
  work.itemId = 0;
  work.phase = "";
  work.slot = 0;
  work.slotTries = 0;
  work.dispatches = 0;
}

function clearAll() {
  resetWork();
  gate.countAtStart = -1;
  gate.ticks = 9999;
}

function abandon(itemId) {
  if (itemId && abandoned[itemId] !== true) {
    abandoned[itemId] = true;
    abandonedCount += 1;
  }
  if (abandonedCount > 40) {
    for (const key in abandoned) delete abandoned[key];
    abandonedCount = 0;
  }
  resetWork();
}

// 身上的、引擎标了「穿着也能撕」的、且不是袜子/脏血过多的衣物；lib.isTearableGarment 直接复用。
function pickWornRippable(raw) {
  const items = lib.inventoryItems(raw);
  for (let i = 0; i < items.length && i < 60; i += 1) {
    const item = items[i];
    if (!item || item.equipped !== true) continue;
    if (!item.rippableWorn) continue;
    if (abandoned[item.id] === true) continue;
    if (lib.isTearableGarment(item) !== true) continue;
    return item;
  }
  return null;
}

// 「有人故意在开车」的证据，比 lib.bodyBusy 更严一点：连导航器状态和未完成的 activeMove 也算。
// 缺字段时按「有人在开车」处理（保守）——宁可这一帧不推，也不要顶掉技能的目标路线。
function driveEvidence(raw) {
  const control = (raw && raw.control) || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const lease = Number(control.leaseRemainingMs);
    if (!Number.isFinite(lease) || lease > 0) return true;
  }
  const navStatus = String((control.navigator && control.navigator.status) || "");
  if (/mov|walk|run|nav|start|progress|plan/i.test(navStatus)) return true;
  const move = (raw && raw.state && raw.state.activeMove) || {};
  const moveStatus = String(move.status || "");
  if (moveStatus !== "" && !/fail|done|finish|abort|idle|stop|cancel|end/i.test(moveStatus)) return true;
  if (lib.bodyBusy(raw) === true) return true;
  if (lib.combatLive(raw) === true) return true;
  const liveIntent = lib.bodyIntent(raw);
  if (liveIntent) {
    const shape = String(liveIntent.kind || "") + " " + String(liveIntent.stance || "") + " " + String(liveIntent.verb || "");
    if (NAV_KIND.test(shape)) return true;
  }
  return false;
}

function banDir(dir) {
  if (!dir) return;
  push.banned[dir] = push.ticks + BAN_TICKS;
  push.bannedCount += 1;
  if (push.bannedCount > 24) {
    for (const key in push.banned) delete push.banned[key];
    push.bannedCount = 0;
    push.banned[dir] = push.ticks + BAN_TICKS;
  }
}

function bannedList() {
  const out = [];
  for (const dir in push.banned) {
    if (push.banned[dir] > push.ticks) out.push(dir);
    else delete push.banned[dir];
  }
  return out;
}

// ① 傍晚进屋：返回一个 nav_head 动作，或 null。
function eveningPush(raw, pos) {
  if (lib.isEveningRush(raw) !== true) return null;   // 白天 / 已在室内 / 已睡 → 不介入

  // a) 有人在开车（活着的导航或战斗租约、导航器在动、activeMove 未完成）→ 完全让位并记账。
  if (driveEvidence(raw)) {
    push.drivenAt = push.ticks;
    return null;
  }
  // b) 刚有人开过车的宽限期：导航分段之间的缝隙里不许插队。
  if (push.ticks - push.drivenAt <= DRIVE_GRACE_TICKS) return null;

  // c) 附近有站立僵尸：这不是 idle 的活，交给 guard / tactics。
  const threats = lib.activeThreats(raw);
  if (threats.standingWithin(PUSH_CLEAR_RADIUS) > 0) return null;
  if (threats.nearestStandingDist <= PUSH_MIN_THREAT_DIST) return null;

  // d) 限速。
  if (push.ticks < PUSH_GAP_TICKS) return null;

  // e) 卡住自愈：上一发之后到底挪了没有。
  if (push.lastX !== null && push.lastY !== null) {
    const moved = lib.dist2d(pos.x, pos.y, push.lastX, push.lastY);
    if (moved < STALL_DIST) {
      push.stall += 1;
      if (push.stall >= STALL_LIMIT) {
        banDir(push.dir);
        push.stall = 0;
      }
    } else {
      push.stall = 0;
    }
  }

  // 选方向三层兜底：20 格内的墙/门 → 最近的可搜地标（废车场已被 lib.geo 剔除）
  //                  → 僵尸最少且有墙可挡的一侧。三层都空才放弃这一帧。
  const banned = bannedList();
  let dir = lib.pickShelterDir(raw, { exclude: banned });
  if (dir === "") dir = lib.nearestLandmarkDir(raw, LANDMARK_KINDS, {});
  if (dir === "") dir = lib.pickCalmDir(raw, { exclude: banned });
  if (dir === "") return null;

  push.dir = dir;
  push.lastX = pos.x;
  push.lastY = pos.y;
  push.ticks = 0;

  return {
    interrupt: false,
    reason: lib.eveningRushPhase(raw) === "rush" ? "idle_evening_shelter" : "idle_evening_late",
    action: {
      name: "nav_head",
      params: {
        dir,
        dist: PUSH_DIST,
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: true,
        bleedGuard: true,
      },
    },
  };
}

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(gate, safeRaw);
  advanceClock(push, safeRaw);

  const pos = lib.playerPos(safeRaw);

  // ---- ① 傍晚进屋优先（只在室外生效，跟下面室内撕布条互斥）----
  const evening = eveningPush(safeRaw, pos);
  if (evening !== null) return evening;

  // ---- ② 室内撕布条 ----
  const count = lib.countCleanBandages(safeRaw);

  // 先结算上一发的战果：这一帧只观察，不动手
  if (work.itemId !== 0) {
    const item = lib.findItemById(safeRaw, work.itemId);
    const gained = gate.countAtStart >= 0 && count > gate.countAtStart;
    if (item === null || gained) {
      // 撕成功：衣服没了，或者布条已经到手 —— 记住生效槽位，整套闸门清零。
      if (work.phase === "unequip") learned.unequip = work.slot;
      if (work.phase === "tear") learned.tear = work.slot;
      clearAll();
      return null;
    }
    if (work.phase === "unequip" && item.equipped !== true) {
      learned.unequip = work.slot; // 脱下来了，进入撕布阶段
      work.phase = "tear";
      work.slot = learned.tear >= 0 ? learned.tear : 0;
      work.slotTries = 0;
    } else if (work.phase === "unequip" && work.slotTries >= 2) {
      work.slot += 1;
      work.slotTries = 0;
    } else if (work.phase === "tear" && work.slotTries >= 1) {
      work.slot += 1;
      work.slotTries = 0;
    }
    if (work.phase === "unequip" && work.slot >= MAX_UNEQUIP_SLOTS) {
      abandon(work.itemId);
      return null;
    }
    if (work.phase === "tear" && work.slot >= MAX_TEAR_SLOTS) {
      abandon(work.itemId);
      return null;
    }
    if (work.dispatches >= MAX_TRIES_PER_ITEM) {
      abandon(work.itemId);
      return null;
    }
  }

  // 该不该开口
  if (count > 0) return null;                     // 已经有干净敷料，不再撕
  if (lib.isPlayerAsleep(safeRaw)) return null;    // 睡觉时别动
  if (!lib.isIndoorSafe(safeRaw)) return null;     // 门外有活口时站着撕衣 = 送死
  if (gate.ticks < MIN_GAP_TICKS) return null;     // 限速：两次下发至少隔 30 跳

  const bandage = lib.bandageGate(safeRaw);
  if (bandage.running || bandage.intentHeld) return null; // 正在包扎，别抢手
  if (lib.bodyBusy(safeRaw)) return null;                 // 身体被导航/战斗租用中，不抢方向盘

  // 选目标（work 里的那件还在就继续它，否则挑新的）
  let target = work.itemId !== 0 ? lib.findItemById(safeRaw, work.itemId) : null;
  if (target === null) {
    target = pickWornRippable(safeRaw);
    if (target === null) return null;
    resetWork();
    work.itemId = target.id;
    work.phase = target.equipped === true ? "unequip" : "tear";
    work.slot = work.phase === "unequip"
      ? (learned.unequip >= 0 ? learned.unequip : 0)
      : (learned.tear >= 0 ? learned.tear : 0);
    work.slotTries = 0;
    work.dispatches = 0;
    gate.countAtStart = count;
  }

  // 下发一次（走游戏右键菜单，路径同 skills/first_aid.js 的脱衣再撕）
  const shed = work.phase === "unequip";
  work.dispatches += 1;
  work.slotTries += 1;
  gate.ticks = 0; // 从现在起 30 跳内绝不再下发
  return {
    interrupt: false,
    reason: shed ? "idle_shed_for_rags" : "idle_tear_rags",
    action: {
      name: "interact_invoke",
      params: {
        target: { kind: "item", itemId: work.itemId },
        path: [work.slot],
        expectFn: shed ? UNEQUIP_FN : CRAFT_FN,
      },
    },
  };
}
