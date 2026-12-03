/**
 * Minimal idle reflex: stay still and let L2 drive long-term plans and skills.
 */
export function step(view, raw, mem) {
  return { action: null, reason: "await_l2" };
}
