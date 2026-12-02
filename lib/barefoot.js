/**
 * 赤脚 → 脚磨穿 → 感染 → 无布可包 → 死：这条链的**唯一判据库**。
 *
 * ── 第 11 代死因铁证（本文件存在的全部理由）────────────────────────
 * 现场遥测（Elbert Daugherty，活了约 120 分钟，第 2 天 17:02 死亡）：
 *   · 全生命周期 `state.shoesCondition === null`、`signals.vitals.barefoot === true`；
 *   · `state.injuries` 里 Foot_L / Foot_R 从 scratched 一路走到
 *     `health: 0` + `woundInfected: true`，两脚局部血归零之后再也没回升；
 *   · 血量 100% → 57% → 42.6% → 25.7% → 12.4% → 0，全程每 10 秒掉 2~3 个点；
 *   · `bandage` 原语回 `untreatedForLackOfBandages: ["Foot_L","Foot_R"]`；
 *   · 关键：这一代**一次 find_shoes 都没跑过**（护脚闸门要求 bodyFree，
 *     而 trek 全程握着 nav 意图）。
 *
 * ── 第 23 代：袜子不是鞋（本次改的口径）──────────────────────────
 * 现场实测两条事实：
 *   一、第 13 代角色开局 `barefoot: true`、`shoesCondition: null`；
 *       把 `Base.Socks_Heavy`（`bodyLocation` 为 `base:socks`）wear_item 穿上**成功**之后，
 *       `state.barefoot` 仍是 true、`state.shoesCondition` 仍是 null
 *       —— 袜子占袜子槽，**不填鞋槽**，穿袜不等于有鞋；
 *   二、这栋楼三处容器（货架、垃圾桶）翻遍只有一双厚袜，没有鞋。
 * 结论：凡判「有鞋」的口径只认**鞋槽衣物**（bodyLocation 含 shoes / boots），
 * `bodyLocation === "base:socks"` 的一律剔除；另外必须能把「只找到袜子」
 * 这件事单独说出来（socksOnly），否则下一轮又会把一双厚袜当成一双鞋。
 *
 * 这个库只做判断，不下发任何动作、不读时钟、不写记忆 ——
 * reflex / skills 都可以直接调用，热加载安全，单帧开销恒定在几十次数组遍历内。
 */

/** 脚部部位名：Foot_L / Foot_R，也兼容 foot / Foot 之类写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;
/** 任意一个为真就是「脚上有伤」。 */
const WOUND_FLAGS = ["scratched", "cut", "bitten", "deepWounded", "bleeding", "woundInfected", "infected"];
/** 感染标记：一旦成立，血会自己往下掉，光包扎已经救不回来。 */
const INFECTED_FLAGS = ["woundInfected", "infected"];
/** 破口更大、恶化更快的几个标记。 */
const SEVERE_FLAGS = ["deepWounded", "bleeding"];

/**
 * 赤脚时每一步允许走多远（格）。这些数字直接来自第 11 代的遥测：
 * 它赤脚整整走了五百多格，脚在第一段就磨穿了。
 */
const LEG_OK = 12;        // 赤脚但脚还没伤：短脚慢走，别一口气穿好几条街
const LEG_WORN = 6;       // 脚已经磨伤：只在附近挪，不再长途
const LEG_INFECTED = 0;   // 已经感染：别再走了，走一步就深一寸

/** 找鞋半径（格）。快照一片空白时放宽到 40 —— 第 11 代实测 16 格在野地里永远是 0 双。 */
const SHOE_RADIUS_NEAR = 16;
const SHOE_RADIUS_FAR = 40;
/** 认定「这一带什么都没有」的墙距门槛：最近的墙都在 8 格以外，就是纯野地。 */
const DESERT_WALL_MIN = 8;

/**
 * 「有鞋」的唯一槽位口径（第 23 代）：只有鞋槽算鞋。
 * 袜子是 base:socks，穿上了也不填鞋槽，所以它**永远不会**被这里认成鞋。
 */
const SHOE_SLOT_HINT = /shoes|boots/i;
/** 袜子槽位：base:socks / base:socks_long … 单独认出来，好区别「只找到袜子」。 */
const SOCK_SLOT_HINT = /socks?|hosiery/i;
/** 名字里的袜子特征（引擎字段缺失时兜底）：长袜 / 厚袜 / Socks。 */
const SOCK_NAME_HINT = /socks?|stocking|pantyhose|长袜|厚袜|短袜|丝袜|袜子/i;
/** 名字里的鞋特征（没有槽位信息时的兜底）。 */
const SHOE_NAME_HINT = /shoe|boot|sneaker|trainer|sandal|slipper|鞋|靴/i;
/** 名字像鞋其实不是鞋：鞋带 / 鞋垫。 */
const SHOE_NAME_REJECT = /鞋带|鞋垫|laces?\b|insole/i;

