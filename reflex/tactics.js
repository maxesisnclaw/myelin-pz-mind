/**
 * reflex/tactics.js —— 「什么时候允许进战斗姿态」与「什么时候必须跑」（第 63 代）。
 *
 * ── 四条硬规则（书写顺序 = 判定顺序）──────────────────────────────
 * ① 3.5 米内站着的真威胁 >= 2 只 → **绝不下发 combat_stance**，改下发一次
 *    run:true 的 nav_head 脱离：方向从 raw.sectors 里挑「zombies 最少、clearDist 最大」
 *    的那一扇，dist 取 15~20 格；按 raw.tick 限流 0.75 秒，并**锁存航向**。
 * ② bodyHealth <= 70，或 injuries 里有未包扎的 bleeding / deepWounded → 即使只有一只，
 *    也先跑，绝不下发 combat_stance。
 * ③ 只有**同时**满足「最近那只 meleeReachable 或距离 <= 1.6 米」「3.5 米内站着的
 *    恰好 1 只」「bodyHealth > 70」「没有未包扎伤口」「手里那把真能打死东西」，
 *    才允许下发一次 clear_pocket。
 * ④ 只有「最近僵尸 <= 1.0 米」且「sectors 里没有任何可跑扇区」时，才保留一次应急
 *    clear_pocket；被两只以上围住时这条不生效（① 是绝对的）。
 *
 * ★ 第 60 代追加的全域闸门：**贴身硬线（1.7 米）以内，tactics 一律不发 nav_head。**
 *   凡是「跑」的出口（fleeStep）都要先过这道闸；命中就
 *   return { action: null, reason: "arm_band_defer_to_guard" }，
 *   把贴身圈的方向盘整个让给 reflex/guard.js 的 combat_stance 通道。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★★ 第 63 代新增：**「室内 + 威胁全隔墙」闸门 —— 人在屋里，本文件什么都不发。**
 *
 * 现场铁证（第 62 代逐帧，照抄黑盒）：
 *   (1) enter_building 回「门在 (2133,5908)，站在 (2134,5909)，状态确认室内，房间 hall，
 *       门已经关上，僵尸视线被墙体截断」；
 *   (2) 紧接着 transfer_item 连发两次都回 accepted:true，物品始终没落地
 *       （inventory 7 → 8 件，只多了原本就在包里的辣酱罐头）；
 *   (3) 黑盒紧接着是「打断了一个正在进行的长动作 unarmed_exit_run」，
 *       state.isOutside 变回 true、x 从 2134 变成 2139.45；
 *   (4) 那一帧最近三只：5.01 米 visible:false、5.93 米 visible:false（墙外失明）、
 *       11.59 米 visible:true targetsPlayer:true（还在 11 米外）。
 *
 * 那一笔的首要责任在 guard（它自己发的 unarmed_exit_run），第 63 代已经在
 * reflex/guard.js 里堵上。但**同一个洞在本文件里也开着**：规则 ① / ② 的每一个
 * 出口都是 nav_head（15~20 格、run:true），只要出现「流血 / 低血 / 3.5 米内两只」，
 * 本文件就会朝着 sectors 里最空的那一扇往外踢 —— 人刚关上的门就是被这一脚重新推开的。
 * 而求值链里 guard 返回 action:null（= 我这一帧不动手）之后会**立刻问到本文件**，
 * 所以「让技能拿到方向盘」这件事必须在这里也成立，不能只写在 guard。
 *
 * 判据（与 guard 同源，全仓只有一份实现）：
 *   一、`info.nearest >= 贴身硬线`（值只从 lib/reach 取）—— 贴身档一寸不让，
 *      这一档照旧交给 guard 的推搡 / grab_fight / 撤离；
 *   二、`lib.indoorSafe(raw) === true` —— 人在室内（state.isOutside === false），
 *      而且**每一只**威胁都被墙挡着（lib/threats 的口径：visible / sameBuilding /
 *      sameRoom / meleeReachable / 楼层；贴身线也从 lib/reach 取）；
 *   三、取不到 lib.indoorSafe 或读不到硬线 → 判据不成立（缺数据不许假装安全）。
 * 命中 → return { action: null, reason: "indoor_walled_off_let_finish" }：
 * 连 nav_head 都不发，让技能把柜子翻完、把货架上的武器搬进包。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★★ 第 62 代新增：**「hands_busy」闸门 —— 手上多秒动作在跑时不许发位移。**
 *
 * 第 60 代的死因之一（逐帧遥测，照抄）：
 *   14:58 起就有 1 处流血（ForeArm_R）、没有干净敷料，
 *   身上一直挂着一件可撕的长袖 T 恤（condition 9/10，rippable:RipClothing）。
 *   从 14:58 到 15:13 整整 15 分钟，撕布被受理过多次
 *   （interact_invoke 每次回 {accepted:true, fn:"ISInventoryPaneContextMenu.OnNewCraft",
 *    queue:["ISHandcraftAction"]}），但 state.currentActions 每次回读都是 []，
 *   T 恤始终没变成布条，人最后带着 4 处伤口失血而死。
 *
 * 根因不在技能、不在菜单索引，而在于**反射层的求值链**：
 *   guard 每 250ms 一次 interrupt，几秒的动作永远跑不完；
 *   更隐蔽的一条是**本文件**：
 *     guard 在贴身圈 / 空手脱离态里刻意返回 {interrupt:false, action:null}
 *     （意思是「这一帧我不动手，让租约继续跑」），
 *     而「action:null」在求值链里等于**把方向盘交给下一个槽位** ——
 *     于是 tactics 紧接着补一条 nav_head，照样把刚受理的 ISHandcraftAction abort 掉。
 *   也就是说：**静默让路不等于让路**。guard 闭嘴，tactics 立刻接手，动作一样死。
 *
 * 所以「让动作做完」这条必须写在**每一个会产生位移的槽位**里，不能只写在 guard：
 *   · state.currentActions 非空（引擎手上真有一个动作在跑）；
 *   · 最近僵尸还在 SAFE_ACTION_DIST(2.0) 米以外（嘴还没贴上来）；
 *   · 容忍帧数不超过 HANDS_BUSY_GRACE_FRAMES（防止卡死的动作永久占盘）；
 *   · 手里没有致死武器（有武器时该打就打，不陪它撕布）。
 * 四条都成立 → 这一帧**什么都不发**，连 nav_head 都不发。
 * 贴到 2.0 米以内立刻恢复全部抢占：嘴快贴到身上时，包什么都是次要的。
 *
 * ── 与 guard 的分工 ──────────────────────────────────────────
 * 反射求值顺序是 guard → tactics，两边**各自只返回一个动作**，所以同一帧不可能
 * 既要求移动又要求战斗姿态：guard 只要给出了 action，tactics 这一帧根本不会被问到。
 *
 * ★ 但「guard 返回 action:null」并不等于「tactics 可以随便开火」：
 *   guard 在贴身圈里的 keepStance()（grabbed_hold_peel / arm_band_stance_hold /
 *   unarmed_shove_hold / unarmed_exit_hold / hands_busy_let_finish …）
 *   返回的正是 action:null —— 它的意思是「继续持有现状，别换手」，
 *   而不是「方向盘空出来了」。第 59 代之前本文件读不懂这句话，
 *   于是紧跟着补一条 nav_head，把刚续上的 clear_pocket 顶掉。
 *   第 62 代的处置：连**空手脱离态**也要认账 ——
 *   guard 的 memo.guardCloseMode === "exit" 且它在最近 8 帧内发过东西时，
 *   本文件一律不动手（不换方向、不重发）。
 *
 * ── 第 58 代最后 11 秒的黑盒（活锁的完整波形）─────────────────────
 *   [-11.0s] 1.37m  nav_head {dir:N, dist:12, run:true}
 *   [-10.8s] 0.93m  combat_stance clear_pocket
 *   [- 9.3s] 1.55m  nav_head run:true
 *   [- 8.3s] 0.45m  combat_stance clear_pocket
 *   两条分支每 1~1.5 秒互相 abort 一次，clear_pocket 的相序永远从头再来，
 *   一次都没跑完整 → 流血 1 → 5 处、感染 1 → 6 处，人就死在 0.2~1.5 米之间。
 *
 * ── 这条硬线的数字从哪来（别再各写一份）──────────────────────────
 * 1.7 米是 guard 与 tactics 必须共用的**同一条线**：两边各自拍一个数（1.6 / 1.7 / 2.0）
 * 就会在两条线之间裂出一条「谁都不管」的缝，活锁原样回来。
 *
 * 沙盒拒绝 import / require，reflex/*.js 之间也没有互相 import 的通道
 * （唯一的共享通道 mem 是给状态与帧号用的），
 * 所以跨模块共享常量的唯一合法去处是**扁平的 lib 命名空间**
 * （全仓教训 knowledge/lib_namespace.md）。
 *
 * 于是数字的家只有一个：**lib/reach.js**（ARM_REACH = 1.7、armReach()、inArmBand()）。
 * 本文件先取 lib.inArmBand(dist)，取不到再取 lib.armReach() / lib.ARM_REACH 自己比 ——
 * **一个字面数字都不重写**。只有连 lib/reach 都取不到（病态加载顺序）时，
 * 才按「只要附近有真威胁就保守让路」处理。
 *
 * ── 第 54 代修的账：那个「让路闸」因为单位错配，从上代起一次都没生效 ──────
 * 第 53 代拿 raw.tick（毫秒时间戳）去减 control.frame（帧号），
 * 两个数量级差着十亿倍，guardEscapeRecently **恒为 false**。
 * 现在两边统一用帧号，窗口 GUARD_HANDOFF_FRAMES = 8 帧（4Hz → 2 秒）。
 *
 * ── 第 56 代：「能不能打死」不许再各写一份 ────────────
 * 规则 ③ 的准入曾经在本文件里另有一份 canKillNow，且用 `lib.weapon.usableForCombat` 探测
 * —— lib 是扁平命名空间，`lib.weapon` 子对象不存在，于是 typeof 恒为失败
 * → 任何手持武器都被判成致命武器（厨房刀 0.465、煎锅 0.45、螺丝刀 0.3 全过线）。
 * 现在唯一入口是 lib/weapon.js 的 **canKillHeld(raw)**，取不到时为 false（保守）。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能，这里一行不写。
 */

