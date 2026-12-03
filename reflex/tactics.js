// Tactics is the mid-range layer: first aid when calm, otherwise clear a small pocket or peel away.
// Combat stances here are leases too (see lib/stance.js and the gen-63 death): re-dispatching the
// same stance RESTARTS it, so body and guard can deadlock each other with 250ms snapshots. Every
// combat_stance below passes lib.stanceGate first — already running -> return null (give up this
// slot), switched less than ~2.5s ago -> return null. markStanceSent() right after a real dispatch.
//
// 量纲：全仓只有 lib.metrics 一处做换算，出口统一是 0..100 百分比。
// 本文件的血量/体力一律 lib.healthPct(raw) / lib.endurancePct(raw)，下面的 65 / 35 就是百分数。
// 绝不直接拿 state.health（0..1）或 state.bodyHealth（0..100）去比阈值——那是「满血被当成 1 分、
// 误判濒死、该硬气时反而撤」的病根，见 lib/metrics.js 文件头。
// 唯一的 0..1 参数是 stance 的 staminaFloor，用 lib.toRatio(25) 从百分数换算，免得再手写小数。
//
// 门槛分工：guard 是贴脸应急，用 80 / 55 的严标准；tactics 管中距离（4.8m 内追过来），
// 用 65 / 35 的宽标准——只要有刀、局面干净（只 1 只在追、5.5m 内站立不超过 1 只）就清掉它，
// 而不是永远交给 guard 去撤。放宽的是出场时机，不是成群硬拼的胆子。
//
// ── 第 67 代血案：peel 的位移量级 + 无脑触发，合起来让整代进不了楼 ──────────────────────
// 现场证据：一个下午（游戏内 16:00→19:30）反复 nav_goto 到敞开的外门 (2075,6114)，
// control.lastRelease.reason 反复是 "peeled"，人每次都被从门口投送到 2045~2090 一带，
// 几十次之后天黑还没进过一栋房子。两个根因都在这里：
//   1) distance 写死 22。peel_retreat 是 cerebellum 实际执行的撤离姿态，实测 22 → 甩出 14~25 格。
//      peel 的目的是「脱离贴身」，不是「逃到半个街区外」；现在固定 6 格。
//   2) 触发判据是「4.8m 内有僵尸在追」，完全不看「现在是不是有人正在把角色导航进门」。
//     进门前的最后几格必然会经过「有僵尸在 4~4.8m 追」的状态，于是每个快照都下发一次 peel，
//      导航永远走不完。现在：只要有明确导航意图、且最近的追击者还在 3.0m 以外，
//      就完全不碰方向盘，让导航走完最后几格；只有真被贴到 3.0m 内才 peel。
// 注意 raw 里没有「正在跑哪个技能」的字段（顶层只有 state/inventory/control/sectors/doors/
// containers/fences/ui/tick/landmarks），所以「skills 正在跑 travel / enter_and_clear」只能用
// 可观测证据代理：control.intent 是一条活着的导航租约，或 control.navigator 还在移动。
// 关键细节（实测 control.events）：导航是分段的，两段之间会有一个快照 intent 为空，
// 单看「此刻有没有 intent」会在段间空隙里误判成「没人开车」→ 又 peel。所以这里加了
// NAV_GRACE_TICKS（~4s）宽限：最近 4 秒内出现过活的导航租约，就认为导航仍在开车。
//
// 还有一道防止反复投送的闸：~20 秒内已经 peel 过 2 次，就静音 ~30 秒（期间只有 1.8m 内
// 真贴脸才 peel），并且周圈 6m 内没有追击者时立刻解除静音。这一条专门治「几十次 peel
// 把同一段路重走一遍」的循环：最多两次就让导航赢，guard 仍守着 2.2m 的硬底线。
//
// ── 第 68 代补丁：first_aid 必须走共享闸门 + 原始距离判据（知识库铁律第 6 条）──────────
// 这一段以前是三行：只要「过滤后的站立数 > 7.5m 且身上有未处理伤口」就直接
// return { action: { name: "bandage" } }。两处致命缺陷，都和第 68 代死因同源：
//   1) 没走 lib.bandageGate。guard 走闸门、tactics 不走，等于完全没有冷却——两个反射各自
//      每帧下发一次，ISApplyBandage 被反复重启，progress 卡在 0.1，血从 100 掉到 69
//      （见 lib/bandage.js 文件头）。闸门必须只有一个，两个反射共用同一份。
//   2) 判据 threats.nearestStandingDist 是 activeThreats 室内过滤之后的「同空间」距离：
//      隔墙、隔壁房间的僵尸被剔光之后它是 Infinity，「很安全」，于是在尸群门口开始
//      6 秒不能动、不能躲的缠绷带动画。实测死法：房间快照 0 站立僵尸（全在隔壁），
//      guard 开始包扎，4 只僵尸贴到 0.5m 连咬 4 口，health 97 → 36。
// 现在这一支同时要求：
//   lib.bandageGate(safeRaw).ready    —— 共享冷却 + 已在播的动画不重开；
//   lib.bandageThreat(safeRaw).safe   —— 不做室内过滤的原始距离（室内 > 3.0 / 室外 > 4.0）。
// 两个都满足才下发，且下发前 markBandageSent 记账；任一不满足就跳过这一支继续往下走
// （下面是 peel / clear_pocket，也就是「先跑再包」：流血是分钟级的账，被咬是秒级的死）。
const TICK_MS = 250;
const MAX_DELTA_TICKS = 60;

