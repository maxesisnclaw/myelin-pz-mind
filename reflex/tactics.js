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
 *   5) 逃跑方位按扇区打分，绝不「最空的扇区里其实站着一群」。
 *
 * ── 第 5 代的方位事故（本次修的）──────────────────────────────
 * 现场：僵尸在 E 0.5 / N 0.79，SE 被矮栅栏挡住（净空 4），背离方位是 W（净空 20）。
 * 老逻辑「背离方位被堵 → 改挑 clearDist 最大的扇区」只是碰巧对；真正出事的是反向的情形：
 * 背离方位净空 < 3 就把它丢掉，转手选了 W —— 净空 20，可 W 扇区里站着 2 只僵尸。
 * 于是「逃」把人送进另一群人的怀里。现在改成对每个扇区打分：
 *   score = clearDist - 6 * zombies - (zombies > 0 ? 5 : 0)
 * 挡死（solid / wall 且净空 < 2）的扇区直接排除；背离方位只在分数不低于最优 0.5 时才采用；
 * 全被排除时退回背离方位的字面方向 —— 宁可在开阔地逆行一小段，也不主动跑进别人的扇区。
 */

const WEAPON = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };
const FIGHT_HEALTH = 70;

/** 扇区打分：每只僵尸 -6，只要有人再 -5 底罚。 */
const ZOMBIE_PENALTY = 6;
const OCCUPIED_PENALTY = 5;
/** 背离方位比最优分低于这个差值就不用它。 */
const AWAY_TOLERANCE = 0.5;
/** 挡死判据：这种 blockedBy 且净空 < 2 格的扇区直接排除。 */
const SOLID_BLOCKERS = ["solid", "wall"];
const SOLID_CLEAR = 2;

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

function sectorList(raw) {
  return lib.asList(((raw || {}).sectors || {}).sectors);
}

/** 挡死：实心墙/墙，且净空不到 2 格。 */
function blockedSolid(sector) {
  if (!sector) return false;
  const block = String(sector.blockedBy || "").toLowerCase();
  if (SOLID_BLOCKERS.indexOf(block) < 0) return false;
  const clear = Number(sector.clearDist);
  return Number.isFinite(clear) && clear < SOLID_CLEAR;
}

/**
 * 单个扇区的打分。挡死的扇区返回 null（等于排除）。
 * score = clearDist - 6 * zombies - （有僵尸再 -5）
 */
function scoreSector(sector) {
  if (!sector || blockedSolid(sector)) return null;
  const clear = Number(sector.clearDist);
  if (!Number.isFinite(clear)) return null;
  const zombies = Number(sector.zombies);
  const count = Number.isFinite(zombies) && zombies > 0 ? zombies : 0;
  return {
    dir: sector.dir,
    clear: clear,
    zombies: count,
    score: clear - ZOMBIE_PENALTY * count - (count > 0 ? OCCUPIED_PENALTY : 0)
  };
}

/** 按打分从高到低排好；同分时净空大的优先，再同分时僵尸少的优先。 */
function rankedSectors(raw) {
  const ranked = [];
  for (const sector of sectorList(raw)) {
    const scored = scoreSector(sector);
    if (scored === null) continue;
    ranked.push(scored);
  }
  ranked.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    if (right.clear !== left.clear) return right.clear - left.clear;
    return left.zombies - right.zombies;
  });
  return ranked;
}

/** 背离僵尸的方位（COMPASS 字母），没有威胁时返回 null。 */
function awayCompass(raw, hostile) {
  if (hostile.length === 0) return null;
  const state = (raw || {}).state || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  // 优先用一人一票的多数方位，取不到时退回向量平均。
  if (typeof lib.awayVotes === "function") {
    const votes = lib.awayVotes(origin, hostile);
    if (votes.length > 0 && votes[0] && votes[0].dir) return votes[0].dir;
  }
  if (typeof lib.awayFrom === "function") {
    return lib.awayFrom(origin, hostile, "N");
  }
  return null;
}

/**
 * 逃跑方位。规则：
 *   1) 每个扇区打分，挡死的排除；
 *   2) 背离僵尸的方位只要分数不低于最优 0.5 就用它（那是真正的「往后跑」）；
 *   3) 否则用最高分扇区；
 *   4) 全部被排除时，退回背离方位的字面方向 —— 宁可逆行也不进别人的扇区。
 */
function fleeDirection(raw) {
  const state = (raw || {}).state || {};
  const zombies = lib.asList(state.nearestZombies);
  const hostile = hostileOf(zombies);
  const away = awayCompass(raw, hostile);
  const awayText = (away && DIRECTION_TEXT[away]) || null;

  const ranked = rankedSectors(raw);
  if (ranked.length > 0) {
    const best = ranked[0];
    if (away && awayText) {
      for (const entry of ranked) {
        if (entry.dir !== away) continue;
        if (entry.score >= best.score - AWAY_TOLERANCE) return awayText;
        break;
      }
    }
    return DIRECTION_TEXT[best.dir] || awayText || "北";
  }

  // 全被排除：背离方位的字面方向，最后还是不行就朝北。
  return awayText || "北";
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
