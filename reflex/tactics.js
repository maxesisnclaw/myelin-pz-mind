/**
 * reflex/tactics.js —— 「什么时候允许进战斗姿态」与「什么时候必须跑」（第 61 代）。
 *
 * ── 第 61 代新增的 0 号硬规则：**空手时禁止一切推打姿态**（本次要修的结构性问题）──
 *
 * 现场铁证（第 59 代，一整代反复死在同一件事上）：
 *   木锤 condition 8/8 → 0/8 用了约一小时，**报废之后仍被当成「有武器」**，
 *   反射层一帧接一帧下发 clear_pocket（peel）：
 *       15 次挥砍 / 24 次命中 / **零伤害**；
 *       人被自己那套推打顶着**漂了一百多米**（目标一直留在身后）；
 *       耐力 1.0 → 0.3；
 *       僵尸被推开 7~20 米后**30 秒必然重连**，于是又推一次 —— 永远在原地磨。
 *
 * 所以本文件在**规则 ①②③ 之前**插一条 0 号规则（顺序就是判据的优先级）：
 *
 *   0. `lethal === !lib.canKillHeld(raw)`（空手、或武器 condition <= 0、或 minDamage < 0.9）
 *      → **禁止下发 combat_stance**，只走「脱离」这一条路：
 *        · 最近僵尸 <= 贴身硬线（lib/reach 的 1.7 米）→ 方向盘整个让给 guard
 *          （guard 会发最小限度的保命推搡，绝不站着被咬；这一圈里 nav_head 净位移为零）；
 *        · 更远一点 → `lib.flee.unarmedExit(raw)`：挑一扇 **zombies === 0 且 clearDist >= 10**
 *          的扇区，一次走 **16~20 格**，`endurance > 0.35` 才跑（否则静默步行）。
 *          判据与数字全部住在 lib/flee.js 里，本文件一个都不重写。
 *        · 一条合格扇区都没有 → 退回上一代那条「按净空挑一扇、静默走开」的 fleeStep
 *          （宁可走一步旧路，也不许站在原地，更不许回头接战）。
 *      并且在 `memo.tacticsUnarmedAt` 里记一个时刻：**脱离开始后的
 *      UNARMED_COMBAT_COOLDOWN_MS 之内一律不许下发 combat_stance** ——
 *      「每次脱离后不要立刻回到 combat」这句话的落地就是这个锁存。
 *
 * 为什么空手推打是最差的选项（写在这里，别再拿它试）：
 *   ① 零杀伤 —— minDamage 不够，打到也掉不了血（第 59 代 24 次命中、0 点伤害）；
 *   ② 烧耐力 —— 推 + 冲刺，把唯一能用来真正脱离的体力烧掉；
 *   ③ 造噪音 —— 推搡与脚步会把整条街叫过来（第 46 代已经用一条命验证过一次）；
 *   换来的只是 7~20 米距离，30 秒后必然重连。
 *   **空手时唯一有效的动作是把距离拉到它看不见的地方**：走到一只僵尸都没有、
 *   至少 10 格开阔的那一扇，一次 16~20 格，然后绕角 / 进屋关门 / 拉窗帘切视线。
 *
 * ── 剩下的四条硬规则（书写顺序 = 判定顺序，只在有致死武器时才走到）──────
 * ① 3.5 米内站着的真威胁 >= 2 只 → **绝不下发 combat_stance**，改下发一次
 *    run:true 的 nav_head 脱离：方向从 raw.sectors 里挑「zombies 最少、clearDist 最大」
 *    的那一扇，dist 取 15~20 格；按 raw.tick 限流 0.75 秒，并**锁存航向** ——
 *    重复同一条意图等于续租，不会把正在跑的位移顶掉。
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
 * ── 与 guard 的分工 ──────────────────────────────────────────
 * 反射求值顺序是 guard → tactics，两边**各自只返回一个动作**，所以同一帧不可能
 * 既要求移动又要求战斗姿态：guard 只要给出了 action，tactics 这一帧根本不会被问到。
 *
 * ★ 但「guard 返回 action:null」并不等于「tactics 可以随便开火」：
 *   guard 在贴身圈里的 keepStance()（unarmed_shove_hold / grabbed_hold_peel …）
 *   返回的正是 action:null —— 它的意思是「继续持有姿态，别换手」，
 *   而不是「方向盘空出来了」。tactics 在第 59 代之前读不懂这句话，
 *   于是紧跟着补一条 nav_head run:true，把刚续上的姿态顶掉 ——
 *   这就是第 60 代要堵的那半条活锁。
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
 * （唯一的共享通道 mem 是给状态与帧号用的，不该拿它传常量），
 * 所以跨模块共享常量的唯一合法去处是**扁平的 lib 命名空间**
 * （全仓教训 knowledge/lib_namespace.md：lib.weapon / lib.doors / lib.stamina 这些
 *   子盒子从来不存在，导出一律直接挂在 lib 顶层）。
 *
 * 于是数字的家只有一个：**lib/reach.js**（ARM_REACH = 1.7、armReach()、inArmBand()）。
 * 本文件先取 lib.inArmBand(dist)，取不到再取 lib.armReach() / lib.ARM_REACH 自己比 ——
 * **一个字面数字都不重写**。只有连 lib/reach 都取不到（病态加载顺序）时，
 * 才按「只要附近有真威胁就保守让路」处理：让路的代价是多走几步，
 * 发一条净位移为零的 nav_head 的代价是被咬死。
 *
 * ── 第 54 代修的账：那个「让路闸」因为单位错配，从上代起一次都没生效 ──────
 * 第 53 代把让路闸写成 `tick - memo.guardFleeFrame <= 2000`，而 guard 写进去的是
 * **raw.control.frame（帧计数）**、这里的 tick 是 **raw.tick（毫秒时间戳）**，
 * 两个数量级差十亿倍，于是 guardEscapeRecently **恒为 false** ——
 * 写好的让路规则从来没有执行过一次（第 53 代最后 30 秒的血账）。
 * 现在两边统一用帧号：guard 写 control.frame，这里也用 control.frame 减它，
 * 窗口 GUARD_HANDOFF_FRAMES = 8 帧（4Hz → 2 秒），只是换了同一把尺子。
 *
 * ── 第 56 代：「能不能打死」不许再各写一份 ────────────
 * 规则 ③ 的准入原来在本文件里另有一份 canKillNow，与 reflex/guard.js 逐字相同，
 * 都带一句「取不到 lib.weapon 就 return true」的兜底 —— 而 lib 是扁平的，
 * 那句 typeof 恒为失败 → 厨房刀 0.465、煎锅 0.45、螺丝刀 0.3 全过线。
 * 现在判据只有一处：lib/weapon.js 的 **canKillHeld(raw)**，本文件只借不抄。
 * 判据取不到时它是 **false**（保守）—— 弱武器 / 未知武器 / 空手一律不进来，
 * 第 61 代起直接落到 0 号规则的空手脱离分支。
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
/**
 * 第 54 代：guard 刚下发撤离后的让路窗口 —— **以帧号计**（4Hz → 8 帧 = 2 秒）。
 */