const PEEL_DIST = 6;                  // 单次撤离幅度（要求 5~7）；22 会一次甩出 14~25 格
const PEEL_CONTACT_RADIUS = 3.0;      // 真被贴到 3m 内才允许 peel
const PEEL_NEAR_RADIUS = 4.8;         // 身体空闲时，4.8m 内有追击者可以轻轻让开
const PEEL_MUTE_CONTACT_RADIUS = 1.8; // 静音期内唯一还允许 peel 的贴脸距离
const NAV_GRACE_TICKS = 16;           // ~4s：最近一次活的导航租约之后，导航仍算「在开车」
const PEEL_STREAK_WINDOW = 80;        // ~20s 的 peel 计数窗
const PEEL_STREAK_LIMIT = 2;          // 窗内 2 次就静音
const PEEL_MUTE_TICKS = 120;          // 静音 ~30s
const PRESSURE_RADIUS = 6.0;          // 6m 内没有追击者 = 压力解除，静音立刻作废
const NAV_KIND = /navigat|nav|goto|head|approach|enter|move|travel/i;

// 本文件自己的 250ms 时钟（lib/stance.js 那个是姿态切换窗，用途不同，别混用）。
const clock = { ticks: 0, lastStamp: 0, lastFrame: -1 };
// 最近一次看到「活的导航租约」的时刻：anchor 到这里，往后 NAV_GRACE_TICKS 都算导航在开车。
const nav = { drivenAt: -1000000 };
const peelLog = [];
let peelMuteUntil = -1;

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

// 4Hz 快照 -> 以 250ms 为单位的跳数；同一帧重复求值只算一次（与 reflex/motion.js 同一写法）。
function advanceClock(raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (clock.lastStamp > 0 && stamp > clock.lastStamp) {
      const rawDelta = Math.round((stamp - clock.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(MAX_DELTA_TICKS, rawDelta > 0 ? rawDelta : 1));
      clock.ticks += delta;
    }
    clock.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== clock.lastFrame) {
    clock.lastFrame = frame;
    clock.ticks += 1;
  }
}

// 现在有一条活着（未过期）的意图租约吗？过期/空 = 身体没人开。
function liveIntent(raw) {
  const control = (raw && raw.control) || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return null;
  const lease = Number(control.leaseRemainingMs);
  if (Number.isFinite(lease) && lease <= 0) return null;
  return intent;
}

// 「导航正在开车」的可观测证据：活着的导航类租约，或导航器自己还在走这一步。
// 注意 status "arrived" 不算 —— 一次走完就结束，不能让它长时间冒充「在开车」。
function navIntentLive(raw) {
  const intent = liveIntent(raw);
  if (intent) {
    const shape = String(intent.kind || "") + " " + String(intent.verb || "") + " " + String(intent.target || "");
    if (NAV_KIND.test(shape)) return true;
  }
  const control = (raw && raw.control) || {};
  const navStatus = String((control.navigator && control.navigator.status) || "");
  if (/mov|walk|run|nav|start|progress|plan/i.test(navStatus)) return true;
  return false;
}

// 记下「这一帧有人在开车」，并回答「现在还要不要给导航让位」。
function refreshNavDriving(raw) {
  if (navIntentLive(raw)) nav.drivenAt = clock.ticks;
  return clock.ticks - nav.drivenAt <= NAV_GRACE_TICKS;
}

function notePeel() {
  peelLog.push(clock.ticks);
  while (peelLog.length > 0 && clock.ticks - peelLog[0] > PEEL_STREAK_WINDOW) peelLog.shift();
  if (peelLog.length >= PEEL_STREAK_LIMIT) {
    peelMuteUntil = clock.ticks + PEEL_MUTE_TICKS;
    peelLog.length = 0;
  }
}

