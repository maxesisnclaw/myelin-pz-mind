/**
 * 本地交战的唯一裁决点：要么真的打得过，要么立刻跑。
 *
 * 事故（第 2 代，20 秒从满血到 3%）：手上只有一把勺子（伤害 0.1、射程 0.8），
 * 老的 weaponReady 只看 condition > 0，于是判定「可以打」，跳进 clear_pocket 跟两只僵尸对拼，
 * 勺子 3/3 一路打到 0/3 报废，人从 100% 掉到 3%，六处流血。
 *
 * 规则：
 *   1) 「能打」必须是真的武器：单次伤害够，或者射程够，且耐久还剩两成以上。
 *   2) 手无寸铁（或只有垃圾武器）时不接战，直接跑——但**别为了 5 米外一只游荡僵尸逃**。
 *   3) 血量 ≤ 70 一律不接战——先活下来。
 *   4) 谁算威胁用真实判据，隔墙的直线距离不许把人推着走。
 *   5) 逃跑方位按扇区打分，绝不「最空的扇区里其实站着一群」。
 *
 * ── 第 5 代的方位事故 ──────────────────────────────────────────
 * 现场：僵尸在 E 0.5 / N 0.79，SE 被矮栅栏挡住（净空 4），背离方位是 W（净空 20）。
 * 老逻辑「背离方位被堵 → 改挑 clearDist 最大的扇区」只是碰巧对；真正出事的是反向的情形：
 * 背离方位净空 < 3 就把它丢掉，转手选了 W —— 净空 20，可 W 扇区里站着 2 只僵尸。
 * 于是「逃」把人送进另一群人的怀里。现在改成对每个扇区打分：
 *   score = clearDist - 6 * zombies - (zombies > 0 ? 5 : 0)
 * 挡死（solid / wall 且净空 < 2）的扇区直接排除；背离方位只在分数不低于最优 0.5 时才采用；
 * 全被排除时退回背离方位的字面方向 —— 宁可在开阔地逆行一小段，也不主动跑进别人的扇区。
 *
 * ── 第 7 代（本次改的两笔）──────────────────────────────────────
 * 一、逃命半径从 6 收到 4。街边长期有 5-10 米游荡僵尸的城区里，「6 米内有僵尸就逃」
 *    让身体 4Hz 一直在逃跑、把正在跑的搜刮航点反复顶掉，两趟扫街一件东西没拿到；
 *    而真正贴身的接管线是 guard 的 2.5 米。4~6 米只是「留意」，不是「收队」。
 * 二、逃跑动作改为直接复用 lib.flee.action（nav_goto + 关护栏 + 同一份落点）。
 *    原来这里发 nav_head dist 14/16，guard 发 nav_goto dist 22，两者是不同的动词，
 *    2.5 米之内同时开火就是互相取消；现在三处下发的是字面同一个意图，桥按续租处理。
 *    方位轮换（跑不过去就换下一个安全方位）也随之下放到 lib.flee，唯一一份。
 *
 * ── 第 16 代（本次改的两笔）：null 被当成 0，人凭空被推着走 ────────────
 * 现场：三只僵尸全部 targetsPlayer:false / sameBuilding:false / meleeReachable:false，
 *       最近 18.12 米。按 lib.threats.hostileOf 一只真实威胁都没有，
 *       signals.threats.hostileNearest 是 **null**（不是 0，也不是缺字段）。
 * 病因：nearestHostile() 里 `Number(threats.hostileNearest)` —— Number(null) === 0。
 *       于是「一只威胁都没有」被读成「僵尸贴脸 0 米」，nearest < FLEE_RADIUS 恒成立，
 *       step 每帧返回 fleeAction(raw)，control.intent 的 seq 从 4025 一路涨到 4138，
 *       身体被一条根本不存在的威胁推着走。
 * → 一、nearestHostile 只认真正的 number（typeof === "number"），
 *      null / undefined / 字符串一律当「没有这个数」，然后依次退回
 *      lib.flee.nearestOf(raw)（唯一判据）与 threats.nearest；
 *      取不到任何数值时返回 Infinity —— 缺数据绝不能当成「贴脸」。
 *   二、step 里拿到 lib.flee 的 null 动作时，返回 { action: null, reason: "no_real_threat" }，
 *      绝不下发任何动作。lib.flee.action 现在自带闸门（没有真威胁 / 最近的还在 20 格外
 *      就返回 null），这里是它的第一道消费者，必须能安全接住。
 */

const WEAPON = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };
const FIGHT_HEALTH = 70;

/** 真正需要拉开距离的半径（格）。2.5 米以内由 guard 直接接管，4~6 米不算收队理由。 */
const FLEE_RADIUS = 4;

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

/**
 * 只认「真的是个数字」的字段。
 * 第 16 代的血债：Number(null) === 0，把「一只威胁都没有」读成「僵尸贴脸」，
 * 于是每帧下发逃跑令，人被一条不存在的威胁推着走（intent seq 4025 → 4138）。
 * null / undefined / 空串 / 布尔 一律不算数。
 */
function realNumber(value) {
  if (typeof value === "number" && isFinite(value)) return value;
  return null;
}

/**
 * 真实威胁的最近距离。
 * 顺序：signals.threats.hostileNearest（只认 number）→ lib.flee.nearestOf（唯一判据）
 *      → signals.threats.nearest（只认 number）→ Infinity。
 * 一只真实威胁都没有时返回 Infinity，缺数据也是 Infinity：
 * 宁可不逃，也绝不凭空造一个 0 米出来。
 */
function nearestHostile(view, raw) {
  const threats = threatsOf(view);
  const hostile = realNumber(threats.hostileNearest);
  if (hostile !== null) return hostile;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const nearest = realNumber(shared.nearestOf(raw));
    if (nearest !== null) return nearest;
  }

  const fallback = realNumber(threats.nearest);
  return fallback === null ? Infinity : fallback;
}

function standingNearby(view) {
  const threats = threatsOf(view);
  const hostile = realNumber(threats.hostileWithin3);
  if (hostile !== null) return hostile;
  return realNumber(threats.standingNearby) || 0;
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
 * 兜底用的逃跑方位（lib.flee 没注册时才会走到这里）。规则：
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

/**
 * 逃跑动作：唯一来源 lib.flee.action。
 * 那个函数自带闸门：场上没有任何真实威胁、或者最近的还在 20 格外时返回 null。
 * 这里把 null 原样传回去，让 step 用 no_real_threat 收场——绝不自己补一个默认方向。
 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  const dir = fleeDirection(raw);
  return {
    name: "nav_head",
    params: { dir: dir, dist: 16, run: true }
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

  // 真威胁才拉开：4 格以内（贴身那条线由 guard 的 2.5 米接管）；
  // 4~6 米的游荡僵尸不构成收队理由，否则搜刮航点会被逃命令反复顶掉。
  if (nearest < FLEE_RADIUS) {
    const action = fleeAction(raw);
    // lib.flee 的闸门说「这一帧不该逃」：闭嘴，绝不下发动作。
    // 哪怕上面的距离判定又算错了一次，没有真的锁定玩家的僵尸，身体就不许被推着走。
    if (!action) return { action: null, reason: "no_real_threat" };
    return {
      action: action,
      reason: armed ? "open_distance" : "unarmed_flee"
    };
  }

  return { action: null, reason: "hold" };
}

export const CONSTANTS = { FLEE_RADIUS: FLEE_RADIUS, FIGHT_HEALTH: FIGHT_HEALTH };
