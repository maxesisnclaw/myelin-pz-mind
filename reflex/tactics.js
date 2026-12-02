/**
 * 本地交战的唯一裁决点：要么真的打得过，要么立刻跑。
 *
 * 事故（第 2 代，20 秒从满血到 3%）：手上只有一把勺子（伤害 0.1、射程 0.8），
 * 老的 weaponReady 只看 condition > 0，于是判定「可以打」，跳进 clear_pocket 跟两只僵尸对拼，
 * 勺子一路打到报废，人从 100% 掉到 3%。
 *
 * 事故（第 3、4 代）：这个文件自己算逃跑方向（dist 16 / 14，方向用向量平均），
 * 和 guard（dist 6）、motion（dist 4, run:false）互相顶掉，加上导航护栏，
 * 结果人是一次都没跑成。现在逃跑动作只有 lib/flee 一个来源。
 *
 * 规则：
 *   1) 「能打」必须是真的武器：单次伤害够，或者射程够，且耐久还剩两成以上。
 *   2) 手无寸铁（或只有垃圾武器）时，6 格内的僵尸一概不接，直接跑。
 *   3) 血量 ≤ 70 一律不接战——先活下来。
 *   4) 谁算威胁用真实判据，隔墙的直线距离不许把人推着走。
 *   5) 逃跑参数、方向、落点全部来自 lib.flee，字面与另外两个槽位一致（续租而不是互相取消）。
 */

const WEAPON = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };
const FIGHT_HEALTH = 70;

function threatsOf(view) {
  return (view && view.signals && view.signals.threats) || {};
}

/** 真实威胁的最近距离：优先 lib.flee，其次 perception，最后才退回直线距离。 */
function nearestHostile(view, raw) {
  const threats = threatsOf(view);
  const hostile = Number(threats.hostileNearest);
  if (Number.isFinite(hostile)) return hostile;
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") return shared.nearestOf(raw);
  const nearest = Number(threats.nearest);
  return Number.isFinite(nearest) ? nearest : Infinity;
}

function standingNearby(view) {
  const threats = threatsOf(view);
  const hostile = Number(threats.hostileWithin3);
  if (Number.isFinite(hostile)) return hostile;
  return Number(threats.standingNearby) || 0;
}

function healthOf(view) {
  const vitals = (view && view.signals && view.signals.vitals) || {};
  return Number(vitals.health) || 0;
}

/** 手上这把东西能不能真的打：伤害或射程得像样，耐久还剩两成。 */
function usableWeapon(view) {
  const weapon = view && view.signals && view.signals.weapon;
  if (!weapon || typeof weapon !== "object") return false;
  if (weapon.ranged === true) return false;

  const condition = Number(weapon.condition);
  const conditionMax = Number(weapon.conditionMax);
  if (Number.isFinite(condition) && Number.isFinite(conditionMax) && conditionMax > 0) {
    if (condition / conditionMax < WEAPON.minConditionRatio) return false;
  } else if (Number.isFinite(condition) && condition <= 0) {
    return false;
  }

  const minDamage = Number(weapon.minDamage);
  const range = Number(weapon.maxRange);
  const strong = Number.isFinite(minDamage) && minDamage >= WEAPON.minDamage;
  const reaching = Number.isFinite(range) && range >= WEAPON.minRange;
  return strong || reaching;
}

/** 撤离动作：唯一来源是 lib.flee（固定步长、关掉导航护栏）。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  // 注册延迟时的兜底：至少别只挪 4 格，也别让导航护栏把人钉住。
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const dir = lib.awayFrom(
    { x: Number(state.x) || 0, y: Number(state.y) || 0 },
    zombies,
    "N"
  );
  const text = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };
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

export function step(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const standing = standingNearby(view);
  const health = healthOf(view);
  const armed = usableWeapon(view);

  if (nearest > 9) return { action: null, reason: "no_contact" };

  if (armed && health > FIGHT_HEALTH && nearest <= 2.5 && standing <= 2) {
    return {
      action: { name: "combat_stance", params: { stance: "clear_pocket" } },
      reason: "clear_pocket"
    };
  }

  // 没有真武器就绝不进 6 格以内；有武器但血不够也先拉开。
  const fleeRadius = armed ? 4 : 6;
  if (nearest < fleeRadius) {
    return {
      action: fleeAction(raw),
      reason: armed ? "open_distance" : "unarmed_flee"
    };
  }

  return { action: null, reason: "hold" };
}
