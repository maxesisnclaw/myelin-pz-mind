/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 立刻退开。
 *  2) 流血且在安全距离 → 包扎。
 *  3) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  4) 敷料快失效 → 换绷带。这一条是新增的：脚伤包上以后绷带寿命从 2.52
 *     一路掉到 1.8，如果没人管，掉到 0 伤口就又敞着，感染会继续吃健康。
 *  5) 包扎/撕裂这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 */

function nearestThreat(view) {
  const threats = (view && view.signals && view.signals.threats) || {};
  return typeof threats.nearest === "number" ? threats.nearest : Infinity;
}

function bleedingWounds(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.filter((wound) => wound.bleeding && !wound.bandaged);
}

function retreatDirection(raw) {
  const state = (raw && raw.state) || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  return lib.awayFrom({ x: Number(state.x) || 0, y: Number(state.y) || 0 }, zombies, "N");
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
  const nearest = nearestThreat(view);
  const bleeding = bleedingWounds(view);

  if (nearest < 1.2) {
    return {
      interrupt: true,
      reason: "zombie_at_arm",
      action: { name: "nav_head", params: { dir: retreatDirection(raw), dist: 6, run: true } }
    };
  }

  if (bleeding.length > 0 && nearest > 4) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  const busy = busyDoing(raw);
  const supply = supplyOf(raw);

  // 敷料快失效：立刻换。这件事优先于吃喝，伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && supply.dressing && !busy && nearest > 4) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 饥渴兜底。
  const vitals = vitalsOf(view);
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const quiet = !hasIntent(raw) && !busy && nearest > 6;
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
