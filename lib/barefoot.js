/**
 * 赤脚 → 脚磨穿 → 感染 → 无布可包 → 死：这条链的**唯一判据库**。
 *
 * ── 第 11 代死因铁证（本文件存在的全部理由）────────────────────────
 * 现场遥测（Elbert Daugherty，活了约 120 分钟，第 2 天 17:02 死亡）：
 *   · 全生命周期 `state.shoesCondition === null`、`signals.vitals.barefoot === true`；
 *   · `state.injuries` 里 Foot_L / Foot_R 从 scratched 一路走到
 *     `health: 0` + `woundInfected: true`，两脚局部血归零之后再也没回升；
 *   · 血量 100% → 57% → 42.6% → 25.7% → 12.4% → 0，全程每 10 秒掉 2~3 个点，
 *     与「渴」无关（thirst 从 0.78 慢慢爬到 0.94），与「僵尸」也无关
 *     （僵尸距离一路在 2.8m~17.9m 之间摆动，从未被真正咬到致命）；
 *   · `bandage` 原语回 `untreatedForLackOfBandages: ["Foot_L","Foot_R"]`，
 *     背包里最后一块碎布条早已用完；
 *   · 关键：这一代**一次 find_shoes 都没跑过**。护脚闸门要求 bodyFree，
 *     而 trek 全程握着 nav 意图，guard 的「nav 在飞就让路」又先一步返回，
 *     于是「停下来找鞋」这个唯一能救命的动作永远排不上队。
 *
 * 结论：
 *   一、赤脚时**继续走路**是把伤口加深，不是在找活路；
 *   二、一旦脚上感染，血会一直掉到 0，靠喝水和逃跑都救不回来；
 *   三、所以判据必须在「还能救」的时候就动手：赤脚就得停下找鞋，
 *       而不是赤脚继续赶路、等脚烂了再说。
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

/**
 * 现在是不是赤脚。
 * 判据只有引擎字段 shoesCondition：null 或 <= 0 就是没鞋/鞋磨穿。
 * 字段整个缺失时返回 false —— 不知道就别猜，猜错会让人去做无用功。
 */
export function shoesMissing(raw) {
  const state = stateOf(raw);
  const condition = state.shoesCondition;
  if (condition === null) return true;
  if (condition === undefined) return false;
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
 * 两个必要条件都成立才算上一档：既要有伤口标记，也要有营养状态支撑。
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
 */
export function shoeSearchRadius(raw) {
  const desert = supplyDesert(raw);
  return desert.empty ? SHOE_RADIUS_FAR : SHOE_RADIUS_NEAR;
}

/**
 * 找鞋这件事现在有多急。返回值给 guard / idle 决定要不要抢身体：
 *   needed  真赤脚；
 *   urgent  脚已经磨伤或更糟 —— 这时「继续赶路」是明确有害的动作，
 *           找鞋必须能顶掉长途行走，而不是等 bodyFree；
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
 * travelled 由调用方累加（guard 已有 barefootTravel 记账），这里只给阈值口径：
 *   · 脚还好的时候，赤脚走满 30 格就该停一次找鞋；
 *   · 脚已磨伤，走满 10 格就必须停 —— 再走是拿局部 health 换路程。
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
 */
export function barefootNote(raw, travelled) {
  const stage = footStage(raw);
  const unbandaged = unbandagedFootCount(raw);
  const desert = supplyDesert(raw);
  const walked = Number(travelled);
  const shown = Number.isFinite(walked) ? Math.round(walked * 10) / 10 : 0;
  return "barefoot_note(stage=" + stage
    + ",unbandaged=" + unbandaged
    + ",travelled=" + shown
    + ",desert=" + (desert.empty ? "true" : "false") + ")";
}

export const CONSTANTS = {
  LEG_OK: LEG_OK,
  LEG_WORN: LEG_WORN,
  LEG_INFECTED: LEG_INFECTED,
  SHOE_RADIUS_NEAR: SHOE_RADIUS_NEAR,
  SHOE_RADIUS_FAR: SHOE_RADIUS_FAR,
  DESERT_WALL_MIN: DESERT_WALL_MIN
};
