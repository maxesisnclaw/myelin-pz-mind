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
 * ── 第 7 代 ──────────────────────────────────────────────────
 * 一、逃命半径从 6 收到 4。街边长期有 5-10 米游荡僵尸的城区里，「6 米内有僵尸就逃」
 *    让身体 4Hz 一直在逃跑、把正在跑的搜刮航点反复顶掉，两趟扫街一件东西没拿到；
 *    而真正贴身的接管线是 guard 的 2.5 米。4~6 米只是「留意」，不是「收队」。
 * 二、逃跑动作改为直接复用 lib.flee.action（nav_goto + 关护栏 + 同一份落点）。
 *    原来这里发 nav_head dist 14/16，guard 发 nav_goto dist 22，两者是不同的动词，
 *    2.5 米之内同时开火就是互相取消；现在三处下发的是字面同一个意图，桥按续租处理。
 *    方位轮换（跑不过去就换下一个安全方位）也随之下放到 lib.flee，唯一一份。
 *
 * ── 第 16 代：null 被当成 0，人凭空被推着走 ────────────────────
 * 现场：三只僵尸全部 targetsPlayer:false / sameBuilding:false / meleeReachable:false，
 *       最近 18.12 米。按 lib.threats.hostileOf 一只真实威胁都没有，
 *       signals.threats.hostileNearest 是 **null**（不是 0，也不是缺字段）。
 * 病因：nearestHostile() 里 `Number(threats.hostileNearest)` —— Number(null) === 0。
 *       于是「一只威胁都没有」被读成「僵尸贴脸 0 米」，nearest < FLEE_RADIUS 恒成立，
 *       step 每帧返回 fleeAction(raw)，control.intent 的 seq 从 4025 一路涨到 4138，
 *       身体被一条根本不存在的威胁推着走。
 * → 一、nearestHostile 只认真正的 number（typeof === "number"），
 *      null / undefined / 字符串一律当「没有这个数」；
 *      取不到任何数值时返回 Infinity —— 缺数据绝不能当成「贴脸」。
 *   二、step 里拿到 lib.flee 的 null 动作时，返回 { action: null, reason: "no_real_threat" }，
 *      绝不下发任何动作。lib.flee.action 现在自带闸门（没有真威胁 / 最近的还在 20 格外
 *      就返回 null），这里是它的第一道消费者，必须能安全接住。
 *
 * ── 第 17 代：动作落地保护 —— 一次搬运必须能跑完 ────────────────
 * 现场铁证：
 *   · state.recentActions 里 ISWalkToTimedAction 与 ISInventoryTransferAction
 *     在**同一个 tick**（143211）双双 cancelled —— 这就是 preempt 的签名；
 *   · control.intent 恒为 {kind:"navigate",stance:"head",anchor:{dir:"W",dist:16},
 *     params:{run:true}}，seq 已涨到 4323；
 *   · 而最近僵尸在 20.79 米、targetsPlayer 全为 false，一只真实威胁都没有。
 * 也就是说：本反射每 250ms 下发一条逃跑令，把刚下单的搬运顶掉。
 * 实测连续 28 次 ISInventoryTransferAction 全部 cancelled，
 * 人站在货架 0.18 格、手边就是满耐久单手斧，却空手流到 50% 血。
 * 搬一件东西 / 握一把武器需要约 1 秒不被打断，这 1 秒里谁也不许开火。
 * → 在所有会返回 action 的分支**之前**加一条提前返回：
 *     state.currentActions、control.intent，或者 state.recentActions 最近 2 条里
 *     有 ISInventoryTransferAction / ISEquipWeaponAction 且 outcome 还不是 done/cancelled
 *     → { action: null, reason: "inventory_action_in_flight" }，本帧不下发任何动作。
 *   唯一例外：真实威胁 ≤ 2.5 格**且** state.bodyHealth ≤ 20 —— 那时逃命优先。
 *   判据直接从 raw 读字段，刻意不经过上面的 nearestHostile：
 *   哪怕上层距离判定又算错一次，一次搬运也能跑完。
 *   带 12 秒卡死保护：同一条「在飞」的记录挂过 12 秒还没变，说明它自己卡死了，
 *   不能再为它把整个反射静音（否则一次卡死的搬运就能让人永远不逃）。
 *
 * ── 第 18 代：直线距离永远不许当威胁 ──────────────────────────
 * 第 16 代已经把 Number(null) === 0 那笔债还了（realNumber 只认 typeof number），
 * 但 nearestHostile 的**最后一级回退**还留着 signals.threats.nearest。
 * 那个字段是**直线距离**：隔着一堵墙、隔着同一栋楼的一层楼板，都会算出「3 米」。
 * 于是「没有真实威胁」又能绕过 typeof 闸门，从后门塞回来一个数，
 * 人又被一条穿墙的威胁推着走 —— 和第 16 代一模一样的病，只是换了入口。
 * → 去掉这一级回退。取值顺序只剩两级：
 *     threats.hostileNearest（只认 typeof number）
 *     → lib.flee.nearestOf(raw)（同一套真实威胁判据，signals 缺字段时的兜底）
 *     → Infinity。
 *   Infinity 的含义就是「不逃」，这是「一只真实威胁都没有」唯一的答案。
 *   standingNearby 同样只认 typeof number，取不到就回退 0（那里 0 的语义是「近处没人」，
 *   与距离判据相反，所以它的缺省值本来就是 0，保持不动）。
 *
 * ── 第 19 代：斧头挥到一半就被自己人拉走 ──────────────────────────
 * 第 7 代铁证：单手斧 10/10 在手上整整 60 分钟，zombieKills = 0，一次都没挥出去。
 * 现场签名：僵尸距离在 0.54m 到 6.85m 之间反复摆动 15 分钟却始终不死 ——
 * 「挥到一半被拉走」。引擎自己已经发起了 zombie_at_arm / critical_melee_escape，
 * 而本反射因为 nearest < FLEE_RADIUS 每 250ms 下发一条撤离令，把那一刀顶成 cancelled。
 * 第 17 代的落地保护只认搬运 / 握武器 / 开门，唯独没认近战 ——
 * 可近战恰恰是最需要「这一帧别插嘴」的动作：一次挥砍约半秒，被顶掉一次就白挨一次咬。
 * → 一、新增独立的近战闸门 meleeGate()，排在落地保护之前：
 *      state.currentActions 或 state.recentActions 最近 2 条里出现
 *      zombie_at_arm / ISMeleeAction / ISAttackAction / critical_melee_escape
 *      且 outcome 未结束 → 本帧只返回 { action: null, reason: "melee_action_in_flight" }，
 *      绝不发 nav_* / combat_stance。
 *   二、唯一例外：血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住 —— 那时逃跑仍然优先。
 *   三、带 12 秒卡死保护（同一条挥砍记录挂过 12 秒还没变就不再为它静音）。
 *   四、只屏蔽「动作」，不屏蔽「有僵尸靠近」这类描述性状态，否则整段交战都会被静音。
 *
 * ── 第 20 代：缺数据被当成「血 0」，于是永远不接战、闸门却永远误放行 ──
 * 这是第 16 代那条 Number(null) === 0 的同一个病，只是换了入口：血量。
 * 病因：healthOf() 写的是 `return Number(vitals.health) || 0`。
 *   · signals.vitals.health 缺失 / 为 null 时 Number(...) 是 NaN，`|| 0` 给出 0；
 *   · 还有更隐蔽的一层：perception 用 lib.roundNumber(state.bodyHealth) 生成这个字段，
 *     而 roundNumber(null / undefined) === 0 —— 「原始字段压根没有」在 signals 里
 *     长得和一个漂亮的「血 0」一模一样。
 * 后果一：接战判据 health > FIGHT_HEALTH(70) 对 0 恒不成立 —— 手里真有真武器也绝不接战。
 * 后果二：两道友情闸门（landingGate / meleeGate）把 0 读成「已经濒死」，
 *   于是 ESCAPE_HEALTH(20) / MELEE_ESCAPE_HEALTH(15) 的例外在「血量未知」时被当成满足，
 *   该让路的那一帧不让路 —— 一次搬运、一刀，就这么被自己人顶掉。
 * → 一、realNumber（第 16 代那条 typeof === "number" && isFinite 判据）是本文件
 *      唯一的数感判据：healthOf 与 bodyHealthOf 都只用它，不再出现第二套 Number(...)。
 *   二、healthOf 取值顺序：signals.vitals.health → signals.vitals.bodyHealth
 *      → raw.state.bodyHealth / raw.state.health（走同一个 bodyHealthOf）。
 *      投影层给出的 0 必须由 raw 背书：raw 里一个血量字段都没有，这个 0 就是缺数据的
 *      伪装，继续往下回退，最终返回 null。
 *   三、null 的语义是「不知道」，不是「0 血」：
 *      · 接战一律要求 health !== null（未知时保守不接战，绝不上前拼命）；
 *      · 两道闸门的濒死例外都要求 health !== null 才可能成立
 *        （未知时照旧让路，绝不放行打断）。
 *   四、bodyHealthOf 原来对两个 raw 字段用的是 Number()：state.bodyHealth 为 null 时
 *      Number(null) === 0，又把「缺数据」变回「血 0」，闸门那条路等于没修。本代一并
 *      改成 realNumber，取不到返回 null。
 *   五、没有新增每帧遍历，没有改任何常量数值，其它分支语义原样不动。
 *
 * ── 第 39 代：血量链最后一级没有**单位**消歧（第三次同源缺陷）──────
 * 第 20 代把「缺数据当成 0 血」堵住了，本次要堵的是它的孪生病：**比例当成点数**。
 * 现场铁证：
 *   · state.bodyHealth = 100 —— 0–100 的**点数**刻度（0 就是死）；
 *   · state.health     = 1   —— 0–1 的**比例**刻度。
 * 两处取值链（本文件第 20 代的 healthOf / bodyHealthOf、reflex/guard 第 35 代的
 * healthStrict）的最后一级都写着「raw.state.health 有数字就采信」，谁都没写单位。
 * 平时 bodyHealth 在，链在前面就命中了，看不出来；可只要 bodyHealth 整个字段缺失、
 * 只剩 state.health = 0.62，链路就把「六成血」读成「0.62 血」：
 *   · 接战判据 health > FIGHT_HEALTH(70) → 恒不成立，手持真武器也绝不接战；
 *   · landingGate 的 ESCAPE_HEALTH(20)、meleeGate 的 MELEE_ESCAPE_HEALTH(15)
 *     两个濒死例外 → 恒成立，该让路的那一帧反而被放行打断 ——
 *     一次搬运、一刀，就这么被自己人顶掉（和第 20 代一模一样的后果）。
 * 这已经是同一个病第三次落地（第 20 代 tactics、第 35 代 guard、本次），
 * 病根始终是**同一份链抄了两份，谁都没写单位**。
 * → 一、本文件不再持有自己的血量链：healthPointsOf 一律转交
 *      lib/value.healthPointsOf(raw, view)（取值链 + 单位消歧，全仓唯一一份：
 *      v > 0 且 v ≤ 1 → 乘 100；v > 1 → 原样点数；v === 0 → 仍是 0；都没有 → null）；
 *   二、bodyHealthOf(raw) = lib.healthPointsOf(raw, null)：只看 raw 的那几个字段，
 *      单位消歧与新链逐字同一份，绝不各写一遍；
 *   三、返回值的单位永远是 0–100 点数，null 仍然是「不知道」（第 20 代的三条口径
 *      一个字都没改：未知不接战、两道闸门的濒死例外都要求 non-null）；
 *   四、lib 缺一块时两个函数都返回 null —— 宁可说「不知道」，也绝不在这里再抄第三份；
 *   五、常量一个数值都没动（FIGHT_HEALTH 70 / ESCAPE_HEALTH 20 /
 *      MELEE_ESCAPE_HEALTH 15 都是点数刻度的门槛），本帧行为零变化：
 *      现场 bodyHealth = 100，走的还是点数那一档，结果仍是 100。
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
 * 「落地型」动作：搬一件东西进背包、把武器握到手上。
 * 这两件事都需要约 1 秒不被打断，被顶掉一次就等于白干一次。
 */
