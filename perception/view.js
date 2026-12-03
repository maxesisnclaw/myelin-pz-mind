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
  const top = [];
  const lootCtx = lib.makeLootContext(raw);
  for (let i = 0; i < list.length && i < 16; i += 1) {
    const box = list[i];
    if (!box) continue;
    const items = Array.isArray(box.items) ? box.items : [];
    const loc = box.room ? String(box.room) : (typeof box.containerKey === "string" ? box.containerKey : "");
    const cKey = typeof box.containerKey === "string" ? box.containerKey : loc;
    for (let j = 0; j < items.length && j < 24; j += 1) {
      const grade = lib.lootGrade(items[j], raw, lootCtx);
      if (grade === null) continue;
      const entry = {
        tier: grade.tier,
        priority: grade.priority,
        score: grade.score,
        name: String(items[j].name || items[j].fullType),
        where: cKey || loc || "未知容器",
        room: box.room ? String(box.room) : "",
      };
      if (top.length < 3) {
        top.push(entry);
      } else {
        let minIdx = 0;
        for (let k = 1; k < top.length; k += 1) {
          if (top[k].priority < top[minIdx].priority || (top[k].priority === top[minIdx].priority && top[k].score < top[minIdx].score)) {
            minIdx = k;
          }
        }
        if (entry.priority > top[minIdx].priority || (entry.priority === top[minIdx].priority && entry.score > top[minIdx].score)) {
          top[minIdx] = entry;
        }
      }
    }
  }
  top.sort((a, b) => b.priority - a.priority || b.score - a.score);
  const highlights = top.map((e) => e.tier + ":" + e.name + "@" + e.where + (e.room && e.room !== e.where ? "(" + e.room + ")" : ""));
  return { count: list.length, highlights };
}

function bodyControlText(raw, state) {
  const intent = raw && raw.control && raw.control.intent;
  const intentTag = intent && typeof intent === "object"
    ? "执行中:" + String(intent.kind || "?") + (intent.stance ? "/" + String(intent.stance) : "")
    : "空闲";
  const queueLen = Array.isArray(state.currentActions) ? state.currentActions.length : 0;
  return queueLen > 0 ? intentTag + "(队列" + queueLen + ")" : intentTag;
}

function injuryPartSummary(state) {
  const injuries = Array.isArray(state && state.injuries) ? state.injuries : [];
  const list = [];
  for (let i = 0; i < injuries.length && list.length < 4; i += 1) {
    const inj = injuries[i];
    if (!inj || typeof inj !== "object") continue;
    const tags = [];
    if (inj.bleeding === true || lib.numOf(inj.bleedingTime, 0) > 0) tags.push(inj.bandaged === true ? "已包" : "流血");
    if (inj.bitten === true) tags.push("咬伤");
    else if (inj.deepWounded === true) tags.push("深伤");
    else if (inj.cut === true) tags.push("割伤");
    else if (inj.scratched === true) tags.push("抓伤");
    if (inj.haveGlass === true) tags.push("碎玻璃");
    if (inj.bandaged === true && inj.bandageDirty === true) tags.push("脏绷带");
    if (tags.length > 0) list.push(String(inj.part || "未知部位") + "(" + tags.join("/") + ")");
  }
  return list;
}

function tearableNames(raw) {
  const items = lib.inventoryItems(raw);
  const names = [];
  for (let i = 0; i < items.length && names.length < 3; i += 1) {
    if (lib.isTearableGarment(items[i])) {
      names.push(String(items[i].name || items[i].fullType));
    }
  }
  return names;
}

function exteriorDoorSummary(raw) {
  const exits = lib.exteriorExits(raw);
  const out = [];
  for (let i = 0; i < exits.length && out.length < 2; i += 1) {
    const e = exits[i];
    const flags = [e.open ? "开" : "关"];
    if (e.locked) flags.push("锁");
    if (e.type === "window") flags.push("可翻");
    out.push(e.objectKey + "(" + flags.join("/") + ")");
  }
  return out;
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
  const extDoors = (!pos.isOutside || doors.length > 0) ? exteriorDoorSummary(safeRaw) : [];
  const tearables = tearableNames(safeRaw);
  const injuryParts = injuryPartSummary(state);
  const bodyCtrl = bodyControlText(safeRaw, state);
  const marks = Array.isArray(safeRaw.landmarks) ? safeRaw.landmarks.slice(0, 4) : [];
  const landmarks = marks.filter(Boolean).map((mk) => String(mk.name || mk.kind) + "(" + mk.direction + Math.round(Number(mk.distance) || 0) + "格)");

  const parts = [];
  const roomTag = pos.isOutside
    ? "室外"
    : "室内:" + (pos.roomName || "无名房") + (indoorSafe ? "(安全)" : "") +
      (pos.buildingRooms.length > 0 ? " 建筑房间[" + pos.buildingRooms.slice(0, 8).join(",") + "]" : "");
  parts.push(
    "位置(" + roundOne(pos.x) + "," + roundOne(pos.y) + ",z" + pos.z + ") " + roomTag +
    " | 身体:" + bodyCtrl +
    " | " + dayPhaseLabel(lib.clockHour(safeRaw), fatiguePct) + (lib.isPlayerAsleep(safeRaw) ? "[睡眠中]" : "")
  );

  const wepText = weapon
    ? weapon.name + "(" + roundOne(weapon.weapon.minDamage) + "-" + roundOne(weapon.weapon.maxDamage) + ",长" + roundOne(lib.meleeRangeOf(weapon)) + ")"
    : "空手";
  parts.push(
    "装备:" + wepText + " | " + (bag ? bag.name + "(容" + bag.capacity + ")" : "无背包") +
    " | 干净敷料" + cleanBandages + (tearables.length > 0 ? " 可撕衣:" + tearables.join(",") : "") +
    (lib.numOf(state.shoesCondition, 20) <= 0 ? " | 赤脚!" : "")
  );

  if (wounds.unbandaged > 0 || wounds.dirty > 0 || wounds.glass > 0 || wounds.bitten > 0 || injuryParts.length > 0) {
    parts.push(
      "伤情:未包" + wounds.unbandaged + " 流血" + wounds.bleeding + " 脏绷带" + wounds.dirty +
      (wounds.glass > 0 ? " 碎玻璃" + wounds.glass : "") + (wounds.bitten > 0 ? " 咬伤" + wounds.bitten : "") +
      (injuryParts.length > 0 ? " 部位[" + injuryParts.join(",") + "]" : "")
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
  if (boxes.count > 0) envBits.push("容器" + boxes.count + (boxes.highlights.length > 0 ? " 高价值[" + boxes.highlights.join(",") + "]" : ""));
  if (extDoors.length > 0) envBits.push("外门窗[" + extDoors.join(",") + "]");
  else if (doors.length > 0) envBits.push("可通门窗" + doors.length);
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