const GUARD_HANDOFF_FRAMES = 8;
/** 旧名保留（别的模块 / 知识库可能引用），含义与上面同一个窗口，单位也是帧。 */
const GUARD_HANDOFF_MS = 2000;
/** 同一姿态的粘滞窗口（毫秒）：已在 clear_pocket 里就别秒续。 */
const STANCE_STICKY_MS = 2000;
/** 冲刺格数区间：要求 15~20 格，按扇区净空挑一档。 */
const FLEE_DIST_MIN = 15;
const FLEE_DIST_MID = 18;
const FLEE_DIST_MAX = 20;
/**
 * ★★ 第 61 代：**空手脱离开始后，这么多毫秒内禁止任何 combat_stance**。
 *
 * 「每次脱离后不要立刻回到 combat」这句话的落地。空手时回到 combat 只有一种结局：
 * 把已经拉开的那十几二十格又还给对面（第 59 代就是这么漂了一百多米）。
 * 这段冷却只约束「空手/报废武器」这一侧；有致死武器时**完全不生效**。
 */
const UNARMED_COMBAT_COOLDOWN_MS = 8000;
/**
 * 第 61 代：空手脱离的单独限流（毫秒）。比 FLEE_TICK_MS 更长，
 * 因为一脚是 16~20 格，需要时间真的走完；重发太勤等于把它 abort 掉。
 */
