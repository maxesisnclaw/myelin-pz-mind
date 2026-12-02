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
 *
 * ── 第 2 代（本次改的）：判据挂错了地方，真布被判成空气 ────────────
 * 现场：背包里有 rippable = "RipClothing" 的衣物，附近容器里也有成堆可撕的 T 恤，
 *       可本技能每次都回「转了 N 个点也没找到绷带或布料」，伤口一直敞着。
 * 病因两处：
 *   一、软仓的 lib 是**扁平命名空间**（lib/menu.js 顶部早就记过这条教训）——
 *      判据直接挂成 lib.isDressingItem / lib.isRippableCloth / lib.clothLikeItem，
 *      根本不存在 lib.dressing 这种按文件分组的子对象。旧代码虽没写 lib.dressing，
 *      但自己另写了一套私有判据（要求 item.clothing && item.rippable），
 *      于是抹布（两个字段都没有）和 rippable="RipClothing" 的衣物全被漏掉。
 *   二、就算拿到了可撕衣物，也没人去撕 —— 直接 bandage 当然失败，
 *      然后报一句「找到布料但包不上」，把一屋子救命的东西留在了原地。
 * → 一、判据只认 lib 上的扁平导出（isDressingItem / isRippableCloth / clothLikeItem），
 *      每个都带 typeof 保护；函数不在时退回引擎字段（medical.canBandage、
 *      rippable === true 或 "RipClothing"），**绝不因为判据没注册就宣布「没有布」**；
 *   二、可撕衣物拿到手后，先回读确认真的进了背包，再用菜单撕开
 *      （函数名 ISInventoryPaneContextMenu.OnNewCraft 稳定，索引会漂），
 *      撕出布条之后再 bandage，并回读伤口确认真的包上；
 *   三、搬运是异步落地的（ISInventoryTransferAction 要几帧），
 *      回读等待统一走扁平导出的 lib.waitUntil（只打空浮字、零身体意图）。
 */

export const SKILL_META = {
  name: "find_dressing",
  description: "Search carried items and nearby containers for a bandage or rippable cloth, tear cloth into rags when needed, then bandage the open wound.",
  params: {
    maxDist: "container search radius while standing still (default 4)",
    maxSweep: "how many waypoints to visit looking for dressings (default 8)",
    preferCloth: "accept rippable clothing as a fallback dressing (default true)"
  }
};

/** 「撕开衣服」的菜单函数名稳定，索引会漂。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const TEAR_PATHS = [[2], [3], [1], [4], [5]];
/** 搬运 / 撕裂 / 包扎走到生效要几帧，回读允许等这么多回合。 */
const CONFIRM_ROUNDS = 8;

/** 列表兜底：lib.asList 是扁平导出，取不到就本地 Array.isArray。 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

/**
 * 这件东西能不能直接当敷料用。
 * 权威判据是扁平导出的 lib.isDressingItem；取不到时只认引擎字段 medical.canBandage
 * 和名字里的绷带 / 纱布 / 碎布 —— 绝不因此判「没有敷料」。
 */
function isDressingItem(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return /bandage|bandaid|band-aid|adhesive|gauze|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布/i.test(text);
}

/**
 * 这件东西能不能撕成布条。
 * 权威判据是扁平导出的 lib.isRippableCloth（它自己会挡掉长袜、鞋、雨衣、皮革）；
 * 取不到时才看引擎字段 —— rippable 为 true 或字符串 "RipClothing" 都算，
 * 这就是现场 DressKnees_Straps / Vest 那种写法的唯一入口。
 */
function isRippableCloth(item) {
  if (!item) return false;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  if (typeof lib.clothLikeItem === "function") return lib.clothLikeItem(item) === true;
  if (item.rippable === true) return true;
  return String(item.rippable || "") === "RipClothing";
}

/** 候选：能直接包的算敷料，撕得动的算布料（preferCloth 关掉时只认敷料）。 */
function isCandidate(item, preferCloth) {
  if (isDressingItem(item)) return true;
  return preferCloth === true && isRippableCloth(item);
}

