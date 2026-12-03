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
 * ── 这一版修的账：armed = false 被当成「桥没接管」，整趟白烧 ──────
 * 现场铁证：nav_approach 刚刚**成功**走到厨房，本技能却因为开头那一句
 * 「control.armed === false → 收队」直接 ctx.done「桥没接管，身体动不了」，
 * 一个容器都没走过去、一件东西都没搬，量子全烧在等待里。
 * armed 只说明「cerebellum 此刻有没有抓着方向盘」，不是「桥不接指令」的证据：
 * 手动接管、意图刚被释放（lastRelease = nav_arrived / dead）、反射层短暂放权，
 * 都会让 armed 变 false，而 transfer_item / door_toggle / nav_approach 这类意图
 * 照样被接受、照样落地。lib/bridge.js 的文件头记过同一笔账（那一次是
 * armed = false 的同时四件食物真的进了背包）。
 *
 * 现在的判据**一个字都不自己抄**，全部走 lib.bridge 的唯一出口：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * armed=false 因此只打一行浮字提示，**绝不提前收队**，也不再把
 * 「走不过去」洗成「这箱子里没武器」。
 * 旧的 LOST_WORDS 里那个 /armed/ 关键字也一起删了：普通错误的原文里出现
 * armed 字样就会被误判成桥拒绝，「手被占住」这种普通失败会被洗成桥没接管。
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
 *   ② 档位内：maxDamage 大的先 → 距离近的先 → 重量轻的先 → containerKey 字典序（同帧稳定）。
 *   只拿排序后的第一件；第一件装不下就换下一件（见下面 ④）。
 *
 * ── ④ 装不下就换，全都装不下要说得清 ──────────────────────────
 * 每件搬运前都先过 fits() —— 硬线是真实 maxWeight（复用 lib/loot 的 fitsNow，
 * tier 传 "tool"，不另写重量规则）。装不下就跳过它、换下一件；
 * 所有找到的武器都装不下时，收队那句话必须明说「找到武器但背包装不下」，
 * 而不是含混地报「没有武器」—— 那是两件完全不同的事实。
 *
 * ── ⑤ 唯一的硬规矩：桥真的不接指令 ≠ 箱子里没有武器 ────────────
 * 只有两种情况才算「身体动不了」，命中就立刻收队、不重试、不换容器、
 * 更不许把容器记成空的：
 *   · control.paused === true（游戏自己暂停，租约根本不会被消费）；
 *   · syscall 的 error 原文里有 intent_lost / intent rejected（桥亲口说的）。
 * 其余一切失败（够不到、手被占住、东西没了、armed=false）都是普通失败，
 * 说清楚是哪个容器、哪件东西，然后换下一个候选。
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
    "transfer_item are ever issued. Whether the bridge will still take orders is decided only by " +
    "lib/bridge: the run stops at once only when the game is paused (control.paused = true) or the error " +
    "text itself says intent_lost / 'intent rejected' — then no retry, no other container, and no " +
    "container is ever recorded as empty. control.armed = false is explicitly NOT a stop condition: it " +
    "only means the cerebellum is not holding the wheel this instant, one-shot intents are still " +
    "accepted, so it just prints one hint line and the run carries on.",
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

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常干活。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常动手";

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

