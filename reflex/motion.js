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
 * ── 第 17 代：动作落地保护 —— 一次搬运必须能跑完 ────────────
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
 * → 在所有会返回 action 的分支**之前**加一条提前返回。
 *
 * ── 第 18 代：近战保护 —— 斧头砍下去的时候不许喊逃 ────────────
 * 第 7 代整代遥测：满耐久单手斧（10/10，近战均伤 1.5）在手上整整 60 分钟，击杀 0 只。
 * 现场签名：
 *   · 僵尸贴到 0.46 / 0.91 米、meleeReachable 变为 true；
 *   · 引擎自己开始挥砍，currentActions 里出现 zombie_at_arm / critical_melee_escape；
 *   · 而本反射因为 nearest < 3.5 每 250ms 下发一条撤离令，把那一刀 preempt 成 cancelled；
 *   · 结果人一直退、僵尸一直追、刀一次也没落下去，最后被咬颈从 50% 掉到 0。
 * 落地保护（第 17 代）只认搬运 / 握武器 / 开门，唯独没认近战 —— 而近战恰恰是最需要
 * 「这一帧别插嘴」的动作：一次挥砍约半秒，被顶掉一次就等于白挨一次咬。
 * → 加 MELEE_ACTION_HINT，身体正在挥砍时本帧直接闭嘴。
 *   刻意不把「僵尸在靠近」这类描述性状态算进来（那会让反射长期静音），
 *   只认真正在执行的攻击动作名。
 *
 * ── 第 19 代：只盯 currentActions 还不够，那一刀常常还挂在历史里 ────
 * 第 18 代只扫 currentActions。可挥砍是半秒级的短动作，4Hz 的采样里经常
 * 「刚发起 → 下一帧已经被顶掉」，于是在两帧之间它只出现在 recentActions 里，
 * 第 18 代就整段都看不见它，照样每 250ms 喊一次逃。
 * 第 7 代的签名正是这样：僵尸距离在 0.54m ~ 6.85m 之间反复摆动 15 分钟却始终不死。
 * → 一、挥砍判据扩到 state.currentActions **或** recentActions 最近 2 条，
 *      且那条记录的 outcome 未结束（cancelled / aborted / preempted 不算「正在挥」，
 *      没有 outcome 字段的按「还在跑」处理）。
 *   二、动作名补全：zombie_at_arm / ISMeleeAction / ISAttackAction / ISMeleeAttack /
 *      critical_melee_escape。
 *   三、唯一例外：血量 ≤ 15 **且** 2.5 格内被 ≥ 2 只僵尸围住 —— 那时逃跑优先。
 *      距离只认真正的 number（Number(null) === 0 的老债不许再犯）。
 *   四、带 12 秒卡死保护：同一条挥砍记录挂过 12 秒还没变，就不再为它静音整个反射。
 *   五、只屏蔽「动作」，不屏蔽「有僵尸靠近」这类描述 —— 否则整段交战都被静音，那是另一种死法。
 *
 * ── 第 20 代（本次）：光着脚一样逃，但不许全速跑 ────────────────
 * 现场实测：这一代从 100% 掉到 93.9%，injuries 里 Foot_L（health 90.87 / pain 7.04）
 * 与 Foot_R（health 82.95 / pain 4.52）双双 scratched = true，状态被系统标成
 * 「赤脚磨伤(只能慢走)」，而 state.shoesCondition 是 null —— 鞋根本没有。
 * 死法与第 10 代一模一样：光脚跑 → 脚磨烂 → 只能慢走 → 僵尸贴住 → 空手被咬死。
 * 病因就在本文件这几行：撤离动作一律带着 lib.flee 的 run:true，
 * 脚上什么都没穿也照跑不误，每跑一步就加深一次伤口。
 * → 一、撤离动作一律过 walkOnly()：lib.dressing.barefootOf(raw) 为真时把 run 降成 false，
 *      并把原因写进 reason（flee_walk_barefoot），观众看得见这不是懒，是在护脚。
 *   二、**绝不因此不逃**：动作名、方向、落点一字不动，只把速度改慢 ——
 *      第 4/6 代那种「换了一道令、身体原地打转」绝不许重演。
 *   三、唯一例外：血量 ≤ 30（tactics / guard 同口径）时仍然全速跑。
 *      脚磨烂是慢性死，被咬到 30% 以下再慢走就是当场死。
 */