/** 姿态准入的**唯一**人数口径：这个半径内「站着」的真威胁有几只。 */
const STANDING_RADIUS = 3.5;
/**
 * 规则 ③ 的「已经在伸手范围内」：引擎说 meleeReachable，或最近那只到了这条线。
 * ★ 这条 1.6 是规则 ③ 自己的历史阈值（姿态准入），**不是**贴身硬线；
 *   贴身硬线是 lib/reach 的 1.7，两者用途不同、不许互相顶替。
 */
const STANCE_REACH = 1.6;
/** 四面无路时的最后一道门：僵尸贴到这么近才谈应急姿态。 */
const EMERGENCY_REACH = 1.0;
/** 出了这条线就不归 tactics 管（远处的威胁交给技能和 guard 的接近线）。 */
const ENGAGE_LINE = 3.5;
/** 血线：<= 这条线一律先跑（规则 ②）。 */
const HEALTH_FLOOR = 70;
/** 「可跑扇区」的最低净空（格）：一格也算能挪，0 格才是真的没路。 */
const ESCAPABLE_CLEAR = 1;
/** 脱离限流（毫秒）：0.75 秒内不重发，避免每帧 abort 自己的位移。 */
const FLEE_TICK_MS = 750;
/** 航向锁存时长（毫秒）：同一段脱离里不许改主意。 */
const FLEE_HOLD_MS = 1500;
/** 第 54 代：guard 刚下发撤离后的让路窗口 —— **以帧号计**（4Hz → 8 帧 = 2 秒）。 */
const GUARD_HANDOFF_FRAMES = 8;
/** 旧名保留（别的模块 / 知识库可能引用），含义与上面同一个窗口，单位也是帧。 */
const GUARD_HANDOFF_MS = 2000;
/** 同一姿态的粘滞窗口（毫秒）：已在 clear_pocket 里就别秒续。 */
const STANCE_STICKY_MS = 2000;
/** 冲刺格数区间：要求 15~20 格，按扇区净空挑一档。 */
const FLEE_DIST_MIN = 15;
const FLEE_DIST_MID = 18;
const FLEE_DIST_MAX = 20;
/** 合法罗盘方位（顺手当 sectors 的过滤表用）。 */
const RUN_DIRS = { N: true, NE: true, E: true, SE: true, S: true, SW: true, W: true, NW: true };
/**
 * 第 60 代：贴身圈内被让路时写进 reason 的唯一标记。
 * 黑盒靠它核对「这一帧 tactics 主动闭嘴了」——静默必须留痕。
 */
