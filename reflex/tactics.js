/**
 * reflex/tactics.js —— 中近距离的「别恋战，拉距离」（第 43 代重写）。
 *
 * ── 这一版要修的账 ─────────────────────────────────────────────
 * 第 43 代末段黑盒轨迹：
 *   [-11.2s] [reflex] tactics -> nav_head {"dir":"W","dist":8,"run":false,"threatGuard":false} (quiet_step_away)
 *   之后僵尸 3.11 → 2.62 → 1.72 → 1.07 米一路追近 —— 步行 8 格从没拉开过，
 *   因为步行速度和普通僵尸持平，而且这一段方向是贴墙的。
 * 更早的版本还在这里下发 combat_stance clear_pocket（3.5 米内有 1~2 只就打），
 * 于是身体被反复拖进近战，站在原地被围殴致死。
 *
 * ── 这一版只做两件事 ───────────────────────────────────────────
 * 一、**永远不进战斗姿态**。打不打、怎么打只由 guard 的严格条件管辖
 *     （血量 > 70、伤口干净、1.7 米内仅一只且已倒地/近战可达）。
 *     tactics 的职责收窄成「还没贴脸时先拉开距离」。
 * 二、**方向看空地**：统一走 lib.flee.escapeDir —— 取 sectors 里
 *     「僵尸最少 + clearDist 最长」的那一扇；2.2 米以内冲刺，之外步行。
 *
 * 定位：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能，这里一行不写。
 */

/** 这条线以内交给人更近的 guard 处理，tactics 不出声，避免两边抢同一条意图。 */
const GUARD_LINE = 2.0;
/** 这条线以内算「附近有威胁」，要拉开。 */
const TACTICS_LINE = 9;

function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  return lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
}

function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

/** 已经有一段移动在跑、而且是朝远离威胁的方向 —— 就别再重发。 */
function movingAlready(raw) {
  const move = raw && raw.state && raw.state.activeMove;
  return Boolean(move && typeof move.status === "string" && move.status !== "idle");
}

export function step(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  if (!Number.isFinite(nearest) || nearest <= GUARD_LINE || nearest > TACTICS_LINE) {
    return { action: null, reason: "no_tactics_needed" };
  }

  // 正在跑一段移动（不论是谁下的）时不要顶掉它 —— 第 41 代就死在反复 abort/begin 上。
  if (movingAlready(raw)) return { action: null, reason: "move_in_progress" };

  const memo = mem || {};
  const frame = frameOf(raw);
  const lastFrame = Number(memo.tacticsFrame);
  if (Number.isFinite(frame) && Number.isFinite(lastFrame) && frame - lastFrame < 6) {
    return { action: null, reason: "tactics_cooldown" };
  }

  const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
  if (!move) return { action: null, reason: "no_escape_dir" };
  memo.tacticsFrame = frame;

  const sprint = Number(move.params && move.params.dist) > 8 ? "wide" : "narrow";
  return { action: move, reason: "open_distance_" + sprint };
}
