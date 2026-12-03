/**
 * lib/reach.js —— 「贴身硬线」1.7 米的唯一家（第 60 代）。
 *
 * ── 这个数字为什么要单独有一个家 ──────────────────────────────
 * 第 58 代最后 11 秒的死法是一条**活锁**：
 *   1.37m 发 nav_head run:true → 0.93m 发 combat_stance → 1.55m 又发 nav_head →
 *   0.45m 又发 combat_stance，两条分支每 1~1.5 秒互相 abort 一次，
 *   clear_pocket 的相序永远从头再来，一次都没跑完，流血 1 → 5 处流死。
 *
 * 活锁有**两个来源**，都在反射层抢方向盘：
 *   · reflex/guard.js 的默认撤离分支（1.7 米内还在发 nav_head）；
 *   · reflex/tactics.js 的规则 ①②（被围 ≥2 只 / 低血 / 有未包扎流血 → 不论距离先跑）。
 * 第 59 代把 guard 那一侧改成「ARM_REACH 圈内只返回 combat_stance」，
 * 第 60 代要把 tactics 那一侧也堵上。两边要划同一条线，就必须拿**同一个数**去划 ——
 * 否则 1.6 / 1.7 之间又会裂出一条「谁都不管」的缝，活锁原样回来。
 *
 * ── 为什么数字住在 lib，而不是让 tactics 从 guard 里读 ──────────────
 * 沙盒拒绝 import / require，反射模块之间也没有互相 import 的通道
 * （reflex/*.js 之间唯一的共享通道是 mem 账本，那是给状态与帧号用的，不该拿它传常量）。
 * 所以跨模块共享的常量只有一个合法的家：**扁平的 lib 命名空间**
 * （全仓教训见 knowledge/lib_namespace.md：lib.weapon / lib.doors / lib.stamina 这类
 *   子盒子从来不存在，导出一律直接挂在 lib 顶层，调用方写 lib.armReach() / lib.ARM_REACH）。
 *
 * 于是本文件就是那条硬线的唯一一份数字：
 *   · reflex/guard.js   —— ARM_REACH（= CONSTANTS.ARM_REACH）取自 lib.armReach()，
 *                          它是「贴身圈内只发 combat_stance」的边界；
 *   · reflex/tactics.js —— 同一个值判「贴身圈内一律不发 nav_head，方向盘让给 guard」。
 * 改这里就是改两边，两个数字从此不可能漂开。
 *
 * 纯常量 + 两个纯函数：不读时钟、不碰身体、不写记忆，4Hz 里就是一次字段读取。
 */

/**
 * 贴身硬线（米）：最近的真威胁到这个距离以内，方向盘只归 combat_stance，
 * **任何反射都不许再发 nav_head**（冲刺在贴身圈净位移为 0，还会 abort 掉正在跑的姿态，
 * 第 54/55/57/58 代各验证一次）。
 */
export const ARM_REACH = 1.7;

/** 同一个数字的函数形态 —— 调用方不必关心它是常量还是会变成配置。 */
export function armReach() {
  return ARM_REACH;
}

/**
 * 最近距离是不是已经进到贴身圈里。
 *
 * 距离读不到（null / undefined / NaN / 空串）一律 false：**缺数据不许假装贴身**
 * —— 那会让上方技能在没有任何僵尸时被钉住；也不许假装安全 —— 那是两边各自的事。
 * 这里只回答一个确定的问题：「这个数确定落在 1.7 米以内吗」。
 */
export function inArmBand(distance) {
  if (typeof distance === "number") return Number.isFinite(distance) && distance <= ARM_REACH;
  if (typeof distance === "string") {
    const text = distance.trim();
    if (text === "") return false;
    const value = Number(text);
    return Number.isFinite(value) && value <= ARM_REACH;
  }
  return false;
}
