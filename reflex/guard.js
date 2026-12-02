/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 立刻跑，而且跑得足够远。
 *  2) 流血且真的安全（8 格外）+ 身上有敷料 → 包扎。没有敷料就别白下令。
 *  3) 血量见底时，「离僵尸远点」高于一切，包括包扎。
 *  4) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  5) 敷料快失效 → 换绷带（绷带寿命掉到 0 伤口会重新敞开）。
 *  6) 包扎这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 *
 * ── 第 3 代的血债（本次修的）─────────────────────────────────
 * 僵尸从 0.5m 贴了 8 分钟把血啃到 0。不是没下逃跑令，而是每帧下的令都不一样：
 * 这里 dist 6、tactics dist 16、motion dist 4，4Hz 下等于每 250ms 取消重来，
 * 位移永远被下一个意图打断。现在逃跑方向与步长统一由 lib/flee 给出，
 * 三个槽位下发字面相同的意图，桥按续租处理，一趟就能跑掉。
 * 另外这里原来用 threats.nearest（直线距离，隔墙的也算），现在只认真实威胁。
 */

/** 一只有多远才算可以停下来包扎。 */
const TREAT_RANGE = 8;
/** 血量低于这个值、附近还有僵尸时，不包扎，先跑。 */
const CRITICAL_HEALTH = 40;
/** 血量低于这个值、附近还有僵尸时，连吃喝都不做。 */
const PANIC_HEALTH = 25;

/** 撤离动作与方向：统一走 lib/flee。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  // 注册延迟时的兜底：至少方向别和另外两个槽位拧着，也别只挪 6 格。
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
  const text = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };
  return { name: "nav_head", params: { dir: text[dir] || "北", dist: 22, run: true } };
}

/** 真实威胁距离：只认 lib/flee / lib/threats 的判据，隔墙的不参与。 */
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

export function step(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const pinned = pinnedNow(view, raw);
  const bleeding = bleedingWounds(view);
  const vitals = vitalsOf(view);
  const health = Number(vitals.health);

  // 1) 贴身就是最高优先级。每帧下发的是**同一个**意图（lib/flee 唯一决定），
  //    所以这不是反复取消，而是续租：一趟 22 格跑到底。
  if (pinned || nearest < 2.5) {
    return {
      interrupt: true,
      reason: pinned ? "zombie_at_arm" : "zombie_closing",
      action: fleeAction(raw)
    };
  }

  // 2) 血见底时，跑比什么都重要（第 3 代在 35%、七处流血时还在被打断着原地转）。
  if (Number.isFinite(health) && health <= CRITICAL_HEALTH && nearest < 12) {
    return {
      interrupt: true,
      reason: "low_health_escape",
      action: fleeAction(raw)
    };
  }

  const supply = supplyOf(raw);
  const busy = busyDoing(raw);

  // 3) 流血 + 真的安全 + 身上有敷料 → 包扎。没有敷料就别下空令。
  if (bleeding.length > 0 && supply.dressing && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 4) 敷料快失效：立刻换。这件事优先于吃喝，伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && supply.dressing && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 5) 饥渴兜底。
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