const ARM_BAND_DEFER = "arm_band_defer_to_guard";

/* ── 第 63 代：室内安全窗口（与 guard 同源，判据只有 lib/threats 那一份）── */

/**
 * 「室内 + 威胁全隔墙」时本文件主动闭嘴的 reason 标记。
 * 黑盒对账：出现 indoor_walled_off_let_finish 就说明这一帧**没有** nav_head 出去 ——
 * 那正是进屋翻柜子、搬货架上武器能成立的窗口。
 */
const INDOOR_WALLED_OFF = "indoor_walled_off_let_finish";

/* ── 第 62 代：手上多秒动作的保护（本版保留）─────────────────── */

/**
 * ★ 手上动作的保护线（米）：最近僵尸在这么远以外，就不许拿位移去打断它。
 *
 * 2.0 与 reflex/guard.js 的 SAFE_ACTION_DIST / TREAT_URGENT_CLEAR 对齐：
 * 既然加急止血已经承认「2 米外可以先包」，那保护线就不该比它更严。
 * 贴到 2.0 米以内立刻恢复抢占。
 */
const SAFE_ACTION_DIST = 2.0;
/**
 * 「让手上的动作做完」最多容忍这么多帧（4Hz → 5 秒）。
 * 上限存在的理由：某个动作卡死（引擎队列丢了）时，绝不许它把方向盘永久占住。
 */
const HANDS_BUSY_GRACE_FRAMES = 20;
/** 保护手上动作时的 reason 标记（静默必须留痕，黑盒一眼可对账）。 */
const HANDS_BUSY_REASON = "hands_busy_let_finish";
/**
 * guard 的「空手脱离锁存态」在 memo 里留的名字。
 * 它在脱离态里会持续续那条 16~20 格的位移，本文件绝不许换方向把它顶掉。
 */
const GUARD_CLOSE_MODE_KEY = "guardCloseMode";
const GUARD_CLOSE_MODE_EXIT = "exit";

