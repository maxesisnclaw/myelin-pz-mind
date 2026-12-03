// Guard is the last line of defence, not a skill: it must never fight the front seat for the wheel.
// A real bandage takes roughly 6 seconds of held animation. Two reflexes both re-issuing it restarted
// ISApplyBandage forever (progress stuck at 0.1) and the character bled 100 -> 69. All bandage
// bookkeeping now lives in lib.bandageGate so guard and tactics share one cooldown and neither can
// touch a bandage that is already in flight.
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

  const state = safeRaw.state || {};
  const hp = lib.numOf(state.bodyHealth, 100);
  const endurance = lib.numOf(state.endurance, 1);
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

  // 5. Immediate close-quarters danger: let 60Hz NavGuard handle 2.8-4.5m; hard-preempt inside 2.2m or pack <= 3.0m.
  const nearDist = threats.nearestStandingDist;
  const packNear = threats.standingWithin(3.0);
  if (nearDist > 2.2 && packNear < 2) {
    return { interrupt: false };
  }

  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const canFight = lib.isCombatWeapon(weapon) && packNear === 1 && hp >= 60 && endurance >= 0.30 && wounds.bleeding === 0;

  if (canFight) {
    return {
      interrupt: true,
      reason: "guard_fight",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 2, staminaFloor: 0.25 } },
      },
    };
  }

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  return {
    interrupt: true,
    reason: "guard_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 25 } },
    },
  };
}
