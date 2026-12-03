/**
 * ui 平面兜底（第 40 代）。
 *
 * ── 这个文件为什么存在 ────────────────────────────────────────────────
 * 桥新暴露了 raw.ui：{ paused, gameSpeed, windows[], survivalGuideVisible,
 * showSurvivalGuideOption, dismissable[] }。它解决的是两件跟身体无关、但会让整个
 * 智能体彻底哑掉的事：
 *   ① **游戏被暂停**（paused === true 或 gameSpeed === 0）—— 暂停时引擎不推进时间，
 *      身体的每一个 syscall 都像掉进棉花里，技能协程挂在那儿一步不走；
 *   ② **阻塞弹窗**（真正挡在屏幕中间、closable 的对话框）—— 挡住时右键菜单点不动，
 *      背包窗也拉不出来。
 * 这两件事都不该由技能自己管：它们在**最高优先级**上，而且跟身体在做什么无关。
 * 所以实现放在这里（纯函数 + 一条判定），反射槽只负责「拿到结果就 return」。
 *
 * ── 现场实测（这一版唯一的事实来源）────────────────────────────────
 * raw.ui = { paused:false, gameSpeed:1, survivalGuideVisible:false,
 *            dismissable:["survival_guide"], windows:[…10 个…] }
 * 那 10 个窗口全都**不能关**，它们就是游戏常驻 HUD：
 *   SpeedControls#0     （倍速控件，closable:false）
 *   MoodlesUI#0         （情绪球，closable:false）
 *   ISButtonPrompt#0    （按钮提示，closable:true 但只有 1×1 像素、buttons 为空）
 *   ISEquippedItem#0    （左侧装备/功能列，closable:true，8 个 internal 按钮）
 *   ISHotbar#0          （快捷栏）
 *   ISInventoryPage#0/#1（背包 / 地面，title 分别是「背包」「地面」）
 *   WaterMarkUI#0       （水印 42.22.2 …）
 * 「closable === true 就算弹窗」这条简单判据会当场把 ISButtonPrompt / ISInventoryPage /
 * ISHotbar / ISEquippedItem / WaterMarkUI 一起关掉 —— 把人的背包和快捷栏关掉，
 * 比不关弹窗糟糕得多。所以本文件用的是**多层合取**，任一层拿不到数据就当场放弃：
 *   ① closable 必须是 true（false / 缺失都不动）；
 *   ② className 不能是认识的常驻 HUD（KNOWN_HUD，逐个白名单，不是前缀猜测）；
 *   ③ 尺寸必须读得到，并且够大（1×1 的 ISButtonPrompt 就是被这一层挡掉的）；
 *   ④ 任何一个按钮的 internal / text 命中「退出 / 主菜单 / 存档 / 读档 / 删除…」→ 绝不碰；
 *   ⑤ 必须还有一条正向证据：有 dismissKey（Esc 能关的才是真弹窗），
 *      或者 className 命中弹窗特征（modal / dialog / survival guide / tutorial …）。
 * 缺一层证据就不关 —— **取不到的字段一律降级为不动作**，宁可被一个弹窗烦着，
 * 也不要伸手去关掉观众和角色的背包。
 *
 * ── 生存指南（survival_guide）这条路 ────────────────────────────────
 * dismissable 里写着 survival_guide，但 close 原语要的是 windowId，
 * 而指南本身此刻未必在 windows 里（现场 survivalGuideVisible === false）。
 * 所以：只在 windows 里**真的找到**那个指南窗口时才关（className / windowId 带
 * survival_guide / survivalguide / tutorial 的那一个）；找不到就只把 guideHint 报上去，
 * 一个字都不动作。绝不拿 "survival_guide" 这个分类名冒充 windowId 去试。
 *
 * ── 为什么这里是 interrupt:false ───────────────────────────────────
 * ui_action 是**带外操作**：它不驱动机器人身体，只碰游戏自己的 UI。
 * 它没有理由掐掉正在跑的技能协程（掐掉就等于白扔一趟 house_raid）；
 * 但它在函数最开头返回，所以这一帧它仍然是**唯一下发**的动作 —— 优先级最高，
 * 不靠「打断」来抢。
 *
 * 开销：每帧最多扫一遍 windows（现场 10 条）、每条几个标量比较，
 * 4Hz 下是几微秒的活，5ms 预算足够。
 */

/** 认识的常驻 HUD：**永不关**。逐个白名单，绝不靠前缀猜（ISModalDialog 也以 IS 开头）。 */
const HUD_HINT =
  /^(speedcontrols|moodlesui|isbuttonprompt|isequippeditem|ishotbar|isinventorypage|ishealthpanel|iscraftingui|isbuildingui|ismoveablesui|issearchmanager|isworldmap|isfactionui|isvehicledashboardui|isvehiclemechanicui|isfluidsui|istradingui|isadminpanel|watermarkui|isdebugmenu)$/i;

