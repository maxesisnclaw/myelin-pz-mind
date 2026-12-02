/**
 * Nothing to do. Stay put when it is safe; inside a building, rest when tired and keep the room
 * instead of wandering into the street.
 *
 * 事故记录（必须记住）：左脚抓伤感染、健康掉到 54 的时候，我正在包扎，
 * 可这个反射在没意图的间隙里反复下发 door_toggle，把 ISApplyBandage 一次次顶掉，
 * recentActions 里全是 ISOpenCloseDoor cancelled / ISHandShutDoor cancelled。
 * 结论：反射不能只看 control.intent，还要看**身体手上有没有活**。
 *
 * 现在的规则：
 *   1) state.currentActions 非空 —— 有人在做事，一律不插手，也不重复下发。
 *   2) 同一扇门只尝试关一次：记下 objectKey，关过就再也不碰，避免每帧顶掉别的动作。
 *   3) 冷却用 raw.tick；mem 不保证持久，所以关键状态同时写进 mem 且容错。
 *   4) 只在真正安全（6 格内无僵尸）、没受伤、不极度疲劳时才动手。
 *
 * ── 第 7 代死因铁证：全仓没有任何槽位会主动吃、喝、睡 ──────────────
 * 现场：活了 65 分钟，食 0 水 0，疲劳从 0.50 一路涨到 0.97，
 *       endurance 上限被压到 0.24，最后跑不过僵尸被咬颈致死
 *       （50% → 0.1% 只用 3 分钟，颈部流血、无敷料、撕不出布）。
 * 旧的 fatigue >= 0.75 分支只是 `return { action: null, reason: "rest_indoors" }`——
 * 什么也不做。也就是说：饿、渴、累这三件事，全仓没有一处会真的动手。
 * 这比任何一个导航 bug 都更致命：导航错了只是走不到，不补给是会死。
 *
 * → 新增「生存补给」优先级（本文件新增的唯一一条真规则）：
 *     没有真实威胁（本帧已过 6 格闸门）、没有意图、手上没有活时，
 *     按紧急程度依次下发：
 *       一、eat_drink   —— hunger > 0.35 或 thirst > 0.4，且背包里**真的有**能降饥饿的
 *                          食物 / 能喝的液体（判据与 skills/eat_drink.js 完全一致：
 *                          只有 food.hungerChange < 0 才算正餐，只有 fluid.amount > 0
 *                          才算能喝）。没有就一件都不派——派出去只会空转、只会顶掉别的活。
 *       二、sleep_bed   —— fatigue > 0.7，且快照容器里真的有一张床（lib.menuBedTargets，
 *                          与 skills/sleep_bed.js 取 key 的口径同一份）。
 *                          没有床时只有疲劳 > 0.85 才去试技能自带的兜底床 key，
 *                          而且重试间隔拉长到 60 秒：绝望时才赌一把，不拿它每帧撞墙。
 *     两条都有冷却（吃喝 5 秒、睡觉 20 秒），并且只在本帧 bodyFree 时下发，
 *     绝不顶掉 guard 正在跑的包扎 / 找敷料 / 导航。
 *
 * ── 威胁判据（与 tactics v8 对齐，绝不读 threats.nearest）────────────
 * nearestThreat 的取值链只剩三级：
 *   1) signals.threats.hostileNearest —— 只认 typeof === "number"（null 不是 0）；
 *   2) lib.flee.nearestOf(raw)        —— 同一套真实威胁判据（追我 / 够得到 / 同屋同室）；
 *   3) Infinity                       —— 缺数据就是「没有威胁」，宁可不逃也不凭空造距离。
 * 刻意不读 signals.threats.nearest：那是**直线距离**，隔墙、隔楼板的僵尸也算数，
 * 会让这个反射在明明安全的时候不敢吃、不敢睡。
 */

