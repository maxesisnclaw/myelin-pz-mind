// Sustained combat stances are leases, not one-shot commands: dispatching the same stance again
// RESTARTS it. Generation 63 died from exactly that on the combat side. From the black box:
//   [-18.4s] guard INTERRUPT busy=combat_stance reason=guard_peel -> combat_stance peel_retreat SW
//   [-7.1s]  guard preempted a call -> combat_stance peel_retreat E
// Once 2+ zombies stood inside 3m the guard answered interrupt:true with a brand-new peel_retreat
// on every 250ms snapshot, so each one preempted the previous one and the 60Hz cerebellum never
// got a sustained run. The body stayed frozen on (1977,6171) for the last 18 seconds of its life
// while the pack around it grew from 4 to 9 and ate it. Health went 66% -> 1% standing still.
//
// Generation 64 then died of the OPPOSITE half of the same bug, so read this before touching it:
//   [-8.3s] [syscall] end(call) nav_head -> FAIL(nav_failed)
//   [-8.0s] .. [0.0s]  position frozen on (1967,6178) while nearest zombie closed 3.9m -> 0.4m
// The stance had already fuse-failed and control.intent was null — nothing was driving the body.
// But currentStance() fell back to reading control.combat.stance, which still held the STALE last
// stance name, so stanceGate answered same=true forever: guard said "hands off, let it run",
// tactics said "hands off, let it run", and motion said "someone is that close, not my business".
// Three reflexes each assumed another one owned the body, so nobody did, and the character stood
// still for 8 seconds while 5 zombies chewed it from 100% to 16% health and 7 bites.
//
// The fix is that a stance is only *live* while the body is actually leased to it:
//   1. control.intent must exist;
//   2. leaseRemainingMs (when reported) must still be positive;
//   3. its kind/stance must be combat-shaped at all.
// When no lease is live the body is UNOWNED, and any reflex may dispatch at once — no same-guard,
// no cooldown. The switch cooldown now only applies while another combat lease really is holding
// the body, because that is the only situation where two reflexes could oscillate.
// A navigation lease does NOT count as a combat lease: preempting a walk with a stance is harmless
// and must never be rate-limited, or a zombie that closes in during a walk gets 2.5 seconds free.
//
// Call stanceGate() before yielding combat_stance; call markStanceSent() right after.
const TICK_MS = 250;
const MAX_DELTA_TICKS = 60;

// Minimum snapshots between two *different* stances (~2.5s at 4Hz).
export const STANCE_SWITCH_MIN_TICKS = 10;

const COMBAT_KIND = /combat|stance|peel|clear|hold|fight/i;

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

// The raw lease object holding the body right now, or null when the body is unowned.
export function bodyIntent(raw) {
  const control = (raw && raw.control) || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") return intent;
  return null;
}

// Is the body leased to anything at all (navigation or combat)? Null intent => unowned.
export function bodyBusy(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const intent = bodyIntent(safeRaw);
  if (!intent) return false;
  const control = safeRaw.control || {};
  const lease = typeof control.leaseRemainingMs === "number" ? control.leaseRemainingMs : null;
  if (lease !== null && lease <= 0) return false;
  return true;
}

// Is a *combat stance* lease actually holding the body? This is the only thing that may block a
// new stance. A navigation lease does not: interrupting a walk with a peel is always allowed.
export function combatLive(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (!bodyBusy(safeRaw)) return false;
  const intent = bodyIntent(safeRaw) || {};
  if (String(intent.stance || "") !== "") return true;
  return COMBAT_KIND.test(String(intent.kind || ""));
}

// What stance is holding the body right now? Empty string = nothing sustained.
// Only a LIVE lease counts — a leftover name in control.combat must never look like an owner.
export function currentStance(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  if (!bodyBusy(safeRaw)) return "";
  const intent = bodyIntent(safeRaw) || {};
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (stance !== "") return stance;
  if (COMBAT_KIND.test(kind)) return kind;
  return "";
}

