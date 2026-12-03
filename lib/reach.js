/**
 * lib/reach.js —— 「贴身硬线」1.7 米的唯一家（第 60 代）＋ 技能层让路闸（第 61 代）
 *               ＋ 残影修复（第 62 代）＋「谁真的握着身体在打」的唯一出口（第 63 代）。
 *
 * ── 这个数字为什么要单独有一个家 ──────────────────────────────
 * 第 58 代最后 11 秒的死法是一条**活锁**：
 *   1.37m 发 nav_head run:true → 0.93m 发 combat_stance → 1.55m 又发 nav_head →
 *   0.45m 又发 combat_stance，两条分支每 1~1.5 秒互相 abort 一次，
 *   clear_pocket 的相序永远从头再来，一次都没跑完，流血 1 → 5 处流死。
 *
 * 活锁有**两个来源**，都在反射层抢方向盘：
 *   · reflex/guard.js 的默认撤离分支（1.7 米内还在发 nav_head）；
 *   · reflex/tactics.js 的规则 ①②（被围 ≥2 只 / 低血 / 有未包扎流血 → 不论距离先跑）。
 * 第 59 代把 guard 那一侧改成「ARM_REACH 圈内只返回 combat_stance」，
 * 第 60 代要把 tactics 那一侧也堵上。两边要划同一条线，就必须拿**同一个数**去划 ——
 * 否则 1.6 / 1.7 之间又会裂出一条「谁都不管」的缝，活锁原样回来。
 *
 * ── 为什么数字住在 lib，而不是让 tactics 从 guard 里读 ──────────────
 * 沙盒拒绝 import / require，反射模块之间也没有互相 import 的通道
 * （reflex/*.js 之间唯一的共享通道是 mem 账本，那是给状态与帧号用的，不该拿它传常量）。
 * 所以跨模块共享的常量只有一个合法的家：**扁平的 lib 命名空间**
 * （全仓教训见 knowledge/lib_namespace.md：lib.weapon / lib.doors / lib.stamina 这类
 *   子盒子从来不存在，导出一律直接挂在 lib 顶层，调用方写 lib.armReach() / lib.ARM_REACH）。
 *
 * 于是本文件就是那条硬线的唯一一份数字：
 *   · reflex/guard.js   —— ARM_REACH（= CONSTANTS.ARM_REACH）取自 lib.armReach()，
 *                          它是「贴身圈内只发 combat_stance」的边界；
 *   · reflex/tactics.js —— 同一个值判「贴身圈内一律不发 nav_head，方向盘让给 guard」；
 *   · skills/*.js       —— 同一个值判「这一腿位移先不发，让 guard 把撤离姿态跑完」。
 * 改这里就是改三边，数字从此不可能漂开。
 *
 * ── 第 61 代：这条线同时也是**技能层**的让路闸 ─────────────────
 * 现场铁证（第 61 代，逐帧）：
 *   · 僵尸 0.62 米、什么都不发的时候，guard 的 clear_pocket peel 相把距离从
 *     0.62 米一路拉到 7.31 米：生命 100%、damageEvents 0、newBleedEvents 0，
 *     shoves 15 / hitsObserved 16 —— 招数是有效的，只要让它跑完；
 *   · 一旦技能层发 nav_head（前台「跑 trek」）或 call_syscall nav_head，
 *     事件流里立刻出现「打断了一个正在进行的长动作 grabbed_hold_peel」，
 *     peel 的相序从头再来，距离回到 0.4~1.0 米，反复磨，
 *     control.lastRelease.reason 反复是 "nav_failed"。
 *
 * 根因和本文件开头那笔账**一模一样**，只是换了个演员：
 * **技能层的位移命令（nav_head / nav_goto / nav_approach）与反射层的战斗姿态
 * 共用同一个「身体方向盘」，谁在贴身圈里发位移，谁就会把对方的姿态 abort 掉。**
 * tactics 第 60 代只修了反射那一层（贴身圈内只返回 arm_band_defer_to_guard），
 * 它管不到协程；所以让路规则必须在**所有产生位移的层**都成立：
 * 反射里有，技能里也必须有，而且必须用同一个数字、同一份判据（就是这里）。
 *
 * 判据（两条取或，任一成立 = 技能这一腿不许发位移）：
 *   一、state.nearestZombies 里存在一只僵尸，同时满足
 *       · **floor 与 state.z 相同** —— 本代 snapshots 里混进过 floor:1 的僵尸，
 *         直线 8~12 米却根本咬不到人；楼层对不上就一律不算；
 *       · **knockedDown !== true** —— 倒地的咬不到人，也不该把整趟赶路钉住；
 *       · **distance <= ARM_REACH**（1.7，值只住在下面这一行）；
 *       · 按 lib/threats 的口径算**真威胁**（targetsPlayer / meleeReachable / 同屋）。
 *         为什么还要问这一句：guard 也只认这几面旗，它不接管的僵尸身上根本没有
 *         正在跑的姿态可打断；隔着墙的 1.5 米直线距离若也拦，技能会在一只
 *         永远接管不了的僵尸面前一趟趟收队 —— 那是另一种活锁。
 *   二、control.combat.stance 非空、且 control.combat.phaseName 停在 peel / retreat
 *       这类撤离相 —— cerebellum 正握着身体往外退，这时任何位移命令都是白 abort 一次。
 *       **第 62 代给这一条加了三道门，第 63 代把第三道门换成「目标真的还在快照里」，见下。**
 *
 * ── ★ 第 62 代：第二条判据的**残影门**（整代走不动路的根因）──────
 * 现场铁证（逐帧原始值，照抄）：
 *   state.nearestZombies 最近一只 18.44 ~ 43.26 米（全部 targetsPlayer:false 或够不到）；
 *   control.intent === **null**（cerebellum 手上没有任何意图）；
 *   control.leaseRemainingMs === **0**；
 *   而 control.combat === { stance:"clear_pocket", phase:6, phaseName:"peel",
 *                            retreatFrames:459, targetId:**-1**, bareHanded:true }
 *   —— 这是一场**早已结束**的贴身留下的残留（targetId 是 -1，即没有目标）。
 * 旧判据只看「stance 非空 + 相名命中正则」，于是 stanceBusy 恒为 true、busy 恒为 true，
 * 技能层每一次位移刚抬脚就被判「guard 正在 peel，让路」，等满 6 拍仍 busy →
 * **trek / march / sweep_area 每一趟都报「已走 0 格、0 段」收队**，
 * 整代只能靠手动一段段 nav_goto 挪，进度慢了一半，被咬了 6 口。
 *
 * 所以第二条判据必须**同时**满足三件事才算数：
 *   ① stance 非空且 phaseName 命中 RETREAT_PHASE（老条件，没动）；
 *   ② **身体此刻真的被租约占着**：见 leaseLive（intent / leaseRemainingMs / armed 取或）；
 *   ③ **战斗有真目标**：control.combat.targetId 是正数，且**那只僵尸此刻还在
 *      state.nearestZombies 里**（第 63 代收紧，见下一节）。
 * 三条里缺任何一条，都只剩第一条判据（真的贴着身子的僵尸）能拦人。
 *
 * ── ★ 第 63 代：「谁真的握着身体在打」只许有一个出口（combatHold）──────
 * 现场铁证（本代，逐帧照抄，march 连续 10 段「被近距离战斗打断」）：
 *   state.nearestZombies 最近一只 **47.84 米**、targetsPlayer:false、visible:false；
 *   control.armed === false；control.intent === null；control.leaseRemainingMs === 0；
 *   而 control.combat = { stance:"clear_pocket", phase:5, phaseName:"finish",
 *                         targetId:**11413**, bareHanded:true } —— 11413 **根本不在
 *   nearestZombies 列表里**（列表里是 4134 / 1881 / 7215 …）。
 * 结果：march 报「已走 97 格、10 段，连着 10 段都被近距离战斗打断」，一段都没走成。
 * 病根不是缺判据 —— lib/reach 第 62 代已经修好了「残影」，但 **march 自己另写了一份
 * 肉眼判断（只看 stance 非空 + 相名不在收手列表），太阳照进去的是它没复用这份出口**。
 *
 * 从此以后「身体是不是真的被战斗握着」只有一个出口：下面这个 combatHold(raw)。
 * 它把三条事实一次说清，调用方（march 这类需要判「这一脚是被战斗吃掉还是真挡」的技能）
 * 只许读它的字段，**不许再自己拼接 control.combat**：
 *   · phaseLive —— 相名不是收手相（idle / done / finished / exit / released / none / off / standdown…）；
 *     相名整个缺失时按「还在打」算（stance 都没放，说明身体不归我）；
 *   · leaseLive —— 真有一份活着的租约：control.intent 非空、或 leaseRemainingMs > 0、
 *     或 control.armed === true（桥自己报「正在接管」）；
 *   · targetSeen —— combat.targetId 是**正数**，且这只僵尸此刻真的还在
 *     state.nearestZombies 里。targetId 是 -1 / 0 / 缺失 / 非数字 → false：
 *     cerebellum 自己写着「没有目标」，那就是残影；正数却不在列表里 → 也是残影
 *     （本代铁证：11413 在 47 米外，根本不在快照里）。
 *   held = phaseLive && leaseLive && targetSeen。
 * 这个方向是**安全**的：残影只在「圈里根本没有僵尸」时被忽略，
 * 而真贴身的那一刻，第一条判据（同层 + 站着 + <= 1.7 米 + 真威胁）一定成立，
 * 反射层（guard / tactics）根本不等技能来问。
 *
 * 让路只有一个动作：**什么都不发**（只 emit 空浮字推进回合）；最多等
 * ARM_BAND_WAIT_ROUNDS 拍（4Hz → 约 1.5 秒），等满了还在圈里，
 * 调用方必须如实收队，把方向盘整个交给 guard。
 *
 * 纯计算 + 一个「只 emit、不碰身体」的等待协程：不读时钟、不写身体。
 */

