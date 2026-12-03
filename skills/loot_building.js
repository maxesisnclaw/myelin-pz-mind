export const SKILL_META = {
  name: "loot_building",
  description:
    "Incrementally loot containers in the current building across rooms: backpacks, melee weapons, guns and ammo, bandages and medkits, tearable cloth, water, safe food.",
  params: {
    maxContainers: "maximum containers to inspect (default 20)",
    sweepRooms: "walk to other named rooms in the same building when local containers run out (default true)",
    maxItems: "maximum items to pick up in one run (default 14)",
  },
};

const ROOM_SWEEP = ["kitchen", "livingroom", "bedroom", "bathroom", "storage", "garage", "office", "hall", "diningroom", "armory", "medical"];

// 一个容器最多两次拿取失败就不再回来。没有这道限制，物品清单过期（快照里有、实际已空）
// 会把同一个格子反复选中，maxContainers 的额度全烧在同一张抽屉上——第 69 代就是翻了 17 个容器只捡到豌豆。
const MAX_BOX_MISSES = 2;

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

function containerList(raw) {
  return Array.isArray(raw && raw.containers && raw.containers.containers) ? raw.containers.containers : [];
}

function findBox(raw, key) {
  const list = containerList(raw);
  for (let i = 0; i < list.length; i += 1) {
    const box = list[i];
    if (box && box.containerKey === key) return box;
  }
  return null;
}

function boxItems(box) {
  return box && Array.isArray(box.items) ? box.items : [];
}

// 「这个容器里可能还有东西」：要么快照展开了物品清单，要么它自己报的 itemCount > 0
// （后者说明清单只是这一帧没展开，值得走近再看一眼，不能当成空箱子跳过）。
function boxHasLoot(box) {
  if (!box) return false;
  if (boxItems(box).length > 0) return true;
  return lib.numOf(box.itemCount, 0) > 0;
}

