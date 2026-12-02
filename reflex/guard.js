/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 立刻跑，方向/落点/开关全部取自 lib.flee。
 *  2) 跑不动（撤离刚被驳回） → 换成脱身姿态，别拿同一个动作反复撞墙。
 *  3) 流血且真的安全（8 格外）+ 身上有敷料 → 包扎。没有敷料就别白下令。
 *  4) 流血 + 安全 + 一件敷料都没有 → 主动去找（run_skill find_dressing），不许站着流血。
 *  5) 正在找敷料而僵尸进了 8 米 → 立刻放弃找，先跑。逃跑永远排第一。
 *  6) 血量见底时，「离僵尸远点」高于一切，包括包扎和找敷料。
 *     —— 但这一条有个前提，见第 10 代：**撤离得真的能走成**。
 *  7) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  8) 敷料快失效 → 换绷带（绷带寿命掉到 0 伤口会重新敞开）。
 *  9) 包扎这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 * 10) 伤口已经不流血了，就别再拿「处理伤口」占着身体（见第 11 代）。
 * 11) 耐力见底时不许派找布料的活：那不是救人，是让人走两步就趴下（见第 11 代）。
 *
 * ── 血债记录 ────────────────────────────────────────────────
 * 第 3 代：贴身 8 分钟被啃死。每帧下的逃跑令都不同（6 / 16 / 4 格，方向算法三套），
 *         4Hz 互相取消，位移永远被打断。→ 逃跑参数统一到 lib.flee。
 * 第 4 代：同上但更致命的一层被看清了——桥的导航护栏在 2.8 格内有站立僵尸时
 *         直接 nav_failed blocked_by_zombies，navGuard.interrupts 累计 108 次，
 *         18.56 格一步没走，人从 0.49m 被咬到 0。
 *         → 撤离必须 nav_goto + threatGuard:false / bleedGuard:false（见 lib.flee）。
 *         → 连这个也被驳回时，说明身体被僵尸卡住了，此时该换「脱身」姿态。
 * 第 6 代：这个「被驳回」的判据把 **nav_arrived 也算成了失败**（reason 里含 "nav"）。
 *         于是刚跑到安全处就被判跑不动、切脱身姿态站桩；
 *         而真正被堵死的 blocked_by_zombies 反而不匹配、判不成失败。
 *         → 判据统一交给 lib.flee.navFailure：认 fail/block/unreach/stuck/timeout/interrupt，
 *           见到 arriv/reach/ok/done 一律当成功。
 * 第 8 代：Jared Huey 双伤流血，背包里一件能包扎的都没有，而 guard 只在 supply.dressing
 *         为 true 时才下令，于是整段时间一声不响，人一直流血到差点死。
 *         → 新增第 4 条：流血 + 8 米内没有真实威胁 + 零敷料 → run_skill find_dressing。
 *
 * ── 第 10 代：撤离死锁 ────────────────────────────────────────
 * 现场：Jared Huey 左手 + 右前臂两处未包扎流血、零敷料，血量 40% → 26% → 23.6%，
 *       疼痛 67，二十多分钟**一步没挪**；navGuard.interrupts 累计 130+，
 *       lastRelease 一直是 preempted。
 * 根因不是方向算法，是**这一条把自己锁死了**：
 *   「血量 ≤ 40 且 12 米内有僵尸 → 撤离」在这一带永远成立（街区常驻 50+ 僵尸，
 *   12 米判据等于恒真）。于是每帧都下一个新的撤离令，每下一个就顶掉身体上
 *   正在跑的一切——包括 find_dressing 的第 1 步。撤离令顶掉撤离令，
 *   位移永远走不出第一步，伤口永远没人处理。**这不是逃跑，是原地打转。**
 * → 一、撤离前先问一句「撤离还走得成吗」：lib.flee.escapeStalled 读
 *      navGuard.interrupts 的窗口增量 / 累计值，以及 lastRelease 是不是
 *      nav_* / preempted / blocked 这类顶掉与驳回。走不成就**放弃撤离分支**。
 *   二、放弃撤离时改做真正能救命的事：有敷料就 bandage，有可撕布料就 make_bandage，
 *      什么都没有就 find_dressing。伤口是当下唯一在杀人的东西。
 *   三、这个决定带 STICKY_TREAT_MS（18 秒，硬下限 15 秒）的粘性窗口：
 *      窗口内 guard 绝不再下发撤离令，绝不把自己的处理令顶掉。
 *      只有「僵尸真的 meleeReachable（引擎的贴身判据，不是直线距离）
 *      且血量 ≤ 15」才重新抢回身体逃跑——那才是真的要被咬死了。
 *   四、窗口内重新下发处理令必须先确认身体是空的（没有意图、手上没活），
 *      且距上次下发至少 TREAT_RETRY_MS：4Hz 重启同一个技能，
 *      和当年「每帧下一个不同的逃跑令」是同一类错误，只会让技能一步都走不完。
 *
 * ── 第 11 代（本次改的）：粘性窗口把自己也锁死了 ──────────────────
 * 现场：Jared Huey 血量 22.6 → 22.7（**在回升**），state.injuries 里 ForeArm_R
 *       仍然 bleeding=true，但 bleedingTime 已经是 0；endurance 一直是 0。
 *       而 guard 仍然每 4 秒下发一次 hold_find_dressing，把人工下的 nav_goto
 *       一路顶掉，人卡在荒野里回不了城。
 * 两条根因，都是「窗口判据太粗」：
 *   一、窗口只认 wound.bleeding 这个布尔。可引擎的 bleeding 标记在伤口不再渗血之后
 *      还会留一阵子，真正的判据是 bleedingTime > 0（还在流）或血量确实在降。
 *      血量在回升的时候还派「找敷料」，抢的是一具已经不需要救的身体。
 *   二、窗口里完全没看耐力。endurance = 0 时派 find_dressing，
 *      技能走出去第一步就废，等于把身体钉在原地，还顺手顶掉人工指令。
 * → 一、窗口只在「伤口真的在掉血」时成立：存在 bleedingTime > 0 的伤口，
 *      或最近 HEALTH_DROP_WINDOW_MS（10 秒）内 bodyHealth 有下降（见 healthDropping）。
 *      bleeding=true 但 bleedingTime 归零、血量也不再下降 → 立刻 clearTreatHold，
 *      当帧就正常让路，后面所有分支照常求值。
 *   二、窗口内重新下发处理令（以及第 4 条主动找敷料）之前，必须 endurance ≥ 0.15，
 *      否则返回空动作原地等体力回来，绝不再发 run_skill。
 *      —— 耐力会站着慢慢回，等它回来比派一个走不动的技能快得多。
 */

