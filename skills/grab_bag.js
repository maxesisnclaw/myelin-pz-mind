/**
 * 找背包并背上：把「东西搬进包里、却没穿在身上」这条断掉的链路接上。
 *
 * ── 为什么这条技能必须存在 ──────────────────────────────────────
 * 现场：Georgie Witwer 的负重上限只有 12 公斤（state.backBag 为 null），身上没有任何背包。
 * house_raid 会顺手把容器类物品 transfer_item 进背包（TIER 里 container 排最后，
 * 但它确实会拿），却从来不发一次 wear_item —— 背包于是躺在背包里当死重，
 * maxWeight 一直是 12，搜到第三件东西就满，后面所有水 / 食物 / 绷带全被判「装不下」。
 * 也就是说：**背不上的背包等于没有背包**，而这件事在所有搜刮技能里都没人负责。
 *
 * ── 这一版修的账：armed = false 被当成「桥没接管」 ──────────────
 * 本文件原来在出发处写死了一句 `if (control.armed === false) return ctx.done(...)`，
 * 于是只要 cerebellum 没抓着方向盘，整趟找背包连一步都不走就收队 ——
 * 而现场铁证是反过来的：control.armed 一直是 false，
 * 可 transfer_item / equip_weapon / interact_invoke 全部回 ok 并**真的落地**
 * （黄油、剁肉刀都到手了）。armed 只说明「此刻谁握着方向盘」，
 * 不是「桥不接指令」的证据；手动接管、意图刚被释放（lastRelease.reason = nav_arrived / dead）、
 * 反射层短暂放权，都会让它变 false，而一次性原子操作照样被接受。
 *
 * 现在「桥到底还接不接指令」判据**一个字都不自己抄**，全部走 lib.bridge 的唯一出口：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * armed=false 时只打一行提示，然后**照常找包**：
 * nav_approach / transfer_item / wear_item 每一次失败都先问 isBridgeRefusal，
 * 命中才立刻收队（不重催、不换候选、不把这件记成「拿不到」）；
 * 其余一切（够不到、负重装不下、穿不上）都是普通失败，说清楚是哪一件。
 *
 * ── 候选从哪来（两路，一路都不许漏）─────────────────────────────
 * 一、附近容器里的：raw.containers.containers 里每个 box.items，
 *     只要 category === "Container" 或者 bag.capacity > 0 就算候选；
 * 二、已经在背包里、但 equipped 不是 true 的（这一路是为 house_raid 收的账：
 *     它搬过来的容器就躺在这里，走都不用走，直接 wear_item 就行）。
 * 排序：bag.capacity * 10 + bag.weightReduction，大容量优先；
 * 同分时距离近的（背包里那件 distance 记 0）先来 —— 不用走路的活先干。
 *
 * ── 拿 + 穿都有回读，桥说 ok 不算 ────────────────────────────────
 * transfer_item 与 wear_item 都是异步落地的（ISInventoryTransferAction / 穿戴动作要好几帧），
 * 一帧之内回读永远是 false。所以每笔都按 lib.waitUntil 等：它只 yield ctx.emit("")，
 * 让帧往前走而**完全不碰身体**，不会把正在跑的动作顶掉（这是 lib/wait.js 立下的死规矩）。
 * 成功判据照任务书：回读 state.backBag !== null，或者背包里那件 equipped === true。
 * wear_item 默认连打 3 次（tries），每次重新下发、重新回读；3 次都没上身就如实说「背不上」，
 * 不拿「拿到了」冒充「背上了」。
 *
 * ── 纪律 ───────────────────────────────────────────────────────
 * · 距离超过 1.6 格先 nav_approach 到容器坐标，不隔着半间屋子伸手；
 * · 全程 run:false —— 跑起来的噪音会把整条街的僵尸引过来，为一只背包不值得；
 * · 最近僵尸小于 abortDist（默认 8 米）立刻收队，并把「拿到了没背上 / 还没试到哪一个」说清；
 * · 一件都没有时绝不静默返回：ctx.done 里必须说清「附近 X 个容器里没有背包」，
 *   连容器快照是不是空的、有几个在 maxDist 之外、负重上限还剩多少，一起交代。
 *
 * ── lib 一律在函数里取 ─────────────────────────────────────────
 * lib 是扁平命名空间，模块顶层读 lib.xxx 会在加载顺序没就位时踩空、整份模块门禁失败。
 * 本文件所有 lib 调用都写在函数体里，取不到就走字面相同的本地兜底
 * （lib.bridge / lib.carriedItem / lib.waitUntil / lib.weightOf / lib.distanceBetween 逐个探测）。
 */

