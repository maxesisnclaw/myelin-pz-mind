/**
 * skills/fridge_grab.js —— 最小的一件事：走到「真的装着能吃能喝的东西」的最近容器旁，
 * 把能吃能喝的搬进背包。
 *
 * ── 为什么单独写这么小的一条 ──────────────────────────────────
 * 空手开局站在 livingroom (2153, 6090)，4 米外的冰箱里有火腿、培根、肉饼、
 * 牛奶、桃子，背包上限只有 8 公斤。这时候需要的不是「搜完整栋楼」这种长链路
 * （scavenge_run 一条链要走门、进屋、翻柜子、离屋、再找楼，任何一环被拒整趟就废），
 * 而是一条只有两步的直线：走过去 → 搬东西 → 报数。
 *
 * ── 唯一的硬规矩：桥真的不接指令 ≠ 箱子是空的 ─────────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored = true、7 件货，
 * 而 control.armed = false、paused = true、frame = 0，nav_approach 连回 intent_lost。
 * 旧逻辑把「走不过去」写进 badBoxes，整栋楼立刻变成「空楼」——
 * 可桥根本没接管，身体一步都没动过，这个结论是凭空捏出来的。
 *
 * ── 这一版修的账：armed = false 被当成「桥没接管」 ──────────────
 * 同一帧的现场铁证：control.armed = false、intent = null、paused = false、
 * lastRelease.reason = "dead"，而 transfer_item 回 ok:true accepted:true ——
 * 牛奶 / 干酪 / 烤肠 / 塔克饼四件**真的**落进了背包。
 * 旧判据里那句「control.armed === false → 桥没接管」于是让本技能在搬运
 * 全部成功的情况下提前收队，观众看到的是「吃的就在眼前，人却站着不动」。
 *
 * armed 只说明「cerebellum 此刻有没有抓着方向盘」，不是「桥不接指令」的证据：
 * 手动接管、意图刚被释放（nav_arrived / dead）、反射层短暂放权，都会让 armed 变 false，
 * 而 nav_approach / transfer_item 这类一次性原子操作照样被接受、照样落地。
 *
 * 所以判据**一个字都不自己抄**，全部走 lib.bridge 的唯一出口：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * 命中「桥真的不接指令」才立刻 ctx.done，**不重试、不换箱子、不记成空的**；
 * 其余一切（够不到、搬不动、armed=false）都是普通失败，说清楚是哪件。
 * 旧的 LOST_WORDS 里那个 /armed/ 关键字也一起删了：普通错误的原文里出现 armed
 * 字样就会被误判成桥拒绝，把「手被占住」这种失败洗成桥没接管。
 *
 * 为什么不许重试桥拒绝：桥没接管时，重试一百次也还是同一个 intent_lost，
 * 只会把量子耗在等待里，还容易让前台以为「这箱子真没东西」。
 *
 * ── 上一版修的账：选箱只按距离，走到了装满杂志的书架 ──────────
 * 现场铁证：livingroom 里 5 个容器 ——
 *   书架 obj:2154,6086,0:2:0 距离 3.61（4 件：杂志、漫画、胶卷、录像带），
 *   冰箱 obj:2156,6089,0:2:0 距离 4（7 件：培根、肉饼、桃子、橘子酱、火腿、牛奶、巧克力奶），
 *   冷冻室 obj:2156,6089,0:2:1 距离 4（0 件），
 *   书架 obj:2149,6092,0:2:0 距离 4.24（图纸、针、两件衬衫、线），
 *   书架 obj:2155,6086,0:2:0 距离 4.24（录像带）。
 * 旧判据只挑「itemCount > 0 且距离最小」，于是径直走向 3.61 米外那个书架，
 * 搬 0 件，把「能吃的在冰箱里」这件事整个错过 —— 距离最近的箱子往往只是个书架。
 *
 * 现在的选箱判据（顺序钉死）：
 *   ① 候选 = 箱里**至少有一件这一趟愿意搬、且现在装得下**的东西
 *      （逐件复用本文件的 takeTier() + fits()，不另立一套判据）；
 *   ② 候选里按距离最小挑，距离相同按 containerKey 稳定排序；
 *   ③ items 数组是空的但 itemCount > 0（清单还没下放，比如没展开的冰箱）：
 *      保守地仍当候选，但排在「已确认有货」的候选之后 —— 宁可白跑，不漏冰箱；
 *   ④ 全扫一遍一个候选都没有：一个动作都不发，把视野里每个容器的名字和件数报出来，
 *      让观众看清那是「都是书和杂物」，不是「箱子是空的」。
 *
 * ── 这一版修的账：612 卡的肉饼和 160 卡的培根被整趟留在冰箱里 ──
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 里 7 件，Base.Bacon（160 卡）与
 * Base.MeatPatty（612 卡）都标着 dangerousUncooked = true、
 * rotten / burnt / poison / tainted 全 false —— 生吃危险，煮熟就是正经饭。
 * 旧判据只认 isEdibleFood / isDrinkItem，于是这两件生肉被整趟丢掉。
 *
 * 现在搬货分两档，档位钉死、绝不混：
 *   第一档 TAKE_COOKED：isEdibleFood（熟食）或 isDrinkItem（饮料，牛奶巧克力奶），优先搬；
 *   第二档 TAKE_RAW    ：isRawCookableFood（生但能煮）—— 只在还有负重余量
 *                        （fits() 说装得下）时才搬，且每件浮字明确写「生的，得先煮」。
 * 第二档永远排在第一档后面：每轮都先在第一档里找，第一档挑不出东西才轮到第二档，
 * 所以一箱生肉绝不会挤掉一盒牛奶。
 *
 * 顺带把默认件数上限从 6 提到 8：现场那台冰箱正好 7 件（5 件熟食 + 2 件生肉），
 * 上限 6 会把排在最后一名的 612 卡肉饼直接截掉 —— 正是这次要救的东西。
 * 真正的安全线是负重，由 fits() 的硬线把关，条数上限只是防着箱子太大一趟搬空。
 *
 * **「生肉不算能吃」这条全局口径一个字都没改**：isEdibleFood 对生肉继续判 false，
 * 本文件也不自己复述任何安全性判断 —— 两档全部来自 lib/value 的同一个出口，
 * 生肉只是被允许「背回来」，不是被允许「直接吃」。
 *
 * ── 别的都不做 ────────────────────────────────────────────────
 * 不换装（wear_item）、不撕衣服、不开战（combat_stance）、不开门、不翻窗，
 * 一共只可能下发两种意图：nav_approach 和 transfer_item。
 *
 * ── 判据全部借 lib，不在这里重抄 ──────────────────────────────
 *   · 是不是熟食：lib/value 的 isFoodItem / isEdibleFood（生肉、腐烂、下毒一律不算）；
 *   · 是不是能喝的：lib/value 的 isDrinkItem（纯液体、amount > 0、非毒液），
 *     漂白剂 / 染发剂这种 poisonous 液体永远不算；
 *   · 是不是「生但能煮」：lib/value 的 isRawCookableFood（只此一份判据）；
 *   · 重量：lib/value 的 weightOf + lib/loot 的 fitsNow；
 *   · 桥接不接指令：lib/bridge 的 bridgeDown / isBridgeRefusal / refusalText / armedHint；
 *   · 搬运落地：lib/loot 的 carriedItem（transfer_item 是异步落地的，
 *     立刻回读永远是 false，这条账 loot_matching / sweep_area / scavenge_run 都记过）。
 */