/**
 * 贴身硬线（米）：最近的真威胁到这个距离以内，方向盘只归 combat_stance，
 * **任何层都不许再发 nav_head**（冲刺在贴身圈净位移为 0，还会 abort 掉正在跑的姿态，
 * 第 54/55/57/58 代各验证一次，第 61 代在技能层又验证一次）。
 */
export const ARM_REACH = 1.7;

/** 同一个数字的函数形态 —— 调用方不必关心它是常量还是会变成配置。 */
export function armReach() {
  return ARM_REACH;
}

/**
 * 最近距离是不是已经进到贴身圈里。
 *
 * 距离读不到（null / undefined / NaN / 空串）一律 false：**缺数据不许假装贴身**
 * —— 那会让上方技能在没有任何僵尸时被钉住；也不许假装安全 —— 那是两边各自的事。
 * 这里只回答一个确定的问题：「这个数确定落在 1.7 米以内吗」。
 */
export function inArmBand(distance) {
  if (typeof distance === "number") return Number.isFinite(distance) && distance <= ARM_REACH;
  if (typeof distance === "string") {
    const text = distance.trim();
    if (text === "") return false;
    const value = Number(text);
    return Number.isFinite(value) && value <= ARM_REACH;
  }
  return false;
}

/* ── 第 61 代：技能层的让路闸（三个技能共用这一份）────────────────── */

