function roundOne(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

function pct(value) {
  return Math.round(Math.max(0, Math.min(100, Number(value) || 0)));
}

function dayPhaseLabel(hour, fatiguePct) {
  if (hour >= 20 || hour < 6) return "深夜(宜在安全屋睡觉)";
  if (hour >= 18) return "傍晚(准备进安全屋过夜)";
  return fatiguePct >= 65 ? "高疲劳(找屋睡觉)" : "白天";
}

function containerHighlights(raw) {
  const list = Array.isArray(raw && raw.containers && raw.containers.containers) ? raw.containers.containers : [];
  const highlights = [];
  const lootCtx = lib.makeLootContext(raw);
  for (let i = 0; i < list.length && i < 12; i += 1) {
    const items = Array.isArray(list[i] && list[i].items) ? list[i].items : [];
    for (let j = 0; j < items.length && j < 20 && highlights.length < 5; j += 1) {
      const grade = lib.lootGrade(items[j], raw, lootCtx);
      if (grade !== null) highlights.push(grade.tier + ":" + String(items[j].name || items[j].fullType));
    }
  }
  return { count: list.length, highlights };
}

export function project(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const state = safeRaw.state && typeof safeRaw.state === "object" ? safeRaw.state : {};
  const pos = lib.playerPos(safeRaw);
  const vit = lib.vitalsPct(safeRaw);
  const hp = pct(vit.healthPct);
  const endurancePct = pct(vit.endurancePct);
  const fatiguePct = pct(vit.fatiguePct);
  const hungerPct = pct(vit.hungerPct);
  const thirstPct = pct(vit.thirstPct);
  const pain = pct(vit.painPct);
  const weight = roundOne(state.inventoryWeight);
  const maxWeight = roundOne(lib.numOf(state.maxWeight, 10));
  const wounds = lib.woundSummary(safeRaw);
  const cleanBandages = lib.countCleanBandages(safeRaw);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const bag = lib.currentBackBag(safeRaw);
  const threats = lib.activeThreats(safeRaw);
  const indoorSafe = lib.isIndoorSafe(safeRaw);
  const outdoorNear6 = lib.outdoorNearCount(safeRaw, 6);
  const ui = lib.uiInspect(safeRaw);
  const boxes = containerHighlights(safeRaw);
  const doors = lib.entryCandidates(safeRaw);
  const marks = Array.isArray(safeRaw.landmarks) ? safeRaw.landmarks.slice(0, 4) : [];
  const landmarks = marks.filter(Boolean).map((mk) => String(mk.name || mk.kind) + "(" + mk.direction + Math.round(Number(mk.distance) || 0) + "格)");

  const parts = [];
  const roomTag = pos.isOutside
    ? "室外"
    : "室内:" + (pos.roomName || "无名房") + (indoorSafe ? "(安全)" : "") +
      (pos.buildingRooms.length > 0 ? " 建筑房间[" + pos.buildingRooms.slice(0, 8).join(",") + "]" : "");
  parts.push(
    "位置(" + Math.round(pos.x) + "," + Math.round(pos.y) + ",z" + pos.z + ") " + roomTag +
    " | " + dayPhaseLabel(lib.clockHour(safeRaw), fatiguePct) + (lib.isPlayerAsleep(safeRaw) ? "[睡眠中]" : "")
  );

  const wepText = weapon
    ? weapon.name + "(" + roundOne(weapon.weapon.minDamage) + "-" + roundOne(weapon.weapon.maxDamage) + ",长" + roundOne(lib.meleeRangeOf(weapon)) + ")"
    : "空手";
  parts.push(
    "装备:" + wepText + " | " + (bag ? bag.name + "(容" + bag.capacity + ")" : "无背包") +
    " | 干净敷料" + cleanBandages + (lib.numOf(state.shoesCondition, 20) <= 0 ? " | 赤脚!" : "")
  );

  if (wounds.unbandaged > 0 || wounds.dirty > 0 || wounds.glass > 0 || wounds.bitten > 0) {
    parts.push(
      "伤情:未包" + wounds.unbandaged + " 流血" + wounds.bleeding + " 脏绷带" + wounds.dirty +
      (wounds.glass > 0 ? " 碎玻璃" + wounds.glass : "") + (wounds.bitten > 0 ? " 咬伤" + wounds.bitten : "")
    );
  }

  const outTag = !pos.isOutside ? " 门外6格" + outdoorNear6 + "只" : "";
  if (threats.list.length > 0) {
    parts.push(
      "威胁:" + threats.standing.length + "站立(最近" + roundOne(threats.nearestStandingDist) + "m,3.5m内" +
      threats.standingWithin(3.5) + "只)" + (threats.walledCount > 0 ? " 墙外" + threats.walledCount : "") + outTag
    );
  } else if (threats.walledCount > 0 || outdoorNear6 > 0) {
    parts.push("威胁:室内安全(墙外" + threats.walledCount + "只" + outTag + ")");
  } else {
    parts.push("威胁:无");
  }

  if (ui.paused || ui.blockingModal !== null) {
    parts.push("UI:" + (ui.paused ? "暂停中 " : "") + (ui.blockingModal ? "弹窗" + ui.blockingModal.windowId : ""));
  }

  const envBits = [];
  if (boxes.count > 0) envBits.push("容器" + boxes.count + (boxes.highlights.length > 0 ? "[" + boxes.highlights.join(",") + "]" : ""));
  if (doors.length > 0) envBits.push("可通门窗" + doors.length);
  if (landmarks.length > 0) envBits.push("地标:" + landmarks.join(" "));
  if (envBits.length > 0) parts.push(envBits.join(" | "));

  return {
    summaryText: parts.join("；"),
    signals: {
      vitals: {
        health: hp + "%",
        endurance: roundOne(endurancePct / 100),
        fatigue: roundOne(fatiguePct / 100),
        hunger: roundOne(hungerPct / 100),
        thirst: roundOne(thirstPct / 100),
        pain,
        inventoryWeight: weight + "/" + maxWeight,
      },
      hp, endurancePct, fatiguePct, hungerPct, thirstPct, cleanBandages,
      unbandagedWounds: wounds.unbandaged,
      bleedingWounds: wounds.bleeding,
      hasWeapon: lib.isCombatWeapon(weapon),
      hasBag: bag !== null,
      indoorSafe,
      buildingRooms: pos.buildingRooms,
      outdoorNear6,
      nearestThreatDist: Number.isFinite(threats.nearestStandingDist) ? roundOne(threats.nearestStandingDist) : 999,
      threatsNear35: threats.standingWithin(3.5),
      asleep: lib.isPlayerAsleep(safeRaw),
    },
  };
}
