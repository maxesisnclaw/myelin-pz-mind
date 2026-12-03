/**
 * 提前备布 —— 由「预防」触发，不是由「有伤口」触发。
 *
 * ── 为什么非要一个「没有伤口也去备布」的技能 ────────────────────
 * make_bandage 的第一句话是「没有敞着的伤口，不用找布」——
 * 它是**自救链路**：伤口已经在那儿了，才去追布。
 * 可上一代真正的死因是：身上一处伤口都没有的时候，全屋一处布都没有；
 * 等到被抓出第一道口子，流血 + 没布可包，一条命在几分钟里走完。
 * 现场（本世代开局）就是这个形状：厨房里剁肉刀握在手上、冰箱冷冻层有食物，
 * 背包里只有一块用剩的抹布，客厅 2149,6092 的架子上摆着 3 张窗帘布
 * （Base.Sheet，rippable = RipSheets）—— 能撕成布条的好东西，
 * 而做这件事的窗口正好是「现在没伤、也没僵尸贴脸」的这几分钟。
 *
 * 所以本技能和 make_bandage 的分工钉死：
 *   · 触发条件：**本技能从不看 injuries**。没有伤口不是退出的理由，
 *     恰恰是它该动手的理由（文件里一行伤口判据都没有，别加回来）。
 *   · 目标：params.need（默认 4）条「敷料 / 布条」躺在背包里，够数就收工。
 *   · 拿什么、什么算布：只问 lib.loot.tierOf 与 lib.isDressingItem，
 *     本文件**不另写一份词表**（第 7 代就是两份词表打架，把抹布判成空气）。
 *
 * ── 三步走（次序就是性价比）──────────────────────────────────────
 *   一、清点：背包里已经有几条敷料/布条？到 params.need 就立刻 ctx.done
 *      「已经备够」，一步都不多走。
 *   二、就地撕：背包里本来就有的可撕布料（窗帘布 / 床单 / 抹布这类），
 *      不用走路、几乎无声，先撕——撕下来就是布条。
 *      判据只看引擎字段：item.rippable 或 item.rippableWorn 是
 *      "RipSheets" / "RipClothing"（true 也认）。
 *      身上穿着的（equipped）不动：脱衣服是另一件事，且脱了会掉防护，
 *      本技能只记一句「身上那件得先脱才能撕」，绝不擅自扒衣服。
 *   三、翻箱：params.radius（默认 8 格）内的容器里找 medical / fabric 档的货
 *      （窗帘布 Sheet、抹布、布条、绷带）。走过去 → transfer_item 到背包
 *      → **回读背包确认真的在手上**（lib.loot.carriedItem）。
 *      布条类的当场撕开；药片 / 消毒水这类「医用但不是布」的一律不拿，只记账。
 *
 * ── 撕布的两条硬规矩（第 22 代用命换来的，原样照搬）─────────────
 *   一、菜单索引会漂、0 号恒为空、系统项会插在前面。所以先用
 *      「永不匹配的 expectFn」探针只读扫 [1..probeMax]，逐个比对回执里的 fn；
 *      **只有 fn 完全等于 ISInventoryPaneContextMenu.OnNewCraft 才正式点它**。
 *      扫完都没扫到就记成「这件不能撕」，不是失败重试，更不许猜索引
 *      （猜索引的下场是把牛奶点成「装备」）。
 *   二、桥回 ok 只代表「意图被接了」。撕完必须回读背包：布条 / 敷料件数变多，
 *      或者那件布整体消失，才算撕成功；否则如实说「桥接了撕的动作，但背包没变」。
 *
 * ── 安全感：全程步行，僵尸 6 米收队 ─────────────────────────────
 *   · 所有移动一律 run:false。跑起来的噪音半径极大，会持续把整条街的僵尸
 *     吸过来；为了一张窗帘布不值得。
 *   · 最近僵尸 < 6 米（RETREAT_RANGE）立刻收队，并把这句如实写进收尾。
 *   · 每一步都 yield：主循环、翻箱循环每一圈开头先打一帧静默浮字，
 *     同一帧绝不可能转第二圈（保险丝，别再引入「同一帧空转」的路）。
 *
 * ── 收尾的口径（一个字都不许含糊）────────────────────────────────
 *   「现有 N 条布（从容器拿了 a 件、撕了 b 件）」
 *   a = 真的搬进背包并回读确认过的容器件数；
 *   b = 真的撕成功并回读验收过的件数；
 *   N = 现在背包里 isDressingItem 为真的件数（现成敷料 + 撕下来的布条）。
 *   还没撕的布料另外单独报一句，绝不并进 N 里冒充成品。
 */