/**
 * 「落地型」动作：搬一件东西进背包、把武器握到手上、开一扇门。
 * 这几件事都需要约 1 秒不被打断，被顶掉一次就等于白干一次。
 */
const LANDING_ACTION_HINT = /ISInventoryTransferAction|ISEquipWeaponAction|InventoryTransfer|EquipWeapon|ISOpenCloseDoor|OpenCloseDoor/i;
/** 已经结束的 outcome：这些不是「正在做」，不该再为它让路。 */
const SETTLED_OUTCOME = /done|complet|cancel|abort|fail|interrupt|reject|releas|preempt|supersed|replac/;
/** 只回看最近两条动作记录：更早的跟此刻手上的活无关。 */
const RECENT_WINDOW = 2;
/** 逃生例外：真实威胁这么近 + 血这么低，才允许打断一次搬运。 */
const ESCAPE_RANGE = 2.5;
const ESCAPE_HEALTH = 20;
/** 近战闸门的例外单独一组数字：血 ≤ 15 且 2.5 格内 ≥ 2 只，才把这一刀放下先逃。 */
const MELEE_ESCAPE_HEALTH = 15;
const SURROUND_RANGE = 2.5;
const SURROUND_MIN = 2;
/** 卡死保护：同一条「在飞」的记录挂过这么久还没变，就不再为它静音。 */
const LANDING_GRACE_MS = 12000;
const MELEE_GRACE_MS = 12000;
/** 4Hz 一帧约 250ms：拿不到毫秒时钟时，用桥的 frame 折算一个。 */
const FRAME_MS = 250;

/**
 * 光脚护栏（第 20 代）：光着脚撤离时只许慢走。
 * 血掉到这个值以下就不再护脚 —— 那时被咬死的风险已经高过磨脚。
 * 30 与 reflex/guard.js、reflex/tactics.js 的濒死线同口径，别各写一个数。
 */
const BAREFOOT_RUN_HEALTH = 30;

/**
 * 「正在挥砍」的动作名特征。
 * 只认引擎真的在执行的攻击动作，不认「有僵尸靠近」这类描述性状态 ——
 * 后者会让人在整段交战里都被静音，那是另一种死法。
 */
const MELEE_ACTION_HINT = /zombie_at_arm|ISMeleeAttack|ISMeleeAction|ISAttackAction|MeleeAttack|critical_melee_escape/i;

/**
 * 「这条动作在飞多久了」的观测记忆。
 * 热加载会清空它，代价只是重新起算 12 秒，不会退化成永久静音。
 */
const landingTrace = { sig: null, at: 0 };
/** 近战闸门单独一份指纹：挥砍和搬运互不干扰。 */
const meleeTrace = { sig: null, at: 0 };

function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  // 只有真正的有限数字才算数：null / undefined 绝不能经 Number() 变成 0。
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    return threats.hostileNearest;
  }
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") return shared.nearestOf(raw);
  return Infinity;
}

function activeIntent(raw) {
  const control = (raw && raw.control) || {};
  if (!control.intent) return null;
  return control.intent;
}

/** 只认「真的是个数字」的字段：Number(null) === 0 的老债不许再犯一次。 */
function realNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function bodyHealthOf(raw) {
  const state = (raw || {}).state || {};
  const body = realNumber(state.bodyHealth);
  if (body !== null) return body;
  return realNumber(state.health);
}

/* ── 光脚护栏（第 20 代）─────────────────────────────────────── */

/**
 * 现在是不是光着脚。唯一口径在 lib.dressing.barefootOf；
 * 取不到那个模块时用同一套判据兜底（shoesCondition === null 或 state.barefoot === true）。
 * 字段整个缺失不算光脚 —— 缺数据不许凭空把人降成慢走。
 */
function barefootNow(raw) {
  const shared = lib.dressing;
  if (shared && typeof shared.barefootOf === "function") return shared.barefootOf(raw) === true;
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return true;
  return state.shoesCondition === null;
}

/**
 * 这一帧要不要把撤离降成慢走：光脚，而且血还没掉到「不跑就死」那一档。
 * 血量读不到时按「要护脚」处理：磨烂脚是确定的伤害，被咬是不确定的。
 */
function walkOnlyNow(raw) {
  if (!barefootNow(raw)) return false;
  const health = bodyHealthOf(raw);
  if (health !== null && health <= BAREFOOT_RUN_HEALTH) return false;
  return true;
}

