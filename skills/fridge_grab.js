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
 * ── 唯一的硬规矩：意图被拒 ≠ 箱子是空的 ───────────────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored = true、7 件货，
 * 而 control.armed = false、paused = true、frame = 0，nav_approach 连回 intent_lost。
 * 旧逻辑把「走不过去」写进 badBoxes，整栋楼立刻变成「空楼」——
 * 可桥根本没接管，身体一步都没动过，这个结论是凭空捏出来的。
 *
 * 所以这里的判据只有一条，且不许留任何重试余地：
 *   · nav_approach / transfer_item 回错误，且错误里出现 intent_lost / intent rejected /
 *     armed 这类字样（或者 control 明摆着 armed = false / paused = true），
 *     立刻 ctx.done 说「桥没接管，身体动不了」——**不重试、不换箱子、不记成空的**。
 *   · 桥真的在动，但这一趟确实走不到 / 搬不动，才算一次普通失败，说清楚是哪件。
 *
 * 为什么不许重试：桥没接管时，重试一百次也还是同一个 intent_lost，
 * 只会把量子耗在等待里，还容易让前台以为「这箱子真没东西」。
 *
 * ── 这一版修的账：选箱只按距离，走到了装满杂志的书架 ──────────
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
 *   ① 候选 = 箱里**至少有一件能吃能喝、且现在装得下**的东西
 *      （逐件复用本文件的 edible() + fits()，不另立一套判据）；
 *   ② 候选里按距离最小挑，距离相同按 containerKey 稳定排序；
 *   ③ items 数组是空的但 itemCount > 0（清单还没下放，比如没展开的冰箱）：
 *      保守地仍当候选，但排在「已确认有可吃可喝」的候选之后 —— 宁可白跑，不漏冰箱；
 *   ④ 全扫一遍一个候选都没有：一个动作都不发，把视野里每个容器的名字和件数报出来，
 *      让观众看清那是「都是书和杂物」，不是「箱子是空的」。
 *
 * ── 别的都不做 ────────────────────────────────────────────────
 * 不换装（wear_item）、不撕衣服、不开战（combat_stance）、不开门、不翻窗，
 * 一共只可能下发两种意图：nav_approach 和 transfer_item。
 *
 * ── 判据全部借 lib，不在这里重抄 ──────────────────────────────
 *   · 是不是食物：lib/value 的 isFoodItem / isEdibleFood（生肉、腐烂、下毒一律不算）；
 *   · 是不是能喝的：lib/value 的 isDrinkItem（纯液体、amount > 0、非毒液），
 *     漂白剂 / 染发剂这种 poisonous 液体永远不算；
 *   · 重量：lib/value 的 weightOf + lib/loot 的 fitsNow；
 *   · 搬运落地：lib/loot 的 carriedItem（transfer_item 是异步落地的，
 *     立刻回读永远是 false，这条账 loot_matching / sweep_area / scavenge_run 都记过）。
 */

export const SKILL_META = {
  name: "fridge_grab",
  description:
    "The smallest possible job: pick the nearest container in view that actually holds something " +
    "edible or drinkable that still fits, then move everything edible or drinkable from it into the " +
    "main inventory — items with a food field that pass isSafeFood, plus fluid containers with " +
    "amount > 0 that are not poisonous or tainted (so milk and chocolate milk count, bleach does not). " +
    "A container qualifies only if at least one of those items fits right now; among the qualifying " +
    "ones the lowest distance wins, ties broken by containerKey. A container whose items list is empty " +
    "but whose itemCount is > 0 (list not sent down yet, e.g. an unopened fridge) is still kept as a " +
    "candidate, but ranked after every confirmed-good one. If no container qualifies at all, nothing is " +
    "issued and the run reports every container's name and item count, so a shelf full of magazines is " +
    "visibly 'books and junk', not 'empty'. At most 6 items, and it stops when the hard carry limit is " +
    "reached. Nothing else is touched: no changing clothes, no ripping, no fighting, no doors, no " +
    "windows — only nav_approach and transfer_item are ever issued. Every pick-up emits '拿到 X', and " +
    "the run ends with '拿到 N 件食物/水'. If nav_approach or transfer_item comes back with a rejected " +
    "intent (intent_lost, 'intent rejected', armed, or control.armed = false / paused = true) it stops " +
    "at once saying the bridge is not driving the body — no retry, no other container, and the box is " +
    "never recorded as empty.",
  params: {
    maxTakes: "hard cap on how many items are moved in one run (default 6)"
  }
};

/** 已经贴着箱子了就不过去（和 scavenge_run 用同一个伸手距离）。 */
const REACH = 1.6;
/** 默认最多搬几件。 */
const DEFAULT_MAX_TAKES = 6;
/** 等搬运落地最多几回合（只打浮字，不碰身体）。 */
const CONFIRM_ROUNDS = 6;

