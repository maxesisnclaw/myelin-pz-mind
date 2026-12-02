/**
 * Coroutine skill: sweep a block around you instead of wandering.
 *
 * 现场教训：出门探路时我是一格一格手动 nav_goto，撞到空野地和没有门的实心外墙，
 * 什么都找不到，还烧掉了很多回合。真正需要的是「按固定路线扫一圈，
 * 每到一处就顺手看看有没有能拿的东西」。
 *
 * 做法：以当前位置为中心，走一个逐圈放大的方环（每圈 8 个航点）。
 * 每到一个点就回读快照里的容器，把重量预算内每公斤热量最高的食物/饮料拿走。
 * 遇到僵尸逼近就立刻收手，别为了一罐豌豆把自己送掉。
 * 路被挡住（nav_goto 不 ok）就跳过这个航点，继续下一个，不整趟作废。
 */

export const SKILL_META = {
  name: "sweep_area",
  description: "Walk an expanding square ring around the current spot, looting the best-value food and drink at each stop.",
  params: {
    rings: "how many square rings to walk (default 2)",
    step: "tiles per ring side (default 8)",
    maxTakes: "stop after this many pick-ups (default 6)",
    maxWeightRatio: "stop looting at this fraction of carrying capacity (default 0.9)",
    safeDist: "abort the whole sweep if a zombie is closer than this (default 5)",
    lootRadius: "only grab from containers within this many tiles (default 5)"
  }
};

function nearestZombie(raw) {
  const state = (raw || {}).state || {};
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  let nearest = Infinity;
  for (const zombie of list) {
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

function liveWeight(raw, fallback) {
  const weight = Number(((raw || {}).state || {}).inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

function carriedIds(raw) {
  const ids = {};
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    ids[Number(item.id)] = true;
  }
  return ids;
}

/** 站位后能拿到的最好的一件：重量预算内、每公斤热量最高。 */
function bestBoxItem(raw, origin, radius, held, budget, maxWeight) {
  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    const distance = Number(box.distance);
    if (!Number.isFinite(distance) || distance > radius) continue;
    for (const item of lib.asList(box.items)) {
      if (held[Number(item.id)] === true) continue;
      const score = lib.densityOf(item);
      if (score <= 0) continue;
      const weight = lib.weightOf(item);
      if (budget + weight > maxWeight) continue;
      if (best === null || score > best.score) {
        best = { box: box, item: item, score: score, weight: weight };
      }
    }
  }
  return best;
}

/** 一圈 8 个航点：从东北角起顺时针。 */
function ringWaypoints(cx, cy, radius) {
  return [
    { x: cx + radius, y: cy - radius },
    { x: cx + radius, y: cy },
    { x: cx + radius, y: cy + radius },
    { x: cx, y: cy + radius },
    { x: cx - radius, y: cy + radius },
    { x: cx - radius, y: cy },
    { x: cx - radius, y: cy - radius },
    { x: cx, y: cy - radius }
  ];
}

export function* run(params, ctx) {
  const options = params || {};
  const rings = Math.max(1, Math.round(Number(options.rings) || 2));
  const step = Math.max(3, Math.round(Number(options.step) || 8));
  const maxTakes = Number(options.maxTakes) || 6;
  const ratio = lib.clamp(Number(options.maxWeightRatio) || 0.9, 0.1, 1);
  const safeDist = Number(options.safeDist) || 5;
  const lootRadius = Number(options.lootRadius) || 5;

  const first = ctx.raw() || {};
  if (nearestZombie(first) < safeDist) {
    return ctx.done("出发前身边就有僵尸，放弃这趟扫街");
  }

  const start = (first.state || {});
  const originX = Math.round(Number(start.x) || 0);
  const originY = Math.round(Number(start.y) || 0);

  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(vitals.maxWeight) || 11;
  const budget = maxWeight * ratio;
  let carried = Number(vitals.inventoryWeight) || 0;
  let taken = 0;
  let stops = 0;
  let blocked = 0;

  for (let ring = 1; ring <= rings; ring += 1) {
    for (const point of ringWaypoints(originX, originY, step * ring)) {
      if (taken >= maxTakes) break;

      const before = ctx.raw() || {};
      if (nearestZombie(before) < safeDist) {
        yield ctx.emit("有东西靠近，收队", "warn");
        return ctx.done("扫了 " + stops + " 处，僵尸太近提前收队，拿走 " + taken + " 件");
      }

      const move = yield ctx.call("nav_goto", {
        x: point.x,
        y: point.y,
        z: 0,
        run: false,
        threatGuard: true
      });
      if (!move || move.ok !== true) {
        blocked += 1;
        continue;
      }
      stops += 1;

      // 每到一站就清一次手边的货，直到没得拿或预算满。
      for (let round = 0; round < 3; round += 1) {
        if (taken >= maxTakes) break;
        if (carried >= budget) break;

        const raw = ctx.raw() || {};
        const held = carriedIds(raw);
        const pick = bestBoxItem(raw, point, lootRadius, held, carried, maxWeight);
        if (pick === null) break;

        const name = String(pick.item.name || pick.item.fullType || "东西");
        const result = yield ctx.call("transfer_item", {
          itemId: pick.item.id,
          from: pick.box.containerKey,
          to: "inventory"
        });
        if (!result || result.ok !== true) break;

        // 桥接受了不等于到手：回读真实状态。
        const after = ctx.raw() || {};
        const nowHeld = carriedIds(after);
        if (nowHeld[Number(pick.item.id)] === true) {
          carried = liveWeight(after, carried + pick.weight);
          taken += 1;
          yield ctx.emit("+1 " + name, "gain");
        } else {
          break;
        }
      }
    }
    if (taken >= maxTakes) break;
  }

  if (taken === 0) {
    return ctx.done("走了 " + stops + " 个点，没找到能拿的东西");
  }
  return ctx.done("扫了 " + stops + " 处，拿走 " + taken + " 件，负重 " + carried.toFixed(1) + "/" + maxWeight);
}
