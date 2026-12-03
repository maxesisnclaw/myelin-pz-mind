/**
 * 减重（扔包袱）的唯一口径：什么时候算超重、先扔什么、什么永远不许扔。
 *
 * ── 这一版修的账：背包超重把人拖成了慢速靶子 ──────────────────────
 * 现场铁证（Brandon 的最后一分钟）：
 *   · 死前 30 秒 health 从 100 掉到 61，期间 inventoryWeight **恒为 11.51**；
 *   · 同一段时间 maxWeight 从 12 掉到 11（疼痛 99.88）—— 也就是说人一直压在负重线上；
 *   · 僵尸距离从 6 米一路贴到 0.15 米，中途角色几乎没位移。
 * 结论不是「跑不动被追上」，而是「背着超重走不快」：同速的僵尸因此总能贴上来。
 * 同一笔账还解释了此前几十次 trek 被反复打断 —— 人一直在负重红线上，
 * 每一次挪步都被拖慢，位移约等于零，反射以为「这一脚没走成」就又发一次，来回打转。
 *
 * ── 规矩（判据只写在这里，别在技能或反射里再抄一份）────────────────
 *   · 软线：inventoryWeight > maxWeight × 0.85（默认），或者干脆已经 > maxWeight；
 *   · 减到 maxWeight × 0.85 − 0.15 公斤为止（留一点余量，别刚扔完又被塞满）；
 *   · 先扔什么（band 越大越先扔）：
 *       ① 教科书 / 纸张 / CD / 杂志（不能吃、不能包、不能打）；
 *       ② 多余的碗和锅（能装水的容器只留容量最大的 2 个）；
 *       ③ 重复的开罐器（只留一把）；
 *       ④ 其它装水容器（超出上面 2 个名额的空瓶空罐）；
 *       ⑤ 「价值表里排不上号」的杂物（lib/loot.tierOf 返回 null）；
 *       ⑥ 其余的按每公斤价值从低到高（lib/value.densityOf，越低越先扔）；
 *       ⑦ 多出来的武器排在很后面（手里的家伙永远不动）。
 *   · 永远不许扔 —— 这一条比上面所有条目都高：
 *       穿在身上的（equipped === true）、收藏（favorite）、任务物品、
 *       钥匙圈与钥匙、身份证、任何包 / 容器（负重减免就是命）、衣物与鞋、
 *       能直接包伤口的敷料（绷带 / 抹布，用过的也算 —— 那是唯一的救命布）、
 *       能撕成布条的衣物（一块抹布就是一条绷带）、
 *       装着能喝的水的容器、以及热量 ≥ 150 卡的安全食物；
 *       武器只留「最能打的那一件」，但**至少留一件** —— 绝不把最后一件武器扔出去；
 *       另外永远保留最能吃的那一件口粮（哪怕它不到 150 卡）。
 *   · 价值表**不在这里**：档位（tierOf / subScore）住在 lib/loot.js，
 *     每公斤价值与吃喝判据住在 lib/value.js，本文件只读它们。
 *     两份表各写一份，就是上一轮「水 3 件里两瓶是漂白剂」那颗雷的病根。
 *
 * ── 为什么默认扔地上 ────────────────────────────────────────────
 * 扔进附近的箱子等于把东西放进搜刮技能的候选池（一个空锅在 lib/loot 里是 water 档），
 * 于是人会在同一个箱子上「丢进去、再捡回来」，这就是被点名要避免的丢捡死循环。
 * 所以技能优先把东西丢在脚下（transfer_item 的 to = "floor"），
 * 只有地面这条路被桥拒了，才退回去找一个箱子。
 * 反射那一侧还有第二道保险：同一份清单（同样的 id + 重量）试过一次没轻下来，
 * 5 分钟之内不许再来一次（见 reflex/motion.js 的 purgeTrace）。
 */

/* ── 常量 ───────────────────────────────────────────────────────── */

