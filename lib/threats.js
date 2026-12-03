/**
 * 「谁真的能碰到我」——全仓唯一一份判据。
 *
 * 事故：raw 里的 distance 是**直线距离**，墙外、窗外、隔壁房间的僵尸也会被算到身上。
 * 现场抓到的样本：distance 0.89~1.67，而同一个对象同时是
 *   sameBuilding=false、sameRoom=false、meleeReachable=false、visible=false、targetsPlayer=false。
 * guard 只看 distance < 1.2 就 interrupt，motion 只看 distance < 3.5 就撤退，
 * 于是人没有一个僵尸也每帧被\"看不见的威胁\"推着走（卧室 → 走廊 → 储藏间 → 浴室），
 * 正在跑的长动作被连续打断。
 *
 * 规则（三者取或）：
 *   1) meleeReachable === true —— 伸手就够得到。
 *   2) sameBuilding === true 且 sameRoom === true —— 同一间房里，躲不掉。
 *   3) targetsPlayer === true —— 它已经锁定我了，墙不墙的先按威胁算。
 * 其余一律是隔墙/隔窗的直线距离，只做提示，不抢身体。
 *
 * 第二次事故（这次加的东西）：被两三只围住时，旧撤退方向是「把人往反方向推 6 格」，
 * 并且完全没看那个方向是不是墙/栅栏。现场：僵尸贴到 0.51m，西面 3 格就是矮栏，
 * 每帧只挪一点、反复被抓，健康从 100 掉到 3。所以这里补上：
 *   - escapePlan()：先按「多数僵尸从哪边压过来」投票，再核对扇区净空；
 *     投出来的方向被堵住就换净空最大的扇区，并且用 nav_goto 走一个远端落点。
 *   - 距离够了（默认 15 格）才收手，不再 4 米就停下来包扎。
 *
 * ── 第 63 代：**「室内 + 威胁全部隔墙」这个出口也只许有这一份** ────────────
 * 现场铁证（第 62 代，逐帧照抄黑盒）：
 *   (1) enter_building 回「门在 (2133,5908)，站在 (2134,5909)，状态确认室内，房间 hall，
 *       门已经关上，僵尸视线被墙体截断」——人真的进屋、真的把门关上了；
 *   (2) 紧接着 transfer_item 连发两次都回 accepted:true，物品始终没落地
 *       （inventory 7 → 8 件，只多了原本就在包里的辣酱罐头）——动作在落地前被 abort；
 *   (3) 黑盒紧接着出现「打断了一个正在进行的长动作 unarmed_exit_run」，
 *       state.isOutside 变回 true、x 从 2134 变成 2139.45 —— **人被反射拽回了室外**；
 *   (4) 那一帧 state.nearestZombies 最近三只：
 *       {distance:5.01, visible:false, targetsPlayer:false, sameBuilding:false, sameRoom:false}
 *       {distance:5.93, visible:false, targetsPlayer:false}
 *       {distance:11.59, visible:true, targetsPlayer:true}
 *       —— 前两只已经在墙外失明，第三只在 11 米外。
 *
 * 也就是说：撤离分支只看「最近距离落在 1.7~5 米」，从来不问「我到底在不在屋里、
 * 这几米中间有没有墙」。而门一关视线就断，这是这个世界里**唯一**能让空手角色
 * 重新拿到安全窗口的机制（手册：绕转角 / 穿灌木 / 进屋关门拉窗帘才切得断追踪）。
 * 它被反射堵掉，等于让角色永远在街上被追、永远翻不了一个柜子。
 *
 * 所以判据独立成下面这一个出口，反射层（guard，将来还有 tactics / motion）**只许调它**，
 * 不许各自另写一份「肉眼看着像隔墙」。口径逐条写死，见 walledOffZombie 的注释。
 * 贴身硬线 1.7 米的值**不在这里**：一律回 lib/reach（armReach() / ARM_REACH），
 * 读不到线或读不到距离时一律按「就当贴身」处理 —— 这条判据只许往严的方向失效。
 */

