/**
 * Minimal motion reflex: never fight an active intent; only step aside quietly when a threat closes in.
 */
export function step(view, raw, mem) {
  if (raw && raw.control && raw.control.intent) return { action: null, reason: "yield_to_intent" };
  const nearest = lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
  if (nearest < 3) {
    const dir = lib.flee && typeof lib.flee.direction === "function" ? lib.flee.direction(raw) : "N";
    return {
      action: { name: "nav_head", params: { dir, dist: 4, run: false, threatGuard: false, bleedGuard: false } },
      reason: "quiet_step_aside",
    };
  }
  return { action: null, reason: "path_clear" };
}