export const SKILL_META = {
  name: "fridge_grab",
  description:
    "The smallest possible job: pick the nearest container in view that actually holds something " +
    "worth carrying that still fits, then move it into the main inventory, in two strict tiers. " +
    "Tier 1 (taken first): items with a food field that pass isSafeFood, plus fluid containers with " +
    "amount > 0 that are not poisonous or tainted (so milk and chocolate milk count, bleach does not). " +
    "Tier 2 (only after tier 1 is exhausted, and only while fits() still says there is room): raw but " +
    "cookable food — items with a food field, dangerousUncooked === true, and rotten / burnt / poison / " +
    "tainted all false, i.e. dangerous to eat raw but a proper meal once cooked; each of those emits " +
    "'生的，得先煮' so it can never be mistaken for tier 1. Both tiers come from lib/value alone " +
    "(isEdibleFood / isDrinkItem / isRawCookableFood); isEdibleFood still returns false for raw meat, " +
    "so 'raw is not edible' is unchanged — the run only agrees to carry it home. A container qualifies " +
    "only if at least one such item fits right now; among the qualifying ones the lowest distance wins, " +
    "ties broken by containerKey. A container whose items list is empty but whose itemCount is > 0 " +
    "(list not sent down yet, e.g. an unopened fridge) is still kept as a candidate, but ranked after " +
    "every confirmed-good one. If no container qualifies at all, nothing is issued and the run reports " +
    "every container's name and item count, so a shelf full of magazines is visibly 'books and junk', " +
    "not 'empty'. At most 8 items (by default), and it stops when the hard carry limit is reached. " +
    "Nothing else is touched: no changing clothes, no ripping, no fighting, no doors, no windows — only " +
    "nav_approach and transfer_item are ever issued. Every pick-up emits '拿到 X', and the run ends with " +
    "'拿到 N 件食物/水' plus a separate count of raw-but-cookable items. Whether the bridge still takes " +
    "orders is decided only by lib/bridge: it stops at once only when the game is paused " +
    "(control.paused = true) or the error text itself says intent_lost / 'intent rejected' — no retry, " +
    "no other container, and the box is never recorded as empty. control.armed = false is explicitly " +
    "NOT a stop condition (intents were accepted and items landed while it was false), it only prints " +
    "one hint line.",
  params: {
    maxTakes: "hard cap on how many items are moved in one run (default 8)"
  }
};

