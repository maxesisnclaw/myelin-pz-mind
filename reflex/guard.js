// Guard is the last line of defence, not a skill: it must never fight the front seat for the wheel.
// A real bandage takes roughly 6 seconds of held animation. Re-issuing it every 0.75s only
// restarts ISApplyBandage forever, so the wound never closes and the character bleeds out.
const TICK_MS = 250;
const BANDAGE_COOLDOWN_TICKS = 24;
const BANDAGE_COOLDOWN_TICKS_LONG = 48;
const FAILED_ATTEMPTS_BEFORE_BACKOFF = 3;

const bleedGate = { lastAt: 0, ticks: 999, attempts: 0 };

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 0) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

function actionBlob(entry) {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return "";
  const bits = [];
  for (const key of ["action", "name", "type", "className", "id", "idleAction", "anim"]) {
    const value = entry[key];
    if (typeof value === "string" && value !== "") bits.push(value);
  }
  return bits.join(" ");
}

// Is the game already wrapping a bandage right now? If so, hands off completely.
function bandageActionRunning(raw) {
  const state = (raw && raw.state) || {};
  const control = (raw && raw.control) || {};
  const lists = [state.currentActions, control.pendingActions];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length && i < 24; i += 1) {
      if (/bandage/i.test(actionBlob(list[i]))) return true;
    }
  }
  return false;
}

function anyWoundCovered(raw) {
  const injuries = raw && raw.state && raw.state.injuries;
  if (!Array.isArray(injuries)) return false;
  for (const item of injuries) {
    if (item && typeof item === "object" && item.bandaged === true) return true;
  }
  return false;
}

// Only fires for a wound that is still open: bandaged===false on that very part.
function hasUncoveredBleeding(raw, wounds) {
  const injuries = raw && raw.state && raw.state.injuries;
  if (!Array.isArray(injuries) || injuries.length === 0) return wounds.bleeding > 0;
  for (const item of injuries) {
    if (!item || typeof item !== "object") continue;
    const bleeding = item.bleeding === true || lib.numOf(item.bleedingTime, 0) > 0;
    if (bleeding && item.bandaged !== true) return true;
  }
  return false;
}

function ticksSinceSend(nowStamp) {
  if (bleedGate.lastAt > 0 && nowStamp > 0) {
    const delta = Math.round((nowStamp - bleedGate.lastAt) / TICK_MS);
    return Math.max(0, delta);
  }
  return bleedGate.ticks;
}

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};

  // 1. Blocking modals / unexpected pause freeze the whole simulation: interrupt and clear at once.
  const uiCmd = lib.uiGuardAction(safeRaw);
  if (uiCmd !== null) {
    return { interrupt: true, reason: uiCmd.reason, action: uiCmd.action };
  }

  // 2. Never wake up a sleeping character unless a reachable zombie enters the room.
  const threats = lib.activeThreats(safeRaw);
  if (lib.isPlayerAsleep(safeRaw)) {
    if (threats.nearestStandingDist > 4.0) return { interrupt: false };
  }

  const state = safeRaw.state || {};
  const hp = lib.numOf(state.bodyHealth, 100);
  const endurance = lib.numOf(state.endurance, 1);
  const wounds = lib.woundSummary(safeRaw);

  // 3. Bleeding: one bandage per ~6s at most, and never while one is already running.
  const nowStamp = stampOf(safeRaw);
  if (bleedGate.ticks < 999) bleedGate.ticks += 1;
  if (anyWoundCovered(safeRaw)) bleedGate.attempts = 0;

  const bandageBusy = bandageActionRunning(safeRaw);
  if (bandageBusy) {
    // Start the cooldown from the moment the action is actually seen in flight.
    bleedGate.lastAt = nowStamp > 0 ? nowStamp : bleedGate.lastAt;
    bleedGate.ticks = 0;
    bleedGate.attempts = 0;
  }

  const sinceSend = ticksSinceSend(nowStamp);
  const cooldown = bleedGate.attempts >= FAILED_ATTEMPTS_BEFORE_BACKOFF
    ? BANDAGE_COOLDOWN_TICKS_LONG
    : BANDAGE_COOLDOWN_TICKS;
  const canBandageNow =
    !bandageBusy &&
    hasUncoveredBleeding(safeRaw, wounds) &&
    lib.countCleanBandages(safeRaw) > 0 &&
    threats.nearestStandingDist > 1.8 &&
    sinceSend >= cooldown;

  if (canBandageNow) {
    bleedGate.lastAt = nowStamp > 0 ? nowStamp : bleedGate.lastAt;
    bleedGate.ticks = 0;
    bleedGate.attempts = Math.min(8, bleedGate.attempts + 1);
    return {
      interrupt: true,
      reason: "guard_bleed",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  // 4. Indoors with every zombie walled off is genuinely safe: never pull the player back outside.
  if (lib.isIndoorSafe(safeRaw)) {
    return { interrupt: false };
  }

  // 5. Immediate close-quarters danger: let 60Hz NavGuard handle 2.8-4.5m; hard-preempt inside 2.2m or pack <= 3.0m.
  const nearDist = threats.nearestStandingDist;
  const packNear = threats.standingWithin(3.0);
  if (nearDist > 2.2 && packNear < 2) {
    return { interrupt: false };
  }

  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const canFight = lib.isCombatWeapon(weapon) && packNear === 1 && hp >= 60 && endurance >= 0.30 && wounds.bleeding === 0;

  if (canFight) {
    return {
      interrupt: true,
      reason: "guard_fight",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 2, staminaFloor: 0.25 } },
      },
    };
  }

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  return {
    interrupt: true,
    reason: "guard_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 25 } },
    },
  };
}
