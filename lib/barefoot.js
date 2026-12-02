/**
 * 赤脚 → 脚磨穿 → 感染 → 无布可包 → 死：这条链的**唯一判据库**。
 *
 * ── 第 11 代死因铁证（本文件存在的全部理由）────────────────────────
 * 现场遥测（Elbert Daugherty，活了约 120 分钟，第 2 天 17:02 死亡）：
 *   · 全生命周期 `state.shoesCondition === null`、`signals.vitals.barefoot === true`；
 *   · `state.injuries` 里 Foot_L / Foot_R 从 scratched 一路走到
 *     `health: 0` + `woundInfected: true`，两脚局部血归零之后再也没回升；
 *   · 血量 100% → 57% → 42.6% → 25.7% → 12.4% → 0，全程每 10 秒掉 2~3 个点；
 *   · `bandage` 原语回 `untreatedForLackOfBandage: ["Foot_L","Foot_R"]`；
 *   · 关键：这一代**一次 find_shoes 都没跑过**（护脚闸门要求 bodyFree，
 *     而 trek 全程握着 nav 意图）。
 *
 * ── 第 23 代：袜子不是鞋 ────────────────────────────────────────
 * 现场实测两条事实：
 *   一、当时的角色开局 `barefoot: true`、`shoesCondition: null`；
 *       把 `Base.Socks_Heavy`（`bodyLocation` 为 `base:socks`）wear_item 穿上**成功**之后，
 *       `state.barefoot` 仍是 true、`state.shoesCondition` 仍是 null
 *       —— 袜子占袜子槽，**不填鞋槽**，穿袜不等于有鞋；
 *   二、那栋楼三处容器（货架、垃圾桶）翻遍只有一双厚袜，没有鞋。
 * 结论：凡判「有鞋」的口径只认**鞋槽衣物**（bodyLocation 含 shoes / boots），
 * `bodyLocation === "base:socks"` 的一律剔除；另外必须能把「只找到袜子」
 * 这件事单独说出来（socksOnly），否则下一轮又会把一双厚袜当成一双鞋。
 *
 * ── 第 34 代（本次）：全仓只剩这一把尺子，而且「缺数据 = 有鞋」──────────
 * 现场实测（当前这一代，Bridge 0.7.6 之后）：
 *   · `state.shoesCondition = 24` —— 一个正常的数字，鞋就在脚上；
 *   · `state.barefoot` 这个键**在 state 里根本不存在**（不是 true，也不是 false，
 *     是压根没有这个字段）；
 *   · 于是任何「读到 null / 读不到就当赤脚」的写法，都会把一个穿着鞋的人
 *     判成光脚：降速、压 20 格分段、排一趟找鞋、摘要里写「赤脚磨伤」。
 * 所以判据在这里收敛成一条，全仓只此一份（perception / reflex / skills 都来取）：
 *
 *   1) `state.shoesCondition` 是**有限数字** → 它说了算：
 *        > 0  → **有鞋**（本世代默认，实测 24）；
 *        ≤ 0  → 赤脚（磨穿了，等于光脚）；
 *   2) 数字这一支不成立时，才看引擎的布尔：`state.barefoot === true` → 赤脚；
 *   3) 其余一切 —— `null`、`undefined`、字段不存在、值不是数字 —— **一律按「有鞋」**。
 *      理由只有一句：本世代出生自带鞋袜，缺数据不许凭空把人降成慢走。
 *
 * 这一条同时是**权衡**，必须写明代价：历史上有几代（第 7 / 8 / 11 / 22 代）确实是
 * `shoesCondition` 全程 null 且真的光着脚走烂了两脚。按新口径，那种局面不再由
 * 「鞋槽」触发了 —— 所以脚的保护不能只靠这一笔账：
 *   · `footStage` / `travelVerdict` 直接读 `state.injuries` 的脚部伤口，
 *     脚已经在感染 / 局部归零时**不管鞋槽怎么写都不许远走**（见 travelVerdict 的伤口优先档）；
 *   · guard 的 putridGate 与 lib.dressing 的敷料链本来就与鞋无关，照旧生效。
 * 也就是说：鞋的账面只管速度与找鞋，脚的死活交给伤口判据。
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

/** 有鞋时一趟允许走多远（格）：不设限，跟本世代默认状态一致。 */
const LEG_SHOD = 20;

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
    barefoot: barefootNow(raw)
  };
}