export const SKILL_META = {
  name: "grab_bag",
  description:
    "Find a carry container and actually put it on. Candidates are every item in " +
    "raw.containers.containers whose category is Container or whose bag.capacity is above 0, ranked " +
    "by bag.capacity * 10 + bag.weightReduction so the biggest carry comes first, plus carriers " +
    "already sitting unequipped in the inventory (exactly what house_raid leaves behind, since it " +
    "transfers container items but never wears them). Anything further than 1.6 tiles gets a " +
    "nav_approach to the container coordinates first, then transfer_item into the inventory. " +
    "wear_item is issued up to `tries` times (default 3) and every attempt is confirmed by re-reading " +
    "state.backBag !== null or the item's own equipped flag, waiting only with empty emits so no body " +
    "intent ever interrupts an action in flight. Movement is always run:false, and a zombie closer " +
    "than abortDist metres (default 8) ends the run with an honest report. Whether the bridge still " +
    "takes orders is decided only by lib/bridge: it stops at once only when the game is paused " +
    "(control.paused = true) or the error text itself says intent_lost / 'intent rejected'. " +
    "control.armed = false is explicitly NOT a stop condition (intents were accepted and items landed " +
    "while it was false); it only prints one hint line and the run carries on. When nothing is found " +
    "it still reports how many containers were looked at — it never returns silently.",
  params: {
    maxDist: "container search radius in tiles (default 6)",
    tries: "how many wear_item attempts to make per candidate (default 3)",
    abortDist: "bail out when the nearest zombie is closer than this, in metres (default 8)"
  }
};

/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手（格）。 */
const REACH = 1.6;
/** 默认搜索半径（格）。 */
const DEFAULT_MAX_DIST = 6;
/** 默认穿戴重试次数：任务书要求连打 3 次。 */
const DEFAULT_TRIES = 3;
/** 默认收队距离（米）。 */
const DEFAULT_ABORT_DIST = 8;
/** 搬运 / 穿戴第一次落地允许等几个回合（每回合只是一个空 emit）。 */
const CONFIRM_ROUNDS = 8;
/** 重催之后的再等待回合。 */
const RETRY_ROUNDS = 4;
/** 一次最多试几个候选，别把「找背包」变成一场没有尽头的远征。 */
const MAX_BAGS = 5;

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常找包。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常找包";

/* ── 小工具（lib 全部在调用时取）──────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 只接受正数的参数：0 / 负数 / 非数字一律退回默认值。 */
function positive(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) return number;
  return fallback;
}

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
}

function asList(value) {
  const fn = lib.asList;
  if (typeof fn === "function") {
    const out = fn(value);
    return Array.isArray(out) ? out : [];
  }
  return Array.isArray(value) ? value : [];
}

function itemsOf(raw) {
  return asList(((raw || {}).inventory || {}).items);
}

function boxesOf(raw) {
  return asList(((raw || {}).containers || {}).containers);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "背包");
}

