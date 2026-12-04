export const SKILL_META = {
  name: "care_self",
  description:
    "Unified self-care skill: mode='auto'|'prepare' (prepare tears garments to >=2 clean dressings when safe >3.5m), action='first_aid' (emergency bandage bleeding when >1.8m + rip clothing), 'eat_drink', 'fill_water', or 'all'.",
  params: {
    mode: "'auto' | 'prepare' (default 'auto'; 'prepare' or auto when cleanBandages<2 and safe >3.5m stocks >=2 clean dressings)",
    action: "'eat_drink' | 'fill_water' | 'first_aid' | 'all' (default 'all')",
    hungerThreshold: "eat when hunger >= this (default 0.15)",
    thirstThreshold: "drink when thirst >= this (default 0.15)",
    stockTarget: "craft clean rags until carrying at least this many clean dressings (default 0; >=2 in prepare/auto-prepare)",
    radius: "tile scan radius for indoor water source (default 3)",
    maxItems: "max actions per category (default 4)",
  },
};

const EAT_FN = "ISInventoryPaneContextMenu.onEatItems";
const DRINK_FN = "ISInventoryPaneContextMenu.onDrinkFluid";
const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const CRAFT_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const WATER_FN = "ISWorldObjectContextMenu.onTakeWater";

function totalWater(raw) {
  let sum = 0;
  for (const item of lib.inventoryItems(raw)) {
    if (lib.isWaterContainer(item)) sum += lib.numOf(item.fluid && item.fluid.amount, 0);
  }
  return Math.round(sum * 100) / 100;
}

function spiralOffsets(radius) {
  const out = [];
  for (let r = 0; r <= radius; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) === r) out.push({ dx, dy });
      }
    }
  }
  return out;
}

function garmentTearPriority(item) {
  if (!item) return 99;
  if (item.equipped !== true) return 0;
  const loc = String((item.clothing && item.clothing.bodyLocation) || "");
  if (/underwear|tank|tshirt|shirt/i.test(loc)) return 1;
  if (/sweater|hoodie|vest/i.test(loc)) return 2;
  return 3;
}

function hasApplyBandageAction(snap) {
  const actions = Array.isArray(snap && snap.state && snap.state.currentActions) ? snap.state.currentActions : [];
  for (let i = 0; i < actions.length; i += 1) {
    const act = actions[i];
    if (typeof act === "string" && act.indexOf("ISApplyBandage") >= 0) return true;
    if (act && typeof act === "object") {
      const tag = String(act.type || act.name || act.action || "");
      if (tag.indexOf("ISApplyBandage") >= 0) return true;
    }
  }
  return false;
}

function hasUnfullWaterContainer(raw) {
  for (const item of lib.inventoryItems(raw)) {
    if (!lib.isWaterContainer(item)) continue;
    const amt = lib.numOf(item.fluid && item.fluid.amount, 0);
    const cap = lib.numOf(item.fluid && item.fluid.capacity, 0);
    if (amt < cap - 0.05) return true;
  }
  return false;
}

