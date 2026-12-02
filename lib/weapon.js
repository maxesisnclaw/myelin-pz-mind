/**
 * 近战武器的唯一一份判据：多重、还成不成器、值不值得为它绕路。
 *
 * 为什么单独成文件：tactics 判「能不能接战」、arm_up / scavenge 判「值不值得捡」、
 * guard 判「手里是不是等于空手」—— 过去各写一套阈值，改一处另外两处就开始漂：
 * 手上握着一把伤害 0.1 的开罐器，一个模块说「有武器」，另一个说「空手」，
 * 于是 tactics 想去对拼、guard 又不肯退，人在原地被啃。
 * 现在阈值只写一次（COMBAT_RULE），三处读同一份。
 *
 * 快照兼容：容器里的物品把伤害/射程放在 item.weapon 子对象里，
 * 而 state.equippedWeapon 是扁平字段（name / condition / conditionMax / minDamage …）。
 * statsOf 两种形状都认；**快照完全没给伤害和射程时，不凭空判成废铁**（usableForCombat 返回 true），
 * 否则一把真家伙只因为少了个字段就被当成空手，反射会一路逃跑。
 */

/** 能接战的底线：伤害够或者射程够，并且耐久还剩两成。tactics 用的就是这三条。 */
export const COMBAT_RULE = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };

/** 枪械：没子弹就是废铁，近战判据一律跳过。 */
const GUN_TYPE = /gun|rifle|pistol|revolver|shotgun|sniper/i;

/** 升到这把之前要强出多少才算值得绕路（1.15 = 一成半）。 */
const UPGRADE_MARGIN = 1.15;

function num(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** 同一个字段在两个形状里各查一次：先看 weapon 子对象，再看扁平字段。 */
function fieldOf(nested, flat, key) {
  if (nested && nested[key] !== undefined && nested[key] !== null) return nested[key];
  if (flat && flat[key] !== undefined && flat[key] !== null) return flat[key];
  return undefined;
}

/**
 * 统一读出武器的数字：{minDamage, maxDamage, maxRange, condition, conditionMax, hasCondition, ranged, isWeapon}。
 * isWeapon 为 false 表示「快照里没有任何武器数据」，不是「好东西」的意思。
 */
export function statsOf(item) {
  if (!item) return null;
  const nested = item.weapon && typeof item.weapon === "object" ? item.weapon : null;
  const minDamage = num(fieldOf(nested, item, "minDamage"));
  const maxDamage = num(fieldOf(nested, item, "maxDamage"));
  const maxRange = num(fieldOf(nested, item, "maxRange"));
  const conditionRaw = fieldOf(nested, item, "condition");
  const conditionMax = num(fieldOf(nested, item, "conditionMax"));
  const range = num(fieldOf(nested, item, "range"));
  const ranged = nested !== null && nested.ranged === true
    ? true
    : item.ranged === true || GUN_TYPE.test(String(item.fullType || ""));
  return {
    minDamage: minDamage,
    maxDamage: maxDamage,
    maxRange: maxRange > 0 ? maxRange : range,
    condition: num(conditionRaw),
    conditionMax: conditionMax,
    hasCondition: conditionRaw !== undefined,
    ranged: ranged,
    isWeapon: nested !== null || maxDamage > 0 || maxRange > 0 || range > 0
  };
}

/** 耐久比例 0~1；没写耐久的当作完好，写坏了（condition 0）就是 0。 */
export function conditionRatio(item) {
  const stats = statsOf(item);
  if (!stats) return 0;
  if (stats.conditionMax > 0) return Math.max(0, Math.min(1, stats.condition / stats.conditionMax));
  if (!stats.hasCondition) return 1;
  return stats.condition > 0 ? 1 : 0;
}

/**
 * 手里这件东西真能打吗：不是枪、耐久还剩两成、并且伤害或射程像样。
 * 没有武器数据时不判死刑（见文件头）。
 */
export function usableForCombat(item) {
  if (!item) return false;
  const stats = statsOf(item);
  if (!stats) return false;
  if (stats.ranged) return false;
  if (conditionRatio(item) < COMBAT_RULE.minConditionRatio) return false;
  if (!stats.isWeapon) return true;
  return stats.minDamage >= COMBAT_RULE.minDamage || stats.maxRange >= COMBAT_RULE.minRange;
}

/** 捡东西时的分数：平均伤害 × 耐久折扣；枪、废铁、没数据的都算 0。 */
export function meleeScore(item) {
  if (!item) return 0;
  const stats = statsOf(item);
  if (!stats || stats.ranged) return 0;
  const average = (stats.maxDamage + stats.minDamage) / 2;
  if (!(average > 0)) return 0;
  const wear = conditionRatio(item);
  if (wear <= 0) return 0;
  return average * wear;
}

/** 候选比手里的强一成半以上才值得为它多走一趟。手上空的则任何正分都算升级。 */
export function worthUpgrade(candidate, held) {
  const gain = meleeScore(candidate);
  if (gain <= 0) return false;
  const current = meleeScore(held);
  return gain > current * UPGRADE_MARGIN + 1e-6;
}

export function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "东西");
}