/**
 * 「桥没接管」才会出现的字样：意图丢失、意图被拒、没武装、桥自己暂停。
 * 这是本技能唯一的中止判据 —— 命中就收工，一个动作都不许再发。
 */
const LOST_WORDS = /intent[ _-]?lost|intent[ _-]?reject|armed|没接管|桥没|bridge[_ ]?(paused|down|off)/i;

/** 候选的档位：0 = 已确认有能吃能喝且装得下，1 = 清单没下放（保守当候选，排在后面）。 */
const RANK_CONFIRMED = 0;
const RANK_UNEXPANDED = 1;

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

/** lib.value 的唯一入口：食物 / 饮料 / 毒液的判据都在那边，调用时取（加载顺序会踩空）。 */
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
 * 把一次 syscall 的失败压成一句能放进报告 / 能拿去匹配的原文。
 * error 可能是字符串，也可能是 { reason, code, message }，只挖一层已知字段。
 */
function resultText(result) {
  if (!result) return "";
  const parts = [];
  const push = (value, depth) => {
    if (value === undefined || value === null) return;
    if (typeof value === "string") {
      if (value !== "") parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (typeof value === "object" && depth < 2) {
      for (const key of ["reason", "code", "message", "text", "kind", "error"]) push(value[key], depth + 1);
    }
  };
  push(result.error, 0);
  push(result.reason, 0);
  push(result.message, 0);
  const text = parts.join(" ");
  return text.length > 80 ? text.slice(0, 80) : text;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/**
 * 桥现在开着身体吗。拿不到 control 段就不猜（返回 false），
 * 别把「未知」当成「桥坏了」。
 */
function bridgeDown(raw) {
  const control = controlOf(raw);
  if (!control) return false;
  if (control.armed === false) return true;
  if (control.paused === true) return true;
  return false;
}

/**
 * 这一次失败是「意图被拒（桥没接管）」吗？三条任一命中即是：
 *   一、错误原文里有 intent_lost / intent rejected / armed / 没接管；
 *   二、control 段明摆着 armed = false 或 paused = true。
 * 命中就不许重试，也不许把箱子记成空的。
 */
function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  if (LOST_WORDS.test(resultText(result))) return true;
  return bridgeDown(raw);
}

/** 收队那句话：说清身体不归桥开，并带上 control 的实况。 */
function lostText(raw, result) {
  const control = controlOf(raw) || {};
  const armed = control.armed === true ? "true" : control.armed === false ? "false" : "未知";
  const flags = ["armed=" + armed];
  if (control.paused === true) flags.push("paused=true");
  const why = resultText(result);
  return "桥没接管，身体动不了（" + flags.join("、") + (why !== "" ? "，" + why : "") + "）";
}

/** 这件东西能不能吃：有 food 字段且安全（生肉 / 腐烂 / 发焦 / 有毒都不算）。 */
function edibleFood(item) {
  const value = valueOf();
  if (value && typeof value.isFoodItem === "function") {
    if (!value.isFoodItem(item)) return false;
    if (typeof value.isEdibleFood === "function") return value.isEdibleFood(item);
    return typeof lib.isSafeFood === "function" ? lib.isSafeFood(item) : false;
  }
  if (!item || !item.food) return false;
  return typeof lib.isSafeFood === "function" ? lib.isSafeFood(item) : false;
}

/** 这件东西能不能喝：没有 food 字段、装着液体、且不是毒液（牛奶算，漂白剂不算）。 */
function drinkable(item) {
  const value = valueOf();
  if (value && typeof value.isDrinkItem === "function") return value.isDrinkItem(item);
  if (!item || item.food) return false;
  if (typeof lib.fluidOf === "function" ? lib.fluidOf(item) <= 0 : true) return false;
  if (value && typeof value.isToxicFluid === "function") return !value.isToxicFluid(item);
  const fluid = item.fluid;
  return !(fluid && (fluid.poisonous === true || fluid.tainted === true));
}

/** 食物或水，只此一类；衣服、工具、空瓶子一概不碰。 */
function edible(item) {
  if (!item) return false;
  if (item.food) return edibleFood(item);
  return drinkable(item);
}

function weightOf(item) {
  return typeof lib.weightOf === "function" ? lib.weightOf(item) : num(item && item.weight, 0);
}

/**
 * 现在装不装得下：判据交给 lib/loot 的 fitsNow（硬线是真实 maxWeight），
 * 取不到就只比硬线 —— 这里不许自己另立一套重量规则。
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
 * 这个箱子里有没有「能吃能喝、且现在装得下」的东西。
 * 逐件复用本文件的 edible() 与 fits()：判据只有一份，选箱和搬货走同一套。
 */
function holdsEdible(box, carried, maxWeight) {
  for (const item of boxItems(box)) {
    if (!item) continue;
    if (!edible(item)) continue;
    if (!fits(item, carried, maxWeight)) continue;
    return true;
  }
  return false;
}

/**
 * 候选排序：先按档位（已确认有可吃可喝 → 清单没下放），再按距离最小，
 * 最后按 containerKey 字典序 —— 保证同一帧里每次选出来的都是同一个箱子。
 */
function compareBoxes(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.distance !== b.distance) return a.distance < b.distance ? -1 : 1;
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return 0;
}