const LANDING_ACTION_HINT = /ISInventoryTransferAction|ISEquipWeaponAction|InventoryTransfer|EquipWeapon/i;

/**
 * 「正在挥砍」的动作名特征（第 19 代）。
 * 只认引擎真的在执行的攻击动作，不认「有僵尸靠近」这类描述性状态 ——
 * 后者会让人在整段交战里都被静音，那是另一种死法。
 */
const MELEE_ACTION_HINT = /zombie_at_arm|ISMeleeAction|ISAttackAction|ISMeleeAttack|critical_melee_escape/i;

/** 已经结束的 outcome：这些不是「正在做」，不该再为它让路。 */
const SETTLED_OUTCOME = /done|complet|cancel|abort|fail|interrupt|reject|releas|preempt|supersed|replac/;
/** 只回看最近两条动作记录：更早的跟此刻手上的活无关。 */
const RECENT_WINDOW = 2;
/** 逃生例外：真实威胁这么近 + 血这么低，才允许打断一次搬运。 */
const ESCAPE_RANGE = 2.5;
const ESCAPE_HEALTH = 20;
/**
 * 近战闸门的例外：血 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住时，才允许把这一刀放下先逃。
 * 单独一组数字，不借用搬运的 20 —— 那时这一刀已经救不了命了。
 */