function nearestZombie(raw) {
  const state = (raw || {}).state || {};
  let nearest = Infinity;
  for (const zombie of listOf(state.nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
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

/** 这件东西此刻是不是真的躺在背包里（搬运是异步落地的）。 */
function carriedNow(raw, itemId) {
  for (const item of listOf(((raw || {}).inventory || {}).items)) {
    if (Number(item && item.id) === Number(itemId)) return true;
  }
  return false;
}

/** 背包里此刻能撕的衣物（按 id 优先，id 变了就按可撕判据再认一遍）。 */
function rippableInPack(raw, plan) {
  const items = listOf(((raw || {}).inventory || {}).items);
  for (const item of items) {
    if (!isRippableCloth(item)) continue;
    if (Number(item && item.id) === Number(plan.id)) return item;
  }
  const wanted = String((plan && plan.fullType) || "");
  if (wanted === "") return null;
  for (const item of items) {
    if (String((item && item.fullType) || "") !== wanted) continue;
    if (!isRippableCloth(item)) continue;
    return item;
  }
  return null;
}

/**
 * 静默推进若干回合，直到 condition() 为真。
 * 扁平导出的 lib.waitUntil 是唯一口径（不存在 lib.wait 这种子对象）；
 * 取不到就本地做同一件事：只打空浮字、绝不下发身体意图。
 */
function* settle(ctx, rounds, condition) {
  if (typeof lib.waitUntil === "function") {
    return yield* lib.waitUntil(ctx, condition, rounds);
  }
  for (let index = 0; index < rounds; index += 1) {
    if (condition()) return true;
    yield ctx.emit("", "act");
  }
  return Boolean(condition());
}

/** 用菜单把衣服撕开：索引会漂，函数名稳定，expectFn 挡着绝不误触发。 */
function* tear(ctx, item) {
  for (const path of TEAR_PATHS) {
    const result = yield ctx.call("interact_invoke", {
      target: { kind: "item", itemId: item.id },
      path: path,
      expectFn: TEAR_FN
    });
    if (result && result.ok === true) return true;
  }
  return false;
}

/** 包一次，并回读确认伤口真的合上了。 */
function* bandageAndCheck(ctx) {
  const before = openWoundCount(ctx);
  const result = yield ctx.call("bandage", { emergency: true });
  if (!result || result.ok !== true) return false;
  const done = yield* settle(ctx, CONFIRM_ROUNDS, () => openWoundCount(ctx) < before);
  return done === true;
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

  /**
   * 手上/容器里的一件候选拿来做敷料：
   *   先回读确认在包里 → 是现成敷料就直接包；是可撕衣物就先撕再包。
   * 返回 true 表示伤口真的包好了。
   */
  const useCandidate = function* (item) {
    const plan = { id: Number(item.id), fullType: String(item.fullType || "") };
    const inPack = yield* settle(
      ctx,
      CONFIRM_ROUNDS,
      () => carriedNow(ctx.raw() || {}, plan.id)
    );
    if (!inPack) return false;

    if (!isDressingItem(item)) {
      // 可撕衣物：先回读确认它此刻仍然可撕（撕不动的别去点菜单），再撕。
      const verified = rippableInPack(ctx.raw() || {}, plan);
      if (!verified) {
        yield ctx.emit(String(item.name) + " 撕不成布", "warn");
        return false;
      }
      if (!(yield* tear(ctx, verified))) {
        yield ctx.emit("撕不开 " + String(item.name), "warn");
        return false;
      }
      yield ctx.emit("撕成布条", "gain");
    }

    if (yield* bandageAndCheck(ctx)) {
      yield ctx.emit("包上了", "gain");
      return true;
    }
    return false;
  };

  // 1) 背包里先找一遍：现成敷料优先，其次是能撕的衣物。
  const carried = listOf(((ctx.raw() || {}).inventory || {}).items);
  const carriedDressing = carried.filter((item) => isDressingItem(item));
  const carriedCloth = carried.filter((item) => !isDressingItem(item) && isRippableCloth(item));
  for (const item of carriedDressing.concat(preferCloth ? carriedCloth : [])) {
    if (yield* useCandidate(item)) return ctx.done("用包里的 " + String(item.name) + " 包好了伤口");
  }

  // 2) 在附近容器里找。
  const tryNearby = function* (radius) {
    const raw = ctx.raw() || {};
    const boxes = listOf((raw.containers || {}).containers)
      .filter((box) => Number(box.distance) <= radius)
      .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));
    for (const box of boxes) {
      const picks = listOf(box.items).filter((item) => isCandidate(item, preferCloth));
      if (picks.length === 0) continue;
      // 现成敷料优先，其次按原来的顺序（引擎给的顺序通常已经按价值排好了）。
      picks.sort((left, right) => {
        const a = isDressingItem(left) ? 0 : 1;
        const b = isDressingItem(right) ? 0 : 1;
        return a - b;
      });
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
      if (yield* useCandidate(pick)) return true;
      // 这件没能救急：换下一个候选，别把一屋子东西浪费在一件撕不动的上面。
    }
    return null;
  };

  const near = yield* tryNearby(maxDistance);
  if (near === true) return ctx.done("在附近找到敷料，伤口包好了");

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
  }

  // 回到出发地附近，别把自己留在荒地中间。
  yield ctx.call("nav_goto", { x: Math.round(homeX), y: Math.round(homeY), z: homeZ });

  return ctx.done("转了 " + visited + " 个点也没找到绷带或可撕的布料，伤口还敞着");
}
