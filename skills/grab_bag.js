/**
 * 找背包并背上。
 *
 * 本版修的账：钥匙圈被当成背包候选。现场铁证：grab_bag 报
 * 「拿上了 Trisha Parks的钥匙圈 但背不上（HTTP 409: not_equippable），负重上限还是 12」。
 * raw.inventory.items 里钥匙圈是
 *   { category:"Container", bag:{ capacity:1, weightReduction:85, canBeEquipped:null },
 *     clothing:{ bodyLocation:"base:belt" } }
 * 旧判据只看「category 是 Container 或 bag.capacity > 0」，容量 1 的钥匙圈、
 * 容量 2 的钱包全合格，weightReduction 85 还把它们抬到候选前几名，
 * 于是整趟 4 次 wear_item 全撞在同一句 not_equippable 上。
 *
 * 现在的背包判据 reviewCarrier，四条硬线缺一即出局：
 *   ① 有 bag 对象、capacity 可读；
 *   ② capacity > 2 —— 钥匙圈 / 钱包这类能挂腰上的小袋一律排除；
 *   ③ capacity >= minCapacity（默认 5），不到就是装了也白装；
 *   ④ 真有挂点：bag.canBeEquipped === true，或 bodyLocation 里出现 back / shoulder
 *      （bag / item / item.clothing 三处合起来找，快照字段名不统一）。
 *      canBeEquipped 明确 false 的直接出局，不再问挂点。
 * 排掉的不静默丢：按名字 + 原因记进 survey.skipped，收尾点名（小袋排最前）。
 * 一件合格的都没有 → 如实说「附近没有能背的包」，绝不再去穿钥匙圈。
 * wear_item 真回 not_equippable 时立刻停手、不再白烧剩余重试，并把这件记进排除名单。
 *
 * 别的纪律照旧：
 * · 候选两路 —— 附近容器 items（粗筛 Container / 有 bag），以及背包里未 equipped 的；
 *   排序 bag.capacity*10 + bag.weightReduction，同分近的先来；
 * · 距离 > 1.6 格先 nav_approach；全程 run:false，为一只背包不值得把整条街僵尸引过来；
 * · transfer_item / wear_item 都要回读（backBag !== null 或 equipped === true），
 *   等待只用 lib.waitUntil 的空 emit，绝不下发身体意图；
 * · armed === false 不是停手理由，只打一行提示；桥是否接指令只问 lib.bridge
 *   （bridgeDown / isBridgeRefusal / refusalText / armedHint / resultText）；
 * · 最近僵尸 < abortDist（默认 8 米）立刻收队并如实报进度。
 * lib 一律在函数体里取，取不到走本地兜底（顶层读 lib 会在加载顺序没就位时踩空）。
 */

export const SKILL_META = {
  name: "grab_bag",
  description:
    "Find a container that can really be worn on the back and put it on. Candidates come from " +
    "raw.containers.containers plus carriers already in the inventory that are not equipped, and " +
    "each one must pass reviewCarrier: readable bag.capacity, capacity above 2 (a key ring or a " +
    "wallet is pocket junk, not a backpack), capacity of at least minCapacity (default 5), and a " +
    "real carry spot, meaning bag.canBeEquipped === true or back/shoulder inside bodyLocation " +
    "(searched on bag, item and item.clothing). Rejected items are remembered by name with the " +
    "reason and named in the closing report, small pouches first; when nothing qualifies the run " +
    "reports 'no wearable bag nearby' instead of trying to wear a key ring. wear_item is issued up " +
    "to `tries` times (default 3) but stops at once when the game answers not_equippable, and every " +
    "attempt is confirmed by re-reading state.backBag !== null or the item's equipped flag, waiting " +
    "only with empty emits so no body intent interrupts an action in flight. Movement is always " +
    "run:false, and a zombie closer than abortDist metres (default 8) ends the run honestly. " +
    "Whether the bridge still takes orders is decided only by lib/bridge; control.armed = false is " +
    "explicitly NOT a stop condition, it only prints one hint line.",
  params: {
    maxDist: "container search radius in tiles (default 6)",
    tries: "wear_item attempts per candidate (default 3, not_equippable stops early)",
    abortDist: "bail out when the nearest zombie is closer than this, in metres (default 8)",
    minCapacity: "smallest bag.capacity that still counts as a backpack (default 5)"
  }
};