/**
 * cerebellum 的「正在往外退」相位名。
 * 现场见过的：peel / retreat / hold_peel / breakout；多认几个同义词不吃亏，
 * 但**绝不**把 idle / done / exit 这类收手相算进来 —— 那正是 peel 跑完、
 * 方向盘交回来的时刻，技能必须立刻接着走。
 */
const RETREAT_PHASE = /peel|retreat|break[_ ]?out|escape|disengage|back[_ ]?off|reposition/i;

/**
 * ★ 第 63 代：**收手相**名单 —— 相名落在这里，说明战斗姿态已经把身体放回来了。
 * 只认引擎自己写下的这几个词；相名缺失**不**算收手（stance 没放，身体不归我）。
 */
const FINISHED_PHASE = /^(idle|done|finished|exit|exited|released|none|null|off|standdown|stand_?down)$/i;

/** 让路最多等几拍（4Hz → 6 拍 ≈ 1.5 秒）。等满还在圈里就收队。 */
export const ARM_BAND_WAIT_ROUNDS = 6;

/** 一帧大约多少毫秒（快照 4Hz）。只用来给调用方的时间预算记账。 */
const FRAME_MS = 250;

/**
 * 真威胁判据的唯一入口：lib/threats.isHostile（扁平命名空间）。
 * 取不到时退回同一套规矩的本地副本 —— 缺数据的方向是「不把整趟赶路钉死」，
 * 但仍然要求 targetsPlayer / meleeReachable / 同屋这三面旗中的一面。
 */
function hostileRule() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns !== null && typeof ns.isHostile === "function") return ns.isHostile;
  return (zombie) => Boolean(
    zombie
    && (zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true))
  );
}

/**
 * ★ 第 62/63 代：cerebellum 此刻是不是**真的**还握着方向盘（有一份活着的租约）。
 *
 * 三取一，任一成立即算有租约（第 63 代把 armed 也算进来 —— 任务口径明写
 * 「armed===true 或 leaseRemainingMs>0 或 intent 非 null 至少一个」）：
 *   · control.intent 非空对象 —— 桥自己写明「当前意图」；
 *   · control.leaseRemainingMs > 0 —— 租约还没到期；
 *   · control.armed === true —— 桥自己报「身体由我接管」。
 *
 * 刻意**不**把任何一项当成必要条件：第 62 代的残影是 three-way 全空
 * （intent null、lease 0、armed false），所以三项都空才算「没有租约」。
 * 缺数据的方向是 false（残影不占用方向盘）—— 残影还有 targetSeen 那道门兜着。
 */
