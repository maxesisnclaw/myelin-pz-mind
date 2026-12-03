// Sustained combat stances are leases, not one-shot commands: dispatching the same stance again
// RESTARTS it. Generation 63 died from exactly that on the combat side. From the black box:
//   [-18.4s] guard INTERRUPT busy=combat_stance reason=guard_peel -> combat_stance peel_retreat SW
//   [-7.1s]  guard preempted a call -> combat_stance peel_retreat E
// Once 2+ zombies stood inside 3m the guard answered interrupt:true with a brand-new peel_retreat
// on every 250ms snapshot, so each one preempted the previous one and the 60Hz cerebellum never
// got a sustained run. The body stayed frozen on (1977,6171) for the last 18 seconds of its life
// while the pack around it grew from 4 to 9 and ate it. Health went 66% -> 1% standing still.
//
// Same disease as the gen-63 bandage loop (see lib/bandage.js). Rules encoded here:
//   1. a stance that is already in control.intent is never re-dispatched;
//   2. switching to a DIFFERENT stance is rate-limited, so guard and tactics cannot oscillate;
//   3. when nothing is held, dispatch is free.
// Call stanceGate() before yielding combat_stance; call markStanceSent() right after.
const TICK_MS = 250;
const MAX_DELTA_TICKS = 60;

// Minimum snapshots between two *different* stances (~2.5s at 4Hz).
export const STANCE_SWITCH_MIN_TICKS = 10;

const gate = { ticks: 9999, lastStamp: 0, lastFrame: -1, sent: "" };

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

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

// What stance is holding the body right now? Empty string = nothing sustained.
export function currentStance(raw) {
  const control = (raw && raw.control) || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const kind = String(intent.kind || "");
    const stance = String(intent.stance || "");
    if (stance !== "") return stance;
    if (/combat|stance|peel|clear|hold|fight/i.test(kind)) return kind;
  }
  const combat = control.combat;
  if (combat && typeof combat === "object" && typeof combat.stance === "string" && combat.stance !== "") {
    return combat.stance;
  }
  return "";
}

// desired: the stance you are about to ask for. same === true means "hands off, it is already running".
export function stanceGate(raw, desired) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);
  const current = currentStance(safeRaw);
  const want = String(desired || "");
  const same = current !== "" && want !== "" && current === want;
  return {
    current,
    same,
    ready: !same && gate.ticks >= STANCE_SWITCH_MIN_TICKS,
    sinceTicks: gate.ticks,
    lastSent: gate.sent,
  };
}

export function markStanceSent(raw, stance) {
  gate.ticks = 0;
  gate.sent = String(stance || "");
  const stamp = stampOf(raw);
  if (stamp > 0) gate.lastStamp = stamp;
}

// True while a navigation lease is being executed; re-issuing nav_head on top of it only restarts it.
export function navRunning(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const move = (safeRaw.state && safeRaw.state.activeMove) || {};
  const status = String(move.status || "");
  if (/mov|walk|run|nav|start/i.test(status)) return true;
  const intent = (safeRaw.control && safeRaw.control.intent) || null;
  if (intent && typeof intent === "object") {
    const kind = String(intent.kind || "");
    if (/navigat|nav|head|goto|approach|move/i.test(kind)) return true;
  }
  return false;
}
