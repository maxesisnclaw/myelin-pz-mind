/**
 * Coroutine skill: find a dressing and put it on an open wound.
 *
 * 现场：左脚抓伤已经感染，疼痛 4.9，而包里一件绷带都没有 ——
 * treat_wounds 只能说「伤口还敞着」。可洗衣机里明明有一堆可撕的 T 恤。
 *
 * 这个技能专门补这一段：
 *   1) 先在背包里找敷料（绷带/创可贴/纱布）
 *   2) 没有就去附近容器里找；衣物只要能撕（rippable）也算候补
 *   3) 拿到就往回走到原处，包扎，并回读伤口确认真的包上了
 *
 * 关键细节：可撕衣物拿到手后，游戏里还需要「撕」这个动作；
 * 撕不了的布料包扎会失败，所以失败要如实报，不要假装处理过了。
 */

export const SKILL_META = {
  name: "find_dressing",
  description: "Search carried items and nearby containers for a bandage or rippable cloth, then bandage the open wound.",
  params: {
    maxDist: "container search radius while standing still (default 4)",
    maxSweep: "how many waypoints to visit looking for dressings (default 8)",
    preferCloth: "accept rippable clothing as a fallback dressing (default true)"
  }
};

function isDressing(item, preferCloth) {
  const type = String((item && item.fullType) || "").toLowerCase();
  const name = String((item && item.name) || "").toLowerCase();
  if (type.indexOf("bandage") >= 0 || type.indexOf("bandaid") >= 0 || type.indexOf("adhesive") >= 0) return true;
  if (name.indexOf("绷带") >= 0 || name.indexOf("创可贴") >= 0 || name.indexOf("纱布") >= 0) return true;
  if (preferCloth && item && item.clothing && item.rippable) return true;
  return false;
}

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

/** 伤口还敞着吗？返回需要处理的处数。 */
function openWoundCount(ctx) {
  const view = ctx.view() || {};
  const wounds = (view.signals && view.signals.wounds) || [];
  let count = 0;
  for (const wound of wounds) {
    const bad =
      wound.bleeding === true ||
      wound.cut === true ||
      wound.deepWound === true ||
      wound.infected === true ||
      wound.scratched === true;
    if (bad && wound.bandaged !== true) count += 1;
  }
  return count;
}

function ringWaypoints(cx, cy, radius) {
  return [
    { x: cx + radius, y: cy - radius },
    { x: cx, y: cy - radius },
    { x: cx - radius, y: cy - radius },
    { x: cx - radius, y: cy },
    { x: cx - radius, y: cy + radius },
    { x: cx, y: cy + radius },
    { x: cx + radius, y: cy + radius },
    { x: cx + radius, y: cy }
  ];
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDistance = Number(options.maxDist) || 4;
  const maxSweep = Math.max(1, Math.round(Number(options.maxSweep) || 8));
  const preferCloth = options.preferCloth !== false;

  if (openWoundCount(ctx) === 0) return ctx.done("没有敞着的伤口，不用找敷料");

  const home = (ctx.raw() || {}).state || {};
  const homeX = Number(home.x) || 0;
  const homeY = Number(home.y) || 0;
  const homeZ = Number(home.z) || 0;

  // 1) 背包里先找一遍。
  const carried = lib.asList(((ctx.raw() || {}).inventory || {}).items);
  for (const item of carried) {
    if (!isDressing(item, false)) continue;
    const result = yield ctx.call("bandage", { emergency: true });
    if (result && result.ok === true && openWoundCount(ctx) === 0) {
      yield ctx.emit("用 " + String(item.name) + " 包上了", "gain");
      return ctx.done("伤口已经包好");
    }
  }

  // 2) 在附近容器里找。
  const tryNearby = function* (radius) {
    const raw = ctx.raw() || {};
    const boxes = lib.asList((raw.containers || {}).containers)
      .filter((box) => Number(box.distance) <= radius)
      .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));
    for (const box of boxes) {
      const picks = lib.asList(box.items).filter((item) => isDressing(item, preferCloth));
      if (picks.length === 0) continue;
      const pick = picks[0];
      const approach = yield ctx.call("nav_approach", {
        x: Number(box.x),
        y: Number(box.y),
        z: Number(box.z)
      });
      if (!approach || approach.ok !== true) continue;
      const got = yield ctx.call("transfer_item", {
        itemId: pick.id,
        from: box.containerKey,
        to: "inventory"
      });
      if (!got || got.ok !== true) continue;
      yield ctx.emit("找到 " + String(pick.name), "gain");
      const result = yield ctx.call("bandage", { emergency: true });
      if (result && result.ok === true && openWoundCount(ctx) === 0) {
        yield ctx.emit("包上了", "gain");
        return true;
      }
      // 布料可能要先撕开才能当绷带，如实说清。
      return false;
    }
    return null;
  };

  const near = yield* tryNearby(maxDistance);
  if (near === true) return ctx.done("在附近找到敷料，伤口包好了");
  if (near === false) return ctx.done("找到布料但包不上，可能要先把布撕开");

  // 3) 兜一圈找。
  let visited = 0;
  for (const point of ringWaypoints(Math.round(homeX), Math.round(homeY), 8)) {
    if (visited >= maxSweep) break;
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先撤", "warn");
      break;
    }
    const move = yield ctx.call("nav_goto", { x: point.x, y: point.y, z: homeZ });
    if (!move || move.ok !== true) continue;
    visited += 1;
    const found = yield* tryNearby(maxDistance);
    if (found === true) return ctx.done("在 " + visited + " 个点后找到敷料，伤口包好了");
    if (found === false) return ctx.done("找到布料但包不上，可能要先把布撕开");
  }

  // 回到出发地附近，别把自己留在荒地中间。
  yield ctx.call("nav_goto", { x: Math.round(homeX), y: Math.round(homeY), z: homeZ });

  return ctx.done("转了 " + visited + " 个点也没找到绷带或布料，伤口还敞着");
}
