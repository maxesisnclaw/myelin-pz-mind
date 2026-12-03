export const SKILL_META = {
  name: "enter_and_clear",
  description:
    "Enter the nearest accessible building via door or unlocked window, immediately close exterior doors behind you to break zombie line of sight, optionally pull curtains, and clear up to clearUpTo indoor zombies when the weapon is enough for that many.",
  params: {
    closeDoor: "close open exterior doors after entering (default true)",
    closeCurtains: "pull open curtains after entering (default false)",
    clearUpTo: "fight at most this many indoor zombies if armed (default 2)",
  },
};

// 清怪判据按「数量 × 武器等级」分级，别再用一条绝对伤害线一刀切：
//   室内 <= 1 只 —— isViableWeapon 够用（锉刀 0.4/0.8、score≈0.55 也能上），空手只在没僵尸时放行；
//   室内 >= 2 只 —— 必须是 isCombatWeapon（优质武器，能放心打多只）。
// 之前一律用 isCombatWeapon，导致屋里只有 1 只僵尸、手里能打的工具也会直接 peel_retreat 放弃整栋楼。
// 门槛本体留在 lib/items.js，这里只决定「哪一档用哪条线」。
function canClearWith(weapon, indoorCount) {
  if (indoorCount <= 0) return true;
  if (indoorCount <= 1) {
    if (!weapon) return false;
    return lib.isViableWeapon(weapon);
  }
  return lib.isCombatWeapon(weapon);
}

export function* run(params, ctx) {
  const opts = params || {};
  const closeDoor = opts.closeDoor !== false;
  const closeCurtains = opts.closeCurtains === true;
  const clearUpTo = Math.max(0, Math.min(3, Math.round(lib.numOf(opts.clearUpTo, 2))));

  let raw = ctx.raw() || {};
  let pos = lib.playerPos(raw);
  let enteredVia = "已在室内";

  if (pos.isOutside) {
    const entries = lib.entryCandidates(raw);
    if (entries.length === 0) {
      return ctx.done("附近 5 格内没有可通行的门或窗，需先走到建筑墙边");
    }

    let entered = false;
    for (let i = 0; i < entries.length && i < 4; i += 1) {
      const entry = entries[i];
      if (entry.distance > 2.2) {
        yield ctx.call("nav_approach", { x: entry.x, y: entry.y, z: entry.z, run: false, threatGuard: true });
      }
      if (entry.type === "door") {
        if (entry.locked && !entry.open) {
          yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "unlock" });
        }
        if (!entry.open) {
          yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
        }
        yield ctx.call("nav_enter", { x: entry.x, y: entry.y, run: false, threatGuard: true });
      } else {
        if (!entry.open) {
          yield ctx.call("door_toggle", { objectKey: entry.objectKey, op: "open" });
        }
        yield ctx.call("climb_window", { objectKey: entry.objectKey });
        yield* lib.waitQuiet(ctx, 4);
      }

      raw = ctx.raw() || {};
      pos = lib.playerPos(raw);
      if (!pos.isOutside) {
        entered = true;
        enteredVia = entry.type === "door" ? "走门进屋" : "翻窗进屋";
        break;
      }
    }

    if (!entered) {
      return ctx.done("尝试了 " + Math.min(entries.length, 4) + " 处入口仍未能进屋（可能被锁或被堵）");
    }
    yield ctx.emit(enteredVia + "，检查室内安全", "act");
  }

  let closedDoors = 0;
  if (closeDoor) {
    const openDoors = lib.openExteriorDoors(ctx.raw());
    for (let i = 0; i < openDoors.length && i < 3; i += 1) {
      const res = yield ctx.call("door_toggle", { objectKey: openDoors[i].objectKey, op: "close" });
      if (res && res.ok) closedDoors += 1;
    }
  }

  let pulledCurtains = 0;
  if (closeCurtains) {
    const windows = lib.openCurtainWindows(ctx.raw());
    for (let i = 0; i < windows.length && i < 4; i += 1) {
      const res = yield ctx.call("door_toggle", { objectKey: windows[i].objectKey, op: "curtain_toggle" });
      if (res && res.ok) pulledCurtains += 1;
    }
  }

  raw = ctx.raw() || {};
  const threats = lib.activeThreats(raw);
  const indoorCount = threats.standingWithin(10);
  if (indoorCount > 0) {
    const weapon = lib.equippedMeleeWeapon(raw);
    const state = raw.state || {};
    const hp = lib.numOf(state.bodyHealth, 100);
    const endurance = lib.numOf(state.endurance, 1);
    const weaponLabel = weapon && weapon.name ? weapon.name : "空手";
    if (indoorCount <= clearUpTo && canClearWith(weapon, indoorCount) && hp >= 65 && endurance >= 0.35) {
      yield ctx.emit("室内 " + indoorCount + " 只僵尸，用 " + weaponLabel + " 清理", "warn");
      yield ctx.call("combat_stance", { stance: "clear_pocket", params: { maxEngaged: clearUpTo, staminaFloor: 0.25 } });
    } else {
      yield ctx.emit("室内有 " + indoorCount + " 只僵尸，先撤出", "warn");
      const esc = lib.pickEscapeDir(raw, null);
      yield ctx.call("combat_stance", { stance: "peel_retreat", params: { dir: esc, distance: 20 } });
      return ctx.done("屋内有 " + indoorCount + " 只僵尸，手上 " + weaponLabel + " 或状态不足以硬拼，已安全撤离");
    }
  }

  const finalPos = lib.playerPos(ctx.raw());
  return ctx.done(
    enteredVia + "成功，当前在 " + (finalPos.roomName || "室内") +
    "，关门 " + closedDoors + " 扇" + (closeCurtains ? "、拉窗帘 " + pulledCurtains + " 扇" : "") +
    "，室内" + (lib.isIndoorSafe(ctx.raw()) ? "隔墙安全" : "仍需留意动静")
  );
}
