export const SKILL_META = {
  name: "fill_water",
  description:
    "Scan nearby world tiles read-only for an onTakeWater menu (sink/tub/faucet), walk beside it, fill carried water containers, and verify fluid volume increased.",
  params: {
    radius: "scan radius in tiles (default 3)",
    maxSquares: "maximum tiles to probe (default 14)",
  },
};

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
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        out.push({ dx, dy });
      }
    }
  }
  return out;
}

export function* run(params, ctx) {
  const opts = params || {};
  const radius = Math.max(1, Math.min(4, Math.round(lib.numOf(opts.radius, 3))));
  const maxSquares = Math.max(4, Math.min(24, Math.round(lib.numOf(opts.maxSquares, 14))));

  const startRaw = ctx.raw() || {};
  const pos = lib.playerPos(startRaw);
  const waterBefore = totalWater(startRaw);
  const offsets = spiralOffsets(radius);

  for (let i = 0; i < offsets.length && i < maxSquares; i += 1) {
    const threats = lib.activeThreats(ctx.raw());
    if (threats.nearestStandingDist <= 4.0) {
      return ctx.done("附近有僵尸靠近，中止找水源");
    }
    const tx = Math.floor(pos.x) + offsets[i].dx;
    const ty = Math.floor(pos.y) + offsets[i].dy;

    let hit = yield* lib.probeWorldPath(ctx, tx, ty, pos.z, WATER_FN, /全部|all|fill|灌满/i, 6);
    if (!hit) hit = yield* lib.probeWorldPath(ctx, tx, ty, pos.z, WATER_FN, null, 6);
    if (!hit) continue;

    yield ctx.call("nav_approach", { x: tx, y: ty, z: pos.z, run: false, threatGuard: true });
    yield ctx.call("interact_invoke", {
      target: { kind: "world", x: tx, y: ty, z: pos.z },
      path: hit.path,
      expectFn: WATER_FN,
    });
    yield* lib.waitUntil(ctx, (snap) => totalWater(snap) > waterBefore + 0.05, 14);
    const waterAfter = totalWater(ctx.raw());
    return ctx.done("已在 (" + tx + "," + ty + ") 取水（" + hit.label + "），随身水量 " + waterBefore + " -> " + waterAfter);
  }

  return ctx.done("周围 " + radius + " 格内未发现可用水源（尝试去厨房或浴室后再试）");
}
