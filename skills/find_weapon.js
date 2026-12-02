/**
 * skills/find_weapon.js —— 最小的一件事：在当前视野的容器里找一件**能用的近战武器**，
 * 走过去搬进主背包，只做这一件。
 *
 * ── 为什么单独写这么小的一条 ──────────────────────────────────
 * 摘要里长期挂着「无可用武器」，可这句话到底是「楼里真没有」还是「从来没认真找过」，
 * 谁也说不清。arm_up 会顺路捡武器，但它还管握在手里、管换装、管重试，
 * 一条链上任何一环被拒，整趟就废，而且失败时你分不清是「没有」还是「没走到」。
 *
 * 这条技能只回答一个问题：**视野内 12 格，有没有一件能用的近战武器能搬进包。**
 * 有 → 走过去搬第一件，报出伤害/耐久/距离；
 * 没有 → 如实收工，并把扫过的每个容器的名字和件数报出来。
 * 于是「空手」从猜测变成一个可核实的事实。
 *
 * ── 判据全部借 lib，不在这里另立一套 ──────────────────────────
 * 能用的近战武器 = 复用 lib 里既有的两份判据，两个都过才算：
 *   ① lib/loot 的 tierOf(item) === "tool" —— 工具/武器档，且 tierOf 自己已经毙掉了
 *      condition <= 0 的废铁（"坏到 0 的武器不值得占负重"）；
 *   ② lib/weapon 的 statsOf(item)：非枪、condition 是有限数且 > 0、maxDamage >= 0.5。
 *      快照里完全没有武器数据时 statsOf 的 isWeapon 为 false，也不放行。
 * 自己再抄一份阈值，就会出现「这边说有武器、那边说空手」的撕裂 —— weapon.js 的文件头
 * 记过这条账（开罐器 0.1 伤害，一个模块说能打，一个说空手，人站在原地被咬）。
 *
 * ── 选谁（顺序钉死）──────────────────────────────────────────
 *   ① 档位：已确认「箱里真有能用的近战武器」的容器在前；items 数组为空但 itemCount > 0
 *      的容器（清单还没下放）算未知，保守留在候选里，但排在所有确认过的候选**之后**；
 *   ② 档位内：maxDamage 大的先 → 距离近的先 → 重量轻的先 → containerKey 字典序（保证同帧稳定）。
 *   只拿排序后的第一件；第一件装不下就换下一件（见下面 ④）。
 *
 * ── ④ 装不下就换，全都装不下要说得清 ──────────────────────────
 * 每件搬运前都先过 fits() —— 硬线是真实 maxWeight（复用 lib/loot 的 fitsNow，
 * tier 传 "tool"，不另写重量规则）。装不下就跳过它、换下一件；
 * 所有找到的武器都装不下时，收队那句话必须明说「找到武器但背包装不下」，
 * 而不是含混地报「没有武器」—— 那是两件完全不同的事实。
 *
 * ── ⑤ 唯一的硬规矩：意图被拒 ≠ 箱子里没有武器 ────────────────
 * 现场铁证（和 fridge_grab 是同一笔账）：control.armed = false、paused = true、frame = 0，
 * nav_approach 直接回 intent_lost。这时候身体一步都没动过，
 * 若把「走不过去」写成「这箱子里没武器」，就会凭空得出「整栋楼没有武器」的假结论。
 * 所以判据照抄 skills/fridge_grab.js 那一套，一字不改：
 *   · nav_approach / transfer_item 回错误，且原文出现 intent_lost / intent rejected / armed，
 *     或 control.armed === false / paused === true，
 *     → 立刻 ctx.done 说「桥没接管，身体动不了」，**不重试、不换容器、不把容器记成空的**。
 *   · 桥真的在动但这一趟确实走不到 / 搬不动，才算普通失败，说清楚是哪个容器、哪件东西。
 * 不许重试：桥没接管时重试一百次也还是同一个 intent_lost，只会把量子耗在等待里。
 *
 * ── 别的都不做 ────────────────────────────────────────────────
 * 不换装（wear_item）、不撕衣、不开战（combat_stance）、不开门窗（door_toggle / climb_window），
 * 一共只可能下发两种意图：nav_approach 和 transfer_item。手里已经握着什么都不管，
 * 这条技能只负责「背包里有没有一件能用的近战武器」。
 */