/**
 * 第 3 代：给「长途移动」用的避让判据 —— 不只是躲，是挑一条
 * 「仍然朝目标推进、但落点离开尸群」的方位。
 *
 * 现场：一趟 trek 在 2119–2146 / 6028–6040 一带连续三次被 zombie_at_arm 打断，
 * 僵尸群一直压在西北 / 西侧 4.5–11 米，而正北 / 东北 / 东 20 格空旷 ——
 * 身体却每一段都朝僵尸堆那一侧走。
 * 原因不是没有判据，而是**判据选的是「离目标最近」，从来没有一票是投给僵尸的**：
 * trek 每段只问「我 → 目标」的罗盘方位，路线上有什么它一个字都不看。
 *
 * 所以这里补三件事（纯计算，既有导出一个都没改）：
 *   一、avoidBearing(raw, goal, opts)：目标方位 ±45° 范围内有 12 米内的真威胁，
 *      且正对着走的那一脚落点离最近几只威胁不到 6 米，就在「仍朝目标推进」的
 *      偏转里挑一个落点最空的方位（45° 优先于 90°，因为那一路推进得多）。
 *      宁可多走几步，也别一脚踏进尸群。
 *   二、noteZombieStop / noteCleanLeg / demotedDirs：同一个方向连着两次
 *      因僵尸被打断就降权，下一次挑方位时避开它。账本按 raw.tick 过期（4 分钟），
 *      换到别的街区不会一直被上一个街区的僵尸拖累；走干净一次就清零（「连续」才算）。
 *   三、整套判据只认 isHostile 那三个标记（targetsPlayer / meleeReachable / 同屋），
 *      隔着墙的直线距离仍然不参与 —— 那是本文件开头那次事故的老账。
 */

/** 一帧里最多考虑几只僵尸：远处的只是参考，越近的票越重。 */
const CONSIDER_LIMIT = 8;

/** 贴脸半径：同一空间里小于这个距离就必须跑。 */
const MELEE_RANGE = 1.2;

/** 逃生方向被当成「墙」的净空阈值。低于这个值说明往前几步就撞上了。 */
const BLOCKED_CLEAR = 6;

/** 净空至少这么大才算「明确开阔」，可以优先于票数直接选它。 */
const OPEN_CLEAR = 14;

/** 默认要跑出的距离（格）。旧值 6 格不够：尸群推进比人跑得快时等于原地踏步。 */
const ESCAPE_DISTANCE = 16;

/** 找落点时在目标距离上打几个候选点（近一点的先试）。 */
const GOAL_FRACTIONS = [1, 0.85, 0.7, 0.5];

/* ── 挑方位避让（第 3 代）的常数 ──────────────────────────────── */

/** 只看这么近的真威胁（米）：更远的等走到跟前再算，否则整片街区都在躲。 */
const AVOID_RANGE = 12;
/** 落点离最近的真威胁有这么远，就算「没朝僵尸堆里走」，不必偏。 */
const AVOID_SAFE_CLEAR = 6;
/** 偏转候选（转几个 45°）：45° 优先，实在不行才 90° —— 掉头不在考虑范围内。 */
const AVOID_TURNS = [1, -1, 2, -2];
/** 打分权重：净空（米）为主，朝目标推进的格数为辅。 */
const AVOID_PROGRESS_WEIGHT = 0.5;
/** 扇区净空只做平局时的参考，权重刻意压得很低。 */
const AVOID_OPEN_WEIGHT = 0.3;
/** 这一脚至少要朝目标推进这么多格，才算「仍朝目标推进」。 */
const AVOID_MIN_PROGRESS = 0.5;
/** 目标方位 ±45° 之内算「正对着走」（罗盘量化后就是隔 0 或 1 个 45°）。 */
const WEDGE_HALF_TURNS = 1;
/** 落点净空按 10 格封顶，免得「空地」把「避开僵尸」压过去。 */
const AVOID_OPEN_CAP = 10;

/** 同一个方向连着这么多次被僵尸打断，就降权。 */
const STOP_LIMIT = 2;
/** 降权记忆的有效期（毫秒）：4 分钟，换个街区就该忘掉上一个街区的僵尸。 */
const STOP_MEMORY_MS = 240000;

