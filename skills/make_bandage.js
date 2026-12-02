/**
 * 撕衣成布、立刻包扎：流血时的最后一条自救链路。
 *
 * ── 这一版修的账：血从 100% 流到 77%，人一步没走出去 ──────────────
 * 现场遥测：guard 每 4 秒派一次 make_bandage，技能每次都**立刻**回
 * 「附近没有能撕成布条的衣服」或「有僵尸靠近，先包不成」，
 * 血一路流到 77%。三条死因，逐个记账：
 *
 * 一、私有判据把真布判成了垃圾。旧 isRippable 要求 item.clothing 且 rippable，
 *     于是 Base.DishCloth 抹布（两个字段都没有）直接消失。
 *     → 判据全仓只有一份（扁平导出的 lib.isRippableCloth / isDressingItem）。
 *       本文件里不再写任何一条「看着像布」的正则，也不再自己数敷料。
 *
 * 二、「僵尸 < 4 米就 break」是那条致命条。现场僵尸长期贴在 2 米，
 *     于是这一条每次都把技能挡在门口：撕布本来只要两秒，却永远轮不到。
 *     → 只有 < 1.2 米（真的贴身撕咬）才放弃撕布；1.2~5 米照常撕、照常包。
 *       被挡下也不 return，而是打一句 warn 继续看下一件候选 ——
 *       贴身该由 guard 的逃跑线处理，不该由技能自己提前认输。
 *
 * 三、求救半径 5 格太短。现场洗衣房 obj:2159,6086,0:2:0 里躺着三件
 *     rippable="RipClothing" 的 T 恤 / 汗衫 / 长袜，人在 23 格外，
 *     旧代码连看都看不到它们。
 *     → 半径以 12 格为下限（调用方可以要求更大，不许更小），
 *       先 nav_approach 最近的那个「装着布或敷料」的容器，再取布。
 *
 * 还有一笔旧账：transfer_item 是异步落地的（ISInventoryTransferAction 要几帧），
 * 上一版报「拿了 X」的时候，东西根本没进背包。
 * → 每次搬运后回读确认（约 8 个回合），没落地就再催一次**同一笔**；
 *   确认不在包里才算失败，并且如实说「没拿进包」。
 *
 * ── 第 18 代：手上有「以为是布其实撕不动」的东西时，先别动剪刀 ──
 * 现场实测：Base.Socks_Long（长袜，category Clothing，clothing.bodyLocation=base:socks，
 *          没有任何 rippable 字段）的右键菜单只有 制作 / 检查 / 穿上 / 扔掉，
 *          根本没有「撕开衣服」—— 它撕不成布。
 *          可旧的名字兜底把 sock 当布制品，护栏于是以为身边有布、反复派本技能空转；
 *          人一路流血被追杀，伤口始终敞着。
 * 两件事一起落到本技能里：
 *   一、只认 lib 上的那份判据（袜子、鞋、手套、帽、夹克、雨衣、皮革都已在那边挡掉），
 *       本文件不新增任何「像布」的正则，也不自己数布源；
 *   二、**动剪刀之前必须回读确认**：撕之前重新读一遍快照，确认背包里真的有
 *       可撕衣物（按 id，id 变了就按全名 + 同一判据重新认一遍），
 *       并且确认它此刻仍然可撕；确认不了就不撕、如实说出原因
 *       —— 对着一件撕不动的东西点菜单，等于把流血的每一秒都花在空转上。
 *   三、僵尸只有贴到 1.2 米内才放弃撕布；1.2~5 米照常走过去、照常撕、照常包。
 *       被追杀不是罢工的理由 —— 之前就是「有威胁就停手」把人顶到了今天。
 *
 * ── 第 19 代（本次改的）：判据挂错了地方，手里的真布被判成「零布源」──
 * 现场证据：背包里 Base.DressKnees_Straps 与 Base.Vest_DefaultTEXTURE_TINT 都写着
 *           rippable = "RipClothing"，右键菜单 path [2] 就是「撕开衣服」
 *           （fn = ISInventoryPaneContextMenu.OnNewCraft），
 *           可本技能每次都立刻回「包里弄不到布，快照里也没有任何容器放着布或能撕的衣服」。
 * 病因：软仓的 lib 是**扁平命名空间** —— 判据直接挂成 lib.isRippableCloth /
 *       lib.isDressingItem / lib.clothSourceCount，根本不存在 lib.dressing 这种
 *       按文件分组的子对象。旧代码写 lib.dressing.isRippableCloth，
 *       于是 shared() 恒为 {}、isRippable 恒为 false —— 手上有布也判成零布源，
 *       自救链在最后一米处断掉（lib/menu.js 顶部早就记过这条教训）。
 * → 一、改成扁平取用：lib.isRippableCloth / lib.clothLikeItem / lib.isDressingItem /
 *      lib.waitUntil 直接调，并且**每一个都带 typeof 保护**；
 *   二、函数不在时退回引擎字段判据（rippable === true / "RipClothing"、
 *      medical.canBandage === true），**绝不因为判据没注册就宣布「没有布」**；
 *   三、lib 上没有 as_list 这类别名，列表一律走本地 listOf 兜底（Array.isArray 优先）。
 *
 * 收尾必须诚实：包里还是弄不到布，就明确说出
 * 「我离最近的布还有多少格、仓库里还有没有布」。
 * 三十步封顶（每下发一次身体动作算一步），步与步之间都可被 guard 打断。
 */