const MELEE_ESCAPE_HEALTH = 15;
const SURROUND_RANGE = 2.5;
const SURROUND_MIN = 2;
/** 卡死保护：同一条「在飞」的记录挂过这么久还没变，就不再为它静音。 */
const LANDING_GRACE_MS = 12000;
const MELEE_GRACE_MS = 12000;
/** 4Hz 一帧约 250ms：拿不到毫秒时钟时，用桥的 frame 折算一个。 */
const FRAME_MS = 250;

/**
 * 「这条动作在飞多久了」的观测记忆。
 * 热加载会清空它，代价只是重新起算 12 秒，不会退化成永久静音。
 */
const landingTrace = { sig: null, at: 0 };
/** 近战闸门单独一份指纹：挥砍和搬运互不干扰。 */
const meleeTrace = { sig: null, at: 0 };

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
 * 只认「真的是个数字」的字段 —— **本文件唯一的数感判据**（第 16 代立的规矩）。
 * Number(null) === 0，把「一只威胁都没有」读成「僵尸贴脸」，也把「血量未知」读成「血 0」。
 * null / undefined / 空串 / 布尔 / NaN / Infinity 一律不算数，返回 null（=「没有这个数」）。
 * 距离走这一条，不许再出现第二套 Number(...) || 0 的写法。
 * 血量另有一条更严的路：lib/value.healthPointsOf（第 39 代：连单位一起管）。
 */
