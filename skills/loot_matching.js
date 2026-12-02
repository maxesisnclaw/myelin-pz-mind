/**
 * Coroutine skill: search nearby containers and take the most valuable things first.
 *
 * 之前是「按容器距离一个个翻」，结果 2880 卡的大米排在 10 卡的罐头后面。
 * 现在把所有能看到的候选物放在一起，按每公斤价值排序，再逐个走过去拿。
 *
 * ── 修过的两次账 ─────────────────────────────────────────
 * 一、把「桥接受了这笔搬运」当成「东西已经进了背包」，被取消的搬运也记进负重，
 *    它自以为背了 9.8 公斤，实际只有 5.9 公斤。
 * 二、反过来又坏了（本次修的）：改成搬完立刻回读一次背包，可搬运动作
 *    （ISInventoryTransferAction）本身是**异步**的，要几帧才落地，
 *    于是回读永远返回 false，每件都被记成 miss，连续 3 次就 break，
 *    最后报「没有找到匹配的东西」—— 其实一件都没真正确认过。
 *    现场：手动搬 1003480169（止痛药）、954656922（创可贴）都是 accepted 且确实到手，
 *    技能跑同一批容器却是 taken=0。
 *
 * 所以现在的规矩：
 *   1) 桥说 ok 只是「意图被接受」，**必须回读背包确认**才有资格记成到手；
 *   2) 确认允许等 —— 用 lib.waitUntil 最多等约 8 个回合（只打浮字，零身体意图），
 *      还没落地就再催一次 transfer_item（重复下达只是续租，不会多搬一件），再等 4 个回合；
 *   3) 只有「等也等了、催也催了」才算一次 miss，连续 3 次才收手；
 *   4) 负重判定改成**逐件试装**：装不下的那一件跳过（heavySkipped），绝不因此整轮放弃，
 *      候选池里有一件 5 公斤的护肩不该顺手把 0.2 公斤的止痛药和 0.05 公斤的创可贴一起毙掉。
 *      软线是 maxWeightRatio（默认 0.8 = 9.6/12），硬线是真实 maxWeight；
 *      0.25 公斤以下的急救小件允许跨过软线，只要没顶到硬线就拿。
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

/** 回读确认最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 顶到硬线之前，这个重量以下的小件允许跨过软性预算（创可贴、止痛药一类）。 */
const TINY_ITEM = 0.25;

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

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  const items = lib.asList((raw || {}).inventory && raw.inventory.items);
  return items.some((item) => Number(item.id) === Number(id));
}

/**
 * 这一件现在装不装得下。硬线是真装不下（顶到 maxWeight），软线是预算。
 * 软线不是死刑：小件急救品够轻，允许跨过去。
 */
