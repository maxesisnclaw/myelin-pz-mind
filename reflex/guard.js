/**
 * reflex/guard.js —— 贴脸保命反射（第 44 代重写：跑不动就换一条路）。
 *
 * ── 这一版要修的账 ─────────────────────────────────────────────
 * 第 41 代：僵尸 0.28–0.6 米连咬 5 秒，guard 每帧重发同一条 nav_head 并 abort 掉
 * 自己正在跑的移动，一步没挪，生命 90% → 0。
 * 第 43 代末段：tactics 给的是 run:false 步行 8 格（拉不开），随后 guard 切
 * clear_pocket，身体在 0.4~0.5 米原地站了 5 秒，伤口 1 → 7 处（含 Neck）。
 * 第 44 代末段（黑盒轨迹原文）：
 *   sectors: N{near 0.46} NE{near 0.81} E{zombies 0, low_fence@4}
 *            SE{near 0.64} S{near 0.11} SW{near 16.98} W{near 0.49} NW{near 9.52}
 *   [-10.0s] guard -> nav_head {"dir":"N","dist":12,"run":true}
 *   [-8.8s..-0.2s] 僵尸 0.5 → 0.24 米一路贴身，人一步没挪，
 *                  伤口 1 → 8 处，生命 100% → 47.3%。
 * 方向选错（挑了正对僵尸的 N）那一层已经在 lib/flee 第 44 代修好。
 * 这一层要修的是**撞墙之后不知变通**：输入没变，escapeDir 的输出就不会变，
 * 于是「方向 N 被挡 → 位置没动 → 再算还是 N」形成一个稳定不动点，
 * 整个 10 秒都在重发同一条跑不动的意图。
 *
 * ── 这一版加了一本「跑不动」的账（stuckDirs）───────────────
 * 一、每次发出撤离意图时，记下 { dir, x, y, frame }。
 * 二、下一次要发撤离时先对账：如果上一脚发出去已经过 STUCK_FRAMES 帧，
 *     而人几乎没挪（< STUCK_MOVE 格）—— 那这个方位就是跑不动的，
 *     记进 memo.guardStuckDirs（带帧号，STUCK_TTL 帧后过期）。
 * 三、撤离方向一律问 lib.flee.escapeRanked(raw, { banned })，按顺序取
 *     第一条没被拉黑的活路。全部拉黑时 lib.flee 会忽略黑名单重排 ——
 *     宁可试一条旧路，也绝不站在原地。
 * 四、账本按帧号过期：换了街区、或者 12 秒（约 48 帧）之后，
 *     不该还因为上一个拐角被挡而绕着某条路走。
 * 五、**重发不等于重新计时**（这一版自查补的漏洞）：撤离意图每 4 帧会被
 *     重发一次续租，如果每次都把记账的帧号刷成新的，elapsed 永远到不了
 *     STUCK_FRAMES，账本一辈子不会触发 —— 那等于这个补丁不存在。
 *     所以同一条方向、同一个出发点（位移仍 < STUCK_MOVE）时**保留最初的
 *     帧号**；只有真的换方向、或者确实挪动了，才重新起算。
 *
 * ── 保留的三条硬规则 ──────────────────────────────────────────
 * 一、能跑就跑（默认路径）：贴到 2.2 米以内冲刺 12 格；2.2~5 米步行 8 格。
 *     两条都按 FLEE_COOLDOWN 限流，不重发、不顶掉自己正在跑的位移。
 * 二、只有这一种情况才允许还手：血量 > 70、伤口干净（没被感染）、
 *     2.5 米内**只有一只**、且它已经倒地或正好在近战距离。
 *     这时才 clear_pocket；一旦它站起来 / 又来一只，立刻退回「跑」。
 * 三、姿态不再粘着：同一姿态在跑时只在 STANCE_STICKY 帧内不打扰。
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

/** 上一脚发出去过了这么多帧，才有资格判断「这一脚是不是跑不动」。 */
const STUCK_FRAMES = 8;
/** 位移少于这么多格 = 这一脚基本没挪（真挡）。 */
const STUCK_MOVE = 1.2;
/** 拉黑的方位在这帧数后过期，免得在别的街区还被旧账拖累。 */
const STUCK_TTL = 48;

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

/** 人在哪一格；取不到返回 null（对账就没法做，宁可不动账本）。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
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
 * 「跑不动」账本的唯一读写口。
 * memo.guardStuckDirs = { N: frameBanned, ... }；memo.guardEscapeAttempt = { dir, x, y, frame }。
 * 账本按帧号过期：帧号取不到时不做任何过期（宁可保守地一直拉黑，也不许回到死循环）。
 */