/**
 * 选箱子：只挑「真的装着能吃能喝」的容器里最近的那个。
 * 距离最近但只有杂志、胶卷、录像带的书架不再入选 —— 这正是这一版修的账。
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
    } else if (holdsEdible(box, carried, maxWeight)) {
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

  // 出发前先看桥：身体不归桥开的话，一个意图都不必发，直接如实说。
  if (bridgeDown(first)) {
    yield ctx.emit("桥没接管，身体动不了", "warn");
    return ctx.done(lostText(first, null));
  }

  // 选箱：先看「里面到底有没有能吃能喝」，再比距离。
  const target = nearestBox(first, carried, maxWeight);
  if (!target) {
    const census = containerCensus(first);
    return ctx.done(
      "拿到 0 件食物/水（视野里没有装着能吃能喝的容器" + (census !== "" ? "：" + census : "") + "）"
    );
  }

  const key = String(target.containerKey);
  const label = boxLabel(target);

  // 第一步：走过去。走不过去分两种 —— 桥没接管（立刻收队）／ 真的够不到（说清楚）。
  if (num(target.distance, 0) > REACH) {
    const boxZ = Number.isFinite(Number(target.z)) ? Number(target.z) : num(startState.z, 0);
    const approach = yield ctx.call("nav_approach", {
      x: Number(target.x),
      y: Number(target.y),
      z: boxZ
    });
    if (!approach || approach.ok !== true) {
      if (isBridgeRefusal(approach, ctx.raw() || {})) {
        yield ctx.emit("桥没接管，身体动不了", "warn");
        return ctx.done(lostText(ctx.raw() || {}, approach));
      }
      const why = resultText(approach);
      return ctx.done("拿到 0 件食物/水（走不到" + label + (why !== "" ? "：" + why : "") + "）");
    }
  }

  // 第二步：一件一件搬。只认能吃能喝的，最多 maxTakes 件，装不下就停。
  const attempted = {};
  const names = [];
  const skipped = [];
  const rounds = maxTakes * 3 + 3;

  for (let round = 0; round < rounds && names.length < maxTakes; round += 1) {
    const raw = ctx.raw() || {};
    const live = liveBox(raw, key) || target;
    let pick = null;

    for (const item of boxItems(live)) {
      if (!item) continue;
      const id = Number(item.id);
      if (attempted[id] === true) continue;
      if (!edible(item)) continue;
      if (!fits(item, carried, maxWeight)) {
        // 装不下了：记下来，接着看有没有更轻的。
        attempted[id] = true;
        skipped.push(String(item.name || item.fullType || "东西"));
        continue;
      }
      pick = item;
      break;
    }
    if (pick === null) break;

    const itemId = Number(pick.id);
    const name = String(pick.name || pick.fullType || "东西");
    attempted[itemId] = true;

    const result = yield ctx.call("transfer_item", { itemId: itemId, from: live.containerKey, to: "inventory" });
    if (!result || result.ok !== true) {
      // 桥没接管：不重试、不换箱子、更不许把这箱子记成空的，立刻收队。
      if (isBridgeRefusal(result, ctx.raw() || {})) {
        yield ctx.emit("桥没接管，身体动不了", "warn");
        return ctx.done(lostText(ctx.raw() || {}, result));
      }
      // 真的搬不动这一件（手被占住、东西没了）：跳过它，不算这箱子是空的。
      skipped.push(name);
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运动作要几帧才落地：等，不重发。
    const landed = yield* waitFor(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      if (bridgeDown(after)) {
        yield ctx.emit("桥没接管，身体动不了", "warn");
        return ctx.done(lostText(after, result));
      }
      skipped.push(name);
      continue;
    }

    carried = num((after.state || {}).inventoryWeight, carried + weightOf(pick));
    names.push(name);
    yield ctx.emit("拿到 " + name, "gain");
  }

  // 收尾：拿到几件、拿了什么、背包还差多少。
  const got = names.length;
  let detail;
  if (got > 0) {
    detail = "（" + names.join("、") + "）";
  } else if (boxItems(liveBox(ctx.raw() || {}, key) || target).length === 0) {
    // 选中的是清单还没下放的容器：如实说看不到里面，别把它说成「空的」。
    detail = "（" + label + "的清单还没下放，看不到里面有什么）";
  } else {
    detail = "（" + label + "里没有能吃能喝的）";
  }
  const parts = ["拿到 " + got + " 件食物/水" + detail];
  if (skipped.length > 0) parts.push(skipped.length + " 件没搬动：" + skipped.join("、"));
  parts.push("负重 " + carried.toFixed(1) + "/" + maxWeight);
  return ctx.done(parts.join("，"));
}
