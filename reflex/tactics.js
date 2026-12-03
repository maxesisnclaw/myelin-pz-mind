export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (lib.isPlayerAsleep(safeRaw)) return null;

  const state = safeRaw.state || {};
  const threats = lib.activeThreats(safeRaw);
  const wounds = lib.woundSummary(safeRaw);

  // When calm and idle, dress untreated wounds, pull glass, or swap dirty bandages automatically.
  if (threats.nearestStandingDist > 7.5 && lib.countCleanBandages(safeRaw) > 0) {
    if (wounds.unbandaged > 0 || wounds.dirty > 0 || wounds.glass > 0) {
      return {
        reason: "tactics_first_aid",
        action: { name: "bandage", params: { emergency: false } },
      };
    }
  }

  if (lib.isIndoorSafe(safeRaw)) return null;

  // Medium-range chasing zombies while no skill is running: fight 1-2 with a real weapon, else peel cleanly.
  const chasingClose = threats.chasingWithin(4.8);
  if (chasingClose === 0) return null;

  const hp = lib.numOf(state.bodyHealth, 100);
  const endurance = lib.numOf(state.endurance, 1);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const nearTotal = threats.standingWithin(5.5);

  if (lib.isCombatWeapon(weapon) && nearTotal <= 2 && hp >= 65 && endurance >= 0.35 && wounds.bleeding === 0) {
    return {
      reason: "tactics_clear",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 2, staminaFloor: 0.25 } },
      },
    };
  }

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  return {
    reason: "tactics_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 22 } },
    },
  };
}
