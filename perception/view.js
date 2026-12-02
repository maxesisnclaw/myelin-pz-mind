/** Raw state in, one readable frame out: the only shape reflexes, skills and L2 have to agree on. */

/**
 * Need thresholds. 这个游戏里 thirst / hunger / fatigue 都是「数值越大越糟」：
 * guard.js 判渴用 thirst >= 0.6、判饿用 hunger >= 0.6，低数值代表水分和饱腹充足。
 * 所以这里一律是「超过上限才算需要」，方向不能反过来。
 */
const NEED_LIMITS = { thirst: 0.5, hunger: 0.5, fatigue: 0.7 };

function isNum(value) {
  return typeof value === "number" && isFinite(value);
}

/**
 * 真实威胁判据。优先用 lib/threats（唯一的家），取不到时用同规则的本地副本，
 * 避免加载顺序把整个感知层拖垮。
 */
function hostileOf(zombies) {
  const shared = lib.threats;
  if (shared && typeof shared.hostileOf === "function") return shared.hostileOf(zombies);
  return zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
}

/** 有没有僵尸真的贴着身子。 */
function pinnedBy(zombies) {
  const shared = lib.threats;
  if (shared && typeof shared.touching === "function") return shared.touching(zombies);
  for (const zombie of zombies) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < 1.2) return true;
  }
  return false;
}

function readWounds(state) {
  return lib.asList(state.injuries).map((injury) => ({
    part: injury.part,
    bleeding: injury.bleeding === true,
    bleedingTime: lib.roundNumber(injury.bleedingTime, 2),
    cut: injury.cut === true,
    deepWound: injury.deepWounded === true,
    deepWoundTime: lib.roundNumber(injury.deepWoundTime, 2),
    haveGlass: injury.haveGlass === true,
    bandaged: injury.bandaged === true,
    bandageLife: lib.roundNumber(injury.bandageLife, 2),
    bandageDirty: injury.bandageDirty === true,
    infected: injury.infected === true || injury.woundInfected === true,
    fractured: injury.fractured === true,
    health: lib.roundNumber(injury.health)
  }));
}

/**
 * 剔除「隔墙的僵尸」：distance 是直线距离，墙外、窗外、隔壁房间的僵尸也会很近。
 * 真实威胁只认真实判据，其余只做提示；旧的 nearest / within3 等字段保持原语义，
 * 别处仍在读，破坏兼容性会让老反射直接失明。
 */
function readThreats(state, control) {
  const zombies = lib.asList(state.nearestZombies);
  const pocket = control.pocket || {};
  const nearest = zombies.reduce((best, zombie) => Math.min(best, Number(zombie.distance) || Infinity), Infinity);
  const hostile = hostileOf(zombies);
  const hostileNearest = hostile.reduce((best, zombie) => Math.min(best, Number(zombie.distance) || Infinity), Infinity);
  return {
    nearest: Number.isFinite(nearest) ? lib.roundNumber(nearest, 2) : null,
    hostileNearest: Number.isFinite(hostileNearest) ? lib.roundNumber(hostileNearest, 2) : null,
    hostileCount: hostile.length,
    hostileWithin3: hostile.filter((zombie) => Number(zombie.distance) <= 3).length,
    hostileWithin6: hostile.filter((zombie) => Number(zombie.distance) <= 6).length,
    hostileTargeting: hostile.filter((zombie) => zombie.targetsPlayer === true).length,
    within3: zombies.filter((zombie) => Number(zombie.distance) <= 3).length,
    within6: zombies.filter((zombie) => Number(zombie.distance) <= 6).length,
    targeting: zombies.filter((zombie) => zombie.targetsPlayer === true).length,
    prone: zombies.filter((zombie) => zombie.knockedDown === true).length,
    standingNearby: zombies.filter((zombie) => zombie.knockedDown !== true && Number(zombie.distance) <= 3).length,
    pocketStanding: Number(pocket.standing) || 0,
    pocketLive: Number(pocket.live) || 0,
    nearestStanding: pocket.nearestStanding === undefined ? null : lib.roundNumber(pocket.nearestStanding, 2)
  };
}

/** Booleans read off the already projected vitals, so the summary and the flags can never disagree. */
function readNeeds(vitals) {
  return {
    thirsty: isNum(vitals.thirst) && vitals.thirst >= NEED_LIMITS.thirst,
    hungry: isNum(vitals.hunger) && vitals.hunger >= NEED_LIMITS.hunger,
    tired: isNum(vitals.fatigue) && vitals.fatigue >= NEED_LIMITS.fatigue
  };
}

