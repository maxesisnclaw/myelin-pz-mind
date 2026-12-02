/**
 * 耐力闸门：这一代真正致命的两处死锁之一，判据放在这里，全仓共用一份。
 *
 * ── 现场遥测（铁证）────────────────────────────────────────────
 * endurance 从 0.17 一路掉到 0，然后**连续 40 分钟保持 0**；
 * 同一时间 bodyHealth 稳在 22.7% 不掉（伤口 bleedingTime 已归零、自己停了血），
 * 而护栏每 4 秒下发一次「去找敷料」，把长途 march / nav_goto 一路顶掉
 * （events 里连续 preempted），人在净空 20 格的空地上原地打转，
 * 最后被游荡僵尸追上咬死。
 *
 * 结论很硬：**耐力见底时唯一正确的动作是站着不动等体力回来。**
 * 派一个注定走不动的技能不是救人，是把身体钉在原地，还顺手顶掉别人的令。
 *
 * ── 所以「见底」必须是一个共用判据，不能每个模块自己写一遍 ──────────
 *   · guard  —— 挡掉所有 run_skill 与 nav_*（见 reflex/guard.js 第 12 代）；
 *   · tactics / motion —— 挡住机会性移动，回体力的时候别推人走；
 *   · march  —— 中途停下歇脚，而不是硬把最后一点体力烧光。
 *
 * restUntil 是「至少歇这么久」的窗口：见底时每帧重新续，体力回来了也还留一小段，
 * 免得刚回到 0.15 就又被派出去、再掉回 0 —— 那正是这次死锁的形状。
 *
 * 缺数据（state.endurance 拿不到）时一律返回「没见底」：
 * 把未知当成没体力，会把人永久钉在原地，那是另一种死锁。
 */

/** 耐力低于这个值：不许派任何需要走路或做动作的活。 */
export const MIN_ENDURANCE = 0.15;
/** 见底之后至少歇这么久（毫秒），窗口内不许任何机会性移动。 */
export const REST_MS = 8000;

/** 休息窗口的绝对时刻（毫秒，raw.tick 口径）。0 表示没有窗口。 */
let restUntilMs = 0;

function clockOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

/** 耐力读数：拿不到返回 null（缺数据不等于没体力）。 */
export function enduranceOf(raw) {
  const value = Number(((raw || {}).state || {}).endurance);
  return Number.isFinite(value) ? value : null;
}

/** 同上，但先读感知层已经投影好的 vitals.endurance。 */
export function enduranceOfView(view, raw) {
  const fromView = Number(((view && view.signals && view.signals.vitals) || {}).endurance);
  if (Number.isFinite(fromView)) return fromView;
  return enduranceOf(raw);
}

/** 耐力是不是见底了。minimum 缺省是 MIN_ENDURANCE。 */
export function isExhausted(raw, minimum) {
  const value = enduranceOf(raw);
  const floor = Number.isFinite(Number(minimum)) ? Number(minimum) : MIN_ENDURANCE;
  if (value === null) return false;
  return value < floor;
}

/**
 * 开一个休息窗口：从现在起至少 span 毫秒（不短于 REST_MS）不许机会性移动。
 * 见底时每帧重新调用等于续租，窗口会一直覆盖到体力真的回来。
 * 返回窗口的绝对时刻；没有时钟可用时返回 null（那时只能靠耐力判据）。
 */
export function armRest(raw, span) {
  const clock = clockOf(raw);
  const want = Number(span);
  const length = Math.max(REST_MS, Number.isFinite(want) ? want : 0);
  if (!(clock > 0)) {
    restUntilMs = 0;
    return null;
  }
  restUntilMs = clock + length;
  return restUntilMs;
}

/** 窗口的绝对时刻，没有就是 null。 */
export function restUntil() {
  return restUntilMs > 0 ? restUntilMs : null;
}

/** 窗口还剩多久（毫秒）。没时钟或没窗口就是 0。 */
export function restRemainingMs(raw) {
  const clock = clockOf(raw);
  if (!(clock > 0) || !(restUntilMs > 0)) return 0;
  const left = restUntilMs - clock;
  return left > 0 ? left : 0;
}

/** 窗口还开着吗（窗口过期不算，时钟缺失时也不硬拦）。 */
export function resting(raw) {
  return restRemainingMs(raw) > 0;
}

/** 现在必须歇着吗：窗口开着，或者耐力本身见底。 */
export function mustRest(raw, minimum) {
  return resting(raw) || isExhausted(raw, minimum);
}

/** 现在能不能迈步。给「发不发 nav_*」这类分支用的正着说法。 */
export function canWalk(raw, minimum) {
  return !mustRest(raw, minimum);
}

/** 手动清窗口（例如人已经睡着、体力由别处接管）。 */
export function clearRest() {
  restUntilMs = 0;
}

export const CONSTANTS = {
  MIN_ENDURANCE: MIN_ENDURANCE,
  REST_MS: REST_MS
};
