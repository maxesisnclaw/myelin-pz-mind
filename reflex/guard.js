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
 * 10) 体力见底（endurance < 0.15）→ 除了不花力气的包扎，什么都别派，站着等它回来。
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
 * 第 10 代：撤离死锁。「血量 ≤ 40 且 12 米内有僵尸 → 撤离」在街区永久成立，
 *         每帧重下的撤离令把包括 find_dressing 第 1 步在内的一切顶掉，人原地打转二十分钟。
 *         → 撤离走不成就放弃撤离，改做真正救命的事，并给 18 秒粘性窗口。
 *
 * ── 第 11 代（本次改的）：体力被自己的指令钉死 ────────────────────────
 * 现场：Jared Huey 血量 22.7% 稳定了将近半小时（右前臂的 bleedingTime 已经归零，
 *       血自己止住了），endurance 却是 0.00，从 0.17 一路掉到 0 之后就再也没回来过，
 *       连续 40 分钟一动不动地卡在城外空地上；最后一只游荡僵尸慢慢走过来，
 *       从 10 米、8 米、6 米一路接近到 0.49 米，把四处伤口咬开，血从 22.7% 掉到 0.1%。
 * 两条根因，都是「护栏自己在害人」：
 *   一、**派活不看体力**。find_dressing / make_bandage / march 全都要走路，
 *      每 4~20 秒重发一次，刚攒回来的一点体力立刻被下一次出发吃光。
 *      endurance 归零之后走路极慢，于是每一趟都注定走不完，
 *      下一趟又在 4 秒后开始——人就这样被自己的指令钉在原地 40 分钟。
 *      → 新增耐力闸门：endurance < 0.15 且僵尸没贴身时，只允许「不花体力」的包扎，
 *        其余分支（逃跑、找敷料、长途移动）一律返回空动作，让它站着回体力。
 *        只有僵尸真的 meleeReachable（引擎的贴身判据）时才允许抢身体跑。
 *   二、**粘性窗口不认「血已经停了」**。判据是 bleeding=true，
 *      而 bleedingTime 归零、bodyHealth 平稳之后 bleeding 仍然是 true，
 *      于是窗口永远续命、每 4 秒重发一次找布令，把 march / nav_goto 一路顶掉。
 *      → 改成只认 bleedingTime > 0 的伤口（真的在掉血）；血停了就立刻清窗口让路。
 *
 * 一句话总结这一代：**没有体力的时候，最该做的事是站着不动**；
 * 而「有伤口」不等于「在流血」，止住了就别再折腾。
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

/**
 * 耐力闸门：体力低于这个值就不再派任何要走路、要翻箱子的活。
 * 这一代 endurance 被反复下达的移动令钉死在 0 长达 40 分钟，是直接死因。
 */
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
  treatRetryAt: null
};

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

/**
 * 这些伤口里，还有没有**真的在掉血**的。
 * bleeding=true 只说明「这处伤会流」，bleedingTime 归零说明「已经自己止住了」——
 * 这一代就是在这里判断错的：血停了半小时，护栏还以为人在流血，每 4 秒重发一次找布令。
 */
function bleedingNow(wounds) {
  for (const wound of wounds) {
    if (!wound || wound.bleeding !== true) continue;
    const time = Number(wound.bleedingTime);
    if (Number.isFinite(time) && time > 0) return true;
  }
  return false;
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
  const losing = bleedingNow(bleeding);
  const vitals = vitalsOf(view);
  const health = Number(vitals.health);
  const endurance = Number(vitals.endurance);
  const exhausted = Number.isFinite(endurance) && endurance < MIN_ENDURANCE;
  const rejected = recentlyRejected(raw);
  const rawTick = Number((raw || {}).tick);
  const clock = Number.isFinite(rawTick) ? rawTick : 0;
  const melee = meleeNow(raw);
  const busy = busyDoing(raw);
  const intent = hasIntent(raw);
  const bodyFree = !intent && !busy;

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

  // 0.5) 耐力闸门（第 11 代）。
  //      体力见底时，凡是「要走路、要翻箱子」的活都只会把最后一点体力吃光，
  //      人会被自己的指令钉在原地（这一代钉了 40 分钟）。唯一不花力气的动作是包扎。
  if (exhausted && !pinned && !melee) {
    if (losing && dressingAvailable(view, raw) && !busy) {
      return {
        interrupt: false,
        reason: "exhausted_bandage_only",
        action: { name: "bandage", params: { emergency: true } }
      };
    }
    // 血已经自己停住的时候，更没有任何理由动：站着把体力养回来。
    return { interrupt: false, action: null, reason: "exhausted_rest" };
  }

  // 撤离还走不走得成？走不成的撤离令不是逃跑，是原地打转。
  const stalled = stalledNow(raw);
  const lowHealth = Number.isFinite(health) && health <= CRITICAL_HEALTH;

  // 撤离死锁：血量见底 + 伤口**真的还在掉血** + 撤离连续失败 → 放弃撤离，先处理伤口。
  if (!treatHoldActive(mem, clock) && lowHealth && losing && stalled.stalled) {
    grantTreatHold(mem, clock);
  }

  // ── 粘性处理窗口 ──────────────────────────────────────────
  // 窗口内 guard 绝不下发撤离令，也绝不把自己的处理令顶掉。
  if (treatHoldActive(mem, clock)) {
    if (!losing) {
      // 血已经自己止住了（bleedingTime 归零、bodyHealth 平稳）：窗口使命完成，立刻让路。
      // 这一代就是这里没认出来，于是每 4 秒重发一次找布令，把长途移动一路顶掉。
      clearTreatHold(mem);
      remember(mem, "dressingBleedSince", null);
    } else {
      // 手上的活还没干完就绝不下新令——包扎、撕衣服都在这条线上被顶掉过。
      if (!bodyFree) {
        return { interrupt: false, action: null, reason: "treat_hold_waiting" };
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
  //    而是「该去弄敷料」。只在**血真的在掉**的时候才值得为它跑一趟。
  if (losing && !dressed) {
    const waited = dressingBleedFor(mem, clock);
    const cooled = !searching;
    if (!busy && cooled && (bodyFree || waited >= SEARCH_ESCALATE_MS)) {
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
  MIN_ENDURANCE: MIN_ENDURANCE
};