function numOrNaN(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

/** raw.tick 是毫秒时间戳，限流与锁存全用它（不读时钟，5ms 预算里就是一次字段读取）。 */
function tickOf(raw) {
  const tick = numOrNaN(raw && raw.tick);
  return tick;
}

/** 第 54 代：**帧号**。与 guard 的 memo.guardFleeFrame 同一把尺子。 */
function frameOf(raw) {
  const frame = numOrNaN(raw && raw.control && raw.control.frame);
  return frame;
}

/**
 * 第 60 代：贴身硬线的值 —— **只从 lib/reach 取，本文件不持有数字**。
 * 取用顺序（先命名空间、再扁平，命中即短路；见 knowledge/lib_namespace.md）：
 *   lib.reach.armReach() → lib.armReach() → lib.ARM_REACH
 */
function armReachLine() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return NaN;

  const nested = ns.reach && typeof ns.reach === "object" ? ns.reach : null;
  if (nested !== null && typeof nested.armReach === "function") {
    const value = Number(nested.armReach());
    if (Number.isFinite(value) && value > 0) return value;
  }
  if (typeof ns.armReach === "function") {
    const value = Number(ns.armReach());
    if (Number.isFinite(value) && value > 0) return value;
  }
  const flat = Number(ns.ARM_REACH);
  if (Number.isFinite(flat) && flat > 0) return flat;

  return NaN;
}

/**
 * 第 60 代：这个距离是不是已经落在**贴身硬线**（1.7 米）以内。
 *
 * 两处「不确定」的处置，方向都是**偏向让路**：
 *   · 距离读不到（NaN / 缺字段）→ 不算贴身；
 *   · 硬线的值读不到（病态加载顺序）→ 只要附近有真威胁就当真贴身。
 */
function inArmBand(distance) {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns !== null && typeof ns.inArmBand === "function") {
    return ns.inArmBand(distance) === true;
  }
  if (!Number.isFinite(distance)) return false;
  const line = armReachLine();
  if (!Number.isFinite(line)) return true;
  return distance <= line;
}

/** 第 60 代：贴身圈里「把方向盘让给 guard」的唯一出口。 */
function deferToGuard(info) {
  if (!info || !Number.isFinite(info.nearest)) return null;
  if (!inArmBand(info.nearest)) return null;
  return { action: null, reason: ARM_BAND_DEFER };
}

/**
 * ★★ 第 63 代：这一帧算不算「人在室内、而且每一只威胁都被墙挡着」。
 *
 * **判据只有一份，住在 lib/threats.indoorSafe(raw)**（第 63 代新出口）；
 * 本文件绝不另写一份肉眼判断。取用顺序：扁平 lib.indoorSafe →
 * 退一步 lib.threats.indoorSafe；两处都取不到、或调用抛错 → **false**
 * （缺数据不许假装安全，老路照走）。
 */
function indoorSafeOf(raw) {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return false;
  if (typeof ns.indoorSafe === "function") {
    try {
      return ns.indoorSafe(raw) === true;
    } catch (error) {
      return false;
    }
  }
  const nested = ns.threats && typeof ns.threats === "object" ? ns.threats : null;
  if (nested !== null && typeof nested.indoorSafe === "function") {
    try {
      return nested.indoorSafe(raw) === true;
    } catch (error) {
      return false;
    }
  }
  return false;
}

/**
 * ★★ 第 63 代的唯一出口：**屋里关门就是安全窗口，本文件这一帧什么都不发。**
 *
 * 判据两条，缺一不可（顺序就是安全语义）：
 *   一、`info.nearest >= 贴身硬线`（值只从 lib/reach 取；**读不到硬线就当作贴身**，
 *      这一档一寸不让，照旧交给 guard 的推搡 / grab_fight / 撤离）；
 *   二、`lib.threats.indoorSafe(raw) === true` —— isOutside === false 且每一只威胁
 *      都被墙挡着（visible:false / sameBuilding:false / 别的楼层，且没有一只同屋、
 *      够得到、或贴着窗）。
 * 命中 → { action: null, reason: "indoor_walled_off_let_finish" }：
 * 连 nav_head 都不发，让技能把柜子翻完、把货架上的武器搬进包。
 * 现场证据（第 62 代：x 2134 → 2139.45、isOutside 变回 true、transfer_item 两次
 * accepted 都没落地）写在文件头「第 63 代」那一节。
 */
function indoorWalledOffStep(raw, info) {
  if (!info || !Number.isFinite(info.nearest)) return null;
  const line = armReachLine();
  // 读不到硬线 → 当作贴身（保守：保留原有全部抢占逻辑，不新增任何放行）。
  if (!Number.isFinite(line) || info.nearest < line) return null;
  if (!indoorSafeOf(raw)) return null;
  return { action: null, reason: INDOOR_WALLED_OFF };
}

/** 生命：只认真数字；读不到返回 NaN（「不知道」不等于「快死了」，也不等于「满血能打」）。 */
function healthOf(view, raw) {
  const body = numOrNaN(raw && raw.state && raw.state.bodyHealth);
  if (Number.isFinite(body)) return body;
  return numOrNaN(view && view.signals && view.signals.vitals && view.signals.vitals.health);
}

function isHostileOf() {
  return lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));
}

/**
 * 整帧唯一一次僵尸扫描：最近的真威胁、它是否近战可达、3.5 米内站着几只。
 *
 * 「站着」= knockedDown !== true。倒地的僵尸咬不到人，不该把姿态的门关掉。
 * 只数真威胁（lib.flee.isHostile），隔墙的直线距离不参与。
 */