function weightOf(item) {
  const fn = lib.weightOf;
  const value = typeof fn === "function" ? Number(fn(item)) : Number(item && item.weight);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 容器到脚下的格数；快照没给 distance 就用坐标补算。 */
function distanceOf(box, raw) {
  const given = Number(box && box.distance);
  if (Number.isFinite(given)) return given;
  const between = lib.distanceBetween;
  if (typeof between !== "function") return 0;
  const state = (raw || {}).state || {};
  return num(
    between(
      { x: num(state.x, 0), y: num(state.y, 0) },
      { x: num(box && box.x, 0), y: num(box && box.y, 0) }
    ),
    0
  );
}

/** 最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let best = Infinity;
  for (const zombie of asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/* ── 桥的判据：只借 lib.bridge，本文件不抄第二份 ──────────────── */

/**
 * lib.bridge 的唯一入口。「桥到底还接不接指令」的判据只此一份，
 * 抄一份就会出现「这边说能动、那边说动不了」—— 本文件已经因此白扔过整趟。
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
 * armed === false 明确不算 —— 现场它和「搬运成功、装备到手」同时存在过。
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
  if (shared && typeof shared.isBridgeRefusal === "function") {
    return shared.isBridgeRefusal(result, raw) === true;
  }
  return bridgeDown(raw);
}

/** 收队那句话（含 control 实况与 armed 提示）。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") {
    return String(shared.refusalText(raw, result) || "");
  }
  return "桥没接管，身体动不了";
}

/** armed=false 的人话提示；armed 为真 / 读不到 control 时返回空串。 */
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

/* ── 背包的判据 ─────────────────────────────────────────────── */

/** 这件东西算不算「能背的容器」：category 是 Container，或者 bag.capacity > 0。 */
function isCarrier(item) {
  if (!item) return false;
  if (String(item.category || "") === "Container") return true;
  const bag = item.bag;
  if (!bag || typeof bag !== "object") return false;
  return num(bag.capacity, 0) > 0;
}

/**
 * 候选条目：容量 / 减重 / 权重分一次算清。
 * 排序分照任务书：bag.capacity * 10 + bag.weightReduction，大容量优先。
 */
function makeEntry(item, box, distance) {
  const bag = (item && item.bag) || {};
  const capacity = num(bag.capacity, 0);
  const reduction = num(bag.weightReduction, 0);
  return {
    item: item,
    box: box,
    distance: distance,
    capacity: capacity,
    reduction: reduction,
    weight: weightOf(item),
    score: capacity * 10 + reduction
  };
}

/** state.backBag 到底有没有东西：null / undefined 都算没有。 */
function backBagRaw(raw) {
  const bag = ((raw || {}).state || {}).backBag;
  if (bag === undefined || bag === null) return null;
  return bag;
}

/** 背上那只包的名字（收尾报告用）；没背就说 null。 */
function backBagLabel(raw) {
  const bag = backBagRaw(raw);
  if (bag === null) return null;
  if (typeof bag !== "object") return String(bag);
  const name = String(bag.name || bag.fullType || "");
  return name !== "" ? name : "背上的那只包";
}

/** 这件东西真的上身了吗：回读 backBag，或者背包里这件的 equipped === true。 */
function wornNow(raw, itemId) {
  if (backBagRaw(raw) !== null) return true;
  for (const item of itemsOf(raw)) {
    if (!item) continue;
    if (Number(item.id) === Number(itemId) && item.equipped === true) return true;
  }
  return false;
}

/** 这件东西是不是已经躺在背包里（搬运可能还在路上，也可能被取消）。 */
function carriedHas(raw, id) {
  const fn = lib.carriedItem;
  if (typeof fn === "function") return fn(raw, id) === true;
  for (const item of itemsOf(raw)) {
    if (Number(item && item.id) === Number(id)) return true;
  }
  return false;
}

/* ── 让帧而不碰身体 ─────────────────────────────────────────── */

/**
 * 一直等到 condition() 为真或超时。
 * 优先用 lib.waitUntil（它只 yield ctx.emit("")），取不到就用字面相同的本地循环 ——
 * 无论如何都**不下发任何身体意图**，免得把正在跑的搬运 / 穿戴动作顶掉。
 */
function* waitClear(ctx, condition, rounds) {
  const fn = lib.waitUntil;
  if (typeof fn === "function") return yield* fn(ctx, condition, rounds);
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition()) return true;
    yield ctx.emit("", "act");
  }
  return typeof condition === "function" ? Boolean(condition()) : false;
}

/* ── 候选表 ─────────────────────────────────────────────────── */

/** 背包里已经有、只是没穿上的能背物件（house_raid 留下的就是这些，一步都不用走）。 */
function onHandCandidates(raw) {
  const out = [];
  for (const item of itemsOf(raw)) {
    if (!item) continue;
    if (item.equipped === true) continue;
    if (!isCarrier(item)) continue;
    out.push(makeEntry(item, null, 0));
  }
  return out;
}

/**
 * 附近容器里的候选。
 * survey 顺手记三笔账：快照里一共几个容器、多少个在 maxDist 内、多少个在范围之外 ——
 * 「一件都没有」的收尾必须能说清这三件事，不许静默返回。
 */