function realNumber(value) {
  if (typeof value === "number" && isFinite(value)) return value;
  return null;
}

/**
 * 真实威胁的最近距离（格）。
 * 顺序：signals.threats.hostileNearest（只认 number）→ lib.flee.nearestOf（同一套真实判据）。
 * 两级都取不到就是 Infinity。
 *
 * 第 18 代删掉的那一级：signals.threats.nearest 是**直线距离**，隔墙的僵尸也算数，
 * 它会把「没有威胁」从后门塞回一个假数值，等于把第 16 代的病又请回来。
 * 一只真实威胁都没有时返回 Infinity，缺数据也是 Infinity：
 * 宁可不逃，也绝不凭空造一个距离出来。
 */
function nearestHostile(view, raw) {
  const threats = threatsOf(view);

  // 一、唯一权威字段，且必须真的是 number（null 不是 0）。
  const v = threats.hostileNearest;
  if (typeof v === "number" && Number.isFinite(v)) return v;

  // 二、signals 缺字段时的兜底：lib.flee 用的是同一套真实威胁判据，不是直线距离。
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const nearest = realNumber(shared.nearestOf(raw));
    if (nearest !== null) return nearest;
  }

  // 三、刻意不读 threats.nearest：那是直线距离，穿墙的僵尸也会被当成威胁。
  return Infinity;
}

function standingNearby(view) {
  const threats = threatsOf(view);
  // 同样只认 typeof number：null 不是「近处有 0 只」，是「这个数没给」。
  const within3 = threats.hostileWithin3;
  if (typeof within3 === "number" && Number.isFinite(within3)) return within3;
  return realNumber(threats.standingNearby) || 0;
}

/* ── 血量读数：全仓唯一口径在 lib/value.healthPointsOf（第 39 代）──── */

/**
 * raw 上的原始血量，单位是 **0–100 点数**；取不到返回 null（「不知道」）。
 *
 * 第 20 代这里曾是「state.bodyHealth → state.health，两级都只认 realNumber」，
 * 但最后一级漏了**单位**：state.bodyHealth 是 0–100 点数，state.health 是 0–1 比例
 * （现场铁证 bodyHealth = 100、health = 1）。只认 number 的话，
 * bodyHealth 一缺失、只剩 state.health = 0.62，这里就返回 0.62 ——
 * 调用方会把它当成「0.62 分的血」，两道闸门的濒死例外全部误判开放行。
 *
 * 所以现在只转交 lib.healthPointsOf(raw, null)：value(view) 传 null 表示
 * 「只看 raw 的原始字段」，单位消歧与新链逐字同一份（v > 0 且 v ≤ 1 → 乘 100）。
 * 本文件不再持有第二个血量实现；lib 缺一块就返回 null（不知道），
 * 宁可保守，也绝不在这里再抄第三份。
 */