/** 容器超过这个距离就先 nav_approach（格）。 */
const REACH = 1.6;
const DEFAULT_MAX_DIST = 6;
const DEFAULT_TRIES = 3;
const DEFAULT_ABORT_DIST = 8;
/** 容量不到这个数就不算背包（格）。 */
const DEFAULT_MIN_CAPACITY = 5;
/** 容量不超过这个数的是「塞兜里的小袋」，一律出局并点名。 */
const POUCH_CAPACITY = 2;
/** 挂点关键词：bodyLocation 里出现 back / shoulder 才算能背。 */
const CARRY_SPOT = /back|shoulder/i;
/** 游戏亲口说不让装备：别再白烧剩下几次重试。 */
const NOT_EQUIPPABLE = /not_equippable|not equippable|不可装备/i;
const CONFIRM_ROUNDS = 8;
const RETRY_ROUNDS = 4;
/** 一次最多试几个候选。 */
const MAX_BAGS = 5;
/** 收尾最多点名几件被排除的东西。 */
const MAX_SKIP_LINES = 3;
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常找包";

/* ── 小工具（lib 全部在调用时取）──────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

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

function nearestZombie(raw) {
  let best = Infinity;
  for (const zombie of asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/* ── 桥的判据：只借 lib.bridge ────────────────────────────────── */

function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = (raw || {}).control;
  return Boolean(control && typeof control === "object" && control.paused === true);
}

function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") {
    return shared.isBridgeRefusal(result, raw) === true;
  }
  return bridgeDown(raw);
}

function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") {
    return String(shared.refusalText(raw, result) || "");
  }
  return "桥没接管，身体动不了";
}

function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

function resultText(result) {
  const shared = bridgeOf();
  if (shared && typeof shared.resultText === "function") return String(shared.resultText(result) || "");
  if (!result || !result.error) return "";
  return String(result.error);
}

/* ── 背包判据 ───────────────────────────────────────────────── */

function bagOf(item) {
  const bag = item && item.bag;
  return bag && typeof bag === "object" ? bag : null;
}

/** 粗筛：像不像容器。只决定要不要认真判一遍，不做最终裁决。 */
function looksLikeCarrier(item) {
  if (!item) return false;
  if (String(item.category || "") === "Container") return true;
  return bagOf(item) !== null;
}

/** 三处可能写着挂点的字段合起来。 */
function carrySpotText(item) {
  const bag = bagOf(item) || {};
  const clothing = (item && item.clothing) || {};
  const out = [];
  for (const part of [bag.bodyLocation, item && item.bodyLocation, clothing.bodyLocation]) {
    if (typeof part === "string" && part !== "") out.push(part);
  }
  return out.join(" ");
}

/** bag.canBeEquipped 三态：true / false / null（未知）。 */
function equipFlag(item) {
  const bag = bagOf(item);
  if (bag === null) return null;
  if (bag.canBeEquipped === true) return true;
  if (bag.canBeEquipped === false) return false;
  return null;
}

/**
 * 能不能背在身上。合格 { ok:true, pouch:false, reason:"" }；
 * 不合格 { ok:false, pouch, reason }，reason 直接进收尾报告。
 */