function distanceOf(zombie) {
  const distance = Number(zombie && zombie.distance);
  return Number.isFinite(distance) ? distance : Infinity;
}

function listOf(zombies) {
  return Array.isArray(zombies) ? zombies : [];
}

function toNumber(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 这只僵尸算不算真实威胁。 */
export function isHostile(zombie) {
  if (!zombie) return false;
  if (zombie.targetsPlayer === true) return true;
  if (zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

export function hostileOf(zombies) {
  return listOf(zombies).filter(isHostile);
}

/** 隔墙/隔窗的那些，只用来给提示。 */
export function blockedOf(zombies) {
  return listOf(zombies).filter((zombie) => !isHostile(zombie));
}

/** 真实威胁里最近的一只。没有威胁时 distance = Infinity、zombie = null。 */
export function realNearest(zombies) {
  let zombie = null;
  let distance = Infinity;
  for (const candidate of hostileOf(zombies)) {
    const value = distanceOf(candidate);
    if (value < distance) {
      zombie = candidate;
      distance = value;
    }
  }
  return { zombie: zombie, distance: distance };
}

/** 隔墙僵尸里最近的那只的直线距离；一只都没有时返回 Infinity。 */
export function blockedNearest(zombies) {
  let distance = Infinity;
  for (const zombie of blockedOf(zombies)) {
    const value = distanceOf(zombie);
    if (value < distance) distance = value;
  }
  return distance;
}

/** 有没有僵尸真的贴着身子（够得到，或者同一空间里 1.2 格内）。 */
export function touching(zombies) {
  for (const zombie of hostileOf(zombies)) {
    if (zombie.meleeReachable === true) return true;
    if (distanceOf(zombie) < MELEE_RANGE) return true;
  }
  return false;
}

/* ══ 第 63 代：室内 + 威胁全部隔墙 → 不许把人从屋里拽出去 ═══════════════
 *
 * 判据的现场证据与取舍见文件头「第 63 代」那一节；这里只写口径。
 * 反射层（reflex/guard.js）只许调 indoorVerdict / indoorSafe / walledOff，
 * 不许自己另写一份「肉眼看着像隔墙」。
 */

/**
 * 贴身硬线（米）的唯一来源：lib/reach（扁平命名空间，见 knowledge/lib_namespace.md）。
 * 取用顺序：lib.reach.armReach() → lib.armReach() → lib.ARM_REACH。
 * 一条都取不到 → NaN，调用方按「就当贴身」处理（只许往严的方向失效）。
 */
function armLineOf() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return NaN;

  const nested = ns.reach && typeof ns.reach === "object" ? ns.reach : null;
  if (nested !== null && typeof nested.armReach === "function") {
    const value = Number(nested.armReach());
    if (Number.isFinite(value) && value > 0) return value;
  }
  if (typeof ns.armReach === "function") {
    const value = Number(ns.armReach());
    if (Number.isFinite(value) && value > 0) return value;
  }
  const flat = Number(ns.ARM_REACH);
  if (Number.isFinite(flat) && flat > 0) return flat;

  return NaN;
}

/**
 * 这个距离是不是落在贴身硬线以内。
 *
 * 两处「不知道」都按「贴身」处理（= 不放宽安全线）：
 *   · 距离读不出来 —— 说不清就别声称安全；
 *   · 硬线的值读不出来（病态加载顺序）—— 同上。
 * 这条函数只服务于「不许放宽贴身那一档」，缺数据的代价必须落在「继续撤离」这一侧。
 */
function insideArmReach(distance, line) {
  const value = Number(distance);
  if (!Number.isFinite(value)) return true;
  const limit = Number(line);
  if (!Number.isFinite(limit) || limit <= 0) return true;
  return value <= limit;
}

/**
 * ★ 一只僵尸算不算「被墙挡着」——第 63 代的口径，按顺序判，命中即返回。
 *
 *   ① meleeReachable === true             → 不算（伸手就够得到）
 *   ② sameRoom === true                   → 不算（同一间房，躲不掉）
 *   ③ floor 与我所在的层不同               → **算**（别的楼层的直线距离咬不到人；
 *                                            第 62 代快照里混进过 floor:1 的僵尸）
 *   ④ sameBuilding === true               → 不算（它就在这栋楼里：走廊 / 隔壁房间，随时能摸过来）
 *   ⑤ visible === false                   → **算**（视线被切断 —— 这是引擎给的实证，
 *                                            进屋关门那一帧的三只里有两只就是这个字段）
 *   ⑥ visible === true 且距离 <= 贴身硬线  → 不算（嘴贴在窗外也算贴脸，一寸不让）
 *   ⑦ sameBuilding === false              → **算**（它在楼外，墙在我和它之间）
 *   ⑧ 其余（字段缺失 / 说不清）            → 不算（缺数据不许声称安全）
 *
 * floor 传的是**我自己所在的层**（raw.state.z）；读不到就跳过第 ③ 条。
 */
export function walledOffZombie(zombie, floor) {
  if (!zombie) return false;
  if (zombie.meleeReachable === true) return false;
  if (zombie.sameRoom === true) return false;

  const here = Number(floor);
  const there = Number(zombie.floor);
  if (Number.isFinite(here) && Number.isFinite(there) && there !== here) return true;

  if (zombie.sameBuilding === true) return false;
  if (zombie.visible === false) return true;
  if (zombie.visible === true && insideArmReach(zombie.distance, armLineOf())) return false;
  if (zombie.sameBuilding === false) return true;
  return false;
}

/** 一句人话，直接可以进浮字 / 账本。 */
function indoorWhyText(indoor, walled, open, nearestWalled, nearestOpen) {
  if (indoor !== true) return "室外";
  const parts = ["室内"];
  if (walled > 0) {
    const near = Number.isFinite(nearestWalled) ? (Math.round(nearestWalled * 10) / 10).toFixed(1) : "";
    parts.push("墙外 " + walled + " 只" + (near === "" ? "" : "(最近 " + near + " 米)"));
  }
  if (open > 0) {
    const near = Number.isFinite(nearestOpen) ? (Math.round(nearestOpen * 10) / 10).toFixed(1) : "";
    parts.push("能摸到 " + open + " 只" + (near === "" ? "" : "(最近 " + near + " 米)"));
  }
  return parts.join("，");
}

/**
 * ★★ 第 63 代的核心裁决：**人在屋里，而且所有威胁都被墙挡着。**
 *
 * 返回 { indoor, safe, walled, open, nearestWalled, nearestOpen, line, why }：
 *   · indoor        —— raw.state.isOutside === false（只有明确「在室内」才谈得上安全窗口）；
 *   · safe          —— indoor 且 **open === 0**（一只「能摸到我」的都没有）；
 *   · walled / open —— 隔墙的只数 / 没被墙挡着的只数；
 *   · nearestWalled / nearestOpen —— 两类的最近距离（米），没有就是 Infinity；
 *   · line          —— 这次判据用的贴身硬线（取自 lib/reach，黑盒对账用）；
 *   · why           —— 一句人话。
 *
 * safe === true 的含义只有一个：**这一档不许再发撤离/外出的位移**，
 * 让技能去翻柜子、去搬东西、去包扎 —— 那正是进屋关门这个动作换来的窗口。
 * 它绝不表示「安全了，可以取消贴身保命」：贴身那一档由调用方用它自己的
 * 1.7 米分支先判完（同一个数字，来自 lib/reach），本函数只是不参与那一档。
 */
export function indoorVerdict(raw) {
  const root = raw || {};
  const state = root.state || {};
  const indoor = state.isOutside === false;
  const floor = Number(state.z);
  const zombies = listOf(state.nearestZombies);
  const line = armLineOf();

  let walled = 0;
  let open = 0;
  let nearestWalled = Infinity;
  let nearestOpen = Infinity;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!zombie) continue;
    const distance = distanceOf(zombie);
    if (walledOffZombie(zombie, floor) === true) {
      walled += 1;
      if (distance < nearestWalled) nearestWalled = distance;
    } else {
      open += 1;
      if (distance < nearestOpen) nearestOpen = distance;
    }
  }

  return {
    indoor: indoor,
    safe: indoor === true && open === 0,
    walled: walled,
    open: open,
    nearestWalled: nearestWalled,
    nearestOpen: nearestOpen,
    line: line,
    why: indoorWhyText(indoor, walled, open, nearestWalled, nearestOpen)
  };
}

