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
 *
 * ── 第 17 代：动作落地保护 —— 一次搬运必须能跑完 ────────────────────
 * 现场铁证：
 *   · state.recentActions 里 ISWalkToTimedAction 与 ISInventoryTransferAction
 *     在**同一个 tick**（143211）双双 cancelled —— 这就是 preempt 的签名；
 *   · control.intent 恒为 {kind:"navigate",stance:"head",anchor:{dir:"W",dist:16},
 *     params:{run:true}}，seq 已涨到 4323；
 *   · 而最近僵尸在 20.79 米、targetsPlayer 全为 false，一只真实威胁都没有。
 * 也就是说：本反射每 250ms 下发一条「该逃了」，把刚下单的搬运顶掉。
 * 实测连续 28 次 ISInventoryTransferAction 全部 cancelled，
 * 人站在货架 0.18 格、手边就是满耐久单手斧，却空手流到 50% 血。
 * 搬一件东西 / 握一把武器需要约 1 秒不被打断，这 1 秒里谁也不许开火。
 * → 在所有会返回 action 的分支**之前**加一条提前返回：
 *     state.currentActions、control.intent，或者 state.recentActions 最近 2 条里
 *     有 ISInventoryTransferAction / ISEquipWeaponAction 且 outcome 还不是 done/cancelled
 *     → { action: null, reason: "inventory_action_in_flight" }，本帧不下发任何动作。
 *   唯一例外：真实威胁 ≤ 2.5 格**且** state.bodyHealth ≤ 20 —— 那时逃命优先。
 *   带 12 秒卡死保护：同一条「在飞」的记录挂过 12 秒还没变，说明它自己卡死了，
 *   不能再为它把整个反射静音（否则一次卡死的搬运就能让人永远不逃）。
 *
 * ── 第 18 代：两个假警报，一条真事故 ────────────────────────────────
 * 现场证据：三只僵尸全部 targetsPlayer:false / sameBuilding:false /
 *   sameRoom:false / meleeReachable:false / visible:false（最近 10.69 米）；
 *   lib.threats.hostileOf 返回空数组，lib.flee.nearestOf = Infinity，
 *   lib.flee.shouldFlee = false，lib.flee.action 必然返回 null。
 *   可 control.events 里 navigate/goto 仍然每 200ms 一条（seq 9333→9336），
 *   而且落点「差 0.45 格穿门」—— nav_failed unreachable，blockedEdges 全是 door_blocked。
 * 根因两条，都在这一个文件里：
 *   一、nearestHostile 写的是 `const hostile = Number(threats.hostileNearest)`。
 *      signals.threats.hostileNearest 在没有真实威胁时是 **null**，
 *      而 Number(null) === 0 是有限数 —— 于是「附近没有威胁」被读成「僵尸在 0 米」，
 *      `nearest < 3.5` 恒真，每帧都返回 fleeAction。
 *   二、lib.flee 在反射沙盒里取不到时，fleeAction 的兜底分支会**无条件**发出
 *      nav_goto —— 这就是每 200ms 一条 navigate/goto 撞在关着的门上的直接来源。
 *      → 兜底分支自己算最近的真实威胁，一只都没有、或最近的那只超过 20 格时返回 null。
 *
 * ── 第 19 代（本次）：假警报清零 + 开门也归落地保护 ──────────────────
 * 现场铁证：state.recentActions 里
 *     seq49 ISWalkToTimedAction cancelled  tick 210688
 *     seq50 ISOpenCloseDoor    cancelled  tick 210688
 *   —— 两条在**同一个 tick** 双双被顶掉，这就是 preempt 的签名：
 *   人正走到门口准备开门，本反射插了一条撤离令，walk 与 door 一起死。
 *   而三只僵尸的 targetsPlayer / meleeReachable / sameRoom 全为 false（最近 6.78 米），
 *   tactics 已升到 v8 不再发令，guard 已正确返回 Infinity —— 剩下的发令者只能是本文件。
 * 改动两条：
 *   一、nearestHostile 的取值链收紧成三级，且**只有真正的有限数字才被采用**：
 *         typeof === "number" && Number.isFinite → 采用；
 *         否则 lib.flee.nearestOf(raw)（唯一真实威胁判据）；
 *         再否则 Infinity（就是「没有威胁」，不再拿隔墙的直线距离凑一个数）。
 *      第 18 代残留的 threats.nearest 兜底被删掉：它是隔墙的直线距离，
 *      6.78 米这种数字虽然暂时不会触发 3.5 格闸门，但一旦有人站近一点，
 *      隔着一堵墙的僵尸又能把整条反射点亮 —— 兜底不该比权威判据更宽松。
 *   二、LANDING_ACTION_HINT 加上 ISOpenCloseDoor：开门和搬东西一样是「约 1 秒不能被打断」
 *      的落地型动作。门口被打断一次 = 白走一趟 + 再撞一次关着的门。
 *      卡死保护、逃生例外（≤2.5 格且血量 ≤20）照旧生效。
 */

