/**
 * lib/reach.js —— 「贴身硬线」1.7 米的唯一家（第 60 代）＋ 技能层让路闸（第 61 代）
 *                ＋ 残影不占用方向盘（第 62 代）。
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
 * ── 第 62 代：**残影不占用方向盘**（本代修的就是这一条）─────────────
 * 现场铁证（本代实测，逐帧）：
 *   control.armed === false、control.leaseRemainingMs === 0、control.intent === null
 *   —— 桥根本没有租约在身，cerebellum 手上没有任何意图，身体不归它驱动；
 *   可 control.combat 里仍挂着上一代死亡前留下的
 *   { stance:"clear_pocket", phase:6, phaseName:"peel", retreatFrames:996, fused:true,
 *     targetId:9424 }，而 9424 这只僵尸**早已不在 state.nearestZombies 名单里**
 *   （当帧名单只有 5505 / 3410 / 8044，最近 13.67 米，全部 targetsPlayer=false）。
 * 后果：技能层的每一处位移刚过贴身闸就被判「guard 正在 peel，让路」，
 * 空等 6 拍（≈1.5 秒）之后仍然 busy，于是 trek / march / 所有走路的技能一律
 * 报「贴身圈没清空（guard 正在 clear_pocket / peel）……已走 0 格、0 段」，
 * 人物彻底走不动 —— 一条**没有租约的影子**把方向盘锁死了。
 *
 * 所以第 62 代给「撤离相」这条判据加两道前置条件（第一条判据一个字没动）：
 *   一、**必须确有活着的租约**：control.armed === true，或 control.leaseRemainingMs > 0，
 *      或 control.intent 非 null —— 三者至少一个成立。
 *      全不成立就是「cerebellum 手上什么都没在跑」，那条姿态只是旧值，
 *      没有任何正在进行的撤离可以被 abort，技能该走就走；
 *   二、**自证目标还在场**：control.combat.targetId 若写着目标（正数），
 *      它必须仍然出现在 state.nearestZombies 里；找不到就是残影，
 *      不许因为这一条判 busy。targetId 没写（0 / 负数 / 缺失）时这条自证不适用。
 * 判据说明（第 61 代原文，第 62 代只调了第二条）：
 *   一、state.nearestZombies 里存在一只僵尸，同时满足
 *       · **floor 与 state.z 相同** —— 本代 snapshots 里混进过 floor:1 的僵尸，
 *         直线 8~12 米却根本咬不到人；楼层对不上就一律不算；
 *       · **knockedDown !== true** —— 倒地的咬不到人，也不该把整趟赶路钉住；
 *       · **distance <= ARM_REACH**（1.7，值只住在下面那一行）；
 *       · 按 lib/threats 的口径算**真威胁**（targetsPlayer / meleeReachable / 同屋）。
 *         为什么还要问这一句：guard 也只认这几面旗，它不接管的僵尸身上根本没有
 *         正在跑的姿态可打断；隔着墙的 1.5 米直线距离若也拦，技能会在一只
 *         永远接管不了的僵尸面前一趟趟收队 —— 那是另一种活锁。
 *       —— 这一条**一个字都没放宽**，也不看任何租约：僵尸是真站在贴身处，
 *          走位移就是白 abort 一次，跟 cerebellum 收没收到租约无关。
 *   二、control.combat.stance 非空、control.combat.phaseName 停在 peel / retreat
 *       这类撤离相，**而且**确有活着的租约（第 62 代新增），**而且**目标还在场
 *       （第 62 代新增）—— cerebellum 正握着身体往外退，这时任何位移命令都是白 abort 一次。
 *       （只认相位名，不认 stance 字段本身：租约到期后 stance 会留着旧值，
 *         见 knowledge/close_quarters.md 第四节第 4 条；第 62 代把这条老账算清了 ——
 *         「租约到期」不只要看相位名，还要看 control 上那三个租约字段。）
 *
 * 让路只有一个动作：**什么都不发**（只 emit 空浮字推进回合）；最多等
 * ARM_BAND_WAIT_ROUNDS 拍（4Hz → 约 1.5 秒），等满了还在圈里，调用方必须如实收队，
 * 把方向盘整个交给 guard。残影不算 busy，所以第 62 代之后这条「等满收队」只会出现在
 * 「真有一群站着的僵尸贴在身上」或者「cerebellum 正握着租约在 peel」这两种场合。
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

/** 让路最多等几拍（4Hz → 6 拍 ≈ 1.5 秒）。等满还在圈里就收队。 */
export const ARM_BAND_WAIT_ROUNDS = 6;