/** 补给触发线。游戏里 hunger / thirst / fatigue 都是「越大越糟」。 */
const HUNGER_TRIGGER = 0.35;
const THIRST_TRIGGER = 0.4;
const FATIGUE_TRIGGER = 0.7;
/** 疲劳到这个程度、连一张已知的床都没有时，才去赌技能自带的兜底床 key。 */
const DESPERATE_FATIGUE = 0.85;
/** 补给重试间隔（毫秒）：吃/喝便宜，5 秒；睡觉代价大，20 秒；绝望兜底 60 秒。 */
const SUPPLY_RETRY_MS = 5000;
const SLEEP_RETRY_MS = 20000;
const DESPERATE_SLEEP_RETRY_MS = 60000;
/** 快照里多远以内的床才算「够得着」（格）。桥给的容器半径本来就很小。 */
const BED_RADIUS = 12;
/** 4Hz 一帧约 250ms：拿不到 tick 时用桥的 frame 折算。 */
const FRAME_MS = 250;
/** 床类家具的线索词（lib.menuBedTargets 不可用时的本地副本）。 */
const BED_HINT = /bed|bedding|床/i;

/**
 * 真实威胁距离（格）。三级取值链，与 reflex/tactics.js v8 完全一致。
 * 一只真实威胁都没有时返回 Infinity —— 缺数据绝不等于「贴脸」。
 */
function nearestThreat(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  const hostile = threats.hostileNearest;
  // 只认真正的有限数字：null / undefined / 字符串一律不算数（Number(null) === 0 是老债）。
  if (typeof hostile === "number" && Number.isFinite(hostile)) return hostile;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const nearest = shared.nearestOf(raw);
    if (typeof nearest === "number" && Number.isFinite(nearest)) return nearest;
  }

  // 刻意不读 threats.nearest：直线距离会把隔墙的僵尸算成贴身威胁。
  return Infinity;
}