export const SKILL_META = {
  name: "stock_dressings",
  description:
    "Preventive cloth stocking that never looks at injuries: count the dressings and strips already in the pack "
    + "(lib.loot.tierOf / lib.isDressingItem, no local word list) and stop at once saying 'already stocked' when "
    + "params.need (default 4) is met; otherwise tear rippable cloth already carried (item.rippable / rippableWorn "
    + "of RipSheets or RipClothing), then loot medical / fabric goods (sheets, dish cloths, rags, bandages) from "
    + "containers within params.radius (default 8 tiles) by walking up with run:false, transferring into the "
    + "inventory and re-reading the pack to prove each item landed. A tear only happens after a read-only menu "
    + "probe finds fn ISInventoryPaneContextMenu.OnNewCraft, and only counts when re-reading shows more strips. "
    + "It aborts as soon as a zombie is closer than 6 metres and always closes with "
    + "'currently N strips (took a items from containers, tore b items)'.",
  params: {
    need: "how many dressings / strips to keep in the pack (default 4); when already met it stops immediately",
    radius: "container search radius in tiles (default 8)",
    probeMax: "how many menu slots to probe read-only per item (floor 8, default 8)",
    confirmRounds: "rounds to wait for a transfer or a tear to land before re-reading (default 8)"
  }
};

/** 「撕开衣服」的菜单函数名稳定，索引每次都漂 —— 只认这个名字。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
/** 探针用的永不匹配值（桥会在执行前拒绝并回显真实 fn / label，只读、无副作用）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";
/** 现场实测索引会漂到 5 以后（皮带 path[5] 是子菜单头），所以至少扫满 8 格。 */
const PROBE_FLOOR = 8;

/** 步数封顶：探针 + 走路 + 搬运 + 回读等待，绝不无限。 */
const MAX_STEPS = 240;
/** 每遍循环（就地撕 / 翻箱）的轮数上限，撞上限宁可停下报账。 */
const MAX_ROUNDS = 20;
/** 一趟最多列几件候选（池子只是「先试哪几件」，不是清单）。 */
const POOL_CAP = 12;

/** 收队线（米）：最近僵尸进到这个距离就不走动、不撕布，先撤。 */
const RETREAT_RANGE = 6;

/** 目标条数的默认值与上下限。 */
const DEFAULT_NEED = 4;
const NEED_MIN = 1;
const NEED_MAX = 40;
/** 翻箱半径的默认值。 */
const DEFAULT_RADIUS = 8;
const RADIUS_MAX = 40;
/** 异步动作落地的轮数。 */
const DEFAULT_CONFIRM = 8;

/** 引擎的两种「可撕」写法。 */
const RIP_SHEETS = "RipSheets";
const RIP_CLOTHING = "RipClothing";

/** 布条类物品的名字特征（lib 取不到时的本地兜底，与 lib 同口径）。 */
const RAG_HINT =
  /ripped_?sheets|(^|[._\s])rags?([._\s]|$)|bandage|布条|碎布|绷带/i;

/* ── 小工具 ──────────────────────────────────────────────────── */

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOf(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  const alt = Number(fallback);
  return Number.isFinite(alt) ? alt : 0;
}

function clampInt(value, fallback, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const rounded = Math.round(number);
  if (rounded < low) return low;
  if (rounded > high) return high;
  return rounded;
}

function clampNum(value, fallback, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  if (number < low) return low;
  return number > high ? high : number;
}

function weightOf(item) {
  if (typeof lib.weightOf === "function") return Math.max(0, numOf(lib.weightOf(item), 0));
  return Math.max(0, numOf(item && item.weight, 0));
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "布");
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

function slotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "");
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

/* ── 判据：什么算布、什么能撕（一律问 lib，本文件不另抄词表）──── */

/** 这件东西能不能**现在**拿来包伤口（绷带 / 布条 / 抹布 / 撕下来的布条）。 */
function isDressing(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return RAG_HINT.test(textOf(item));
}

