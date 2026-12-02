/**
 * Walking without a goal.
 *
 * 以前的毛病：只要北面有墙就每帧推一次 nav_head 向东，不管身体是不是正被技能驱动着。
 * 结果搬运/走路的动作被逐帧打断，日志里全是 cancelled —— 技能永远走不完一趟。
 *
 * 现在：有人持有意图（技能正在干活）就完全不插手；只在真有僵尸逼近、且没有意图时让开路。
 */

function nearestThreat(view) {
  const threats = (view && view.signals && view.signals.threats) || {};
  return typeof threats.nearest === "number" ? threats.nearest : Infinity;
}

function activeIntent(raw) {
  const control = (raw && raw.control) || {};
  if (!control.intent) return null;
  return control.intent;
}

function retreatDirection(raw) {
  const state = (raw && raw.state) || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  return lib.awayFrom({ x: Number(state.x) || 0, y: Number(state.y) || 0 }, zombies, "N");
}

export function step(view, raw, mem) {
  const intent = activeIntent(raw);
  if (intent) return { action: null, reason: "yield_to_intent" };

  const nearest = nearestThreat(view);

  if (nearest < 3.5) {
    return {
      action: { name: "nav_head", params: { dir: retreatDirection(raw), dist: 4, run: false } },
      reason: "threat_on_the_way"
    };
  }

  return { action: null, reason: "path_clear" };
}