/** 一帧大约多少毫秒（快照 4Hz）。只用来给调用方的时间预算记账。 */
const FRAME_MS = 250;

/**
 * 真威胁判据的唯一入口：lib.threats.isHostile（扁平命名空间）。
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
 * ★ 第 62 代：cerebellum 此刻**到底还握着身体吗**。
 *
 * 三个租约字段任意一个成立就算「手上有活的东西」：
 *   · control.armed === true         —— 桥还武装着，意图会被真的执行；
 *   · control.leaseRemainingMs > 0   —— 手上那条意图的租约还没到期；
 *   · control.intent 非 null         —— 手上确实挂着一条意图。
 * 三者全不成立 = 桥手上没有任何租约，身体不归 cerebellum 驱动：这时
 * control.combat 里挂着的姿态只是上一代留下的旧值，没有任何正在跑的撤离可以 abort。
 *
 * （现场证据：armed=false、leaseRemainingMs=0、intent=null，而 combat 仍写着
 *   clear_pocket / peel / retreatFrames 996 / targetId 9424 —— 那只僵尸早就没了。）
 */
function leaseLive(control) {
  if (!control || typeof control !== "object") return false;
  if (control.armed === true) return true;
  const lease = Number(control.leaseRemainingMs);
  if (Number.isFinite(lease) && lease > 0) return true;
  const intent = control.intent;
  return intent !== null && intent !== undefined;
}

/**
 * ★ 第 62 代：`combat.targetId` 写着的那个目标，此刻还在不在 nearestZombies 名单里。
 *
 *   · targetId 没写（缺失 / NaN / 0 或负数，现场见过 -1 表示「没有目标」）→ 返回 true，
 *     这条自证不适用，别拿它给第二种情形开路；
 *   · 写着正数、名单里找不到同 id 的僵尸 → 返回 false：那只是残影，
 *     **不许**因为这一条判 busy（人物会被一个早就不存在的目标锁死在原地）；
 *   · 名单里真有一只同 id 的 → 返回 true，正常按相位判。
 *
 * 只读字段、只做比较：不判断那只僵尸是否敌对、距离多少（那是第一条判据的事）。
 */
function targetStillAround(combat, list) {
  if (!combat || typeof combat !== "object") return true;
  const wanted = Number(combat.targetId);
  if (!Number.isFinite(wanted) || wanted <= 0) return true;
  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie) continue;
    const id = Number(zombie.id);
    if (Number.isFinite(id) && id === wanted) return true;
  }
  return false;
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
 *   · stanceBusy     → 撤离相那一条是否成立（第 62 代：还要求租约活着 + 目标在场）；
 *   · leaseLive      → control 上那三个租约字段里有没有一个成立（审计用）；
 *   · targetSeen     → combat.targetId 的自证结果（true = 没写目标或目标仍在场）；
 *   · why            → 一句人话，浮字与收尾报告都能直接用。
 *
 * 判据逐字见文件头「第 61 代 / 第 62 代」那一节：
 *   一、同层 + 站着 + <= ARM_REACH + 真威胁 —— 一个字没放宽，也不看租约；
 *   二、撤离相 + **确有活着的租约** + **目标还在场**。
 * 两条取或。第二条在残影场景下必然为 false，所以残影不占用方向盘。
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

  // 第 62 代：撤离相这条必须「相位名命中」+「确有活着的租约」+「目标还在场」三者同时成立。
  // 少了后两条，上一代死亡前留下的姿态会把所有走路技能焊死在原地（现场账见文件头）。
  const lease = leaseLive(control);
  const targetSeen = targetStillAround(combat, list);
  const stanceBusy = stance !== "" && RETREAT_PHASE.test(phase) && lease && targetSeen;
  const busy = count > 0 || stanceBusy;

  return {
    busy: busy,
    count: count,
    nearest: nearest,
    stance: stance,
    phase: phase,
    stanceBusy: stanceBusy,
    leaseLive: lease,
    targetSeen: targetSeen,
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
 * 每一拍重新读一次最新快照判一次；贴身圈一空（或那条撤离相被证伪成残影）就立刻返回
 * （cleared === true）。返回 { cleared, waited, nearest, count, why }：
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