/** 默认软线：负重超过 maxWeight 的这个比例就该减重。 */
const DEFAULT_RATIO = 0.85;
/** 软线的合理区间：低于 0.5 是逼人裸奔，高于 1 就等于没有软线。 */
const RATIO_MIN = 0.5;
const RATIO_MAX = 1;
/** 减到软线以下之后再多留这么一点余量（公斤），免得刚扔完又被塞满。 */
const MARGIN_KG = 0.15;
/** 一次最多扔几件：一次扔太多等于把整包倒空，宁可下一轮再说。 */
const DEFAULT_MAX_DROPS = 4;
const MAX_DROPS_LIMIT = 12;
/** 「高热量口粮」的门槛（卡）：到这条线以上的安全食物一律不扔。 */
const MIN_KEEP_ENERGY = 150;
/** 能装水的容器留几个（多余才算「多余的碗和锅」）。 */
const KEEP_FLUID_SLOTS = 2;
/** 开罐器留几把。 */
const KEEP_OPENERS = 1;

/* ── 扔的顺序（band 越大越先扔）────────────────────────────────── */

const BAND_PAPER = 5000;
const BAND_COOKWARE = 4000;
const BAND_OPENER = 3800;
const BAND_EXTRA_CONTAINER = 3900;
const BAND_JUNK = 3000;
const BAND_VALUE = 1000;
const BAND_EXTRA_WEAPON = 600;

/* ── 名字特征（只做「是不是这一类」的粗判，价值仍以价值表为准）───── */

const PAPER_HINT =
  /book|paper|magazine|comic|journal|textbook|notebook|dvd|(^|[.\s])cds?([.\s]|$)|书|纸|杂志|漫画|光盘|光碟|地图/i;
const COOKWARE_HINT =
  /cooking ?pot|sauce ?pan|frying ?pan|roast ?pan|griddle|gridle|bowls?|(^|[.\s])pots?([.\s]|$)|(^|[.\s])pans?([.\s]|$)|锅|碗|盆/i;
const OPENER_HINT = /can ?opener|tin ?opener|bottle ?opener|开罐器|开瓶器/i;
const KEY_HINT = /keyring|key ?ring|keys?\b|钥匙/i;
const ID_HINT = /id ?card|idcard|身份证|证件/i;
const WEAPON_CATEGORY = /^weapon$/i;
const CLOTHING_CATEGORY = /^clothing$/i;

/** 任务 / 剧情物品的标记位（任何一个为真就不许扔）。 */
const TASK_FLAGS = ["quest", "questItem", "task", "taskItem", "important", "story", "storyItem"];

