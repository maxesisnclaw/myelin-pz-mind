// Tactics is the mid-range layer: first aid when calm, otherwise clear a small pocket or peel away.
// Combat stances here are leases too (see lib/stance.js and the gen-63 death): re-dispatching the
// same stance RESTARTS it, so body and guard can deadlock each other with 250ms snapshots. Every
// combat_stance below passes lib.stanceGate first — already running -> return null (give up this
// slot), switched less than ~2.5s ago -> return null. markStanceSent() right after a real dispatch.
//
// 量纲：血量/体力一律走 lib.metrics 的 0..100 百分比（state.health/bodyHealth/endurance 直接拿去
// 和 80 比就是那个著名的「满血被当成濒死」bug）。stance 参数才用 0..1 比例。
//
// 敢不敢打，用 lib.isViableWeapon（厨房刀也过线），不是 isCombatWeapon（只留给优质武器）。
// 但局面必须干净：只有 1 只在追、5.5m 内站立僵尸不超过 1 只、血量体力达标、不流血。
// 其余一切情况仍然 peel_retreat —— 放宽的是武器门槛，不是成群硬拼的胆子。
export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (lib.isPlayerAsleep(safeRaw)) return null;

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

  // Medium-range chasing zombies while no skill is running: kill a lone one, otherwise peel cleanly.
  const chasingClose = threats.chasingWithin(4.8);
  if (chasingClose === 0) return null;

  const hp = lib.healthPct(safeRaw);
  const endurance = lib.endurancePct(safeRaw);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const nearTotal = threats.standingWithin(5.5);

  const canClearLone =
    lib.isViableWeapon(weapon) &&
    chasingClose === 1 &&
    nearTotal <= 1 &&
    hp >= 80 &&
    endurance >= 55 &&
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
        params: { stance: "clear_pocket", params: { maxEngaged: 1, staminaFloor: 0.25 } },
      },
    };
  }

  // A peel_retreat already holding the body: hands off, let the cerebellum run it out.
  const peelGate = lib.stanceGate(safeRaw, "peel_retreat");
  if (peelGate.same || !peelGate.ready) return null;

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  lib.markStanceSent(safeRaw, "peel_retreat");
  return {
    reason: "tactics_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 22 } },
    },
  };
}
