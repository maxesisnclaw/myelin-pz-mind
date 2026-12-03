export const SKILL_META = {
  name: "first_aid",
  description:
    "Full wound care (bandage, glass removal, dirty bandage swap) plus crafting clean ripped sheets from rippable garments when clean dressings are missing or below stockTarget.",
  params: {
    stockTarget: "craft clean rags until carrying at least this many clean dressings (default 0 = only for current wounds)",
    maxTears: "maximum garments to tear in one run (default 5)",
  },
};

const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const CRAFT_FN = "ISInventoryPaneContextMenu.OnNewCraft";

function pickTearable(raw, triedIds) {
  const candidates = lib.inventoryItems(raw).filter((item) => {
    if (!item || triedIds[item.id] === true) return false;
    return lib.isTearableGarment(item);
  });
  if (candidates.length === 0) return null;
  candidates.sort((left, right) => {
    const lWorn = left.equipped === true ? 1 : 0;
    const rWorn = right.equipped === true ? 1 : 0;
    return lWorn - rWorn;
  });
  return candidates[0];
}

export function* run(params, ctx) {
  const opts = params || {};
  const stockTarget = Math.max(0, Math.min(6, Math.round(lib.numOf(opts.stockTarget, 0))));
  const maxTears = Math.max(1, Math.min(6, Math.round(lib.numOf(opts.maxTears, 5))));

  const woundsStart = lib.woundSummary(ctx.raw());
  const hasWork = woundsStart.unbandaged > 0 || woundsStart.dirty > 0 || woundsStart.glass > 0;
  let bandagedOnce = false;
  let needMoreBandages = 0;

  if (hasWork && lib.countCleanBandages(ctx.raw()) > 0) {
    const reply = yield ctx.call("bandage", { emergency: false });
    bandagedOnce = true;
    yield* lib.waitQuiet(ctx, 8);
    const untreated = reply && reply.data && Array.isArray(reply.data.untreatedForLackOfBandages)
      ? reply.data.untreatedForLackOfBandages.length : 0;
    needMoreBandages = untreated;
  } else if (hasWork) {
    needMoreBandages = woundsStart.unbandaged + woundsStart.dirty + woundsStart.glass;
  }

  const targetCount = Math.max(stockTarget, needMoreBandages);
  const tornNames = [];
  const triedIds = {};

  for (let round = 0; round < maxTears + 4; round += 1) {
    const raw = ctx.raw() || {};
    if (lib.activeThreats(raw).nearestStandingDist <= 2.0) {
      return ctx.done("僵尸贴近，中止急救/撕布；当前干净敷料 " + lib.countCleanBandages(raw));
    }
    if (tornNames.length >= maxTears) break;
    if (lib.countCleanBandages(raw) >= targetCount) break;

    const garment = pickTearable(raw, triedIds);
    if (!garment) break;
    triedIds[garment.id] = true;

    if (garment.equipped === true) {
      const unHit = yield* lib.probeItemPath(ctx, garment.id, UNEQUIP_FN, 8, false);
      if (!unHit) continue;
      yield ctx.call("interact_invoke", { target: { kind: "item", itemId: garment.id }, path: unHit.path, expectFn: UNEQUIP_FN });
      const unequipped = yield* lib.waitUntil(ctx, (snap) => {
        const cur = lib.findItemById(snap, garment.id);
        return !cur || cur.equipped !== true;
      }, 10);
      if (!unequipped) continue;
    }

    const tearHit = yield* lib.probeItemPath(ctx, garment.id, CRAFT_FN, 10, true);
    if (!tearHit) continue;
    const beforeClean = lib.countCleanBandages(ctx.raw());
    yield ctx.call("interact_invoke", { target: { kind: "item", itemId: garment.id }, path: tearHit.path, expectFn: CRAFT_FN });

    const gotRag = yield* lib.waitUntil(ctx, (snap) => {
      return lib.countCleanBandages(snap) > beforeClean || !lib.findItemById(snap, garment.id);
    }, 14);
    if (gotRag) {
      tornNames.push(garment.name || garment.fullType);
      yield ctx.emit("撕开 " + (garment.name || "衣物") + " 得到布条", "gain");
    }
  }

  const woundsNow = lib.woundSummary(ctx.raw());
  if ((woundsNow.unbandaged > 0 || woundsNow.dirty > 0 || woundsNow.glass > 0) && lib.countCleanBandages(ctx.raw()) > 0) {
    yield ctx.call("bandage", { emergency: false });
    bandagedOnce = true;
    yield* lib.waitQuiet(ctx, 10);
  }

  const finalWounds = lib.woundSummary(ctx.raw());
  return ctx.done(
    "急救完成：撕布 " + (tornNames.join("、") || "无") +
    "，执行包扎=" + (bandagedOnce ? "是" : "否") +
    "，剩余未包 " + finalWounds.unbandaged + " / 脏绷带 " + finalWounds.dirty +
    "，随身干净敷料 " + lib.countCleanBandages(ctx.raw()) + " 件"
  );
}
