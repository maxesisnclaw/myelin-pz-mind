/**
 * Minimal safety reflex: only preempt on immediate contact (< 1.6m) or safe bleeding care.
 * Route planning, kiting into buildings, and exploration belong to L2 and skills.
 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  return lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((wound) => wound && wound.bleeding === true && wound.bandaged !== true);
}

function hasCleanDressing(raw) {
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  return items.some((item) => {
    const text = String((item && (item.fullType || item.name)) || "");
    return /Bandage|RippedSheets|Sterilized/i.test(text) && !/Dirty/i.test(text);
  });
}

export function step(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const busyActions = Array.isArray(raw && raw.state && raw.state.currentActions) && raw.state.currentActions.length > 0;

  if (nearest < 1.6) {
    const flee = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
    if (flee) return { interrupt: true, reason: "zombie_at_arm", action: flee };
  }

  if (!busyActions && hasBleeding(view) && nearest > 5 && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}