function bodyHealthOf(raw) {
  if (typeof lib.healthPointsOf === "function") return lib.healthPointsOf(raw, null);
  return null;
}

/**
 * 这一帧的血量，单位是 **0–100 点数**；取不到就是 null（「不知道」），绝不当成 0。
 *
 * 第 20 代在这里修的是「缺数据当成 0 血」；第 39 代修的是它的孪生兄弟
 * 「比例当成点数」—— 同一个病第三次落地（第 20 代本文件、第 35 代 guard、本次），
 * 病根是同一份取值链抄了两份、谁都没写单位。
 * 现在链只有一份，住在 lib/value.healthPointsOf：
 *   1) 投影值 signals.vitals.health（0 必须由 raw 背书，且单位先定源）；
 *   2) 投影值 signals.vitals.bodyHealth（同上）；
 *   3) raw.state.bodyHealth（0–100 点数，原样）→ raw.state.health（0–1 比例，乘 100）；
 *   4) 全取不到 → null。
 * 本文件只转交，返回 null 的语义仍然是「不知道」：
 * 接战一律要求 non-null，两道闸门的濒死例外也都要求 non-null。
 */
function healthOf(view, raw) {
  if (typeof lib.healthPointsOf === "function") return lib.healthPointsOf(raw, view);
  return null;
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

/* ── 动作落地保护（第 17 代）─────────────────────────────────────── */

/**
 * 一条动作记录（字符串或对象）里的文字。
 * currentActions / recentActions 的元素形状不稳定（可能是 "ISInventoryTransferAction"
 * 这样的字符串，也可能是 { type / name / actionType } 这样的对象），所以把所有字符串字段
 * 都扫一遍；只扫一层、最多 24 个键，4Hz 也不会吃掉 5ms 预算。
 */
function actionText(entry) {
  if (entry === null || entry === undefined) return "";
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object") return "";
  let text = "";
  const keys = Object.keys(entry);
  const limit = keys.length < 24 ? keys.length : 24;
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index];
    const value = entry[key];
    if (typeof value === "string") {
      text += " " + value;
    } else if (typeof value === "number" && /name|type|kind|action/i.test(key)) {
      text += " " + String(value);
    }
  }
  return text;
}

/** 列表里（currentActions）有没有正在跑的落地型动作。 */
function landingInList(list) {
  for (const entry of lib.asList(list)) {
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (LANDING_ACTION_HINT.test(text)) return true;
  }
  return false;
}

/** 这条历史记录的 outcome 是不是「已经结束」。没有 outcome 一律当作还在跑。 */
function settledOutcome(entry) {
  if (!entry || typeof entry !== "object") return false;
  const text = String(entry.outcome || entry.status || "").toLowerCase();
  if (text === "") return false;
  return SETTLED_OUTCOME.test(text);
}

/**
 * 最近两条历史记录里，有没有一条落地型动作还没结束。
 * 现场签名是「walk 与 transfer 在同一个 tick 双双 cancelled」——
 * 那说明它被打断了，不是正在跑，所以 cancelled 不算在飞。
 */
function recentLandingInFlight(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (!LANDING_ACTION_HINT.test(text)) continue;
    if (!settledOutcome(entry)) return true;
  }
  return false;
}

/** control.intent 显示身体正在做落地型动作（kind / stance / params 里带名字）。 */
function intentLanding(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const params = intent.params || {};
  const text = String(intent.kind || "") + " " + String(intent.stance || "")
    + " " + actionText(params);
  return LANDING_ACTION_HINT.test(text);
}

