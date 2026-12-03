export const SKILL_META = {
  name: "loot_building",
  description:
    "Incrementally loot containers in the current building across rooms (never trips 5ms budget), upgrading backpacks and melee weapons without downgrading, grabbing bandages/water/safe food, and stashing heavy items into the worn backpack.",
  params: {
    maxContainers: "maximum containers to inspect (default 20)",
    sweepRooms: "walk to other named rooms in the same building when local containers run out (default true)",
    maxItems: "maximum items to pick up in one run (default 14)",
  },
};

const ROOM_SWEEP = ["kitchen", "livingroom", "bedroom", "bathroom", "storage", "garage", "office", "hall", "diningroom", "armory", "medical"];

function* packIntoBag(ctx) {
  const raw = ctx.raw() || {};
  const bag = lib.currentBackBag(raw);
  if (!bag || !bag.key) return 0;

  let moved = 0;
  const items = lib.inventoryItems(raw);
  for (let i = 0; i < items.length && moved < 5; i += 1) {
    const item = items[i];
    if (!item || item.equipped === true || item.container !== "inventory") continue;
    if (lib.isCleanBandage(item) || lib.isWearableBag(item)) continue;
    if (Number(item.weight) < 0.4) continue;
    const res = yield ctx.call("transfer_item", { itemId: item.id, from: "inventory", to: bag.key });
    if (res && res.ok) moved += 1;
  }
  return moved;
}