/** lib.loot 的类别档位（medical / fabric / …）；取不到就返回空串。 */
function lootTier(item) {
  if (!item) return "";
  const loot = lib.loot;
  if (loot && typeof loot.tierOf === "function") {
    const tier = loot.tierOf(item);
    if (tier === null || tier === undefined || tier === "") return "";
    return String(tier);
  }
  return "";
}

/**
 * 这件布的引擎可撕标记：返回 "RipSheets" / "RipClothing" / 空串。
 * 引擎写 rippable（物品档）或 rippableWorn（穿戴档），两种都认，true 也认。
 */
function rippableToken(item) {
  if (!item) return "";
  if (item.rippable === true) return RIP_CLOTHING;
  if (item.rippableWorn === true) return RIP_CLOTHING;
  const direct = String(item.rippable === undefined ? "" : item.rippable);
  if (direct === RIP_SHEETS || direct === RIP_CLOTHING) return direct;
  const worn = String(item.rippableWorn === undefined ? "" : item.rippableWorn);
  if (worn === RIP_SHEETS || worn === RIP_CLOTHING) return worn;
  return "";
}

/* ── 快照读取：背包 / 容器 / 僵尸 ─────────────────────────────── */

function carriedList(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function boxList(raw) {
  return listOf(((raw || {}).containers || {}).containers);
}

/** 背包里现成的敷料 / 布条件数 —— 收尾那个 N，唯一口径。 */
function dressingCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isDressing(item)) count += 1;
  }
  return count;
}

/** 背包里还没撕的布料件数（不并进 N，单独报）。 */
function looseFabricCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (item && item.equipped === true) continue;
    if (isDressing(item)) continue;
    if (lootTier(item) === "fabric") count += 1;
  }
  return count;
}

function itemById(raw, itemId) {
  const wanted = Number(itemId);
  if (!Number.isFinite(wanted) || wanted <= 0) return null;
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === wanted) return item;
  }
  return null;
}

function hasItemId(raw, itemId) {
  return itemById(raw, itemId) !== null;
}

function typeCount(items, fullType) {
  const wanted = String(fullType || "");
  if (wanted === "") return 0;
  let count = 0;
  for (const item of listOf(items)) {
    if (String((item && item.fullType) || "") === wanted) count += 1;
  }
  return count;
}

/** 配重的唯一小账：还剩多少公斤空位；读不到就是 null（不知道，别当满）。 */
function capacityLeft(raw) {
  const state = (raw || {}).state || {};
  const used = Number(state.inventoryWeight);
  const max = Number(state.maxWeight);
  if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
  return max - used;
}

/** 最近的僵尸（米）；一只都没有是 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 收队线：最近僵尸进 6 米就不走动、不撕布。 */
function threatNear(raw) {
  return nearestZombie(raw) < RETREAT_RANGE;
}

/* ── 候选去重键：永远返回非空串，不留「记不上」的缝 ───────────── */

function itemKeyOf(item) {
  if (!item) return "anon";
  const id = Number(item.id);
  if (Number.isFinite(id) && id > 0) return "id:" + id;
  const text = String(item.fullType || "") + "|" + String(item.name || "");
  return text === "|" ? "anon" : "ft:" + text;
}

function boxKeyOf(box, item) {
  const where =
    String((box && box.containerKey) || "") !== ""
      ? String(box.containerKey)
      : numOf(box && box.x, 0) + "," + numOf(box && box.y, 0) + "," + numOf(box && box.z, 0);
  return where + "|" + itemKeyOf(item);
}

/* ── 步数预算 / 静默等待 ──────────────────────────────────────── */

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

/**
 * 静默推进若干回合，直到 condition() 为真。只打空浮字、绝不碰身体
 * （搬运 / 撕布这类异步动作进行中，任何下发身体的意图都会把它顶掉）。
 */
function* settle(ctx, rounds, condition) {
  const total = Math.max(1, Math.round(numOf(rounds, 1)));
  if (typeof lib.waitUntil === "function") {
    return yield* lib.waitUntil(ctx, condition, total);
  }
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition()) return true;
    yield ctx.emit("", "act");
  }
  return typeof condition === "function" ? Boolean(condition()) : false;
}

/* ── 菜单：探针只读扫描 + 只点 fn 完全匹配的那一项 ────────────── */

function probeToken() {
  if (typeof lib.menuProbeMismatch === "string" && lib.menuProbeMismatch !== "") {
    return lib.menuProbeMismatch;
  }
  return PROBE_FALLBACK;
}