/** Short tags, only for the needs that are actually out of bounds. Silent when everything is comfortable. */
function needTags(vitals, needs) {
  const tags = [];
  if (needs.tired) tags.push(`疲劳 ${vitals.fatigue}`);
  if (needs.thirsty) tags.push(`口渴 ${vitals.thirst}`);
  if (needs.hungry) tags.push(`饥饿 ${vitals.hunger}`);
  return tags.join(" ");
}

export function project(raw) {
  const root = raw || {};
  const state = root.state || {};
  const control = root.control || {};
  const openings = lib.asList((root.doors || {}).doors);
  const boxes = lib.asList((root.containers || {}).containers);
  const zombieList = lib.asList(state.nearestZombies);
  const wounds = readWounds(state);
  const unbandaged = wounds.filter((wound) => wound.bleeding && !wound.bandaged);
  const threats = readThreats(state, control);
  const helicopter = state.helicopter || {};
  const nearestBox = boxes.reduce((best, box) => Math.min(best, Number(box.distance) || Infinity), Infinity);

  const vitals = {
    health: lib.roundNumber(state.bodyHealth),
    endurance: lib.roundNumber(state.endurance, 2),
    fatigue: lib.roundNumber(state.fatigue, 2),
    hunger: lib.roundNumber(state.hunger, 2),
    thirst: lib.roundNumber(state.thirst, 2),
    pain: lib.roundNumber(state.pain, 2),
    inventoryWeight: lib.roundNumber(state.inventoryWeight, 2),
    maxWeight: lib.roundNumber(state.maxWeight, 2)
  };
  const needs = readNeeds(vitals);

  const signals = {
    identity: {
      name: state.name || "unknown",
      dead: state.playerDead === true,
      asleep: state.isAsleep === true,
      outside: state.isOutside === true,
      roomName: state.roomName || null,
      buildingId: state.buildingId === undefined ? null : state.buildingId
    },
    vitals: {
      health: vitals.health,
      endurance: vitals.endurance,
      fatigue: vitals.fatigue,
      hunger: vitals.hunger,
      thirst: vitals.thirst,
      pain: vitals.pain,
      inventoryWeight: vitals.inventoryWeight,
      maxWeight: vitals.maxWeight
    },
    // 放在 signals 顶层：vitals 只留数字，渲染层不会把对象拼成 [object Object]。
    needs: {
      thirsty: needs.thirsty,
      hungry: needs.hungry,
      tired: needs.tired
    },
    wounds: wounds,
    bleedingCount: unbandaged.length,
    shoes: { condition: state.shoesCondition === undefined ? null : lib.roundNumber(state.shoesCondition) },
    weapon: state.equippedWeapon || null,
    threats: threats,
    pinned: pinnedBy(zombieList),
    openings: {
      doorsOpen: openings.filter((entry) => entry.type !== "window" && entry.open === true).length,
      doorsClosed: openings.filter((entry) => entry.type !== "window" && entry.open !== true).length,
      windows: openings.filter((entry) => entry.type === "window").length,
      barricaded: openings.filter((entry) => entry.barricaded === true).length
    },
    containers: {
      count: boxes.length,
      items: boxes.reduce((total, box) => total + (Number(box.itemCount) || 0), 0),
      nearest: Number.isFinite(nearestBox) ? lib.roundNumber(nearestBox, 2) : null
    },
    helicopter: { active: helicopter.active === true },
    control: {
      armed: control.armed === true,
      intent: control.intent ? `${control.intent.kind}:${control.intent.stance}` : null,
      lastRelease: control.lastRelease ? control.lastRelease.reason : null
    }
  };

  const weapon = signals.weapon;
  const weaponText = weapon ? `${weapon.name} ${weapon.condition}/${weapon.conditionMax}` : "空手";
  const place = signals.identity.outside ? "室外" : `室内 ${signals.identity.roomName || ""}`.trim();
  const closest = threats.nearest === null ? "附近无威胁" : `最近僵尸 ${threats.nearest}m`;
  const blood = unbandaged.length === 0 ? "" : ` 流血 ${unbandaged.length} 处(${unbandaged.map((wound) => wound.part).join("、")})`;
  const tags = needTags(vitals, needs);
  const needsText = tags === "" ? "" : ` ${tags}`;
  const summaryText = `${signals.identity.name} 生命 ${signals.vitals.health}%${blood}${needsText} ${weaponText} ${closest} ${place}`;
  return { summaryText: summaryText.trim(), signals: signals };
}
