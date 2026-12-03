const bleedClock = { ticks: 0 };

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
  const canBandageNow = wounds.bleeding > 0 && lib.countCleanBandages(safeRaw) > 0 && threats.nearestStandingDist > 1.8;

  // 3. Active bleeding with a clean bandage ready: allow a 2-tick grace so first_aid can wrap itself cleanly.
  if (canBandageNow) {
    bleedClock.ticks += 1;
    if (bleedClock.ticks >= 3) {
      bleedClock.ticks = 0;
      return {
        interrupt: true,
        reason: "guard_bleed",
        action: { name: "bandage", params: { emergency: true } },
      };
    }
  } else {
    bleedClock.ticks = 0;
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
