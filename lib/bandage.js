// A real ISApplyBandage is a multi-second held animation (progress/maxTime = 0.1/120 in the logs).
// Two reflexes each issuing bandage every frame only restarts it: progress never advanced past 0.1
// and health fell 100 -> 69 with the wound still open. Every bandage dispatch in this repo now goes
// through one shared gate, so guard and tactics cannot fight each other or a running bandage:
//   1. if a Bandage action is already in currentActions / pendingActions, nobody touches it;
//   2. after one dispatch the gate stays shut for BANDAGE_COOLDOWN_TICKS snapshots (~8.5s), and much
//      longer after repeated unproductive attempts, until the wound is genuinely covered.
const TICK_MS = 250;
const MAX_TRACKED = 24;
const MAX_DELTA_TICKS = 60;

export const BANDAGE_COOLDOWN_TICKS = 34;
export const BANDAGE_COOLDOWN_TICKS_LONG = 68;
const FAILED_ATTEMPTS_BEFORE_BACKOFF = 2;

const gate = { ticks: 9999, attempts: 0, lastStamp: 0, lastFrame: -1 };

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

function actionBlob(entry) {
  if (typeof entry === "string") return entry;
  if (!entry || typeof entry !== "object") return "";
  const bits = [];
  for (const key of ["type", "action", "name", "className", "id", "idleAction", "anim"]) {
    const value = entry[key];
    if (typeof value === "string" && value !== "") bits.push(value);
  }
  return bits.join(" ");
}

// Is the game already wrapping a bandage right now? If so, hands off completely.
export function bandageActionRunning(raw) {
  const state = (raw && raw.state) || {};
  const control = (raw && raw.control) || {};
  const lists = [state.currentActions, control.pendingActions];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length && i < MAX_TRACKED; i += 1) {
      if (/bandage/i.test(actionBlob(list[i]))) return true;
    }
  }
  return false;
}

// Snapshots refresh at 4Hz; both reflexes read the same snapshot, so a repeated stamp must not
// count twice. Missing timestamps fall back to the bridge frame counter.
function advanceClock(raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (gate.lastStamp > 0 && stamp > gate.lastStamp) {
      const rawDelta = Math.round((stamp - gate.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(MAX_DELTA_TICKS, rawDelta > 0 ? rawDelta : 1));
      gate.ticks = Math.min(9999, gate.ticks + delta);
    }
    gate.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== gate.lastFrame) {
    gate.lastFrame = frame;
    gate.ticks = Math.min(9999, gate.ticks + 1);
  }
}

// Read-only view for reflexes: running / intentHeld must block, ready means "you may dispatch one".
export function bandageGate(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);

  const running = bandageActionRunning(safeRaw);
  // Freeze the cooldown while the animation plays: any dispatch now would restart it.
  if (running) gate.ticks = 0;

  const wounds = lib.woundSummary(safeRaw);
  if (!running && wounds.unbandaged === 0 && wounds.bleeding === 0) gate.attempts = 0;

  const intent = safeRaw.control && safeRaw.control.intent;
  const intentHeld = Boolean(
    intent && typeof intent === "object" && /bandage|first_?aid/i.test(String(intent.kind || ""))
  );

  const cooldown = gate.attempts >= FAILED_ATTEMPTS_BEFORE_BACKOFF
    ? BANDAGE_COOLDOWN_TICKS_LONG
    : BANDAGE_COOLDOWN_TICKS;

  return {
    running,
    intentHeld,
    attempts: gate.attempts,
    cooldown,
    sinceTicks: gate.ticks,
    ready: !running && !intentHeld && gate.ticks >= cooldown,
    wounds,
  };
}

// Call exactly once, right before yielding the bandage syscall.
export function markBandageSent(raw) {
  if (raw && typeof raw === "object" && stampOf(raw) > 0) gate.lastStamp = stampOf(raw);
  gate.ticks = 0;
  gate.attempts = Math.min(8, gate.attempts + 1);
}