/* ── 取值小工具 ─────────────────────────────────────────────────── */

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** 只认「真的是个数字」的字段：Number(null) === 0 的老债不许再犯。 */
function finiteOf(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function itemsOf(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

/**
 * lib 是扁平命名空间，而且按文件名序加载（loot / value 都排在本文件前面）。
 * 仍然在调用时取一次，绝不在模块顶层抓 —— 加载顺序一变，顶层抓到的就是 undefined。
 */
function callLib(name) {
  const shared = typeof lib !== "undefined" ? lib : null;
  const fn = shared ? shared[name] : null;
  return typeof fn === "function" ? fn : null;
}

function weightOf(item) {
  const fn = callLib("weightOf");
  if (fn) return Math.max(0, num(fn(item)));
  return Math.max(0, num(item && item.weight));
}

function energyOf(item) {
  const fn = callLib("energyOf");
  if (fn) return Math.max(0, num(fn(item)));
  const food = item && item.food;
  if (food && food.rotten !== true) return Math.max(0, num(food.calories));
  return 0;
}

/** 每公斤价值：越小越不值钱，排得越靠前扔。取不到就用热量粗估。 */
function densityOf(item) {
  const fn = callLib("densityOf");
  if (fn) return num(fn(item));
  const weight = weightOf(item);
  return weight > 0 ? energyOf(item) / weight : energyOf(item);
}

/** 价值表档位；返回空串表示「这张表里没有它的位置」。 */
function tierOf(item) {
  const fn = callLib("tierOf");
  if (!fn) return "";
  const tier = fn(item);
  if (tier === null || tier === undefined || tier === "") return "";
  return String(tier);
}

function holdsFluid(item) {
  const fn = callLib("holdsFluid");
  return fn ? fn(item) === true : false;
}

function isDrinkableFluid(item) {
  const fn = callLib("isDrinkableFluid");
  return fn ? fn(item) === true : false;
}

function isEdibleFood(item) {
  const fn = callLib("isEdibleFood");
  return fn ? fn(item) === true : false;
}

function isDressingItem(item) {
  const fn = callLib("isDressingItem");
  return fn ? fn(item) === true : false;
}

function isFabric(item) {
  const fn = callLib("isFabric");
  return fn ? fn(item) === true : false;
}

/** 包 / 钥匙圈这类能减负重的容器：扔了它等于把自己压死。 */
function isCarrier(item) {
  const fn = callLib("isCarrier");
  if (fn) return fn(item) === true;
  const bag = item && item.bag;
  if (!bag) return false;
  return num(bag.capacity) > 0 || num(bag.weightReduction) > 0;
}

function isShoe(item) {
  const fn = callLib("isShoeItem");
  return fn ? fn(item) === true : false;
}

/** 匹配用的文本：fullType + 名字，下划线当空格、驼峰拆开（与 lib/loot 同一套写法）。 */
function textOf(item) {
  const typeText = String((item && item.fullType) || "");
  const nameText = String((item && item.name) || "");
  return (typeText + " " + nameText).replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

function isCookware(item) {
  if (!item) return false;
  return COOKWARE_HINT.test(textOf(item));
}

function isCanOpener(item) {
  if (!item) return false;
  return OPENER_HINT.test(textOf(item));
}

function taskItem(item) {
  if (!item) return false;
  for (const flag of TASK_FLAGS) {
    if (item[flag] === true) return true;
  }
  return false;
}

function isClothing(item) {
  if (!item) return false;
  if (CLOTHING_CATEGORY.test(String(item.category || ""))) return true;
  const clothing = item.clothing;
  if (clothing && typeof clothing === "object") return true;
  return isShoe(item);
}

/**
 * 武器分：只看「能不能打」，与 lib/weapon 的实战口径分开 ——
 * 这里要的只是「哪一件最不能丢」，不是「现在该不该挥它」。
 */
function weaponPower(item) {
  if (!item) return 0;
  const weapon = item.weapon;
  if (weapon && typeof weapon === "object") {
    return num(weapon.maxDamage) * 10 + num(weapon.maxRange) + 0.001;
  }
  if (WEAPON_CATEGORY.test(String(item.category || ""))) return num(item.maxDamage) * 10 + 0.001;
  return 0;
}

function isWeaponItem(item) {
  return weaponPower(item) > 0;
}

function idOf(item) {
  const id = Number(item && item.id);
  return Number.isFinite(id) ? id : null;
}

function bestOf(items, scoreFn) {
  let best = null;
  let bestScore = -Infinity;
  for (const item of items) {
    if (!item) continue;
    const score = num(scoreFn(item));
    if (!(score > bestScore)) continue;
    best = item;
    bestScore = score;
  }
  return best;
}

function capacityOf(item) {
  const fluid = item && item.fluid;
  const capacity = num(fluid && fluid.capacity);
  if (capacity > 0) return capacity;
  return holdsFluid(item) ? 1 : 0;
}

function clampRatio(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_RATIO;
  if (number < RATIO_MIN) return RATIO_MIN;
  if (number > RATIO_MAX) return RATIO_MAX;
  return number;
}

function clampDrops(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_MAX_DROPS;
  const rounded = Math.round(number);
  if (rounded < 1) return 1;
  return rounded > MAX_DROPS_LIMIT ? MAX_DROPS_LIMIT : rounded;
}

function totalWeight(items) {
  let sum = 0;
  for (const item of items) sum += weightOf(item);
  return sum;
}

/* ── 超重读数（反射每帧用的便宜版）──────────────────────────────── */

/**
 * 这一帧的负重账。返回 { weight, maxWeight, ratio, limit, target, excess, over, known }。
 *   · known = false 表示快照里没有可用的 maxWeight —— 不知道就别减重（缺数据不是超重）；
 *   · inventoryWeight 缺失时用背包逐件求和兜底，绝不当成 0 公斤；
 *   · over 为真 = 超过软线，或干脆已经超过 maxWeight。
 * 只有几次字段读取 + 一次有界求和，4Hz 的 5ms 预算里够用。
 */
export function overloadOf(raw, ratio) {
  const opts = (ratio && typeof ratio === "object") ? ratio : { ratio: ratio };
  const want = clampRatio(opts.ratio);
  const state = (raw || {}).state || {};
  const items = itemsOf(raw);
  const weightField = finiteOf(state.inventoryWeight);
  const weight = weightField !== null ? weightField : totalWeight(items);
  const maxWeight = finiteOf(state.maxWeight);

  if (maxWeight === null || !(maxWeight > 0)) {
    return {
      weight: weight,
      maxWeight: null,
      ratio: want,
      limit: null,
      target: null,
      excess: 0,
      over: false,
      known: false
    };
  }

  const limit = maxWeight * want;
  const target = Math.max(0, limit - MARGIN_KG);
  const over = weight > limit + 1e-6 || weight > maxWeight + 1e-6;
  return {
    weight: weight,
    maxWeight: maxWeight,
    ratio: want,
    limit: limit,
    target: target,
    excess: over ? Math.max(0, weight - target) : 0,
    over: over,
    known: true
  };
}

/* ── 谁不许扔 ───────────────────────────────────────────────────── */

/**
 * 「多余容器」的保留名额：能装水的东西按容量从大到小留 KEEP_FLUID_SLOTS 个，
 * 开罐器留 KEEP_OPENERS 把。名额内的 id → 保留原因，名额外的才算「多余」。
 */
function keptSlots(items) {
  const kept = Object.create(null);
  const containers = [];
  const openers = [];
  for (const item of items) {
    if (!item) continue;
    if (isCookware(item) || holdsFluid(item)) containers.push(item);
    if (isCanOpener(item)) openers.push(item);
  }
  containers.sort(function (left, right) {
    const delta = capacityOf(right) - capacityOf(left);
    if (delta !== 0) return delta;
    return weightOf(right) - weightOf(left);
  });
  for (let index = 0; index < containers.length && index < KEEP_FLUID_SLOTS; index += 1) {
    const id = idOf(containers[index]);
    if (id !== null) kept[id] = "container_slot";
  }
  openers.sort(function (left, right) {
    return num((right.weapon || {}).condition) - num((left.weapon || {}).condition);
  });
  for (let index = 0; index < openers.length && index < KEEP_OPENERS; index += 1) {
    const id = idOf(openers[index]);
    if (id !== null) kept[id] = "opener_slot";
  }
  return kept;
}

/**
 * 这件东西绝不许扔的理由；返回 null 表示可以扔。
 *
 * 顺序就是优先级，判据一条都不许放宽 —— 这一串是「活着」的底线：
 * 穿着的 → 收藏 → 任务 → 钥匙 → 身份证 → 包 → 衣物鞋 → 保留名额 →
 * 敷料 → 可撕布料 → 能喝的水 → 最后一支武器 → 最后一口口粮 → 高热量口粮。
 */
function neverDropReason(item, bestWeaponId, bestFoodId, keptIds) {
  if (!item) return "empty";
  if (item.equipped === true) return "equipped";
  if (item.favorite === true) return "favorite";
  if (taskItem(item)) return "task_item";

  const text = textOf(item);
  if (KEY_HINT.test(text)) return "keyring";
  if (ID_HINT.test(text)) return "id_card";
  if (isCarrier(item)) return "bag";
  if (isClothing(item)) return "clothing";

  const id = idOf(item);
  if (id !== null && keptIds[id] !== undefined) return keptIds[id];

  if (isDressingItem(item)) return "dressing";
  if (isFabric(item)) return "fabric";
  if (isDrinkableFluid(item)) return "water";

  if (id !== null && bestWeaponId !== null && id === bestWeaponId) return "last_weapon";
  if (id !== null && bestFoodId !== null && id === bestFoodId) return "last_food";
  if (isEdibleFood(item) && energyOf(item) >= MIN_KEEP_ENERGY) return "high_calorie_food";
  return null;
}

/** 该扔到哪一档；返回 { band, reason }。 */
function bandOf(item) {
  const text = textOf(item);
  if (PAPER_HINT.test(text)) return { band: BAND_PAPER, reason: "paper" };
  if (isCookware(item)) return { band: BAND_COOKWARE, reason: "extra_cookware" };
  if (isCanOpener(item)) return { band: BAND_OPENER, reason: "duplicate_opener" };
  if (holdsFluid(item)) return { band: BAND_EXTRA_CONTAINER, reason: "extra_container" };
  if (isWeaponItem(item)) return { band: BAND_EXTRA_WEAPON, reason: "extra_weapon" };
  if (tierOf(item) === "" && energyOf(item) <= 0) return { band: BAND_JUNK, reason: "junk" };
  return { band: BAND_VALUE, reason: "low_value" };
}

/**
 * 可以扔的东西，已排好序：先比档位（越大越先扔），再比每公斤价值（越小越先扔），
 * 再比重量（同价值时先扔重的，一次就轻下来），最后按 id 稳定排序。
 */
function droppableRows(items) {
  const weapons = [];
  const foods = [];
  for (const item of items) {
    if (!item) continue;
    if (isWeaponItem(item)) weapons.push(item);
    if (isEdibleFood(item) && energyOf(item) > 0) foods.push(item);
  }
  const bestWeapon = bestOf(weapons, function (item) {
    return item.equipped === true ? weaponPower(item) + 0.5 : weaponPower(item);
  });
  const bestFood = bestOf(foods, energyOf);
  const bestWeaponId = idOf(bestWeapon);
  const bestFoodId = idOf(bestFood);
  const keptIds = keptSlots(items);

  const rows = [];
  for (const item of items) {
    if (!item) continue;
    const id = idOf(item);
    if (id === null) continue; // 没有 id 的东西下不了 transfer 令
    const weight = weightOf(item);
    if (!(weight > 0)) continue; // 零重量的东西扔了也不减负，别白下一道令
    if (neverDropReason(item, bestWeaponId, bestFoodId, keptIds) !== null) continue;
    const band = bandOf(item);
    rows.push({
      id: id,
      name: String(item.name || item.fullType || "杂物"),
      weight: weight,
      band: band.band,
      reason: band.reason,
      density: densityOf(item)
    });
  }

  rows.sort(function (left, right) {
    if (right.band !== left.band) return right.band - left.band;
    if (left.density !== right.density) return left.density - right.density;
    if (right.weight !== left.weight) return right.weight - left.weight;
    return left.id - right.id;
  });
  return rows;
}

/* ── 对外：一份完整的减重清单 ───────────────────────────────────── */

/**
 * 这一帧该扔什么。返回：
 *   { needDrop, known, over, weight, maxWeight, ratio, limit, target, excess,
 *     dropKg, drops: [{id, name, weight, band, reason}], droppable: [...] }
 *
 *   · needDrop 为真 ⇔ 真的超重、而且清单里至少有一件扔得掉的东西；
 *     「超重但一件都不能扔（全是保命货）」时 needDrop 为假，drops 为空 ——
 *     调用方必须把它当成「什么都不做」，绝不下空令。
 *   · drops 已经按「先扔谁」排好，并且总重量刚够把背包压回 target 以下；
 *     一件都不够时就把能扔的都列出来（能轻一点是一点）。
 *
 * options: { ratio, maxDrops }
 */
export function purgePlan(raw, options) {
  const opts = options || {};
  const maxDrops = clampDrops(opts.maxDrops);
  const info = overloadOf(raw, opts.ratio);
  const plan = {
    needDrop: false,
    known: info.known,
    over: info.over,
    weight: info.weight,
    maxWeight: info.maxWeight,
    ratio: info.ratio,
    limit: info.limit,
    target: info.target,
    excess: info.excess,
    dropKg: 0,
    drops: [],
    droppable: []
  };
  if (!info.known || !info.over) return plan;

  const rows = droppableRows(itemsOf(raw));
  plan.droppable = rows.map(function (row) {
    return { id: row.id, name: row.name, weight: row.weight, band: row.band, reason: row.reason };
  });

  let freed = 0;
  for (const row of rows) {
    if (plan.drops.length >= maxDrops) break;
    if (info.weight - freed <= info.target + 1e-6) break;
    plan.drops.push({ id: row.id, name: row.name, weight: row.weight, band: row.band, reason: row.reason });
    freed += row.weight;
  }

  plan.dropKg = Math.round(freed * 100) / 100;
  plan.needDrop = plan.drops.length > 0;
  return plan;
}

/** 这一帧是不是已经超过软线（反射筛选用的一句话版本）。 */
export function overloadedNow(raw, ratio) {
  const info = overloadOf(raw, ratio);
  if (!info.known || !info.over) return false;
  return true;
}

export const CONSTANTS = {
  DEFAULT_RATIO: DEFAULT_RATIO,
  MARGIN_KG: MARGIN_KG,
  DEFAULT_MAX_DROPS: DEFAULT_MAX_DROPS,
  MIN_KEEP_ENERGY: MIN_KEEP_ENERGY,
  KEEP_FLUID_SLOTS: KEEP_FLUID_SLOTS,
  KEEP_OPENERS: KEEP_OPENERS
};