export const SKILL_META = {
  name: "find_weapon",
  description:
    "The smallest possible job: find one usable melee weapon in the containers currently in view and move " +
    "it into the main inventory, nothing else. Usable means it passes both shared judgments: lib/loot " +
    "tierOf says tool (which already rejects weapons worn down to condition 0) and lib/weapon statsOf says " +
    "not ranged, condition is a finite number > 0, and maxDamage >= 0.5. Candidates are grouped per " +
    "container and ranked by maxDamage first, then nearest, then lightest, then containerKey; a container " +
    "whose items list is empty but whose itemCount is > 0 (list not sent down yet) is kept as an unknown " +
    "candidate ranked after every confirmed one, and is re-read after walking up to it. Only the first " +
    "candidate is taken; if it does not fit under the hard maxWeight line the run moves to the next one, " +
    "and if none fit it says plainly that a weapon was found but the pack cannot carry it. With nothing " +
    "found at all it reports 'no usable melee weapon within 12 tiles' and lists every scanned container " +
    "with its item count, so an empty-handed run is a verified fact instead of a guess. Beds, floors, " +
    "corpses and vehicles are skipped, only the current z level is scanned. Nothing else is touched: no " +
    "changing clothes, no ripping, no fighting, no doors, no windows — only nav_approach and " +
    "transfer_item are ever issued. If nav_approach or transfer_item comes back rejected (intent_lost, " +
    "'intent rejected', armed, or control.armed = false / paused = true) the run stops at once saying the " +
    "bridge is not driving the body — no retry, no other container, and no container is ever recorded as " +
    "empty.",
  params: {
    radius: "container search radius in tiles (default 12)"
  }
};

/** 默认搜索半径（格）。 */
const DEFAULT_RADIUS = 12;
/** 已经贴着箱子了就不过去（和 fridge_grab / scavenge_run 用同一个伸手距离）。 */
const REACH = 1.6;
/** 等搬运落地最多几回合（只打浮字，不碰身体）。 */
const CONFIRM_ROUNDS = 6;
/** 能用的近战武器的伤害底线。 */
const MIN_MAX_DAMAGE = 0.5;

/** 候选档位：0 = 已确认箱里有能用的近战武器，1 = 清单没下放（未知，排在后面）。 */
const RANK_CONFIRMED = 0;
const RANK_UNKNOWN = 1;

/**
 * 「桥没接管」才会出现的字样：意图丢失、意图被拒、没武装。与 fridge_grab 逐字一致。
 */
const LOST_WORDS = /intent[ _-]?lost|intent[ _-]?reject|armed|没接管|桥没|bridge[_ ]?(paused|down|off)/i;

/** 床不翻：睡觉的物件不是货架。 */
const BED_TYPE = /bed|床/i;

/** 地面、尸体、车厢不是容器：containers 段在 includeFloor / includeCorpses / includeVehicles 下会混进来。 */
const NOT_A_BOX = /^(floor|ground|corpse|body|vehicle|trunk|seat|hood)/i;

/** 容器 type → 中文名（和 fridge_grab 同一张表，认不出来的照抄 type）。 */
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

/** 两位小数、去掉多余的 0：0.75 / 1 / 3.6。 */
function fmt(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return String(Math.round(number * 100) / 100);
}

/** lib.value 的唯一入口（加载顺序会踩空，所以调用时取）。 */
function valueOf() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.loot 的唯一入口。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.weapon 的唯一入口：近战判据与武器数字的读取都在那边。 */
function weaponOf() {
  const shared = lib.weapon;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/**
 * 把一次 syscall 的失败压成一句能放进报告的原文。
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
 * 这一次失败是「意图被拒（桥没接管）」吗？
 *   一、错误原文里有 intent_lost / intent rejected / armed / 没接管；
 *   二、control 段明摆着 armed = false 或 paused = true。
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

/** 桥没接管时统一的收队动作：打一行警字，然后 done。不重试、不动别的容器。 */
function* stopLost(ctx, raw, result) {
  yield ctx.emit("桥没接管，身体动不了", "warn");
  return ctx.done(lostText(raw, result));
}

/** 武器数字：优先 lib/weapon 的 statsOf（两种快照形状它都认），拿不到就只读 item.weapon。 */
function statsOf(item) {
  const weapon = weaponOf();
  if (weapon && typeof weapon.statsOf === "function") return weapon.statsOf(item);
  const raw = item && item.weapon;
  if (!raw || typeof raw !== "object") return null;
  return {
    minDamage: num(raw.minDamage, 0),
    maxDamage: num(raw.maxDamage, 0),
    condition: num(raw.condition, 0),
    conditionMax: num(raw.conditionMax, 0),
    hasCondition: raw.condition !== undefined && raw.condition !== null,
    ranged: raw.ranged === true
  };
}

function damageOf(item) {
  const stats = statsOf(item);
  return stats ? num(stats.maxDamage, 0) : 0;
}

function weightOf(item) {
  return typeof lib.weightOf === "function" ? lib.weightOf(item) : num(item && item.weight, 0);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "东西");
}