/**
 * 「落地型」动作：搬一件东西进背包、把武器握到手上、把门推开/带上。
 * 这三件事都需要约 1 秒不被打断，被顶掉一次就等于白干一次。
 * 第 19 代加入 ISOpenCloseDoor：现场 seq49 walk 与 seq50 openDoor 同 tick 双双 cancelled。
 */
const LANDING_ACTION_HINT = /ISInventoryTransferAction|ISEquipWeaponAction|ISOpenCloseDoor|InventoryTransfer|EquipWeapon|OpenCloseDoor/i;
/** 已经结束的 outcome：这些不是「正在做」，不该再为它让路。 */
const SETTLED_OUTCOME = /done|complet|cancel|abort|fail|interrupt|reject/;
/** 只回看最近两条动作记录：更早的跟此刻手上的活无关。 */
const RECENT_WINDOW = 2;
/** 逃生例外：真实威胁这么近 + 血这么低，才允许打断一次搬运。 */
const ESCAPE_RANGE = 2.5;
const ESCAPE_HEALTH = 20;
/** 卡死保护：同一条「在飞」的记录挂过这么久还没变，就不再为它静音。 */
const LANDING_GRACE_MS = 12000;
/** 4Hz 一帧约 250ms：拿不到毫秒时钟时，用桥的 frame 折算一个。 */
const FRAME_MS = 250;

/**
 * 撤离闸门（第 18 代）：最近的真实威胁超过这么远就不需要逃。
 * 20 格外的僵尸不会咬到人，逃跑令只会把身体从正在做的事上拽下来、
 * 撞在关着的门上（现场：blockedEdges 全是 door_blocked）。
 */
const FLEE_TRIGGER = 20;

/**
 * 「这条动作在飞多久了」的观测记忆。
 * 热加载会清空它，代价只是重新起算 12 秒，不会退化成永久静音。
 */
const landingTrace = { sig: null, at: 0 };

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * 最近的真实威胁距离（格），一只都没有时 Infinity。
 *
 * 判据与 lib.threats.hostileOf 完全一致：追我 / 伸手够得到 / 同楼同屋。
 * 隔墙的直线距离一律不算 —— 现场三只僵尸都在 6.78 米外且全部 visible:false，
 * 把它们当威胁只会让人一直撞门。
 */
