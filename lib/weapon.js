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
 * statsOf 两种形状都认。
 *
 * ── 第 14 代（本次改的一笔）：射程达标不再是「能打」──────────────────
 * 现场签名（第 13 代实测）：
 *   · 手上是木桩：近战均伤 0.53、引擎给的触及 control.combat.weaponReach = 0.85 米、5/5 满耐久；
 *   · 僵尸 0.49 / 0.54 / 1.33 / 2.15 米四只全部 targetsPlayer:true，其中两只 meleeReachable:true；
 *   · control.combat.targetId 一直是 -1、shape 停在 hold、swings = 0 —— 一刀都没砍出去；
 *   · 人站在原地被轮流咬，66% → 0% 只用 3 分钟。
 * 病因：旧判据是「伤害够 **或者** 射程够」。伤害那条线（0.53 < 0.9）明明没拦住，
 *   是射程那条后门放行的（武器数据里的 maxRange 达标，而引擎实际触及只有 0.85 米，
 *   比僵尸贴身距离还短）。tactics 于是判「能打」，反复下发 clear_pocket，
 *   人站在够不着的位置上被咬死。
 *
 * 现在的规矩（一条都不许绕过）：
 *   1) **只认伤害**：minDamage ≥ COMBAT_RULE.minDamage 才算能打；
 *      maxRange 再大也不再单独放行（够得到 ≠ 打得疼，更 ≠ 打得死）。
 *   2) 快照里**没有任何伤害数据**时，一律按「不能打」处理。
 *      判错的代价是不对称的：把真家伙误判成不能打，最多是多跑几步；
 *      把木桩误判成能打，是站在原地被咬死。
 *   3) killPowerOf(item) 把「这一下能砍多疼」单独交出来，调用方要拿它
 *      和僵尸距离、僵尸数量对账时不必再读一遍 statsOf。
 *
 * ── 第 15 代（本次改的一笔）：「换不换」的尺子抽出来共用 ────────────────
 * 现场：scavenge_run 要把**背包**排在武器之上（负重上限 12、已经 6.18，没包是最大的瓶颈），
 * 于是出现了第二条「已经有一件了，这件新的值不值得换上」的分支。
 * 这类分支最容易漂的地方不是分数，而是**比较之前那几道口径闸门**：
 *   · 手头那件读不到分数 → 现在用的到底是什么，不知道；
 *   · 两侧数据齐全度不一样 → 分数是两把尺子（第 13 代那把开罐器就是这么上位的）。
 * 所以把「手里空着 / 口径不一致 / 严格更强 / 打平或更低」这四种结局收成一份
 * compareUpgrade，武器和背包都走它；ADR 与比较规则只写一次，
 * 换的只是「分数从哪来」和「换上用哪个原语」（equip_weapon / wear_item）。
 * 武器那一条的**判据一个字都没改**：仍是 meleeScore 严格更高才换，
 * 手空照常握上，精细度不一致就不凭猜换手。
 *
 * ── 第 56 代（本次改的一笔）：「取不到就当能打死」这个兜底必须删掉 ────────
 * 第 55 代在 reflex/guard.js 与 reflex/tactics.js 里各写了一份 canKillNow，
 * 两处一模一样的写法：
 *     if (!lib.weapon || typeof lib.weapon.usableForCombat !== "function") return true;
 * 而 **lib 是扁平命名空间**：每个 lib/*.js 的导出直接挂在 lib 上，
 * 实测 lib.usableForCombat / lib.killPowerOf / lib.COMBAT_RULE 全在，
 * 根本没有 lib.weapon 这个子对象（同一条教训已经写过两次：
 * perception/view.js 的 sharedDoorHint、lib/flee.js 的 staminaApi）。
 * 于是那个 typeof 判定**恒为失败** → canKillNow 对任何手持武器返回 true：
 * 厨房刀 0.465、煎锅 0.45、螺丝刀 0.3 全被当成致命武器。
 * 后果是第 55 代新加的 grabFightWhenArmed（贴脸就打）被弱武器错误触发，
 * 同时 tactics 的姿态准入也被放开 —— 两扇本该互斥的门一起开了。
 * 第 54 代手里是杠铃 minDamage 1.8，那才是真正该打的一代；
 * 这个兜底让代码再也分不清杠铃和煎锅。
 *
 * 现在的口径：canKillHeld(raw) 是本文件的导出，也是**唯一入口**，两个反射都只调它：
 *   ① 手里空的 → false；
 *   ② 逐级回退，**先命名空间、再扁平**，命中即短路（就是两三次属性读，不遍历导出）：
 *        lib.weapon.usableForCombat(held) → lib.usableForCombat(held)；
 *   ③ 只剩 killPowerOf 的退路：lib.weapon.killPowerOf / lib.killPowerOf
 *      与 COMBAT_RULE.minDamage（**全仓唯一的 0.9**，就在本文件）比；
 *   ④ 一条都取不到 → **false**。保守方向与上面第 14 代那条一致：
 *      把真家伙误判成不能打，最多是多跑几步（guard 会走已被实测证明有效的 peel 分支）；
 *      把弱武器误判成能打，是站在 0.5 米上被啃死。
 * 阈值一个数字都没在这里重写：②走的就是本文件的 usableForCombat，③比的是 COMBAT_RULE。
 */