// desired: the stance you are about to ask for. same === true means "hands off, it is already running".
export function stanceGate(raw, desired) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);
  const live = combatLive(safeRaw);
  const current = live ? currentStance(safeRaw) : "";
  const want = String(desired || "");
  const same = live && current !== "" && want !== "" && current === want;
  // Unowned body: dispatch immediately, no cooldown. Live combat lease: honour the switch cooldown.
  const ready = !same && (!live || gate.ticks >= STANCE_SWITCH_MIN_TICKS);
  return {
    current,
    live,
    same,
    ready,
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

// -------------------------------------------------------------------------------------------
// Skill-side dispatch guard — the only door through which skills/*.js may reach combat_stance.
//
// Generation 65 was eaten by the skill layer bypassing this gate. skills/travel.js yielded
// combat_stance directly, so from control.events:
//   seq 11556 intent combat/peel_retreat ttl 12000ms
//   seq 11557 release preempted                      (+494ms)
//   seq 11558 intent combat/clear_pocket ttl 12000ms (+8ms)
// The peel was cut down 494ms into its 12s lease, the clear_pocket immediately fuse-failed on
// "only 1 zombie", bounced back to peel, and the whole travel leg was spent twitching on the same
// tile (control.combat.phaseName flipping peel/hold with swings/chops stuck at 0).
//
// Usage from a skill:
//     const sent = yield* lib.requestStance(ctx, raw, "peel_retreat", { dir, distance: 22 });
//     if (!sent) { /* gate said no — NOT an error, just carry on with the next step */ }
//
// It answers false *without dispatching* when
//   - the very same stance already holds the body (hands off, it is running),
//   - a different combat stance holds the body (guard/tactics own the live lease; the fast reflex
//     layer decides when to switch, skills only fill in when the body is free),
//   - anything dispatched a stance less than ~2.5s ago (shared clock, so guard/tactics see it too).
// It answers true only after a real dispatch, and marks the shared clock so the reflex layers
// inherit the same cooldown. reflex/guard.js and reflex/tactics.js are the only other dispatchers,
// and both already run stanceGate themselves.
function freshRaw(ctx, raw) {
  if (ctx && typeof ctx.raw === "function") {
    const snap = ctx.raw();
    if (snap && typeof snap === "object") return snap;
  }
  return raw && typeof raw === "object" ? raw : {};
}

export function* requestStance(ctx, raw, stance, params) {
  const want = String(stance || "");
  if (want === "") return false;
  const snap = freshRaw(ctx, raw);
  const verdict = stanceGate(snap, want);
  if (verdict.same) return false;
  if (verdict.live && verdict.current !== "") return false;
  if (!verdict.ready) return false;
  // Hard floor for the skill layer: never two dispatches inside one switch window, even when the
  // body happens to be unowned (guard's emergency path keeps its own immediate right to fire).
  if (verdict.sinceTicks < STANCE_SWITCH_MIN_TICKS) return false;

  markStanceSent(snap, want);
  const payload = params && typeof params === "object" ? params : {};
  const reply = yield ctx.call("combat_stance", { stance: want, params: payload });
  return Boolean(reply && reply.ok);
}

// True while a navigation lease is being executed; re-issuing nav_head on top of it only restarts it.
// A finished or failed move must NOT look like a running one, otherwise the walker never retries.
export function navRunning(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const move = (safeRaw.state && safeRaw.state.activeMove) || {};
  const status = String(move.status || "");
  if (/fail|done|finish|abort|idle|stop|cancel|end/i.test(status)) return false;
  if (/mov|walk|run|nav|start|progress/i.test(status)) return true;
  const intent = bodyIntent(safeRaw);
  if (intent) {
    const kind = String(intent.kind || "");
    if (/navigat|nav|head|goto|approach|move/i.test(kind)) return bodyBusy(safeRaw);
  }
  return false;
}