/** 薄封装：**室内且威胁全部隔墙** 为 true。反射层的唯一入口之一。 */
export function indoorSafe(raw) {
  return indoorVerdict(raw).safe === true;
}

/**
 * 同一条判据的另一个名字（任务里出现过的两种写法都留一个，判定仍然只有一份）。
 * 语义完全等于 indoorSafe(raw)：现在**不该**发撤离 = true。
 */
export function walledOff(raw) {
  return indoorVerdict(raw).safe === true;
}

/**
 * 撤离方位：只躲真实威胁，隔墙的不参与计算（否则会被墙外僵尸往墙里推）。
 * 一只真实威胁都没有时返回 null——没有威胁就不该有撤退动作。
 * 注意：这里是「大致背向」，真正逃命请用 escapePlan()，它会核对墙壁和栅栏。
 */
export function retreatDirection(origin, zombies, fallback) {
  const hostile = hostileOf(zombies);
  if (hostile.length === 0) return null;
  const point = {
    x: Number(origin && origin.x) || 0,
    y: Number(origin && origin.y) || 0
  };
  return lib.awayFrom(point, hostile, fallback || "N");
}

/** 按距离从近到远排好、只留真实威胁，最多 CONSIDER_LIMIT 只。 */
export function nearestHostiles(zombies, limit) {
  const cap = Number.isFinite(Number(limit)) ? Number(limit) : CONSIDER_LIMIT;
  return hostileOf(zombies)
    .slice()
    .sort((left, right) => distanceOf(left) - distanceOf(right))
    .slice(0, cap);
}

