/**
 * Coroutine skill: make a bandage out of clothing and put it on the wound.
 *
 * 现场救命链路，一步步都是踩出来的：
 *  1) bandage 报「缺绷带」时，抹布没用，必须是真的敷料（碎布条/绷带/创可贴）。
 *  2) 干净或脏的 T 恤都带 rippable，拿进包里以后要走菜单把它撕开。
 *  3) 「撕开衣服」的菜单索引在不同物品上会变，但函数名稳定：
 *     ISInventoryPaneContextMenu.OnNewCraft，label「撕开衣服」。
 *  4) 撕的动作完成后再调 bandage，桥会自己挑包里的碎布条去包（bandageItemId 会填好）。
 *
 * 另外记一个通用技巧：想看某个菜单索引是什么、又不想误触发，
 * 就传一个永远匹配不上的 expectFn，它会以 409 报出真实的 fn/label。
 */

export const SKILL_META = {
  name: "make_bandage",
  description: "Take rippable clothing from a nearby container (or your pack), tear it into rags, and bandage the open wound.",
  params: {
    maxDist: "container search radius while standing still (default 5)",
    maxTakes: "how many rippable garments to try (default 3)",
    tries: "menu path attempts per garment (default 4)"
  }
};

const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const TEAR_PATHS = [[2], [3], [1], [4], [5]];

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

function carried(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function hasRag(raw) {
  for (const item of carried(raw)) {
    if (item.medical && item.medical.canBandage === true) return true;
  }
  return false;
}

function isRippable(item) {
  if (!item || !item.clothing) return false;
  return item.rippable === true || item.rippable === "RipClothing";
}

/** 伤口还敞着吗。 */
function openWounds(raw) {
  const state = (raw || {}).state || {};
  const wounds = Array.isArray(state.injuries) ? state.injuries : [];
  let count = 0;
  for (const wound of wounds) {
    const bad =
      wound.bleeding === true ||
      wound.cut === true ||
      wound.deepWounded === true ||
      wound.scratched === true ||
      wound.bitten === true ||
      wound.woundInfected === true ||
      wound.infected === true;
    if (bad && wound.bandaged !== true) count += 1;
  }
  return count;
}

function woundSummary(raw) {
  const state = (raw || {}).state || {};
  const wounds = Array.isArray(state.injuries) ? state.injuries : [];
  const bits = [];
  for (const wound of wounds) {
    if (wound.bandaged === true) continue;
    const tags = [];
    if (wound.scratched) tags.push("抓伤");
    if (wound.cut) tags.push("割伤");
    if (wound.bleeding) tags.push("流血");
    if (wound.woundInfected || wound.infected) tags.push("已感染");
    if (tags.length > 0) bits.push(String(wound.part) + "(" + tags.join("、") + ")");
  }
  return bits.join("、");
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDistance = Number(options.maxDist) || 5;
  const maxTakes = Math.max(1, Math.round(Number(options.maxTakes) || 3));
  const tries = Math.max(1, Math.round(Number(options.tries) || 4));

  if (openWounds(ctx.raw() || {}) === 0) return ctx.done("没有敞着的伤口");

  // 已经有一条能用的布条就直接包。
  if (hasRag(ctx.raw() || {})) {
    const result = yield ctx.call("bandage", { emergency: true });
    if (result && result.ok === true) {
      yield ctx.emit("用碎布条包上了", "gain");
      return ctx.done("伤口已经包好");
    }
  }

  // 否则去找能撕的衣服：先看包里，再看附近容器。
  const pool = [];
  for (const item of carried(ctx.raw() || {})) {
    if (isRippable(item)) pool.push({ item: item, from: null });
  }
  for (const box of lib.asList(((ctx.raw() || {}).containers || {}).containers)) {
    if (Number(box.distance) > maxDistance) continue;
    for (const item of lib.asList(box.items)) {
      if (isRippable(item)) pool.push({ item: item, from: box.containerKey, box: box });
    }
  }

  if (pool.length === 0) return ctx.done("附近没有能撕成布条的衣服");

  let taken = 0;
  for (const entry of pool) {
    if (taken >= maxTakes) break;
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先包不成", "warn");
      break;
    }

    const name = String(entry.item.name || entry.item.fullType || "衣服");

    if (entry.from !== null) {
      const approach = yield ctx.call("nav_approach", {
        x: Number(entry.box.x),
        y: Number(entry.box.y),
        z: Number(entry.box.z)
      });
      if (!approach || approach.ok !== true) continue;
      const got = yield ctx.call("transfer_item", {
        itemId: entry.item.id,
        from: entry.from,
        to: "inventory"
      });
      if (!got || got.ok !== true) continue;
      yield ctx.emit("拿了 " + name, "act");
    }
    taken += 1;

    // 撕开：索引会漂，但函数名稳定；用 expectFn 挡着，绝不误触发别的操作。
    let torn = false;
    for (const path of TEAR_PATHS.slice(0, tries)) {
      const result = yield ctx.call("interact_invoke", {
        target: { kind: "item", itemId: entry.item.id },
        path: path,
        expectFn: TEAR_FN
      });
      if (result && result.ok === true) {
        torn = true;
        break;
      }
    }
    if (!torn) {
      yield ctx.emit("撕不开 " + name, "warn");
      continue;
    }
    yield ctx.emit("撕成布条", "gain");

    if (!hasRag(ctx.raw() || {})) continue;

    const result = yield ctx.call("bandage", { emergency: true });
    if (result && result.ok === true) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("撕了 " + name + "，伤口包好了");
    }
  }

  return ctx.done("没能包上，伤口还敞着：" + woundSummary(ctx.raw() || {}));
}
