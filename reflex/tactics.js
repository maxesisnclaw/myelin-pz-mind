/**
 * Minimal close-range combat reflex. Yields whenever an active intent is already running.
 */
function activeIntent(raw) {
  return raw && raw.control && raw.control.intent ? raw.control.intent : null;
}

function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  return lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
}

function standingClose(view) {
  const threats = (view && view.signals && view.signals.threats) || {};
  const count = Number(threats.hostileWithin3);
  return Number.isFinite(count) ? count : Number(threats.standingNearby) || 0;
}

function healthOf(view, raw) {
  const rawHealth = Number(raw && raw.state && raw.state.bodyHealth);
  if (Number.isFinite(rawHealth)) return rawHealth;
  const v = Number(view && view.signals && view.signals.vitals && view.signals.vitals.health);
  return Number.isFinite(v) ? v : 100;
}

function hasMeleeWeapon(view) {
  const weapon = view && view.signals && view.signals.weapon;
  if (!weapon || typeof weapon !== "object" || weapon.ranged === true) return false;
  const dmg = Number(weapon.maxDamage);
  const cond = Number(weapon.condition);
  return Number.isFinite(dmg) && dmg >= 0.45 && (!Number.isFinite(cond) || cond > 0);
}

export function step(view, raw, mem) {
  if (activeIntent(raw)) return { action: null, reason: "yield_to_intent" };

  const nearest = nearestHostile(view, raw);
  if (nearest > 3.5) return { action: null, reason: "no_close_threat" };

  if (hasMeleeWeapon(view) && healthOf(view, raw) > 65 && nearest <= 2.4 && standingClose(view) <= 2) {
    return {
      action: { name: "combat_stance", params: { stance: "clear_pocket" } },
      reason: "clear_small_pocket",
    };
  }

  const stepAway = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
  if (stepAway) return { action: stepAway, reason: "quiet_step_away" };
  return { action: null, reason: "hold" };
}