function* doFirstAid(ctx, stockTarget, maxTears, mode) {
  const startRaw = ctx.raw() || {};
  const woundsStart = lib.woundSummary(startRaw);
  const hasWork = woundsStart.unbandaged > 0 || woundsStart.dirty > 0 || woundsStart.glass > 0;
  let bandaged = false;
  let needMore = hasWork ? woundsStart.unbandaged + woundsStart.dirty + woundsStart.glass : 0;

  if (hasWork && lib.countCleanBandages(startRaw) > 0) {
    const startDist = lib.activeThreats(startRaw).nearestStandingDist;
    if (woundsStart.bleeding > 0 && startDist > 1.8) {
      const emergency = startDist <= 3.5;
      const reply = yield ctx.call("bandage", { emergency });
      bandaged = true;
      yield* lib.waitUntil(ctx, (snap) => !hasApplyBandageAction(snap), 24);
      needMore = reply && reply.data && Array.isArray(reply.data.untreatedForLackOfBandages)
        ? reply.data.untreatedForLackOfBandages.length : 0;
    } else if (startDist > 2.5) {
      const reply = yield ctx.call("bandage", { emergency: false });
      bandaged = true;
      yield* lib.waitUntil(ctx, (snap) => !hasApplyBandageAction(snap), 24);
      needMore = reply && reply.data && Array.isArray(reply.data.untreatedForLackOfBandages)
        ? reply.data.untreatedForLackOfBandages.length : 0;
    }
  }

  const nowRaw = ctx.raw() || {};
  const safeDist = lib.activeThreats(nowRaw).nearestStandingDist;
  const autoPrepare = (mode === "prepare") || (mode === "auto" && lib.countCleanBandages(nowRaw) < 2 && safeDist > 3.5);
  const targetCount = Math.max(stockTarget, needMore, autoPrepare ? 2 : 0);
  const torn = [];
  const tried = {};
  for (let round = 0; round < maxTears + 4; round += 1) {
    const raw = ctx.raw() || {};
    const dist = lib.activeThreats(raw).nearestStandingDist;
    const curWounds = lib.woundSummary(raw);
    if (curWounds.bleeding > 0 && lib.countCleanBandages(raw) > 0 && dist > 1.8) {
      yield ctx.call("bandage", { emergency: dist <= 3.5 });
      bandaged = true;
      yield* lib.waitUntil(ctx, (snap) => !hasApplyBandageAction(snap), 24);
    }
    if (torn.length >= maxTears || lib.countCleanBandages(raw) >= targetCount) break;
    if (dist <= (curWounds.bleeding > 0 ? 2.2 : 3.5)) {
      return "僵尸贴近(" + (Math.round(dist * 10) / 10) + "m)中止撕布(包扎=" + (bandaged ? "是" : "否") + ",敷料=" + lib.countCleanBandages(raw) + ")";
    }
    const cands = lib.inventoryItems(raw)
      .filter((item) => item && tried[item.id] !== true && lib.isTearableGarment(item))
      .sort((left, right) => garmentTearPriority(left) - garmentTearPriority(right));
    if (cands.length === 0) break;
    const garment = cands[0];
    tried[garment.id] = true;
    if (garment.equipped === true) {
      const unHit = yield* lib.probeItemPath(ctx, garment.id, UNEQUIP_FN, 8, false);
      if (!unHit) continue;
      yield ctx.call("interact_invoke", { target: { kind: "item", itemId: garment.id }, path: unHit.path, expectFn: UNEQUIP_FN });
      const off = yield* lib.waitUntil(ctx, (snap) => {
        const cur = lib.findItemById(snap, garment.id);
        return !cur || cur.equipped !== true;
      }, 20);
      if (!off) continue;
    }
    const tearHit = yield* lib.probeItemPath(ctx, garment.id, CRAFT_FN, 10, true);
    if (!tearHit) continue;
    const cleanBefore = lib.countCleanBandages(ctx.raw());
    yield ctx.call("interact_invoke", { target: { kind: "item", itemId: garment.id }, path: tearHit.path, expectFn: CRAFT_FN });
    const gotRag = yield* lib.waitUntil(ctx, (snap) => lib.countCleanBandages(snap) > cleanBefore, 32);
    if (gotRag) torn.push(garment.name || garment.fullType);
  }

  const woundsNow = lib.woundSummary(ctx.raw());
  const distEnd = lib.activeThreats(ctx.raw()).nearestStandingDist;
  if ((woundsNow.unbandaged > 0 || woundsNow.dirty > 0 || woundsNow.glass > 0) && lib.countCleanBandages(ctx.raw()) > 0 && distEnd > (woundsNow.bleeding > 0 ? 1.8 : 2.5)) {
    yield ctx.call("bandage", { emergency: woundsNow.bleeding > 0 && distEnd <= 3.5 });
    bandaged = true;
    yield* lib.waitUntil(ctx, (snap) => !hasApplyBandageAction(snap), 24);
  }
  const endWounds = lib.woundSummary(ctx.raw());
  return "急救(包扎=" + (bandaged ? "是" : "否") + ",撕布=" + (torn.join("/") || "无") + ",余伤=" + endWounds.unbandaged + ",敷料=" + lib.countCleanBandages(ctx.raw()) + ")";
}

