/**
 * Coroutine skill: search nearby containers and take the most valuable things first.
 *
 * 之前是「按容器距离一个个翻」，结果 2880 卡的大米排在 10 卡的罐头后面。
 * 现在把所有能看到的候选物放在一起，按每公斤价值排序，再逐个走过去拿。
 *
 * 这次补上账目问题：上一版把「桥接受了这笔搬运」当成「东西已经进了背包」，
 * 于是被中途取消的搬运也被记进负重 —— 它自以为背了 9.8 公斤，实际只有 5.9 公斤。
 * 现在每一次拿完都回到真实状态里核对：物品在不在背包、真实负重是多少。
 */

export const SKILL_META = {
  name: "loot_matching",
  description: "Search nearby containers and take items matching a name fragment and/or category, best value per kilogram first.",
  params: {
    match: "case-insensitive name or type fragment; empty matches everything",
    category: "comma-separated item categories to accept, e.g. Food,Drink; empty accepts all",
    maxWeightRatio: "stop at this fraction of carrying capacity (default 0.8)",
    maxDist: "container search radius in tiles (default 6)",
    maxItems: "stop after this many pick-ups (default unlimited)",
    allowDangerous: "also take raw/risky food (default false)",
    rankBy: "density (default) or distance"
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

/** 真实负重：优先读角色本体，读不到才退回逐件累加。 */
function liveWeight(raw, fallback) {
  const state = (raw || {}).state || {};
  const weight = Number(state.inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

/** 这件东西是不是真的躺在背包里了（搬运可能被取消）。 */
function carriedItem(raw, id) {
  const items = lib.asList((raw || {}).inventory && raw.inventory.items);
  return items.some((item) => Number(item.id) === Number(id));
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
  const rankByDistance = String(options.rankBy || "density").toLowerCase() === "distance";

  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(vitals.maxWeight) || 11;
  const budget = maxWeight * ratio;
  let carried = Number(vitals.inventoryWeight) || 0;
  let taken = 0;
  let misses = 0;

  const raw = ctx.raw() || {};
  const boxes = lib.asList((raw.containers || {}).containers).filter((box) => {
    return Number(box.distance) <= maxDistance && box.explored !== false;
  });

  // 候选池：每一件东西都带着它所在的容器，最后统一排序。
  const candidates = [];
  for (const box of boxes) {
    for (const item of lib.asList(box.items)) {
      if (!matches(item, fragment)) continue;
      if (!categoryOk(item, categories)) continue;
      if (!allowDangerous && isRisky(item)) continue;
      candidates.push({
        item: item,
        box: box,
        distance: Number(box.distance) || 0,
        density: lib.densityOf(item)
      });
    }
  }

  if (candidates.length === 0) return ctx.done("附近没有匹配的东西");

  if (rankByDistance) {
    candidates.sort((a, b) => a.distance - b.distance);
  } else {
    candidates.sort((a, b) => {
      const delta = b.density - a.density;
      if (Math.abs(delta) > 1e-6) return delta;
      return a.distance - b.distance;
    });
  }

  const visited = {};
  let emptyRuns = 0;
  for (const entry of candidates) {
    if (taken >= maxItems) break;
    if (carried >= budget) break;
    if (lib.weightOf(entry.item) + carried > maxWeight) continue;

    const key = String(entry.box.containerKey);
    if (visited[key] !== true) {
      const approach = yield ctx.call("nav_approach", { x: entry.box.x, y: entry.box.y, z: entry.box.z });
      visited[key] = true;
      if (!approach || approach.ok !== true) {
        emptyRuns += 1;
        if (emptyRuns >= 3) {
          yield ctx.emit("路被挡住了", "warn");
          break;
        }
        continue;
      }
    }

    const result = yield ctx.call("transfer_item", {
      itemId: entry.item.id,
      from: entry.box.containerKey,
      to: "inventory"
    });
    if (!result || result.ok !== true) continue;

    // 桥接受了不等于东西到手：回头看一眼真实状态。
    const after = ctx.raw() || {};
    if (carriedItem(after, entry.item.id)) {
      carried = liveWeight(after, carried + lib.weightOf(entry.item));
      taken += 1;
      misses = 0;
      yield ctx.emit("+1 " + String(entry.item.name), "gain");
    } else {
      misses += 1;
      carried = liveWeight(after, carried);
      if (misses >= 3) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
    }
  }

  if (taken === 0) return ctx.done("没有找到匹配的东西");
  return ctx.done("拿走 " + taken + " 件，负重 " + carried.toFixed(1) + "/" + maxWeight);
}
