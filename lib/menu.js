const PROBE_TOKEN = "PROBE_NEVER_MATCH";

export function* waitQuiet(ctx, frames) {
  const total = Math.max(1, Math.min(120, Math.round(Number(frames) || 1)));
  for (let i = 0; i < total; i += 1) {
    yield ctx.emit("", "act");
  }
}

export function* waitUntil(ctx, predicate, maxFrames) {
  const total = Math.max(1, Math.min(200, Math.round(Number(maxFrames) || 8)));
  for (let i = 0; i < total; i += 1) {
    if (typeof predicate === "function" && predicate(ctx.raw())) return true;
    yield ctx.emit("", "act");
  }
  return typeof predicate === "function" ? Boolean(predicate(ctx.raw())) : false;
}

function readProbeMeta(reply) {
  const data = reply && reply.data ? reply.data : {};
  return {
    fn: typeof data.fn === "string" ? data.fn : "",
    label: typeof data.label === "string" ? data.label : "",
    error: typeof reply.error === "string" ? reply.error : "",
  };
}

export function* probeItemPath(ctx, itemId, targetFn, maxSlots, subDepth) {
  const slots = Math.max(4, Math.min(12, Number(maxSlots) || 8));
  const checkSub = subDepth === true;
  const target = { kind: "item", itemId: Number(itemId) };

  for (let slot = 0; slot < slots; slot += 1) {
    const probe = yield ctx.call("interact_invoke", { target, path: [slot], expectFn: PROBE_TOKEN });
    const meta = readProbeMeta(probe);
    if (meta.fn === targetFn) return { path: [slot], label: meta.label, fn: meta.fn };
    if (/target_not_found/i.test(meta.error)) return null;

    if (checkSub && meta.fn === "" && meta.label !== "") {
      for (let sub = 0; sub < 5; sub += 1) {
        const subProbe = yield ctx.call("interact_invoke", { target, path: [slot, sub], expectFn: PROBE_TOKEN });
        const subMeta = readProbeMeta(subProbe);
        if (subMeta.fn === targetFn) return { path: [slot, sub], label: subMeta.label, fn: subMeta.fn };
        if (/out_of_range|no_sub/i.test(subMeta.error)) break;
      }
    }
  }
  return null;
}

export function* probeWorldPath(ctx, x, y, z, targetFn, labelPattern, maxSlots) {
  const slots = Math.max(4, Math.min(10, Number(maxSlots) || 6));
  const target = { kind: "world", x: Math.floor(x), y: Math.floor(y), z: Math.round(z) };

  for (let slot = 0; slot < slots; slot += 1) {
    const probe = yield ctx.call("interact_invoke", { target, path: [slot], expectFn: PROBE_TOKEN });
    const meta = readProbeMeta(probe);
    if (/target_not_found|other_floor/i.test(meta.error)) return null;
    if (meta.fn === targetFn && (!labelPattern || labelPattern.test(meta.label))) {
      return { path: [slot], label: meta.label, fn: meta.fn };
    }
    if (meta.fn === "" && meta.label !== "") {
      for (let sub = 0; sub < 5; sub += 1) {
        const subProbe = yield ctx.call("interact_invoke", { target, path: [slot, sub], expectFn: PROBE_TOKEN });
        const subMeta = readProbeMeta(subProbe);
        if (subMeta.fn === targetFn && (!labelPattern || labelPattern.test(subMeta.label))) {
          return { path: [slot, sub], label: subMeta.label, fn: subMeta.fn };
        }
        if (subMeta.fn === "" && subMeta.label !== "") {
          for (let leaf = 0; leaf < 4; leaf += 1) {
            const leafProbe = yield ctx.call("interact_invoke", {
              target,
              path: [slot, sub, leaf],
              expectFn: PROBE_TOKEN,
            });
            const leafMeta = readProbeMeta(leafProbe);
            if (leafMeta.fn === targetFn && (!labelPattern || labelPattern.test(leafMeta.label))) {
              return { path: [slot, sub, leaf], label: leafMeta.label, fn: leafMeta.fn };
            }
            if (/out_of_range|no_sub/i.test(leafMeta.error)) break;
          }
        }
        if (/out_of_range|no_sub/i.test(subMeta.error)) break;
      }
    }
  }
  return null;
}
