// 路线 A 唯一反射层：仅守 4 条最薄物理底线，绝不越权抢方向盘。
const POINT_BLANK_DIST = 1.5;
const SLEEP_SAFE_DIST = 3.5;
const BLEED_BANDAGE_COOLDOWN_TICKS = 32;
const guardState = { ticks: 0, lastBleedTick: -999 };

function isBandagingNow(state) {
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

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const prevMemTick = mem && typeof mem === "object" && Number.isFinite(Number(mem._guardTicks))
    ? Number(mem._guardTicks)
    : 0;
  guardState.ticks = Math.max(guardState.ticks + 1, prevMemTick + 1);
  const tickNow = guardState.ticks;
  if (mem && typeof mem === "object") mem._guardTicks = tickNow;

  // 1. UI 阻塞弹窗或意外暂停自动处理
  const uiAction = lib.uiGuardAction(safeRaw);
  if (uiAction !== null) {
    return { interrupt: true, reason: uiAction.reason, action: uiAction.action };
  }

  const threats = lib.activeThreats(safeRaw);

  // 2. 睡眠保护：入睡且 3.5m 内无未隔墙僵尸时绝不打断
  if (lib.isPlayerAsleep(safeRaw) && threats.standingWithin(SLEEP_SAFE_DIST) === 0) {
    return { interrupt: false, reason: "sleeping_safe", action: null };
  }

  // 3. 极端贴脸救命（<= 1.5m 且无活跃 combat 租约）
  const intent = safeRaw.control && safeRaw.control.intent;
  const combatActive = Boolean(intent && typeof intent === "object" && intent.kind === "combat");
  if (!combatActive && threats.nearestStandingDist <= POINT_BLANK_DIST) {
    const dir = lib.pickEscapeDir(safeRaw, null);
    return {
      interrupt: true,
      reason: "point_blank_escape",
      action: {
        name: "combat_stance",
        params: { stance: "peel_retreat", params: { dir, distance: 12 } },
      },
    };
  }

  // 4. 紧急止血反射（无活跃意图且安全距离内有流血伤口且有干净敷料，8s 冷却，不强行打断）
  if (!intent && lib.woundSummary(safeRaw).bleeding > 0 && lib.countCleanBandages(safeRaw) > 0) {
    const state = safeRaw.state && typeof safeRaw.state === "object" ? safeRaw.state : {};
    if (!isBandagingNow(state)) {
      const pos = lib.playerPos(safeRaw);
      const safeDistOk = pos.isOutside
        ? (threats.nearestStandingDist > 7.5 && threats.chasingWithin(9) === 0)
        : threats.nearestStandingDist > 2.5;
      const lastMemBleed = mem && typeof mem === "object" && Number.isFinite(Number(mem._lastBleedBandageGuardTick))
        ? Number(mem._lastBleedBandageGuardTick)
        : -999;
      const lastBleedTick = Math.max(guardState.lastBleedTick, lastMemBleed);
      if (safeDistOk && tickNow - lastBleedTick >= BLEED_BANDAGE_COOLDOWN_TICKS) {
        guardState.lastBleedTick = tickNow;
        if (mem && typeof mem === "object") mem._lastBleedBandageGuardTick = tickNow;
        return {
          interrupt: false,
          reason: "emergency_bleed_bandage",
          action: { name: "bandage", params: { emergency: true } },
        };
      }
    }
  }

  return null;
}