/**
 * 能接战的底线：伤害够（并且耐久还剩两成）。tactics 用的就是这两条。
 * minRange 只作参考保留（有些调用方要拿它和僵尸距离对账），
 * **不再**作为「能打」的放行条件 —— 第 14 代就是被它放进来一把 0.85 米触及的木桩。
 */
export const COMBAT_RULE = { minDamage: 0.9, minRange: 0.95, minConditionRatio: 0.2 };

/** 枪械：没子弹就是废铁，近战判据一律跳过。 */
const GUN_TYPE = /gun|rifle|pistol|revolver|shotgun|sniper/i;

/** 升到这把之前要强出多少才算值得绕路（1.15 = 一成半）。 */
const UPGRADE_MARGIN = 1.15;

/**
 * 「换上」的四种结局（compareUpgrade 的 kind）：
 *   nothing —— 手头没有 / 读不到分数，该换上；
 *   unclear —— 两侧数据齐全度不一样，分数不可比，不凭猜换；
 *   better  —— 候选严格更强，该换上；
 *   keep    —— 打平或更差，留着手里那件。
 */
export const UPGRADE_KIND = { NOTHING: "nothing", UNCLEAR: "unclear", BETTER: "better", KEEP: "keep" };

/** 分数容差：差在这个范围内就当相等（浮点比较必须留这一格）。 */
const SCORE_EPS = 1e-6;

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
 * 这一下能砍多疼：**就是 minDamage**（第 14 代新增的导出）。
 *
 * 为什么单拎出来：tactics 要拿「打得疼不疼」和「僵尸有几只、离多近」一起对账，
 * 过去只能自己去读 weapons 子对象或扁平字段，两处形状不同就又漂了。
 * 口径：快照没有伤害数据 → 0（不敢保证打得死，就按 0 算）；
 *       枪 → 0（近战判据不适用）；其余照实返回 statsOf 读到的 minDamage。
 * 注意这里**不**做耐久折算 —— 那是 conditionRatio / meleeScore 的事，
 * 判「能不能打」由 usableForCombat 把两者合起来看。
 */
export function killPowerOf(item) {
  const stats = statsOf(item);
  if (!stats) return 0;
  if (stats.ranged) return 0;
  const power = num(stats.minDamage);
  return power > 0 ? power : 0;
}

/**
 * 这把东西够得到多远（格）。取不到时返回 0，调用方自己决定怎么处理「不知道」。
 * 与 killPowerOf 配套：够得到 + 打得疼，才是「能在这一米上解决问题」。
 */