function isIndoors(view) {
  const identity = (view && view.signals && view.signals.identity) || {};
  return identity.outside === false;
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

function identityOf(view) {
  return ((view && view.signals && view.signals.identity) || {});
}

function isHurt(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.some((wound) => wound.bleeding === true || wound.scratched === true || wound.infected === true);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/** 身体手上有没有活（走路、包扎、撕衣服、关门都算）。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  if (status !== "" && status !== "idle") return true;
  return false;
}

function tickOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

const COOLDOWN_TICKS = 60;

function cooled(mem, key, now) {
  if (!mem) return true;
  const last = Number(mem[key]);
  if (!Number.isFinite(last)) {
    mem[key] = now;
    return true;
  }
  if (now - last < COOLDOWN_TICKS) return false;
  mem[key] = now;
  return true;
}

/* ── 生存补给（第 7 代死因）──────────────────────────────────────── */

/**
 * 补给冷却的观测记忆。
 * mem 不保证持久（见文件头第 3 条），所以模块级再留一份兜底：
 * 热加载丢一次最多多发一次，绝不会退化成每帧重下。
 */
const supplyTrace = { supplyEatAt: null, supplySleepAt: null };

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算。 */
function clockOf(raw) {
  const tick = tickOf(raw);
  if (tick > 0) return tick;
  const frame = Number(((raw || {}).control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

function recallAt(mem, key) {
  if (mem && typeof mem === "object") {
    const fromMem = Number(mem[key]);
    if (Number.isFinite(fromMem)) return fromMem;
  }
  const fromModule = Number(supplyTrace[key]);
  return Number.isFinite(fromModule) ? fromModule : null;
}

function rememberAt(mem, key, now) {
  const value = Number.isFinite(now) && now > 0 ? now : null;
  supplyTrace[key] = value;
  if (mem && typeof mem === "object") mem[key] = value;
  return value;
}

/** 这一帧允许下发吗。没有可信时钟时放行（宁可按间隔多发一次，也不永久静音）。 */
function readyToSend(mem, key, now, windowMs) {
  const last = recallAt(mem, key);
  if (last === null || !(now > 0) || !(last > 0)) return true;
  if (now < last) return true; // 时钟倒退：重新起算
  return now - last >= windowMs;
}

/** 这瓶东西现在能不能喝：有量、不是毒、不是握在手上。 */
function drinkableOf(item) {
  if (!item || item.equipped === true) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  if (fluid.poisonous === true) return false;
  return Number(fluid.amount) > 0;
}

/**
 * 这件东西是不是真的能压饿。
 * 判据与 skills/eat_drink.js 完全一致：只有 food.hungerChange < 0 才算正餐，
 * 腐烂 / 烧焦 / 有毒 / 污染 / 未煮的危险生食一律不算。
 * 只加热量的东西（hungerChange >= 0）派了也白派，技能自己会跳过并报一句。
 */
function fillingOf(item) {
  if (!item || item.equipped === true) return false;
  const food = item.food;
  if (!food) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  if (food.dangerousUncooked === true && food.cooked !== true) return false;
  const delta = Number(food.hungerChange);
  return Number.isFinite(delta) && delta < 0;
}

/**
 * 背包里到底有没有能吃喝的东西。没有就一件都不派——空转不是努力。
 * wantEat / wantDrink 只查需要的那一半：背包为空时一秒就返回，不白扫。
 */
function stockOf(raw, wantFood, wantDrink) {
  let food = false;
  let drink = false;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    if (wantDrink && !drink && drinkableOf(item)) drink = true;
    if (wantFood && !food && fillingOf(item)) food = true;
    if ((!wantFood || food) && (!wantDrink || drink)) break;
  }
  return { food: food, drink: drink };
}

/** 快照容器里有没有一张够得着的床。口径统一走 lib.menuBedTargets（唯一的家）。 */
function bedNearby(raw) {
  if (typeof lib.menuBedTargets === "function") {
    for (const bed of lib.asList(lib.menuBedTargets(raw))) {
      const distance = Number(bed && bed.distance);
      if (!Number.isFinite(distance) || distance <= BED_RADIUS) return true;
    }
    return false;
  }
  // lib 还没注册时的本地副本：床类家具也会被列进 containers，type / sprite / name 带 bed。
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > BED_RADIUS) continue;
    const text = String(box.type || "") + " " + String(box.sprite || "") + " " + String(box.name || "");
    if (BED_HINT.test(text)) return true;
  }
  return false;
}

function eatDrinkAction(wantEat, wantDrink) {
  const mode = wantEat && wantDrink ? "both" : (wantDrink ? "drink" : "eat");
  return {
    name: "run_skill",
    params: {
      skill: "eat_drink",
      params: {
        mode: mode,
        hungerThreshold: HUNGER_TRIGGER,
        thirstThreshold: THIRST_TRIGGER,
        maxItems: 3
      }
    }
  };
}

function sleepAction() {
  return {
    name: "run_skill",
    params: {
      skill: "sleep_bed",
      // minThreat 用技能自己的默认安全线（6 格），绝不在这里放宽：
      // 睡觉期间零身体意图，身边有僵尸时睡着就是送死。
      params: { minThreat: 6, rounds: 12 }
    }
  };
}

/**
 * 生存补给。返回 { action, reason } 或 null（这一帧不派）。
 *
 * 顺序按紧急程度：先吃/喝，再睡。两者都只在本帧 bodyFree 时下发，
 * 所以绝不顶掉 guard 正在跑的包扎、找敷料、导航——
 * 伤口处理归 guard，idle 只在 guard 完全没动作时才补这一口饭、这一口水、这一觉。
 *
 * 性能：4Hz × 5ms 预算。背包与容器只在「数值真的过线」时才扫，
 * 一切正常的那一帧只读三个数字就直接返回 null。
 */
function supplyStep(view, raw, mem) {
  if (hasIntent(raw) || busyDoing(raw)) return null;

  const identity = identityOf(view);
  if (identity.dead === true || identity.asleep === true) return null;

  const vitals = vitalsOf(view);
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const fatigue = Number(vitals.fatigue);

  const hungry = Number.isFinite(hunger) && hunger > HUNGER_TRIGGER;
  const thirsty = Number.isFinite(thirst) && thirst > THIRST_TRIGGER;
  const tired = Number.isFinite(fatigue) && fatigue > FATIGUE_TRIGGER;
  if (!hungry && !thirsty && !tired) return null;

  const now = clockOf(raw);

  // 一、吃 / 喝：先看背包里真有东西才派。
  if (hungry || thirsty) {
    const stock = stockOf(raw, hungry, thirsty);
    const wantEat = hungry && stock.food;
    const wantDrink = thirsty && stock.drink;
    if ((wantEat || wantDrink) && readyToSend(mem, "supplyEatAt", now, SUPPLY_RETRY_MS)) {
      rememberAt(mem, "supplyEatAt", now);
      return {
        action: eatDrinkAction(wantEat, wantDrink),
        reason: wantEat && wantDrink ? "supply_eat_drink" : (wantDrink ? "supply_drink" : "supply_eat")
      };
    }
  }

  // 二、睡觉：快照里没有床就别派 sleep_bed——它会拿着技能自带的兜底 key
  //     一遍遍撞 object_not_found，和 door_toggle 一样把身体钉在原地。
  //     只有疲劳 > 0.85 时才赌这一把，且 60 秒只赌一次。
  if (!tired) return null;

  const bed = bedNearby(raw);
  const desperate = fatigue > DESPERATE_FATIGUE;
  if (!bed && !desperate) return null;

  const window = bed ? SLEEP_RETRY_MS : DESPERATE_SLEEP_RETRY_MS;
  if (!readyToSend(mem, "supplySleepAt", now, window)) return null;
  rememberAt(mem, "supplySleepAt", now);
  return {
    action: sleepAction(),
    reason: bed ? "supply_sleep" : "supply_sleep_fallback_bed"
  };
}

/** 最近的一扇还开着的门，且不是已经试过的。 */
function nearestFreshDoor(raw, mem) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  const tried = (mem && mem.idleDoorsTried) || {};
  let best = null;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.class !== "IsoDoor") continue;
    if (entry.open !== true) continue;
    const key = String(entry.objectKey);
    if (tried[key] === true) continue;
    const distance = Number(entry.distance);
    if (!Number.isFinite(distance) || distance > 6) continue;
    if (best === null || distance < Number(best.distance)) best = entry;
  }
  return best;
}