function refreshMute(threats) {
  if (peelMuteUntil > 0 && threats.chasingWithin(PRESSURE_RADIUS) === 0) {
    // 压力解除：静音和计数一起清掉，别把上一个街区的账带到下一个。
    peelMuteUntil = -1;
    peelLog.length = 0;
  }
  return peelMuteUntil > 0 && clock.ticks < peelMuteUntil;
}

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (lib.isPlayerAsleep(safeRaw)) return null;
  advanceClock(safeRaw);

  const threats = lib.activeThreats(safeRaw);
  const wounds = lib.woundSummary(safeRaw);

  // When calm, dress untreated wounds, pull glass, or swap dirty bandages automatically.
  // 长动画（~6s，不能动也不能躲）的两个前置条件缺一不可，见文件头第 68 代补丁：
  //   共享闸门 ready（与 guard 同一份冷却，绝不在动画播放中重开）
  //   + 原始距离真的清空（lib.bandageThreat 不做室内过滤）
  // 任一不满足就直接落到下面去处理身边的僵尸，不 return。
  const firstAidWanted = wounds.unbandaged > 0 || wounds.dirty > 0 || wounds.glass > 0;
  if (firstAidWanted && lib.countCleanBandages(safeRaw) > 0) {
    const bandageGate = lib.bandageGate(safeRaw);
    const bandageWindow = lib.bandageThreat(safeRaw);
    if (bandageGate.ready && bandageWindow.safe) {
      lib.markBandageSent(safeRaw);
      return {
        reason: "tactics_first_aid",
        action: { name: "bandage", params: { emergency: false } },
      };
    }
  }

  if (lib.isIndoorSafe(safeRaw)) return null;

  // 「有人正在把角色导航到某个地方（门口、楼下、屋里）」——包括两段导航之间的缝隙。
  const navDriving = refreshNavDriving(safeRaw);
  const contactNow = threats.chasingWithin(PEEL_CONTACT_RADIUS); // 3m 内真被贴上
  const chasingNear = threats.chasingWithin(PEEL_NEAR_RADIUS);   // 4.8m 内有人在追
  const muted = refreshMute(threats);

  // 让位判据（第 67 代核心修复）：有明确导航意图、且没被贴到 3m 内 → 一点方向盘都不碰。
  // 门口 4.8m 有僵尸在追时，正确选择是继续走进门、关门，而不是先被抛到 20 格外再重来。
  if (navDriving && contactNow === 0) return null;

  // 4.8m 内没人追：中距离层无事可做。
  if (chasingNear === 0) return null;

  // lib.metrics：血量 0..100（越高越好）、体力 0..100（越高越好）。阈值是百分数。
  const hp = lib.healthPct(safeRaw);
  const endurance = lib.endurancePct(safeRaw);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const nearTotal = threats.standingWithin(5.5);

  const canClearLone =
    lib.isViableWeapon(weapon) &&
    chasingNear === 1 &&
    contactNow <= 1 &&
    nearTotal <= 1 &&
    hp >= 65 &&
    endurance >= 35 &&
    wounds.bleeding === 0;

  if (canClearLone) {
    // A clear_pocket already holding the body: hands off, let the cerebellum finish it.
    const clearGate = lib.stanceGate(safeRaw, "clear_pocket");
    if (clearGate.same || !clearGate.ready) return null;
    lib.markStanceSent(safeRaw, "clear_pocket");
    return {
      reason: "tactics_clear",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 1, staminaFloor: lib.toRatio(25) } },
      },
    };
  }

  // 静音期：只有真贴脸（1.8m 内）才还允许 peel，其余一律让导航/步行继续。
  if (muted && contactNow === 0 && threats.chasingWithin(PEEL_MUTE_CONTACT_RADIUS) === 0) return null;

  // A peel_retreat already holding the body: hands off, let the cerebellum run it out.
  // 这一点同时保证了「peel 一旦下发就稳定跑完」：同一姿态在跑时本文件绝不下发第二条，
  // reflex/motion.js 那边的近期 peel 静默窗保证它也不会用 nav_head 去顶。
  const peelGate = lib.stanceGate(safeRaw, "peel_retreat");
  if (peelGate.same || !peelGate.ready) return null;

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  lib.markStanceSent(safeRaw, "peel_retreat");
  notePeel();
  return {
    reason: "tactics_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: PEEL_DIST } },
    },
  };
}
