// Guard is the last line of defence, not a skill: it must never fight the front seat for the wheel.
// A real bandage takes roughly 6 seconds of held animation. Two reflexes both re-issuing it restarted
// ISApplyBandage forever (progress stuck at 0.1) and the character bled 100 -> 69. All bandage
// bookkeeping now lives in lib.bandageGate so guard and tactics share one cooldown and neither can
// touch a bandage that is already in flight.
//
// Combat stances are leases for the same reason: dispatching the same stance again RESTARTS it.
// Generation 63 died from that — guard answered every 250ms snapshot with a brand-new peel_retreat
// (interrupt:true), each one preempting the previous one, and the body froze on (1977,6171) for 18s
// while the pack around it went 4 -> 9. Every combat_stance below therefore goes through
// lib.stanceGate: already running -> hands off, less than ~2.5s since the last switch -> hands off.
//
// Vitals are unit-normalised: guard used to read numOf(state.bodyHealth, 100), and the moment it was
// pointed at state.health (0..1) every full-health character looked like 1% and "can fight" died.
// All health/endurance reads go through lib.metrics and come out as 0..100 percent — see the header
// of lib/metrics.js for the whole story. Stance params stay 0..1 ratios on purpose: they belong to
// the cerebellum, not to these thresholds.
//
// 敢不敢打，用 lib.isViableWeapon（综合武器分过线 = 能打死东西），不是 isCombatWeapon（优质武器）。
// 门槛低到厨房刀能过，否则永远只会撤退、zombieKills 永远是 0、占楼的尸群永远清不掉。
// 但放宽的只是「武器」，不是「局面」：只打单只、血量体力达标、不流血，stance 固定 maxEngaged:1。
// 成堆、状态一般、带伤流血 —— 照样 peel_retreat。
//
// 第 65 代死循环（见下面第 6 段）：够不着又不来 = 不是口袋，是背景。见 lib.pocketUnreachable。
export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};

  // 1. Blocking modals / unexpected pause freeze the whole simulation: interrupt and clear at once.
  const uiCmd = lib.uiGuardAction(safeRaw);
  if (uiCmd !== null) {
    return { interrupt: true, reason: uiCmd.reason, action: uiCmd.action };
  }

  // 2. Never wake up a sleeping character unless a reachable zombie enters the room.
  const threats = lib.activeThreats(safeRaw);
  if (lib.isPlayerAsleep(safeRaw)) {
    if (threats.nearestStandingDist > 4.0) return { interrupt: false };
  }

  const hp = lib.healthPct(safeRaw);
  const endurance = lib.endurancePct(safeRaw);
  const wounds = lib.woundSummary(safeRaw);

  // 3. Bleeding: only when the shared gate is open (no bandage animation running, cooldown elapsed).
  const gate = lib.bandageGate(safeRaw);
  const canBandageNow =
    gate.ready &&
    gate.wounds.bleeding > 0 &&
    lib.countCleanBandages(safeRaw) > 0 &&
    threats.nearestStandingDist > 1.8;

  if (canBandageNow) {
    lib.markBandageSent(safeRaw);
    return {
      interrupt: true,
      reason: "guard_bleed",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  // 4. Indoors with every zombie walled off is genuinely safe: never pull the player back outside.
  if (lib.isIndoorSafe(safeRaw)) {
    return { interrupt: false };
  }

  // 5. Immediate close-quarters danger: preempt once a standing zombie is inside 2.2m, or once 2+
  //    standing zombies are inside 3.0m. Anything looser is left to the 60Hz NavGuard / combat layer.
  const nearDist = threats.nearestStandingDist;
  const packNear = threats.standingWithin(3.0);
  if (nearDist > 2.2 && packNear < 2) {
    return { interrupt: false };
  }

  // 6. 幻影口袋：够不着，又不上前来。
  //    第 65 代实测——小学门厅搜柜，僵尸 3987 停在 1.72m、targetsPlayer:false、visible:false；
  //    管钳 weaponReach 只有 1.1。guard 每 250ms 快照都看到「2.2m 内有站立僵尸」，每轮下发一次
  //    clear_pocket，而 cerebellum 对着打不到又不靠近的目标只会空转（phase 0 idle、targetId -1、
  //    swings 0）。每次下发都是一次 interrupt，正在跑的 loot_building 被连续打断 3 次，柜子永远
  //    搜不完。这种目标不会自己走进 reach，等它没有意义、为它开打必然 0 挥砍，所以这里不下发，
  //    直接把方向盘让给正在跑的技能。
  //    边界写清楚：混进任何一只 targetsPlayer:true（会自己走进 reach，届时正常开打）或者够得着的，
  //    phantom 就是 false，下面的战斗/撤退逻辑一字不改。只有「够不着且不追」才让出。
  const phantom = lib.pocketUnreachable(threats, lib.meleeReachOf(safeRaw), 3.0);
  if (phantom.phantom) {
    return { interrupt: false };
  }

  // 只打「单只 + 状态良好 + 武器够用」。三项任一不满足就走下面的 peel_retreat，成群绝不硬拼。
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const canFight =
    lib.isViableWeapon(weapon) &&
    packNear === 1 &&
    hp >= 80 &&
    endurance >= 55 &&
    wounds.bleeding === 0;

  if (canFight) {
    // A clear_pocket already holding the body: hands off, let the cerebellum finish it.
    const fightGate = lib.stanceGate(safeRaw, "clear_pocket");
    if (fightGate.same || !fightGate.ready) return { interrupt: false };
    lib.markStanceSent(safeRaw, "clear_pocket");
    return {
      interrupt: true,
      reason: "guard_fight",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 1, staminaFloor: 0.25 } },
      },
    };
  }

  // A peel_retreat already holding the body: hands off, let the cerebellum run it out.
  const peelGate = lib.stanceGate(safeRaw, "peel_retreat");
  if (peelGate.same || !peelGate.ready) return { interrupt: false };

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  lib.markStanceSent(safeRaw, "peel_retreat");
  return {
    interrupt: true,
    reason: "guard_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 25 } },
    },
  };
}
