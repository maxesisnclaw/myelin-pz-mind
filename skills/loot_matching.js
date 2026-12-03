/**
 * Coroutine skill: search nearby containers and take the most valuable things first.
 *
 * 之前是「按容器距离一个个翻」，结果 2880 卡的大米排在 10 卡的罐头后面。
 * 现在把所有能看到的候选物放在一起，按每公斤价值排序，再逐个走过去拿。
 *
 * ── 修过的几次账 ─────────────────────────────────────────────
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
 *
 * ── 这一版修的账：把「桥不接指令」洗成「路被挡住了」──────────────
 * 本文件原来压根没有桥的判据：nav_approach / transfer_item 失败一律并进
 * approachMisses / misses，连续 3 次就 emit「路被挡住了」然后 break。
 * 于是 control.paused = true 或者 error 原文是 intent_lost 的时候 ——
 * 身体一步都没动过 —— 收尾会写成「找到 N 件匹配，但一件都没搬进来」，
 * 与「够不到 / 手被占住」完全混在一起，前台据此会以为这一带没东西。
 *
 * 现在的规矩（判据一个字都不自己抄，全部走 lib.bridge 的唯一出口）：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * 命中「桥真的不接指令」就**立刻收队**，并把「已经拿走几件」如实写进那句话里：
 * 不重试、不继续下一个容器，也不把这些容器记成够不到。
 * armed = false 明确**不是**停止条件 —— 手动接管、意图刚被释放都会让它变 false，
 * 而一次性操作照样被接受，所以它只打一行提示，照常干活。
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

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常翻。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常翻";

/**
 * lib.bridge 的唯一入口。「桥到底还接不接指令」的判据只此一份，
 * 本文件只借不抄 —— 抄一份就会出现「这边说能动、那边说动不了」。
 */
function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/**
 * 桥断了没有（别再发任何意图）。判据在 lib.bridge.bridgeDown：只认 control.paused === true。
 * armed === false 明确不算 —— 它只说明 cerebellum 此刻没抓着方向盘。
 * 取不到 lib.bridge 时按同一口径保守判（只认 paused），绝不退回 armed 硬停。
 */
function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/** 这一次失败是不是「桥根本不接指令」（只认 intent_lost / intent rejected / 游戏暂停）。 */
function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") return shared.isBridgeRefusal(result, raw) === true;
  return bridgeDown(raw);
}

/** 收队那句话（含 control 实况与 armed 提示）。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") return String(shared.refusalText(raw, result) || "");
  return "桥没接管，身体动不了";
}

/** armed=false 的人话提示；armed 为真时返回空串。 */
function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

