/**
 * Coroutine skill: 找水源，站到旁边，把随身容器灌满。
 *
 * 背景：口渴一直涨，随身的水壶 1.5L / 纸盒 1L / 马克杯 0.2L 需要装水。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能用 interact_invoke 带坐标的世界菜单去点。
 *
 * 这个技能不再自己写探测逻辑 —— 那五次错误的教训已经沉淀在 lib/menu.js：
 * 索引 1 起算、submenu 递归下钻、探针只读不点、按语义挑「灌满全部」。
 * 这里只负责三件脚本层面的事：
 *   1) 在周围找**有取水菜单**的格子（先探针，不动作）
 *   2) nav_approach 站到设施旁边（设施占着格子，站不上去，只能贴边）
 *   3) 动手后按**正确判据**回读：灌水看容器水量，喝水看口渴
 *
 * 已验证：浴室白色立式水槽（2157,6088）[1,2,1] = onTakeWater「灌满全部」，
 * 一次把纸盒 1.0L、马克杯 0.2L、水壶 1.5L 全灌满。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "Scan nearby world squares for a take-water menu, walk beside the fixture, then fill every carried container and verify amounts.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 12",
    depth: "子菜单最多钻几层，默认 3",
    probes: "每层最多试几个索引，默认 6",
    sleepIfNone: "完全找不到水且很渴时，是否直接喝随身的水，默认 false"
  }
};

function fluidReport(raw) {
  let total = 0;
  let spare = 0;
  const empty = [];
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    const fluid = item && item.fluid;
    if (!fluid) continue;
    const capacity = Number(fluid.capacity) || 0;
    if (capacity <= 0) continue;
    const amount = Number(fluid.amount) || 0;
    total += amount;
    spare += Math.max(0, capacity - amount);
    if (capacity - amount > 0.01) empty.push(String(item.name));
  }
  return { total: total, spare: spare, empty: empty };
}

function candidateSquares(cx, cy, radius, limit) {
  const out = [];
  const r = Math.max(1, Math.round(radius));
  for (let dx = -r; dx <= r; dx += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      if (dx === 0 && dy === 0) continue;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > r + 0.5) continue;
      out.push({ x: Math.round(cx) + dx, y: Math.round(cy) + dy, dist: dist });
    }
  }
  out.sort((a, b) => a.dist - b.dist);
  return out.slice(0, Math.max(1, Math.round(limit)));
}

function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 4;
  const maxSquares = Number(options.maxSquares) || 12;
  const depth = Number.isFinite(Number(options.depth)) ? Number(options.depth) : 3;
  const probes = Number(options.probes) || 6;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const before = fluidReport(startRaw);
  const thirstBefore = Number(state.thirst) || 0;

  if (before.spare <= 0.01) return ctx.done("随身容器已经全满，不用找水");

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  yield ctx.emit("还有 " + before.spare.toFixed(2) + " 升空位，去找水", "act");

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先不取水了", "warn");
      break;
    }

    const target = lib.menu.worldTarget(square.x, square.y, cz);
    const entries = yield* lib.menu.scan(target, ctx, { depth: depth, probes: probes, maxItems: 60 });
    if (entries.length === 0) continue;

    const ranked = lib.menu.scoreEntries(entries, lib.menu.WATER_WANTS, lib.menu.WATER_REJECTS);
    const best = ranked[0];
    if (!best || best.score <= 0) continue;

    // 设施占着格子，人只能贴边站。
    const approach = yield ctx.call("nav_approach", {
      x: square.x + 0.5,
      y: square.y + 0.5,
      z: cz
    });
    if (!approach || approach.ok !== true) continue;

    yield ctx.emit("用「" + (best.label || best.fn) + "」", "act");
    const done = yield ctx.call("interact_invoke", {
      target: target,
      path: best.path,
      expectFn: best.fn || undefined
    });
    if (!done || done.ok !== true) continue;

    // 装水是异步的：多次回读，别拿第一帧的 0 判失败。
    let after = fluidReport(ctx.raw() || {});
    for (let attempt = 0; attempt < 4 && after.total <= before.total + 0.01; attempt += 1) {
      yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
      after = fluidReport(ctx.raw() || {});
    }

    if (after.total > before.total + 0.01) {
      yield ctx.emit("灌到水了，共 " + after.total.toFixed(2) + " 升", "gain");
      return ctx.done(
        "在 " + square.x + "," + square.y + " 灌水成功：共 " + after.total.toFixed(2) + " 升" +
        (after.spare > 0.01 ? "，还剩 " + after.spare.toFixed(2) + " 升空位" : "，已全满")
      );
    }

    // 喝了但没灌进容器，也要如实区分。
    const thirstAfter = Number(((ctx.raw() || {}).state || {}).thirst) || 0;
    if (thirstAfter < thirstBefore - 0.005) {
      yield ctx.emit("只喝了一口，口渴降到 " + thirstAfter.toFixed(2), "gain");
      return ctx.done("只解了渴（" + thirstAfter.toFixed(2) + "），容器没灌上，可能这项不是装水项");
    }
    return ctx.done("点了「" + (best.label || best.fn) + "」但水和口渴都没变");
  }

  return ctx.done("附近没找到能取水的世界物体");
}
