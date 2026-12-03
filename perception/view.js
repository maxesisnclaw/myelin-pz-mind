function roundOne(value) {
  return Math.round((Number(value) || 0) * 10) / 10;
}

function pct(value) {
  return Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100);
}

function dayPhaseLabel(hour, fatigue) {
  if (hour >= 20 || hour < 6) return "深夜(宜在安全屋睡觉)";
  if (hour >= 18) return "傍晚(准备进安全屋过夜)";
  if (fatigue >= 0.65) return "高疲劳(找屋睡觉)";
  return "白天";
}

function containerHighlights(raw) {
  const list = Array.isArray(raw && raw.containers && raw.containers.containers) ? raw.containers.containers : [];
  const highlights = [];
  const lootCtx = lib.makeLootContext(raw);
  for (let i = 0; i < list.length && i < 12; i += 1) {
    const box = list[i];
    const items = Array.isArray(box && box.items) ? box.items : [];
    for (let j = 0; j < items.length && j < 20; j += 1) {
      const grade = lib.lootGrade(items[j], raw, lootCtx);
      if (grade !== null && highlights.length < 5) {
        highlights.push(grade.tier + ":" + String(items[j].name || items[j].fullType));
      }
    }
  }
  return { count: list.length, highlights };
}

function landmarkBrief(raw) {
  const marks = Array.isArray(raw && raw.landmarks) ? raw.landmarks : [];
  const top = [];
  for (let i = 0; i < marks.length && i < 4; i += 1) {
    const mk = marks[i];
    if (!mk) continue;
    top.push(String(mk.name || mk.kind) + "(" + mk.direction + Math.round(Number(mk.distance) || 0) + "格)");
  }
  return top;
}

export function project(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const state = safeRaw.state && typeof safeRaw.state === "object" ? safeRaw.state : {};
  const pos = lib.playerPos(safeRaw);
  const hour = lib.clockHour(safeRaw);
  const hp = Math.round(lib.numOf(state.bodyHealth, 100));
  const endurance = lib.numOf(state.endurance, 1);
  const fatigue = lib.numOf(state.fatigue, 0);
  const hunger = lib.numOf(state.hunger, 0);
  const thirst = lib.numOf(state.thirst, 0);
  const pain = Math.round(lib.numOf(state.pain, 0));
  const weight = roundOne(state.inventoryWeight);
  const maxWeight = roundOne(lib.numOf(state.maxWeight, 10));
  const shoes = lib.numOf(state.shoesCondition, 20);

  const wounds = lib.woundSummary(safeRaw);
  const cleanBandages = lib.countCleanBandages(safeRaw);
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const bag = lib.currentBackBag(safeRaw);
  const threats = lib.activeThreats(safeRaw);
  const indoorSafe = lib.isIndoorSafe(safeRaw);
  const ui = lib.uiInspect(safeRaw);
  const boxes = containerHighlights(safeRaw);
  const doors = lib.entryCandidates(safeRaw);
  const landmarks = landmarkBrief(safeRaw);

  const parts = [];
  const locText = pos.isOutside ? "室外" : ("室内:" + (pos.roomName || "无名房") + (indoorSafe ? "(隔墙安全)" : ""));
  parts.push(
    "位置(" + Math.round(pos.x) + "," + Math.round(pos.y) + ",z" + pos.z + ") " + locText +
    " | " + dayPhaseLabel(hour, fatigue) + (lib.isPlayerAsleep(safeRaw) ? "[睡眠中]" : "")
  );

  const wepText = weapon
    ? weapon.name + "(min " + weapon.weapon.minDamage + "/max " + weapon.weapon.maxDamage + ")"
    : "空手";
  const bagText = bag ? bag.name + "(容" + bag.capacity + ")" : "无背包";
  parts.push("装备:" + wepText + " | " + bagText + " | 干净敷料" + cleanBandages + (shoes <= 0 ? " | 赤脚!" : ""));

  if (wounds.unbandaged > 0 || wounds.dirty > 0 || wounds.glass > 0 || wounds.bitten > 0) {
    parts.push(
      "伤情:未包" + wounds.unbandaged + " 流血" + wounds.bleeding + " 脏绷带" + wounds.dirty +
      (wounds.glass > 0 ? " 碎玻璃" + wounds.glass : "") +
      (wounds.bitten > 0 ? " 咬伤" + wounds.bitten : "")
    );
  }

  if (threats.list.length > 0) {
    parts.push(
      "威胁:" + threats.standing.length + "站立(最近" + roundOne(threats.nearestStandingDist) + "m, 3.5m内" +
      threats.standingWithin(3.5) + "只)" + (threats.walledCount > 0 ? " 墙外" + threats.walledCount : "")
    );
  } else if (threats.walledCount > 0) {
    parts.push("威胁:安全(墙外" + threats.walledCount + "只已隔开)");
  } else {
    parts.push("威胁:无");
  }

  if (ui.paused || ui.blockingModal !== null) {
    parts.push("UI:" + (ui.paused ? "暂停中 " : "") + (ui.blockingModal ? "弹窗" + ui.blockingModal.windowId : ""));
  }

  const envBits = [];
  if (boxes.count > 0) {
    envBits.push("容器" + boxes.count + (boxes.highlights.length > 0 ? "[" + boxes.highlights.join(",") + "]" : ""));
  }
  if (doors.length > 0) envBits.push("可通门窗" + doors.length);
  if (landmarks.length > 0) envBits.push("地标:" + landmarks.join(" "));
  if (envBits.length > 0) parts.push(envBits.join(" | "));

  return {
    summaryText: parts.join("；"),
    signals: {
      vitals: {
        health: hp + "%",
        endurance: roundOne(endurance),
        fatigue: roundOne(fatigue),
        hunger: roundOne(hunger),
        thirst: roundOne(thirst),
        pain,
        inventoryWeight: weight + "/" + maxWeight,
      },
      hp,
      endurancePct: pct(endurance),
      fatiguePct: pct(fatigue),
      hungerPct: pct(hunger),
      thirstPct: pct(thirst),
      cleanBandages,
      unbandagedWounds: wounds.unbandaged,
      bleedingWounds: wounds.bleeding,
      hasWeapon: lib.isCombatWeapon(weapon),
      hasBag: bag !== null,
      indoorSafe,
      nearestThreatDist: Number.isFinite(threats.nearestStandingDist) ? roundOne(threats.nearestStandingDist) : 999,
      threatsNear35: threats.standingWithin(3.5),
      asleep: lib.isPlayerAsleep(safeRaw),
    },
  };
}
