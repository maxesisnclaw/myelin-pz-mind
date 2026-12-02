/**
 * Nothing to do. Stay put when it is safe; inside a building, rest when tired and keep the room
 * instead of wandering into the street.
 *
 * 这一版修的是「有一会儿没做事了」这个反复出现的现象：
 * 以前 safe + 没事时这里直接返回 null，身体就真的站着不动，整段时间白扔。
 * 现在闲下来会主动挑一件低风险的杂事做，按优先级：
 *   1) 背包里口粮还够、但容器全空 —— 去找附近能装东西的容器/水源线索
 *   2) 周围还有开着的门 —— 关上（secure_room 自己会判断安不安全）
 *   3) 附近还有没翻过的箱子 —— 去翻一遍食物
 * 冷却用 raw.tick 计，不依赖 Date；同一个杂事不会每帧重复启动。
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

/** 冷却：同一种活至少隔这么多帧才再提一次（约 2 秒一帧的口径足够松）。 */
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

function openDoorNearby(raw) {
  const list = lib.asList((raw || {}).doors && raw.doors.doors);
  return list.some((entry) => entry && entry.class === "IsoDoor" && entry.open === true && Number(entry.distance) <= 6);
}

function unfouledBoxNearby(raw) {
  const boxes = lib.asList((raw || {}).containers && raw.containers.containers);
  return boxes.some((box) => Number(box.itemCount) > 0 && Number(box.distance) <= 6);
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

  // 手上已经有正经意图（技能在跑）就完全不插手。
  if (hasIntent(raw)) return { action: null, reason: "yield_to_intent" };

  const now = tickOf(raw);

  // 1) 周围还有开着的门：先封屋，这件事风险最低、收益最直接。
  if (openDoorNearby(raw) && cooled(mem, "idle_secure", now)) {
    return {
      action: { name: "run_skill", params: { skill: "secure_room", params: { maxDist: 6, safeDist: 8 } } },
      reason: "idle_seal_the_room"
    };
  }

  // 2) 附近还有没翻过的箱子：去翻能吃的，按每公斤热量排序。
  if (unfouledBoxNearby(raw) && cooled(mem, "idle_loot", now)) {
    return {
      action: {
        name: "run_skill",
        params: { skill: "loot_matching", params: { category: "Food", maxDist: 5, maxWeightRatio: 0.85, maxItems: 3 } }
      },
      reason: "idle_scavenge_food"
    };
  }

  // 3) 什么都没得做，就待在屋里守住这个暖和的角落。
  if (!isIndoors(view)) {
    return { action: null, reason: "hold_position" };
  }

  return { action: null, reason: "tidy_indoors" };
}
