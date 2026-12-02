/**
 * Coroutine skill: walk to nearby containers and take what matches, reporting each pick-up.
 *
 * 加了两件顺手的事，都是刚才在厨房里想明白的：
 *  - 可以按「类别」筛（Food / Drink / Weapon ...），不用只靠名字片段猜；
 *  - 生肉这类「生吃会出事」的东西默认不吃进包里，除非明确要。
 */

export const SKILL_META = {
  name: "loot_matching",
  description: "Search nearby containers and take items matching a name fragment and/or category.",
  params: {
    match: "case-insensitive name or type fragment; empty matches everything",
    category: "comma-separated item categories to accept, e.g. Food,Drink; empty accepts all",
    maxWeightRatio: "stop at this fraction of carrying capacity (default 0.8)",
    maxDist: "container search radius in tiles (default 6)",
    maxItems: "stop after this many pick-ups (default unlimited)",
    allowDangerous: "also take raw/risky food (default false)"
  }
};

function matches(item, fragment) {
  if (fragment.length === 0) return true;
  const name = String(item.name || "").toLowerCase();
  const type = String(item.fullType || "").toLowerCase();
  return name.indexOf(fragment) >= 0 || type.indexOf(fragment) >= 0;
}

function categoryOk(item, wanted) {
  if (wanted.length === 0) return true;
  const category = String(item.category || "").toLowerCase();
  return wanted.some((entry) => category === entry || category.indexOf(entry) >= 0);
}

function isRisky(item) {
  const food = item && item.food;
  if (!food) return false;
  return food.dangerousUncooked === true || food.rotten === true || food.poison === true || food.tainted === true;
}

function weightOf(item) {
  const weight = Number(item && item.weight);
  return Number.isFinite(weight) ? weight : 0;
}

export function* run(params, ctx) {
  const options = params || {};
  const fragment = String(options.match || "").toLowerCase();
  const categories = String(options.category || "")
    .toLowerCase()
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const ratio = lib.clamp(Number(options.maxWeightRatio) || 0.8, 0.05, 1);
  const maxDistance = Number(options.maxDist) || 6;
  const maxItems = Number(options.maxItems) || Infinity;
  const allowDangerous = options.allowDangerous === true;

  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(vitals.maxWeight) || 11;
  const budget = maxWeight * ratio;
  let carried = Number(vitals.inventoryWeight) || 0;
  let taken = 0;

  const raw = ctx.raw() || {};
  const boxes = lib.asList((raw.containers || {}).containers);
  const ordered = boxes
    .filter((box) => Number(box.distance) <= maxDistance)
    .slice()
    .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));

  for (const box of ordered) {
    if (taken >= maxItems) break;
    if (carried >= budget) break;

    const wanted = lib.asList(box.items).filter((item) => {
      if (!matches(item, fragment)) return false;
      if (!categoryOk(item, categories)) return false;
      if (!allowDangerous && isRisky(item)) return false;
      return true;
    });
    if (wanted.length === 0) {
      // 这一格里的东西都不想要，但可能还没被「看过」；走近一点让游戏把内容读出来。
      if (box.explored !== true && taken === 0) {
        yield ctx.call("nav_approach", { x: box.x, y: box.y, z: box.z });
        const peek = lib.asList((((ctx.raw() || {}).containers || {}).containers) || []);
        const again = peek.find((entry) => entry.containerKey === box.containerKey);
        if (again && lib.asList(again.items).length > 0) {
          yield ctx.emit("翻开了 " + String(again.type || "容器"), "act");
        }
      }
      continue;
    }

    const approach = yield ctx.call("nav_approach", { x: box.x, y: box.y, z: box.z });
    if (!approach || approach.ok !== true) {
      yield ctx.emit("够不到 " + String(box.containerKey), "miss");
      continue;
    }

    for (const item of wanted) {
      if (carried >= budget) break;
      if (taken >= maxItems) break;
      const result = yield ctx.call("transfer_item", {
        itemId: item.id,
        from: box.containerKey,
        to: "inventory"
      });
      if (result && result.ok === true) {
        carried += weightOf(item);
        taken += 1;
        yield ctx.emit("+1 " + String(item.name), "gain");
      }
    }
  }

  if (taken === 0) return ctx.done("没有找到匹配的东西");
  return ctx.done("拿走 " + taken + " 件，负重 " + carried.toFixed(1) + "/" + maxWeight);
}