function* doEatDrink(ctx, hungerFloor, thirstFloor, maxItems) {
  const drunk = [];
  const eaten = [];
  for (let i = 0; i < maxItems; i += 1) {
    const raw = ctx.raw() || {};
    const thirstBefore = lib.numOf(raw.state && raw.state.thirst, 0);
    if (thirstBefore < thirstFloor) break;
    const drinks = lib.inventoryItems(raw).filter((item) => lib.isSafeDrink(item))
      .sort((left, right) => (Number(right.fluid.amount) || 0) - (Number(left.fluid.amount) || 0));
    if (drinks.length === 0) break;
    const item = drinks[0];
    const hit = yield* lib.probeItemPath(ctx, item.id, DRINK_FN, 8, true);
    if (!hit) break;
    const amtBefore = lib.numOf(item.fluid && item.fluid.amount, 0);
    yield ctx.call("interact_invoke", { target: { kind: "item", itemId: item.id }, path: hit.path, expectFn: DRINK_FN });
    yield* lib.waitUntil(ctx, (snap) => {
      const cur = lib.findItemById(snap, item.id);
      const nowAmt = cur && cur.fluid ? lib.numOf(cur.fluid.amount, amtBefore) : 0;
      return lib.numOf(snap && snap.state && snap.state.thirst, thirstBefore) < thirstBefore - 0.03 || !cur || nowAmt < amtBefore - 0.01;
    }, 12);
    drunk.push(item.name || item.fullType);
  }
  for (let i = 0; i < maxItems; i += 1) {
    const raw = ctx.raw() || {};
    const hungerBefore = lib.numOf(raw.state && raw.state.hunger, 0);
    if (hungerBefore < hungerFloor) break;
    const foods = lib.inventoryItems(raw).filter((item) => lib.isSafeFood(item))
      .sort((left, right) => (left.food.sealed === true ? 1 : 0) - (right.food.sealed === true ? 1 : 0));
    if (foods.length === 0) break;
    const item = foods[0];
    const hit = yield* lib.probeItemPath(ctx, item.id, EAT_FN, 8, true);
    if (!hit) break;
    yield ctx.call("interact_invoke", { target: { kind: "item", itemId: item.id }, path: hit.path, expectFn: EAT_FN });
    yield* lib.waitUntil(ctx, (snap) => lib.numOf(snap && snap.state && snap.state.hunger, hungerBefore) < hungerBefore - 0.03 || !lib.findItemById(snap, item.id), 12);
    eaten.push(item.name || item.fullType);
  }
  return "饮食(吃=" + (eaten.join("/") || "无") + ",喝=" + (drunk.join("/") || "无") + ")";
}

function* doFillWater(ctx, radius, action) {
  const startRaw = ctx.raw() || {};
  if (action === "all") {
    if (!hasUnfullWaterContainer(startRaw)) {
      return "灌水(跳过:无未满水容器)";
    }
    if (startRaw.fixtures && Array.isArray(startRaw.fixtures.fixtures)) {
      const hasWater = startRaw.fixtures.fixtures.some(
        (fixture) => fixture && fixture.kind === "water" && lib.numOf(fixture.distance, 99) <= 4.5
      );
      if (!hasWater) {
        return "灌水(跳过:周围4格无水源)";
      }
    }
  }
  const pos = lib.playerPos(startRaw);
  const waterBefore = totalWater(startRaw);
  const offsets = spiralOffsets(radius);
  for (let i = 0; i < offsets.length && i < 16; i += 1) {
    if (lib.activeThreats(ctx.raw()).nearestStandingDist <= 4.0) return "附近有僵尸中止灌水";
    const tx = Math.floor(pos.x) + offsets[i].dx;
    const ty = Math.floor(pos.y) + offsets[i].dy;
    const hit = (yield* lib.probeWorldPath(ctx, tx, ty, pos.z, WATER_FN, /全部|all|fill|灌满/i, 6)) ||
      (yield* lib.probeWorldPath(ctx, tx, ty, pos.z, WATER_FN, null, 6));
    if (!hit) continue;
    yield ctx.call("nav_approach", { x: tx, y: ty, z: pos.z, run: false, threatGuard: true });
    yield ctx.call("interact_invoke", { target: { kind: "world", x: tx, y: ty, z: pos.z }, path: hit.path, expectFn: WATER_FN });
    yield* lib.waitUntil(ctx, (snap) => totalWater(snap) > waterBefore + 0.05, 14);
    return "灌水(" + waterBefore + "->" + totalWater(ctx.raw()) + ")";
  }
  return "灌水(周围" + radius + "格无可用水槽)";
}

export function* run(params, ctx) {
  const opts = params || {};
  const mode = String(opts.mode || "auto").toLowerCase();
  const action = String(opts.action || (mode === "prepare" ? "first_aid" : "all")).toLowerCase();
  const hungerFloor = lib.numOf(opts.hungerThreshold, 0.15);
  const thirstFloor = lib.numOf(opts.thirstThreshold, 0.15);
  const stockTarget = Math.max(0, Math.min(6, Math.round(lib.numOf(opts.stockTarget, mode === "prepare" ? 2 : 0))));
  const radius = Math.max(1, Math.min(4, Math.round(lib.numOf(opts.radius, 3))));
  const maxItems = Math.max(1, Math.min(6, Math.round(lib.numOf(opts.maxItems, 4))));
  const notes = [];
  if (action === "first_aid" || action === "all" || mode === "prepare") notes.push(yield* doFirstAid(ctx, stockTarget, maxItems, mode));
  if (action === "eat_drink" || action === "all") notes.push(yield* doEatDrink(ctx, hungerFloor, thirstFloor, maxItems));
  if (action === "fill_water" || action === "all") notes.push(yield* doFillWater(ctx, radius, action));
  return ctx.done("自理完成：" + notes.join("；"));
}