/**
 * 这件东西是不是「能用的近战武器」。判据复用 lib 里既有的两份，两个都过才算：
 *   ① lib/loot 的 tierOf === "tool"（它自己已经毙掉 condition <= 0 的废铁）；
 *   ② lib/weapon 的 statsOf：非枪、condition 是有限数且 > 0、maxDamage >= 0.5。
 * 这里不另立阈值 —— 阈值一抄两遍，两处就会开始漂。
 */
function usableWeapon(item) {
  if (!item) return false;
  if (!item.weapon || typeof item.weapon !== "object") return false;
  const loot = lootOf();
  if (loot && typeof loot.tierOf === "function") {
    if (loot.tierOf(item) !== "tool") return false;
  } else if (loot && typeof loot.isTool === "function") {
    if (!loot.isTool(item)) return false;
  }
  const stats = statsOf(item);
  if (!stats) return false;
  if (stats.ranged === true) return false;
  if (stats.hasCondition === true && !(num(stats.condition, 0) > 0)) return false;
  return num(stats.maxDamage, 0) >= MIN_MAX_DAMAGE;
}

/**
 * 现在装不装得下：判据交给 lib/loot 的 fitsNow（硬线是真实 maxWeight），
 * 取不到就只比硬线 —— 这里不许自己另立一套重量规则。
 */
function fits(item, carried, maxWeight) {
  const weight = weightOf(item);
  const loot = lootOf();
  if (loot && typeof loot.fitsNow === "function") {
    return loot.fitsNow({ weight: weight, tier: "tool" }, carried, maxWeight, maxWeight);
  }
  return carried + weight <= maxWeight + 1e-6;
}

/** 这件东西是不是真的躺在主背包里了（搬运是异步落地的）。 */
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

/** 消费：危险液体不吃也不搬 —— 这里只是在报告里用不到，但保留 valueOf 的唯一入口。 */
function liquidLabel(item) {
  const value = valueOf();
  if (value && typeof value.isDrinkItem === "function" && value.isDrinkItem(item)) return "饮品";
  return "";
}

/** 箱子是不是一个真的能翻的容器：有 key、不是床、不是地面/尸体/车厢。 */
function isRealBox(box) {
  if (!box) return false;
  if (String(box.containerKey || "") === "") return false;
  const type = String(box.type || "");
  if (BED_TYPE.test(type)) return false;
  if (NOT_A_BOX.test(type)) return false;
  return true;
}

/** 箱子的格子距离；distance 不是有限数时用坐标补算。 */
function distanceOf(box, state) {
  const distance = Number(box && box.distance);
  if (Number.isFinite(distance)) return Math.max(0, distance);
  const dx = num(box && box.x, num(state.x, 0)) - num(state.x, 0);
  const dy = num(box && box.y, num(state.y, 0)) - num(state.y, 0);
  return Math.sqrt(dx * dx + dy * dy);
}

/** 箱子的名字：优先中文 type（冰箱 / 书架），没有就用 key。 */
function boxLabel(box) {
  const type = String((box && box.type) || "");
  if (type !== "" && BOX_TYPE_LABEL[type]) return BOX_TYPE_LABEL[type];
  if (type !== "") return type;
  return String((box && box.containerKey) || "容器");
}

/**
 * 一个箱子里最该拿的那件：已经确认是能用的近战武器、且现在装得下的里面，
 * 按 maxDamage 大 → 重量轻 → id 小挑一件；一件都没有就返回 null。
 */
function chooseInBox(items, carried, maxWeight) {
  let best = null;
  for (const item of items) {
    if (!item) continue;
    if (!usableWeapon(item)) continue;
    if (!fits(item, carried, maxWeight)) continue;
    if (best === null) {
      best = item;
      continue;
    }
    const gap = damageOf(item) - damageOf(best);
    if (gap > 1e-9) {
      best = item;
      continue;
    }
    if (Math.abs(gap) <= 1e-9) {
      const lightGap = weightOf(best) - weightOf(item);
      if (lightGap > 1e-9 || (Math.abs(lightGap) <= 1e-9 && Number(item.id) < Number(best.id))) best = item;
    }
  }
  return best;
}