/** 一只有多远才算可以停下来包扎 / 找敷料。 */
const TREAT_RANGE = 8;
/** 血量低于这个值、附近还有僵尸时，不包扎，先跑——前提是撤离真的走得成。 */
const CRITICAL_HEALTH = 40;
/** 血量低于这个值、附近还有僵尸时，连吃喝都不做。 */
const PANIC_HEALTH = 25;
/** 撤离被驳回多久之内算「刚刚撞过墙」，这时改换姿态而不是重复同一个动作。 */
const REJECT_WINDOW_MS = 2500;

/** 上一次「去找敷料」之后，这么长时间之内不重复下发，也不去碰身体。 */
const SEARCH_GRACE_MS = 20000;
/** 流血且零敷料持续这么久、身体又被别人占着，才值得把它抢过来。 */
const SEARCH_ESCALATE_MS = 15000;

/** 粘性处理窗口：一旦判定撤离走不通，这么久之内不许任何撤离令把处理令顶掉。 */
const STICKY_TREAT_MS = 18000;
/** 窗口内重新下发处理令的最小间隔（身体必须是空的，否则不动）。 */
const TREAT_RETRY_MS = 4000;
/** 只有血量掉到这个值以下、并且僵尸真的够得到，才允许抢回身体逃跑。 */
const ESCAPE_OVERRIDE_HEALTH = 15;

/** 血量观测窗口：这么久之内血量有下降，才算伤口真的还在掉血。 */
const HEALTH_DROP_WINDOW_MS = 10000;
/** 血量下降多少才算「在掉血」。血量按 0.1 粒度走，任何可见下降都算。 */
const HEALTH_DROP_EPS = 0.05;
/** 血量样本保留多久（比观测窗口略长，够 prune 就行）。 */
const HEALTH_HISTORY_MS = 12000;
/** 样本条数上限：4Hz × 12 秒 ≈ 48，留一倍余量。 */
const MAX_HEALTH_SAMPLES = 96;