/** 通用列表兜底：lib.asList 可用就用它，不可用就本地取数组。 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib !== "undefined" && lib && typeof lib.asList === "function") {
    const viaLib = lib.asList(value);
    if (Array.isArray(viaLib)) return viaLib;
  }
  return [];
}

function stateOf(raw) {
  return (raw && raw.state) || {};
}

/** 只认真正的 number：Number(null) === 0 这笔老债不许再犯。 */
function strictNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 一件东西的穿戴槽位（小写原样）；没有槽位信息时返回空串。 */
export function slotOfItem(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "").toLowerCase();
}

/**
 * 这件东西是不是「袜子」（第 23 代）。
 * 只看槽位：bodyLocation 落在 base:socks 这一档就是袜子，穿上也没用。
 * 没有槽位信息时才退回名字兜底 —— 但绝不把任何带鞋槽的东西算成袜子。
 */
export function isSockItem(item) {
  if (!item) return false;
  const slot = slotOfItem(item);
  if (slot !== "") return SOCK_SLOT_HINT.test(slot) && !SHOE_SLOT_HINT.test(slot);
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (SHOE_NAME_REJECT.test(text) || SHOE_NAME_HINT.test(text)) return false;
  return SOCK_NAME_HINT.test(text);
}

/**
 * 这件东西是不是**真鞋**（第 23 代唯一口径）：只认鞋槽衣物。
 *   · 有槽位 → 槽位含 shoes / boots 才算；base:socks 一律剔除；
 *   · 没有槽位 → 名字兜底，并且明确排除袜子。
 */
export function isShoeItem(item) {
  if (!item) return false;
  const slot = slotOfItem(item);
  if (slot !== "") {
    if (SOCK_SLOT_HINT.test(slot)) return false;
    return SHOE_SLOT_HINT.test(slot);
  }
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (SHOE_NAME_REJECT.test(text)) return false;
  if (SOCK_NAME_HINT.test(text)) return false;
  return SHOE_NAME_HINT.test(text);
}