/** 箱子里「能用的近战武器」里第一件装不下的（用来把「装不下」这件事说具体）。 */
function firstUnfitWeapon(items, carried, maxWeight) {
  for (const item of items) {
    if (!item) continue;
    if (!usableWeapon(item)) continue;
    if (!fits(item, carried, maxWeight)) return item;
  }
  return null;
}

/** 候选排序：先档位，再 maxDamage 大优先，再距离近、重量轻，最后 containerKey 稳定。 */
function compareCandidates(a, b) {
  if (a.rank !== b.rank) return a.rank - b.rank;
  if (a.damage !== b.damage) return b.damage - a.damage;
  if (a.distance !== b.distance) return a.distance < b.distance ? -1 : 1;
  if (a.weight !== b.weight) return a.weight < b.weight ? -1 : 1;
  if (a.key !== b.key) return a.key < b.key ? -1 : 1;
  return 0;
}

/**
 * 扫一遍当前视野：
 *   · 只看同层（z 相同）、半径内的真容器；
 *   · 逐件复用 usableWeapon() 判「这个箱子里有没有能用的近战武器」，
 *     有就把箱子里最好的那件作为候选（档位 0）；
 *   · items 空但 itemCount > 0 的容器当未知候选（档位 1），排在确认过的之后。
 * 装不装得下不在这里筛 —— 装不下要能在报告里说出来（"找到武器但背包装不下"）。
 */
function scan(raw, z, radius, carried, maxWeight) {
  const state = (raw || {}).state || {};
  const candidates = [];
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!isRealBox(box)) continue;
    if (Number(box.z) !== z) continue; // 只看同层
    const distance = distanceOf(box, state);
    if (!(distance <= radius)) continue;
    const items = boxItems(box);
    const key = String(box.containerKey || "");
    if (items.length === 0) {
      if (num(box.itemCount, 0) <= 0) continue; // 真空箱连候选都不是
      candidates.push({ box: box, key: key, item: null, rank: RANK_UNKNOWN, damage: -1, distance: distance, weight: Infinity });
      continue;
    }
    let best = null;
    let bestDamage = -1;
    let bestWeight = Infinity;
    for (const item of items) {
      if (!usableWeapon(item)) continue;
      const damage = damageOf(item);
      const weight = weightOf(item);
      const better = damage > bestDamage + 1e-9
        || (Math.abs(damage - bestDamage) <= 1e-9 && weight < bestWeight - 1e-9);
      if (better) {
        best = item;
        bestDamage = damage;
        bestWeight = weight;
      }
    }
    if (best === null) continue; // 确认过：这个箱子里没有能用的近战武器
    candidates.push({ box: box, key: key, item: best, rank: RANK_CONFIRMED, damage: bestDamage, distance: distance, weight: bestWeight });
  }
  candidates.sort(compareCandidates);
  return candidates;
}

/** 按 containerKey 取最新一帧里的这个容器（可能已经不在视野里了）。 */
function liveBox(raw, key) {
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (box && String(box.containerKey) === String(key)) return box;
  }
  return null;
}

/** 「伤害 0.75，耐久 9/10」这种描述，报告里用。 */
function describe(item) {
  const stats = statsOf(item) || {};
  const condition = num(stats.condition, num(item && item.weapon && item.weapon.condition, 0));
  const conditionMax = num(stats.conditionMax, num(item && item.weapon && item.weapon.conditionMax, 0));
  const wear = conditionMax > 0 ? fmt(condition) + "/" + fmt(conditionMax) : fmt(condition);
  return nameOf(item) + "（伤害 " + fmt(num(stats.maxDamage, 0)) + "，耐久 " + wear + "）";
}