function pickNextContainer(raw, visited) {
  const list = Array.isArray(raw && raw.containers && raw.containers.containers) ? raw.containers.containers : [];
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < list.length && i < 32; i += 1) {
    const box = list[i];
    if (!box || typeof box.containerKey !== "string") continue;
    if (visited[box.containerKey] === true) continue;
    const items = Array.isArray(box.items) ? box.items : [];
    if (items.length === 0) {
      visited[box.containerKey] = true;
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

// 武器换装只看武器分，不看 lootGrade 给的 tier：
// lootGrade 的 tier 是「值不值得捡」的排序，不是「能不能打」的判据，两者混用会导致
// 拿到比手上更好的刀却因为 tier 不是 weapon 而一直别在腰上。未报废 + 武器分更高就换。
function* maybeEquipBetterWeapon(ctx, carried) {
  if (!carried || typeof carried !== "object") return;
  if (!carried.weapon || carried.weapon.ranged === true) return;
  if (carried.equipped === true) return;
  if (lib.isWornOutWeapon(carried)) return;

  const carriedScore = lib.weaponScore(carried);
  if (carriedScore <= 0) return;

  const freshRaw = ctx.raw() || {};
  const curWep = lib.equippedMeleeWeapon(freshRaw);
  if (curWep && Number(curWep.id) === Number(carried.id)) return;
  const curScore = curWep ? lib.weaponScore(curWep) : 0;
  if (carriedScore <= curScore * 1.05) return;

  yield ctx.call("equip_weapon", { itemId: carried.id });
  yield* lib.waitQuiet(ctx, 2);
  yield ctx.emit("换上武器 " + (carried.name || carried.fullType), "gain");
}

export function* run(params, ctx) {
  const opts = params || {};
  const maxContainers = Math.max(1, Math.min(40, Math.round(lib.numOf(opts.maxContainers, 20))));
  const maxItems = Math.max(1, Math.min(25, Math.round(lib.numOf(opts.maxItems, 14))));
  const sweepRooms = opts.sweepRooms !== false;

  const visited = {};
  const triedRooms = {};
  const pickedNames = [];
  let checkedCount = 0;
  let roomCursor = 0;

  for (let round = 0; round < maxContainers + ROOM_SWEEP.length; round += 1) {
    const raw = ctx.raw() || {};
    const threats = lib.activeThreats(raw);
    if (threats.nearestStandingDist <= 4.5) {
      return ctx.done("搜刮途中发现近处僵尸（" + Math.round(threats.nearestStandingDist * 10) / 10 + "m），已翻 " + checkedCount + " 个容器、拿到 " + pickedNames.length + " 件");
    }

    const state = raw.state || {};
    const weight = lib.numOf(state.inventoryWeight, 0);
    const maxWeight = lib.numOf(state.maxWeight, 10);
    if (weight >= maxWeight * 0.88) {
      const packed = yield* packIntoBag(ctx);
      const afterWeight = lib.numOf((ctx.raw() && ctx.raw().state || {}).inventoryWeight, weight);
      if (packed === 0 && afterWeight >= maxWeight * 0.92) {
        return ctx.done("负重已满（" + Math.round(afterWeight * 10) / 10 + "/" + maxWeight + "），结束搜楼；拿到：" + (pickedNames.join("、") || "无"));
      }
    }

    const box = pickNextContainer(ctx.raw(), visited);
    if (box !== null) {
      visited[box.containerKey] = true;
      checkedCount += 1;
      if (checkedCount > maxContainers) break;

      const latestRaw = ctx.raw() || {};
      const picks = [];
      const lootCtx = lib.makeLootContext(latestRaw);
      const items = Array.isArray(box.items) ? box.items : [];
      for (let i = 0; i < items.length && i < 30; i += 1) {
        const grade = lib.lootGrade(items[i], latestRaw, lootCtx);
        if (grade !== null) picks.push({ item: items[i], grade });
      }
      if (picks.length === 0) continue;
      picks.sort((left, right) => right.grade.priority - left.grade.priority || right.grade.score - left.grade.score);

      if (lib.numOf(box.distance, 0) > 1.8) {
        yield ctx.call("nav_approach", { x: box.x, y: box.y, z: box.z, run: false, threatGuard: true });
      }

      for (let k = 0; k < picks.length && k < 4 && pickedNames.length < maxItems; k += 1) {
        const entry = picks[k];
        const freshRaw = ctx.raw() || {};
        const curWeight = lib.numOf((freshRaw.state || {}).inventoryWeight, 0);
        const curMax = lib.numOf((freshRaw.state || {}).maxWeight, 10);
        if (entry.grade.tier !== "bag" && curWeight + lib.numOf(entry.item.weight, 0) > curMax * 0.96) {
          continue;
        }
        const res = yield ctx.call("transfer_item", {
          itemId: entry.item.id,
          from: box.containerKey,
          to: "inventory",
        });
        if (!res || !res.ok) continue;
        yield* lib.waitQuiet(ctx, 2);

        const verifyRaw = ctx.raw() || {};
        const carried = lib.findItemById(verifyRaw, entry.item.id);
        if (!carried) continue;
        pickedNames.push(carried.name || carried.fullType);

        if (entry.grade.tier === "bag") {
          const curBag = lib.currentBackBag(verifyRaw);
          if (!curBag || lib.bagCapacityOf(carried) > curBag.capacity) {
            yield ctx.call("wear_item", { itemId: carried.id });
            yield* lib.waitQuiet(ctx, 2);
            yield ctx.emit("背上 " + carried.name, "gain");
            yield* packIntoBag(ctx);
          }
        } else if (entry.grade.tier === "shoes") {
          yield ctx.call("wear_item", { itemId: carried.id });
        }

        // 无论 lootGrade 判的是哪一档，只要是更好的近战武器就换上。
        yield* maybeEquipBetterWeapon(ctx, carried);
      }

      if (pickedNames.length >= maxItems) break;
      continue;
    }

    const pos = lib.playerPos(ctx.raw());
    if (!sweepRooms || pos.isOutside || roomCursor >= ROOM_SWEEP.length) break;
    if (pos.roomName) triedRooms[pos.roomName.toLowerCase()] = true;

    let nextRoom = null;
    while (roomCursor < ROOM_SWEEP.length) {
      const cand = ROOM_SWEEP[roomCursor];
      roomCursor += 1;
      if (triedRooms[cand] !== true) {
        nextRoom = cand;
        triedRooms[cand] = true;
        break;
      }
    }
    if (nextRoom === null) break;

    const navParams = { roomName: nextRoom, run: false, threatGuard: true };
    if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
    yield ctx.call("nav_room", navParams);
  }

  return ctx.done(
    "搜楼完成：翻查 " + checkedCount + " 个容器，拿到 " + pickedNames.length + " 件" +
    (pickedNames.length > 0 ? "（" + pickedNames.join("、") + "）" : "（未见高价值物资）")
  );
}
