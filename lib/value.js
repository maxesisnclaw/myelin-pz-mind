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
 *
 * ── 这一版修的账：612 卡的肉饼被整趟留在冰箱里 ────────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 里 7 件，其中
 *   Base.MeatPatty（肉饼，612 卡）与 Base.Bacon（培根，160 卡）都是
 *   dangerousUncooked = true、rotten / burnt / poison / tainted 全 false。
 * 它们生吃危险，所以 isEdibleFood 判 false 是**对的**，不该改；
 * 但「生吃危险」不等于「没用」—— 煮熟就是正经一顿饭，扔在箱子里才是浪费。
 * 缺的那一档叫 isRawCookableFood：生但能煮。它只回答「值不值得背回去」，
 * 不回答「能不能直接吃」。
 *
 * 全局口径一个字都没动：
 *   · isEdibleFood 对生肉**必须继续判 false**（第 7 代死因之一就是生吃下水的肉）；
 *   · 新档与它互斥，由 isRawCookableFood 里那一行 isEdibleFood(item) 兜住 ——
 *     「生但能煮」永远进不了第一档；
 *   · 安全性字段的口径只有一份（和 isSafeFood 逐条同一套），
 *     差别仅在于 dangerousUncooked 这一条是反着用的。
 *
 * ── 这一版修的账：血量读数的单位终于只剩一个口径（第 39 代）──────
 * 现场铁证：state.bodyHealth = 100，state.health = 1 ——
 * bodyHealth 是 **0–100 的点数刻度**（0 就是死），health 是 **0–1 的比例刻度**，
 * 两个字段单位不同，而全仓有**三份**取值链把最后一级直接写成「有数字就用」：
 *   ① reflex/guard 第 35 代的 healthStrict；
 *   ② reflex/tactics 第 20 代的 healthOf / bodyHealthOf；
 *   ③ 本文件新增的 healthPointsOf 之前的临时写法（原先是把最后一级抄在文件里）。
 * 于是只要 bodyHealth 整个字段缺失、只剩 state.health = 0.62，
 * 「0.62 分的血」就被读成「0.62 血」—— 一整套濒死逃生 / 抢身体的例外被一个比例值误触。
 * 现在单位消歧只在文件末尾一处（healthPointsFrom），整条取值链也只在 healthPointsOf 一处，
 * 反射层只许转交，不许再抄第四份（抄一份就多一次同一个病）。
 * 好处是纯加法：完全不碰上面这些吃饭喝水的判据，也不给任何技能增加每帧成本。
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
 *
 * 注意：这是「能不能**直接吃**」的判据，生肉必须继续判 false，一个字都别改。
 * 「生肉值不值得背回去」看 isRawCookableFood，那是另一件事。
 */
export function isEdibleFood(item) {
  if (!isFoodItem(item)) return false;
  return isSafeFood(item);
}

/**
 * 生但能煮：有 food 字段、明确标着 dangerousUncooked === true，
 * 而 rotten / burnt / poison / tainted 全为 false —— 生吃危险，下锅就是正经饭。
 *
 * 它回答的是「值不值得背回去」，**不是**「能不能直接吃」：
 * isEdibleFood 对同一件东西必须继续判 false，这个文件里两条口径不互相让步。
 *
 * 安全性字段的口径只有一份（与 isSafeFood 逐条同一套，唯一差别是
 * dangerousUncooked 这里反着用）；第一行 isEdibleFood 兜住互斥 ——
 * 只要能安全生吃，就绝不算「生但能煮」，两档永远不会重叠。
 */
