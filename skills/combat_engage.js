export const SKILL_META = {
  name: "combat_engage",
  description:
    "Explicitly delegate to 60Hz Cerebellum combat stances: mode='clear' clears 1-2 isolated zombies with a real melee weapon; mode='peel' cleanly disengages and breaks line of sight.",
  params: {
    mode: "clear or peel (default clear)",
    maxCount: "maximum standing zombies allowed for clear mode (default 2)",
    dir: "optional preferred peel direction",
  },
};

export function* run(params, ctx) {
  const opts = params || {};
  const mode = String(opts.mode || "clear");
  const maxCount = Math.max(1, Math.min(3, Math.round(lib.numOf(opts.maxCount, 2))));

  const raw = ctx.raw() || {};
  const state = raw.state || {};
  const killsBefore = lib.numOf(state.zombieKills, 0);
  const threats = lib.activeThreats(raw);

  if (mode === "peel") {
    const dir = lib.pickEscapeDir(raw, typeof opts.dir === "string" ? opts.dir.toUpperCase() : null);
    yield ctx.emit("甩怪脱离（朝 " + dir + "）", "act");
    yield ctx.call("combat_stance", { stance: "peel_retreat", params: { dir, distance: 25 } });
    const after = lib.activeThreats(ctx.raw());
    return ctx.done("脱离结束，最近站立僵尸 " + (Number.isFinite(after.nearestStandingDist) ? Math.round(after.nearestStandingDist * 10) / 10 + "m" : "无"));
  }

  const near = threats.standingWithin(7.0);
  if (near === 0) return ctx.done("附近 7 米内没有需要清理的僵尸");

  const weapon = lib.equippedMeleeWeapon(raw);
  const hp = lib.numOf(state.bodyHealth, 100);
  const endurance = lib.numOf(state.endurance, 1);

  if (!lib.isCombatWeapon(weapon) || near > maxCount || hp < 60 || endurance < 0.30) {
    const esc = lib.pickEscapeDir(raw, null);
    yield ctx.emit("条件不利（" + near + "只/武器或状态不足），改为脱离", "warn");
    yield ctx.call("combat_stance", { stance: "peel_retreat", params: { dir: esc, distance: 25 } });
    return ctx.done("放弃硬拼并已脱离");
  }

  yield ctx.emit("用 " + weapon.name + " 清理 " + near + " 只僵尸", "act");
  yield ctx.call("combat_stance", { stance: "clear_pocket", params: { maxEngaged: maxCount, staminaFloor: 0.25 } });
  const afterState = (ctx.raw() && ctx.raw().state) || {};
  const killed = Math.max(0, lib.numOf(afterState.zombieKills, killsBefore) - killsBefore);
  return ctx.done("交战结束，击杀 +" + killed + "，剩余 7 米内 " + lib.activeThreats(ctx.raw()).standingWithin(7.0) + " 只");
}