/** lib.loot 的唯一入口（加载顺序会踩空，所以调用时取）。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.weapon 的唯一入口：近战判据与武器数字的读取都在那边。 */
function weaponOf() {
  const shared = lib.weapon;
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
 * 桥断了没有（别再发任何意图）。判据在 lib.bridge.bridgeDown：
 * 只有 control.paused === true 算，armed === false 明确不算。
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

/** 耐久怎么报：有上限就报 9/10，没上限就报单值。 */
function wearText(item) {
  const stats = statsOf(item) || {};
  const condition = num(stats.condition, 0);
  const conditionMax = num(stats.conditionMax, 0);
  return conditionMax > 0 ? fmt(condition) + "/" + fmt(conditionMax) : fmt(condition);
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

/** 同一箱里比好坏：maxDamage 大者优先，同级比重量轻，再同级比 id 小（稳定）。 */
function betterItem(item, best) {
  if (best === null) return true;
  const gap = damageOf(item) - damageOf(best);
  if (gap > 1e-9) return true;
  if (gap < -1e-9) return false;
  const lightGap = weightOf(best) - weightOf(item);
  if (lightGap > 1e-9) return true;
  if (lightGap < -1e-9) return false;
  return Number(item.id) < Number(best.id);
}

/**
 * 一个箱子里最该拿的那件：已经确认是能用的近战武器、且现在装得下的里面挑一件；
 * 一件都没有就返回 null。
 */
function chooseInBox(items, carried, maxWeight) {
  let best = null;
  for (const item of items) {
    if (!item) continue;
    if (!usableWeapon(item)) continue;
    if (!fits(item, carried, maxWeight)) continue;
    if (betterItem(item, best)) best = item;
  }
  return best;
}

/** 箱子里「能用的近战武器」中第一件装不下的（用来把「装不下」说具体）。 */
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
function scan(raw, z, radius) {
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
      candidates.push({
        box: box,
        key: key,
        item: null,
        rank: RANK_UNKNOWN,
        damage: -1,
        distance: distance,
        weight: Infinity
      });
      continue;
    }
    let best = null;
    for (const item of items) {
      if (!usableWeapon(item)) continue;
      if (betterItem(item, best)) best = item;
    }
    if (best === null) continue; // 确认过：这个箱子里没有能用的近战武器
    candidates.push({
      box: box,
      key: key,
      item: best,
      rank: RANK_CONFIRMED,
      damage: damageOf(best),
      distance: distance,
      weight: weightOf(best)
    });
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

/** 一件候选都没有时的实况：同层、半径内每个容器的名字 + 件数。 */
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

  // 出发前先看桥。这里的判据是 lib.bridge.bridgeDown：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 此刻没抓着方向盘，nav_approach / transfer_item 照样会被接受，
  // 所以它只打一行提示 —— 上一版在这里收队，白扔了整整一趟。
  if (bridgeDown(first)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(first, null));
  }
  if (armedHint(first) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  const candidates = scan(first, z, radius);
  if (candidates.length === 0) {
    const census = containerCensus(first, z, radius);
    const tail = armedHint(first);
    return ctx.done(
      "视野内 " + radius + " 格没有能用的近战武器" +
        (census !== "" ? "（扫过 " + census + "）" : "（附近没有可翻的容器）") +
        tail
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
      tooHeavy.push(nameOf(candidate.item) + "（伤害 " + fmt(damageOf(candidate.item)) + "，" + fmt(weightOf(candidate.item)) + " 公斤）");
      yield ctx.emit("背包装不下 " + nameOf(candidate.item), "warn");
      continue;
    }

    // 第一步：走过去。走不过去分两种 —— 桥根本不接指令（立刻收队）／ 真的够不到（换下一个）。
    if (distance > REACH && Number.isFinite(Number(live.x)) && Number.isFinite(Number(live.y))) {
      const approach = yield ctx.call("nav_approach", {
        x: Number(live.x),
        y: Number(live.y),
        z: Number.isFinite(Number(live.z)) ? Number(live.z) : z
      });
      if (!approach || approach.ok !== true) {
        const now = ctx.raw() || {};
        if (isBridgeRefusal(approach, now)) {
          yield ctx.emit("指令被拒，身体动不了", "warn");
          return ctx.done(refusalText(now, approach));
        }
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
        tooHeavy.push(nameOf(heavy) + "（伤害 " + fmt(damageOf(heavy)) + "，" + fmt(weightOf(heavy)) + " 公斤）");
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
      // 桥根本不接指令：不重试、不换容器、更不许把这箱子记成没有武器，立刻收队。
      const failureRaw = ctx.raw() || {};
      if (isBridgeRefusal(result, failureRaw)) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(refusalText(failureRaw, result));
      }
      const why = resultText(result);
      missed.push(nameOf(pick) + "（没搬起来" + (why !== "" ? "：" + why : "") + "）");
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运动作要几帧才落地：等，不重发。
    const landed = yield* waitFor(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      // 只在游戏暂停时才算被桥耽误了；arm 与否不影响一次性搬运。
      if (bridgeDown(after)) {
        yield ctx.emit("身体动不了，先如实收队", "warn");
        return ctx.done(refusalText(after, result));
      }
      missed.push(nameOf(pick) + "（搬运没落地）");
      continue;
    }

    carried = num((after.state || {}).inventoryWeight, carried + weightOf(pick));
    yield ctx.emit("拿到 " + nameOf(pick), "gain");
    return ctx.done(
      "拿到 " + nameOf(pick) + "（伤害 " + fmt(damageOf(pick)) + "，耐久 " + wearText(pick) + "），距离 " +
        fmt(distance) + " 米" + armedHint(after)
    );
  }

  // 收尾：说清是「没有武器」还是「有武器但装不下」，两件事不能混成一句。
  const parts = [];
  if (tooHeavy.length > 0) {
    parts.push(
      "找到武器但背包装不下（" + tooHeavy.join("、") + "，负重 " + fmt(carried) + "/" + fmt(maxWeight) + "）"
    );
  } else {
    parts.push("视野内 " + radius + " 格没有能用的近战武器");
  }
  if (missed.length > 0) parts.push("没拿到：" + missed.join("、"));
  return ctx.done(parts.join("，") + armedHint(ctx.raw() || {}));
}