function rememberDoor(mem, key) {
  if (!mem) return;
  if (!mem.idleDoorsTried) mem.idleDoorsTried = {};
  mem.idleDoorsTried[String(key)] = true;
}

export function step(view, raw, mem) {
  const nearest = nearestThreat(view, raw);

  if (nearest < 6) {
    return { action: null, reason: "stay_still_under_threat" };
  }

  // 生存补给排在最前面（威胁闸门之后）：饿、渴、累是三件会真的把人弄死的事，
  // 第 7 代就是全程食 0 水 0、疲劳 0.97 被咬死的。
  // 这里已经过了 6 格威胁闸门，函数内部还要求没有意图、手上没有活。
  const supply = supplyStep(view, raw, mem);
  if (supply) return supply;

  if (isHurt(view)) {
    return { action: null, reason: "hurt_no_chores" };
  }

  const vitals = vitalsOf(view);
  const fatigue = Number(vitals.fatigue);
  if (Number.isFinite(fatigue) && fatigue >= 0.75) {
    return { action: null, reason: "rest_indoors" };
  }

  // 手上还有活，或者上层已经下了意图：一律让路，绝不重复下发。
  if (hasIntent(raw)) return { action: null, reason: "yield_to_intent" };
  if (busyDoing(raw)) return { action: null, reason: "yield_to_action" };

  const now = tickOf(raw);

  // 关一扇**没试过**的门，只关一次。
  const door = nearestFreshDoor(raw, mem);
  if (door && cooled(mem, "idle_secure", now)) {
    rememberDoor(mem, door.objectKey);
    return {
      action: { name: "door_toggle", params: { objectKey: door.objectKey, op: "close" } },
      reason: "idle_close_door"
    };
  }

  if (!isIndoors(view)) {
    return { action: null, reason: "hold_position" };
  }

  return { action: null, reason: "tidy_indoors" };
}

export const CONSTANTS = {
  HUNGER_TRIGGER: HUNGER_TRIGGER,
  THIRST_TRIGGER: THIRST_TRIGGER,
  FATIGUE_TRIGGER: FATIGUE_TRIGGER,
  DESPERATE_FATIGUE: DESPERATE_FATIGUE,
  SUPPLY_RETRY_MS: SUPPLY_RETRY_MS,
  SLEEP_RETRY_MS: SLEEP_RETRY_MS,
  DESPERATE_SLEEP_RETRY_MS: DESPERATE_SLEEP_RETRY_MS,
  BED_RADIUS: BED_RADIUS
};