/** 已经贴着箱子了就不过去（和 scavenge_run 用同一个伸手距离）。 */
const REACH = 1.6;
/**
 * 默认最多搬几件。8 而不是 6：现场冰箱正好 7 件（5 熟食 + 2 生肉），
 * 上限 6 会把排在最后的 612 卡肉饼截掉。负重才是真安全线，由 fits() 把关。
 */
const DEFAULT_MAX_TAKES = 8;
/** 等搬运落地最多几回合（只打浮字，不碰身体）。 */
const CONFIRM_ROUNDS = 6;

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常搬。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常搬";

/** 候选的档位：0 = 已确认有愿意搬且装得下的货，1 = 清单没下放（保守当候选，排在后面）。 */
const RANK_CONFIRMED = 0;
const RANK_UNEXPANDED = 1;

/**
 * 搬货的两档。数字就是取货顺序，第一档永远先被扫到。
 * RAW 这一档只是「背回去」，不是「能吃」—— 见 lib/value 的 isRawCookableFood。
 */
const TAKE_COOKED = 0; // 熟食 + 饮料
const TAKE_RAW = 1; // 生但能煮
const TIER_NONE = -1;

/** 第二档的浮字：必须写清「生的，得先煮」，绝不让它看起来像第一档。 */
const RAW_TAG = "生的，得先煮";

/** 容器 type → 中文名。认不出来的照抄 type，再不行用 key。 */
const BOX_TYPE_LABEL = {
  fridge: "冰箱",
  freezer: "冷冻室",
  shelves: "书架",
  shelf: "书架",
  counter: "台面",
  table: "桌子",
  desk: "书桌",
  wardrobe: "衣柜",
  dresser: "梳妆台",
  nightstand: "床头柜",
  crate: "木箱",
  crate_small: "木箱",
  microwave: "微波炉",
  oven: "烤箱",
  stove: "炉子",
  bin: "垃圾桶",
  dumpster: "垃圾箱",
  locker: "储物柜",
  crate_medical: "医疗箱"
};

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** lib.value 的唯一入口：食物 / 饮料 / 生但能煮 / 毒液的判据都在那边，调用时取（加载顺序会踩空）。 */
function valueOf() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.loot 的唯一入口：freshness 与搬运落地判据在那边。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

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
 * armed === false 明确不算 —— 现场它和「四件食物真的搬进背包」同时存在过。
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