function reviewCarrier(item, minCapacity) {
  const bag = bagOf(item);
  if (bag === null) return { ok: false, pouch: false, reason: "没有 bag 容量信息" };

  const capacity = num(bag.capacity, 0);
  if (capacity <= POUCH_CAPACITY) {
    return {
      ok: false,
      pouch: true,
      reason: "容量只有 " + Math.round(capacity) + "，是钥匙圈/钱包这类挂腰上的小袋，背不到背上"
    };
  }
  if (capacity < minCapacity) {
    return {
      ok: false,
      pouch: false,
      reason: "容量只有 " + Math.round(capacity) + "，不到 " + Math.round(minCapacity) + "，不是背包"
    };
  }
  const flag = equipFlag(item);
  if (flag === false) {
    return { ok: false, pouch: false, reason: "canBeEquipped 明确是 false，游戏不让穿" };
  }
  if (flag !== true && !CARRY_SPOT.test(carrySpotText(item))) {
    return {
      ok: false,
      pouch: false,
      reason: "canBeEquipped 不为 true，bodyLocation 里也没有 back/shoulder 挂点"
    };
  }
  return { ok: true, pouch: false, reason: "" };
}

function makeEntry(item, box, distance) {
  const bag = bagOf(item) || {};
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

function backBagRaw(raw) {
  const bag = ((raw || {}).state || {}).backBag;
  if (bag === undefined || bag === null) return null;
  return bag;
}

function backBagLabel(raw) {
  const bag = backBagRaw(raw);
  if (bag === null) return null;
  if (typeof bag !== "object") return String(bag);
  const name = String(bag.name || bag.fullType || "");
  return name !== "" ? name : "背上的那只包";
}

function wornNow(raw, itemId) {
  if (backBagRaw(raw) !== null) return true;
  for (const item of itemsOf(raw)) {
    if (item && Number(item.id) === Number(itemId) && item.equipped === true) return true;
  }
  return false;
}

function carriedHas(raw, id) {
  const fn = lib.carriedItem;
  if (typeof fn === "function") return fn(raw, id) === true;
  for (const item of itemsOf(raw)) {
    if (Number(item && item.id) === Number(id)) return true;
  }
  return false;
}

/* ── 让帧而不碰身体 ─────────────────────────────────────────── */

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

/* ── 排除名单 ───────────────────────────────────────────────── */

function noteSkip(survey, item, review) {
  const name = nameOf(item);
  const reason = String((review && review.reason) || "不合格");
  for (const seen of survey.skipped) {
    if (seen.name === name && seen.reason === reason) return;
  }
  survey.skipped.push({ name: name, reason: reason, pouch: review && review.pouch === true });
}

function skipText(survey) {
  const all = asList(survey && survey.skipped);
  if (all.length === 0) return "";
  const sorted = all.slice().sort((left, right) => {
    const leftPouch = left && left.pouch === true ? 1 : 0;
    const rightPouch = right && right.pouch === true ? 1 : 0;
    return rightPouch - leftPouch;
  });
  const shown = [];
  for (const entry of sorted.slice(0, MAX_SKIP_LINES)) {
    shown.push(String(entry.name) + "（" + String(entry.reason) + "）");
  }
  const rest = sorted.length - shown.length;
  return "排除了 " + shown.join("、") + (rest > 0 ? "，另有 " + rest + " 件同样不合格" : "");
}

/* ── 候选表 ─────────────────────────────────────────────────── */

/** 背包里已有、只是没穿上的（house_raid 留下的就是这些，一步都不用走）。 */
function onHandCandidates(raw, survey, minCapacity) {
  const out = [];
  for (const item of itemsOf(raw)) {
    if (!item || item.equipped === true) continue;
    if (!looksLikeCarrier(item)) continue;
    const review = reviewCarrier(item, minCapacity);
    if (review.ok !== true) {
      noteSkip(survey, item, review);
      continue;
    }
    out.push(makeEntry(item, null, 0));
  }
  return out;
}

/** 附近容器里的候选，顺手记 survey 三笔账（seen / inRange / outOfRange）。 */
function boxCandidates(raw, maxDist, survey, minCapacity) {
  const out = [];
  for (const box of boxesOf(raw)) {
    if (!box || box.explored === false) continue;
    const distance = distanceOf(box, raw);
    if (distance > maxDist) {
      survey.outOfRange += 1;
      continue;
    }
    survey.inRange += 1;
    for (const item of asList(box.items)) {
      if (!item || item.equipped === true) continue;
      if (!looksLikeCarrier(item)) continue;
      const review = reviewCarrier(item, minCapacity);
      if (review.ok !== true) {
        noteSkip(survey, item, review);
        continue;
      }
      out.push(makeEntry(item, box, distance));
    }
  }
  return out;
}

/* ── 走过去 ─────────────────────────────────────────────────── */

function* approachBox(ctx, entry) {
  if (entry.distance <= REACH) return { ok: true, result: null };
  const box = entry.box || {};
  const raw = ctx.raw() || {};
  const z = Number.isFinite(Number(box.z)) ? Number(box.z) : num((raw.state || {}).z, 0);
  const result = yield ctx.call("nav_approach", { x: Number(box.x), y: Number(box.y), z: z });
  return { ok: Boolean(result && result.ok === true), result: result };
}

/* ── 搬进背包 ───────────────────────────────────────────────── */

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
 * 连打 tries 次 wear_item，每次回读 backBag / equipped。
 * not_equippable 立刻收手（notEquippable:true），不再白烧剩余次数；
 * 每次之间只等空 emit，推身体会把穿戴动作顶掉。
 */
function* wearBag(ctx, itemId, tries) {
  let note = "";
  let last = null;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const result = yield ctx.call("wear_item", { itemId: itemId });
    last = result;
    if (result && result.ok !== true) {
      const whyText = resultText(result);
      if (whyText !== "") note = whyText;
      if (NOT_EQUIPPABLE.test(whyText)) {
        return { ok: false, refused: false, notEquippable: true, note: whyText, result: result };
      }
    }
    const rounds = attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS;
    if (yield* waitClear(ctx, () => wornNow(ctx.raw() || {}, itemId), rounds)) {
      return { ok: true, refused: false, notEquippable: false, note: "", result: result };
    }
    const nowRaw = ctx.raw() || {};
    if (isBridgeRefusal(result, nowRaw) || bridgeDown(nowRaw)) {
      return { ok: false, refused: true, notEquippable: false, note: resultText(result), result: result };
    }
  }
  return {
    ok: false,
    refused: false,
    notEquippable: false,
    note: note !== "" ? note : "连试 " + tries + " 次 wear_item 也没上身",
    result: last
  };
}