export function reachOf(item) {
  const stats = statsOf(item);
  if (!stats) return 0;
  return num(stats.maxRange);
}

/**
 * 手里这件东西真能打吗：不是枪、耐久还剩两成、**而且伤害真的够**。
 *
 * 第 14 代：射程达标不再单独放行（木桩 maxRange 达标、实际触及 0.85 米，
 * 够不到贴着身子的僵尸，却让 tactics 判「能打」，人站在原地被咬到 0%）。
 * 快照完全没有伤害数据时也返回 false —— 见文件头，判错的代价不对称。
 */
export function usableForCombat(item) {
  if (!item) return false;
  const stats = statsOf(item);
  if (!stats) return false;
  if (stats.ranged) return false;
  if (conditionRatio(item) < COMBAT_RULE.minConditionRatio) return false;
  if (!stats.isWeapon) return false;
  return killPowerOf(item) >= COMBAT_RULE.minDamage;
}

/**
 * 手里握着的那把，**现在**能不能把僵尸打死 —— 反射层（guard / tactics）的唯一入口。
 *
 * 为什么要有它（第 56 代）：第 55 代 guard 与 tactics 各写了一份 canKillNow，
 * 都带一句「取不到 lib.weapon 就当能打死」的兜底；而 lib 是扁平命名空间，
 * 那句 typeof 恒为失败 → 煎锅 0.45、厨房刀 0.465、螺丝刀 0.3 全被判成致命武器，
 * 「贴脸就打」的分支和 tactics 的姿态准入两扇门一起开了。
 *
 * 判据逐级回退，**先命名空间、再扁平**，命中即短路（不遍历任何导出）：
 *   ① lib.weapon.usableForCombat(held)   —— 万一哪天 lib 换成命名空间形状；
 *   ② lib.usableForCombat(held)          —— 实测的形状：本文件的导出直接挂在 lib 上；
 *   ③ lib.weapon.killPowerOf / lib.killPowerOf 与 COMBAT_RULE.minDamage 比 ——
 *      只剩伤害读数时的退路，阈值仍取本文件那一处 0.9，不在别处另造数字；
 *   ④ 一条都取不到 → false（保守）。弱武器绝不能被当成致命武器：
 *      guard 会走已被实测证明有效的 peel 分支（0.4 米 → 7.86 米），而不是站桩。
 *
 * 空手直接 false，不做任何 lib 探测 —— 这是最常见的调用，先短路掉。
 */