/** 第一档：熟食或饮料（生肉 / 腐烂 / 发焦 / 有毒都不算，空瓶子也不算）。 */
function cookedOrDrink(item) {
  const value = valueOf();
  if (value && typeof value.isFoodItem === "function") {
    if (value.isFoodItem(item)) {
      if (typeof value.isEdibleFood === "function") return value.isEdibleFood(item);
      return typeof lib.isSafeFood === "function" ? lib.isSafeFood(item) : false;
    }
  } else if (item && item.food) {
    return typeof lib.isSafeFood === "function" ? lib.isSafeFood(item) : false;
  }
  if (value && typeof value.isDrinkItem === "function") return value.isDrinkItem(item);
  // 后备：lib/value 还没就绪时，退到 lib/loot 同名判据，最后才用 lib/fluidOf 自己拼。
  const loot = lootOf();
  if (loot && typeof loot.isDrinkableFluid === "function" && item && !item.food) {
    return loot.isDrinkableFluid(item);
  }
  if (!item || item.food) return false;
  if (typeof lib.fluidOf === "function" ? lib.fluidOf(item) <= 0 : true) return false;
  const fluid = item.fluid;
  return !(fluid && (fluid.poisonous === true || fluid.tainted === true));
}

/**
 * 第二档：生但能煮。判据只此一份，在 lib/value 的 isRawCookableFood ——
 * 本文件不重抄任何安全性字段，免得两处口径打架。
 * lib/value 还没就绪时保守返回 false：宁可这一趟不背生肉，也不许把腐烂 / 下毒的当生肉背回去。
 */
function rawCookable(item) {
  const value = valueOf();
  if (!value || typeof value.isRawCookableFood !== "function") return false;
  return value.isRawCookableFood(item) === true;
}

/**
 * 这件东西归哪一档：TAKE_COOKED（先搬）> TAKE_RAW（有余量才搬）> TIER_NONE（不碰）。
 * 第一档先判且判成功就立刻返回，所以两档绝不重叠 —— 生肉永远进不了第一档。
 */
function takeTier(item) {
  if (!item) return TIER_NONE;
  if (cookedOrDrink(item)) return TAKE_COOKED;
  if (rawCookable(item)) return TAKE_RAW;
  return TIER_NONE;
}

function weightOf(item) {
  return typeof lib.weightOf === "function" ? lib.weightOf(item) : num(item && item.weight, 0);
}

/**
 * 现在装不装得下：判据交给 lib/loot 的 fitsNow（硬线是真实 maxWeight），
 * 取不到就只比硬线 —— 这里不许自己另立一套重量规则。
 * 第二档只有 fits() 说装得下才搬，所以生肉永远挤不掉第一档的东西。
 */
function fits(item, carried, maxWeight) {
  const weight = weightOf(item);
  const loot = lootOf();
  if (loot && typeof loot.fitsNow === "function") {
    return loot.fitsNow({ weight: weight, tier: "food" }, carried, maxWeight, maxWeight);
  }
  return carried + weight <= maxWeight + 1e-6;
}

/** 这件东西是不是真的躺在主背包里了。 */
function carriedItem(raw, id) {
  const loot = lootOf();
  if (loot && typeof loot.carriedItem === "function") return loot.carriedItem(raw, id);
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 一个箱子里的货物列表（永远是数组，别相信 items 一定是数组）。 */
function boxItems(box) {
  return lib.asList(box && box.items);
}

/**
 * 这个箱子里有没有「这一趟愿意搬、且现在装得下」的东西。
 * 逐件复用本文件的 takeTier() 与 fits()：判据只有一份，选箱和搬货走同一套。
 * 第二档也算数 —— 否则只剩生肉的冰箱会被当成「里面没东西」，整趟不出发。
 */
function holdsWanted(box, carried, maxWeight) {
  for (const item of boxItems(box)) {
    if (!item) continue;
    if (takeTier(item) === TIER_NONE) continue;
    if (!fits(item, carried, maxWeight)) continue;
    return true;
  }
  return false;
}

/**
 * 候选排序：先按档位（已确认有货 → 清单没下放），再按距离最小，
 * 最后按 containerKey 字典序 —— 保证同一帧里每次选出来的都是同一个箱子。
 */
function compareBoxes(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.distance !== b.distance) return a.distance < b.distance ? -1 : 1;
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return 0;
}

/**
 * 选箱子：只挑「真的装着愿意搬的东西」的容器里最近的那个。
 * 距离最近但只有杂志、胶卷、录像带的书架不再入选 —— 这正是上一版修的账。
 * 清单还没下放（items 空、itemCount > 0）的容器保守留在候选里，但排在确认过的后面。
 */
