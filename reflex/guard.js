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
 *  7) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  8) 敷料快失效 → 换绷带（绷带寿命掉到 0 伤口会重新敞开）。
 *  9) 包扎这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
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
 *
 * ── 第 8 代（本次改的）──────────────────────────────────────────
 * 现场：Jared Huey 左手 + 右前臂两处流血，血从 100% 掉到 84%、再掉到 44%，
 *       背包里只有一张身份证和钥匙圈 —— 一件能包扎的东西都没有。
 *       这一版的 guard 只在 supply.dressing 为 true 时才下令，于是它整段时间**一声不响**，
 *       人一直流血到差点死，只能靠前台手工调技能。
 * 根因：把「没有敷料」当成「不用做事」，而它真正的含义是「该去找敷料」。
 * → 新增第 4 条：流血 + 8 米内没有真实威胁 + 零敷料 → 下发 run_skill find_dressing。
 * → 逃跑优先不动摇：一进 8 米立刻放弃找敷料（interrupt 撤离），找敷料的记忆同时作废；
 *   2.5 米贴脸、血量 ≤ 40 的两条撤离规则仍然排在它前面，顺序一个都没换。
 * → 自己下过的搜寻在 20 秒之内绝不重复下发：4Hz 反复重启同一个技能，
 *   和当年「每帧下一个不同的逃跑令」是同一类错误，只会让技能一步都走不完。
 *   身体被别人占着时，只有流血超过 15 秒才硬抢。
 * → 敷料到手、或伤口包上不再流血，立刻清掉这些记忆，免得下次误判。
 */

/** 一只有多远才算可以停下来包扎 / 找敷料。 */
const TREAT_RANGE = 8;
/** 血量低于这个值、附近还有僵尸时，不包扎，先跑。 */
const CRITICAL_HEALTH = 40;
/** 血量低于这个值、附近还有僵尸时，连吃喝都不做。 */
const PANIC_HEALTH = 25;
/** 撤离被驳回多久之内算「刚刚撞过墙」，这时改换姿态而不是重复同一个动作。 */
const REJECT_WINDOW_MS = 2500;

/** 上一次「去找敷料」之后，这么长时间之内不重复下发，也不去碰身体。 */
const SEARCH_GRACE_MS = 20000;
/** 流血且零敷料持续这么久、身体又被别人占着，才值得把它抢过来。 */
const SEARCH_ESCALATE_MS = 15000;

/**
 * 跨帧记忆。mem 不保证持久（见 idle.js 的教训），所以模块级留一份兜底，
 * 两边都写、先读 mem：热加载丢掉记忆最多是多搜一趟，不会变成每帧重启技能。
 */
const fallbackMemory = { dressingBleedSince: null, dressingSearchAt: null };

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

  // 1) 贴身就是最高优先级。同一份意图重复下发＝续租；
  //    但如果刚刚真的被驳回过（到达不算），就换脱身姿态，别拿同一个动作撞三次。
  if (pinned || nearest < 2.5) {
    return {
      interrupt: true,
      reason: pinned ? "zombie_at_arm" : "zombie_closing",
      action: rejected ? peelAction() : fleeAction(raw)
    };
  }

  // 2) 血见底时，跑比什么都重要。
  if (Number.isFinite(health) && health <= CRITICAL_HEALTH && nearest < 12) {
    return {
      interrupt: true,
      reason: "low_health_escape",
      action: rejected ? peelAction() : fleeAction(raw)
    };
  }

  const supply = supplyOf(raw);
  const dressed = dressingAvailable(view, raw);
  const busy = busyDoing(raw);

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
    const bodyFree = !hasIntent(raw);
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
  const quiet = !hasIntent(raw) && !busy && nearest > 6
    && !(Number.isFinite(health) && health <= PANIC_HEALTH);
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
