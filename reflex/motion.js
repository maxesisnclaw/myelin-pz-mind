export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (lib.isPlayerAsleep(safeRaw) || lib.isIndoorSafe(safeRaw)) return null;

  const threats = lib.activeThreats(safeRaw);
  if (threats.chasingWithin(7.0) === 0) return null;
  if (threats.nearestStandingDist <= 4.5) return null;

  const dir = lib.pickEscapeDir(safeRaw, null);
  return {
    reason: "motion_space",
    action: {
      name: "nav_head",
      params: { dir, dist: 12, run: false, threatGuard: true, bleedGuard: true },
    },
  };
}