/** 真弹窗的名字特征（正向证据之一）。 */
const MODAL_HINT =
  /modal|dialog|confirm|message_?box|survival_?guide|survivalguide|tutorial|welcome|disclaimer|news|story|error|warning|notice/i;

/** 按钮上出现这些字，说明关掉它可能退出游戏 / 存档 / 重开 —— 一律不碰。 */
const NO_TOUCH_HINT =
  /quit|exit|main_?menu|new_?game|load|save|delete|reset|overwrite|erase|change_?char|spawn|admin|debug|退出|离开|主菜单|保存|存档|读档|载入|新游戏|删除|重置/i;

/** 弹窗的最小尺寸：太小的东西挡不住任何操作（ISButtonPrompt 是 1×1）。 */
const MIN_WIDTH = 140;
const MIN_HEIGHT = 50;
const MIN_AREA = 9000;

/** 同一条 ui 动作的重试间隔与最大尝试次数：绝不 4Hz 连发，也绝不无限期纠缠。 */
const UI_RETRY_MS = 1500;
const UI_MAX_TRIES = 8;

/** 4Hz 一帧约 250ms：拿不到 raw.tick 时，用桥的 frame 折算一个时钟。 */
const FRAME_MS = 250;

/** 扫描按钮时最多看这么多条，避免异常窗口把这一帧拖长。 */
const MAX_BUTTONS = 32;

/** mem 不保证持久（各槽位的教训），所以模块级留一份兜底，两边都写、先读 mem。 */
const fallbackMemory = { uiKey: "", uiTry: 0, uiAt: null };