/** 一句话账：socks_only(socks=1,shoes=0,barefoot=true)。 */
export function socksOnlyNote(raw, options) {
  const info = socksOnly(raw, options);
  if (!info.socksOnly) return "";
  return "socks_only(socks=" + info.socks + ",shoes=" + info.shoes
    + ",barefoot=" + (info.barefoot ? "true" : "false") + ")";
}

/* ────────────────────────────────────────────────────────────────
 * 第 34 代：**全仓唯一的赤脚判据**。
 *
 * 以前每个模块自己判一次，于是同一个身体在不同地方得出不同结论：
 * guard 认为有鞋、另一处认为赤脚，撤离就被无故降成慢走。
 * 现在只有这一个函数，别处一律来取（取不到时写一份字面相同的本地副本）。
 * ──────────────────────────────────────────────────────────────── */

/**
 * 现在是不是赤脚。**全仓唯一口径**。
 *
 * 判据顺序（只读引擎字段，不猜）：
 *   1) `state.shoesCondition` 是有限数字 → 它说了算：> 0 有鞋，≤ 0 磨穿；
 *   2) 数字这一支不成立时，才看引擎布尔 `state.barefoot === true`；
 *   3) 其余（null / undefined / 字段不存在 / 不是数字）→ **按「有鞋」**。
 *
 * 为什么第 3 条是「有鞋」而不是「赤脚」：
 *   本世代实测 `shoesCondition = 24`、`state.barefoot` 这个键压根不存在。
 *   缺数据不是「光脚」的证据，把它当赤脚的代价却是实打实的：
 *   降速、把一趟压成 20 格分段、排一趟找鞋、摘要里写「赤脚磨伤」。
 *   宁可少护一次脚，也不许拿一个读不到的字段换掉跑步权。
 *
 * 真的赤脚（磨穿 / 引擎明说 barefoot）时，本函数照样如实返回 true，
 * 第 21–27 条那套保命逻辑一条都没删。
 */
export function barefootNow(raw) {
  const state = stateOf(raw);
  const condition = state.shoesCondition;
  if (typeof condition === "number" && Number.isFinite(condition)) return condition <= 0;
  if (state.barefoot === true) return true;
  // 缺数据 / 值不是数字：按「有鞋」处理，绝不凭空把人降成慢走。
  return false;
}

/**
 * 现在是不是赤脚（旧名字，语义与 barefootNow 完全一致）。
 * 历史调用方还在用这个名字，保留成别名，绝不另留第二条判据。
 */
export function shoesMissing(raw) {
  return barefootNow(raw);
}

/** 反面写法，只为了让调用点的意图更好读：确定不是赤脚。 */
export function hasShoes(raw) {
  return barefootNow(raw) === false;
}

/**
 * 一句话说清鞋槽那笔账（给 reason / 浮字用），三种状态分开讲：
 *   shoes_slot(24,shod) / shoes_slot(0,worn_through) / shoes_slot(none,barefoot_flag)
 * 缺数据时写 missing_assume_shod —— 让人一眼看出「这是按有鞋算的」，不是读到了鞋。
 */