export function isRawCookableFood(item) {
  if (isEdibleFood(item)) return false; // 能直接吃的绝不进这一档
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked !== true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/* ══ 血量读数：全仓唯一口径（第 39 代）══════════════════════════════════ */

/**
 * 只认「真的是个数字」的字段。Number(null) === 0 的老债不许再犯：
 * 缺数据是「不知道」，不是「0 血」。
 */
function finiteOf(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * **单位消歧**：把一个可能是「0–1 比例」的数换成「0–100 点数」。
 *
 * 规则（第 39 代，现场铁证逼出来的，别改）：
 *   · v > 0 且 v <= 1  → 按比例乘 100（0.62 → 62）；
 *   · v > 1            → 原样视为 0–100 刻度；
 *   · v === 0          → 仍然是 0（真 0 才是真死，比例 0 与点数 0 是同一个意思）；
 *   · 不是有限数字     → null（「不知道」），绝不返回 0。
 *
 * 为什么必须消歧：state.bodyHealth 是 **0–100 点数**，state.health 是 **0–1 比例**，
 * 现场这两个字段同时存在时正好是 bodyHealth = 100、health = 1。
 * 一旦只剩 health = 0.62，不消歧就会把「六成血」读成「0.62 分的血」。
 */
export function healthPointsFrom(value) {
  const n = finiteOf(value);
  if (n === null) return null;
  if (n > 0 && n <= 1) return n * 100;
  return n;
}

/** raw 里两个血量字段的读数（先点数刻度，再比例刻度）。没有就是 null。 */
function rawHealthPoints(body, ratio) {
  if (body !== null) return body; // bodyHealth 本来就是 0–100 点数，原样
  if (ratio !== null) return healthPointsFrom(ratio); // health 是 0–1 比例 → 换算
  return null;
}

/**
 * 这一帧的血量，单位一律是 **0–100 点数**；取不到就是 null（「不知道」）。
 *
 * ── 为什么这个函数必须只有一个 ────────────────────────────────
 * 「血量链最后一级没有单位消歧」这条病，全仓已经犯过三次：
 *   · reflex/tactics 第 20 代：healthOf 里 `Number(vitals.health) || 0`（缺数据当成 0 血）；
 *   · reflex/guard 第 35 代：healthStrict 的假 0 与逐级回退；
 *   · **第 39 代这次**：两处链的最后一级都直接 `state.health` —— 比例值当成点数。
 * 现场铁证：state.bodyHealth = 100、state.health = 1；
 * 只要 bodyHealth 整个字段缺失、只剩 state.health = 0.62，
 * 「0.62 分的血」就会被读成「0.62 血」→ 濒死逃生、抢身体、近战让路的例外全部误触。
 * 所以链 + 单位消歧只留这一份，反射层只许转交（guard 的 healthStrict、
 * tactics 的 healthOf / bodyHealthOf 都是三行转交），谁都不许再抄第四份。
 *
 * ── 取值顺序 ─────────────────────────────────────────────
 *   1) 投影值 signals.vitals.health：数字在（且不为 0）就先采信 ——
 *      但它的**单位必须先定源**：
 *        · raw.state.bodyHealth 是数字 → 这个投影值来自点数刻度，原样采信
 *          （与第 35 / 20 代的旧行为逐字一致）；
 *        · 否则 raw.state.health 是数字 → 投影值来自比例刻度，而投影只保留了
 *          一位小数（0.62 → 0.6），精度不够判 15 / 25 这种窄线，
 *          所以改用 raw 的**全精度原值**换算；
 *        · raw 两个字段都没有 → 无从定源，按 magnitude 消歧（healthPointsFrom）。
 *   2) signals.vitals.bodyHealth：同上（投影层若另给了一份原始字段）。
 *   3) raw.state.bodyHealth → 0–100 点数，原样（含真 0）。
 *   4) raw.state.health     → 0–1 比例，按比例乘 100（第 39 代的单位消歧）。
 *   5) 全取不到 → null。
 *
 * 投影层那个孤零零的 0 仍然不采信（第 35 / 20 代的口径）：0 必须有 raw 里的
 * 真 0 字段背书，否则继续往下核，最后给 null。
 * 本函数只做几次字段读取，没有遍历、没有分配，4Hz 的 5ms 预算里是几微秒的活。
 */
export function healthPointsOf(raw, view) {
  const state = (raw || {}).state || {};
  const vitals = (view && view.signals && view.signals.vitals) || {};

  const body = finiteOf(state.bodyHealth);
  const ratio = finiteOf(state.health);

  const projected = finiteOf(vitals.health);
  if (projected !== null && projected !== 0) {
    if (body !== null) return projected;
    const fromRaw = rawHealthPoints(body, ratio);
    return fromRaw !== null ? fromRaw : healthPointsFrom(projected);
  }

  const projectedBody = finiteOf(vitals.bodyHealth);
  if (projectedBody !== null && projectedBody !== 0) {
    if (body !== null) return projectedBody;
    const fromRaw = rawHealthPoints(body, ratio);
    return fromRaw !== null ? fromRaw : healthPointsFrom(projectedBody);
  }

  return rawHealthPoints(body, ratio);
}
