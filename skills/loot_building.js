export const SKILL_META = {
  name: "loot_building",
  description:
    "Loot containers across real rooms (state.buildingRooms, zero blind guesses). Priority: bag (auto-wear + pack heavy items) -> stronger melee weapon (reach>=1.05, cond>20%) -> clean bandage/medical -> safe drink/food -> shoes if needed. Stops if un-walled zombie < 4.5m.",
  params: {
    maxContainers: "maximum containers to inspect (default 20)",
    maxItems: "maximum items to pick up (default 14)",
    sweepRooms: "walk through remaining rooms in state.buildingRooms (default true)",
  },
};

const ROOM_PRIORITY = ["armory", "medical", "kitchen", "storage", "garage", "bedroom", "bathroom", "office", "livingroom", "diningroom", "hall"];
const MAX_BOX_MISSES = 2;

function containerList(raw) {
  return Array.isArray(raw && raw.containers && raw.containers.containers) ? raw.containers.containers : [];
}

function findBox(raw, key) {
  return containerList(raw).find((box) => box && box.containerKey === key) || null;
}

function pickNextContainer(raw, dead, misses) {
  let best = null;
  let bestDist = Infinity;
  for (const box of containerList(raw).slice(0, 32)) {
    if (!box || typeof box.containerKey !== "string" || dead[box.containerKey] === true) continue;
    if (lib.numOf(misses[box.containerKey], 0) >= MAX_BOX_MISSES) continue;
    const hasLoot = (Array.isArray(box.items) && box.items.length > 0) || lib.numOf(box.itemCount, 0) > 0;
    if (!hasLoot) {
      dead[box.containerKey] = true;
      continue;
    }
    const dist = lib.numOf(box.distance, 99);
    if (dist < bestDist) {
      bestDist = dist;
      best = box;
    }
  }
  return best;
}

function gradeBox(box, raw) {
  const picks = [];
  const lootCtx = lib.makeLootContext(raw);
  const items = Array.isArray(box && box.items) ? box.items : [];
  for (let i = 0; i < items.length && i < 30; i += 1) {
    const grade = lib.lootGrade(items[i], raw, lootCtx);
    if (grade !== null) picks.push({ item: items[i], grade });
  }
  return picks.sort((left, right) => right.grade.priority - left.grade.priority || right.grade.score - left.grade.score);
}

function orderRealRooms(raw) {
  const real = lib.playerPos(raw).buildingRooms;
  const ranked = [];
  for (const pref of ROOM_PRIORITY) {
    for (const rm of real) {
      if (rm.toLowerCase() === pref && ranked.indexOf(rm) < 0) ranked.push(rm);
    }
  }
  for (const rm of real) {
    if (ranked.indexOf(rm) < 0) ranked.push(rm);
  }
  return ranked;
}

function* packIntoBag(ctx) {
  const raw = ctx.raw() || {};
  const bag = lib.currentBackBag(raw);
  if (!bag || !bag.key) return 0;
  let moved = 0;
  for (const item of lib.inventoryItems(raw)) {
    if (moved >= 6) break;
    if (!item || item.equipped === true || item.container !== "inventory") continue;
    if (lib.isCleanBandage(item) || lib.isWearableBag(item) || lib.numOf(item.weight, 0) < 0.4) continue;
    const res = yield ctx.call("transfer_item", { itemId: item.id, from: "inventory", to: bag.key });
    if (res && res.ok) moved += 1;
  }
  return moved;
}

function* takeOne(ctx, boxKey, item, grade, pickedNames) {
  const freshState = (ctx.raw() || {}).state || {};
  if (grade.tier !== "bag" && lib.numOf(freshState.inventoryWeight, 0) + lib.numOf(item.weight, 0) > lib.numOf(freshState.maxWeight, 10) * 0.96) return false;

  const res = yield ctx.call("transfer_item", { itemId: item.id, from: boxKey, to: "inventory" });
  if (!res || !res.ok) return false;
  yield* lib.waitQuiet(ctx, 1);

  const verifyRaw = ctx.raw() || {};
  const carried = lib.findItemById(verifyRaw, item.id);
  if (!carried) return false;
  pickedNames.push(carried.name || carried.fullType);

  if (grade.tier === "bag") {
    const curBag = lib.currentBackBag(verifyRaw);
    if (!curBag || lib.bagCapacityOf(carried) > curBag.capacity) {
      yield ctx.call("wear_item", { itemId: carried.id });
      yield* lib.waitUntil(ctx, (snap) => { const found = lib.findItemById(snap, carried.id); return Boolean(found && found.equipped === true); }, 12);
      yield ctx.emit("背上 " + (carried.name || "背包"), "gain");
      yield* packIntoBag(ctx);
    }
  } else if (grade.tier === "shoes") {
    yield ctx.call("wear_item", { itemId: carried.id });
  } else if (grade.tier === "weapon" && lib.weaponSwapWorthwhile(lib.equippedMeleeWeapon(verifyRaw), carried)) {
    yield ctx.call("equip_weapon", { itemId: carried.id });
    yield* lib.waitUntil(ctx, (snap) => { const found = lib.findItemById(snap, carried.id); return Boolean(found && found.equipped === true); }, 12);
    yield ctx.emit("换上武器 " + (carried.name || carried.fullType), "gain");
  }
  return true;
}