function itemTarget(itemId) {
  if (typeof lib.menuItemTarget === "function") return lib.menuItemTarget(itemId);
  return { kind: "item", itemId: itemId };
}

/** 把一次 interact_invoke 的回执压成可判断的形状（lib.menuReadProbe 优先）。 */
function readProbe(result) {
  if (typeof lib.menuReadProbe === "function") {
    const info = lib.menuReadProbe(result);
    if (info && typeof info === "object") {
      return {
        fn: String(info.fn || ""),
        label: String(info.label || ""),
        empty: info.empty === true,
        submenu: info.submenu === true,
        resolved: info.resolved === true
      };
    }
  }
  const data = (result && result.data) || {};
  const text =
    String((result && result.error) || "")
    + " " + String(data.message || "")
    + " " + String(data.fn || "")
    + " " + String(data.label || "");
  const hay = text.toLowerCase();
  return {
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    empty: hay.indexOf("no option at path") >= 0,
    submenu: hay.indexOf("submenu header") >= 0,
    resolved: hay.indexOf("no option") < 0 && hay.indexOf("submenu header") < 0 && text.trim() !== ""
  };
}

function sameFn(left, right) {
  return String(left || "").toLowerCase() === String(right || "").toLowerCase();
}

function describeCallError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  return text !== "" ? text : "桥拒了这一项";
}

/**
 * 只读扫描 [1..probeMax]，返回函数名**完全等于** wanted 的那一项的真实索引。
 * 每格都是探针（永不匹配的 expectFn），桥在执行前就拒绝并回显真实 fn / label，
 * 所以这一步绝不会有副作用；每一圈都是一次 yield，不可能在一帧里转完。
 */
function* findMenuIndex(ctx, target, budget, options) {
  const limit = Math.max(PROBE_FLOOR, Math.round(numOf(options && options.probeMax, PROBE_FLOOR)));
  for (let index = 1; index <= limit; index += 1) {
    if (!budget.take()) return null;
    const probe = yield ctx.call("interact_invoke", {
      target: target,
      path: [index],
      expectFn: probeToken()
    });
    const info = readProbe(probe);
    if (!info || info.empty) continue;
    if (info.submenu) continue;
    if (!info.resolved) continue;
    if (!sameFn(info.fn, TEAR_FN)) continue;
    return { index: index, fn: info.fn, label: info.label };
  }
  return null;
}

/* ── 撕布：动手前留底，动手后回读验收 ─────────────────────────── */

/**
 * 撕一件布，并回读验收。
 * 返回 { ok, gained, noOption, reason }。
 *   · noOption === true 表示「菜单里根本没扫到 OnNewCraft」——
 *     调用方必须记成「这件不能撕」，不是失败重试。
 *   · 验收口径：背包里布条 / 敷料件数变多，或者那件布整体消失。
 */
function* tearOne(ctx, item, options, budget) {
  const itemId = Number(item && item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, gained: 0, reason: "这件布没有可用 id，撕不了" };
  }
  const baseline = ctx.raw() || {};
  const before = {
    id: itemId,
    strips: dressingCount(baseline)
  };
  const target = itemTarget(itemId);

  const found = yield* findMenuIndex(ctx, target, budget, options);
  if (!found) {
    return {
      ok: false,
      gained: 0,
      noOption: true,
      reason: "菜单 [1.." + Math.max(PROBE_FLOOR, Math.round(numOf(options && options.probeMax, PROBE_FLOOR)))
        + "] 里没有「撕开衣服」，这件不能撕"
    };
  }

  if (!budget.take()) return { ok: false, gained: 0, reason: "步数用完了" };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: [found.index],
    expectFn: found.fn
  });
  if (!result || result.ok !== true) {
    return { ok: false, gained: 0, reason: "点「撕开衣服」被桥拒了：" + describeCallError(result) };
  }

  let outcome = { ok: false, gained: 0 };
  const rounds = Math.max(12, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
  yield* settle(ctx, rounds, function () {
    const rawNow = ctx.raw() || {};
    const gained = Math.max(0, dressingCount(rawNow) - before.strips);
    const gone = !hasItemId(rawNow, before.id);
    if (gained > 0 || gone) {
      outcome = { ok: true, gained: gained > 0 ? gained : 1 };
      return true;
    }
    return false;
  });
  if (outcome.ok === true) return { ok: true, gained: outcome.gained, reason: "" };
  return {
    ok: false,
    gained: 0,
    reason: "桥接了撕的动作，但回读背包没多出布条、那块布也还在"
  };
}