function pickNextContainer(raw, dead, misses) {
  const list = containerList(raw);
  let best = null;
  let bestDist = Infinity;
  for (let i = 0; i < list.length && i < 32; i += 1) {
    const box = list[i];
    if (!box || typeof box.containerKey !== "string") continue;
    if (dead[box.containerKey] === true) continue;
    if (lib.numOf(misses[box.containerKey], 0) >= MAX_BOX_MISSES) continue;
    if (!boxHasLoot(box)) {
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
  const items = boxItems(box);
  for (let i = 0; i < items.length && i < 30; i += 1) {
    const grade = lib.lootGrade(items[i], raw, lootCtx);
    if (grade !== null) picks.push({ item: items[i], grade });
  }
  picks.sort((left, right) => right.grade.priority - left.grade.priority || right.grade.score - left.grade.score);
  return picks;
}

// 走到容器跟前再重读一次它的物品清单：transfer_item 的失败绝大多数是「快照清单过期」，
// 站在原地继续按旧 id 硬拿只会把这一趟的额度全部浪费掉。
function* refreshBox(ctx, box) {
  yield ctx.call("nav_approach", { x: box.x, y: box.y, z: box.z, run: false, threatGuard: true });
  yield* lib.waitQuiet(ctx, 2);
  return findBox(ctx.raw() || {}, box.containerKey);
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

// 枪只捡、不当场装备：手上必须继续攥着近战武器（战斗反射只认手上的近战武器），
// 而弹匣没插好、子弹没压上的枪拿在手里等于空手。装弹是回家后按手册流程单独做的事。
function* announcePick(ctx, tier, item) {
  const name = (item && (item.name || item.fullType)) || "物品";
  if (tier === "gun") yield ctx.emit("捡到枪 " + name + "（回家再装弹）", "gain");
  else if (tier === "ammo") yield ctx.emit("拿到子弹 " + name, "gain");
  else if (tier === "medkit") yield ctx.emit("捡到急救箱 " + name, "gain");
  else if (tier === "rag") yield ctx.emit("捡到能撕布条的 " + name, "gain");
}

function* takeOne(ctx, boxKey, item, grade, pickedNames) {
  const freshRaw = ctx.raw() || {};
  const curWeight = lib.numOf((freshRaw.state || {}).inventoryWeight, 0);
  const curMax = lib.numOf((freshRaw.state || {}).maxWeight, 10);
  if (grade.tier !== "bag" && curWeight + lib.numOf(item.weight, 0) > curMax * 0.96) return false;

  const res = yield ctx.call("transfer_item", { itemId: item.id, from: boxKey, to: "inventory" });
  if (!res || !res.ok) return false;
  yield* lib.waitQuiet(ctx, 2);

  const verifyRaw = ctx.raw() || {};
  const carried = lib.findItemById(verifyRaw, item.id);
  if (!carried) return false;
  pickedNames.push(carried.name || carried.fullType);

  if (grade.tier === "bag") {
    const curBag = lib.currentBackBag(verifyRaw);
    if (!curBag || lib.bagCapacityOf(carried) > curBag.capacity) {
      yield ctx.call("wear_item", { itemId: carried.id });
      yield* lib.waitQuiet(ctx, 2);
      yield ctx.emit("背上 " + carried.name, "gain");
      yield* packIntoBag(ctx);
    }
  } else if (grade.tier === "shoes") {
    yield ctx.call("wear_item", { itemId: carried.id });
  }

  yield* announcePick(ctx, grade.tier, carried);
  // 无论 lootGrade 判的是哪一档，只要是更好的近战武器就换上。
  yield* maybeEquipBetterWeapon(ctx, carried);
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
  // nav_room 失败的房间（不存在 / 导航放弃）这一层就是进不去：永久拉黑，连败两个就收工。
  const deadRooms = {};
  const pickedNames = [];
  let checkedCount = 0;
  let roomCursor = 0;
  let roomFails = 0;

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

    const box = pickNextContainer(ctx.raw(), dead, misses);
    if (box !== null) {
      const boxKey = box.containerKey;
      let liveBox = box;
      checkedCount += 1;
      if (checkedCount > maxContainers) break;

      // 快照只报了 itemCount、没展开 items：走近让下一帧把清单发全，别把有货的箱子当空的跳过。
      if (boxItems(liveBox).length === 0) {
        const refreshed = yield* refreshBox(ctx, box);
        if (refreshed) liveBox = refreshed;
        if (boxItems(liveBox).length === 0) {
          dead[boxKey] = true;
          continue;
        }
      }

      const latestRaw = ctx.raw() || {};
      const picks = gradeBox(liveBox, latestRaw);
      if (picks.length === 0) {
        // 东西都看过了、没有值得拿的：这个箱子已经翻干净，不再回来。
        dead[boxKey] = true;
        continue;
      }

      if (lib.numOf(liveBox.distance, 0) > 1.8) {
        yield ctx.call("nav_approach", { x: liveBox.x, y: liveBox.y, z: liveBox.z, run: false, threatGuard: true });
      }

      const failed = [];
      for (let k = 0; k < picks.length && k < 4 && pickedNames.length < maxItems; k += 1) {
        const entry = picks[k];
        const took = yield* takeOne(ctx, boxKey, entry.item, entry.grade, pickedNames);
        if (!took) failed.push(entry);
      }

      // 第一轮失败几乎总是清单过期：贴近重读一次，按「物品是否真的还在」给它第二次机会。
      // 一件都没拿到才算一次 miss，保证同一个格子最多占两次额度。
      if (failed.length > 0 && pickedNames.length < maxItems) {
        const retryBox = yield* refreshBox(ctx, liveBox);
        const retryItems = boxItems(retryBox);
        let won = 0;
        for (let f = 0; f < failed.length && pickedNames.length < maxItems; f += 1) {
          const entry = failed[f];
          const targetId = Number(entry.item.id);
          let stillThere = false;
          for (let i = 0; i < retryItems.length && i < 30; i += 1) {
            if (Number(retryItems[i].id) === targetId) {
              stillThere = true;
              break;
            }
          }
          if (!stillThere) continue;
          const ok = yield* takeOne(ctx, boxKey, entry.item, entry.grade, pickedNames);
          if (ok) won += 1;
        }
        if (won === 0) misses[boxKey] = lib.numOf(misses[boxKey], 0) + 1;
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
      if (deadRooms[cand] === true) continue;
      if (triedRooms[cand] !== true) {
        nextRoom = cand;
        triedRooms[cand] = true;
        break;
      }
    }
    if (nextRoom === null) break;

    const navParams = { roomName: nextRoom, run: false, threatGuard: true };
    if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
    const navRes = yield ctx.call("nav_room", navParams);
    const navErr = String((navRes && navRes.error) || "");
    if (!navRes || navRes.ok !== true || navErr.indexOf("no_room") >= 0 || navErr.indexOf("nav_failed") >= 0) {
      deadRooms[nextRoom] = true;
      roomFails += 1;
      if (roomFails >= 2) {
        return ctx.done("本楼其余房间不可达，已搜 " + checkedCount + " 个容器");
      }
    }
  }

  return ctx.done(
    "搜楼完成：翻查 " + checkedCount + " 个容器，拿到 " + pickedNames.length + " 件" +
    (pickedNames.length > 0 ? "（" + pickedNames.join("、") + "）" : "（未见高价值物资）")
  );
}