function nearestBox(raw, carried, maxWeight) {
  const candidates = [];
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    if (num(box.itemCount, 0) <= 0) continue; // 空的（冷冻室 0 件）连候选都不是
    const items = boxItems(box);
    let rank;
    if (items.length === 0) {
      // 数据没下放：不知道里面是什么，宁可白跑一趟也不漏掉冰箱。
      rank = RANK_UNEXPANDED;
    } else if (holdsWanted(box, carried, maxWeight)) {
      rank = RANK_CONFIRMED;
    } else {
      continue; // 只有书、衣服、杂物：走过去也是白跑
    }
    const distance = Number(box.distance);
    candidates.push({
      box: box,
      rank: rank,
      distance: Number.isFinite(distance) ? distance : Infinity,
      key: String(box.containerKey || "")
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort(compareBoxes);
  return candidates[0].box;
}

/** 按 containerKey 取最新一帧里的这个容器（可能已经不在视野里了）。 */
function liveBox(raw, key) {
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (box && String(box.containerKey) === String(key)) return box;
  }
  return null;
}

/** 箱子的名字：优先中文 type（冰箱 / 书架），没有就用 key 末段。 */
function boxLabel(box) {
  const type = String((box && box.type) || "");
  if (type !== "" && BOX_TYPE_LABEL[type]) return BOX_TYPE_LABEL[type];
  if (type !== "") return type;
  return String((box && box.containerKey) || "容器");
}

/**
 * 一个候选都没有时的实况：把视野里每个容器的名字和件数都报出来。
 * 让观众亲眼看到那是「书架 4 件、书架 5 件」这类书和杂物，而不是箱子是空的。
 */
function containerCensus(raw) {
  const parts = [];
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const count = num(box.itemCount, 0);
    parts.push(boxLabel(box) + " " + count + " 件");
    if (parts.length >= 12) break;
  }
  return parts.join("、");
}

/** 打浮字推进回合，不碰身体（lib/wait 的唯一用途）。 */
function* waitFor(ctx, condition, rounds) {
  if (typeof lib.waitUntil === "function") {
    const got = yield* lib.waitUntil(ctx, condition, rounds);
    return got === true;
  }
  for (let round = 0; round < Math.max(1, rounds); round += 1) {
    if (condition()) return true;
    yield ctx.emit("", "act");
  }
  return Boolean(condition());
}