/* ── 背包里本来就有的可撕布料（就地撕，不用走路）──────────────── */

/**
 * 下一件该撕的：非穿着、带引擎可撕标记、且不是现成敷料（现成敷料直接用，不撕）。
 * 已经试过的键一律跳过。
 */
function nextTearCandidate(raw, tried) {
  let pick = null;
  for (const item of carriedList(raw)) {
    if (!item) continue;
    if (item.equipped === true) continue;
    if (isDressing(item)) continue;
    if (rippableToken(item) === "") continue;
    const key = itemKeyOf(item);
    if (tried && tried.has(key)) continue;
    // 先撕「物品档」的布（rippable），穿戴档的排后面。
    const rank = String(item.rippable || "") !== "" ? 0 : 1;
    if (pick === null || rank < pick.rank) pick = { item: item, key: key, rank: rank };
    if (rank === 0) break;
  }
  return pick;
}

/* ── 容器货物：一律问 lib.loot.tierOf，本文件不另抄词表 ───────── */

/**
 * 半径内值得为它走一趟的布：能直接包伤口的敷料（排最前），以及布料档。
 * 药片 / 消毒水这类「医用但不是布」的不拿，只计个数，收尾如实说跳过几件。
 */
function clothPool(raw, radius) {
  const rows = [];
  const skipped = { medicalNotCloth: 0 };
  for (const box of boxList(raw)) {
    if (!box) continue;
    if (box.explored === false) continue;
    const distance = numOf(box.distance, Infinity);
    if (distance > radius) continue;
    for (const item of listOf(box.items)) {
      if (!item) continue;
      if (item.equipped === true) continue;
      const base = {
        box: box,
        item: item,
        weight: weightOf(item),
        distance: distance,
        key: boxKeyOf(box, item)
      };
      if (isDressing(item)) {
        rows.push(Object.assign({ kind: "dressing" }, base));
        continue;
      }
      const tier = lootTier(item);
      if (tier === "fabric") {
        rows.push(Object.assign({ kind: "fabric" }, base));
        continue;
      }
      if (tier === "medical") skipped.medicalNotCloth += 1;
    }
  }
  rows.sort(function (left, right) {
    if (left.kind !== right.kind) return left.kind === "dressing" ? -1 : 1;
    return left.distance - right.distance;
  });
  return { rows: rows.slice(0, POOL_CAP), skipped: skipped };
}

/** 搬运回读：这件东西是不是真的躺在背包里了（异步落地，必须回读）。 */
function landedInPack(raw, plan) {
  const loot = lib.loot;
  if (loot && typeof loot.carriedItem === "function" && Number(plan.id) > 0) {
    if (loot.carriedItem(raw, plan.id) === true) return true;
  }
  if (hasItemId(raw, plan.id)) return true;
  return typeCount(carriedList(raw), plan.fullType) > plan.before;
}

/**
 * 走到容器旁边。全程步行（run: false）—— 跑起来的噪音半径极大，
 * 为了一张窗帘布把整条街的僵尸招来是笔亏本生意。
 * 万一桥不认 run 这个参数，去掉再走一次（不传就是默认步行，同样不会奔跑）。
 */
function* approachBox(ctx, entry, budget) {
  const box = (entry && entry.box) || {};
  const spot = { x: Number(box.x), y: Number(box.y), z: Number(box.z) };
  if (!budget.take()) return { ok: false, reason: "步数用完了" };

  let result = yield ctx.call("nav_approach", {
    x: spot.x,
    y: spot.y,
    z: spot.z,
    run: false
  });
  if (result && result.ok === true) return { ok: true };

  const text = describeCallError(result).toLowerCase();
  if (/run|param|unknown|unsupported|invalid|不支持|未知|多余/.test(text)) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    result = yield ctx.call("nav_approach", { x: spot.x, y: spot.y, z: spot.z });
    if (result && result.ok === true) return { ok: true };
  }
  return { ok: false, reason: "走不到那个容器旁边（" + describeCallError(result) + "）" };
}

