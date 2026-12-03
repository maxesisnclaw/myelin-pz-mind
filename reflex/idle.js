// 干净敷料为 0、人在隔墙安全的室内时，自己把身上能撕的棉衣撕成布条备着。
// 动机：第 64/65 代都是流血时找不到干净敷料而死（见 knowledge/survival_playbook.md 铁律 5/6）。
//
// 为什么在 idle 而不是 guard/tactics：这不救命，是「发呆时顺手备货」，绝不能跟前台抢方向盘，
// 所以只在 guard/tactics/motion 全都不吭声、而且身体没被导航或战斗姿态租用时才出一手，interrupt 恒为 false。
//
// 为什么必须走右键菜单 + 闸门：撕衣/脱衣是游戏自己的菜单项（interact_invoke 调
// ISInventoryPaneContextMenu.onUnEquip / OnNewCraft，路径写法与 skills/first_aid.js 里
// 已验证的「先脱下、再撕」完全一致）。lib/menu.js 里的 probeItemPath 是协程（要靠 ctx yield 拿回执），
// 4Hz 同步反射里用不了，所以这里不另写一套探测器，而是：
//   - 反射拿不到菜单回执 → 只能按槽位逐个试，命中的槽位记进 learned，下次（以及下一件衣服）直接命中；
//   - expectFn 不符时 bridge 只构建菜单、不执行任何一项（见 knowledge/engine_facts.md 第 6 条），扫错槽位无害。
//
// 闸门（这是重点，否则每 250ms 重下一遍会把动画从头重开，永远撕不完）：
//   1. 两次下发之间至少隔 MIN_GAP_TICKS 个快照（30 跳 ≈ 7.5s），下发即清零时钟；
//   2. 同一件衣服（按 itemId）的同一阶段、同一槽位只点一次，绝不重复点（脱衣容错 2 次）；
//   3. 一件衣服最多下发 MAX_TRIES_PER_ITEM 次，扫完就记进 abandoned，别在一件上耗死；
//   4. 撕成功（布条出现在背包 → countCleanBandages 上升，或衣服消失）立刻清空整套闸门并记住生效槽位。
const TICK_MS = 250;
const MIN_GAP_TICKS = 30;
const MAX_UNEQUIP_SLOTS = 6;
const MAX_TEAR_SLOTS = 10;
const MAX_TRIES_PER_ITEM = 16;

const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const CRAFT_FN = "ISInventoryPaneContextMenu.OnNewCraft";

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

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

// 4Hz 快照 -> 以 250ms 为单位的跳数；同一帧重复求值只算一次（跟 lib/bandage.js 同一套写法）。
function advanceClock(raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (gate.lastStamp > 0 && stamp > gate.lastStamp) {
      const rawDelta = Math.round((stamp - gate.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(60, rawDelta > 0 ? rawDelta : 1));
      gate.ticks = Math.min(9999, gate.ticks + delta);
    }
    gate.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== gate.lastFrame) {
    gate.lastFrame = frame;
    gate.ticks = Math.min(9999, gate.ticks + 1);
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

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);

  const count = lib.countCleanBandages(safeRaw);

  // ---- 先结算上一发的战果：这一帧只观察，不动手 ----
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

  // ---- 该不该开口 ----
  if (count > 0) return null;                     // 已经有干净敷料，不再撕
  if (lib.isPlayerAsleep(safeRaw)) return null;    // 睡觉时别动
  if (!lib.isIndoorSafe(safeRaw)) return null;     // 门外有活口时站着撕衣 = 送死
  if (gate.ticks < MIN_GAP_TICKS) return null;     // 限速：两次下发至少隔 30 跳

  const bandage = lib.bandageGate(safeRaw);
  if (bandage.running || bandage.intentHeld) return null; // 正在包扎，别抢手
  if (lib.bodyBusy(safeRaw)) return null;                 // 身体被导航/战斗租用中，不抢方向盘

  // ---- 选目标（work 里的那件还在就继续它，否则挑新的）----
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

  // ---- 下发一次（走游戏右键菜单，路径同 skills/first_aid.js 的脱衣再撕）----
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