/* ── 收尾文案 ───────────────────────────────────────────────── */

function successText(raw, entry, fromInventory, startMax) {
  const state = (raw || {}).state || {};
  const name = nameOf(entry.item);
  const where = fromInventory ? "包里本来就有，" : "";
  const stat = "容量 " + Math.round(entry.capacity) +
    (entry.reduction > 0 ? "、减重 " + Math.round(entry.reduction) + "%" : "");
  const nowMax = num(state.maxWeight, startMax);
  if (backBagLabel(raw) !== null) {
    const gain = nowMax > startMax + 0.05
      ? "，负重上限 " + round1(startMax) + " → " + round1(nowMax)
      : "，负重上限还是 " + round1(nowMax);
    return where + "背上了 " + name + "（" + stat + "）" + gain + armedHint(raw);
  }
  return where + name + " 已经穿在身上了，但 state.backBag 还是空 —— 它没进背包槽（" +
    stat + "），负重上限还是 " + round1(nowMax) + armedHint(raw);
}

/** 一件合格背包都没有：结论 + 容器快照 + 排除点名 + 负重上限，绝不静默返回。 */
function emptyText(survey, maxDist, maxWeight, extra) {
  const parts = [];
  if (survey.seen === 0) {
    parts.push("容器快照是空的（" + Math.round(maxDist) + " 格内一个容器都没有），走近货架再叫我");
  } else if (survey.inRange === 0) {
    parts.push("快照里 " + survey.seen + " 个容器都在 " + Math.round(maxDist) + " 格之外");
  } else {
    parts.push("翻了 " + survey.inRange + " 个容器");
  }
  if (survey.outOfRange > 0 && survey.inRange > 0) {
    parts.push("另有 " + survey.outOfRange + " 个在 " + Math.round(maxDist) + " 格之外没算");
  }
  const skipped = skipText(survey);
  if (skipped !== "") parts.push(skipped);
  if (extra !== undefined && extra !== null && extra !== "") parts.push(String(extra));
  parts.push("负重上限还是 " + round1(maxWeight));
  return "附近没有能背的包（" + parts.join("；") + "）";
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = positive(options.maxDist, DEFAULT_MAX_DIST);
  const tries = Math.max(1, Math.round(num(options.tries, DEFAULT_TRIES)));
  const abortDist = positive(options.abortDist, DEFAULT_ABORT_DIST);
  const minCapacity = Math.max(POUCH_CAPACITY + 1, positive(options.minCapacity, DEFAULT_MIN_CAPACITY));

  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};
  if (startState.playerDead === true) return ctx.done("人已经死了，找背包这趟不出发");

  const already = backBagLabel(startRaw);
  if (already !== null) return ctx.done("背上已经背着 " + already + " 了，不用再找");

  // 只有游戏暂停才算硬停；armed=false 只提示一句，然后照常找包。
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

  const survey = { seen: boxesOf(startRaw).length, inRange: 0, outOfRange: 0, skipped: [] };
  const queue = onHandCandidates(startRaw, survey, minCapacity)
    .concat(boxCandidates(startRaw, maxDist, survey, minCapacity));
  queue.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    return left.distance - right.distance;
  });
  const plan = queue.slice(0, MAX_BAGS);

  if (survey.skipped.length > 0) {
    yield ctx.emit("跳过 " + survey.skipped.length + " 件背不上的（钥匙圈 / 钱包这类小袋）", "warn");
  }
  if (plan.length === 0) return ctx.done(emptyText(survey, maxDist, startMax, armedHint(startRaw)));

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

    const worn = yield* wearBag(ctx, entry.item.id, tries);
    if (worn.ok === true) {
      yield ctx.emit("背上 " + name, "gain");
      return ctx.done(successText(ctx.raw() || {}, entry, fromInventory, startMax));
    }
    if (worn.refused === true) {
      yield ctx.emit("指令被拒，身体动不了", "warn");
      return ctx.done(refusalText(ctx.raw() || {}, worn.result));
    }
    if (worn.notEquippable === true) {
      // 混过了 reviewCarrier 但游戏亲口说穿不上：记进排除名单，后面不再试它。
      noteSkip(survey, entry.item, { pouch: false, reason: "wear_item 回 not_equippable，游戏不让穿" });
      lastNote = worn.note;
      yield ctx.emit("背不上 " + name + "（游戏不让穿）", "warn");
      continue;
    }

    lastNote = worn.note;
    yield ctx.emit("背不上 " + name, "warn");
  }

  const endRaw = ctx.raw() || {};
  const tail = "负重上限还是 " + round1(num((endRaw.state || {}).maxWeight, startMax));
  const why = lastNote !== "" ? "（" + lastNote + "）" : "";
  const skipped = skipText(survey);
  const skippedPart = skipped !== "" ? "；" + skipped : "";
  const hint = armedHint(endRaw);
  if (grabbed !== null) {
    return ctx.done("拿上了 " + grabbed + " 但背不上" + why + "，" + tail + skippedPart + hint);
  }
  if (attempted === 0) return ctx.done(emptyText(survey, maxDist, startMax, hint));
  return ctx.done("试过 " + attempted + " 个能背的，一件也没弄到身上" + why + "，" + tail + skippedPart + hint);
}
