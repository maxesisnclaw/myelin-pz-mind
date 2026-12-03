export const SKILL_META = {
  name: "combat_engage",
  description:
    "Explicitly delegate to 60Hz Cerebellum combat stances: mode='clear' clears 1-2 isolated zombies with a real " +
    "melee weapon; mode='peel' cleanly disengages and breaks line of sight. All stances are requested through " +
    "lib.requestStance, the skill-side gate: if it answers false the round simply counts as 'no opening this " +
    "time' — never re-dispatched on top of a stance that is already holding the body.",
  params: {
    mode: "clear or peel (default clear)",
    maxCount: "maximum standing zombies allowed for clear mode (default 2)",
    dir: "optional preferred peel direction",
  },
};

// 技能层唯一的下发口是 lib.requestStance（见 lib/stance.js 的 requestStance 注释）：
// 同一姿态已经在跑、别人的战斗姿态握着身体、或距上次切换不足 ~2.5s，它都返回 false 且不下发。
// 这里把 false 当「本轮没机会」，绝不重复下发去顶掉正在跑的租约（第 65 代抽搐就是这么来的）。
function* noOpeningNote(ctx, cur) {
  yield ctx.emit(cur !== "" ? "已有 " + cur + " 在跑，本轮不抢方向盘" : "姿态闸门未放行，本轮先不动手", "act");
}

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
    const sent = yield* lib.requestStance(ctx, raw, "peel_retreat", { dir, distance: 25 });
    if (!sent) {
      yield* noOpeningNote(ctx, lib.currentStance(ctx.raw() || {}));
      // 已经有人握着身体在撤：给它一点时间真的跑起来，再报现状。
      if (lib.combatLive(ctx.raw() || {})) yield* lib.waitQuiet(ctx, 4);
      const stuck = lib.activeThreats(ctx.raw()).nearestStandingDist;
      return ctx.done(
        "这一轮没拿到脱离节奏（姿态闸门未放行），最近站立僵尸 " +
          (Number.isFinite(stuck) ? Math.round(stuck * 10) / 10 + "m" : "无")
      );
    }
    yield ctx.emit("甩怪脱离（朝 " + dir + "）", "act");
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
    const sent = yield* lib.requestStance(ctx, raw, "peel_retreat", { dir: esc, distance: 25 });
    if (!sent) {
      yield* noOpeningNote(ctx, lib.currentStance(ctx.raw() || {}));
      if (lib.combatLive(ctx.raw() || {})) yield* lib.waitQuiet(ctx, 4);
      return ctx.done("条件不利（" + near + "只/武器或状态不足），但姿态闸门未放行，这一轮先不硬拼");
    }
    yield ctx.emit("条件不利（" + near + "只/武器或状态不足），改为脱离", "warn");
    return ctx.done("放弃硬拼并已脱离");
  }

  const sent = yield* lib.requestStance(ctx, raw, "clear_pocket", { maxEngaged: maxCount, staminaFloor: 0.25 });
  if (!sent) {
    yield* noOpeningNote(ctx, lib.currentStance(ctx.raw() || {}));
    if (!lib.combatLive(ctx.raw() || {})) {
      return ctx.done("这一轮没拿到近战节奏（距上次切换太近），先按兵不动");
    }
    // 别的层（guard/tactics）已经握着身体打这一轮：不抢方向盘，等它跑一会儿再看战果。
    yield* lib.waitQuiet(ctx, 6);
    const liveState = (ctx.raw() && ctx.raw().state) || {};
    const killedLive = Math.max(0, lib.numOf(liveState.zombieKills, killsBefore) - killsBefore);
    return ctx.done("交给正在跑的清怪姿态，击杀 +" + killedLive + "，剩余 7 米内 " + lib.activeThreats(ctx.raw()).standingWithin(7.0) + " 只");
  }

  yield ctx.emit("用 " + weapon.name + " 清理 " + near + " 只僵尸", "act");
  const afterState = (ctx.raw() && ctx.raw().state) || {};
  const killed = Math.max(0, lib.numOf(afterState.zombieKills, killsBefore) - killsBefore);
  return ctx.done("交战结束，击杀 +" + killed + "，剩余 7 米内 " + lib.activeThreats(ctx.raw()).standingWithin(7.0) + " 只");
}
