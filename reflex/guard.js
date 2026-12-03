/**
 * reflex/guard.js —— 贴脸保命反射（第 43 代重写：低血量一律跑，不再站着对打）。
 *
 * ── 这一版要修的账 ─────────────────────────────────────────────
 * 第 41 代：僵尸 0.28–0.6 米连咬 5 秒，guard 每帧重发同一条 nav_head 并 abort 掉
 * 自己正在跑的移动，一步没挪，生命 90% → 0。
 * 第 43 代末段（黑盒轨迹原文）：
 *   [reflex] tactics -> nav_head {"dir":"W","dist":8,"run":false} (quiet_step_away)
 *   僵尸 3.11 → 1.72 → 1.07 米逼近，步行根本没拉开；
 *   [reflex] guard INTERRUPT -> combat_stance {"stance":"clear_pocket"}
 *   然后身体在 0.4~0.5 米原地站了整整 5 秒，伤口 1 → 7 处（含 Neck），
 *   生命 55% → 8%，倒地。中间还 abort 掉了正在跑的 nav_head 和 stop_bleeding。
 *
 * 结论：**低血量时「转身对打」本身就是错的选项**。
 *   煎锅均伤 0.45、冷却长，一只僵尸要三四下才倒；被贴上时打一拳的间隙
 *   足够它咬两口。而伤口每多一处都是永久损失。
 *
 * ── 所以这一版的三条硬规则 ──────────────────────────────────────
 * 一、**能跑就跑**（默认路径）：贴到 2.2 米以内，一律下发一次
 *     `lib.flee.escape` —— run:true、朝最空旷的扇区拉 12 格。
 *     2.2~5 米下发 `lib.flee.retreat`（步行 8 格）。
 *     两条都按 FLEE_COOLDOWN 限流，绝不每帧重发把正在跑的位移顶掉。
 * 二、**只有这一种情况才允许还手**：血量 > 70、伤口干净（没被感染）、
 *     1.7 米内**只有一只**、且它已经倒地或正好在近战距离。
 *     这时才 clear_pocket；一旦它站起来 / 又来一只，立刻退回「跑」。
 * 三、**姿态不再粘着**：同一姿态在跑时只在 STANCE_STICKY 帧内不打扰，
 *     超过就重新评估 —— 过去「姿态在跑就永远返回 null」是把人钉在原地。
 * 另外保留第七件事：附近干净（> 5 米）且在流血、身上有干净敷料时才蹲下包扎。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

/** 僵尸进到这个距离（米）= 已经贴脸。 */
const ARM_REACH = 1.7;
/** 这条线以内一律冲刺脱离（步行拉不开）。 */
const SPRINT_LINE = 2.2;
/** 这条线以内都算要撤离，超过就不动作。 */
const FLEE_LINE = 5;
/** 撤离动作的限流：4Hz → 4 帧 ≒ 1 秒，不重发、不顶掉自己。 */
const FLEE_COOLDOWN_FRAMES = 4;
/** 同一个战斗姿态在这帧数内不打扰，超过就重新评估。 */
const STANCE_STICKY_FRAMES = 8;
/** 允许还手的最低血量。低于它只有一个选项：跑。 */
const FIGHT_MIN_HEALTH = 70;
/** 包扎伤口的安静门槛（米）。 */
const TREAT_CLEAR_DIST = 5;

function threatsOf(view) {
  return (view && view.signals && view.signals.threats) || {};
}

/** 最近的真威胁（米）；口径唯一一份在 lib.threats / lib.flee。 */
function nearestHostile(view, raw) {
  const threats = threatsOf(view);
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  return lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
}

/** 某个半径里挤着几只真威胁。 */
function hostilesWithin(raw, radius) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (zombie) => Boolean(zombie && (zombie.targetsPlayer === true || zombie.meleeReachable === true));
  let count = 0;
  for (const zombie of zombies) {
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance <= radius) count += 1;
  }
  return count;
}

/** 最近那只是一只什么样的僵尸：返回 { distance, knockedDown, meleeReachable } 或 null。 */
function nearestDetail(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (zombie) => Boolean(zombie && (zombie.targetsPlayer === true || zombie.meleeReachable === true));
  let best = null;
  for (const zombie of zombies) {
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (best === null || distance < best.distance) {
      best = {
        distance,
        knockedDown: zombie.knockedDown === true,
        meleeReachable: zombie.meleeReachable === true,
      };
    }
  }
  return best;
}

