/**
 * Walking without a goal.
 *
 * 以前的毛病一：只要北面有墙就每帧推一次 nav_head 向东，不管身体是不是正被技能驱动着，
 * 技能永远走不完一趟（日志里全是 cancelled）。→ 有人持有意图就完全不插手。
 *
 * 以前的毛病二：真有僵尸逼近时，这里发的是「nav_head dist 4 run:false」——
 * 和 guard（dist 6）、tactics（dist 16）方向算法还各不相同，4Hz 互相取消，
 * 而且走路速度还关着跑步。僵尸贴脸时这是一张废票。
 * → 现在唯一来源是 lib.flee：同一份方向、同一个落点、同样关掉导航护栏，
 *   哪怕这一票和 guard 同时下发，也是续租同一个意图，不会互相打断。
 */

function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  const hostile = Number(threats.hostileNearest);
  if (Number.isFinite(hostile)) return hostile;
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") return shared.nearestOf(raw);
  const nearest = Number(threats.nearest);
  return Number.isFinite(nearest) ? nearest : Infinity;
}

function activeIntent(raw) {
  const control = (raw && raw.control) || {};
  if (!control.intent) return null;
  return control.intent;
}

/** 撤离动作：唯一来源 lib.flee。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const dir = lib.awayFrom({ x: Number(state.x) || 0, y: Number(state.y) || 0 }, zombies, "N");
  const text = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };
  return {
    name: "nav_goto",
    params: {
      x: Math.round((Number(state.x) || 0) + (lib.unitVector(dir).x * 20)),
      y: Math.round((Number(state.y) || 0) + (lib.unitVector(dir).y * 20)),
      z: Number(state.z) || 0,
      run: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false
    }
  };
}

export function step(view, raw, mem) {
  const intent = activeIntent(raw);

  const nearest = nearestHostile(view, raw);

  // 意图正在执行、且场上还算安静：绝不插手，让技能把这一趟走完。
  if (intent && nearest > 2.5) return { action: null, reason: "yield_to_intent" };

  if (nearest < 3.5) {
    return {
      action: fleeAction(raw),
      reason: "threat_on_the_way"
    };
  }

  return { action: null, reason: "path_clear" };
}