function scan(view, raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = isHostileOf();

  let nearest = Infinity;
  let nearestMelee = false;
  let standingNear = 0;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!isHostile(zombie)) continue;
    const distance = numOrNaN(zombie && zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) {
      nearest = distance;
      nearestMelee = zombie.meleeReachable === true;
    }
    if (zombie.knockedDown !== true && distance <= STANDING_RADIUS) standingNear += 1;
  }

  // view 里有更权威的口径就取更近的那一个（signals 没威胁时给 999，不会把结果拉远）。
  const shared = numOrNaN(view && view.signals && view.signals.threats && view.signals.threats.hostileNearest);
  if (Number.isFinite(shared) && shared < nearest) nearest = shared;

  return { nearest: nearest, nearestMelee: nearestMelee, standingNear: standingNear };
}

/** 有没有**未包扎**的流血 / 深伤口（规则 ②③ 共用）。 */
function openWound(raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    if (injury.bandaged === true) continue;
    if (injury.bleeding === true || injury.deepWounded === true) return true;
  }
  return false;
}

/**
 * 手里那把到底能不能把僵尸打死 —— **与 reflex/guard.js 逐字同一口径**。
 * 唯一入口是 lib/weapon.js 的 canKillHeld(raw)。取不到时返回 **false**（保守）：
 * 打不了就走「拉开」那条分支，对拼这张牌只在真握着能打死东西的家伙时打出去。
 * 空手在这里直接 false，不做任何 lib 探测 —— 这是最常见的调用。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  const shared = typeof lib !== "undefined" && lib ? lib.canKillHeld : undefined;
  if (typeof shared !== "function") return false;
  return shared(raw) === true;
}

/**
 * 第 51/54 代：guard 是不是刚刚下发过撤离。
 * 两边共用同一份 memo，guard 每次发撤离都写 memo.guardFleeFrame = **control.frame**。
 */
function guardEscapeRecently(memo, frame) {
  const at = numOrNaN(memo && memo.guardFleeFrame);
  if (!Number.isFinite(at)) return false;
  if (!Number.isFinite(frame)) return true; // 帧号丢了但账本有值 → 保守让路
  const age = frame - at;
  if (age < 0) return false;
  return age <= GUARD_HANDOFF_FRAMES;
}

/**
 * ★★★ 第 62 代：**手上多秒动作在跑 → 本文件绝不发位移。**
 *
 * 为什么这条必须写在这里（而不是只写在 guard）：
 * guard 在贴身圈与空手脱离态里刻意返回 {interrupt:false, action:null}，
 * 那是「我这一帧不动手」的意思；可求值链把它读成「方向盘空出来了」，
 * 于是 tactics 紧接着补一条 nav_head，把刚受理的 ISHandcraftAction / ISApplyBandage
 * 一并 abort 掉。第 60 代带着 1 处流血、一件可撕 T 恤活了 15 分钟一次都没包上，
 * 一半的账要记在这里：**静默让路不等于让路**。
 *
 * 判据四条，缺一不可（与 reflex/guard.js 的 handsBusyGrace 逐条同源）：
 *   · state.currentActions 非空；
 *   · 最近僵尸 > SAFE_ACTION_DIST(2.0) 米；
 *   · 容忍帧数未超 HANDS_BUSY_GRACE_FRAMES（防卡死动作永久占盘）；
 *   · 手里没有致死武器（有武器时该打就打，不陪它撕布）。
 * 命中 → 返回 {action:null}，连 nav_head 都不发。
 */
function handsBusyGuard(memo, raw, info) {
  const actions = raw && raw.state && raw.state.currentActions;
  if (!Array.isArray(actions) || actions.length === 0) {
    memo.tacticsHandsBusySince = 0;
    return null;
  }
  // 有致死武器 → 不适用：贴脸该打就打（与 guard 的 grab_fight 口径一致）。
  if (canKillNow(raw)) {
    memo.tacticsHandsBusySince = 0;
    return null;
  }
  // 嘴快贴到身上了 → 立刻恢复抢占，包什么都是次要的。
  if (!Number.isFinite(info.nearest) || info.nearest < SAFE_ACTION_DIST) {
    memo.tacticsHandsBusySince = 0;
    return null;
  }

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  let since = Number(memo.tacticsHandsBusySince);
  if (!Number.isFinite(since) || since <= 0 || now < since) {
    memo.tacticsHandsBusySince = now > 0 ? now : 1;
    since = memo.tacticsHandsBusySince;
  }
  if (now - since > HANDS_BUSY_GRACE_FRAMES) {
    memo.tacticsHandsBusySince = 0;
    return null;
  }

  return { action: null, reason: HANDS_BUSY_REASON };
}

/**
 * ★ 第 62 代：guard 是不是正处在「空手脱离」锁存态。
 *
 * guard 在脱离态里会持续续那条 16~20 格的长位移（而且刻意不在 1.7 米边界换手），
 * 本文件此时绝不许另挑一个方向：换方向就是 abort 掉那条腿，
 * 第 60 代「0.8 秒互踢、一格都走不出去」的另一半账就在这里。
 */
function guardInExitMode(memo) {
  const mode = memo && memo[GUARD_CLOSE_MODE_KEY];
  return typeof mode === "string" && mode === GUARD_CLOSE_MODE_EXIT;
}

