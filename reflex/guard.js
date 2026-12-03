/**
 * reflex/guard.js —— 贴脸保命反射：三件事，每一件都带粘滞，绝不许自己打断自己。
 *
 * ── 第 41 代的死因（这次改动的全部理由）────────────────────────────
 * 遥测：第 1 天 10:31–10:36，一只僵尸稳定贴在 0.28–0.6 米，连咬五秒。
 * 同一段黑盒轨迹里 guard 与 tactics 反复发出**同一条** nav_head（dir 换来换去、dist 6~8），
 * 并且每次都 abort(reflex) 掉上一条「guard preempted a sustained call」再 begin，
 * 结果身体一步都没挪开、厨房刀一刀都没挥，流血从 1 处涨到 7 处（含 Neck），
 * 生命 90% → 46% → 0。核心不是「逃得不够快」，而是**贴脸时逃根本不是选项**：
 * 僵尸咬人时和你同速，你退一步它跟一步，而每一次重发意图都把上一段位移清零。
 * 所以贴脸时只有两条路：
 *   ① 手上有家伙 → 转身打（combat_stance），打出一条缝再退；
 *   ② 空手 → 才退，而且**必须限流**，不许每帧重发把正在跑的移动顶掉。
 *
 * ── 三件事 ────────────────────────────────────────────────────
 * 一、贴脸（< 1.7 米）且有武器：进战斗姿态。
 *    · 两米半内 ≥ 3 只 → peel_retreat（人堆里先剥离退出，别站原地被包夹）；
 *    · 只有 1~2 只 → clear_pocket（清掉门口这一小撮）；
 *    · 同一个姿态已经在跑、且还在粘滞窗口内 → **返回 action: null**，让它打完。
 *      这一条是这次的关键：过去「每帧都重新下命令」等于每帧都把战斗打断一次。
 *    · 连着贴脸超过 20 帧还没脱身 → 强制升级成 peel_retreat（打不动就别恋战）。
 * 二、贴脸且空手：走 lib.flee.action 指的方位，但同一段逃跑限流 3 帧一次。
 * 三、附近干净（最近的真威胁 > 5 米）且在流血、身上有干净敷料、手头没动作 → 包伤口。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能，这里一行都不写。
 */

/** 僵尸进到这个距离（米）= 已经贴脸，逃与打只在这一条线内做决定。 */
const ARM_REACH = 1.7;
/** 两米半内挤着这么多只，就别在原地打了，先剥离退出。 */
const CROWD_RADIUS = 2.5;
const CROWD_LIMIT = 3;
/** 空手逃跑的限流：中间隔几帧才允许重发（4Hz → 3 帧 ≒ 0.75 秒）。 */
const FLEE_COOLDOWN_FRAMES = 3;
/** 战斗姿态的粘滞窗口：同一个姿态在跑就不打扰它。 */
const STANCE_STICKY_FRAMES = 12;
/** 连着贴脸这么多帧还脱不了身，就从「清门口」升级成「剥离退出」。 */
const ESCALATE_FRAMES = 20;
/** 包扎伤口的安静门槛（米）：真威胁比这更近时不蹲下来包。 */
const TREAT_CLEAR_DIST = 5;

function threatsOf(view) {
  return (view && view.signals && view.signals.threats) || {};
}

/** 最近的真威胁（米）；口径全仓唯一一份在 lib/threats / lib/flee，这里只问不自己判。 */
function nearestHostile(view, raw) {
  const threats = threatsOf(view);
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  return lib.flee && typeof lib.flee.nearestOf === "function" ? lib.flee.nearestOf(raw) : Infinity;
}

/** 某个半径里挤着几只真威胁：贴脸时用它决定「打」还是「剥离」。 */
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

/** 手上拿的是什么（空串 = 空手）。只认 state.equippedWeapon，不猜。 */
function weaponName(raw) {
  const weapon = raw && raw.state && raw.state.equippedWeapon;
  if (!weapon || typeof weapon !== "object") return "";
  const name = String(weapon.name || weapon.fullType || "");
  return name;
}

/** 当前战斗姿态（cerebellum 写下的真实值）；取不到给空串。 */
function runningStance(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/** 帧号：control.frame 优先，取不到就 NaN（粘滞逻辑会退回「只比姿态、不比起止帧」）。 */
function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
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

/**
 * 贴脸：打还是退。返回 { reason, action }，action 为 null 表示「让正在跑的那个继续」。
 */
function atArmReach(view, raw, memo) {
  const nearest = nearestHostile(view, raw);
  const frame = frameOf(raw);
  const weapon = weaponName(raw);

  // ① 有武器：转身打。这是第 41 代死掉的那条分支 —— 过去这里只会逃。
  if (weapon !== "") {
    const contact = Number(memo && memo.guardContact);
    const contactFrames = Number.isFinite(contact) && contact > 0 ? contact + 1 : 1;
    if (memo) memo.guardContact = contactFrames;

    const crowd = hostilesWithin(raw, CROWD_RADIUS);
    let stance = crowd >= CROWD_LIMIT ? "peel_retreat" : "clear_pocket";
    if (contactFrames >= ESCALATE_FRAMES) stance = "peel_retreat";

    const running = runningStance(raw);
    const lastFrame = Number(memo && memo.guardStanceFrame);
    const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
      ? true
      : frame - lastFrame >= STANCE_STICKY_FRAMES;

    // 同一个姿态已经站住了，而且还在粘滞窗口内：一个字都别说，让它打完。
    if (running === stance && !fresh) return { reason: "", action: null };
    if (running === stance && Number.isFinite(contact) && contact > 0) {
      return { reason: "", action: null };
    }

    if (memo) {
      memo.guardStance = stance;
      memo.guardStanceFrame = frame;
    }
    return {
      reason: "zombie_at_arm_fight",
      action: { name: "combat_stance", params: { stance: stance } }
    };
  }

  // ② 空手：只能退，但必须限流 —— 每帧重发会把正在跑的移动顶掉，身体一步都挪不动。
  const frame4 = frameOf(raw);
  const lastFlee = Number(memo && memo.guardFleeFrame);
  if (Number.isFinite(frame4) && Number.isFinite(lastFlee) && frame4 - lastFlee < FLEE_COOLDOWN_FRAMES) {
    return { reason: "", action: null };
  }
  const flee = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
  if (!flee) return { reason: "", action: null };
  if (memo) memo.guardFleeFrame = frame4;
  return { reason: "zombie_at_arm", action: flee };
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
    // 姿态已在跑 / 逃跑正在限流窗口里：交回上层，别再抢。
    return { interrupt: false, reason: decision.reason, action: null };
  }

  // 离开贴脸区：把贴脸计数清零，下一次贴上来重新从 1 数起。
  if (memo.guardContact !== undefined) memo.guardContact = 0;

  if (!busyActions && hasBleeding(view) && nearest > TREAT_CLEAR_DIST && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}