function boxCandidates(raw, maxDist, survey) {
  const out = [];
  for (const box of boxesOf(raw)) {
    if (!box) continue;
    if (box.explored === false) continue;
    const distance = distanceOf(box, raw);
    if (distance > maxDist) {
      survey.outOfRange += 1;
      continue;
    }
    survey.inRange += 1;
    for (const item of asList(box.items)) {
      if (!item) continue;
      if (item.equipped === true) continue;
      if (!isCarrier(item)) continue;
      out.push(makeEntry(item, box, distance));
    }
  }
  return out;
}

/* ── 走过去 ─────────────────────────────────────────────────── */

/**
 * 距离超过 1.6 格就先 nav_approach 到容器坐标（不带 run，走过去是默认动作）。
 * 返回 { ok, result }：result 原样带回去，让调用方自己问 isBridgeRefusal。
 */
function* approachBox(ctx, entry) {
  if (entry.distance <= REACH) return { ok: true, result: null };
  const box = entry.box || {};
  const raw = ctx.raw() || {};
  const z = Number.isFinite(Number(box.z)) ? Number(box.z) : num((raw.state || {}).z, 0);
  const result = yield ctx.call("nav_approach", {
    x: Number(box.x),
    y: Number(box.y),
    z: z
  });
  return { ok: Boolean(result && result.ok === true), result: result };
}

/* ── 搬进背包 ───────────────────────────────────────────────── */

/**
 * 把这一件搬进背包：已经在了就跳过，否则 nav_approach + transfer_item，
 * 然后等它真的落地；没落地就重催同一笔（重复下达只是续租，不会多搬一件）。
 * 返回 { ok, refused, note, weight, result }。
 * refused === true 表示「桥根本不接指令」—— 调用方必须立刻收队，不许重催、不许换候选。
 */
function* takeIt(ctx, entry, carried, maxWeight) {
  const id = entry.item.id;
  const name = nameOf(entry.item);
  if (carriedHas(ctx.raw() || {}, id)) return { ok: true, refused: false, note: "", weight: 0, result: null };

  if (carried + entry.weight > maxWeight + 1e-6) {
    return {
      ok: false,
      refused: false,
      note: "负重 " + round1(carried) + "/" + round1(maxWeight) + " 装不下 " + name,
      weight: 0,
      result: null
    };
  }

  const reached = yield* approachBox(ctx, entry);
  if (reached.ok !== true) {
    const nowRaw = ctx.raw() || {};
    // 走不过去分两种：桥根本不接指令（立刻收队）／ 真的够不到（说清楚）。
    if (isBridgeRefusal(reached.result, nowRaw) || bridgeDown(nowRaw)) {
      return { ok: false, refused: true, note: resultText(reached.result), weight: 0, result: reached.result };
    }
    const why = resultText(reached.result);
    return {
      ok: false,
      refused: false,
      note: "够不到 " + name + (why !== "" ? "：" + why : ""),
      weight: 0,
      result: reached.result
    };
  }

  const request = { itemId: id, from: entry.box.containerKey, to: "inventory" };
  const first = yield ctx.call("transfer_item", request);
  let landed = yield* waitClear(ctx, () => carriedHas(ctx.raw() || {}, id), CONFIRM_ROUNDS);
  if (!landed) {
    // 桥亲口说 intent_lost / 游戏暂停：重催一百次也是同一个结局，立刻上报。
    const nowRaw = ctx.raw() || {};
    if (isBridgeRefusal(first, nowRaw) || bridgeDown(nowRaw)) {
      return { ok: false, refused: true, note: resultText(first), weight: 0, result: first };
    }
    yield ctx.call("transfer_item", request);
    landed = yield* waitClear(ctx, () => carriedHas(ctx.raw() || {}, id), RETRY_ROUNDS);
  }
  if (!landed) {
    const afterRaw = ctx.raw() || {};
    if (isBridgeRefusal(first, afterRaw) || bridgeDown(afterRaw)) {
      return { ok: false, refused: true, note: resultText(first), weight: 0, result: first };
    }
    const why = first && first.error ? resultText(first) : "搬运没落地";
    return { ok: false, refused: false, note: why + "：" + name, weight: 0, result: first };
  }

  const after = num((((ctx.raw() || {}).state) || {}).inventoryWeight, carried + entry.weight);
  return { ok: true, refused: false, note: "", weight: Math.max(0, after - carried), result: first };
}