/** raw.sectors 可能是数组，也可能是带 .sectors 的盒子；只留标量，字段缺失按 0。 */
function readSectors(raw) {
  const box = raw && raw.sectors;
  const list = Array.isArray(box) ? box : (box && Array.isArray(box.sectors) ? box.sectors : []);
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const sector = list[i];
    if (!sector) continue;
    const dir = String(sector.dir || "").toUpperCase();
    if (RUN_DIRS[dir] !== true) continue;
    const clear = numOrNaN(sector.clearDist);
    const crowd = numOrNaN(sector.zombies);
    out.push({
      dir: dir,
      clear: Number.isFinite(clear) ? clear : 0,
      zombies: Number.isFinite(crowd) ? crowd : 0,
    });
  }
  return out;
}

function sectorOf(sectors, dir) {
  for (let i = 0; i < sectors.length; i += 1) {
    if (sectors[i].dir === dir) return sectors[i];
  }
  return null;
}

/**
 * 挑一条脱离扇区：**先要没人，再要开阔**（「zombies 最少、clearDist 最大」）。
 * 净空 < 1 格的扇区不算可跑；一条都没有就返回 null —— 那正是规则 ④ 的入口。
 */
function pickSector(sectors) {
  let best = null;
  for (let i = 0; i < sectors.length; i += 1) {
    const sector = sectors[i];
    if (!(sector.clear >= ESCAPABLE_CLEAR)) continue;
    if (best === null) {
      best = sector;
      continue;
    }
    if (sector.zombies < best.zombies) {
      best = sector;
      continue;
    }
    if (sector.zombies === best.zombies && sector.clear > best.clear) best = sector;
  }
  return best;
}

/** 冲刺格数：要求落在 15~20 格，按净空挑一档。 */
function distFor(clear) {
  if (clear >= FLEE_DIST_MAX) return FLEE_DIST_MAX;
  if (clear >= FLEE_DIST_MID) return FLEE_DIST_MID;
  return FLEE_DIST_MIN;
}

function clampDist(value) {
  const number = numOrNaN(value);
  if (!Number.isFinite(number)) return FLEE_DIST_MIN;
  if (number < FLEE_DIST_MIN) return FLEE_DIST_MIN;
  if (number > FLEE_DIST_MAX) return FLEE_DIST_MAX;
  return Math.round(number);
}

/**
 * 第 54 代：tactics 接管之后的这一脚，该冲还是该走。
 * 唯一口径在 lib.flee.escapePace（背后是 lib/stamina 的耐力闸门）。
 * 取不到 lib.flee 时按 run:true 处理（缺数据不许把人降成慢走）。
 */
function paceNow(raw) {
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  if (!flee || typeof flee.escapePace !== "function") return { run: true, tag: "" };
  let verdict = null;
  try {
    verdict = flee.escapePace(raw);
  } catch (error) {
    return { run: true, tag: "" };
  }
  if (!verdict || typeof verdict !== "object") return { run: true, tag: "" };
  if (verdict.run === false) {
    return { run: false, tag: String(verdict.tag || "low_endurance_walk") };
  }
  return { run: true, tag: "" };
}