/** 一件候选都没有时的实况：扫过的每个容器名字 + 件数。 */
function containerCensus(raw, z, radius) {
  const state = (raw || {}).state || {};
  const parts = [];
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!isRealBox(box)) continue;
    if (Number(box.z) !== z) continue;
    if (!(distanceOf(box, state) <= radius)) continue;
    parts.push(boxLabel(box) + " " + num(box.itemCount, 0) + " 件");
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
  const radius = Number.isFinite(Number(options.radius)) ? Number(options.radius) : DEFAULT_RADIUS;

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const z = Number.isFinite(Number(startState.z)) ? Number(startState.z) : 0;
  const maxWeight = num(startState.maxWeight, 8);
  let carried = num(startState.inventoryWeight, 0);

  // 出发前先看桥：身体不归桥开的话，一个意图都不必发，直接如实说。
  if (bridgeDown(first)) return yield* stopLost(ctx, first, null);

  const candidates = scan(first, z, radius, carried, maxWeight);
  if (candidates.length === 0) {
    const census = containerCensus(first, z, radius);
    return ctx.done(
      "视野内 " + radius + " 格没有能用的近战武器" + (census !== "" ? "（扫过 " + census + "）" : "（附近没有可翻的容器）")
    );
  }

  const tooHeavy = [];
  const missed = [];
  const attempted = {};

  for (const candidate of candidates) {
    const label = boxLabel(candidate.box);
    const distance = candidate.distance;
    let live = candidate.box;

    // 已知装不下：不必白跑一趟，记下来换下一件。
    if (candidate.item !== null && !fits(candidate.item, carried, maxWeight)) {
      tooHeavy.push(describe(candidate.item));
      yield ctx.emit("背包装不下 " + nameOf(candidate.item), "warn");
      continue;
    }

    // 第一步：走过去。走不过去分两种 —— 桥没接管（立刻收队）／真的够不到（换下一个）。
    if (distance > REACH && Number.isFinite(Number(live.x)) && Number.isFinite(Number(live.y))) {
      const approach = yield ctx.call("nav_approach", {
        x: Number(live.x),
        y: Number(live.y),
        z: Number.isFinite(Number(live.z)) ? Number(live.z) : z
      });
      if (!approach || approach.ok !== true) {
        if (isBridgeRefusal(approach, ctx.raw() || {})) return yield* stopLost(ctx, ctx.raw() || {}, approach);
        const why = resultText(approach);
        missed.push(label + "（走不到" + (why !== "" ? "：" + why : "") + "）");
        continue;
      }
    }

    // 第二步：走到跟前再读一眼 —— 清单可能刚下放，也可能已经被搬空。
    const now = ctx.raw() || {};
    live = liveBox(now, candidate.key) || live;
    const items = boxItems(live);
    if (items.length === 0) {
      missed.push(label + "（清单还没下放，看不到里面）");
      continue;
    }

    // 逐件复用同一套判据：能用的近战武器 + 现在装得下。
    const pick = chooseInBox(items, carried, maxWeight);
    if (pick === null) {
      const heavy = firstUnfitWeapon(items, carried, maxWeight);
      if (heavy !== null) {
        tooHeavy.push(describe(heavy));
        yield ctx.emit("背包装不下 " + nameOf(heavy), "warn");
      } else {
        missed.push(label + "（没有能用的近战武器）");
      }
      continue;
    }

    const itemId = Number(pick.id);
    if (attempted[itemId] === true) continue;
    attempted[itemId] = true;

    const result = yield ctx.call("transfer_item", {
      itemId: itemId,
      from: String(live.containerKey || candidate.key),
      to: "inventory"
    });
    if (!result || result.ok !== true) {
      // 桥没接管：不重试、不换容器、更不许把这箱子记成没有武器，立刻收队。
      if (isBridgeRefusal(result, ctx.raw() || {})) return yield* stopLost(ctx, ctx.raw() || {}, result);
      missed.push(nameOf(pick) + "（没搬起来" + (resultText(result) !== "" ? "：" + resultText(result) : "") + "）");
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运动作要几帧才落地：等，不重发。
    const landed = yield* waitFor(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      if (bridgeDown(after)) return yield* stopLost(ctx, after, result);
      missed.push(nameOf(pick) + "（搬运没落地）");
      continue;
    }

    carried = num((after.state || {}).inventoryWeight, carried + weightOf(pick));
    yield ctx.emit("拿到 " + nameOf(pick), "gain");
    return ctx.done(
      "拿到 " + nameOf(pick) + "（伤害 " + fmt(damageOf(pick)) + "，耐久 " +
        describe(pick).replace(/^.*（伤害 [^，]+，耐久 /, "").replace(/）$/, "") +
        "），距离 " + fmt(distance) + " 米"
    );
  }

  // 收尾：说清是「没有武器」还是「有武器但装不下」，两件事不能混成一句。
  const parts = [];
  if (tooHeavy.length > 0) {
    parts.push("找到武器但背包装不下（" + tooHeavy.join("、") + "，负重 " + fmt(carried) + "/" + fmt(maxWeight) + "）");
  } else {
    parts.push("视野内 " + radius + " 格没有能用的近战武器");
  }
  if (missed.length > 0) parts.push("没拿到：" + missed.join("、"));
  return ctx.done(parts.join("，"));
}