export function* run(params, ctx) {
  const options = params || {};
  const maxTakes = Math.max(1, Math.round(num(options.maxTakes, DEFAULT_MAX_TAKES)));

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const maxWeight = num(startState.maxWeight, 8);
  let carried = num(startState.inventoryWeight, 0);

  // 出发前先看桥。判据是 lib.bridge.bridgeDown：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 没抓着方向盘 —— 现场它在 armed = false 的情况下
  // 照样把四件食物搬进了背包，所以这里只打一行提示，绝不收队。
  if (bridgeDown(first)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(first, null));
  }
  if (armedHint(first) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  // 选箱：先看「里面到底有没有愿意搬的」，再比距离。
  const target = nearestBox(first, carried, maxWeight);
  if (!target) {
    const census = containerCensus(first);
    return ctx.done(
      "拿到 0 件食物/水（视野里没有装着能吃能喝或生但能煮的容器" +
        (census !== "" ? "：" + census : "") +
        "）" + armedHint(first)
    );
  }

  const key = String(target.containerKey);
  const label = boxLabel(target);

  // 第一步：走过去。走不过去分两种 —— 桥根本不接指令（立刻收队）／ 真的够不到（说清楚）。
  if (num(target.distance, 0) > REACH) {
    const boxZ = Number.isFinite(Number(target.z)) ? Number(target.z) : num(startState.z, 0);
    const approach = yield ctx.call("nav_approach", {
      x: Number(target.x),
      y: Number(target.y),
      z: boxZ
    });
    if (!approach || approach.ok !== true) {
      const now = ctx.raw() || {};
      if (isBridgeRefusal(approach, now)) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(refusalText(now, approach));
      }
      const why = resultText(approach);
      return ctx.done("拿到 0 件食物/水（走不到" + label + (why !== "" ? "：" + why : "") + "）" + armedHint(now));
    }
  }

  // 第二步：一件一件搬。每轮先扫第一档（熟食 / 饮料），挑不出才轮到第二档（生但能煮）。
  const attempted = {};
  const names = [];
  const rawNames = [];
  const skipped = [];
  const rounds = maxTakes * 3 + 3;

  for (let round = 0; round < rounds && names.length + rawNames.length < maxTakes; round += 1) {
    const raw = ctx.raw() || {};
    const live = liveBox(raw, key) || target;
    let pick = null;
    let pickTier = TIER_NONE;

    // 第一档优先：只要还有一件熟食 / 饮料装得下，就绝不先动生肉。
    for (let tier = TAKE_COOKED; tier <= TAKE_RAW && pick === null; tier += 1) {
      for (const item of boxItems(live)) {
        if (!item) continue;
        const id = Number(item.id);
        if (attempted[id] === true) continue;
        if (takeTier(item) !== tier) continue;
        if (!fits(item, carried, maxWeight)) {
          // 装不下了：记下来，接着看有没有更轻的同档东西。
          // 第二档装不下就跳过，绝不为了塞生肉去挤掉后来的第一档。
          attempted[id] = true;
          skipped.push(String(item.name || item.fullType || "东西"));
          continue;
        }
        pick = item;
        pickTier = tier;
        break;
      }
    }
    if (pick === null) break;

    const itemId = Number(pick.id);
    const name = String(pick.name || pick.fullType || "东西");
    attempted[itemId] = true;

    const result = yield ctx.call("transfer_item", { itemId: itemId, from: live.containerKey, to: "inventory" });
    if (!result || result.ok !== true) {
      // 桥根本不接指令：不重试、不换箱子、更不许把这箱子记成空的，立刻收队。
      const failureRaw = ctx.raw() || {};
      if (isBridgeRefusal(result, failureRaw)) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(refusalText(failureRaw, result));
      }
      // 真的搬不动这一件（手被占住、东西没了）：跳过它，不算这箱子是空的。
      skipped.push(name);
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运动作要几帧才落地：等，不重发。
    const landed = yield* waitFor(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      // 只有游戏暂停才算被桥耽误；armed 与否不影响一次性搬运是否落地。
      if (bridgeDown(after)) {
        yield ctx.emit("身体动不了，先如实收队", "warn");
        return ctx.done(refusalText(after, result));
      }
      skipped.push(name);
      continue;
    }

    carried = num((after.state || {}).inventoryWeight, carried + weightOf(pick));
    if (pickTier === TAKE_RAW) {
      // 第二档的浮字必须自己标明身份：生肉不是拿到就能吃的东西。
      rawNames.push(name);
      yield ctx.emit("拿到 " + name + "（" + RAW_TAG + "）", "gain");
    } else {
      names.push(name);
      yield ctx.emit("拿到 " + name, "gain");
    }
  }

  // 收尾：熟食 / 饮料一档、生但能煮一档，分开报数，绝不含糊成「拿到 N 件能吃」。
  const got = names.length + rawNames.length;
  let detail;
  if (got > 0) {
    const chunks = [];
    if (names.length > 0) chunks.push("熟食/饮料 " + names.join("、"));
    if (rawNames.length > 0) chunks.push("生食 " + rawNames.length + " 件（需煮熟）：" + rawNames.join("、"));
    detail = "（" + chunks.join("；") + "）";
  } else if (boxItems(liveBox(ctx.raw() || {}, key) || target).length === 0) {
    // 选中的是清单还没下放的容器：如实说看不到里面，别把它说成「空的」。
    detail = "（" + label + "的清单还没下放，看不到里面有什么）";
  } else {
    detail = "（" + label + "里没有能吃能喝或生但能煮的）";
  }
  const parts = ["拿到 " + got + " 件食物/水" + detail];
  if (rawNames.length > 0) parts.push("其中生食 " + rawNames.length + " 件（需煮熟）");
  if (skipped.length > 0) parts.push(skipped.length + " 件没搬动：" + skipped.join("、"));
  parts.push("负重 " + carried.toFixed(1) + "/" + maxWeight);
  const tail = armedHint(ctx.raw() || {});
  if (tail !== "") parts.push(tail);
  return ctx.done(parts.join("，"));
}
