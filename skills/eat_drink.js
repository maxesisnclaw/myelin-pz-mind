export const SKILL_META = {
  name: "eat_drink",
  description:
    "Eat safe carried food (hungerChange < 0, never rotten/burnt/poison/raw-dangerous) and drink safe carried fluids via verified context menu probes.",
  params: {
    mode: "both, eat, or drink (default both)",
    hungerThreshold: "eat when hunger >= this (default 0.15)",
    thirstThreshold: "drink when thirst >= this (default 0.15)",
    maxItems: "maximum consume actions (default 4)",
  },
};

const EAT_FN = "ISInventoryPaneContextMenu.onEatItems";
const DRINK_FN = "ISInventoryPaneContextMenu.onDrinkFluid";

function pickFood(raw) {
  const hunger = lib.numOf(raw && raw.state && raw.state.hunger, 0);
  const foods = lib.inventoryItems(raw).filter((item) => lib.isSafeFood(item));
  if (foods.length === 0) return null;
  foods.sort((left, right) => {
    const lFill = Math.abs(Number(left.food.hungerChange) || 0);
    const rFill = Math.abs(Number(right.food.hungerChange) || 0);
    const lPerish = left.food.sealed === true ? 1 : 0;
    const rPerish = right.food.sealed === true ? 1 : 0;
    if (lPerish !== rPerish) return lPerish - rPerish;
    return Math.abs(lFill - hunger) - Math.abs(rFill - hunger);
  });
  return foods[0];
}

function pickDrink(raw) {
  const drinks = lib.inventoryItems(raw).filter((item) => lib.isSafeDrink(item));
  if (drinks.length === 0) return null;
  drinks.sort((left, right) => (Number(right.fluid.amount) || 0) - (Number(left.fluid.amount) || 0));
  return drinks[0];
}

export function* run(params, ctx) {
  const opts = params || {};
  const mode = String(opts.mode || "both");
  const hungerFloor = lib.numOf(opts.hungerThreshold, 0.15);
  const thirstFloor = lib.numOf(opts.thirstThreshold, 0.15);
  const maxItems = Math.max(1, Math.min(8, Math.round(lib.numOf(opts.maxItems, 4))));

  const eaten = [];
  const drunk = [];
  let actions = 0;

  if (mode === "both" || mode === "drink") {
    for (let i = 0; i < maxItems && actions < maxItems; i += 1) {
      const raw = ctx.raw() || {};
      const thirstBefore = lib.numOf(raw.state && raw.state.thirst, 0);
      if (thirstBefore < thirstFloor) break;
      const item = pickDrink(raw);
      if (!item) break;

      const hit = yield* lib.probeItemPath(ctx, item.id, DRINK_FN, 8, true);
      if (!hit) break;
      const amtBefore = lib.numOf(item.fluid && item.fluid.amount, 0);
      yield ctx.call("interact_invoke", { target: { kind: "item", itemId: item.id }, path: hit.path, expectFn: DRINK_FN });
      actions += 1;

      yield* lib.waitUntil(ctx, (snap) => {
        const curThirst = lib.numOf(snap && snap.state && snap.state.thirst, thirstBefore);
        const nowItem = lib.findItemById(snap, item.id);
        const nowAmt = nowItem && nowItem.fluid ? lib.numOf(nowItem.fluid.amount, amtBefore) : 0;
        return curThirst < thirstBefore - 0.03 || !nowItem || nowAmt < amtBefore - 0.01;
      }, 12);
      drunk.push(item.name || item.fullType);
    }
  }

  if (mode === "both" || mode === "eat") {
    for (let i = 0; i < maxItems && actions < maxItems; i += 1) {
      const raw = ctx.raw() || {};
      const hungerBefore = lib.numOf(raw.state && raw.state.hunger, 0);
      if (hungerBefore < hungerFloor) break;
      const item = pickFood(raw);
      if (!item) break;

      const hit = yield* lib.probeItemPath(ctx, item.id, EAT_FN, 8, true);
      if (!hit) break;
      yield ctx.call("interact_invoke", { target: { kind: "item", itemId: item.id }, path: hit.path, expectFn: EAT_FN });
      actions += 1;

      yield* lib.waitUntil(ctx, (snap) => {
        const curHunger = lib.numOf(snap && snap.state && snap.state.hunger, hungerBefore);
        return curHunger < hungerBefore - 0.03 || !lib.findItemById(snap, item.id);
      }, 12);
      eaten.push(item.name || item.fullType);
    }
  }

  const endState = (ctx.raw() && ctx.raw().state) || {};
  return ctx.done(
    "饮食收尾：吃了 " + (eaten.join("、") || "无") + "，喝了 " + (drunk.join("、") || "无") +
    "；当前饥饿 " + Math.round(lib.numOf(endState.hunger, 0) * 100) + "%、口渴 " + Math.round(lib.numOf(endState.thirst, 0) * 100) + "%"
  );
}
