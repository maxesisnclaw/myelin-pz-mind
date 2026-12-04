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
      const itemId = items[j].id !== undefined && items[j].id !== null && items[j].id !== ""
        ? "#" + String(items[j].id)
        : "";
      const entry = {
        tier: grade.tier,
        priority: grade.priority,
        score: grade.score,
        name: String(items[j].name || items[j].fullType) + itemId,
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

function hasBandageAction(state) {
  const actions = Array.isArray(state && state.currentActions) ? state.currentActions : [];
  for (let i = 0; i < actions.length; i += 1) {
    const act = actions[i];
    if (typeof act === "string" && act.indexOf("ISApplyBandage") >= 0) return true;
    if (act && typeof act === "object") {
      const tag = String(act.type || act.name || act.action || "");
      if (tag.indexOf("ISApplyBandage") >= 0) return true;
    }
  }
  return false;
}

function currentActionTypes(state) {
  const actions = Array.isArray(state && state.currentActions) ? state.currentActions : [];
  const types = [];
  for (let i = 0; i < actions.length && types.length < 3; i += 1) {
    const act = actions[i];
    let tag = "";
    if (typeof act === "string") {
      tag = act.trim();
    } else if (act && typeof act === "object") {
      tag = String(act.type || act.name || act.action || "").trim();
    }
    if (tag !== "" && types.indexOf(tag) < 0) {
      types.push(tag);
    }
  }
  return types;
}

function bodyControlText(raw, state) {
  const intent = raw && raw.control && raw.control.intent;
  const intentTag = intent && typeof intent === "object"
    ? "执行中:" + String(intent.kind || "?") + (intent.stance ? "/" + String(intent.stance) : "")
    : "空闲";
  const queueLen = Array.isArray(state.currentActions) ? state.currentActions.length : 0;
  const base = queueLen > 0 ? intentTag + "(队列" + queueLen + ")" : intentTag;
  const bandageTag = hasBandageAction(state) ? "[包扎中,勿打断]" : "";
  const actionTypes = currentActionTypes(state);
  const actionsTag = actionTypes.length > 0 ? " 动作[" + actionTypes.join(",") + "]" : "";
  const lastReason = raw && raw.control && raw.control.lastRelease && raw.control.lastRelease.reason;
  if (base === "空闲" && typeof lastReason === "string" && lastReason !== "") {
    return base + "(上次:" + lastReason + ")" + bandageTag + actionsTag;
  }
  return base + bandageTag + actionsTag;
}

function nearestBedBit(raw, isOutside) {
  if (isOutside) return "";
  const beds = raw && raw.beds && Array.isArray(raw.beds.beds) ? raw.beds.beds : [];
  if (beds.length === 0) return "";
  let best = null;
  let bestInside = false;
  let bestDist = Infinity;
  for (let i = 0; i < beds.length; i += 1) {
    const b = beds[i];
    if (!b || typeof b !== "object" || !b.objectKey) continue;
    const inside = b.inside !== false;
    const dist = lib.numOf(b.distance, 999);
    if (best === null || (inside && !bestInside) || (inside === bestInside && dist < bestDist)) {
      best = b;
      bestInside = inside;
      bestDist = dist;
    }
  }
  if (!best) return "";
  return "床[" + best.objectKey + "(" + Math.round(bestDist) + "m," + (best.bedType || "bed") + ")]";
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

function formatClockText(raw) {
  const state = (raw && raw.state) || {};
  const text = typeof state.gameTime === "string" ? state.gameTime : "";
  const match = /(\d{1,2}:\d{2})\s*$/.exec(text);
  if (match) return match[1].length === 4 ? "0" + match[1] : match[1];
  const hour = lib.clockHour(raw);
  const hh = Math.floor(hour) % 24;
  const mm = Math.floor((hour - Math.floor(hour)) * 60) % 60;
  return (hh < 10 ? "0" + hh : String(hh)) + ":" + (mm < 10 ? "0" + mm : String(mm));
}

function exteriorDoorSummary(raw) {
  const list = lib.nearbyDoors(raw);
  const scored = [];
  for (let i = 0; i < list.length; i += 1) {
    const e = list[i];
    if (!e || typeof e.objectKey !== "string") continue;
    const dist = lib.numOf(e.distance, 99);
    const extRank = e.exterior === true ? 0 : 1;
    scored.push({ entry: e, extRank, dist });
  }
  scored.sort((a, b) => a.extRank - b.extRank || a.dist - b.dist);
  const out = [];
  for (let i = 0; i < scored.length && out.length < 4; i += 1) {
    const e = scored[i].entry;
    const distText = Math.round(scored[i].dist) + "m";
    if (e.barricaded === true) {
      out.push(e.objectKey + "(" + distText + ",钉板)");
      continue;
    }
    const flags = [e.open ? "开" : "关"];
    if (e.locked) flags.push("锁");
    if (e.type === "window" && e.climbable !== false) flags.push("可翻");
    if (e.haveKey) flags.push("有钥匙");
    out.push(e.objectKey + "(" + distText + "," + flags.join("/") + ")");
  }
  return out;
}

function sectorSummaryBits(raw) {
  const list = Array.isArray(raw && raw.sectors && raw.sectors.sectors) ? raw.sectors.sectors : [];
  if (list.length === 0) return [];
  const clearList = [];
  const zombieList = [];
  for (let i = 0; i < list.length; i += 1) {
    const sec = list[i];
    if (!sec || typeof sec.dir !== "string") continue;
    const zCount = Math.round(lib.numOf(sec.zombies, 0));
    const clearDist = Math.round(lib.numOf(sec.clearDist, 0));
    if (zCount <= 0) {
      clearList.push({ dir: sec.dir, clearDist });
    } else {
      const nearZ = lib.numOf(sec.nearestZombie, 99);
      zombieList.push({ dir: sec.dir, zCount, nearZ });
    }
  }
  clearList.sort((a, b) => b.clearDist - a.clearDist);
  zombieList.sort((a, b) => a.nearZ - b.nearZ || b.zCount - a.zCount);
  const bits = [];
  if (clearList.length > 0) {
    bits.push("净空[" + clearList.slice(0, 4).map((s) => s.dir + s.clearDist).join(",") + "]");
  }
  if (zombieList.length > 0) {
    bits.push("尸向[" + zombieList.slice(0, 3).map((s) => s.dir + s.zCount + "@" + Math.round(s.nearZ) + "m").join(",") + "]");
  }
  return bits;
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
  if (wounds.bleeding > 0) {
    parts.push(
      "【流血告警:未包" + wounds.unbandaged + " 流血" + wounds.bleeding +
      " 部位[" + (injuryParts.length > 0 ? injuryParts.join(",") : "未知") + "] 血" + hp + "% 敷料" + cleanBandages + "】"
    );
  }
  const day = Math.max(1, Math.round(lib.numOf(state.gameDay, lib.numOf(state.daysSurvived, 0) + 1)));
  const zombieKills = Math.max(0, Math.round(lib.numOf(state.zombieKills, 0)));
  const roomTag = pos.isOutside
    ? "室外"
    : "室内:" + (pos.roomName || "无名房") + (indoorSafe ? "(安全)" : "") +
      (pos.buildingRooms.length > 0 ? " 建筑房间[" + pos.buildingRooms.slice(0, 8).join(",") + "]" : "");
  parts.push(
    "D" + day + " " + formatClockText(safeRaw) + "(" + dayPhaseLabel(lib.clockHour(safeRaw), fatiguePct) + ")" +
    (lib.isPlayerAsleep(safeRaw) ? "[睡眠中]" : "") + " 击杀" + zombieKills +
    " | 位置(" + roundOne(pos.x) + "," + roundOne(pos.y) + ",z" + pos.z + ") " + roomTag +
    " | 身体:" + bodyCtrl
  );
  parts.push(
    "血" + hp + "% 体" + endurancePct + "% 疲" + fatiguePct + "% 饥" + hungerPct + "% 渴" + thirstPct + "% 负" + weight + "/" + maxWeight +
    (pain > 0 ? " 痛" + pain + "%" : "")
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
  const pocket = safeRaw.control && safeRaw.control.pocket;
  const pocketTag = pocket && typeof pocket === "object"
    ? " pocket:" + Math.round(lib.numOf(pocket.standing, 0)) + "站/" + Math.round(lib.numOf(pocket.live, 0)) + "活"
    : "";
  if (threats.list.length > 0) {
    const nearDetails = threats.list.slice(0, 3).map((zItem) => {
      const zDir = lib.dirBetween(pos.x, pos.y, zItem.x, zItem.y);
      return zDir + roundOne(zItem.dist) + "m" + (zItem.targetsPlayer ? "(追)" : "") + (zItem.knockedDown ? "(倒)" : "");
    });
    const sbExtra = threats.sameBuildingWalled > 0
      ? " 同栋隔墙" + threats.sameBuildingWalled + "只(最近" + roundOne(threats.nearestSameBuildingWalledDist) + "m)"
      : "";
    parts.push(
      "威胁:" + threats.standing.length + "站立(最近" + roundOne(threats.nearestStandingDist) + "m,3.5m内" +
      threats.standingWithin(3.5) + "只) 最近[" + nearDetails.join(",") + "]" +
      sbExtra +
      (threats.walledCount > 0 ? " 墙外" + threats.walledCount : "") + outTag + pocketTag
    );
  } else if (threats.sameBuildingWalled > 0) {
    const sbText = "同栋隔墙" + threats.sameBuildingWalled + "只(最近" + roundOne(threats.nearestSameBuildingWalledDist) + "m)";
    const otherWalled = threats.walledCount - threats.sameBuildingWalled;
    const otherTag = otherWalled > 0 ? " 墙外" + otherWalled + "只" : "";
    parts.push("威胁:" + sbText + otherTag + outTag + pocketTag);
  } else if (threats.walledCount > 0 || outdoorNear6 > 0) {
    const label = indoorSafe ? "室内安全" : "墙外警戒";
    parts.push("威胁:" + label + "(墙外" + threats.walledCount + "只" + outTag + ")" + pocketTag);
  } else {
    parts.push("威胁:无" + pocketTag);
  }

  if (ui.paused || ui.blockingModal !== null) {
    parts.push("UI:" + (ui.paused ? "暂停中 " : "") + (ui.blockingModal ? "弹窗" + ui.blockingModal.windowId : ""));
  }

  const sectorBits = (pos.isOutside || (safeRaw.sectors && Array.isArray(safeRaw.sectors.sectors)))
    ? sectorSummaryBits(safeRaw)
    : [];
  const envBits = [];
  if (boxes.count > 0) envBits.push("容器" + boxes.count + (boxes.highlights.length > 0 ? " 高价值[" + boxes.highlights.join(",") + "]" : ""));
  const bedBit = nearestBedBit(safeRaw, pos.isOutside);
  if (bedBit) envBits.push(bedBit);
  if (extDoors.length > 0) envBits.push("门窗[" + extDoors.join(",") + "]");
  else if (doors.length > 0) envBits.push("可通门窗" + doors.length);
  for (let i = 0; i < sectorBits.length; i += 1) envBits.push(sectorBits[i]);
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