/** 耐力下限：低于这个值不许派任何「找布料 / 撕衣服」这类要走路的活。 */
const MIN_ENDURANCE = 0.15;

/**
 * 跨帧记忆。mem 不保证持久（见 idle.js 的教训），所以模块级留一份兜底，
 * 两边都写、先读 mem：热加载丢掉记忆最多是多搜一趟，不会变成每帧重启技能。
 */
const fallbackMemory = {
  dressingBleedSince: null,
  dressingSearchAt: null,
  treatHoldUntil: null,
  treatHoldCount: 0,
  treatRetryAt: null,
  healthPrev: null
};

/**
 * 血量样本。粘性窗口要不要成立，靠它判断「还在不在掉血」。
 * 热加载会清空这份历史，代价只是这一帧判不出下降——绝不该因此误开窗口，
 * 因为窗口还要求存在 bleedingTime > 0 的伤口。
 */
const healthSamples = [];

function recall(mem, key) {
  if (mem && typeof mem === "object") {
    const fromMem = Number(mem[key]);
    if (Number.isFinite(fromMem)) return fromMem;
  }
  const fromModule = Number(fallbackMemory[key]);
  return Number.isFinite(fromModule) ? fromModule : null;
}

function remember(mem, key, value) {
  const next = Number.isFinite(Number(value)) ? Number(value) : null;
  fallbackMemory[key] = next;
  if (mem && typeof mem === "object") mem[key] = next;
  return next;
}

/** 撤离动作与方向：统一走 lib.flee。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  // 注册延迟时的兜底：方向别走「背向即最优」的死角，步长别只挪半步，护栏要关。
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const hostile = zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
  const dir = lib.awayFrom(
    { x: Number(state.x) || 0, y: Number(state.y) || 0 },
    hostile.length > 0 ? hostile : zombies,
    "N"
  );
  const unit = lib.unitVector(dir);
  return {
    name: "nav_goto",
    params: {
      x: Math.round((Number(state.x) || 0) + unit.x * 20),
      y: Math.round((Number(state.y) || 0) + unit.y * 20),
      z: Number(state.z) || 0,
      run: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false
    }
  };
}

/** 真实威胁距离：只认 lib.flee / lib.threats 的判据，隔墙的不参与。 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number") return threats.hostileNearest;
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") return shared.nearestOf(raw);
  return typeof threats.nearest === "number" ? threats.nearest : Infinity;
}

/**
 * 僵尸是不是真的伸手就够得到。只认引擎的 meleeReachable：
 * 墙那边、街对面、隔窗的直线距离一律不算——这条判据会用来抢回身体，
 * 用直线距离就是在没有僵尸的地方把人从绷带上拽起来。
 */
function meleeNow(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.meleeContact === "function") return shared.meleeContact(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  for (const zombie of zombies) {
    if (zombie && zombie.meleeReachable === true) return true;
  }
  return false;
}

/**
 * 撤离到底还走不走得成。优先 lib.flee.escapeStalled；
 * 取不到时用同口径的本地副本（窗口增量 + 累计值 + 顶掉类 lastRelease）。
 */
function stalledNow(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.escapeStalled === "function") {
    const value = shared.escapeStalled(raw);
    if (value && typeof value === "object") return value;
  }
  const control = (raw || {}).control || {};
  const meter = control.navGuard || {};
  const total = Number(meter.interrupts);
  const release = control.lastRelease || {};
  const reason = String(release.reason || "").toLowerCase();
  const hot = reason !== "" && !/arriv|reach|ok|done|complet/.test(reason)
    && /nav|block|fail|stuck|unreach|timeout|interrupt|preempt|reject/.test(reason);
  const chronic = Number.isFinite(total) && total >= 60;
  return { stalled: chronic || hot, gain: 0, worst: 0, chronic: chronic, hot: hot, interrupts: Number.isFinite(total) ? total : null };
}

function pinnedNow(view, raw) {
  if (view && view.signals && typeof view.signals.pinned === "boolean") return view.signals.pinned;
  const shared = lib.flee;
  if (shared && typeof shared.pinned === "function") return shared.pinned(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  for (const zombie of zombies) {
    if (!zombie) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < 1.5
      && (zombie.targetsPlayer === true || (zombie.sameBuilding === true && zombie.sameRoom === true))) {
      return true;
    }
  }
  return false;
}