/**
 * 把一条移动动作的 run 降成 false。动作名、方向、落点、护栏开关一律不动 ——
 * 只改速度，绝不换动作：换动作等于换意图，那正是第 4/6 代原地打转的起因。
 * nav_* 的 run 在 params 上；技能自己的导航可能再包一层 params.params.run。
 */
function walkAction(action) {
  if (!action || typeof action !== "object") return action;
  const params = action.params;
  if (!params || typeof params !== "object") return action;
  const inner = params.params;
  const innerRuns = inner && typeof inner === "object" && inner.run === true;
  if (params.run !== true && !innerRuns) return action;
  const next = Object.assign({}, params, { run: false });
  if (innerRuns) next.params = Object.assign({}, inner, { run: false });
  return { name: action.name, params: next };
}

/** 撤离动作：唯一来源 lib.flee。 */
function fleeAction(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.action === "function") return shared.action(raw);
  const state = (raw || {}).state || {};
  const zombies = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  const dir = lib.awayFrom({ x: Number(state.x) || 0, y: Number(state.y) || 0 }, zombies, "N");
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

/**
 * 本帧的撤离动作 + 该写进 reason 的标签。
 * 光脚时只把速度改成慢走，方向与落点原样保留：先活着走开，再谈脚。
 */
function pacedFlee(raw, reason) {
  const action = fleeAction(raw);
  if (!action) return { action: null, reason: reason };
  if (!walkOnlyNow(raw)) return { action: action, reason: reason };
  return { action: walkAction(action), reason: reason + "_barefoot" };
}

/* ── 动作落地保护（第 17 代）─────────────────────────────────────── */