export function canKillHeld(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;

  const ns = typeof lib !== "undefined" && lib ? lib : null;
  const nested = ns && ns.weapon
    && (typeof ns.weapon === "object" || typeof ns.weapon === "function")
    ? ns.weapon
    : null;

  // ① 命名空间形状（历史 / 将来的兼容路径）。
  if (nested !== null && typeof nested.usableForCombat === "function") {
    return nested.usableForCombat(held) === true;
  }
  // ② 扁平形状 —— 实测 lib 就是这一种，正常情况下在这里就短路返回了。
  if (ns !== null && typeof ns.usableForCombat === "function") {
    return ns.usableForCombat(held) === true;
  }
  // ③ 只剩伤害读数：与 COMBAT_RULE.minDamage 比（阈值只许来自本文件）。
  let powerOf = null;
  if (nested !== null && typeof nested.killPowerOf === "function") powerOf = nested.killPowerOf;
  else if (ns !== null && typeof ns.killPowerOf === "function") powerOf = ns.killPowerOf;
  if (powerOf !== null) {
    const power = Number(powerOf(held));
    return Number.isFinite(power) && power >= COMBAT_RULE.minDamage;
  }
  // ④ 什么判据都取不到：按「打不死」处理。缺数据的代价必须落在「多跑几步」这一侧。
  return false;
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

/**
 * 这一侧到底有没有 minDamage 这个数（只判字段在不在，不碰任何伤害公式）。
 *
 * 为什么必须判：现场回读 state.equippedWeapon 是扁平形态、**只有 maxDamage 没有 minDamage**，
 * 而容器里的候选带着完整的 weapon{maxDamage, minDamage}。这时 meleeScore 对两边
 * 算的是两把不同的尺子（手头 (0.5+0)/2 = 0.25、候选 (0.4+0.3)/2 = 0.35），
 * 一比就会把开罐器判成「更强」。所以两侧口径不一致时干脆不比。
 *
 * 第 15 代起从 skills/scavenge_run.js 搬到本文件：comparentUpgrade 要拿它当闸门，
 * 判据只许有一份，技能里只许调这里。
 */
export function hasMinDamage(item) {
  if (!item || typeof item !== "object") return false;
  const nested = item.weapon && typeof item.weapon === "object" ? item.weapon : null;
  if (nested && nested.minDamage !== undefined && nested.minDamage !== null) return true;
  return item.minDamage !== undefined && item.minDamage !== null;
}

/**
 * 手里现在握着的那把武器：{ raw, name, score, detailed }；空手返回 null。
 * 同样从 skills/scavenge_run.js 搬来 —— 现在武器和背包两条分支都要读「手头那件」。
 */
export function heldNameOf(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return null;
  return {
    raw: held,
    name: String(held.name || held.fullType || "手里的家伙"),
    score: meleeScore(held),
    detailed: hasMinDamage(held)
  };
}

/**
 * 背上已经背着的那只包（state.backBag 的原始对象）；没背返回 null。
 * 形态不保证（可能是字符串、也可能是对象），所以调用方只许把它当「有没有」用，
 * 具体容量一律回读 state.maxWeight —— 本文件不猜游戏怎么算。
 */
export function wornBagOf(raw) {
  const bag = ((raw || {}).state || {}).backBag;
  if (bag === undefined || bag === null) return null;
  return bag;
}

/**
 * 「已经有一件了，这件新的值不值得换上」—— **唯一一份**比较规则（第 15 代）。
 *
 * candidate / carry 都只走 check 这一个函数比大小，两侧永远是同一把尺子：
 *   scoreOf(item)  —— 这一件值多少分；
 *   detailedOf(item) —— 这一侧的数据齐不齐（武器 = 有没有 minDamage）。
 * 返回 { kind, gain, held }：
 *   kind = noth    手头没有 / 读不到分数 → 该换上；
 *        = unclear 两侧齐全度不一样 → 不凭猜换（宁可留着手里那件）；
 *        = better  严格更强（差 > SCORE_EPS）→ 该换上；
 *        = keep    打平或更差 → 留着手里那件。
 * 调用方只管「换上用哪个原语」（equip_weapon / wear_item）和怎么打浮字。
 */
export function compareUpgrade(candidate, held, options) {
  const opts = options || {};
  const scoreOf = typeof opts.scoreOf === "function" ? opts.scoreOf : meleeScore;
  const detailedOf = typeof opts.detailedOf === "function" ? opts.detailedOf : hasMinDamage;
  const gain = num(scoreOf(candidate));
  if (!held) return { kind: UPGRADE_KIND.NOTHING, gain: gain, held: null };

  const have = num(scoreOf(held));
  // 手里那件读不到分数：不知道现在用的是什么，不敢拿它当基准去换。
  if (!(have > 0)) return { kind: UPGRADE_KIND.NOTHING, gain: gain, held: held };

  // 两侧齐全度不一样：分数是两把尺子，不换。
  if (detailedOf(held) !== detailedOf(candidate)) {
    return { kind: UPGRADE_KIND.UNCLEAR, gain: gain, have: have, held: held };
  }
  if (gain > have + SCORE_EPS) {
    return { kind: UPGRADE_KIND.BETTER, gain: gain, have: have, held: held };
  }
  return { kind: UPGRADE_KIND.KEEP, gain: gain, have: have, held: held };
}