function asList(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib !== "undefined" && lib && typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOrNull(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return null;
}

function textOf(value) {
  if (typeof value !== "string") return null;
  const trimmed = value;
  return trimmed === "" ? null : trimmed;
}

/** 窗口的 className 优先，取不到时用 windowId 里 "#" 前面那一段。 */
function classNameOf(win, windowId) {
  const direct = textOf(win && win.className);
  if (direct !== null) return direct;
  if (windowId === null) return null;
  const cut = windowId.indexOf("#");
  return cut > 0 ? windowId.slice(0, cut) : windowId;
}

/**
 * 归一化后的 ui 平面。
 * known === false 表示**连 ui 都没有**（旧桥 / 字段缺失）→ 所有调用方都必须当场放弃。
 */
export function uiState(raw) {
  const ui = raw && typeof raw === "object" ? raw.ui : null;
  if (!ui || typeof ui !== "object") {
    return {
      known: false,
      pausedFlag: null,
      gameSpeed: null,
      windows: [],
      survivalGuideVisible: false,
      dismissable: [],
      guideHint: false
    };
  }
  const pausedFlag = typeof ui.paused === "boolean" ? ui.paused : null;
  const gameSpeed = numOrNull(ui.gameSpeed);
  const windows = asList(ui.windows);
  const dismissable = asList(ui.dismissable);
  const survivalGuideVisible = ui.survivalGuideVisible === true;
  let guideListed = false;
  for (const entry of dismissable) {
    if (typeof entry === "string" && /survival_?guide/i.test(entry)) {
      guideListed = true;
      break;
    }
  }
  return {
    known: pausedFlag !== null || gameSpeed !== null || windows.length > 0,
    pausedFlag: pausedFlag,
    gameSpeed: gameSpeed,
    windows: windows,
    survivalGuideVisible: survivalGuideVisible,
    dismissable: dismissable,
    guideHint: survivalGuideVisible || guideListed
  };
}

/**
 * 暂停判定：**唯一口径**。
 *   · ui.paused === true                → 暂停；
 *   · ui.gameSpeed === 0               → 暂停（这是引擎真正的「时间不走了」）；
 *   · 两个字段都读不到                  → known:false，调用方一律不动作。
 * 反过来，paused === false 且 gameSpeed === 1 时这里恒返回 paused:false —— 
 * 现场就是这样，所以这条反射在正常情况下**一分钱都不花**。
 */
export function pausedInfo(raw) {
  const ui = uiState(raw);
  if (!ui.known) return { known: false, paused: false, gameSpeed: null, source: null };
  const pausedByFlag = ui.pausedFlag === true;
  const pausedBySpeed = ui.gameSpeed === 0;
  let source = null;
  if (pausedByFlag && pausedBySpeed) source = "paused_and_speed0";
  else if (pausedByFlag) source = "paused";
  else if (pausedBySpeed) source = "gameSpeed0";
  return {
    known: true,
    paused: pausedFlagOrSpeed(pausedByFlag, pausedBySpeed),
    gameSpeed: ui.gameSpeed,
    source: source
  };
}

function pausedFlagOrSpeed(pausedByFlag, pausedBySpeed) {
  return pausedByFlag === true || pausedBySpeed === true;
}

/** 窗口尺寸：读不到任何一边就返回 null（→ 这一条窗口这一帧不碰）。 */
function boxOf(win) {
  const width = numOrNull(win && win.width);
  const height = numOrNull(win && win.height);
  if (width === null || height === null) return null;
  return { width: width, height: height, area: width * height };
}

/** 按钮里有没有「关掉就等于退游戏 / 存档 / 删档」的那一个。 */
function hasNoTouchButton(win) {
  const buttons = asList(win && win.buttons);
  const limit = buttons.length < MAX_BUTTONS ? buttons.length : MAX_BUTTONS;
  for (let index = 0; index < limit; index += 1) {
    const button = buttons[index];
    if (!button || typeof button !== "object") continue;
    const text = String(button.internal || "") + " " + String(button.text || "");
    if (NO_TOUCH_HINT.test(text)) return true;
  }
  return false;
}

/**
 * 一个窗口到底该不该被判成「阻塞弹窗」。
 * 返回 { windowId, className, why } 或 null；**每一层拿不到数据都返回 null**。
 *
 * why 的三个取值：
 *   survival_guide —— 生存指南（只在真的看到它的窗口时才会出现这一档）；
 *   dismissable    —— 有 dismissKey，Esc 能关掉；
 *   modal          —— 名字本身就是对话框（modal / dialog / confirm …）。
 */
export function popupVerdict(win) {
  if (!win || typeof win !== "object") return null;

  // ① 只有 closable === true 的窗口才谈得上「关」。
  if (win.closable !== true) return null;

  const windowId = textOf(win.windowId);
  if (windowId === null) return null; // 没有 windowId 就发不出 close，降级为不动作。

  // ② 认识的常驻 HUD 永不关（ISButtonPrompt / ISInventoryPage / ISHotbar …）。
  const className = classNameOf(win, windowId);
  if (className !== null && HUD_HINT.test(className)) return null;

  // ③ 尺寸读不到、或者小到挡不住任何操作 → 不碰。
  const box = boxOf(win);
  if (box === null) return null;
  if (box.width < MIN_WIDTH || box.height < MIN_HEIGHT || box.area < MIN_AREA) return null;

  // ④ 按钮里有退出 / 主菜单 / 存档 / 删除 → 绝不自动关。
  if (hasNoTouchButton(win)) return null;

  // ⑤ 正向证据：dismissKey，或者名字本身就是对话框。
  const nameText = String(className || "") + " " + windowId;
  const dismissKey = textOf(win.dismissKey);
  const isGuide = /survival_?guide|survivalguide|tutorial/i.test(nameText);
  if (isGuide) return { windowId: windowId, className: className, why: "survival_guide" };
  if (dismissKey !== null) return { windowId: windowId, className: className, why: "dismissable" };
  if (MODAL_HINT.test(nameText)) return { windowId: windowId, className: className, why: "modal" };
  return null;
}

/** 这一帧最该关掉的那一个阻塞弹窗；没有就返回 null。 */
export function blockingPopup(raw) {
  const ui = uiState(raw);
  if (!ui.known) return null;
  for (const win of ui.windows) {
    const verdict = popupVerdict(win);
    if (verdict) return verdict;
  }
  return null;
}

/** 生存指南是不是在催（visible 为真，或 dismissable 里列着 survival_guide）。 */
export function guideHint(raw) {
  return uiState(raw).guideHint === true;
}

/** 恢复速度的动作：set_speed，speed 必须是正数，缺省 1。 */
export function uiSpeedAction(speed) {
  const value = numOrNull(speed);
  return {
    name: "ui_action",
    params: { action: "set_speed", speed: value !== null && value > 0 ? value : 1 }
  };
}

/** 关窗口的动作：windowId 读不到就返回 null（调用方必须放弃这一帧）。 */
export function uiCloseAction(windowId) {
  const id = textOf(windowId);
  if (id === null) return null;
  return { name: "ui_action", params: { action: "close", windowId: id } };
}

/** 毫秒时钟：优先 raw.tick，其次用桥的 frame 折算；都没有就 0（不节流地放行一次）。 */
export function uiClockOf(raw) {
  const tick = Number((raw || {}).tick);
  if (Number.isFinite(tick) && tick > 0) return tick;
  const frame = Number(((raw || {}).control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

function remember(mem, key, value) {
  fallbackMemory[key] = value;
  if (mem && typeof mem === "object") mem[key] = value;
}

function recall(mem, key) {
  if (mem && typeof mem === "object" && mem[key] !== undefined && mem[key] !== null) {
    return mem[key];
  }
  return fallbackMemory[key];
}

/**
 * 限流：同一件事（"resume" / "close:<windowId>"）≥ UI_RETRY_MS 才允许再发一次，
 * 而且最多 UI_MAX_TRIES 次 —— 发够次数还没变化，就说明不是我们能修的，
 * 立刻闭嘴，绝不 4Hz 纠缠到直播结束。
 */
function uiReady(mem, clock, key) {
  const prevKey = recall(mem, "uiKey");
  let tries = Number(recall(mem, "uiTry"));
  if (!Number.isFinite(tries) || prevKey !== key) tries = 0;
  if (tries >= UI_MAX_TRIES) return false;
  const at = Number(recall(mem, "uiAt"));
  if (prevKey === key && clock > 0 && Number.isFinite(at) && at > 0) {
    if (clock < at) return false;
    if (clock - at < UI_RETRY_MS) return false;
  }
  return true;
}

function uiNoteTry(mem, clock, key) {
  const prevKey = recall(mem, "uiKey");
  let tries = Number(recall(mem, "uiTry"));
  if (!Number.isFinite(tries) || prevKey !== key) tries = 0;
  remember(mem, "uiKey", key);
  remember(mem, "uiTry", tries + 1);
  remember(mem, "uiAt", clock > 0 ? clock : null);
}

function uiClear(mem) {
  remember(mem, "uiKey", "");
  remember(mem, "uiTry", 0);
  remember(mem, "uiAt", null);
}

/**
 * 反射槽调用的唯一入口。返回 { interrupt:false, action, reason, say } 或 null。
 *
 * 顺序就是优先级：**先恢复暂停，再关弹窗**。暂停时引擎根本不推进时间，
 * 弹窗也点不动，先把时间放回来才是先决条件。
 *
 * interrupt 恒为 false：ui_action 是带外操作，没有理由掐掉正在跑的协程；
 * 但它在本帧最先返回，所以它仍然是本帧唯一会被下发的动作。
 */
export function uiReflex(raw, mem) {
  const ui = uiState(raw);
  if (!ui.known) return null; // 旧桥 / 字段缺失：一个字都不动作。

  const clock = uiClockOf(raw);
  const pause = pausedInfo(raw);
  if (pause.paused) {
    const key = "resume";
    if (!uiReady(mem, clock, key)) return null;
    uiNoteTry(mem, clock, key);
    const speedText = pause.gameSpeed === null ? "?" : String(pause.gameSpeed);
    return {
      interrupt: false,
      action: uiSpeedAction(1),
      reason: "ui_paused_resume(" + String(pause.source || "paused") + ",gameSpeed=" + speedText + ")",
      say: "游戏被暂停了，先恢复 1 倍速"
    };
  }

  const popup = blockingPopup(raw);
  if (!popup) {
    // 一切正常：把限流账本清干净，免得下次真要动手时被上一次的计数挡住。
    uiClear(mem);
    return null;
  }
  const action = uiCloseAction(popup.windowId);
  if (!action) return null; // windowId 读不到：降级为不动作。
  const key = "close:" + popup.windowId;
  if (!uiReady(mem, clock, key)) return null;
  uiNoteTry(mem, clock, key);
  return {
    interrupt: false,
    action: action,
    reason: "ui_close_popup(" + popup.windowId + "," + String(popup.why || "popup") + ")",
    say: "关掉挡住操作的弹窗「" + String(popup.className || popup.windowId) + "」"
  };
}

/**
 * 给感知层 / 摘要用的一小份快照（纯读，不发动作）。
 * 每项都可能为 null / false —— 调用方据此拼一句人话就行。
 */
export function uiBrief(raw) {
  const ui = uiState(raw);
  const pause = pausedInfo(raw);
  const popup = blockingPopup(raw);
  return {
    known: ui.known,
    paused: pause.paused === true,
    gameSpeed: pause.gameSpeed,
    pauseSource: pause.source,
    blocker: popup === null ? null : popup.windowId,
    blockerWhy: popup === null ? null : popup.why,
    guideHint: ui.guideHint === true
  };
}

export const UI_CONSTANTS = {
  MIN_WIDTH: MIN_WIDTH,
  MIN_HEIGHT: MIN_HEIGHT,
  MIN_AREA: MIN_AREA,
  UI_RETRY_MS: UI_RETRY_MS,
  UI_MAX_TRIES: UI_MAX_TRIES
};
