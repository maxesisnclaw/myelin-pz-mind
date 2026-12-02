/**
 * Coroutine skill: 找一张床，躺下睡觉，直到疲劳降下来。
 *
 * ── 三次弯路（都记在这，别再犯）────────────────────
 * 1) 直接 nav_room("bedroom")：这栋楼的卧室在 z=1，不带楼层会安静地停在 hall，不报错。
 *    房间名不可猜，得靠名字 + 楼层。
 * 2) 第一次扫描把「休息」(onRest) 当成睡觉项，于是“点了休息但疲劳没变”。
 *    实际上 onRest 只是坐下歇着，不推进时间、压不下疲劳 —— 它必须算 0 分。
 * 3) 真正的「睡觉」是 ISWorldObjectContextMenu.onSleep，它是 **needs_input** 项：
 *    不带 confirm 去点会 409 unsupported_interactive_input。技能原先不喂任何输入，
 *    于是桥跳过了它、退而选了次优的「休息」，还报告“可能不是睡觉项”。
 *
 * 现在：用 lib/menu.js 扫菜单 → 只认 onSleep/睡觉 → 自动补 confirm → 回读疲劳数值。
 * 床在卧室 (2157,6086,z=1)，[1,2] = onSleep。
 *
 * 安全阀：6 格内有僵尸绝不睡，睡着时无法反应。
 */

export const SKILL_META = {
  name: "sleep_bed",
  description: "Find a bed via world-menu probing, invoke onSleep with the required confirm, and verify fatigue actually drops.",
  params: {
    radius: "搜索半径（格），默认 5",
    maxSquares: "最多探查多少格，默认 24",
    depth: "子菜单最多钻几层，默认 2",
    probes: "每层最多试几个索引，默认 6",
    minThreat: "僵尸近于这个距离就不睡，默认 6",
    rounds: "最多等几轮回读，默认 8"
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
  const maxSquares = Number(options.maxSquares) || 24;
  const depth = Number.isFinite(Number(options.depth)) ? Number(options.depth) : 2;
  const probes = Number(options.probes) || 6;
  const minThreat = Number.isFinite(Number(options.minThreat)) ? Number(options.minThreat) : 6;
  const rounds = Number(options.rounds) || 8;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const fatigueBefore = fatigueOf(startRaw);

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  if (nearestZombie(startRaw) < minThreat) {
    return ctx.done("附近 " + nearestZombie(startRaw).toFixed(1) + " 格就有僵尸，睡着太危险");
  }

  yield ctx.emit("疲劳 " + fatigueBefore.toFixed(2) + "，找张床", "act");

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < minThreat) {
      yield ctx.emit("僵尸靠近了，不睡了", "warn");
      return ctx.done("有僵尸逼近，放弃睡觉");
    }

    const target = lib.menuWorldTarget(square.x, square.y, cz);
    const entries = yield* lib.menuScan(target, ctx, { depth: depth, probes: probes, maxItems: 60 });
    if (entries.length === 0) continue;

    const ranked = lib.menuScore(entries, lib.menuSleepWants, lib.menuSleepRejects);
    const best = ranked[0];
    // 只认真正能推进时间的睡觉项；「休息」压不下疲劳，宁可换下一格。
    if (!best || best.score < 10) continue;

    yield ctx.emit("这格有床：" + (best.label || best.fn), "gain");

    const approach = yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
    if (!approach || approach.ok !== true) continue;

    // 带上 confirm：onSleep 是 needs_input 项，不喂输入会被 409 拒绝。
    const attempt = yield* lib.menuInvokeEntry(target, ctx, best, { confirm: true });
    if (!attempt.ok) {
      yield ctx.emit("睡觉没能点下去：" + (attempt.needs || "未知原因"), "warn");
      continue;
    }

    yield ctx.emit("躺下了，等疲劳降下来", "act");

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
      // 用一次贴边挪动当作“等一帧”。
      yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
    }
    return ctx.done("点下了 onSleep 但疲劳没降，可能还需要别的输入或条件");
  }

  return ctx.done("附近没找到真正能睡觉的床（只找到“休息”不算）");
}