/** 把一次 syscall 的失败压成一句能放进报告的原文（唯一实现也在 lib.bridge）。 */
function resultText(result) {
  const shared = bridgeOf();
  if (shared && typeof shared.resultText === "function") return String(shared.resultText(result) || "");
  if (!result || !result.error) return "";
  return String(result.error);
}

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
  const items = lib.asList((raw || {}) && raw.inventory && raw.inventory.items);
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

  // 出发前先看桥：只有游戏暂停才算硬停。armed = false 只打一行提示，照常翻。
  if (bridgeDown(startRaw)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(startRaw, null));
  }
  if (armedHint(startRaw) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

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

  if (candidates.length === 0) return ctx.done("附近没有匹配的东西" + armedHint(startRaw));

  // 「当前装得下」的排前面：一件 5 公斤的护肩不该压在 0.2 公斤的止痛药前面，
  // 也不该让整轮的节奏被它带到「装不下 → 收工」。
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

  yield ctx.emit(
    "找到 " + candidates.length + " 件匹配，负重 " + carried.toFixed(2) + "/" + maxWeight,
    "act"
  );

  /** containerKey 的接近结果：true = 到位；"bad" = 这条路走不通，别再试。 */
  const approached = {};
  let approachMisses = 0;
  let heavySkipped = 0;
  let pulled = 0;
  let lastError = "";

  for (const entry of candidates) {
    if (taken >= maxItems) break;

    // 逐件试装：装不下就跳过这一件，继续看下一件（重的自然沉底，轻的照样拿走）。
    if (!fitsNow(entry.weight, carried, budget, maxWeight)) {
      heavySkipped += 1;
      continue;
    }

    const key = String(entry.box.containerKey);
    if (approached[key] === "bad") continue;
    if (approached[key] !== true) {
      const approach = yield ctx.call("nav_approach", { x: entry.box.x, y: entry.box.y, z: entry.box.z });
      if (!approach || approach.ok !== true) {
        // 桥根本不接指令：身体一步都没动过，这不是「这条路走不通」，立刻收队。
        const failedRaw = ctx.raw() || {};
        if (isBridgeRefusal(approach, failedRaw)) {
          yield ctx.emit("指令被拒，身体动不了", "warn");
          return ctx.done(gotText(taken, carried, maxWeight) + "，" + refusalText(failedRaw, approach));
        }
        approached[key] = "bad";
        approachMisses += 1;
        lastError = resultText(approach) || lastError;
        if (approachMisses >= MISS_LIMIT) {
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
      // 同上：桥不接指令 ≠ 这件东西拿不到。已经搬走的如实报出去再收队。
      const failedRaw = ctx.raw() || {};
      if (isBridgeRefusal(result, failedRaw)) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(gotText(taken, carried, maxWeight) + "，" + refusalText(failedRaw, result));
      }
      lastError = resultText(result) || "桥没接受搬运";
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }
    pulled += 1;

    // 桥说 ok 只代表意图被接受。搬运动作异步落地，所以回读允许等：
    // waitUntil 每回合只 emit 一行空浮字，零身体意图，不会顶掉正在跑的搬运。
    let landed = yield* lib.waitUntil(
      ctx,
      () => carriedItem(ctx.raw() || {}, itemId),
      CONFIRM_ROUNDS
    );

    if (!landed) {
      // 还没验到：再催一次同一笔搬运。「同一个意图重复下达等于续租」，
      // 不会多搬一件；东西如果还在路上，这一下只是把它推完。
      const again = yield ctx.call("transfer_item", request);
      if (!again || again.ok !== true) {
        const retryRaw = ctx.raw() || {};
        if (isBridgeRefusal(again, retryRaw)) {
          yield ctx.emit("指令被拒，身体动不了", "warn");
          return ctx.done(gotText(taken, carried, maxWeight) + "，" + refusalText(retryRaw, again));
        }
        lastError = resultText(again) || lastError || "重试也被拒";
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
    carried = liveWeight(after, carried);
    misses += 1;
    lastError = lastError || "搬运没落地";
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
    const note = lastError ? "（" + lastError + "）" : "（回读背包始终没看到它们）";
    if (heavySkipped > 0) {
      return ctx.done(
        "找到 " + candidates.length + " 件匹配，" + heavySkipped + " 件太重跳过，" +
          "其余 " + pulled + " 次搬运没落地" + note
      );
    }
    return ctx.done("找到 " + candidates.length + " 件匹配，但一件都没搬进来" + note);
  }

  const tail = heavySkipped > 0 ? "，" + heavySkipped + " 件太重跳过" : "";
  const hint = armedHint(ctx.raw() || {});
  return ctx.done(
    "拿走 " + taken + " 件，负重 " + carried.toFixed(1) + "/" + maxWeight + tail + (hint !== "" ? "，" + hint : "")
  );
}

/** 中途被桥挡下时的那半句：已经搬走几件，一件都不能少报。 */
function gotText(taken, carried, maxWeight) {
  if (taken > 0) return "已经拿走 " + taken + " 件（负重 " + carried.toFixed(1) + "/" + maxWeight + "）";
  return "一件都没搬进来（负重 " + carried.toFixed(1) + "/" + maxWeight + "）";
}
