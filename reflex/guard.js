/**
 * The safety reflex. It runs four times a second and again before every skill syscall.
 * `interrupt: true` means: stop whatever coroutine is running, this comes first.
 *
 * 底线清单（每条都是现场真出过事的）：
 *  1) 僵尸贴身 → 跑得够远。**这是第二次改**：以前只 nav_head 退 6 格，还是「背向平均」，
 *     被两三只围住时每帧只挪半步、反复被抓（0.59m 的僵尸、六处流血、健康 3.2）。
 *     现在：贴身或 3 米内两只以上 → 用投票方位 + 扇区净空算一个 16 格外的落点，
 *     run:true，宁可跑出去也不在原地磨。
 *  2) 出血/重伤时「远离僵尸」压过一切治疗动作：健康 < 35% 或 3 处以上流血时，
 *     8 米内不管伤口，先跑到 15 格以外；只有真的跑开了才允许包扎。
 *  3) 流血且在安全距离 → 包扎。
 *  4) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *  5) 敷料快失效 → 换绷带：绷带寿命掉到 0 伤口就重新敞开。
 *  6) 包扎/撕裂这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 */

/** 贴脸半径：这个距离内必须一口气跑掉。 */
const TOUCH_RANGE = 1.2;

/** 拥挤半径：3 米内挤了两只以上就算被围，不能只退半步。 */
const CROWD_RANGE = 3.0;

/** 出血/重伤时的安全半径：必须跑到这么远才算脱身。 */
const FAR_OUT = 15;

/** 求落点时多要一点余量，保证最后落点仍在 15 格以外。 */
const ESCAPE_MARGIN = 6;

/** 结实的威胁距离：警告区，先跑 12 格。 */
const PRESS_RANGE = 3.5;

/** 包扎的安全半径。旧值是 4 米——4 米内僵尸两步就到，边包边被打。 */
const TREAT_RANGE = 8;

/** 吃喝这种「低头干事」的动作，要更安静才行。 */
const QUIET_RANGE = 10;

/** 健康警戒线（百分比）。 */
const CRITICAL_HEALTH = 35;

/** 流血处数警戒线。 */
const HEMORRHAGE = 3;

/** 上一帧逃跑用了哪个扇区，卡住时换一个（只能记一帧，不污染长期记忆）。 */
const MEMO_KEY = "__guard_escape";

function threatSignals(view) {
  return (view && view.signals && view.signals.threats) || {};
}

function nearestThreat(view) {
  const nearest = threatSignals(view).nearest;
  return typeof nearest === "number" ? nearest : Infinity;
}

/** 3 米内站着的真实威胁数量；perception 没给就用僵尸表自己数。 */
function crowdAround(raw, view) {
  const within3 = Number(threatSignals(view).within3);
  if (Number.isFinite(within3)) return within3;
  const state = (raw || {}).state || {};
  const zombies = lib.asList(state.nearestZombies);
  return zombies.filter((zombie) => lib.isHostile(zombie) && Number(zombie.distance) <= CROWD_RANGE).length;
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

function healthOf(view, raw) {
  const value = Number(vitalsOf(view).health);
  if (Number.isFinite(value)) return value;
  const state = (raw || {}).state || {};
  return Number(state.bodyHealth);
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

/** 逃到哪儿去：投票方位 + 扇区净空 → 一个具体的格局子。 */
function escapeAction(raw, distance, steal, mem) {
  const plan = lib.escapePlan(raw, { distance: distance + ESCAPE_MARGIN });
  const state = (raw || {}).state || {};
  const memo = mem || {};

  if (!plan) {
    // 一只真实威胁都没有（可能只是 perception 的旧数），退回方位词撤退。
    const dir = lib.awayFrom(
      { x: Number(state.x) || 0, y: Number(state.y) || 0 },
      lib.asList(state.nearestZombies),
      "N"
    );
    return { name: "nav_head", params: { dir: dir, dist: distance, run: true } };
  }

  const previous = memo[MEMO_KEY];
  if (steal && previous && previous.dir === plan.dir && previous.at !== undefined && previous.at === plan.nearest) {
    // 同一方位连着两帧还是被抓住：说明那头是死路，换净空最大的扇区。
    const openest = lib.openestSector(lib.asList(((raw || {}).sectors || {}).sectors), { minClear: 2 });
    if (openest) {
      plan.dir = String(openest.dir || plan.dir).toUpperCase();
      plan.chosenBy = "squeeze";
      plan.corridor = { dir: plan.dir, clear: lib.clearDistanceOf(lib.asList(((raw || {}).sectors || {}).sectors), plan.dir) };
    }
  }
  memo[MEMO_KEY] = { dir: plan.dir, at: plan.nearest };

  const goal = lib.escapeGoal(state, plan);
  return {
    name: "nav_goto",
    params: {
      x: goal.x,
      y: goal.y,
      run: true,
      allowHop: true,
      arrivalRadius: 0.6
    }
  };
}

export function step(view, raw, mem) {
  const nearest = nearestThreat(view);
  const bleeding = bleedingWounds(view);
  const health = healthOf(view, raw);
  const crowd = crowdAround(raw, view);

  // 出血严重或重伤：此时「远离僵尸」是最高优先级，任何治疗都往后放。
  const critical = (Number.isFinite(health) && health < CRITICAL_HEALTH) || bleeding.length >= HEMORRHAGE;
  const boxed = crowd >= 2 || (critical && nearest < CROWD_RANGE);

  // 1) 贴身 / 被围：一口气跑到 15 格以外，不跟僵尸在原地纠缠。
  if (nearest < TOUCH_RANGE) {
    return {
      interrupt: true,
      reason: "zombie_at_arm_break_out",
      action: escapeAction(raw, FAR_OUT, true, mem)
    };
  }

  if (boxed) {
    return {
      interrupt: true,
      reason: crowd >= 2 ? "boxed_in_run_clear" : "hurt_and_surrounded",
      action: escapeAction(raw, FAR_OUT, true, mem)
    };
  }

  // 2) 重伤但还没跑够远：治疗让路，继续脱离。
  if (critical && nearest < FAR_OUT) {
    return {
      interrupt: false,
      reason: "critical_flee_first",
      action: escapeAction(raw, FAR_OUT, false, mem)
    };
  }

  // 3) 一般逼近：跑 12 格，别只挪一点。
  if (nearest < PRESS_RANGE) {
    return {
      interrupt: false,
      reason: "threat_pressing_run_clear",
      action: escapeAction(raw, FAR_OUT - 3, false, mem)
    };
  }

  const safeToTreat = nearest > (critical ? FAR_OUT : TREAT_RANGE);

  // 4) 流血：只有真的脱身了才包。
  if (bleeding.length > 0 && safeToTreat) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  const busy = busyDoing(raw);
  const supply = supplyOf(raw);

  // 5) 敷料快失效：立刻换。这件事优先于吃喝，伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && supply.dressing && !busy && nearest > TREAT_RANGE) {
    return {
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: { name: "bandage", params: { emergency: true } }
    };
  }

  // 6) 饥渴兜底。
  const vitals = vitalsOf(view);
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const quiet = !hasIntent(raw) && !busy && nearest > QUIET_RANGE;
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