/**
 * 一条动作记录（字符串或对象）里的文字。
 * currentActions / recentActions 的元素形状不稳定（可能是 "ISInventoryTransferAction"
 * 这样的字符串，也可能是 { type / name / actionType } 这样的对象），所以把所有字符串字段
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

function labelOf(entry) {
  return typeof entry === "string" ? entry : actionText(entry);
}

/** 列表里（currentActions）有没有正在跑的落地型动作。 */
function landingInList(list) {
  for (const entry of lib.asList(list)) {
    if (!entry) continue;
    if (LANDING_ACTION_HINT.test(labelOf(entry))) return true;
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
 * 现场签名是「walk 与 transfer 在同一个 tick 双双 cancelled」——
 * 那说明它被打断了，不是正在跑，所以 cancelled 不算在飞。
 */
function recentLandingInFlight(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (!LANDING_ACTION_HINT.test(labelOf(entry))) continue;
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

/**
 * 真实威胁的最近距离（格），一只都没有时 Infinity。
 * 直接从 raw 算，不经过上面的距离判定 —— 这条保护要能扛住上层数值再出错一次。
 */
function realNearestHostile(raw) {
  const state = (raw || {}).state || {};
  let best = Infinity;
  for (const zombie of lib.asList(state.nearestZombies)) {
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

/* ── 近战保护（第 18/19 代）──────────────────────────────────────── */

/** currentActions 里有没有一条真正的挥砍。 */
function meleeInList(list) {
  for (const entry of lib.asList(list)) {
    if (!entry) continue;
    if (MELEE_ACTION_HINT.test(labelOf(entry))) return true;
  }
  return false;
}

/**
 * 最近两条历史里，有没有一条挥砍还没结束（第 19 代）。
 * 挥砍是半秒级的短动作，4Hz 采样里常常只来得及出现在 recentActions 里；
 * cancelled / aborted / preempted 说明它已经被人顶掉了，不算「正在挥」；
 * 没有 outcome 的记录（或字符串记录）一律当作还在跑 —— 宁可多让一帧，也别把刀拉走。
 */
function recentMeleeInFlight(raw) {
  const state = (raw || {}).state || {};
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (!MELEE_ACTION_HINT.test(labelOf(entry))) continue;
    if (typeof entry !== "object") return true;
    const outcome = String(entry.outcome || entry.status || "").toLowerCase();
    if (outcome === "" || !SETTLED_OUTCOME.test(outcome)) return true;
  }
  return false;
}

/** 动作列表 + 最近两条的指纹，用来判断「是不是同一条挥砍挂住了」。 */
function meleeSignature(raw) {
  const state = (raw || {}).state || {};
  let text = "";
  for (const entry of lib.asList(state.currentActions)) {
    if (!entry) continue;
    text += "|c:" + labelOf(entry);
  }
  const recent = lib.asList(state.recentActions);
  const from = recent.length > RECENT_WINDOW ? recent.length - RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|r:" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionText(entry);
    } else {
      text += "|r:" + String(entry);
    }
  }
  return text;
}

/** 身体此刻是不是正在挥砍。带 12 秒卡死保护，不会把反射永久静音。 */
function meleeBusy(raw) {
  const state = (raw || {}).state || {};
  const current = meleeInList(state.currentActions);
  const recent = current ? false : recentMeleeInFlight(raw);

  if (!current && !recent) {
    meleeTrace.sig = null;
    meleeTrace.at = 0;
    return false;
  }

  const sig = (current ? "cur:" : "rec:") + meleeSignature(raw);
  const clock = landingClockOf(raw);

  if (meleeTrace.sig !== sig || !(clock > 0) || !(meleeTrace.at > 0) || clock < meleeTrace.at) {
    meleeTrace.sig = sig;
    meleeTrace.at = clock > 0 ? clock : 0;
    return true;
  }
  if (clock - meleeTrace.at > MELEE_GRACE_MS) return false;
  return true;
}

/** 2.5 格内被几只真实威胁围着。只认 hostile 标记与真正的 number 距离。 */
function surroundedCount(raw) {
  const state = (raw || {}).state || {};
  let count = 0;
  for (const zombie of lib.asList(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = realNumber(zombie.distance);
    if (distance !== null && distance <= SURROUND_RANGE) count += 1;
  }
  return count;
}

/**
 * 这一帧要不要为「正在挥的那一刀」闭嘴。
 * 返回 true 就是「本帧绝不发 nav_* / combat_stance」。唯一例外：
 * 血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住 —— 那时这一刀已经救不了命，逃跑仍然优先。
 */
function meleeGate(raw) {
  if (!meleeBusy(raw)) return false;
  const health = bodyHealthOf(raw);
  if (health !== null && health <= MELEE_ESCAPE_HEALTH && surroundedCount(raw) >= SURROUND_MIN) {
    return false;
  }
  return true;
}

export function step(view, raw, mem) {
  // 0a) 近战保护：斧头已经砍下去的时候，这一帧谁也不许喊逃。
  //     第 7 代的现场：满耐久单手斧在手 60 分钟、击杀 0，
  //     那一刀只来得及出现在 currentActions / recentActions 的一两帧里，
  //     就被这里的撤离令顶成 cancelled。
  if (meleeGate(raw)) return { action: null, reason: "melee_action_in_flight" };

  // 0b) 动作落地保护：搬一件东西 / 握一把武器 / 开一扇门要约 1 秒不被打断。
  //     这一条排在所有会返回 action 的分支之前，并且自己直接读 raw。
  if (landingGate(raw)) return { action: null, reason: "inventory_action_in_flight" };

  const intent = activeIntent(raw);

  const nearest = nearestHostile(view, raw);

  // 意图正在执行、且场上还算安静：绝不插手，让技能把这一趟走完。
  if (intent && nearest > 2.5) return { action: null, reason: "yield_to_intent" };

  if (nearest < 3.5) {
    // 光着脚：撤离动作照发，但只许慢走（flee_walk_barefoot），
    // 除非血已经掉到 ≤ 30 —— 那时被咬死的风险高过磨脚，全速跑。
    const paced = pacedFlee(raw, "threat_on_the_way");
    if (!paced.action) return { action: null, reason: "no_real_threat" };
    return {
      action: paced.action,
      reason: paced.reason
    };
  }

  return { action: null, reason: "path_clear" };
}

export const CONSTANTS = {
  ESCAPE_RANGE: ESCAPE_RANGE,
  ESCAPE_HEALTH: ESCAPE_HEALTH,
  LANDING_GRACE_MS: LANDING_GRACE_MS,
  MELEE_GRACE_MS: MELEE_GRACE_MS,
  MELEE_ESCAPE_HEALTH: MELEE_ESCAPE_HEALTH,
  SURROUND_RANGE: SURROUND_RANGE,
  SURROUND_MIN: SURROUND_MIN,
  BAREFOOT_RUN_HEALTH: BAREFOOT_RUN_HEALTH
};
