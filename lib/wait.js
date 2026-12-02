/**
 * 安全等待：让时间流逝，但**不碰身体**。
 *
 * ── 这个文件为什么存在 ────────────────────────────
 * 同一类事故已经犯了两次，性质完全一样：
 *   一、脚伤感染、健康掉到 54 时正在包扎，idle 反射在间隙里反复下发 door_toggle，
 *       把 ISApplyBandage 一次次顶掉，recentActions 里全是 cancelled。
 *   二、睡觉时想要“等一帧”，循环里每轮调一次 nav_approach，结果这个移动意图
 *       把睡眠动作顶掉了，recentActions 里全是 ISWaitWhileGettingUp ——
 *       人一次次被自己叫起来，疲劳从 0.79 一路涨到 0.82。
 *
 * 结论很硬：**长时间动作（包扎、睡觉、做饭、读书）进行中，任何下发身体的意图都会打断它。**
 * 所谓“等一帧”不能靠挪一步来实现，只能靠什么都不做。
 *
 * 协程里要推进回合只能 yield 点东西，emit 只打浮字、不碰身体，是唯一安全的等待方式。
 * 所以统一从这里取用，不要再自己写 nav_approach 当 sleep 用。
 */

/** 等待时的浮字，只显示一次，避免刷屏。 */
const QUIET = "";

/**
 * 静默推进 rounds 个回合。body 完全不动。
 * onRound(index) 可选，用来夹带别的只读操作（比如检查状态），但**不要在里面下发身体意图**。
 */
export function* waitQuiet(ctx, rounds, onRound) {
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) {
    if (typeof onRound === "function") onRound(index);
    yield ctx.emit(QUIET, "act");
  }
}

/**
 * 一直等到 condition() 为真或超时，身体不动。
 * 返回 true 表示等到了，false 表示超时/被中止。
 */
export function* waitUntil(ctx, condition, rounds, onTimeout) {
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition()) return true;
    if (typeof onTimeout === "function" && onTimeout(index)) return false;
    yield ctx.emit(QUIET, "act");
  }
  return typeof condition === "function" ? Boolean(condition()) : false;
}

/** 常用条件：睡着了吗 / 疲劳掉了吗 / 动作队列里还有活吗。 */
export function isAsleep(raw) {
  return Boolean(((raw || {}).state || {}).isAsleep);
}

export function actionCount(raw) {
  const actions = ((raw || {}).state || {}).currentActions;
  return Array.isArray(actions) ? actions.length : 0;
}

/** 身体此刻是不是在忙（有动作或正在移动）。判断能不能下发新意图，先用它。 */
export function bodyIsBusy(raw) {
  const state = (raw || {}).state || {};
  if (actionCount(raw) > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  return status !== "" && status !== "idle";
}
