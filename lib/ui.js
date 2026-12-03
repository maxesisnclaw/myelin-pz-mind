const HUD_CLASS =
  /^(speedcontrols|moodlesui|isbuttonprompt|isequippeditem|ishotbar|isinventorypage|ishealthpanel|iscraftingui|isbuildingui|ismoveablesui|issearchmanager|isworldmap|isfactionui|isvehicledashboardui|isvehiclemechanicui|isfluidsui|istradingui|isadminpanel|watermarkui|isdebugmenu)$/i;

const MODAL_CLASS =
  /modal|dialog|confirm|message_?box|survival_?guide|survivalguide|tutorial|welcome|disclaimer|news|story|error|warning|notice/i;

const DANGER_BUTTON =
  /quit|exit|main_?menu|new_?game|load|save|delete|reset|overwrite|erase|change_?char|spawn|admin|debug|退出|离开|主菜单|保存|存档|读档|载入|新游戏|删除|重置/i;

const retryState = { key: "", tries: 0, lastAt: 0 };

function windowClass(win) {
  if (win && typeof win.className === "string" && win.className !== "") return win.className;
  const wid = win && typeof win.windowId === "string" ? win.windowId : "";
  const hash = wid.indexOf("#");
  return hash > 0 ? wid.slice(0, hash) : wid;
}

function hasDangerButton(win) {
  const buttons = Array.isArray(win && win.buttons) ? win.buttons : [];
  for (let i = 0; i < buttons.length && i < 32; i += 1) {
    const btn = buttons[i];
    if (!btn) continue;
    const blob = String(btn.internal || "") + " " + String(btn.text || "");
    if (DANGER_BUTTON.test(blob)) return true;
  }
  return false;
}

function isBlockingModal(win) {
  if (!win || typeof win !== "object") return false;
  if (win.closable !== true) return false;
  const wid = typeof win.windowId === "string" ? win.windowId : "";
  if (wid === "") return false;
  const cls = windowClass(win);
  if (HUD_CLASS.test(cls)) return false;
  const width = Number(win.width);
  const height = Number(win.height);
  if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
  if (width < 140 || height < 50 || width * height < 9000) return false;
  if (hasDangerButton(win)) return false;
  const hasDismiss = typeof win.dismissKey === "string" && win.dismissKey !== "";
  return hasDismiss || MODAL_CLASS.test(cls) || MODAL_CLASS.test(wid);
}

export function uiInspect(raw) {
  const ui = raw && typeof raw.ui === "object" ? raw.ui : null;
  if (!ui) return { known: false, paused: false, gameSpeed: 1, blockingModal: null, windowCount: 0 };
  const windows = Array.isArray(ui.windows) ? ui.windows : [];
  let blockingModal = null;
  for (let i = 0; i < windows.length && i < 64; i += 1) {
    if (isBlockingModal(windows[i])) {
      blockingModal = windows[i];
      break;
    }
  }
  const speed = typeof ui.gameSpeed === "number" && Number.isFinite(ui.gameSpeed) ? ui.gameSpeed : 1;
  const paused = ui.paused === true || speed === 0;
  return { known: true, paused, gameSpeed: speed, blockingModal, windowCount: windows.length };
}

export function uiGuardAction(raw) {
  const info = uiInspect(raw);
  if (!info.known) return null;
  const now = typeof raw.tick === "number" ? raw.tick : (Number(raw && raw.control && raw.control.frame) || 0) * 250;

  let candidate = null;
  if (info.blockingModal !== null) {
    const wid = String(info.blockingModal.windowId);
    candidate = {
      key: "close:" + wid,
      reason: "ui_modal",
      action: { name: "ui_action", params: { action: "close", windowId: wid } },
    };
  } else if (info.paused) {
    candidate = {
      key: "unpause",
      reason: "ui_paused",
      action: { name: "ui_action", params: { action: "set_speed", speed: 1 } },
    };
  }

  if (candidate === null) {
    retryState.key = "";
    retryState.tries = 0;
    return null;
  }
  if (retryState.key === candidate.key) {
    if (retryState.tries >= 8) return null;
    if (now > 0 && retryState.lastAt > 0 && now - retryState.lastAt < 1500) return null;
    retryState.tries += 1;
  } else {
    retryState.key = candidate.key;
    retryState.tries = 1;
  }
  retryState.lastAt = now;
  return { action: candidate.action, reason: candidate.reason };
}
