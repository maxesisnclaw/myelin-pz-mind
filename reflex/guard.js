/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 这一版补上两条底线，都是现场真发生过的：
 *  1) 饥渴没被当回事 —— 曾经饥饿 0.25、口渴 0.24 一路逼近而我毫无反应，
 *     直到手动翻菜单才发现「吃东西」「喝水」根本不是自动的。现在只要背包里有
 *     可吃可喝的东西，且数值过高，就在这里直接补上，不用等人想起。
 *  2) 补的时候要安全：嘴里有东西的时候不打断正在干的正经事，
 *     只有在没有意图、或者僵尸足够远时才动手吃喝。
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

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

/** 背包里还有没有能入口的东西（食物或含液体的容器）。 */
function carriedSupply(raw) {
  const items = lib.asList((raw || {}).inventory && raw.inventory.items);
  let food = false;
  let drink = false;
  for (const item of items) {
    if (item.equipped === true) continue;
    const foodData = item.food;
    if (foodData && foodData.rotten !== true && foodData.burnt !== true) food = true;
    const fluid = item.fluid;
    if (fluid && Number(fluid.amount) > 0) drink = true;
    if (food && drink) break;
  }
  return { food: food, drink: drink };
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

  // 饥渴兜底：数值贴着底、又没有被正经意图占着、周围也不近时，自己动手吃喝。
  const vitals = vitalsOf(view);
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const supply = carriedSupply(raw);
  const quiet = !hasIntent(raw) && nearest > 6;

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