export const SKILL_META = {
  name: "make_bandage",
  description: "Walk to real cloth (in your pack or within 12 tiles), confirm it is actually in the pack and actually rippable, then tear it into a rag and bandage the open wound; reports honestly how far the nearest cloth is when nothing can be reached.",
  params: {
    maxDist: "container search radius in tiles (never below the 12-tile floor)",
    maxTakes: "how many garments / dressings to try (default 3)",
    tries: "menu path attempts per garment (default 4)",
    confirmRounds: "rounds to wait for a transfer to land in the pack (default 8)"
  }
};

/** 「撕开衣服」的菜单函数名稳定，索引会漂。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const TEAR_PATHS = [[2], [3], [1], [4], [5]];

/** 三十步封顶：每下发一次身体动作算一步。 */
const MAX_STEPS = 30;
/** 真的贴身撕咬的距离（米）。比它远就照常撕、照常包。 */
const BITE_RANGE = 1.2;
/** 求救半径的下限（格）：23 格外的洗衣房也得算进来。 */
const MIN_RADIUS = 12;
/** 候选池上限：池子只是「先试哪几件」，不是清单。 */
const POOL_CAP = 6;

const DEFAULT_MAX_TAKES = 3;
const DEFAULT_TRIES = 4;
const DEFAULT_CONFIRM_ROUNDS = 8;

/* ── 判据都在 lib 顶层（扁平命名空间），这里只做取用，不重写 ──────
 * 每个取用点都带 typeof 保护：注册不到位时退回引擎字段判据，
 * 绝不因为「lib 上没有这个函数」就把手里的真布判成零（第 19 代）。
 * ─────────────────────────────────────────────────────────── */

/** 列表兜底：lib.asList 是扁平导出，取不到就本地 Array.isArray。 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

/**
 * 这件东西能不能撕成布条（唯一口径：lib.isRippableCloth）。
 * 顺序：权威判据 → clothLikeItem 兜底 → 只认引擎字段（rippable）。
 * 「只认引擎字段」时绝不按名字猜：长袜那种「像布其实撕不动」的教训就在这一档。
 */
function isRippable(item) {
  if (!item) return false;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  if (typeof lib.clothLikeItem === "function") return lib.clothLikeItem(item) === true;
  if (item.rippable === true) return true;
  return String(item.rippable || "") === "RipClothing";
}

/**
 * 这件东西能不能直接当敷料用（绷带 / 创可贴 / 纱布 / 碎布条）。
 * lib.isDressingItem 不在时只认引擎字段 medical.canBandage —— 不按名字猜。
 */
function isDressing(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  return Boolean(item.medical && item.medical.canBandage === true);
}

/* ── 背包 / 容器 / 僵尸：只读，不改身体 ─────────────────────────── */