function stuckBook(memo, raw) {
  const frame = frameOf(raw);
  let book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") {
    book = {};
    memo.guardStuckDirs = book;
  }
  // 过期清理：帧号可用时，太老的条目不认。
  if (Number.isFinite(frame)) {
    for (const dir of Object.keys(book)) {
      const bannedAt = Number(book[dir]);
      if (!Number.isFinite(bannedAt) || frame - bannedAt > STUCK_TTL) delete book[dir];
    }
  }
  return book;
}

/**
 * 对账：上一次撤离意图发出去之后，人到底挪没挪？
 * 挪了 → 清空它的嫌疑；几乎没挪且已过 STUCK_FRAMES 帧 → 把这个方位拉黑。
 * 返回被拉黑的方向（没有就是空串），调用方可据此打一行浮字。
 */
function reconcileStuck(memo, raw) {
  const attempt = memo.guardEscapeAttempt;
  if (attempt === null || typeof attempt !== "object") return "";
  const dir = String(attempt.dir || "");
  if (dir === "") {
    memo.guardEscapeAttempt = null;
    return "";
  }
  const frame = frameOf(raw);
  const here = posOf(raw);
  if (here === null) return "";

  const dx = here.x - Number(attempt.x);
  const dy = here.y - Number(attempt.y);
  const moved = Math.sqrt(dx * dx + dy * dy);
  const elapsed = Number.isFinite(frame) && Number.isFinite(Number(attempt.frame))
    ? frame - Number(attempt.frame)
    : NaN;

  if (moved >= STUCK_MOVE) {
    // 这一脚是真的跑开了：清嫌疑。
    const book = stuckBook(memo, raw);
    delete book[dir];
    memo.guardEscapeAttempt = null;
    return "";
  }
  if (!Number.isFinite(elapsed) || elapsed < STUCK_FRAMES) return "";

  // 发了意图、过了够久、位置还是原地 —— 这个方位跑不动，拉黑换一条。
  const book = stuckBook(memo, raw);
  book[dir] = Number.isFinite(frame) ? frame : 0;
  memo.guardEscapeAttempt = null;
  return dir;
}

/**
 * 发出撤离意图并记账。
 * 关键：**同一条方向、仍然没挪动的重发不许刷新帧号** ——
 * 否则每次续租都把时钟归零，STUCK_FRAMES 永远到不了，账本形同废纸。
 */
function issueEscape(memo, raw, action) {
  const params = (action && action.params) || {};
  const here = posOf(raw);
  const frame = frameOf(raw);
  const book = stuckBook(memo, raw);

  // 从排好序的活路里取第一条没被拉黑的。
  const ranked = lib.flee && typeof lib.flee.escapeRanked === "function"
    ? lib.flee.escapeRanked(raw, { banned: book })
    : [];
  let dir = String(params.dir || "");
  for (const candidate of ranked) {
    if (book[candidate] === true) continue;
    dir = candidate;
    break;
  }

  // 记账：只有换方向、或者确实挪动了，才重新起算时钟。
  if (here !== null) {
    const previous = memo.guardEscapeAttempt;
    const sameDir = previous && typeof previous === "object" && String(previous.dir || "") === dir;
    const stillParked = sameDir
      ? Math.sqrt(
          Math.pow(here.x - Number(previous.x), 2) + Math.pow(here.y - Number(previous.y), 2)
        ) < STUCK_MOVE
      : false;
    if (!stillParked) {
      memo.guardEscapeAttempt = {
        dir: dir,
        x: here.x,
        y: here.y,
        frame: Number.isFinite(frame) ? frame : 0,
      };
    }
  }
  return { name: "nav_head", params: Object.assign({}, params, { dir: dir }) };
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
  const stuck = reconcileStuck(memo, raw);
  const action = issueEscape(memo, raw, move);
  return { reason: stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_at_arm_escape", action: action };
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

  // 2.2~5 米：慢退拉开（不奔跑，不引尸潮），同样限流 + 对账。
  if (nearest <= FLEE_LINE) {
    const frame = frameOf(raw);
    const lastFlee = Number(memo.guardFleeFrame);
    const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
    if (cooled) {
      const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
      if (move) {
        if (memo) memo.guardFleeFrame = frame;
        const stuck = reconcileStuck(memo, raw);
        const action = issueEscape(memo, raw, move);
        return {
          interrupt: false,
          reason: stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat",
          action: action,
        };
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