/** 当前战斗姿态（cerebellum 写下的真实值）；取不到给空串。 */
function runningStance(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/** 帧号：control.frame 优先，取不到就 NaN（粘滞逻辑会退回「不限流」）。 */
function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

function healthOf(view, raw) {
  const rawHealth = Number(raw && raw.state && raw.state.bodyHealth);
  if (Number.isFinite(rawHealth)) return rawHealth;
  const v = Number(view && view.signals && view.signals.vitals && view.signals.vitals.health);
  return Number.isFinite(v) ? v : 100;
}

/** 有没有被感染的伤口（咬伤 / 抓伤感染 / 未包扎的流血）—— 有就说明不能再换伤了。 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  if (injuries.length > 0) {
    return injuries.some((injury) => {
      if (!injury) return false;
      if (injury.woundInfected === true || injury.infected === true) return true;
      if (injury.bleeding === true && injury.bandaged !== true) return true;
      if (injury.bitten === true) return true;
      return false;
    });
  }
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && (w.infected === true || (w.bleeding === true && w.bandaged !== true)));
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((wound) => wound && wound.bleeding === true && wound.bandaged !== true);
}

function hasCleanDressing(raw) {
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  return items.some((item) => {
    const text = String((item && (item.fullType || item.name)) || "");
    return /Bandage|RippedSheets|Sterilized/i.test(text) && !/Dirty/i.test(text);
  });
}

/** 允许还手的唯一情形（见文件头规则二）。 */
function mayTradeBlows(view, raw, crowd) {
  if (crowd > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  const nearest = nearestDetail(raw);
  if (nearest === null) return false;
  return nearest.meleeReachable === true || nearest.knockedDown === true || nearest.distance <= 1.2;
}

/**
 * 贴脸决策。返回 { reason, action }，action 为 null 表示「这一帧什么都不说」。
 */
function atArmReach(view, raw, memo) {
  const frame = frameOf(raw);
  const crowd = hostilesWithin(raw, 2.5);
  const stance = runningStance(raw);

  // 规则二：满足全部条件才允许还手，且姿态粘滞窗口内不重复下发。
  if (mayTradeBlows(view, raw, crowd)) {
    const lastFrame = Number(memo && memo.guardStanceFrame);
    const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
      ? true
      : frame - lastFrame >= STANCE_STICKY_FRAMES;
    if (stance === "clear_pocket" && !fresh) return { reason: "", action: null };
    if (memo) memo.guardStanceFrame = frame;
    return {
      reason: "one_zombie_trade_blows",
      action: { name: "combat_stance", params: { stance: "clear_pocket" } },
    };
  }

  // 规则一（默认路径）：能跑就跑。限流，绝不顶掉自己正在跑的位移。
  const lastFlee = Number(memo && memo.guardFleeFrame);
  if (Number.isFinite(frame) && Number.isFinite(lastFlee) && frame - lastFlee < FLEE_COOLDOWN_FRAMES) {
    return { reason: "", action: null };
  }
  const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
  if (!move) return { reason: "", action: null };
  if (memo) memo.guardFleeFrame = frame;
  return { reason: "zombie_at_arm_escape", action: move };
}

export function step(view, raw, mem) {
  const memo = mem || {};
  const nearest = nearestHostile(view, raw);
  const busyActions = Array.isArray(raw && raw.state && raw.state.currentActions) && raw.state.currentActions.length > 0;

  if (nearest < ARM_REACH) {
    const decision = atArmReach(view, raw, memo);
    if (decision.action !== null) {
      return { interrupt: true, reason: decision.reason, action: decision.action };
    }
    return { interrupt: false, reason: decision.reason, action: null };
  }

  // 2.2~5 米：慢退拉开（不奔跑，不引尸潮），同样限流。
  if (nearest <= FLEE_LINE) {
    const frame = frameOf(raw);
    const lastFlee = Number(memo.guardFleeFrame);
    const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
    if (cooled) {
      const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
      if (move) {
        if (memo) memo.guardFleeFrame = frame;
        return { interrupt: false, reason: "zombie_near_retreat", action: move };
      }
    }
  }

  if (!busyActions && nearest > TREAT_CLEAR_DIST && hasBleeding(view) && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}