/**
 * 一次完整的逃生计划。输入是本帧的 raw（读 state 和 sectors），返回：
 *   { dist, withZombies, nearest, dir, chosenBy, votes, corridor: null | {dir, clear} }
 *   - dir：真正要跑的方位；corridor 非空时表示「先沿这个扇区跑出去」。
 *   - chosenBy：vote（多数投票）/ squeeze（投票方向被堵，改走最空扇区）/ open（不挤，直接走最空扇区）。
 * 一只真实威胁都没有时返回 null。
 */
export function escapePlan(raw, options) {
  const opts = options || {};
  const root = raw || {};
  const state = root.state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const zombies = nearestHostiles(state.nearestZombies);
  if (zombies.length === 0) return null;

  const sectors = lib.asList(((root.sectors || {}).sectors));
  const mode = opts.mode === "sector" ? "sector" : "vote";
  const crowdRadius = Number.isFinite(Number(opts.crowdRadius)) ? Number(opts.crowdRadius) : 4;
  const distance = Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : ESCAPE_DISTANCE;

  // 1) 多数投票：谁从哪边压过来，就背向那一边。
  const votes = lib.awayVotes(origin, zombies);
  const voteDir = votes.length > 0 ? votes[0].dir : "N";
  const voteWeight = votes.length > 0 ? votes[0].weight : 0;
  const withZombies = zombies.filter((zombie) => distanceOf(zombie) <= crowdRadius);
  const squeeze = mode === "sector" || withZombies.length >= 2;

  // 2) 票数太分散（等于被四面八方围住）或投票方向本身就撞墙 → 改看净空。
  const openest = lib.openestSector(sectors, { minClear: BLOCKED_CLEAR });
  const votedClear = lib.clearDistanceOf(sectors, voteDir);
  const voteBlocked = votedClear !== null && votedClear < BLOCKED_CLEAR;
  const scattered = votes.length >= 2 && votes[1].weight <= voteWeight * 1.06;
  const voteWeak = votedClear === null && openest !== null;

  let dir = voteDir;
  let chosenBy = "vote";
  if (openest && (voteBlocked || scattered || voteWeak || squeeze)) {
    const openClear = Number(openest.clearDist);
    // 最空的扇区确实比投票方向开阔时才改道；否则不为了「空」而跑进僵尸堆。
    if (voteBlocked || scattered || voteWeak || openClear > 5) {
      dir = String(openest.dir || voteDir).toUpperCase();
      chosenBy = squeeze ? "squeeze" : "open";
    }
  }

  // 3) nav_goto 的落点必须落在同一个扇区里，否则会被墙吃掉、导航直接失败。
  const corridor = sectors.length === 0 ? null : { dir: dir, clear: lib.clearDistanceOf(sectors, dir) };
  return {
    dist: distance,
    withZombies: withZombies.length,
    nearest: zombies.length > 0 ? distanceOf(zombies[0]) : Infinity,
    dir: dir,
    chosenBy: chosenBy,
    votes: votes,
    corridor: corridor
  };
}