/** 脱离动作：允许跨矮栏 / 翻窗，关掉威胁守卫与止血守卫（这两条会把人钉在原地）。 */
function headAction(dir, dist, pace) {
  const run = pace && pace.run === false ? false : true;
  return {
    name: "nav_head",
    params: {
      dir: dir,
      dist: dist,
      run: run,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}

/**
 * 一条脱离动作：方向 + 格数。
 *
 * 航向锁存是这里最关键的一行：同一条 dir/dist 重复下发在引擎里就是**续租**，
 * 而每帧换一个方向才是把正在跑的位移 abort 掉。
 */
function escapeMove(raw, sectors, memo, tick, pace) {
  const latch = memo.tacticsFlee;
  if (latch !== null && typeof latch === "object") {
    const dir = String(latch.dir || "");
    const held = sectorOf(sectors, dir);
    const age = Number.isFinite(tick) ? tick - Number(latch.at) : NaN;
    const stillGood = held === null
      || (held.clear >= ESCAPABLE_CLEAR && held.zombies === 0);
    if (RUN_DIRS[dir] === true && stillGood && Number.isFinite(age) && age <= FLEE_HOLD_MS) {
      const dist = clampDist(latch.dist);
      memo.tacticsFlee = { dir: dir, dist: dist, at: tick };
      return headAction(dir, dist, pace);
    }
  }

  let pick = pickSector(sectors);
  if (pick === null) {
    // sectors 一条都没给（快照缺这一段）：退回 lib.flee 那套按净空 / 人数的排序。
    if (sectors.length > 0) {
      memo.tacticsFlee = null;
      return null;
    }
    const fallback = lib.flee && typeof lib.flee.escapeDir === "function"
      ? String(lib.flee.escapeDir(raw, { banned: null }) || "")
      : "";
    if (RUN_DIRS[fallback] !== true) {
      memo.tacticsFlee = null;
      return null;
    }
    pick = { dir: fallback, clear: FLEE_DIST_MIN, zombies: 0 };
  }

  const dist = distFor(pick.clear);
  memo.tacticsFlee = { dir: pick.dir, dist: dist, at: tick };
  return headAction(pick.dir, dist, pace);
}

/** 一条脱离动作 + 0.75 秒限流；限流命中就安静地不出声（让正在跑的那一脚跑完）。 */
function fleeStep(raw, sectors, memo, tick, reason, pace) {
  const move = escapeMove(raw, sectors, memo, tick, pace);
  if (move === null) return null;
  const last = numOrNaN(memo.tacticsFleeTick);
  if (Number.isFinite(last) && Number.isFinite(tick) && tick - last < FLEE_TICK_MS) {
    return { action: null, reason: "flee_cooldown" };
  }
  memo.tacticsFleeTick = tick;
  const tagged = pace && pace.run === false && pace.tag !== ""
    ? reason + "|" + pace.tag
    : reason;
  return { interrupt: true, reason: tagged, action: move };
}

/**
 * 下发一次 clear_pocket，带粘滞窗口：已经在 clear_pocket 里且没到窗口就重新续一遍。
 * 这条分支只由规则 ③ / ④ 调用，别处一律不许直接写 combat_stance。
 */
function stanceStep(raw, memo, tick, reason) {
  const combat = raw && raw.control && raw.control.combat;
  const stance = combat && typeof combat.stance === "string" ? combat.stance : "";
  const last = numOrNaN(memo.tacticsStanceTick);
  const fresh = !Number.isFinite(last) || !Number.isFinite(tick) || tick - last >= STANCE_STICKY_MS;
  memo.tacticsStanceTick = tick;
  if (stance === "clear_pocket" && !fresh) return { action: null, reason: "stance_sticky" };
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 规则 ④ 的应急姿态（四面没路时的最后一张牌）。
 * 它下发的是 combat_stance，不是 nav_head，本来就不在活锁里。
 */
function emergencyStance(raw, info, memo, tick, crowded) {
  if (crowded) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > EMERGENCY_REACH) return null;
  if (info.standingNear > 1) return null;
  return stanceStep(raw, memo, tick, "last_stand_no_escape");
}

export function step(view, raw, mem) {
  const memo = mem || {};
  const tick = tickOf(raw);
  const frame = frameOf(raw);
  const info = scan(view, raw);

  // 附近干净：把脱离账本整个清掉，下一段重新挑方向。
  if (!Number.isFinite(info.nearest) || info.nearest > ENGAGE_LINE) {
    memo.tacticsFlee = null;
    memo.tacticsHandsBusySince = 0;
    return { action: null, reason: "no_tactics_needed" };
  }

  /* ════════════════════════════════════════════════════════════════
   * ★★★ 第 62 代：手上有个多秒动作在跑（撕布 / 包扎）、僵尸还在 2 米外
   *      → **本文件什么都不发**，连 nav_head 都不发。
   * 这一条必须排在所有规则之前：否则下面任何一条「跑」都会把动作 abort 掉。
   * ════════════════════════════════════════════════════════════════ */
  const handsBusy = handsBusyGuard(memo, raw, info);
  if (handsBusy !== null) return handsBusy;

  /* ════════════════════════════════════════════════════════════════
   * ★★★ 第 63 代：**室内 + 威胁全隔墙 → 本文件这一帧也不发位移。**
   *
   * 现场铁证（第 62 代）：进屋关门之后，那条「打断了一个正在进行的长动作
   * unarmed_exit_run」把 x 从 2134 推到 2139.45、isOutside 变回 true，
   * 正在跑的 transfer_item 连发两次都只回 accepted、物品始终没落地。
   * guard 那一侧已经堵上（它自己的撤离分支），但本文件规则 ① / ② 的每个出口
   * 同样是 15~20 格的 nav_head —— 流血 / 低血 / 3.5 米内两只时就会照发。
   * 所以「进屋关门就是安全窗口」这件事必须在这里也成立。
   *
   * 判据与 guard 同源：贴身硬线（值只从 lib/reach 取）之外 + lib.threats.indoorSafe。
   * 贴身档（含读不到硬线的病态情况）一律不进这一支，推搡 / 打 / 撤离逐字不变。
   * ════════════════════════════════════════════════════════════════ */
  const indoorWalled = indoorWalledOffStep(raw, info);
  if (indoorWalled !== null) return indoorWalled;

  const health = healthOf(view, raw);
  const fitToFight = Number.isFinite(health) && health > HEALTH_FLOOR;
  const bleeding = openWound(raw);
  const lethal = canKillNow(raw);
  const sectors = readSectors(raw);
  // 第 54 代：guard 刚下发过撤离 → 这一整段的方向归它，tactics 只在它松手后接手。
  //   ★ 这里用的必须是 frame（帧号），不是 tick（毫秒）。
  const guardInCharge = guardEscapeRecently(memo, frame);
  const pace = paceNow(raw);

  /* ════════════════════════════════════════════════════════════════
   * ★★ 第 62 代：guard 正处在「空手脱离」锁存态 → 那条 16~20 格的长位移归它。
   * 本文件此时既不换方向、也不重发：换方向就是 abort 掉那条腿，
   * 那正是第 60 代「0.8 秒互踢、一格都走不出去」的一半成因。
   * ════════════════════════════════════════════════════════════════ */
  if (guardInExitMode(memo) && !lethal) {
    return { action: null, reason: "guard_unarmed_exit_in_charge" };
  }

  // 规则 ②（以及 ①② 的交集）：被两只以上围着、血线不够、伤口敞着 → 一律先跑。
  const crowded = info.standingNear >= 2;
  const lowHealth = Number.isFinite(health) && health <= HEALTH_FLOOR;
  if (crowded || lowHealth || bleeding) {
    if (guardInCharge) {
      // 不改方向、不重发、不顶掉正在跑的那一脚 —— 那正是第 53 代最后 30 秒的死法。
      return { action: null, reason: "guard_flee_in_charge" };
    }

    // ★★ 第 60 代：贴身硬线以内**一律不发 nav_head**。
    const defer = deferToGuard(info);
    if (defer !== null) {
      // 唯一例外：四面真的没路时的应急姿态（规则 ④，下发的是 combat_stance）。
      const lastStand = emergencyStance(raw, info, memo, tick, crowded);
      if (lastStand !== null) return lastStand;
      return defer;
    }

    const reason = crowded ? "crowded_break_out" : (bleeding ? "wounded_break_out" : "low_health_break_out");
    const move = fleeStep(raw, sectors, memo, tick, reason, pace);
    if (move !== null) return move;

    // 规则 ④：四面确实没有可跑的扇区，才允许一次应急姿态 ——
    // 而且被两只以上围住时这条不生效（① 是绝对的）。
    const lastStand = emergencyStance(raw, info, memo, tick, crowded);
    if (lastStand !== null) return lastStand;
    return { action: null, reason: "no_escape_route" };
  }

  // 规则 ③：近战可达 / 1.6 米内、站着的恰好 1 只、血 > 70、伤口干净、武器真能打死东西。
  const inReach = info.nearestMelee === true || info.nearest <= STANCE_REACH;
  const mayStance = inReach && info.standingNear === 1 && fitToFight && !bleeding && lethal;

  if (!mayStance) {
    if (guardInCharge) return { action: null, reason: "guard_flee_in_charge" };
    // ★ 第 60 代：「打不了就别站桩」这条拉开分支同样受贴身硬线约束。
    const defer = deferToGuard(info);
    if (defer !== null) return defer;
    // 打不了就别站桩：贴到 3.5 米内一律先拉开（同样限流 + 航向锁存）。
    const move = fleeStep(
      raw, sectors, memo, tick,
      lethal ? "cant_engage_step_away" : "weak_weapon_step_away",
      pace
    );
    if (move !== null) return move;
    return { action: null, reason: "no_escape_route" };
  }

  return stanceStep(raw, memo, tick, "one_zombie_clear_pocket");
}

export const CONSTANTS = {
  STANDING_RADIUS: STANDING_RADIUS,
  /** 规则 ③ 的姿态准入半径（1.6，历史阈值，不是贴身硬线）。 */
  STANCE_REACH: STANCE_REACH,
  /** 第 60 代：贴身硬线，值与 lib/reach.js 同源（黑盒对账用，不参与本文件判定）。 */
  ARM_REACH: armReachLine(),
  EMERGENCY_REACH: EMERGENCY_REACH,
  ENGAGE_LINE: ENGAGE_LINE,
  HEALTH_FLOOR: HEALTH_FLOOR,
  ESCAPABLE_CLEAR: ESCAPABLE_CLEAR,
  FLEE_TICK_MS: FLEE_TICK_MS,
  FLEE_HOLD_MS: FLEE_HOLD_MS,
  GUARD_HANDOFF_FRAMES: GUARD_HANDOFF_FRAMES,
  GUARD_HANDOFF_MS: GUARD_HANDOFF_MS,
  STANCE_STICKY_MS: STANCE_STICKY_MS,
  FLEE_DIST_MIN: FLEE_DIST_MIN,
  FLEE_DIST_MAX: FLEE_DIST_MAX,
  /** 第 60 代：贴身圈内主动闭嘴时写进 reason 的标记。 */
  ARM_BAND_DEFER: ARM_BAND_DEFER,
  /**
   * ★★ 第 63 代：**室内 + 威胁全隔墙 → 本文件也不发位移。**
   * 黑盒对账：reason 里出现 indoor_walled_off_let_finish 就说明这一帧没有 nav_head 出去，
   * 技能可以放心把柜子翻完、把货架上的武器搬进包。
   */
  INDOOR_WALLED_OFF: INDOOR_WALLED_OFF,
  /**
   * ★ 第 62 代：手上多秒动作的保护（撕布 / 包扎）。
   * 黑盒对账：reason 里出现 hands_busy_let_finish 就是它在起作用 ——
   * 意味着「这一帧 tactics 主动没发位移，让那个几秒的动作跑完」。
   */
  SAFE_ACTION_DIST: SAFE_ACTION_DIST,
  HANDS_BUSY_GRACE_FRAMES: HANDS_BUSY_GRACE_FRAMES,
  HANDS_BUSY_REASON: HANDS_BUSY_REASON,
  /** 第 62 代：guard 的脱离锁存态在 memo 里的键名（跨模块共用的唯一通道）。 */
  GUARD_CLOSE_MODE_KEY: GUARD_CLOSE_MODE_KEY,
};
