export const SKILL_META = {
  name: "combat_engage",
  description:
    "Execute the exact 60Hz Cerebellum combat stance requested by L2: mode='clear' runs clear_pocket; mode='peel' runs peel_retreat. Reports kill delta and remaining threats without overriding L2's tactical decision.",
  params: {
    mode: "'clear' or 'peel' (required)",
    maxEngaged: "max standing zombies for clear_pocket (default 2)",
    staminaFloor: "stamina floor for clear_pocket (default 0.25)",
    dir: "optional compass direction for peel_retreat",
    distance: "retreat distance in tiles for peel_retreat (default 18)",
  },
};

export function* run(params, ctx) {
  const opts = params || {};
  const mode = String(opts.mode || "clear").toLowerCase();
  const raw = ctx.raw() || {};
  const killsBefore = lib.numOf(raw.state && raw.state.zombieKills, 0);

  if (mode === "peel") {
    const dir = typeof opts.dir === "string" && opts.dir.trim() !== ""
      ? opts.dir.trim().toUpperCase()
      : lib.pickEscapeDir(raw, null);
    const distance = Math.max(8, Math.min(35, Math.round(lib.numOf(opts.distance, 18))));
    yield ctx.emit("绕开脱离（朝 " + dir + "）", "act");
    const res = yield ctx.call("combat_stance", { stance: "peel_retreat", params: { dir, distance } });
    const after = lib.activeThreats(ctx.raw() || {});
    const nearText = Number.isFinite(after.nearestStandingDist)
      ? Math.round(after.nearestStandingDist * 10) / 10 + "m"
      : "无";
    const status = res && res.ok ? "完成" : "中止(" + String((res && res.error) || "unknown") + ")";
    return ctx.done("peel_retreat " + status + "，残余站立威胁 " + after.standing.length + " 只（最近 " + nearText + "）");
  }

  const preThreats = lib.activeThreats(raw);
  const hasTarget = preThreats.list.some((z) => z.dist <= 9);
  if (!hasTarget) {
    return ctx.done("9m 内无可交战僵尸，未进入战斗姿态");
  }

  const maxEngaged = Math.max(1, Math.min(4, Math.round(lib.numOf(opts.maxEngaged, 2))));
  const staminaFloor = Math.max(0.1, Math.min(0.6, lib.numOf(opts.staminaFloor, 0.25)));
  const weapon = lib.equippedMeleeWeapon(raw);
  yield ctx.emit("迎战清理（" + (weapon ? weapon.name : "空手") + "）", "act");
  const res = yield ctx.call("combat_stance", {
    stance: "clear_pocket",
    params: { maxEngaged, staminaFloor },
  });

  const endRaw = ctx.raw() || {};
  const killsAfter = lib.numOf(endRaw.state && endRaw.state.zombieKills, killsBefore);
  const killed = Math.max(0, killsAfter - killsBefore);
  const after = lib.activeThreats(endRaw);
  const nearText = Number.isFinite(after.nearestStandingDist)
    ? Math.round(after.nearestStandingDist * 10) / 10 + "m"
    : "无";
  const reason = res && res.data && res.data.reason ? String(res.data.reason) : "";
  const status = res && res.ok ? (reason ? "完成(" + reason + ")" : "完成") : "中止(" + String((res && res.error) || "unknown") + ")";
  return ctx.done(
    "clear_pocket " + status + "：击杀 +" + killed + "，残余7m内 " + after.standingWithin(7) + " 只（最近 " + nearText + "）"
  );
}
