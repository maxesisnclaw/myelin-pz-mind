/**
 * Nothing to do. Stay put when it is safe; inside a building, rest when tired and keep the room
 * instead of wandering into the street.
 *
 * 修过的现象：「有一会儿没做事了」—— 以前 safe 且没事时这里直接返回 null，身体就真站着不动。
 * 但第一版改法有个错：反射动作必须是原子 syscall，我写了 run_skill（那是 L2 的工具名），
 * 结果 skills 一次都没被启动，control.events 里连一条启动记录都没有。
 *
 * 现在只用原子动作，闲下来按优先级自己动手：
 *   1) 6 格内有开着的门 —— 自己走过去关上（不依赖任何技能）
 *   2) 附近有没翻过的箱子 —— 走过去，伸手可及，让 L2 决定拿什么
 *   3) 都没有 —— 待在屋里守住这个角落
 * 冷却用 raw.tick 计；有正经意图在跑时完全不插手。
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
  return wounds.some((wound) => wound.bleeding === true);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

function tickOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

const COOLDOWN_TICKS = 40;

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

/** 最近的一扇还开着的门（只要真正的门，不要窗）。 */
function nearestOpenDoor(raw) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  let best = null;
  for (const entry of list) {
    if (!entry) continue;
    if (entry.class !== "IsoDoor") continue;
    if (entry.open !== true) continue;
    const distance = Number(entry.distance);
    if (!Number.isFinite(distance) || distance > 6) continue;
    if (best === null || distance < Number(best.distance)) best = entry;
  }
  return best;
}

/** 附近还有没翻过的箱子（有东西、够得着）。 */
function unfouledBox(raw) {
  const boxes = lib.asList((raw || {}).containers && raw.containers.containers);
  let best = null;
  for (const box of boxes) {
    if (Number(box.itemCount) <= 0) continue;
    const distance = Number(box.distance);
    if (!Number.isFinite(distance) || distance > 6) continue;
    if (best === null || distance < Number(best.distance)) best = box;
  }
  return best;
}

export function step(view, raw, mem) {
  const nearest = nearestThreat(view);

  if (nearest < 6) {
    return { action: null, reason: "stay_still_under_threat" };
  }

  if (isHurt(view)) {
    return { action: null, reason: "rest_and_watch_the_wound" };
  }

  const vitals = vitalsOf(view);
  const fatigue = Number(vitals.fatigue);
  if (Number.isFinite(fatigue) && fatigue >= 0.75) {
    return { action: null, reason: "rest_indoors" };
  }

  if (hasIntent(raw)) return { action: null, reason: "yield_to_intent" };

  const now = tickOf(raw);

  // 1) 先把开着门关上 —— 风险最低、收益最直接。
  const door = nearestOpenDoor(raw);
  if (door && cooled(mem, "idle_secure", now)) {
    return {
      action: { name: "door_toggle", params: { objectKey: door.objectKey, op: "close" } },
      reason: "idle_close_door"
    };
  }

  // 2) 附近有没翻过的箱子：走近它，把内容物交给上层判断。
  const box = unfouledBox(raw);
  if (box && cooled(mem, "idle_scout", now)) {
    return {
      action: {
        name: "nav_approach",
        params: { x: Number(box.x), y: Number(box.y), z: Number(box.z), standoff: 1 }
      },
      reason: "idle_scout_container"
    };
  }

  if (!isIndoors(view)) {
    return { action: null, reason: "hold_position" };
  }

  return { action: null, reason: "tidy_indoors" };
}