/** 这份「在飞」的指纹：同一条记录只要没换过，就不该无限期静音。 */
function landingSignature(list) {
  const items = lib.asList(list);
  const from = items.length > RECENT_WINDOW ? items.length - RECENT_WINDOW : 0;
  let text = "";
  for (let index = from; index < items.length; index += 1) {
    const entry = items[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionText(entry);
    } else {
      text += "|" + String(entry);
    }
  }
  return text;
}

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算（4Hz ≈ 250ms 一帧）。 */
function landingClockOf(raw) {
  const root = raw || {};
  const tick = Number(root.tick);
  if (Number.isFinite(tick) && tick > 0) return tick;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

/**
 * 手上是不是正有一条「搬东西 / 握武器」在落地。
 * 带卡死保护：同一条记录挂过 LANDING_GRACE_MS 还没变，说明它自己卡死了，
 * 这时必须放行，否则一次卡死的搬运就能让人永远不敢逃。
 */
function landingBusy(raw) {
  const state = (raw || {}).state || {};
  const current = landingInList(state.currentActions);
  const recent = current ? false : recentLandingInFlight(raw);
  const intent = intentLanding(raw);

  if (!current && !recent && !intent) {
    landingTrace.sig = null;
    landingTrace.at = 0;
    return false;
  }

  const sig = (current ? "cur:" + landingSignature(state.currentActions) : "")
    + "|rec:" + landingSignature(state.recentActions)
    + (intent ? "|int" : "");
  const clock = landingClockOf(raw);

  if (landingTrace.sig !== sig || !(clock > 0) || !(landingTrace.at > 0) || clock < landingTrace.at) {
    landingTrace.sig = sig;
    landingTrace.at = clock > 0 ? clock : 0;
    return true;
  }
  if (clock - landingTrace.at > LANDING_GRACE_MS) return false;
  return true;
}

/**
 * 真实威胁的最近距离（格），一只都没有时 Infinity。
 * 直接从 raw 算，不经过 nearestHostile —— 这条保护要能扛住上层数值再出错一次。
 */
function realNearestHostile(raw) {
  const state = (raw || {}).state || {};
  let best = Infinity;
  for (const zombie of lib.asList(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/**
 * 这一帧要不要为「正在落地的那件东西」闭嘴。
 * 返回 true 就是「本帧绝不下发任何动作」，唯一例外写在下面：
 * 真实威胁 ≤ 2.5 格且 bodyHealth ≤ 20 时，逃命优先于一次搬运。
 *
 * 第 20 代：health 取不到就是 null（「不知道」），这时例外**视为不满足**，
 * 照旧让路 —— 绝不能因为「不知道血量」就当成「已经濒死」而放行打断。
 * 第 39 代：这里的 health 已经是 0–100 点数（比例值会先换算），
 * 所以 state.health = 0.62 再也不会被当成「0.62 分的血」骗开这条例外。
 */
function landingGate(raw) {
  if (!landingBusy(raw)) return false;
  const nearest = realNearestHostile(raw);
  const health = bodyHealthOf(raw);
  if (nearest <= ESCAPE_RANGE && health !== null && health <= ESCAPE_HEALTH) return false;
  return true;
}

/* ── 近战保护（第 19 代）────────────────────────────────────────── */

/** currentActions 里有没有一条真正的挥砍。 */
function meleeInList(list) {
  for (const entry of lib.asList(list)) {
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (MELEE_ACTION_HINT.test(text)) return true;
  }
  return false;
}

/**
 * 最近两条历史里，有没有一条挥砍还没结束。
 * cancelled / aborted / preempted 说明它已经被人顶掉了，不是「正在挥」；
 * 没有 outcome 的记录（或字符串记录）一律当作还在跑 —— 宁可多让一帧，也别把刀拉走。
 */
function recentMeleeInFlight(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (!MELEE_ACTION_HINT.test(text)) continue;
    if (typeof entry !== "object") return true;
    const outcome = String(entry.outcome || entry.status || "").toLowerCase();
    if (outcome === "" || !SETTLED_OUTCOME.test(outcome)) return true;
  }
  return false;
}

/** 动作列表 + 最近两条的指纹，用来判断「是不是同一条挥砍挂住了」。 */
function meleeSignature(raw) {
  const state = (raw || {}).state || {};
  let text = "";
  for (const entry of lib.asList(state.currentActions)) {
    if (!entry) continue;
    text += "|c:" + actionLabelOf(entry);
  }
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|r:" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionLabelOf(entry);
    } else {
      text += "|r:" + String(entry);
    }
  }
  return text;
}

function actionLabelOf(entry) {
  return typeof entry === "string" ? entry : actionText(entry);
}

/** 身体此刻是不是正在挥砍。带 12 秒卡死保护，不会把反射永久静音。 */
function meleeBusy(raw) {
  const state = (raw || {}).state || {};
  const current = meleeInList(state.currentActions);
  const recent = current ? false : recentMeleeInFlight(raw);

  if (!current && !recent) {
    meleeTrace.sig = null;
    meleeTrace.at = 0;
    return false;
  }

  const sig = (current ? "cur:" + meleeSignature(raw) : "") + "|rec:" + meleeSignature(raw);
  const clock = landingClockOf(raw);

  if (meleeTrace.sig !== sig || !(clock > 0) || !(meleeTrace.at > 0) || clock < meleeTrace.at) {
    meleeTrace.sig = sig;
    meleeTrace.at = clock > 0 ? clock : 0;
    return true;
  }
  if (clock - meleeTrace.at > MELEE_GRACE_MS) return false;
  return true;
}

/** 2.5 格内被几只真实威胁围着。只认 hostile 标记与真正的 number 距离。 */
function surroundedCount(raw) {
  const state = (raw || {}).state || {};
  let count = 0;
  for (const zombie of lib.asList(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = realNumber(zombie.distance);
    if (distance !== null && distance <= SURROUND_RANGE) count += 1;
  }
  return count;
}

/**
 * 这一帧要不要为「正在挥的那一刀」闭嘴。
 * 返回 true 就是「本帧绝不发 nav_* / combat_stance」。唯一例外：
 * 血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住 —— 那时这一刀已经救不了命，逃跑仍然优先。
 *
 * 第 20 代：health 为 null（「不知道」）时例外**视为不满足**，
 * 照旧让这一刀落地 —— 缺数据不是濒死，不能拿它当打断的理由。
 * 第 39 代：health 的单位已是 0–100 点数，MELEE_ESCAPE_HEALTH(15) 一个数值都没动。
 */
function meleeGate(raw) {
  if (!meleeBusy(raw)) return false;
  const health = bodyHealthOf(raw);
  if (health !== null && health <= MELEE_ESCAPE_HEALTH && surroundedCount(raw) >= SURROUND_MIN) {
    return false;
  }
  return true;
}

export function step(view, raw, mem) {
  // 0a) 近战保护（第 19 代）：斧头已经砍下去的时候，这一帧谁也不许喊逃。
  //     第 7 代的现场：满耐久单手斧在手 60 分钟、击杀 0，
  //     每次 currentActions 出现 zombie_at_arm / critical_melee_escape，
  //     就被这里的撤离令顶成 cancelled。
  if (meleeGate(raw)) return { action: null, reason: "melee_action_in_flight" };

  // 0b) 动作落地保护：搬一件东西 / 握一把武器要约 1 秒不被打断。
  //     第 17 代的现场：连续 28 次 ISInventoryTransferAction 全部 cancelled，
  //     人站在货架 0.18 格、手边是满耐久单手斧，却空手流到 50% 血。
  //     这一条排在所有会返回 action 的分支之前，并且自己直接读 raw。
  if (landingGate(raw)) return { action: null, reason: "inventory_action_in_flight" };

  const nearest = nearestHostile(view, raw);
  const standing = standingNearby(view);
  // 第 20 代：血量取不到就是 null（「不知道」），不再是「血 0」。
  // 第 39 代：单位一律 0–100 点数，0.62 这种比例值先换算成 62。
  const health = healthOf(view, raw);
  const armed = usableWeapon(view);

  if (nearest > 9) return { action: null, reason: "no_contact" };

  // 血量未知（null）时一律不接战：没有数据就不上前拼命。
  if (armed && health !== null && health > FIGHT_HEALTH && nearest <= 2.5 && standing <= 2) {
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

export const CONSTANTS = {
  FLEE_RADIUS: FLEE_RADIUS,
  FIGHT_HEALTH: FIGHT_HEALTH,
  ESCAPE_RANGE: ESCAPE_RANGE,
  ESCAPE_HEALTH: ESCAPE_HEALTH,
  LANDING_GRACE_MS: LANDING_GRACE_MS,
  MELEE_GRACE_MS: MELEE_GRACE_MS,
  MELEE_ESCAPE_HEALTH: MELEE_ESCAPE_HEALTH,
  SURROUND_RANGE: SURROUND_RANGE,
  SURROUND_MIN: SURROUND_MIN
};
