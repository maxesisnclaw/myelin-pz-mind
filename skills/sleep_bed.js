/**
 * Coroutine skill: 找一张床，躺下睡觉，直到疲劳降下来。
 *
 * 为什么不能直接 nav_room("bedroom")：
 *   这栋楼里压根没有叫 bedroom 的房间，nav_room 会安静地停在 hall，不报错。
 *   所以只能像找水槽那样，用世界菜单探针在附近格子里找「睡觉」这个选项。
 *
 * 复用 lib/menu.js 的能力（扁平命名空间：lib.menuScan / lib.menuSleepWants）：
 *   1) 逐格发探针，只读不点，认出 label/fn 里带「睡觉」的项
 *   2) 床是设施，占着格子，所以 nav_approach 贴边站
 *   3) 动手后回读 state.fatigue 与 state.isAsleep —— 只认数值变化，不听信“动作已下发”
 *
 * 安全阀：附近有僵尸（6 格内）绝不睡。睡着时无法反应，这是最不能被偷袭的时刻。
 */

export const SKILL_META = {
  name: "sleep_bed",
  description: "Probe nearby world squares for a bed's sleep option, stand beside it, sleep, and verify fatigue actually dropped.",
  params: {
    radius: "搜索半径（格），默认 5",
    maxSquares: "最多探查多少格，默认 20",
    depth: "子菜单最多钻几层，默认 2",
    probes: "每层最多试几个索引，默认 6",
    minThreat: "僵尸近于这个距离就不睡，默认 6",
    rounds: "最多等几轮回读，默认 6"
  }
};

function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

function fatigueOf(raw) {
  return Number(((raw || {}).state || {}).fatigue) || 0;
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

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 5;
  const maxSquares = Number(options.maxSquares) || 20;
  const depth = Number.isFinite(Number(options.depth)) ? Number(options.depth) : 2;
  const probes = Number(options.probes) || 6;
  const minThreat = Number.isFinite(Number(options.minThreat)) ? Number(options.minThreat) : 6;
  const rounds = Number(options.rounds) || 6;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const fatigueBefore = fatigueOf(startRaw);

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  if (nearestZombie(startRaw) < minThreat) {
    return ctx.done("附近 " + nearestZombie(startRaw).toFixed(1) + " 格就有僵尸，睡着太危险");
  }
  if (fatigueBefore >= 0.99) return ctx.done("已经疲劳到顶，躺着也睡不动了");

  yield ctx.emit("疲劳 " + fatigueBefore.toFixed(2) + "，找张床", "act");

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < minThreat) {
      yield ctx.emit("僵尸靠近了，不睡了", "warn");
      return ctx.done("有僵尸逼近，放弃睡觉");
    }

    const target = lib.menuWorldTarget(square.x, square.y, cz);
    const entries = yield* lib.menuScan(target, ctx, { depth: depth, probes: probes, maxItems: 40 });
    if (entries.length === 0) continue;

    const ranked = lib.menuScore(entries, lib.menuSleepWants, lib.menuSleepRejects);
    const best = ranked[0];
    if (!best || best.score <= 0) continue;

    yield ctx.emit("这格能睡：" + (best.label || best.fn), "gain");

    const approach = yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
    if (!approach || approach.ok !== true) continue;

    const done = yield ctx.call("interact_invoke", {
      target: target,
      path: best.path,
      expectFn: best.fn || undefined
    });
    if (!done || done.ok !== true) continue;

    yield ctx.emit("躺下了，等疲劳降下来", "act");

    // 只认数值：疲劳掉下去、或者 isAsleep 变 true 才算真的睡上了。
    for (let round = 0; round < rounds; round += 1) {
      const raw = ctx.raw() || {};
      const after = fatigueOf(raw);
      const asleep = Boolean((raw.state || {}).isAsleep);
      if (asleep || after < fatigueBefore - 0.02) {
        yield ctx.emit("睡着了，疲劳 " + fatigueBefore.toFixed(2) + "→" + after.toFixed(2), "gain");
        return ctx.done("在 " + square.x + "," + square.y + " 睡下，疲劳降到 " + after.toFixed(2));
      }
      if (nearestZombie(raw) < 3) {
        yield ctx.emit("睡着时僵尸贴脸，得醒", "warn");
        return ctx.done("刚躺下就有僵尸靠近，醒了");
      }
      // 用一次短距离挪动当作“等一帧”，不改变位置太多。
      yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
    }
    return ctx.done("点了「" + (best.label || best.fn) + "」但疲劳没变，可能这项不是睡觉项");
  }

  return ctx.done("附近 " + maxSquares + " 个格子里没找到床");
}
