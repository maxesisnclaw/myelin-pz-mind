/**
 * How much is a thing worth per kilogram? Pure heuristics, no game state.
 *
 * 背包只有 12 公斤，一格台面上却有 2880 卡的大米和 10 卡的胡萝卜罐头同时摆着，
 * 所以「先看距离」是错的，先看「每公斤能换多少热量」才对。
 *
 * ── 这一版修的账：毒液被算成了水和饭 ──────────────────────────
 * 现场：扫街一趟报「水 3 件」，其中两件是漂白剂（Base.Bleach）和
 * 染发剂（Base.HairDyeCommon），两件都标着 fluid.poisonous = true、amount = 1，
 * 早就该在候选池里被毙掉。根因就在这个文件：
 *   · energyOf 把「任何装着液体的容器」按 600 卡/单位估值 → 漂白剂也算 600 卡，
 *     densityOf 又把它按「每公斤热量」排到很前面，于是它从食物那条路混进候选；
 *   · scoreOf 把液体的升数直接当价值 → 它又从「水」那条路混进来。
 * 现在 poisonous / tainted 的液体一律 0 热量、0 升可饮水。
 * 判据只有一份，就固化在 isToxicFluid，别再让「液体 = 水」这种默认值散落各处。
 *
 * 注意分寸：isToxicFluid 只看「这容器里现在装的东西有没有毒」。
 * 空瓶子（amount = 0）不被它判死 —— 空瓶照样能装水，那是 holdsFluid 的事。
 *
 * ── 这一版修的账：可喝的牛奶永远拿不到 ────────────────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored=true、7 件货，
 * 里面摆着 1560 卡的火腿、橘子酱、桃子和一瓶牛奶（fluid.amount = 1）、
 * 一盒巧克力奶（0.25）。技能却报「搜了 1 栋楼（1 栋是空的）」。
 * 根因是「有没有热量」被当成了「是不是食物」：energyOf 对液体也估 600 卡/单位，
 * 于是牛奶走到食物那条判据上，而 isSafeFood 只认 food 字段 —— 牛奶 / 巧克力奶
 * 压根没有 food 字段，结论恒为 false，一瓶能喝的奶被判成「不安全食物」整队出局。
 *
 * 现在的规矩（三件不同的事，判据就放在这里，别在各技能里各抄一份）：
 *   · isFoodItem   ：**有 food 字段的才算食物**。牛奶、巧克力奶只有 fluid 字段，不是食物；
 *   · isEdibleFood ：有 food 字段、且 isSafeFood 过（生肉 / 腐烂 / 有毒一律不算）；
 *   · isDrinkItem  ：没有 food 字段、装着实实在在能喝的液体（amount > 0 且非毒液）——
 *                    牛奶、巧克力奶走这条，按饮料拿。
 * energyOf 仍然给液体一个热量估值，那只是**排序用**的粗估，
 * 绝不能拿它当「能不能吃」的判据。
 */

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/**
 * 有毒 / 被污染的液体：漂白剂、染发剂、脏水。
 * 既不是能喝的水，也不是热量 —— 这是全仓唯一的毒液判据。
 */
export function isToxicFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/**
 * 有 food 字段的才是「食物」。
 * 牛奶、巧克力奶这类只有 fluid 字段，它们是液体不是食物；
 * 拿 isSafeFood 去判它们，结论永远是 false，一瓶能喝的奶会被当成「不安全食物」扔掉。
 */
export function isFoodItem(item) {
  return Boolean(item && item.food);
}

/**
 * Calories carried by a food or a fluid container; 0 for everything else.
 * 这只是排序用的粗估：液体按 600 卡/单位算，**不代表它是一顿饭**。
 * 「能不能吃」看 isEdibleFood，「能不能喝」看 isDrinkItem。
 */
export function energyOf(item) {
  if (!item) return 0;
  const food = item.food;
  if (food) {
    if (food.rotten === true) return 0;
    return Math.max(0, num(food.calories));
  }
  const fluid = item.fluid;
  if (fluid && num(fluid.amount) > 0) {
    // 漂白剂、染发剂不是饭：毒液没有热量。
    if (isToxicFluid(item)) return 0;
    // 牛奶这类默认按 600 卡/单位粗估，够用来排序就行。
    return num(fluid.amount) * 600;
  }
  return 0;
}

/** How much drinkable volume a container currently holds (litres). */
export function fluidOf(item) {
  const fluid = item && item.fluid;
  if (!fluid) return 0;
  return Math.max(0, num(fluid.amount));
}

/** 这容器里现在装着能喝的水吗（有毒 / 污染的液体不算）。 */
export function isDrinkableFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  if (num(fluid.amount) <= 0) return false;
  return !isToxicFluid(item);
}

/**
 * 纯液体饮料：没有 food 字段、装着能喝的东西（牛奶、巧克力奶、干净水）。
 * 空瓶子不算（amount = 0），那是 holdsFluid 的事；毒液也不算。
 */
export function isDrinkItem(item) {
  if (!item) return false;
  if (item.food) return false; // 有 food 字段的走 isEdibleFood，别两头都判
  return isDrinkableFluid(item);
}

/** Can this item hold liquid later, even if it is empty right now? */
export function holdsFluid(item) {
  const fluid = item && item.fluid;
  if (fluid && num(fluid.capacity) > 0) return true;
  const type = String((item && item.fullType) || "").toLowerCase();
  return /bottle|kettle|canteen|waterbottle|mug|cup|tumbler|pot|bucket/.test(type);
}

export function weightOf(item) {
  return Math.max(0, num(item && item.weight));
}

/**
 * A single comparable score: calories plus a bonus for carrying water.
 * Water is worth more than calories early in a run, so a filled bottle can beat a snack.
 * 毒液不按升数计价：它既不能喝，也不能当饭吃。
 */
export function scoreOf(item) {
  if (!item) return 0;
  const energy = energyOf(item);
  const drink = isToxicFluid(item) ? 0 : fluidOf(item);
  const capacityBonus = holdsFluid(item) ? 200 : 0;
  return energy + drink * 400 + capacityBonus;
}

/** Score per kilogram, so heavy-but-mediocre things lose to light-and-dense ones. */
export function densityOf(item) {
  const weight = weightOf(item);
  if (weight <= 0) return scoreOf(item) > 0 ? scoreOf(item) : 0;
  return scoreOf(item) / weight;
}

/** Highest density first; ties broken by lighter first. Stable for equal items. */
export function byDensity(a, b) {
  const delta = densityOf(b) - densityOf(a);
  if (Math.abs(delta) > 1e-6) return delta;
  return weightOf(a) - weightOf(b);
}

/** True when the item is safe enough to eat raw and reasonably fresh. */
export function isSafeFood(item) {
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked === true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/**
 * 固体食物：有 food 字段，且安全能吃（生肉、腐烂、发焦、有毒一律不算）。
 * 液体不归这里管 —— 牛奶没有 food 字段，它走 isDrinkItem。
 */
export function isEdibleFood(item) {
  if (!isFoodItem(item)) return false;
  return isSafeFood(item);
}