function realNearestHostile(raw) {
  const state = (raw || {}).state || {};
  let best = Infinity;
  for (const zombie of listOf(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/**
 * 最近的威胁距离（格）。第 19 代定稿的三级取值链。
 *
 * 老写法 `Number(threats.hostileNearest)` 有一个致命的漏洞：
 * 没有真实威胁时 signals.threats.hostileNearest 是 **null**，
 * 而 Number(null) === 0 是有限数 —— 「附近没有威胁」被读成「僵尸在 0 米」，
 * `nearest < 3.5` 恒真，于是每 200ms 一条逃跑令。null 就是 null，不许变成 0。
 *
 * 取值顺序（只有真正的有限数字才被采用，其余一律往下走）：
 *   1. threats.hostileNearest —— typeof === "number" && Number.isFinite 才要；
 *      null / undefined / "" / NaN / Infinity 全部跳过。
 *   2. lib.flee.nearestOf(raw) —— 唯一的真实威胁判据；它说 Infinity 就是权威答案。
 *   3. Infinity —— 「没有威胁」。
 *      第 18 代残留的 threats.nearest（隔墙直线距离）已删除：
 *      兜底不该比权威判据更宽松，否则一墙之隔的僵尸又能把整条反射点亮。
 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  const hostile = threats.hostileNearest;
  if (typeof hostile === "number" && Number.isFinite(hostile)) return hostile;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const nearestReal = shared.nearestOf(raw);
    if (typeof nearestReal === "number" && Number.isFinite(nearestReal)) return nearestReal;
    // lib.flee 说「一只真威胁都没有」：这就是权威答案，不再用任何数字把它盖掉。
    if (nearestReal === Infinity) return Infinity;
  }

  return Infinity;
}

function activeIntent(raw) {
  const control = (raw && raw.control) || {};
  if (!control.intent) return null;
  return control.intent;
}

/**
 * 撤离动作：唯一来源 lib.flee。
 *
 * 返回 null 的意思是「这一帧根本不该逃」——调用方必须当作不许推身体处理，
 * 绝不能自己补一个默认方向。第 18 代的现场就是兜底分支自己补了方向，
 * 于是每 200ms 一条 nav_goto 撞在关着的门上（nav_failed unreachable）。
 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") {
    const fromShared = shared.action(raw);
    if (fromShared) return fromShared;
    // lib.flee 的闸门说不该逃 —— 照它说的办，不在这里另算一份。
    return null;
  }

  // ── 兜底分支：lib.flee 在反射沙盒里取不到 ──
  // 闸门必须先过：没有真实威胁、或最近的还在 FLEE_TRIGGER 格外，一律不发任何 nav 动作。
  const nearest = realNearestHostile(raw);
  if (!Number.isFinite(nearest) || nearest > FLEE_TRIGGER) return null;

  if (typeof lib.awayFrom !== "function" || typeof lib.unitVector !== "function") return null;
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);
  const dir = lib.awayFrom({ x: Number(state.x) || 0, y: Number(state.y) || 0 }, zombies, "N");
  const unit = lib.unitVector(dir);
  if (!unit) return null;
  return {
    name: "nav_goto",
    params: {
      x: Math.round((Number(state.x) || 0) + (unit.x * 20)),
      y: Math.round((Number(state.y) || 0) + (unit.y * 20)),
      z: Number(state.z) || 0,
      run: true,
      allowHop: true,
      threatGuard: false,
      bleedGuard: false
    }
  };
}

/* ── 动作落地保护（第 17 代，第 19 代扩到开门）───────────────────── */

/**
 * 一条动作记录（字符串或对象）里的文字。
 * currentActions / recentActions 的元素形状不稳定（可能是 "ISInventoryTransferAction"
 * 这样的字符串，也可能是 { seq / type / outcome / tick } 这样的对象），所以把所有字符串字段
 * 都扫一遍；只扫一层、最多 24 个键，4Hz 也不会吃掉 5ms 预算。
 */
function actionText(entry) {
  if (entry === null || entry === undefined) return "";
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object") return "";
  let text = "";
  const keys = Object.keys(entry);
  const limit = keys.length < 24 ? keys.length : 24;
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index];
    const value = entry[key];
    if (typeof value === "string") {
      text += " " + value;
    } else if (typeof value === "number" && /name|type|kind|action/i.test(key)) {
      text += " " + String(value);
    }
  }
  return text;
}

/** 列表里（currentActions）有没有正在跑的落地型动作。 */
function landingInList(list) {
  for (const entry of lib.asList(list)) {
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (LANDING_ACTION_HINT.test(text)) return true;
  }
  return false;
}

/** 这条历史记录的 outcome 是不是「已经结束」。没有 outcome 一律当作还在跑。 */
function settledOutcome(entry) {
  if (!entry || typeof entry !== "object") return false;
  const text = String(entry.outcome || entry.status || "").toLowerCase();
  if (text === "") return false;
  return SETTLED_OUTCOME.test(text);
}

/**
 * 最近两条历史记录里，有没有一条落地型动作还没结束。
 * 现场签名是「walk 与 transfer / walk 与 openDoor 在同一个 tick 双双 cancelled」——
 * 那说明它被打断了，不是正在跑，所以 cancelled 不算在飞。
 */
function recentLandingInFlight(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    const text = typeof entry === "string" ? entry : actionText(entry);
    if (!LANDING_ACTION_HINT.test(text)) continue;
    if (!settledOutcome(entry)) return true;
  }
  return false;
}

/** control.intent 显示身体正在做落地型动作（kind / stance / params 里带名字）。 */
function intentLanding(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const params = intent.params || {};
  const text = String(intent.kind || "") + " " + String(intent.stance || "")
    + " " + actionText(params);
  return LANDING_ACTION_HINT.test(text);
}