const UNARMED_EXIT_TICK_MS = 1000;
/** 空手脱离的两个原因标记（黑盒 + 观众都能直接看懂）。 */
const UNARMED_EXIT_RUN = "unarmed_exit_run";
const UNARMED_EXIT_WALK = "unarmed_exit_walk";
/** 空手、又没有任何「一只僵尸都没有」的扇区时，退回上一代那条走开的理由。 */
const UNARMED_FALLBACK_REASON = "unarmed_no_clear_sector_step_away";
/** 合法罗盘方位（顺手当 sectors 的过滤表用）。 */
const RUN_DIRS = { N: true, NE: true, E: true, SE: true, S: true, SW: true, W: true, NW: true };
/**
 * 第 60 代：贴身圈内被让路时写进 reason 的唯一标记。
 * 黑盒靠它核对「这一帧 tactics 主动闭嘴了」——静默必须留痕。
 */
const ARM_BAND_DEFER = "arm_band_defer_to_guard";

function numOrNaN(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
}

/** raw.tick 是毫秒时间戳，限流与锁存全用它（不读时钟，5ms 预算里就是一次字段读取）。 */
function tickOf(raw) {
  const tick = numOrNaN(raw && raw.tick);
  return tick;
}

/**
 * 第 54 代：**帧号**。与 guard 的 memo.guardFleeFrame 同一把尺子。
 * 这是本代修复的关键一行 —— 原来这里拿 raw.tick 去跟帧号相减，永远对不上。
 */
function frameOf(raw) {
  const frame = numOrNaN(raw && raw.control && raw.control.frame);
  return frame;
}

/**
 * 第 60 代：贴身硬线的值 —— **只从 lib/reach 取，本文件不持有数字**。
 *
 * 取用顺序（先命名空间、再扁平，命中即短路；见 knowledge/lib_namespace.md）：
 *   lib.reach.armReach() → lib.armReach() → lib.ARM_REACH
 * 三条都取不到就返回 NaN，由 inArmBand 决定保守方向。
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
 * 优先直接用 lib/reach 的 inArmBand（同一份判据，含「<=」的口径），
 * 拿不到就退到 armReachLine() 自己比 —— 数字仍然只有 lib 那一份。
 *
 * 两处「不确定」的处置，方向都是**偏向让路**：
 *   · 距离读不到（NaN / 缺字段）→ 不算贴身（不许在没有任何威胁时把方向盘锁死）；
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

/**
 * 第 60 代：贴身圈里「把方向盘让给 guard」的唯一出口。
 * 命中返回 { action: null, reason: ARM_BAND_DEFER }，否则返回 null。
 */