/**
 * 逃跑落点。走廊够长就顺着跑满 `dist` 格；只有短走廊时贴着尽头减速停住，
 * 不会因为一次走不到 16 格就直接放弃（nav_goto 超距离会报 nav_failed）。
 */
export function escapeGoal(state, plan) {
  const origin = { x: Number(state && state.x) || 0, y: Number(state && state.y) || 0 };
  const unit = lib.unitVector(plan && plan.dir);
  const wanted = Number(plan && plan.dist) > 0 ? Number(plan.dist) : ESCAPE_DISTANCE;
  const clear = plan && plan.corridor ? Number(plan.corridor.clear) : NaN;
  const usable = Number.isFinite(clear) ? Math.min(wanted, Math.max(1, clear - 1)) : wanted;
  for (const fraction of GOAL_FRACTIONS) {
    const reach = usable * fraction;
    if (reach < 1) continue;
    const x = Math.round(origin.x + unit.x * reach);
    const y = Math.round(origin.y + unit.y * reach);
    if (x !== Math.round(origin.x) || y !== Math.round(origin.y)) return { x: x, y: y };
  }
  return {
    x: Math.round(origin.x + unit.x * usable),
    y: Math.round(origin.y + unit.y * usable)
  };
}

/* ── 挑方位：仍朝目标，但别朝僵尸堆里走（第 3 代）──────────────── */

/** 脚下这一格。取不到就写 0，绝不拼出 NaN。 */
function positionOf(raw) {
  const state = (raw || {}).state || {};
  return { x: toNumber(state.x, 0), y: toNumber(state.y, 0) };
}