export function* run(params, ctx) {
  const opts = params || {};
  const maxContainers = Math.max(1, Math.min(40, Math.round(lib.numOf(opts.maxContainers, 20))));
  const maxItems = Math.max(1, Math.min(25, Math.round(lib.numOf(opts.maxItems, 14))));
  const sweepRooms = opts.sweepRooms !== false;
  const dead = {};
  const misses = {};
  const triedRooms = {};
  const pickedNames = [];
  let checkedCount = 0;
  let roomCursor = 0;

  const startRaw = ctx.raw() || {};
  const realRooms = orderRealRooms(startRaw);
  const startRoom = lib.playerPos(startRaw).roomName;
  if (startRoom !== "") triedRooms[startRoom.toLowerCase()] = true;

  for (let round = 0; round < maxContainers + realRooms.length + 2; round += 1) {
    const raw = ctx.raw() || {};
    const threats = lib.activeThreats(raw);
    if (threats.nearestStandingDist < 4.5) {
      return ctx.done("搜刮途中发现近处未隔墙僵尸(" + Math.round(threats.nearestStandingDist * 10) / 10 + "m)，已翻" + checkedCount + "容器，拿到：" + (pickedNames.join("、") || "无"));
    }
    if (checkedCount >= maxContainers || pickedNames.length >= maxItems) break;

    const state = raw.state || {};
    const weight = lib.numOf(state.inventoryWeight, 0);
    const maxWeight = lib.numOf(state.maxWeight, 10);
    if (weight >= maxWeight * 0.88) {
      const packed = yield* packIntoBag(ctx);
      const afterW = lib.numOf(((ctx.raw() || {}).state || {}).inventoryWeight, weight);
      if (packed === 0 && afterW >= maxWeight * 0.92) {
        return ctx.done("负重已满(" + Math.round(afterW * 10) / 10 + "/" + maxWeight + ")，拿到：" + (pickedNames.join("、") || "无"));
      }
    }

    const box = pickNextContainer(raw, dead, misses);
    if (box !== null) {
      yield ctx.call("nav_approach", { x: box.x, y: box.y, z: box.z, run: false, threatGuard: true });
      yield* lib.waitQuiet(ctx, 1);
      const freshRaw = ctx.raw() || {};
      const freshBox = findBox(freshRaw, box.containerKey) || box;
      checkedCount += 1;
      const picks = gradeBox(freshBox, freshRaw);
      let tookAny = false;
      for (const entry of picks) {
        if (pickedNames.length >= maxItems) break;
        if (yield* takeOne(ctx, freshBox.containerKey, entry.item, entry.grade, pickedNames)) tookAny = true;
      }
      if (tookAny || picks.length === 0) dead[box.containerKey] = true;
      else misses[box.containerKey] = lib.numOf(misses[box.containerKey], 0) + 1;
      continue;
    }

    if (!sweepRooms || roomCursor >= realRooms.length) break;
    let targetRoom = "";
    while (roomCursor < realRooms.length) {
      const cand = realRooms[roomCursor];
      roomCursor += 1;
      if (!triedRooms[cand.toLowerCase()]) {
        targetRoom = cand;
        triedRooms[cand.toLowerCase()] = true;
        break;
      }
    }
    if (targetRoom === "") break;
    const pos = lib.playerPos(ctx.raw() || {});
    const navParams = { roomName: targetRoom, run: false, threatGuard: true };
    if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
    yield ctx.call("nav_room", navParams);
  }
  return ctx.done("搜楼结束：检查" + checkedCount + "容器（房间:" + (realRooms.join(",") || "当前房") + "），拿到：" + (pickedNames.join("、") || "无"));
}