/** 背包（可选：半径内容器）里的真鞋清单 —— 袜子绝不在其中。 */
export function shoeItems(raw, options) {
  const out = [];
  for (const item of listOf((raw && raw.inventory && raw.inventory.items))) {
    if (isShoeItem(item)) out.push(item);
  }
  const radius = strictNumber(Number((options || {}).radius));
  for (const box of listOf(raw && raw.containers && raw.containers.containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (radius !== null && Number.isFinite(distance) && distance > radius) continue;
    for (const item of listOf(box.items)) {
      if (isShoeItem(item)) out.push(item);
    }
  }
  return out;
}

/** 背包（可选：半径内容器）里的袜子清单 —— 只用来讲清「找到的全是袜子」。 */
export function sockItems(raw, options) {
  const out = [];
  for (const item of listOf((raw && raw.inventory && raw.inventory.items))) {
    if (isSockItem(item)) out.push(item);
  }
  const radius = strictNumber(Number((options || {}).radius));
  for (const box of listOf(raw && raw.containers && raw.containers.containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (radius !== null && Number.isFinite(distance) && distance > radius) continue;
    for (const item of listOf(box.items)) {
      if (isSockItem(item)) out.push(item);
    }
  }
  return out;
}

/**
 * 「只找到袜子」（第 23 代新增）：现场有袜子、但一双真鞋都没有。
 * 返回 { socksOnly, socks, shoes, barefoot }，供 guard / 技能把
 * 「翻遍三个容器只有一双厚袜」这件事如实说出来，而不是当成「有鞋了」。
 */
export function socksOnly(raw, options) {
  const socks = sockItems(raw, options);
  const shoes = shoeItems(raw, options);
  return {
    socksOnly: socks.length > 0 && shoes.length === 0,
    socks: socks.length,
    shoes: shoes.length,
    barefoot: shoesMissing(raw)
  };
}

/** 一句话账：socks_only(socks=1,shoes=0,barefoot=true)。 */
export function socksOnlyNote(raw, options) {
  const info = socksOnly(raw, options);
  if (!info.socksOnly) return "";
  return "socks_only(socks=" + info.socks + ",shoes=" + info.shoes
    + ",barefoot=" + (info.barefoot ? "true" : "false") + ")";
}

/**
 * 现在是不是赤脚。
 * 判据只有引擎字段：state.barefoot === true，或 state.shoesCondition 为 null / ≤ 0。
 * **穿袜子不会改变这两个字段**（现场实测：穿上 Base.Socks_Heavy 之后仍是 true / null）。
 * 字段整个缺失（undefined）且 barefoot 没有明说时返回 false —— 不知道就别猜。
 */
export function shoesMissing(raw) {
  const state = stateOf(raw);
  if (state.barefoot === true) return true;
  const condition = state.shoesCondition;
  if (condition === null) return true;
  if (condition === undefined) {
    // 没有鞋槽数据时，绝不因为「背包里有一双袜子」就认定有鞋。
    return false;
  }
  const value = strictNumber(condition);
  if (value === null) {
    const coerced = Number(condition);
    return Number.isFinite(coerced) && coerced <= 0;
  }
  return value <= 0;
}

/** 脚上的伤口列表（Foot_L / Foot_R）。 */
export function footWounds(raw) {
  const out = [];
  for (const injury of listOf(stateOf(raw).injuries)) {
    if (!injury) continue;
    if (!FOOT_PART_HINT.test(String(injury.part || ""))) continue;
    out.push(injury);
  }
  return out;
}

/** 这处脚伤有没有任意一个伤口标记。 */
function woundFlagged(injury) {
  for (const flag of WOUND_FLAGS) {
    if (injury[flag] === true) return true;
  }
  return false;
}

function infectedFlagged(injury) {
  for (const flag of INFECTED_FLAGS) {
    if (injury[flag] === true) return true;
  }
  return false;
}

function severeFlagged(injury) {
  for (const flag of SEVERE_FLAGS) {
    if (injury[flag] === true) return true;
  }
  return false;
}

/**
 * 脚伤分四档，这是整套判据的主轴：
 *   "ok"       没有脚伤；
 *   "worn"     磨伤/割伤/咬伤，还没感染 —— **这是唯一还救得回来的档位**；
 *   "infected" 已感染或破口很大 —— 血会自己往下掉，必须立刻停脚 + 包扎；
 *   "necrotic" 局部 health <= 0 —— 这个部位已经烂掉，走路只会加速死亡。
 */
export function footStage(raw) {
  const wounds = footWounds(raw);
  if (wounds.length === 0) return "ok";

  let stage = "ok";
  for (const injury of wounds) {
    const localHealth = strictNumber(injury.health);
    const necrotic = (localHealth !== null && localHealth <= 0)
      || injury.health === 0;
    if (necrotic) return "necrotic";
    if (infectedFlagged(injury) || severeFlagged(injury)) {
      stage = "infected";
      continue;
    }
    if (woundFlagged(injury)) {
      if (stage === "ok") stage = "worn";
    }
  }
  return stage;
}

/** 有几处脚伤还没包扎（bandaged !== true）。 */
export function unbandagedFootCount(raw) {
  let count = 0;
  for (const injury of footWounds(raw)) {
    if (injury.bandaged !== true) count += 1;
  }
  return count;
}

/**
 * 这一带是不是纯野地：没有门窗、没有容器、没有地标，最近的墙也在 8 格外。
 * 第 11 代就是在这种地方走了五百多格 —— 那里永远不会有鞋、有布、有水。
 */
export function supplyDesert(raw) {
  const doors = listOf((raw && raw.doors && raw.doors.doors)).length;
  const boxes = listOf((raw && raw.containers && raw.containers.containers)).length;
  const marks = listOf((raw && raw.landmarks)).length;
  if (doors > 0 || boxes > 0 || marks > 0) {
    return { empty: false, doors: doors, boxes: boxes, landmarks: marks, minWall: 0 };
  }

  let minWall = Infinity;
  for (const sector of listOf((raw && raw.sectors && raw.sectors.sectors))) {
    if (!sector) continue;
    const wall = strictNumber(sector.firstWallDist);
    if (wall !== null && wall < minWall) minWall = wall;
    const clear = strictNumber(sector.clearDist);
    if (wall === null && clear !== null && clear < minWall) minWall = clear;
  }

  return {
    empty: !(minWall <= DESERT_WALL_MIN),
    doors: 0,
    boxes: 0,
    landmarks: 0,
    minWall: Number.isFinite(minWall) ? minWall : null
  };
}

/**
 * 赤脚这一档还能不能继续赶路。
 * 返回 { barefoot, stage, stop, maxLegTiles, allowRun, reason }。
 *
 * 这是给 reflex / skills 用的唯一「该不该继续走」判据：
 *   · 有鞋 → 不设限（maxLegTiles 20，允许跑）；
 *   · 赤脚未伤 → 12 格短脚、只慢走；
 *   · 赤脚磨伤 → 6 格，只在附近挪；
 *   · 赤脚感染 / 烂掉 → **stop = true**，一步都不该再往远处走。
 * 第 23 代：「有鞋」只认鞋槽，穿一双厚袜仍然走赤脚这一支（allowRun 永远是 false）。
 */
export function travelVerdict(raw) {
  const barefoot = shoesMissing(raw);
  if (!barefoot) {
    return { barefoot: false, stage: "ok", stop: false, maxLegTiles: 20, allowRun: true, reason: "shod" };
  }
  const stage = footStage(raw);
  if (stage === "necrotic") {
    return { barefoot: true, stage: stage, stop: true, maxLegTiles: LEG_INFECTED, allowRun: false, reason: "barefoot_foot_necrotic" };
  }
  if (stage === "infected") {
    return { barefoot: true, stage: stage, stop: true, maxLegTiles: LEG_INFECTED, allowRun: false, reason: "barefoot_foot_infected" };
  }
  if (stage === "worn") {
    return { barefoot: true, stage: stage, stop: false, maxLegTiles: LEG_WORN, allowRun: false, reason: "barefoot_foot_worn" };
  }
  return { barefoot: true, stage: "ok", stop: false, maxLegTiles: LEG_OK, allowRun: false, reason: "barefoot_intact" };
}

/**
 * 找鞋该用多大半径。快照一片空白（纯野地）时放宽到 40 格：
 * 第 11 代用 16 格在野地里永远是「附近没有鞋」，那不是没鞋，是半径不对。
 * 第 23 代补一条：现场**只有袜子、没有鞋**时也按远半径算 ——
 * 一栋楼三个容器翻遍只有一双厚袜，那就说明这一栋楼没有鞋，得往外再找。
 */
export function shoeSearchRadius(raw) {
  const desert = supplyDesert(raw);
  if (desert.empty) return SHOE_RADIUS_FAR;
  if (socksOnly(raw).socksOnly) return SHOE_RADIUS_FAR;
  return SHOE_RADIUS_NEAR;
}

/**
 * 找鞋这件事现在有多急。返回值给 guard / idle 决定要不要抢身体：
 *   needed  真赤脚；
 *   urgent  脚已经磨伤或更糟 —— 这时「继续赶路」是明确有害的动作；
 *   critical 脚已感染 / 烂掉 —— 除了活命，找鞋压倒一切。
 */
export function shoeUrgency(raw) {
  const barefoot = shoesMissing(raw);
  if (!barefoot) {
    return { needed: false, urgent: false, critical: false, stage: "ok", radius: 0, reason: "shod" };
  }
  const stage = footStage(raw);
  const urgent = stage === "worn" || stage === "infected" || stage === "necrotic";
  const critical = stage === "infected" || stage === "necrotic";
  return {
    needed: true,
    urgent: urgent,
    critical: critical,
    stage: stage,
    radius: shoeSearchRadius(raw),
    reason: critical ? "barefoot_foot_rotting" : (urgent ? "barefoot_foot_worn" : "barefoot_intact")
  };
}

/**
 * 「这一世已经在赤脚磨脚的路上走太久了」的判据。
 * travelled 由调用方累加（guard 已有 barefootTravel 记账），这里只给阈值口径。
 */
export function travelBudgetSpent(raw, travelled) {
  const distance = Number(travelled);
  if (!Number.isFinite(distance) || distance < 0) return false;
  const stage = footStage(raw);
  if (stage === "infected" || stage === "necrotic") return true;
  if (stage === "worn") return distance >= 10;
  if (shoesMissing(raw)) return distance >= 30;
  return false;
}

/**
 * 一句话账：给 reason / 日志用。
 * 例：barefoot_note(stage=worn,unbandaged=2,travelled=41,desert=true)
 * 第 23 代：只找到袜子时再挂一段 socks_only(socks=1,shoes=0) —— 免得日志让人以为有鞋。
 */
export function barefootNote(raw, travelled) {
  const stage = footStage(raw);
  const unbandaged = unbandagedFootCount(raw);
  const desert = supplyDesert(raw);
  const walked = Number(travelled);
  const shown = Number.isFinite(walked) ? Math.round(walked * 10) / 10 : 0;
  const socks = socksOnly(raw);
  const sockNote = socks.socksOnly ? ",socks_only=" + socks.socks : "";
  return "barefoot_note(stage=" + stage
    + ",unbandaged=" + unbandaged
    + ",travelled=" + shown
    + ",desert=" + (desert.empty ? "true" : "false")
    + sockNote + ")";
}

export const CONSTANTS = {
  LEG_OK: LEG_OK,
  LEG_WORN: LEG_WORN,
  LEG_INFECTED: LEG_INFECTED,
  SHOE_RADIUS_NEAR: SHOE_RADIUS_NEAR,
  SHOE_RADIUS_FAR: SHOE_RADIUS_FAR,
  DESERT_WALL_MIN: DESERT_WALL_MIN
};
