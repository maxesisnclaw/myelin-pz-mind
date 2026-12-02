/**
 * Nothing to do. Stay put when it is safe; inside a building, rest when tired and keep the room
 * instead of wandering into the street.
 *
 * 事故记录（必须记住）：左脚抓伤感染、健康掉到 54 的时候，我正在包扎，
 * 可这个反射在没意图的间隙里反复下发 door_toggle，把 ISApplyBandage 一次次顶掉，
 * recentActions 里全是 ISOpenCloseDoor cancelled / ISHandShutDoor cancelled。
 * 结论：反射不能只看 control.intent，还要看**身体手上有没有活**。
 *
 * 现在的规则：
 *   1) state.currentActions 非空 —— 有人在做事，一律不插手，也不重复下发。
 *   2) 同一扇门只尝试关一次：记下 objectKey，关过就再也不碰，避免每帧顶掉别的动作。
 *   3) 冷却用 raw.tick；mem 不保证持久，所以关键状态同时写进 mem 且容错。
 *   4) 只在真正安全（6 格内无僵尸）、没受伤、不极度疲劳时才动手。
 */

function nearestThreat(view) {
  const threats = (view && view.signals && view.signals.threats) || {};
  return typeof threats.nearest === "number" ? threats.nearest : Infinity;
}

function isIndoors(view) {
  const identity = (view && view.signals && view.signals.identity) || {};
  return identity.outside === false;
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

function isHurt(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.some((wound) => wound.bleeding === true || wound.scratched === true || wound.infected === true);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/** 身体手上有没有活（走路、包扎、撕衣服、关门都算）。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  if (status !== "" && status !== "idle") return true;
  return false;
}

function tickOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

const COOLDOWN_TICKS = 60;

function cooled(mem, key, now) {
  if (!mem) return true;
  const last = Number(mem[key]);
  if (!Number.isFinite(last)) {
    mem[key] = now;
    return true;
  }
  if (now - last < COOLDOWN_TICKS) return false;
  mem[key] = now;
  return true;
}

/** 最近的一扇还开着的门，且不是已经试过的。 */
function nearestFreshDoor(raw, mem) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  const tried = (mem && mem.idleDoorsTried) || {};
  let best = null;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.class !== "IsoDoor") continue;
    if (entry.open !== true) continue;
    const key = String(entry.objectKey);
    if (tried[key] === true) continue;
    const distance = Number(entry.distance);
    if (!Number.isFinite(distance) || distance > 6) continue;
    if (best === null || distance < Number(best.distance)) best = entry;
  }
  return best;
}

function rememberDoor(mem, key) {
  if (!mem) return;
  if (!mem.idleDoorsTried) mem.idleDoorsTried = {};
  mem.idleDoorsTried[String(key)] = true;
}

export function step(view, raw, mem) {
  const nearest = nearestThreat(view);

  if (nearest < 6) {
    return { action: null, reason: "stay_still_under_threat" };
  }

  if (isHurt(view)) {
    return { action: null, reason: "hurt_no_chores" };
  }

  const vitals = vitalsOf(view);
  const fatigue = Number(vitals.fatigue);
  if (Number.isFinite(fatigue) && fatigue >= 0.75) {
    return { action: null, reason: "rest_indoors" };
  }

  // 手上还有活，或者上层已经下了意图：一律让路，绝不重复下发。
  if (hasIntent(raw)) return { action: null, reason: "yield_to_intent" };
  if (busyDoing(raw)) return { action: null, reason: "yield_to_action" };

  const now = tickOf(raw);

  // 关一扇**没试过**的门，只关一次。
  const door = nearestFreshDoor(raw, mem);
  if (door && cooled(mem, "idle_secure", now)) {
    rememberDoor(mem, door.objectKey);
    return {
      action: { name: "door_toggle", params: { objectKey: door.objectKey, op: "close" } },
      reason: "idle_close_door"
    };
  }

  if (!isIndoors(view)) {
    return { action: null, reason: "hold_position" };
  }

  return { action: null, reason: "tidy_indoors" };
}
