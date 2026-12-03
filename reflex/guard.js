// 路线 A 唯一反射层：仅守 3 条最薄物理底线，绝不越权抢方向盘。
const POINT_BLANK_DIST = 1.5;
const SLEEP_SAFE_DIST = 3.5;

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};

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

  return null;
}