/* ── 穿上 ───────────────────────────────────────────────────── */

/**
 * 连打 tries 次 wear_item，每次都重新回读（backBag / equipped）。
 * 每次之间只等空 emit，不给任何身体意图 —— 穿戴动作在跑的时候推一下就会 cancelled。
 * 返回 { ok, refused, note, result }；桥拒绝时立刻停手，不把剩下的次数白烧掉。
 */
function* wearBag(ctx, itemId, tries) {
  let note = "";
  let last = null;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const result = yield ctx.call("wear_item", { itemId: itemId });
    last = result;
    if (result && result.ok !== true && result.error) note = resultText(result);
    const rounds = attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS;
    const on = yield* waitClear(ctx, () => wornNow(ctx.raw() || {}, itemId), rounds);
    if (on) return { ok: true, refused: false, note: "", result: result };

    const nowRaw = ctx.raw() || {};
    if (isBridgeRefusal(result, nowRaw) || bridgeDown(nowRaw)) {
      return { ok: false, refused: true, note: resultText(result), result: result };
    }
  }
  return {
    ok: false,
    refused: false,
    note: note !== "" ? note : "连试 " + tries + " 次 wear_item 也没上身",
    result: last
  };
}

/* ── 收尾文案 ───────────────────────────────────────────────── */

/** 背上了：把容量、减重、负重上限的变化一起报出来（上限涨没涨才是真的证据）。 */
function successText(raw, entry, fromInventory, startMax) {
  const state = (raw || {}).state || {};
  const name = nameOf(entry.item);
  const where = fromInventory ? "包里本来就有，" : "";
  const stat = "容量 " + Math.round(entry.capacity) +
    (entry.reduction > 0 ? "、减重 " + Math.round(entry.reduction) + "%" : "");
  const bag = backBagLabel(raw);
  const nowMax = num(state.maxWeight, startMax);
  if (bag !== null) {
    const gain = nowMax > startMax + 0.05
      ? "，负重上限 " + round1(startMax) + " → " + round1(nowMax)
      : "，负重上限还是 " + round1(nowMax);
    return where + "背上了 " + name + "（" + stat + "）" + gain + armedHint(raw);
  }
  // equipped 算成功，但 backBag 还是空：不冒充「背上了」，如实说它没进背包槽。
  return where + name + " 已经穿在身上了，但 state.backBag 还是空 —— 它没进背包槽（" +
    stat + "），负重上限还是 " + round1(nowMax) + armedHint(raw);
}

