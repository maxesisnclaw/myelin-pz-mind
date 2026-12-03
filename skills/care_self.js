export const SKILL_META = {
  name: "care_self",
  description:
    "Unified self-care skill: action='first_aid' (bandage wounds + unequip/tear clean garments to stockTarget), 'eat_drink' (probed onEatItems/onDrinkFluid), 'fill_water' (probed indoor sink onTakeWater), or 'all'.",
  params: {
    action: "'eat_drink' | 'fill_water' | 'first_aid' | 'all' (default 'all')",
    hungerThreshold: "eat when hunger >= this (default 0.15)",
    thirstThreshold: "drink when thirst >= this (default 0.15)",
    stockTarget: "craft clean rags until carrying at least this many clean dressings (default 0)",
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

function* doFirstAid(ctx, stockTarget, maxTears) {
  const woundsStart = lib.woundSummary(ctx.raw());
  const hasWork = woundsStart.unbandaged > 0 || woundsStart.dirty > 0 || woundsStart.glass > 0;
  let bandaged = false;
  let needMore = hasWork ? woundsStart.unbandaged + woundsStart.dirty + woundsStart.glass : 0;

  if (hasWork && lib.countCleanBandages(ctx.raw()) > 0) {
    const reply = yield ctx.call("bandage", { emergency: false });
    bandaged = true;
    yield* lib.waitQuiet(ctx, 10);
    needMore = reply && reply.data && Array.isArray(reply.data.untreatedForLackOfBandages)
      ? reply.data.untreatedForLackOfBandages.length : 0;
  }

  const targetCount = Math.max(stockTarget, needMore);
  const torn = [];
  const tried = {};
  for (let round = 0; round < maxTears + 4; round += 1) {
    const raw = ctx.raw() || {};
    if (lib.activeThreats(raw).nearestStandingDist <= 2.5) return "僵尸贴近中止急救";
    if (torn.length >= maxTears || lib.countCleanBandages(raw) >= targetCount) break;
    const cands = lib.inventoryItems(raw)
      .filter((item) => item && tried[item.id] !== true && lib.isTearableGarment(item))
      .sort((left, right) => (left.equipped === true ? 1 : 0) - (right.equipped === true ? 1 : 0));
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
    const gotRag = yield* lib.waitUntil(ctx, (snap) => lib.countCleanBandages(snap) > cleanBefore || !lib.findItemById(snap, garment.id), 32);
    if (gotRag) torn.push(garment.name || garment.fullType);
  }

  const woundsNow = lib.woundSummary(ctx.raw());
  if ((woundsNow.unbandaged > 0 || woundsNow.dirty > 0 || woundsNow.glass > 0) && lib.countCleanBandages(ctx.raw()) > 0) {
    yield ctx.call("bandage", { emergency: false });
    bandaged = true;
    yield* lib.waitQuiet(ctx, 10);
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

function* doFillWater(ctx, radius) {
  const startRaw = ctx.raw() || {};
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
  const action = String(opts.action || "all").toLowerCase();
  const hungerFloor = lib.numOf(opts.hungerThreshold, 0.15);
  const thirstFloor = lib.numOf(opts.thirstThreshold, 0.15);
  const stockTarget = Math.max(0, Math.min(6, Math.round(lib.numOf(opts.stockTarget, 0))));
  const radius = Math.max(1, Math.min(4, Math.round(lib.numOf(opts.radius, 3))));
  const maxItems = Math.max(1, Math.min(6, Math.round(lib.numOf(opts.maxItems, 4))));
  const notes = [];
  if (action === "first_aid" || action === "all") notes.push(yield* doFirstAid(ctx, stockTarget, maxItems));
  if (action === "eat_drink" || action === "all") notes.push(yield* doEatDrink(ctx, hungerFloor, thirstFloor, maxItems));
  if (action === "fill_water" || action === "all") notes.push(yield* doFillWater(ctx, radius));
  return ctx.done("自理完成：" + notes.join("；"));
}
