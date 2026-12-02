/**
 * Coroutine skill: seal the room you are standing in.
 *
 * 现场观察：南面那扇门在开局时是敞开的，僵尸从 23 米一路靠近到 18 米，
 * 而身体只是站在洗衣机堆里「等」。敞开的门等于给它们留了一条直达路线。
 *
 * 这个技能把附近还开着的门一扇扇关掉，并且只在四周足够安静时动手：
 * 有僵尸贴近时关门纯粹是给自己加一个「被堵在门口」的风险。
 * 每关一扇都回读真实状态核对，桥接受了不等于门真的合上了。
 */

export const SKILL_META = {
  name: "secure_room",
  description: "Close the doors left open around you, one at a time, but only while the area is quiet.",
  params: {
    maxDist: "only touch doors within this many tiles (default 6)",
    safeDist: "bail out if any zombie is closer than this (default 8)",
    maxDoors: "close at most this many doors (default 4)"
  }
};

function zombiesNear(raw) {
  const state = (raw || {}).state || {};
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  let nearest = Infinity;
  for (const zombie of list) {
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

function openDoors(raw, maxDist) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  return list
    .filter((entry) => entry && (entry.type === "door" || entry.class === "IsoDoor"))
    .filter((entry) => entry.open === true)
    .filter((entry) => Number(entry.distance) <= maxDist)
    .sort((a, b) => Number(a.distance) - Number(b.distance));
}

/** 回读真实状态：这扇门现在还开着吗？ */
function stillOpen(raw, objectKey) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  for (const entry of list) {
    if (String(entry.objectKey) === String(objectKey)) return entry.open === true;
  }
  return false;
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = Number(options.maxDist) || 6;
  const safeDist = Number(options.safeDist) || 8;
  const maxDoors = Number(options.maxDoors) || 4;

  const first = ctx.raw() || {};
  const nearest = zombiesNear(first);
  if (nearest < safeDist) {
    return ctx.done("附近 " + nearest.toFixed(1) + "m 有僵尸，先不关门");
  }

  let targets = openDoors(first, maxDist);
  if (targets.length === 0) return ctx.done("附近没有敞开的门");

  let closed = 0;
  let failed = 0;

  for (const door of targets) {
    if (closed >= maxDoors) break;

    const before = ctx.raw() || {};
    if (zombiesNear(before) < safeDist) {
      yield ctx.emit("有东西靠近了，收手", "warn");
      break;
    }

    if (stillOpen(before, door.objectKey) !== true) continue;

    const approach = yield ctx.call("nav_approach", {
      x: Number(door.x),
      y: Number(door.y),
      z: Number(door.z)
    });
    if (!approach || approach.ok !== true) {
      failed += 1;
      if (failed >= 2) break;
      continue;
    }

    const result = yield ctx.call("door_toggle", { objectKey: door.objectKey, op: "close" });
    if (!result || result.ok !== true) {
      failed += 1;
      if (failed >= 2) break;
      continue;
    }

    const after = ctx.raw() || {};
    if (stillOpen(after, door.objectKey) === true) {
      failed += 1;
      if (failed >= 2) break;
      continue;
    }

    closed += 1;
    failed = 0;
    yield ctx.emit("关上一扇门", "act");
  }

  if (closed === 0) return ctx.done("没能关上门");
  return ctx.done("关上 " + closed + " 扇门，这间屋子暂时封好了");
}