/** 僵尸的绝对坐标；快照里什么都没带就返回 null（没有坐标就没法算落点净空）。 */
function coordsOf(zombie) {
  if (!zombie) return null;
  const x = Number(zombie.x);
  const y = Number(zombie.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

/** 两个罗盘方位之间隔几个 45°（0..4）。 */
function compassGap(left, right) {
  const a = lib.compassIndex(left);
  const b = lib.compassIndex(right);
  const diff = ((a - b) % 8 + 8) % 8;
  return diff > 4 ? 8 - diff : diff;
}

/** 落点到最近那一只威胁的距离（米）；名单为空就是 Infinity。 */
function clearanceOf(threats, point) {
  let best = Infinity;
  for (const threat of threats) {
    const distance = lib.distanceBetween(point, threat);
    if (distance < best) best = distance;
  }
  return best;
}

/** 扇区净空：raw.sectors 既可能是数组，也可能是带 .sectors 的盒子。取不到返回 null。 */
function sectorClearOf(raw, dir) {
  const box = (raw || {}).sectors;
  const entries = Array.isArray(box) ? box : lib.asList(box && box.sectors);
  if (entries.length === 0) return null;
  const clear = lib.clearDistanceOf(entries, dir);
  return Number.isFinite(clear) ? clear : null;
}

/** 空地的加分：只认扇区净空，压到 10 格封顶，永远压不过「避开僵尸」这一项。 */
function opennessOf(raw, dir) {
  const clear = sectorClearOf(raw, dir);
  if (clear === null) return 0;
  return Math.min(clear, AVOID_OPEN_CAP) * AVOID_OPEN_WEIGHT;
}

/** 一段的落点：脚下 + 方位单位向量 × 本段格数。 */
function landingOf(origin, dir, span) {
  const unit = lib.unitVector(dir);
  return { x: origin.x + unit.x * span, y: origin.y + unit.y * span };
}

/** 12 米内、带坐标的真威胁，按离脚下由近到远排好，最多 CONSIDER_LIMIT 只。 */
function threatsAround(raw, origin) {
  const out = [];
  for (const zombie of hostileOf(((raw || {}).state || {}).nearestZombies)) {
    const coords = coordsOf(zombie);
    if (!coords) continue;
    const distance = lib.distanceBetween(origin, coords);
    if (!Number.isFinite(distance)) continue;
    out.push({
      x: coords.x,
      y: coords.y,
      distance: distance,
      knockedDown: zombie.knockedDown === true
    });
  }
  out.sort((left, right) => left.distance - right.distance);
  return out.slice(0, CONSIDER_LIMIT);
}

/**
 * 这一段该朝哪边走：仍然朝 goal 推进，但落点要离开尸群。
 *
 * 返回 null = 照旧走「我 → 目标」的直线方位，不必偏。返回非 null 时：
 *   { base, turn, dir, span, landing, clearance, baseClearance, wedgeCount, wedgeNearest, baseDemoted }
 *   - turn 一定是 ±1 或 ±2（0 表示不偏，那就返回 null 了）。
 *
 * 判据（三道门，缺一不可）：
 *   ① 目标方位 ±45° 之内有真威胁，且它离脚下不到 12 米 —— 我们正对着它走；
 *   ② 正对着走这一脚的落点，离最近的真威胁不到 6 米 —— 会从它身边擦过去；
 *   ③ 存在一个偏转方位：落点更空，且这一脚仍朝目标推进至少 0.5 格。
 * 另一条独立入口：base 这个方向已经被「僵尸打断」降权（连着两次），
 * 这时只要有一个没被降权、且仍朝目标推进的偏转，就走偏的这一条。
 */
export function avoidBearing(raw, goal, options) {
  const opts = options || {};
  const origin = positionOf(raw);
  const target = { x: Number(goal && goal.x), y: Number(goal && goal.y) };
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) return null;

  const remaining = lib.distanceBetween(origin, target);
  if (!(remaining > 0.5)) return null;

  const spanValue = toNumber(opts.span, 1);
  const span = Math.min(20, Math.max(1, spanValue));
  const range = Number.isFinite(Number(opts.range)) ? Number(opts.range) : AVOID_RANGE;
  const safeClear = Number.isFinite(Number(opts.safeClear)) ? Number(opts.safeClear) : AVOID_SAFE_CLEAR;
  const tickMs = Number(opts.tickMs);
  const demoted = demotedDirs(tickMs);

  const threats = threatsAround(raw, origin);
  if (threats.length === 0) return null;

  const base = lib.bearingBetween(origin, target);

  // ① 目标方位 ±45° 之内、12 米内的真威胁：我们正对着它走。
  let wedgeCount = 0;
  let wedgeNearest = Infinity;
  for (const threat of threats) {
    if (threat.distance > range) continue;
    const bearing = lib.compassOf(threat.x - origin.x, threat.y - origin.y);
    if (compassGap(bearing, base) > WEDGE_HALF_TURNS) continue;
    wedgeCount += 1;
    if (threat.distance < wedgeNearest) wedgeNearest = threat.distance;
  }
  if (wedgeCount === 0) return null;

  const baseDemoted = demoted[base] === true;

  // ② 正对着走的落点离尸群还有 6 米以上，就没必要为了空而绕路。
  const baseLanding = landingOf(origin, base, span);
  const baseClear = clearanceOf(threats, baseLanding);
  if (!baseDemoted && baseClear >= safeClear) return null;

  const baseProgress = remaining - lib.distanceBetween(baseLanding, target);
  const baseScore = baseClear
    + baseProgress * AVOID_PROGRESS_WEIGHT
    + opennessOf(raw, base);

  // ③ 在「仍朝目标推进」的偏转里，挑落点最空的那一条。
  let best = null;
  for (const turn of AVOID_TURNS) {
    const dir = lib.compassTurn(base, turn);
    if (demoted[dir] === true) continue;
    const landing = landingOf(origin, dir, span);
    const progress = remaining - lib.distanceBetween(landing, target);
    if (!(progress > AVOID_MIN_PROGRESS)) continue;
    const clear = clearanceOf(threats, landing);
    const score = clear + progress * AVOID_PROGRESS_WEIGHT + opennessOf(raw, dir);
    if (best === null || score > best.score) {
      best = {
        score: score,
        turn: turn,
        dir: dir,
        landing: landing,
        clear: clear,
        progress: progress
      };
    }
  }
  if (best === null) return null;

  // 没被降权时，偏过去必须真的更空；被降权时任何一条仍朝目标的偏转都胜过它。
  if (!baseDemoted && best.score <= baseScore) return null;

  return {
    base: base,
    turn: best.turn,
    dir: best.dir,
    span: span,
    landing: { x: Math.round(best.landing.x), y: Math.round(best.landing.y) },
    clearance: lib.roundNumber(best.clear, 1),
    baseClearance: lib.roundNumber(baseClear, 1),
    progress: lib.roundNumber(best.progress, 1),
    wedgeCount: wedgeCount,
    wedgeNearest: Number.isFinite(wedgeNearest) ? lib.roundNumber(wedgeNearest, 1) : Infinity,
    baseDemoted: baseDemoted
  };
}

/* ── 「这个方向被僵尸打断过几次」的账本（第 3 代）───────────────── */

/** dir → { count, at }。at 是 raw.tick（毫秒），取不到 0 就永不过期。 */
const stopLedger = Object.create(null);

function compassKeyOf(dir) {
  const text = String(dir === undefined || dir === null ? "" : dir).toUpperCase();
  return text === "" ? "" : text;
}

function clockOf(tickMs) {
  const value = Number(tickMs);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function expiredEntry(entry, nowMs) {
  if (!entry) return true;
  if (!(entry.at > 0) || !(nowMs > 0)) return false;
  return nowMs - entry.at > STOP_MEMORY_MS;
}

/**
 * 记一笔：这个方向走到一半被僵尸打断了（贴到身上、或这一脚结束时最近威胁已在 3 米内）。
 * 返回这个方向现在连续被打断了几次。连着到 STOP_LIMIT 次就该降权。
 */
export function noteZombieStop(dir, tickMs) {
  const key = compassKeyOf(dir);
  if (key === "") return 0;
  const now = clockOf(tickMs);
  const previous = stopLedger[key];
  const carried = expiredEntry(previous, now) ? 0 : Number(previous && previous.count) || 0;
  const entry = {
    count: carried + 1,
    at: now > 0 ? now : Number(previous && previous.at) || 0
  };
  stopLedger[key] = entry;
  return entry.count;
}

/** 这个方向干干净净走完了一段：连续计数清零（「连续」才算数）。 */
export function noteCleanLeg(dir, tickMs) {
  const key = compassKeyOf(dir);
  if (key === "") return;
  stopLedger[key] = { count: 0, at: clockOf(tickMs) };
}

/** 这个方向现在连续被打断了几次；过期或没记过都是 0。 */
export function demotionCount(dir, tickMs) {
  const key = compassKeyOf(dir);
  if (key === "") return 0;
  const entry = stopLedger[key];
  if (expiredEntry(entry, clockOf(tickMs))) return 0;
  return Number(entry && entry.count) || 0;
}

/** 现在该降权的方向：{ NW: true, ... }。只含连续被打断 ≥ STOP_LIMIT 次、且没过期的。 */
export function demotedDirs(tickMs) {
  const now = clockOf(tickMs);
  const out = {};
  for (const key of Object.keys(stopLedger)) {
    const entry = stopLedger[key];
    if (expiredEntry(entry, now)) continue;
    if ((Number(entry && entry.count) || 0) >= STOP_LIMIT) out[key] = true;
  }
  return out;
}