function deferToGuard(info) {
  if (!info || !Number.isFinite(info.nearest)) return null;
  if (!inArmBand(info.nearest)) return null;
  return { action: null, reason: ARM_BAND_DEFER };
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
 *
 * 判据不在这里，也不许在这里另写一份：唯一入口是 lib/weapon.js 的 canKillHeld(raw)。
 * 它按「先命名空间、再扁平」的短路链取用并给出保守结论：
 *   空手 false；equippedWeapon.condition <= 0（武器报废）false；
 *   minDamage < COMBAT_RULE.minDamage(0.9) false；判据取不到也是 false。
 * 本地数字一个都不重写：阈值只住在 lib/weapon 的 COMBAT_RULE 里。
 *
 * ── 第 56 代修掉的雷（与 guard 同一笔账）────────────────────────
 * 这里原来是「取不到 lib.weapon 就 return true」，而 lib 是扁平命名空间，
 * 那句 typeof 恒为失败 → 煎锅 0.45 / 厨房刀 0.465 / 螺丝刀 0.3 一起被放开。
 * 现在判据取不到时返回 **false**：打不了就走「空手脱离」那条分支。
 *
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
 *
 * 两边共用同一份 memo，guard 每次发撤离都写 memo.guardFleeFrame = **control.frame**
 * （第 61 代的空手脱离也写同一个槽位，所以空手时这里会自动给 guard 让路 2 秒）。
 * 读不到帧号时返回 false，退回旧行为，绝不因此停摆。
 */
function guardEscapeRecently(memo, frame) {
  const at = numOrNaN(memo && memo.guardFleeFrame);
  if (!Number.isFinite(at)) return false;
  if (!Number.isFinite(frame)) return true; // 帧号丢了但账本有值 → 保守让路
  const age = frame - at;
  if (age < 0) return false; // 账本是上一份 memo 的旧帧号，不算
  return age <= GUARD_HANDOFF_FRAMES;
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
 *
 * ★ 第 61 代：这是**有武器**那段路的老口径，一个字没改。
 *   空手时走 lib.flee.unarmedExit（要求 zombies === 0 且 clearDist >= 10，更严）。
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
 *
 * 唯一口径在 lib.flee.escapePace（背后是 lib/stamina 的耐力闸门）。
 * guard 已经统一问过它了，这里不该另留一套：耐力见底还烧 run:true 是第 52 代的死因。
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
 * 而每帧换一个方向才是把正在跑的位移 abort 掉。所以只要锁存的方向还在
 * sectors 里、净空照旧 >= 1、而且那一侧没有站着僵尸，就一直用它。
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
    // sectors 给了但没有一条能跑 → null，交给规则 ④ 判。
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
 *
 * ★ 第 61 代：这里多一道**不会越过的闸** —— 空手（lethal === false）或
 *   刚做完一次空手脱离（UNARMED_COMBAT_COOLDOWN_MS 内）时，
 *   连规则 ④ 的应急姿态也不许发（空手推打零收益，见文件头）。
 *   这道闸写在最里面，是为了让「有致死武器」的那条路径**逐字不变**。
 */
function stanceStep(raw, memo, tick, reason, lethal) {
  if (lethal !== true) return { action: null, reason: "unarmed_no_stance" };
  const since = numOrNaN(memo.tacticsUnarmedAt);
  if (Number.isFinite(since) && Number.isFinite(tick) && tick - since < UNARMED_COMBAT_COOLDOWN_MS) {
    return { action: null, reason: "unarmed_combat_cooldown" };
  }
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
 * 第 60 代把它抽成一个函数，好让「贴身圈让路」那条分支原样保留这张牌 ——
 * 它下发的是 combat_stance，不是 nav_head，本来就不在活锁里。
 * 第 61 代：多带一个 lethal 参数，空手时这道牌发不出去（见 stanceStep 内的闸）。
 */
function emergencyStance(raw, info, memo, tick, crowded, lethal) {
  if (crowded) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > EMERGENCY_REACH) return null;
  if (info.standingNear > 1) return null;
  return stanceStep(raw, memo, tick, "last_stand_no_escape", lethal);
}

/**
 * ★★ 第 61 代：取 lib/flee.js 的**空手脱离**入口。
 *
 * lib 是**扁平命名空间**（knowledge/lib_namespace.md）：实测导出直接挂在 lib 上，
 * 所以先取扁平的 lib.unarmedExit，再退一步取 lib.flee.unarmedExit；
 * 两处都没有就返回 null —— 调用方退回上一代那条「按净空挑一扇、静默走开」的老路，
 * 绝不自己另写一套阈值（0.35 / 10 / 16~20 这三个数字只住在 lib/flee.js）。
 */
function unarmedExitApi() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return null;
  if (typeof ns.unarmedExit === "function") return ns.unarmedExit;
  const nested = ns.flee && typeof ns.flee === "object" ? ns.flee : null;
  if (nested !== null && typeof nested.unarmedExit === "function") return nested.unarmedExit;
  return null;
}

/**
 * ★★ 第 61 代的核心：**空手脱离**（只在 lethal === false 时才被调用）。
 *
 * 三种结局，调用方按 action / reason 分流：
 *   · `action !== null`  → 下发这一脚（16~20 格、走向一只僵尸都没有的那一扇），
 *                          并把 memo.tacticsUnarmedAt 记上 —— 之后 8 秒不许回到 combat；
 *   · `action === null` 且 `reason !== ""` → 这一帧就该停手，且不必再看老路
 *                          （贴身圈里让路给 guard 的保命推搡，或上一脚正在跑）；
 *   · 返回 `null` → 本文件拿不到空手判据（病态加载顺序），调用方走老路；
 *     或者 lib.flee 明确说「没有任何一只僵尸都没有的扇区」——这时调用方
 *     必须落到 fleeStep 那条「按净空挑一扇、静默走开」的兜底，
 *     **绝不允许因为空手就站着不动**。
 */
function unarmedStep(raw, info, memo, tick, lethal) {
  const defer = deferToGuard(info);
  if (defer !== null) {
    // 贴身圈里可以做「最后一手」的只有 guard 的保命推搡；空手时 tactics 连
    // 应急 clear_pocket 都不发（零收益），方向盘整个让出去。
    return { action: null, reason: ARM_BAND_DEFER };
  }

  const exitOf = unarmedExitApi();
  if (exitOf === null) return null;

  let action = null;
  try {
    action = exitOf(raw);
  } catch (error) {
    return null;
  }
  // lib.flee 说「没有 zombies === 0 且 clearDist >= 10 的扇区」→ 返回 null，
  // 让调用方落到 fleeStep 兜底（走开，别站着）。
  if (!action || typeof action !== "object") return null;

  const last = numOrNaN(memo.tacticsUnarmedExitTick);
  if (Number.isFinite(last) && Number.isFinite(tick) && tick - last < UNARMED_EXIT_TICK_MS) {
    // 上一脚正在跑：安静地续着让它走完（这一帧不另发命令，避免 abort 自己的位移）。
    return { action: null, reason: "unarmed_exit_in_progress" };
  }
  memo.tacticsUnarmedExitTick = tick;
  memo.tacticsUnarmedAt = tick;
  memo.tacticsFlee = null;   // 空手脱离自己选向，清掉旧的航向锁存

  return {
    action: {
      interrupt: true,
      reason: action.params && action.params.run === true ? UNARMED_EXIT_RUN : UNARMED_EXIT_WALK,
      action: action,
    },
    reason: "",
  };
}

export function step(view, raw, mem) {
  const memo = mem || {};
  const tick = tickOf(raw);
  const frame = frameOf(raw);
  const info = scan(view, raw);

  // 附近干净：把脱离账本整个清掉，下一段重新挑方向。
  if (!Number.isFinite(info.nearest) || info.nearest > ENGAGE_LINE) {
    memo.tacticsFlee = null;
    return { action: null, reason: "no_tactics_needed" };
  }

  const health = healthOf(view, raw);
  const fitToFight = Number.isFinite(health) && health > HEALTH_FLOOR;
  const bleeding = openWound(raw);
  const lethal = canKillNow(raw);
  const sectors = readSectors(raw);
  // 第 54 代：guard 刚下发过撤离 → 这一整段的方向归它（空手时它的空手脱离也写同一个槽位）。
  //   ★ 这里用的必须是 frame（帧号），不是 tick（毫秒）—— 见文件头那笔单位错配。
  const guardInCharge = guardEscapeRecently(memo, frame);
  const pace = paceNow(raw);

  /* ════════════════════════════════════════════════════════════════
   * ★★ 第 61 代 · 规则 0：**空手 / 武器报废 → 禁止推打姿态，只走脱离。**
   *
   * lethal 的判据只有一处：lib.canKillHeld(raw)（空手、condition <= 0、
   * minDamage < 0.9 全在里面）。这一段在 lethal === true 时**一个字节都不执行**，
   * 所以「手上有 minDamage >= 0.9 的武器时行为完全不变」是结构上成立的，
   * 不是靠参数调出来的。
   *
   * 为什么写在①②③④之前：第 59 代的死因正是「空手也走完整套接战逻辑」——
   * peel 推 7~20 米、30 秒重连、耐力烧光、人漂走一百多米、伤害为零。
   * 空手时唯一有效的动作是把距离拉到它看不见的地方（见文件头那三条理由）。
   * ════════════════════════════════════════════════════════════════ */
  if (!lethal) {
    if (guardInCharge) {
      // guard 刚发了空手脱离（memo.guardFleeFrame 是它写的帧号）→ 不抢方向盘。
      return { action: null, reason: "guard_flee_in_charge" };
    }

    const unarmed = unarmedStep(raw, info, memo, tick, lethal);
    if (unarmed !== null && unarmed.action !== null) return unarmed.action;
    if (unarmed !== null && unarmed.reason !== "") {
      return { action: null, reason: unarmed.reason };
    }

    // 走到这里：要么拿不到 lib.flee 的空手判据，要么没有任何「一只僵尸都没有」的扇区。
    // 退回上一代那条「按净空挑一扇、静默走开」的 fleeStep ——
    // 走一步旧路也绝不站在原地，更不回头接战。
    const move = fleeStep(raw, sectors, memo, tick, UNARMED_FALLBACK_REASON, pace);
    if (move !== null) return move;
    return { action: null, reason: "no_escape_route" };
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
    //   圈内最有效的撤离是 guard 的贴脸打（有致死武器时）；这一圈里连一条
    //   净位移为零的 nav_head run:true 都不许发，否则就是把 guard 刚续上的姿态 abort 掉。
    const defer = deferToGuard(info);
    if (defer !== null) {
      // 唯一例外：四面真的没路时的应急姿态（规则 ④，下发的是 combat_stance）。
      const lastStand = emergencyStance(raw, info, memo, tick, crowded, lethal);
      if (lastStand !== null) return lastStand;
      return defer;
    }

    const reason = crowded ? "crowded_break_out" : (bleeding ? "wounded_break_out" : "low_health_break_out");
    const move = fleeStep(raw, sectors, memo, tick, reason, pace);
    if (move !== null) return move;

    // 规则 ④：四面确实没有可跑的扇区，才允许一次应急姿态 ——
    // 而且被两只以上围住时这条不生效（① 是绝对的）。
    const lastStand = emergencyStance(raw, info, memo, tick, crowded, lethal);
    if (lastStand !== null) return lastStand;
    return { action: null, reason: "no_escape_route" };
  }

  // 规则 ③：近战可达 / 1.6 米内、站着的恰好 1 只、血 > 70、伤口干净、武器真能打死东西。
  //   lethal 只来自 lib.canKillHeld（判据取不到时为 false），走到这里必为 true。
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

  return stanceStep(raw, memo, tick, "one_zombie_clear_pocket", lethal);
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
   * 第 61 代：空手时**禁止 combat_stance**（判据 = lib.canKillHeld）——
   * 黑盒对账：reason 里出现 unarmed_exit_run / unarmed_exit_walk / unarmed_no_stance
   * 就是这条规则在起作用。
   */
  UNARMED_NO_STANCE: true,
  UNARMED_COMBAT_COOLDOWN_MS: UNARMED_COMBAT_COOLDOWN_MS,
  UNARMED_EXIT_TICK_MS: UNARMED_EXIT_TICK_MS,
  UNARMED_EXIT_RUN: UNARMED_EXIT_RUN,
  UNARMED_EXIT_WALK: UNARMED_EXIT_WALK,
  UNARMED_FALLBACK_REASON: UNARMED_FALLBACK_REASON,
};