export function shoeSlotNote(raw) {
  const state = stateOf(raw);
  const condition = state.shoesCondition;
  if (typeof condition === "number" && Number.isFinite(condition)) {
    return "shoes_slot(" + (Math.round(condition * 10) / 10) + ","
      + (condition > 0 ? "shod" : "worn_through") + ")";
  }
  if (state.barefoot === true) return "shoes_slot(none,barefoot_flag)";
  return "shoes_slot(missing,assume_shod)";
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
 * 注意：这一档只读 `state.injuries`，**与鞋槽那笔账无关** ——
 * 所以第 34 代把「缺数据按有鞋算」之后，脚的保护依然看得到真实的伤口。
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
 *   ① **脚已经在感染 / 烂掉** → stop = true，一步都不该再往远处走。
 *      第 34 代把这一档提到最前面，而且**不看鞋槽**：
 *      伤口是从 injuries 读出来的事实，鞋只是账面上的推断；
 *      账面上「有鞋」救不回一双已经烂掉的脚。
 *   ② 有鞋（本世代默认）→ 不设限（20 格、允许跑）；
 *      脚只是磨伤但穿着鞋时，交给 guard 的伤口链处理，这里不降速 ——
 *      降速救不了伤口，只会让人走不到下一栋楼。
 *   ③ 赤脚未伤 → 12 格短脚、只慢走；
 *   ④ 赤脚磨伤 → 6 格，只在附近挪。
 */
export function travelVerdict(raw) {
  const barefoot = barefootNow(raw);
  const stage = footStage(raw);

  // ① 脚在烂：不管鞋槽怎么写，都不许再赶路。
  if (stage === "necrotic" || stage === "infected") {
    return {
      barefoot: barefoot,
      stage: stage,
      stop: true,
      maxLegTiles: LEG_INFECTED,
      allowRun: false,
      reason: barefoot
        ? (stage === "necrotic" ? "barefoot_foot_necrotic" : "barefoot_foot_infected")
        : ("shod_foot_" + stage)
    };
  }

  // ② 有鞋：不设限。
  if (!barefoot) {
    return {
      barefoot: false,
      stage: stage,
      stop: false,
      maxLegTiles: LEG_SHOD,
      allowRun: true,
      reason: stage === "worn" ? "shod_foot_worn" : "shod"
    };
  }

  // ③④ 真的赤脚：按脚伤收放。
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
 *   needed  真赤脚（第 34 代：缺数据不算赤脚，所以本世代默认恒为 false）；
 *   urgent  脚已经磨伤或更糟 —— 这时「继续赶路」是明确有害的动作；
 *   critical 脚已感染 / 烂掉 —— 除了活命，找鞋压倒一切。
 *
 * 第 34 代：needed 只跟着 barefootNow() 走 —— 鞋在脚上（或读不到鞋槽）时
 * 一律返回 needed:false，找鞋这条待办在本世代等于不存在。
 * 但 urgent / critical 仍由真实脚伤决定：脚烂了就要说，哪怕账面写着有鞋。
 */
export function shoeUrgency(raw) {
  const barefoot = barefootNow(raw);
  const stage = footStage(raw);
  const critical = stage === "infected" || stage === "necrotic";
  const urgent = stage === "worn" || critical;
  if (!barefoot) {
    return {
      needed: false,
      urgent: urgent && stage !== "worn" ? critical : false,
      critical: critical,
      stage: stage,
      radius: 0,
      reason: critical ? ("shod_foot_" + stage) : "shod"
    };
  }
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
  if (!barefootNow(raw)) return false;
  if (stage === "worn") return distance >= 10;
  return distance >= 30;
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
    + ",shod=" + (barefootNow(raw) ? "false" : "true")
    + sockNote + ")";
}

export const CONSTANTS = {
  LEG_OK: LEG_OK,
  LEG_WORN: LEG_WORN,
  LEG_INFECTED: LEG_INFECTED,
  LEG_SHOD: LEG_SHOD,
  SHOE_RADIUS_NEAR: SHOE_RADIUS_NEAR,
  SHOE_RADIUS_FAR: SHOE_RADIUS_FAR,
  DESERT_WALL_MIN: DESERT_WALL_MIN
};
