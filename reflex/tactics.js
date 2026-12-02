/**
 * 本地交战的唯一裁决点：要么真的打得过，要么立刻跑。
 *
 * 事故（第 2 代，20 秒从满血到 3%）：手上只有一把勺子（伤害 0.1、射程 0.8），
 * 老的 weaponReady 只看 condition > 0，于是判定「可以打」，跳进 clear_pocket 跟两只僵尸对拼，
 * 勺子 3/3 一路打到 0/3 报废，人从 100% 掉到 3%，六处流血。
 *
 * 规则：
 *   1) 「能打」必须是真的武器：单次伤害够，或者射程够，且耐久还剩两成以上。
 *   2) 手无寸铁（或只有垃圾武器）时，6 格内的僵尸一概不接，直接跑 16 格。
 *   3) 血量 ≤ 70 一律不接战——先活下来。
 *   4) 谁算威胁用真实判据，隔墙的直线距离不许把人推着走。
 *   5) 逃跑方位先算「背离僵尸」，那个方向被墙/栅栏堵住就改朝最空的扇区跑。
 */

const WEAPON = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };
const FIGHT_HEALTH = 70;

/** 罗盘字母 ↔ 中文方位（nav_head 只收中文）。 */
const DIRECTION_TEXT = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

/**
 * 真实威胁判据。优先用 lib/threats（唯一的家），沙盒里取不到时用同规则的本地副本，
 * 保证这个反射在任何加载顺序下都不会因为 lib 缺一块而整条失效。
 */
function hostileOf(zombies) {
  const shared = lib.threats;
  if (shared && typeof shared.hostileOf === "function") return shared.hostileOf(zombies);
  return zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
}

function threatsOf(view) {
  return (view && view.signals && view.signals.threats) || {};
}

/** 真实威胁的最近距离；没有 hostileNearest 时退回直线距离。 */
function nearestHostile(view) {
  const threats = threatsOf(view);
  const hostile = Number(threats.hostileNearest);
  if (Number.isFinite(hostile)) return hostile;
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

function sectorIn(raw, dir) {
  const sectors = lib.asList(((raw || {}).sectors || {}).sectors);
  for (const sector of sectors) {
    if (sector && sector.dir === dir) return sector;
  }
  return null;
}

function sectorBlocked(raw, dir) {
  const sector = sectorIn(raw, dir);
  if (!sector) return false;
  const clear = Number(sector.clearDist);
  return Number.isFinite(clear) && clear < 3;
}

/** 空得最开的那一侧。 */
function openDirection(raw) {
  const sectors = lib.asList(((raw || {}).sectors || {}).sectors);
  let bestDir = null;
  let bestClear = -1;
  for (const sector of sectors) {
    if (!sector) continue;
    const clear = Number(sector.clearDist);
    if (!Number.isFinite(clear)) continue;
    if (clear > bestClear) {
      bestClear = clear;
      bestDir = sector.dir;
    }
  }
  return bestDir === null ? null : DIRECTION_TEXT[bestDir] || null;
}

function fleeDirection(raw) {
  const state = (raw || {}).state || {};
  const zombies = lib.asList(state.nearestZombies);
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const hostile = hostileOf(zombies);
  const away = hostile.length === 0 ? null : lib.awayFrom(origin, hostile, "N");
  if (away && !sectorBlocked(raw, away)) return DIRECTION_TEXT[away] || "北";
  const open = openDirection(raw);
  if (open) return open;
  return (away && DIRECTION_TEXT[away]) || "北";
}

export function step(view, raw, mem) {
  const nearest = nearestHostile(view);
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
      action: {
        name: "nav_head",
        params: { dir: fleeDirection(raw), dist: armed ? 14 : 16, run: true }
      },
      reason: armed ? "open_distance" : "unarmed_flee"
    };
  }

  return { action: null, reason: "hold" };
}