/** 「附近 X 个容器里没有背包」——一件都没有时的收尾，绝不许静默返回。 */
function emptyText(survey, maxDist, maxWeight) {
  const head = "附近 " + survey.inRange + " 个容器里没有背包";
  const parts = [];
  if (survey.seen === 0) {
    parts.push("容器快照整个是空的（采样半径内一件容器都没有），走近货架再叫我");
  } else if (survey.inRange === 0) {
    parts.push("快照里 " + survey.seen + " 个容器都在 " + Math.round(maxDist) + " 格之外");
  }
  if (survey.outOfRange > 0 && survey.inRange > 0) {
    parts.push("另有 " + survey.outOfRange + " 个在 " + Math.round(maxDist) + " 格之外没算");
  }
  parts.push("负重上限还是 " + round1(maxWeight));
  return head + "（" + parts.join("；") + "）";
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = positive(options.maxDist, DEFAULT_MAX_DIST);
  const tries = Math.max(1, Math.round(num(options.tries, DEFAULT_TRIES)));
  const abortDist = positive(options.abortDist, DEFAULT_ABORT_DIST);

  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};
  if (startState.playerDead === true) return ctx.done("人已经死了，找背包这趟不出发");

  // 背上已经有包了就别白跑一趟。
  const already = backBagLabel(startRaw);
  if (already !== null) return ctx.done("背上已经背着 " + already + " 了，不用再找");

  // 出发前先看桥。判据是 lib.bridge.bridgeDown：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 此刻没抓着方向盘 —— 现场它在 armed = false 的情况下
  // 照样把搬运、装备全部落地，所以这里只打一行提示，然后照常找包，绝不收队。
  if (bridgeDown(startRaw)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(startRaw, null));
  }
  if (armedHint(startRaw) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  const startNear = nearestZombie(startRaw);
  if (startNear < abortDist) {
    return ctx.done(
      "最近僵尸 " + round1(startNear) + " 米（不到 " + Math.round(abortDist) + " 米），找背包这趟先收队"
    );
  }

  const startMax = num(startState.maxWeight, 12);
  let carried = num(startState.inventoryWeight, 0);

  const survey = { seen: boxesOf(startRaw).length, inRange: 0, outOfRange: 0 };
  const queue = onHandCandidates(startRaw).concat(boxCandidates(startRaw, maxDist, survey));
  queue.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score; // 大容量优先
    return left.distance - right.distance; // 同分：不用走路的先来
  });
  const plan = queue.slice(0, MAX_BAGS);

  if (plan.length === 0) return ctx.done(emptyText(survey, maxDist, startMax) + armedHint(startRaw));

  const best = plan[0];
  yield ctx.emit(
    "找到 " + queue.length + " 个能背的，先拿最大的 " + nameOf(best.item) +
      "（容量 " + Math.round(best.capacity) + "）",
    "act"
  );

  let grabbed = null;
  let lastNote = "";
  let attempted = 0;

  for (const entry of plan) {
    // 每一步都先看一眼身边：僵尸贴到 abortDist 以内立刻收队，并如实报进度。
    const threat = nearestZombie(ctx.raw() || {});
    if (threat < abortDist) {
      const head = "最近僵尸贴到 " + round1(threat) + " 米（不到 " +
        Math.round(abortDist) + " 米），找背包这趟收队";
      if (grabbed !== null) {
        return ctx.done(head + "；" + grabbed + " 拿到了但没背上" +
          (lastNote !== "" ? "（" + lastNote + "）" : ""));
      }
      return ctx.done(head + "；还没来得及试 " + nameOf(entry.item));
    }

    const name = nameOf(entry.item);
    const fromInventory = entry.box === null;
    attempted += 1;

    // ── 一、不在背包里就先搬进来（跑过去 + transfer_item + 回读落地）──
    if (!fromInventory) {
      const taken = yield* takeIt(ctx, entry, carried, startMax);
      if (taken.refused === true) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(refusalText(ctx.raw() || {}, taken.result));
      }
      if (taken.ok !== true) {
        lastNote = taken.note;
        yield ctx.emit("没弄到 " + name, "warn");
        continue;
      }
      if (taken.weight > 0) {
        carried += taken.weight;
        yield ctx.emit("+1 " + name, "gain");
      }
    }
    if (grabbed === null) grabbed = name;

    // ── 二、穿上：连打 tries 次，每次回读 backBag / equipped ──────
    const worn = yield* wearBag(ctx, entry.item.id, tries);
    if (worn.ok === true) {
      yield ctx.emit("背上 " + name, "gain");
      return ctx.done(successText(ctx.raw() || {}, entry, fromInventory, startMax));
    }
    if (worn.refused === true) {
      yield ctx.emit("指令被拒，身体动不了", "warn");
      return ctx.done(refusalText(ctx.raw() || {}, worn.result));
    }

    lastNote = worn.note;
    yield ctx.emit("背不上 " + name, "warn");
  }

  // ── 三、全都没成：拿了什么、卡在哪、负重上限还剩多少，一句都不许省 ──
  const endRaw = ctx.raw() || {};
  const tail = "负重上限还是 " + round1(num((endRaw.state || {}).maxWeight, startMax));
  const why = lastNote !== "" ? "（" + lastNote + "）" : "";
  const hint = armedHint(endRaw);
  if (grabbed !== null) {
    return ctx.done("拿上了 " + grabbed + " 但背不上" + why + "，" + tail + hint);
  }
  if (attempted === 0) return ctx.done(emptyText(survey, maxDist, startMax) + hint);
  return ctx.done("试过 " + attempted + " 个能背的，一件也没弄到身上" + why + "，" + tail + hint);
}
