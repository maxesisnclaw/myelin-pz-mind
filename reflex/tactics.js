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
// 敢不敢打，用 lib.isViableWeapon（厨房刀也过线），不是 isCombatWeapon（只留给优质武器）。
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

  // lib.metrics：血量 0..100（越高越好）、体力 0..100（越高越好）。阈值是百分数。
  const hp = lib.healthPct(safeRaw);
  const endurance = lib.endurancePct(safeRaw);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const nearTotal = threats.standingWithin(5.5);

  const canClearLone =
    lib.isViableWeapon(weapon) &&
    chasingClose === 1 &&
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