/** 这份「在飞」的指纹：同一条记录只要没换过，就不该无限期静音。 */
function landingSignature(list) {
  const items = lib.asList(list);
  const from = items.length > RECENT_WINDOW ? items.length - RECENT_WINDOW : 0;
  let text = "";
  for (let index = from; index < items.length; index += 1) {
    const entry = items[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionText(entry);
    } else {
      text += "|" + String(entry);
    }
  }
  return text;
}

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算（4Hz ≈ 250ms 一帧）。 */
function landingClockOf(raw) {
  const root = raw || {};
  const tick = Number(root.tick);
  if (Number.isFinite(tick) && tick > 0) return tick;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

/**
 * 手上是不是正有一条「搬东西 / 握武器 / 开门」在落地。
 * 带卡死保护：同一条记录挂过 LANDING_GRACE_MS 还没变，说明它自己卡死了，
 * 这时必须放行，否则一次卡死的搬运就能让人永远不敢逃。
 */
function landingBusy(raw) {
  const state = (raw || {}).state || {};
  const current = landingInList(state.currentActions);
  const recent = current ? false : recentLandingInFlight(raw);
  const intent = intentLanding(raw);

  if (!current && !recent && !intent) {
    landingTrace.sig = null;
    landingTrace.at = 0;
    return false;
  }

  const sig = (current ? "cur:" + landingSignature(state.currentActions) : "")
    + "|rec:" + landingSignature(state.recentActions)
    + (intent ? "|int" : "");
  const clock = landingClockOf(raw);

  if (landingTrace.sig !== sig || !(clock > 0) || !(landingTrace.at > 0) || clock < landingTrace.at) {
    landingTrace.sig = sig;
    landingTrace.at = clock > 0 ? clock : 0;
    return true;
  }
  if (clock - landingTrace.at > LANDING_GRACE_MS) return false;
  return true;
}

function bodyHealthOf(raw) {
  const state = (raw || {}).state || {};
  const body = Number(state.bodyHealth);
  if (Number.isFinite(body)) return body;
  const health = Number(state.health);
  return Number.isFinite(health) ? health : null;
}

/**
 * 这一帧要不要为「正在落地的那件东西」闭嘴。
 * 返回 true 就是「本帧绝不下发任何动作」，唯一例外写在下面：
 * 真实威胁 ≤ 2.5 格且 bodyHealth ≤ 20 时，逃命优先于一次搬运。
 */
function landingGate(raw) {
  if (!landingBusy(raw)) return false;
  const nearest = realNearestHostile(raw);
  const health = bodyHealthOf(raw);
  if (nearest <= ESCAPE_RANGE && health !== null && health <= ESCAPE_HEALTH) return false;
  return true;
}

export function step(view, raw, mem) {
  // 0) 动作落地保护：搬一件东西 / 握一把武器 / 开一扇门要约 1 秒不被打断。
  //    第 19 代的现场：seq49 ISWalkToTimedAction 与 seq50 ISOpenCloseDoor
  //    在同一个 tick（210688）双双 cancelled —— 人正走到门口，被一条撤离令顶掉。
  //    这一条排在所有会返回 action 的分支之前，并且自己直接读 raw。
  if (landingGate(raw)) return { action: null, reason: "inventory_action_in_flight" };

  const intent = activeIntent(raw);

  // 第 19 代：nearest 只可能是「真实威胁的有限数字」或 Infinity，绝不再是 null 变的 0。
  const nearest = nearestHostile(view, raw);

  // 意图正在执行、且场上还算安静：绝不插手，让技能把这一趟走完。
  if (intent && nearest > 2.5) return { action: null, reason: "yield_to_intent" };

  if (Number.isFinite(nearest) && nearest < 3.5) {
    const action = fleeAction(raw);
    // 闸门说「没有真威胁」时 action 是 null —— 那这一帧就什么都不发。
    // 绝不把 null 当动作下发：那是每 200ms 一条 nav_goto 撞门的直接来源。
    if (!action) return { action: null, reason: "no_real_threat" };
    return {
      action: action,
      reason: "threat_on_the_way"
    };
  }

  return { action: null, reason: "path_clear" };
}

export const CONSTANTS = {
  ESCAPE_RANGE: ESCAPE_RANGE,
  ESCAPE_HEALTH: ESCAPE_HEALTH,
  LANDING_GRACE_MS: LANDING_GRACE_MS,
  FLEE_TRIGGER: FLEE_TRIGGER
};