function fitsNow(weight, carried, budget, maxWeight) {
  const after = carried + weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return weight <= TINY_ITEM;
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

  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};
  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(startState.maxWeight) || Number(vitals.maxWeight) || 11;
  const budget = maxWeight * ratio;
  let carried = liveWeight(startRaw, Number(vitals.inventoryWeight) || 0);
  let taken = 0;
  let misses = 0;

  const boxes = lib.asList((startRaw.containers || {}).containers).filter((box) => {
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
        weight: lib.weightOf(item),
        density: lib.densityOf(item)
      });
    }
  }

  if (candidates.length === 0) return ctx.done("附近没有匹配的东西");

  // 「当前装得下」的排前面：一件 5 公斤的护肩不该压在 0.2 公斤的止痛药前面，
  // 也不该让它把整轮的节奏带到「装不下 → 收工」。
  const roomAtStart = Math.max(0, Math.min(budget, maxWeight) - carried);
  for (const entry of candidates) {
    entry.fitsAtStart = entry.weight <= roomAtStart + 1e-6 || entry.weight <= TINY_ITEM;
  }

  if (rankByDistance) {
    candidates.sort((a, b) => {
      if (a.fitsAtStart !== b.fitsAtStart) return a.fitsAtStart ? -1 : 1;
      const delta = a.distance - b.distance;
      if (Math.abs(delta) > 1e-6) return delta;
      return a.weight - b.weight;
    });
  } else {
    candidates.sort((a, b) => {
      if (a.fitsAtStart !== b.fitsAtStart) return a.fitsAtStart ? -1 : 1;
      const delta = b.density - a.density;
      if (Math.abs(delta) > 1e-6) return delta;
      if (Math.abs(a.weight - b.weight) > 1e-6) return a.weight - b.weight; // 同样价值先拿轻的
      return a.distance - b.distance;
    });
  }

  yield ctx.emit("找到 " + candidates.length + " 件匹配，负重 " + carried.toFixed(2) + "/" + maxWeight, "act");

  /** containerKey 的接近结果：true = 到位；"bad" = 这条路走不通，别再试。 */
  const approached = {};
  let approachMisses = 0;
  let heavySkipped = 0;
  let lastError = "";

  for (const entry of candidates) {
    if (taken >= maxItems) break;

    // 逐件试装：装不下就跳过这一件，continue 到下一件（重的沉底，轻的照样拿走）。
    if (!fitsNow(entry.weight, carried, budget, maxWeight)) {
      heavySkipped += 1;
      continue;
    }

    const key = String(entry.box.containerKey);
    if (approached[key] === "bad") continue;
    if (approached[key] !== true) {
      const approach = yield ctx.call("nav_approach", { x: entry.box.x, y: entry.box.y, z: entry.box.z });
      if (!approach || approach.ok !== true) {
        approached[key] = "bad";
        approachMisses += 1;
        if (approachMisses >= 3) {
          yield ctx.emit("路被挡住了", "warn");
          break;
        }
        continue;
      }
      approached[key] = true;
      approachMisses = 0;
    }

    const itemId = entry.item.id;
    const request = { itemId: itemId, from: entry.box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) {
      lastError = result && result.error ? String(result.error) : "桥没接受搬运";
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    // 桥说 ok 只代表意图被接受。搬运动作异步落地，所以回读允许等：
    // waitUntil 每回合只 emit 一行空浮字，零身体意图，不会顶掉正在跑的搬运。
    let landed = yield* lib.waitUntil(
      ctx,
      () => carriedItem(ctx.raw() || {}, itemId),
      CONFIRM_ROUNDS
    );

    if (!landed) {
      // 还没验到：再催一次同一笔搬运。「同一个意图重复下达等于续租」，
      // 不会多搬一件；东西如果已经在路上，这一下只是把它推完。
      const again = yield ctx.call("transfer_item", request);
      if (!again || again.ok !== true) {
        lastError = again && again.error ? String(again.error) : lastError || "重试也被拒";
      }
      landed = yield* lib.waitUntil(
        ctx,
        () => carriedItem(ctx.raw() || {}, itemId),
        RETRY_ROUNDS
      );
    }

    const after = ctx.raw() || {};
    if (landed && carriedItem(after, itemId)) {
      carried = liveWeight(after, carried + entry.weight);
      taken += 1;
      misses = 0;
      yield ctx.emit("+1 " + String(entry.item.name), "gain");
      continue;
    }

    // 等也等了、催也催了，还是不在包里 —— 这一件才算真 miss。
    missedCount: {
      carried = liveWeight(after, carried);
      misses += 1;
      lastError = lastError || "搬运被取消";
      break missedCount;
    }
    if (misses >= MISS_LIMIT) {
      yield ctx.emit("手不听使唤，先停下", "warn");
      break;
    }
  }

  if (taken === 0) {
    if (heavySkipped >= candidates.length) {
      return ctx.done(
        "找到 " + candidates.length + " 件匹配，可最轻的也装不下（负重 " +
          carried.toFixed(2) + "/" + maxWeight + "，预算 " + budget.toFixed(1) + "）"
      );
    }
    if (heavySkipped > 0) {
      return ctx.done(
        "找到 " + candidates.length + " 件匹配，" + heavySkipped + " 件装不下，其余没搬进来" +
          (lastError ? "（" + lastError + "）" : "")
      );
    }
    return ctx.done(
      "找到 " + candidates.length + " 件匹配，但一件都没搬进来" +
        (lastError ? "（" + lastError + "）" : "（回读背包始终没看到它们）")
    );
  }

  const tail = heavySkipped > 0 ? "，" + heavySkipped + " 件太重跳过" : "";
  return ctx.done("拿走 " + taken + " 件，负重 " + carried.toFixed(1) + "/" + maxWeight + tail);
}