export function leaseLive(control) {
  if (!control || typeof control !== "object") return false;
  const intent = control.intent;
  if (intent !== null && intent !== undefined && typeof intent === "object") return true;
  const lease = Number(control.leaseRemainingMs);
  if (Number.isFinite(lease) && lease > 0) return true;
  if (control.armed === true) return true;
  return false;
}

/**
 * ★ 第 63 代：这一场 combat 到底还有没有**看得见的目标**。
 *
 * 口径（与 march 第 3 代的旧判据相对照，那一条只问「stance 非空」）：
 *   · targetId 缺失 / 非数字      → false（cerebellum 没写目标，就是残影）；
 *   · targetId 是 -1 / 0 / 负数   → false（cerebellum 自己写着「没有目标」）；
 *   · targetId 是正数，但**这只 id 此刻不在 state.nearestZombies 里** → false；
 *   · targetId 是正数，且在快照里  → true。
 * 最后一条是本代那次 10 段自杀的根因：targetId 11413，而最近一只僵尸在 47.84 米、
 * 列表里根本没有 11413 —— 那是一场早已结束的贴身留下的号码。
 *
 * 为什么敢把「正数但不在列表」判成残影：真贴身的那一刻，那一只必然在
 * nearestZombies 里（快照给 11 只、最先就是最近的几只），而且第一条判据
 * （同层 + 站着 + <= 1.7 米 + 真威胁）本来就独立成立，不靠这个字段。
 */
export function targetSeen(combat, zombies) {
  if (!combat || typeof combat !== "object") return false;
  const raw = combat.targetId;
  if (raw === null || raw === undefined) return false;
  const id = Number(raw);
  if (!Number.isFinite(id)) return false;
  if (!(id > 0)) return false;
  const list = Array.isArray(zombies) ? zombies : [];
  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie) continue;
    const other = Number(zombie.id);
    if (Number.isFinite(other) && other === id) return true;
  }
  return false;
}

/**
 * ★★ 第 63 代：「cerebellum 此刻是不是**真的**握着身体在打」的唯一出口。
 *
 * 返回 { held, stance, phase, phaseLive, leaseLive, targetSeen, why }：
 *   · held —— 三条同时成立（相名还在打 + 有活租约 + 目标还在快照里）；
 *             它只回答一件事：**这一脚没走成，账该记在「被近距离战斗吃掉」头上吗**。
 *             它**不**是安全判据：贴身保命由 ARM_REACH 那条硬线（armBandThreat）
 *             与 lib/threats 的真威胁判据独立把守，跟这里一个字都不冲突。
 *   · why  —— held 时的一句人话（浮字 / 收尾报告直接用），否则空串。
 *
 * 调用方只许读这些字段，**不许再自己拼接 control.combat** ——
 * 「同一帧两处相反结论」就是这么来的（第 63 代 10 段自杀的现场）。
 */
export function combatHold(raw) {
  const root = raw || {};
  const control = root.control || {};
  const state = root.state || {};
  const combat = control.combat || {};
  const stance = typeof combat.stance === "string" ? combat.stance : "";
  const phase = typeof combat.phaseName === "string" ? combat.phaseName : "";

  // ① 相名：stance 非空、且不是收手相（相名缺失 = 还在打，身体不归我）。
  const phaseLive = stance !== "" && (phase === "" || !FINISHED_PHASE.test(phase));
  // ② 活租约：intent / leaseRemainingMs / armed 三取一。
  const live = leaseLive(control);
  // ③ 目标：正数 id，而且此刻真的还在快照里。
  const seen = targetSeen(combat, state.nearestZombies);
  const held = phaseLive && live && seen;

  let why = "";
  if (held) {
    why = "战斗还没收手（" + stance + (phase === "" ? "" : " / " + phase) + "，有活租约，目标还在快照里）";
  }

  return {
    held: held,
    stance: stance,
    phase: phase,
    phaseLive: phaseLive,
    leaseLive: live,
    targetSeen: seen,
    why: why
  };
}