function carriedList(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function boxList(raw) {
  return listOf(((raw || {}).containers || {}).containers);
}

/** 包里有没有能直接包的敷料。 */
function hasDressing(raw) {
  for (const item of carriedList(raw)) {
    if (isDressing(item)) return true;
  }
  return false;
}

/** 包里有没有能撕的布（敷料之外的第二条路）。 */
function carriedCloth(raw) {
  for (const item of carriedList(raw)) {
    if (isRippable(item)) return true;
  }
  return false;
}

/** 最近的僵尸（米）；一只都没有是 Infinity。 */
function nearestZombie(raw) {
  const state = (raw || {}).state || {};
  let nearest = Infinity;
  for (const zombie of listOf(state.nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 真的贴到身上了吗。只有这一档才许放弃撕布；1.2~5 米照常干活。 */
function bittenNow(raw) {
  return nearestZombie(raw) < BITE_RANGE;
}

/** 伤口还敞着吗。 */
function openWounds(raw) {
  const state = (raw || {}).state || {};
  let count = 0;
  for (const wound of listOf(state.injuries)) {
    if (!wound) continue;
    const time = Number(wound.bleedingTime);
    const bad =
      wound.bleeding === true ||
      (Number.isFinite(time) && time > 0) ||
      wound.cut === true ||
      wound.deepWounded === true ||
      wound.deepWound === true ||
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
  const bits = [];
  for (const wound of listOf(state.injuries)) {
    if (!wound || wound.bandaged === true) continue;
    const tags = [];
    if (wound.bleeding) tags.push("流血");
    if (wound.scratched) tags.push("抓伤");
    if (wound.cut) tags.push("割伤");
    if (wound.deepWounded || wound.deepWound) tags.push("深伤口");
    if (wound.bitten) tags.push("咬伤");
    if (wound.woundInfected || wound.infected) tags.push("已感染");
    if (tags.length > 0) bits.push(String(wound.part) + "(" + tags.join("、") + ")");
  }
  return bits.join("、");
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "衣物");
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

/* ── 步数预算 ──────────────────────────────────────────────────── */

function makeBudget() {
  const state = { used: 0 };
  return {
    take: function () {
      if (state.used >= MAX_STEPS) return false;
      state.used += 1;
      return true;
    },
    left: function () {
      return MAX_STEPS - state.used;
    }
  };
}

/* ── 搬运回读：真的进包了吗（transfer_item 是异步落地的）─────────── */

function typeCount(items, fullType) {
  const wanted = String(fullType || "");
  if (wanted === "") return 0;
  let count = 0;
  for (const item of items) {
    if (String((item && item.fullType) || "") === wanted) count += 1;
  }
  return count;
}

/** 这件东西此刻是不是真的躺在背包里（id 优先，id 变了就按全名计数增量）。 */
function landedInPack(raw, plan) {
  const items = carriedList(raw);
  for (const item of items) {
    if (Number(item && item.id) === Number(plan.id)) return true;
  }
  return typeCount(items, plan.fullType) > plan.before;
}

/**
 * 回读确认（第 18 / 19 代）：背包里那件「能撕的布」此刻到底在不在。
 * 按 id 找；id 变了（引擎换了一堆实例）就按全名找，并且**必须重新过一遍同一判据** ——
 * 长袜那种「名字像布其实撕不动」的东西，就在这里被挡在剪刀之前。
 * 判据本身是扁平导出的 lib.isRippableCloth，所以 rippable="RipClothing" 的衣物
 * （DressKnees_Straps / Vest 这类）现在能真正被认出来（第 19 代）。
 * 找到就返回背包里的那一条（用它的新 id 去点菜单），找不到返回 null。
 */
function rippableInPack(raw, plan) {
  const items = carriedList(raw);
  for (const item of items) {
    if (!isRippable(item)) continue;
    if (Number(item && item.id) === Number(plan.id)) return item;
  }
  const wanted = String((plan && plan.fullType) || "");
  if (wanted === "") return null;
  for (const item of items) {
    if (String((item && item.fullType) || "") !== wanted) continue;
    if (!isRippable(item)) continue;
    return item;
  }
  return null;
}

/**
 * 静默推进若干回合，直到 condition() 为真。
 * 只打浮字、不碰身体：lib 上的等待原语是扁平导出的 lib.waitUntil，
 * 根本不存在 lib.wait 这种子对象（第 19 代），取不到就本地做同一件事。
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

/* ── 候选池：先包里，再半径内的容器 ─────────────────────────────── */

function carriedPool(raw) {
  const rows = [];
  for (const item of carriedList(raw)) {
    if (!isRippable(item)) continue;
    rows.push({ item: item, equipped: item.equipped === true });
  }
  // 穿在身上的放最后：撕身上的衣服更容易失败，包里的是首选。
  rows.sort(function (left, right) {
    if (left.equipped === right.equipped) return 0;
    return left.equipped ? 1 : -1;
  });
  return rows;
}

/** 半径内装着「能撕的布」或「现成敷料」的容器物品，敷料优先、近的优先。 */
function containerPool(raw, radius) {
  const rows = [];
  for (const box of boxList(raw)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    for (const item of listOf(box.items)) {
      const dressing = isDressing(item);
      const cloth = dressing === false && isRippable(item);
      if (!dressing && !cloth) continue;
      rows.push({
        box: box,
        item: item,
        dressing: dressing,
        distance: Number.isFinite(distance) ? distance : 0
      });
    }
  }
  rows.sort(function (left, right) {
    if (left.dressing !== right.dressing) return left.dressing ? -1 : 1;
    return left.distance - right.distance;
  });
  return rows.slice(0, POOL_CAP);
}

/**
 * 现场布源全貌（**不限半径**，这样收尾才能说出「离最近的布还有多少格」）。
 * 有没有布一律问 lib 上的两个判据，不在这里重新认布料。
 * 另外先问一遍扁平导出的 lib.clothSourceCount：它数出来有布，就绝不许说「一件都没有」。
 */
function clothOutlook(raw, radius) {
  let nearest = Infinity;
  let items = 0;
  let boxes = 0;
  let within = 0;
  for (const box of boxList(raw)) {
    if (!box) continue;
    let hits = 0;
    for (const item of listOf(box.items)) {
      if (isDressing(item) || isRippable(item)) hits += 1;
    }
    if (hits === 0) continue;
    boxes += 1;
    items += hits;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
    if (!Number.isFinite(distance) || distance <= radius) within += 1;
  }
  if (items === 0 && !carriedCloth(raw) && typeof lib.clothSourceCount === "function") {
    // 兜底口径：权威清点说现场还有布，就不许把话说死。
    const value = Number(lib.clothSourceCount(raw, { radius: radius }));
    if (Number.isFinite(value) && value > 0) items = Math.round(value);
  }
  return { nearest: nearest, items: items, boxes: boxes, within: within };
}

/** 收尾那句话：我离最近的布还有多少格、仓库里到底有没有布。 */
function outlookText(raw, radius) {
  const info = clothOutlook(raw, radius);
  if (info.items === 0) {
    return "包里弄不到布，快照里也没有任何容器放着布或能撕的衣服";
  }
  const where = info.within > 0
    ? "，其中 " + info.within + " 个就在 " + radius + " 格内"
    : "，全都在 " + radius + " 格之外";
  const distance = Number.isFinite(info.nearest)
    ? "我离最近的布还有 " + tileText(info.nearest) + " 格"
    : "最近的布距离未知";
  return "包里弄不到布：" + distance
    + "（" + info.boxes + " 个容器里一共 " + info.items + " 件可撕衣物或现成敷料" + where + "）";
}

/* ── 三个小动作：取、撕、包 ────────────────────────────────────── */

/**
 * 走到容器旁把一件东西搬进背包，并**回读确认真的落地**。
 * 返回 { ok: true, plan } / { ok: false, reason }；plan 留给撕之前再回读一次。
 */
function* takeFromBox(ctx, entry, confirmRounds, budget) {
  const item = entry.item;
  if (!budget.take()) return { ok: false, reason: "步数用完了" };
  const approach = yield ctx.call("nav_approach", {
    x: Number(entry.box.x),
    y: Number(entry.box.y),
    z: Number(entry.box.z)
  });
  if (!approach || approach.ok !== true) {
    return { ok: false, reason: "走不到那个容器旁边" };
  }

  const plan = {
    id: Number(item.id),
    fullType: String(item.fullType || ""),
    before: typeCount(carriedList(ctx.raw() || {}), item.fullType)
  };
  const landed = function () {
    return landedInPack(ctx.raw() || {}, plan);
  };

  // 第一笔 + 一次催单（同一件、同一个来源），每笔之后都等它真的落地。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    yield ctx.call("transfer_item", {
      itemId: item.id,
      from: entry.box.containerKey,
      to: "inventory"
    });
    if (yield* settle(ctx, confirmRounds, landed)) return { ok: true, plan: plan };
  }
  return { ok: false, reason: "催了两次也没进背包" };
}

/** 用菜单把衣服撕开；索引会漂，函数名稳定，expectFn 挡着绝不误触发。 */
function* tear(ctx, item, tries, budget) {
  const paths = TEAR_PATHS.slice(0, Math.max(1, tries));
  for (const path of paths) {
    if (!budget.take()) return false;
    const result = yield ctx.call("interact_invoke", {
      target: { kind: "item", itemId: item.id },
      path: path,
      expectFn: TEAR_FN
    });
    if (result && result.ok === true) return true;
  }
  return false;
}

/** 包伤口；桥上真正挑布条是它自己做的。 */
function* wrap(ctx, budget) {
  if (!budget.take()) return false;
  const result = yield ctx.call("bandage", { emergency: true });
  return Boolean(result && result.ok === true);
}

/* ── 主协程 ────────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const asked = Number(options.maxDist);
  // 12 格是下限：23 格外的洗衣房也得靠「走过去」而不是「看不见」。
  const radius = Number.isFinite(asked) && asked > MIN_RADIUS ? asked : MIN_RADIUS;
  const maxTakes = Math.max(1, Math.round(Number(options.maxTakes) || DEFAULT_MAX_TAKES));
  const tries = Math.max(1, Math.round(Number(options.tries) || DEFAULT_TRIES));
  const confirmRounds = Math.max(2, Math.round(Number(options.confirmRounds) || DEFAULT_CONFIRM_ROUNDS));
  const budget = makeBudget();

  if (openWounds(ctx.raw() || {}) === 0) return ctx.done("没有敞着的伤口");

  // 0) 包里已经有敷料：最省的一步，直接包。
  if (hasDressing(ctx.raw() || {})) {
    if (yield* wrap(ctx, budget)) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("伤口已经包好");
    }
  }

  let used = 0;

  // 1) 包里的可撕衣物：撕一件，包一次。
  //    「哪里有真布料」只由 lib 上的判据说了算；撕之前再回读确认一次。
  for (const entry of carriedPool(ctx.raw() || {})) {
    if (used >= maxTakes || budget.left() <= 0) break;
    if (bittenNow(ctx.raw() || {})) {
      yield ctx.emit("僵尸贴上来了，这件撕不了", "warn");
      continue; // 不认输：下一件候选照样看，真正的贴身交给 guard
    }
    const name = nameOf(entry.item);

    // 回读确认（第 18 代）：快照可能已经变了，也可能这件根本撕不动。
    const plan = { id: Number(entry.item.id), fullType: String(entry.item.fullType || "") };
    const verified = rippableInPack(ctx.raw() || {}, plan);
    if (!verified) {
      yield ctx.emit(name + " 回读时不在包里，或撕不成布", "warn");
      continue;
    }

    if (!(yield* tear(ctx, verified, tries, budget))) {
      yield ctx.emit("撕不开 " + name, "warn");
      continue;
    }
    used += 1;
    yield ctx.emit("撕成布条", "gain");
    if (!hasDressing(ctx.raw() || {})) {
      yield ctx.emit("撕开了却没出布条", "warn");
      continue;
    }
    if (yield* wrap(ctx, budget)) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("撕了 " + name + "，伤口包好了");
    }
  }

  // 2) 包里弄不到布：走到最近的、12 格内有布或敷料的容器去。
  //    顺序是硬要求：先 nav_approach 过去 → 搬进背包 → 回读确认真的在手上 → 才撕。
  const pool = containerPool(ctx.raw() || {}, radius);
  if (pool.length === 0) {
    yield ctx.emit("附近的容器里没有布", "warn");
    return ctx.done(
      outlookText(ctx.raw() || {}, radius) + "；伤口还敞着：" + woundSummary(ctx.raw() || {})
    );
  }

  for (const entry of pool) {
    if (used >= maxTakes || budget.left() <= 0) break;
    if (bittenNow(ctx.raw() || {})) {
      yield ctx.emit("僵尸贴上来了，先不翻箱", "warn");
      continue; // 同样不 return：换下一个候选，贴身问题由 guard 处理
    }
    const name = nameOf(entry.item);
    const taken = yield* takeFromBox(ctx, entry, confirmRounds, budget);
    if (!taken || taken.ok !== true) {
      yield ctx.emit("没拿进包 " + name + "（" + String((taken && taken.reason) || "未知") + "）", "warn");
      continue;
    }
    used += 1;
    yield ctx.emit("拿了 " + name, "gain");

    if (!hasDressing(ctx.raw() || {})) {
      // 动手撕之前，用回读确认背包里真的有可撕衣物（第 18 / 19 代）。
      // 长袜这类「名字像布其实撕不动」的东西，就死在这一步上。
      const verified = rippableInPack(ctx.raw() || {}, taken.plan);
      if (!verified) {
        yield ctx.emit("拿到的 " + name + " 撕不成布", "warn");
        continue;
      }
      if (!(yield* tear(ctx, verified, tries, budget))) {
        yield ctx.emit("撕不开 " + name, "warn");
        continue;
      }
      yield ctx.emit("撕成布条", "gain");
    }
    if (!hasDressing(ctx.raw() || {})) {
      yield ctx.emit("手里还是没有布条", "warn");
      continue;
    }
    if (yield* wrap(ctx, budget)) {
      yield ctx.emit("包上了", "gain");
      return ctx.done("在容器里找到 " + name + "，伤口包好了");
    }
  }

  const tired = budget.left() <= 0 ? "（三十步用完了，先停在这里）" : "";
  return ctx.done(
    outlookText(ctx.raw() || {}, radius) + tired
    + "；伤口还敞着：" + woundSummary(ctx.raw() || {})
  );
}