/** 从容器里取一件布进背包：先走过去，再搬，搬完回读确认真的在手上。 */
function* takeFromBox(ctx, entry, options, budget) {
  const itemId = Number(entry.item && entry.item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, reason: "这个容器里那件布没有可用 id" };
  }
  const path = yield* approachBox(ctx, entry, budget);
  if (!path.ok) return path;

  const plan = {
    id: itemId,
    fullType: String((entry.item && entry.item.fullType) || ""),
    before: typeCount(carriedList(ctx.raw() || {}), entry.item && entry.item.fullType)
  };
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    yield ctx.call("transfer_item", {
      itemId: itemId,
      from: entry.box.containerKey,
      to: "inventory"
    });
    const landed = yield* settle(ctx, options.confirmRounds, function () {
      return landedInPack(ctx.raw() || {}, plan);
    });
    if (landed === true) return { ok: true };
  }
  return { ok: false, reason: "催了两次也没进背包" };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const asked = params || {};
  const options = {
    need: clampInt(asked.need, DEFAULT_NEED, NEED_MIN, NEED_MAX),
    radius: clampNum(asked.radius, DEFAULT_RADIUS, 1, RADIUS_MAX),
    probeMax: Math.max(PROBE_FLOOR, Math.round(numOf(asked.probeMax, PROBE_FLOOR))),
    confirmRounds: Math.max(2, Math.round(numOf(asked.confirmRounds, DEFAULT_CONFIRM)))
  };

  const budget = makeBudget();
  const notes = [];
  const triedTear = new Set();
  let tornCount = 0;
  let tornStrips = 0;
  let boxTaken = 0;
  let boxDressings = 0;
  let boxFabric = 0;
  let boxFails = 0;
  let skippedMedical = 0;
  let retreatNote = "";
  let fullNote = "";

  const stock = function () {
    return dressingCount(ctx.raw() || {});
  };
  const needLeft = function () {
    return Math.max(0, options.need - stock());
  };

  // 一、清点：够了就一步都不走 —— 这是本技能唯一的提前收工理由。
  //     注意：这里**不看 injuries**，没伤口从来不是退出的理由。
  const startRaw = ctx.raw() || {};
  const startStock = stock();
  if (startStock >= options.need) {
    return ctx.done(
      "已经备够：背包里有 " + startStock + " 条布（目标是 " + options.need + " 条），不用再找"
    );
  }
  yield ctx.emit(
    "先备布：现有 " + startStock + " 条，目标 " + options.need + " 条（跟伤口无关）",
    "act"
  );

  // 二、就地撕：背包里本来就有的可撕布料，不用走路、几乎无声。
  let roundsA = 0;
  while (needLeft() > 0) {
    // 保险丝：每圈开头先让出一帧，同一帧绝不转第二圈。
    yield ctx.emit("", "act");
    roundsA += 1;
    if (roundsA > MAX_ROUNDS) {
      notes.push("就地撕布轮数撞到上限 " + MAX_ROUNDS + "，先收工");
      break;
    }
    if (budget.left() <= 0) break;

    const nowRaw = ctx.raw() || {};
    if (threatNear(nowRaw)) {
      const metres = tileText(nearestZombie(nowRaw));
      retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），收队";
      yield ctx.emit("僵尸 " + metres + " 米，先不撕布", "warn");
      break;
    }

    const pick = nextTearCandidate(nowRaw, triedTear);
    if (!pick) break;
    triedTear.add(pick.key);

    const torn = yield* tearOne(ctx, pick.item, options, budget);
    if (torn.ok === true) {
      tornCount += 1;
      tornStrips += torn.gained;
      yield ctx.emit("撕成布条 " + nameOf(pick.item), "gain");
      continue;
    }
    notes.push("包里的 " + nameOf(pick.item) + "：" + torn.reason);
    yield ctx.emit("撕不开 " + nameOf(pick.item), "warn");
  }

  // 三、翻箱：半径内找医疗 / 布料档的货，走过去 → 搬进包 → 回读确认 → 能撕就撕。
  if (needLeft() > 0 && budget.left() > 0) {
    const poolInfo = clothPool(ctx.raw() || {}, options.radius);
    const pool = poolInfo.rows;
    skippedMedical += poolInfo.skipped.medicalNotCloth;
    if (pool.length === 0) {
      notes.push(
        tileText(options.radius) + " 格内没有放着绷带 / 布条 / 抹布 / 窗帘布的容器"
      );
    }

    const boxTried = new Set();
    let roundsB = 0;
    for (const entry of pool) {
      if (needLeft() <= 0) break;
      // 保险丝：每圈开头先让出一帧。
      yield ctx.emit("", "act");
      roundsB += 1;
      if (roundsB > MAX_ROUNDS) {
        notes.push("翻箱轮数撞到上限 " + MAX_ROUNDS + "，先收工");
        break;
      }
      if (budget.left() <= 0) break;
      if (boxTried.has(entry.key)) continue;
      boxTried.add(entry.key);

      const name = nameOf(entry.item);
      const nowRaw = ctx.raw() || {};
      if (threatNear(nowRaw)) {
        const metres = tileText(nearestZombie(nowRaw));
        retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），翻箱收队";
        yield ctx.emit("僵尸 " + metres + " 米，先不翻箱", "warn");
        break;
      }
      const left = capacityLeft(nowRaw);
      if (left !== null && left < entry.weight - 1e-6) {
        fullNote = "背包只剩 " + tileText(left) + " 公斤空位，塞不下 " + name;
        notes.push(fullNote);
        continue;
      }

      const taken = yield* takeFromBox(ctx, entry, options, budget);
      if (!taken || taken.ok !== true) {
        boxFails += 1;
        notes.push("没拿进包 " + name + "（" + String((taken && taken.reason) || "未知") + "）");
        yield ctx.emit("没拿进包 " + name, "warn");
        continue;
      }
      boxTaken += 1;
      if (entry.kind === "dressing") boxDressings += 1;
      else boxFabric += 1;
      yield ctx.emit("从容器拿到 " + name, "gain");

      // 布条类的当场撕开；现成敷料直接用，不撕。
      if (needLeft() <= 0) continue;
      const inHand = itemById(ctx.raw() || {}, entry.item.id);
      if (!inHand) {
        notes.push("拿到手的 " + name + " 又不见了");
        continue;
      }
      if (isDressing(inHand)) continue;
      if (rippableToken(inHand) === "") {
        notes.push(name + " 拿在手上，但引擎没标可撕（没有 rippable / rippableWorn）");
        continue;
      }
      if (threatNear(ctx.raw() || {})) {
        const metres = tileText(nearestZombie(ctx.raw() || {}));
        retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），收队";
        yield ctx.emit("僵尸 " + metres + " 米，先不撕 " + name, "warn");
        break;
      }
      const torn = yield* tearOne(ctx, inHand, options, budget);
      if (torn.ok === true) {
        tornCount += 1;
        tornStrips += torn.gained;
        yield ctx.emit("撕成布条 " + name, "gain");
        continue;
      }
      notes.push(name + "：" + torn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
    }
  }

  // 四、收尾：口径一个字都不许含糊。
  const endRaw = ctx.raw() || {};
  const total = dressingCount(endRaw);
  const loose = looseFabricCount(endRaw);
  const wornRippable = (function () {
    let count = 0;
    for (const item of carriedList(endRaw)) {
      if (!item) continue;
      if (item.equipped !== true) continue;
      if (item.rippableWorn === undefined) continue;
      if (rippableToken(item) === "") continue;
      count += 1;
    }
    return count;
  })();

  const bits = [];
  bits.push(
    "现有 " + total + " 条布（从容器拿了 " + boxTaken + " 件、撕了 " + tornCount + " 件）"
  );
  bits.push(total >= options.need ? "已经备够 " + options.need + " 条的目标" : "还差 " + (options.need - total) + " 条");
  if (boxTaken > 0) bits.push("容器那 " + boxTaken + " 件里，现成敷料 " + boxDressings + "、布料 " + boxFabric);
  if (tornStrips > 0) bits.push("撕出来的布条按回读记 " + tornStrips + " 条");
  if (loose > 0) bits.push("另有 " + loose + " 件布料还没撕（引擎没标可撕或撕菜单没探到）");
  if (wornRippable > 0) bits.push("身上还穿着 " + wornRippable + " 件可撕衣物，得先脱才能撕，本趟没动");
  if (skippedMedical > 0) bits.push("容器里另有 " + skippedMedical + " 件医用物资不是布（药片 / 消毒水），没占负重");
  if (boxFails > 0) bits.push("搬运失败 " + boxFails + " 次");
  if (fullNote !== "") bits.push(fullNote);
  if (retreatNote !== "") bits.push("全程步行（run:false），" + retreatNote);
  if (notes.length > 0) bits.push("过程：" + notes.join("；"));
  if (budget.left() <= 0) bits.push("步数用完了，先停在这里");

  return ctx.done(bits.join("；"));
}