/** 距离写成一格小数，只给浮字用；量不到返回空串。 */
function metresText(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/** 这一帧该不该让路，以及为什么（人话，直接可以进浮字）。 */
function whyText(count, nearest, stance, phase, stanceBusy) {
  const parts = [];
  if (count > 0) {
    const distance = metresText(nearest);
    parts.push("贴身 " + (distance === "" ? "" : distance + " 米") + " 有 " + count + " 只站着");
  }
  if (stanceBusy) {
    parts.push("guard 正在 " + stance + (phase === "" ? "" : " / " + phase));
  }
  return parts.join("，");
}

/**
 * ★ 第 61 代的核心判据：技能层这一帧能不能发位移。
 *
 * 返回 { busy, count, nearest, stance, phase, stanceBusy, leaseLive, targetSeen, why }：
 *   · busy === true  → 这一腿**不许**发任何位移命令，先空等（见 holdForGuard）；
 *   · nearest        → 贴身圈内那只最近的距离（米）；圈里没有僵尸就是 Infinity；
 *   · leaseLive / targetSeen → 第 63 代补报的两条事实，技能层要看「为什么 busy」时直接读，
 *                       不必自己去翻 control.combat；
 *   · why            → 一句人话，浮字与收尾报告都能直接用。
 *
 * 判据逐字见文件头「第 61 代」「第 62 代残影门」「第 63 代」三节：
 *   一、同层 + 站着 + <= ARM_REACH + 真威胁（这条一个字没放宽）；
 *   二、stance 非空 + 相名命中撤离正则 + **真有活租约** + **目标真的还在快照里**。
 */
export function armBandThreat(raw) {
  const root = raw || {};
  const state = root.state || {};
  const floor = Number(state.z);
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const isHostile = hostileRule();

  let nearest = Infinity;
  let count = 0;

  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie) continue;
    // 倒地的咬不到人，也不该把赶路钉住。
    if (zombie.knockedDown === true) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    // 硬线只认 lib 里这一份数字。
    if (!(distance <= ARM_REACH)) continue;
    // 楼层必须对得上：别的楼层的僵尸直线 8~12 米也咬不到人（本代实测混进过 floor:1）。
    const zombieFloor = Number(zombie.floor);
    if (Number.isFinite(zombieFloor) && Number.isFinite(floor) && zombieFloor !== floor) continue;
    // guard 也只认真威胁；它不接管的话，这个距离上根本没有姿态可以被 abort。
    if (!isHostile(zombie)) continue;
    count += 1;
    if (distance < nearest) nearest = distance;
  }

  const control = root.control || {};
  const combat = control.combat || {};
  const stance = typeof combat.stance === "string" ? combat.stance : "";
  const phase = typeof combat.phaseName === "string" ? combat.phaseName : "";
  // ★ 三道门：相名命中撤离正则 + 真有活租约 + 目标真的还在快照里。缺一条就只是残影。
  const phaseLooksFleeing = stance !== "" && RETREAT_PHASE.test(phase);
  const live = leaseLive(control);
  const seen = targetSeen(combat, list);
  const stanceBusy = phaseLooksFleeing && live && seen;
  const busy = count > 0 || stanceBusy;

  return {
    busy: busy,
    count: count,
    nearest: nearest,
    stance: stance,
    phase: phase,
    stanceBusy: stanceBusy,
    leaseLive: live,
    targetSeen: seen,
    why: whyText(count, nearest, stance, phase, stanceBusy)
  };
}

/**
 * ★ 让路的唯一实现：空等最多 rounds 拍（默认 ARM_BAND_WAIT_ROUNDS = 6 ≈ 1.5 秒）。
 *
 * **只 emit 空浮字推进回合，绝不下发任何身体意图** —— lib/wait 记过两次事故：
 * 所谓「等一帧」用 nav_approach 实现，结果把正在跑的包扎、睡觉、战斗姿态顶掉。
 * 这里同样守这条规矩：本协程存在的意义就是「什么都不碰」。
 *
 * 每一拍重新读一次最新快照判一次；贴身圈一空就立刻返回（cleared === true）。
 * 返回 { cleared, waited, nearest, count, why }：
 *   · cleared === false → 调用方**必须**如实收队，把方向盘整个交给 guard；
 *   · waited            → 这次让路花了几拍，收尾报告里可以说清楚。
 */
export function* holdForGuard(ctx, options) {
  const opts = options || {};
  const wanted = Number(opts.rounds);
  const rounds = Number.isFinite(wanted) && wanted > 0 ? Math.round(wanted) : ARM_BAND_WAIT_ROUNDS;
  const budget = opts.budget;

  let threat = armBandThreat(ctx.raw() || {});
  let waited = 0;

  while (threat.busy === true && waited < rounds) {
    if (budget && typeof budget.spend === "function") budget.spend(FRAME_MS);
    waited += 1;
    yield ctx.emit("", "act");
    threat = armBandThreat(ctx.raw() || {});
  }

  return {
    cleared: threat.busy !== true,
    waited: waited,
    nearest: threat.nearest,
    count: threat.count,
    why: threat.why
  };
}