/** 这条 release 理由是不是真的「没走到」：到达、抵达、完成都不算（本地兜底副本）。 */
function looksLikeFailure(reason) {
  const text = String(reason || "").toLowerCase();
  if (text === "") return false;
  if (/arriv|reach|ok|done|complet/.test(text)) return false;
  return /fail|block|unreach|stuck|no_path|nopath|timeout|interrupt/.test(text);
}

/**
 * 上一次撤离是被导航层驳回的吗？（nav_failed / blocked_by_zombies / interrupted …）
 * nav_arrived 是成功，绝不能再被当成撞墙。
 */
function recentlyRejected(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.navFailure === "function") {
    return shared.navFailure(raw, REJECT_WINDOW_MS);
  }
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  if (!looksLikeFailure(release.reason)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= REJECT_WINDOW_MS;
}

/** 跑不动时换脱身姿态：贴着僵尸硬挤是挤不出去的。 */
function peelAction() {
  return { name: "combat_stance", params: { stance: "peel_retreat" } };
}

function bleedingWounds(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.filter((wound) => wound.bleeding && !wound.bandaged);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/** 身体是不是正忙着手上的活。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  return status !== "" && status !== "idle";
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

/**
 * 耐力。感知层投影优先，取不到就退回原始 state.endurance。
 * 拿不到数值时返回 null —— 缺数据不能当成「没体力」，否则会把人永久钉在原地。
 */
function enduranceOf(view, raw) {
  const fromView = Number(vitalsOf(view).endurance);
  if (Number.isFinite(fromView)) return fromView;
  const fromState = Number(((raw || {}).state || {}).endurance);
  return Number.isFinite(fromState) ? fromState : null;
}

/**
 * 伤口到底还在不在掉血。引擎的 bleeding 标记在不再渗血之后还会留一阵，
 * 所以这里只认两件事：
 *   · 存在 bleedingTime > 0 的伤口（还在流）；
 *   · 最近 HEALTH_DROP_WINDOW_MS 内 bodyHealth 有下降（还在失血）。
 */
function woundLosingBlood(view, raw) {
  const wounds = (view && view.signals && view.signals.wounds);
  if (Array.isArray(wounds) && wounds.length > 0) {
    for (const wound of wounds) {
      const time = Number(wound && wound.bleedingTime);
      if (Number.isFinite(time) && time > 0) return true;
    }
    return false;
  }
  const injuries = lib.asList(((raw || {}).state || {}).injuries);
  for (const wound of injuries) {
    const time = Number(wound && wound.bleedingTime);
    if (Number.isFinite(time) && time > 0) return true;
  }
  return false;
}

/** 最近 10 秒内血量有没有真的下降（回升、持平都不算）。 */
function healthDropping(mem, clock, health) {
  if (!Number.isFinite(health)) return false;
  let peak = -Infinity;
  for (const sample of healthSamples) {
    if (clock > 0 && sample.at > 0 && clock - sample.at > HEALTH_DROP_WINDOW_MS) continue;
    if (sample.value > peak) peak = sample.value;
  }
  if (Number.isFinite(peak) && peak - health >= HEALTH_DROP_EPS) return true;
  // 没有 tick 的时候退化成「和上一帧比」：宁可多开一次窗口，也不要错过真在流血的人。
  const previous = recall(mem, "healthPrev");
  if (previous !== null && previous - health >= HEALTH_DROP_EPS) return true;
  return false;
}

/** 记一帧血量，供下一帧判断「还在不在掉血」。 */
function noteHealth(mem, clock, health) {
  if (!Number.isFinite(health)) return;
  if (clock > 0) {
    healthSamples.push({ at: clock, value: health });
    while (healthSamples.length > 0 && clock - healthSamples[0].at > HEALTH_HISTORY_MS) {
      healthSamples.shift();
    }
    if (healthSamples.length > MAX_HEALTH_SAMPLES) {
      healthSamples.splice(0, healthSamples.length - MAX_HEALTH_SAMPLES);
    }
  }
  remember(mem, "healthPrev", health);
}

function supplyOf(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  let food = false;
  let drink = false;
  let dressing = false;
  for (const item of items) {
    if (item.equipped === true) continue;
    const foodData = item.food;
    if (foodData && foodData.rotten !== true && foodData.burnt !== true) food = true;
    const fluid = item.fluid;
    if (fluid && Number(fluid.amount) > 0) drink = true;
    const medical = item.medical;
    if (medical && medical.canBandage === true) dressing = true;
  }
  return { food: food, drink: drink, dressing: dressing };
}

/**
 * 身上有没有能直接用来包扎的东西。
 * 优先用感知层的统一投影（signals.supply，名字特征也算），取不到时才退回本地判断。
 */
function dressingAvailable(view, raw) {
  const supply = view && view.signals && view.signals.supply;
  if (supply && typeof supply.dressing === "number") return supply.dressing > 0;
  return supplyOf(raw).dressing;
}

/** 有几件能撕成布条的衣物（find_dressing / make_bandage 的次优路径）。 */
function clothAvailable(view) {
  const supply = view && view.signals && view.signals.supply;
  if (supply && typeof supply.cloth === "number") return supply.cloth > 0;
  return false;
}

/** 已经包上、但快要失效的绷带。 */
function fadingBandage(raw) {
  const state = (raw || {}).state || {};
  const wounds = Array.isArray(state.injuries) ? state.injuries : [];
  for (const wound of wounds) {
    if (wound.bandaged !== true) continue;
    const life = Number(wound.bandageLife);
    if (!Number.isFinite(life)) continue;
    if (life <= 0.9) return wound;
  }
  return null;
}

/** 找敷料：唯一落在技能层的补给链路（先包里找、再翻附近容器、最后兜一圈）。 */
function searchDressingAction() {
  return {
    name: "run_skill",
    params: {
      skill: "find_dressing",
      params: { maxDist: 5, maxSweep: 6, preferCloth: true }
    }
  };
}

/** 撕衣服做布条：find_dressing 拿不到敷料时的第二条路。 */
function makeBandageAction() {
  return {
    name: "run_skill",
    params: {
      skill: "make_bandage",
      params: { maxDist: 6, maxTakes: 3, tries: 4 }
    }
  };
}

/**
 * 粘性窗口里该做什么：伤口是当下唯一在杀人的东西。
 *   有敷料 → 直接包；有可撕布料 → 撕了再包；什么都没有 → 去找。
 * attempts 用来在「找敷料」和「撕衣服」之间轮换，别在一条死路上反复撞。
 */
function treatAction(view, raw, attempts) {
  if (dressingAvailable(view, raw)) {
    return { name: "bandage", params: { emergency: true } };
  }
  if (clothAvailable(view)) return makeBandageAction();
  const round = Number.isFinite(Number(attempts)) ? Number(attempts) : 0;
  if (round > 0 && round % 3 === 2) return makeBandageAction();
  return searchDressingAction();
}

/** 粘性处理窗口还有效吗。 */
function treatHoldActive(mem, clock) {
  const until = recall(mem, "treatHoldUntil");
  if (until === null) return false;
  if (!(clock > 0)) return true;
  return clock < until;
}

/** 开一个粘性窗口：从这一刻起 STICKY_TREAT_MS 之内不撤离。 */
function grantTreatHold(mem, clock) {
  const until = clock > 0 ? clock + STICKY_TREAT_MS : null;
  remember(mem, "treatHoldUntil", until);
  const count = recall(mem, "treatHoldCount");
  remember(mem, "treatHoldCount", (Number.isFinite(count) ? count : 0) + 1);
  // 新一轮窗口：允许立刻下发一次处理令。
  remember(mem, "treatRetryAt", null);
  return until;
}

function clearTreatHold(mem) {
  remember(mem, "treatHoldUntil", null);
  remember(mem, "treatHoldCount", 0);
  remember(mem, "treatRetryAt", null);
}

/**
 * 「流着血、身上又一件敷料都没有」这个状态已经持续多久（毫秒）。
 * 第一次看到就从现在起算，返回 0。
 */
function dressingBleedFor(mem, now) {
  const since = recall(mem, "dressingBleedSince");
  if (since === null) {
    remember(mem, "dressingBleedSince", now);
    return 0;
  }
  if (!(now > 0) || !(since > 0)) return 0;
  return Math.max(0, now - since);
}

export function step(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const pinned = pinnedNow(view, raw);
  const bleeding = bleedingWounds(view);
  const vitals = vitalsOf(view);
  const health = Number(vitals.health);
  const rejected = recentlyRejected(raw);
  const rawTick = Number((raw || {}).tick);
  const clock = Number.isFinite(rawTick) ? rawTick : 0;
  const melee = meleeNow(raw);
  const busy = busyDoing(raw);
  const intent = hasIntent(raw);
  const bodyFree = !intent && !busy;

  const endurance = enduranceOf(view, raw);
  const exhausted = endurance !== null && endurance < MIN_ENDURANCE;

  // 先把「还在不在掉血」判出来，再记本帧样本（自己不能算进自己的历史）。
  const losingByHealth = healthDropping(mem, clock, health);
  noteHealth(mem, clock, health);

  // 0) 唯一允许「抢回身体去逃跑」的情形：僵尸真的够得到，且血已经掉到要命的程度。
  //    这是粘性窗口的唯一例外——此时处理伤口已经没有意义了。
  if (melee && Number.isFinite(health) && health <= ESCAPE_OVERRIDE_HEALTH) {
    clearTreatHold(mem);
    return {
      interrupt: true,
      reason: "critical_melee_escape",
      action: rejected ? peelAction() : fleeAction(raw)
    };
  }

  // 撤离还走不走得成？走不成的撤离令不是逃跑，是原地打转。
  const stalled = stalledNow(raw);
  const lowHealth = Number.isFinite(health) && health <= CRITICAL_HEALTH;

  // 伤口是真的还在掉血吗？bleeding 标记不算数——ForeArm_R 那种 bleeding=true、
  // bleedingTime 已归零、血量还在回升的伤口，早就不需要有人替它抢身体了。
  const losingBlood = woundLosingBlood(view, raw) || losingByHealth;
  const treatWorthy = bleeding.length > 0 && losingBlood;

  // 撤离死锁：血量见底 + 伤口真的在掉血 + 撤离连续失败 → 放弃撤离，先处理伤口。
  if (!treatHoldActive(mem, clock) && lowHealth && treatWorthy && stalled.stalled) {
    grantTreatHold(mem, clock);
  }

  // ── 粘性处理窗口 ──────────────────────────────────────────
  // 窗口内 guard 绝不下发撤离令，也绝不把自己的处理令顶掉。
  if (treatHoldActive(mem, clock)) {
    if (!treatWorthy) {
      // 伤口不再流血（或已经处理干净）：窗口使命完成，当帧就让路，回到正常秩序。
      clearTreatHold(mem);
    } else {
      // 手上的活还没干完就绝不下新令——包扎、撕衣服都在这条线上被顶掉过。
      if (!bodyFree) {
        return { interrupt: false, action: null, reason: "treat_hold_waiting" };
      }
      // 耐力见底时派出去找敷料，人走出去第一步就废：原地等体力回来，别再发 run_skill。
      if (exhausted) {
        return { interrupt: false, action: null, reason: "treat_hold_exhausted" };
      }
      const retryAt = recall(mem, "treatRetryAt");
      if (retryAt !== null && clock > 0 && clock - retryAt < TREAT_RETRY_MS) {
        return { interrupt: false, action: null, reason: "treat_hold_cooldown" };
      }
      const attempts = recall(mem, "dressingAttempts");
      const action = treatAction(view, raw, Number.isFinite(attempts) ? attempts : 0);
      remember(mem, "dressingAttempts", (Number.isFinite(attempts) ? attempts : 0) + 1);
      remember(mem, "dressingSearchAt", clock);
      remember(mem, "treatRetryAt", clock);
      return {
        interrupt: true,
        reason: dressingAvailable(view, raw) ? "hold_bandage_wound" : "hold_find_dressing",
        action: action
      };
    }
  }

  // 1) 贴身就是最高优先级。同一份意图重复下发＝续租；
  //    但如果刚刚真的被驳回过（到达不算），就换脱身姿态，别拿同一个动作撞三次。
  if (pinned || nearest < 2.5) {
    return {
      interrupt: true,
      reason: pinned ? "zombie_at_arm" : "zombie_closing",
      action: rejected ? peelAction() : fleeAction(raw)
    };
  }

  // 2) 血见底时，跑比什么都重要 —— 前提是这条撤离令真的能落地。
  //    走不成的撤离已经在上面的粘性窗口里被放弃了，这里只剩「还走得成」的情况。
  if (lowHealth && nearest < 12) {
    return {
      interrupt: true,
      reason: "low_health_escape",
      action: rejected ? peelAction() : fleeAction(raw)
    };
  }

  const supply = supplyOf(raw);
  const dressed = dressingAvailable(view, raw);

  const searchAt = recall(mem, "dressingSearchAt");
  const searching = searchAt !== null && clock > 0 && clock - searchAt < SEARCH_GRACE_MS;

  // 3) 正在找敷料，僵尸却进了 8 米：找敷料这件事当场作废，先跑。
  //    逃跑永远第一，绝不让「翻箱倒柜」把人钉在僵尸的必经路上。
  if (searching && bleeding.length > 0 && nearest <= TREAT_RANGE) {
    remember(mem, "dressingSearchAt", null);
    return {
      interrupt: true,
      reason: "dressing_search_abort",
      action: fleeAction(raw)
    };
  }

  // 4) 流血 + 真的安全 + 一件敷料都没有 → 主动去找。
  //    这里过去是什么都不做，于是人一直流血流到死：没有敷料不是「无事可做」，
  //    而是「该去弄敷料」。
  if (bleeding.length > 0 && !dressed) {
    const waited = dressingBleedFor(mem, clock);
    const cooled = !searching;
    if (!busy && cooled && (bodyFree || waited >= SEARCH_ESCALATE_MS)) {
      // 没体力就别派要走路的活：站着回一点体力，比一个走不动的技能有用得多。
      if (exhausted) {
        return { interrupt: false, action: null, reason: "exhausted_hold_for_endurance" };
      }
      remember(mem, "dressingSearchAt", clock);
      return {
        interrupt: !bodyFree,
        reason: bodyFree ? "bleeding_search_dressing" : "bleeding_search_dressing_urgent",
        action: searchDressingAction()
      };
    }
  } else {
    // 敷料到手、或伤口已经包上不再流血：把这两条记忆清干净。
    remember(mem, "dressingBleedSince", null);
    remember(mem, "dressingAttempts", null);
  }

  // 5) 流血 + 真的安全 + 身上有敷料 → 包扎。没有敷料就别下空令。
  if (bleeding.length > 0 && dressed && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 6) 敷料快失效：立刻换。伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && dressed && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 7) 饥渴兜底。
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const quiet = bodyFree && nearest > 6 && !(Number.isFinite(health) && health <= PANIC_HEALTH);
  if (!quiet) return { interrupt: false, action: null };

  const parched = Number.isFinite(thirst) && thirst >= 0.6 && supply.drink;
  const starving = Number.isFinite(hunger) && hunger >= 0.6 && supply.food;

  if (parched || starving) {
    return {
      interrupt: false,
      reason: starving ? "starving_fix_vitals" : "parched_fix_vitals",
      action: {
        name: "run_skill",
        params: {
          skill: "eat_drink",
          params: { hungerThreshold: 0.5, thirstThreshold: 0.5, maxItems: 3 }
        }
      }
    };
  }

  return { interrupt: false, action: null };
}

export const CONSTANTS = {
  TREAT_RANGE: TREAT_RANGE,
  CRITICAL_HEALTH: CRITICAL_HEALTH,
  PANIC_HEALTH: PANIC_HEALTH,
  REJECT_WINDOW_MS: REJECT_WINDOW_MS,
  SEARCH_GRACE_MS: SEARCH_GRACE_MS,
  SEARCH_ESCALATE_MS: SEARCH_ESCALATE_MS,
  STICKY_TREAT_MS: STICKY_TREAT_MS,
  TREAT_RETRY_MS: TREAT_RETRY_MS,
  ESCAPE_OVERRIDE_HEALTH: ESCAPE_OVERRIDE_HEALTH,
  HEALTH_DROP_WINDOW_MS: HEALTH_DROP_WINDOW_MS,
  HEALTH_DROP_EPS: HEALTH_DROP_EPS,
  MIN_ENDURANCE: MIN_ENDURANCE
};
