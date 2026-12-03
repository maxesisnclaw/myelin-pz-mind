/**
 * reflex/guard.js —— 贴脸保命反射（第 55 代：手里能打死东西时，贴脸就该打，不许原地抽风）。
 *
 * ── 第 55 代的血账（本代唯一的死因）─────────────────────────────
 * 第 54 代手里是杠铃 BarBell：minDamage 1.8 / maxDamage 2.8，
 * 远超 lib/weapon 的致死门槛 0.9 —— **这是第一个真能打死僵尸的世代**。
 * 结果它一刀都没挥出去，被咬死。最后 30 秒轨迹：
 *   [-9.5s] guard -> nav_head N8 run:false (zombie_near_retreat)
 *   [-7.7s] guard INTERRUPT busy=nav_head -> nav_head W12 **run:true** (zombie_at_arm_escape)
 *   [-7.5s] 最近 0.67m → [-7.2s] 0.49m → [-7.0s] 0.59m → [-6.0s] 0.82m
 *           → [-5.5s] 0.48m → [-4.0s] 0.50m → [-1.2s] 0.50m
 *   7 秒里距离在 0.42~0.82 米之间来回摆，净位移 0；生命 100% → 43.4%，
 *   伤口从 0 处长到 8 处（Hand_R / ForeArm_R / UpperArm_L / UpperArm_R /
 *   Torso_Upper / Head / Neck 全中），pain 100。
 *
 * 也就是说：**贴身档（< 0.9 米）引擎根本不接受位移**，nav_head 在那儿是空转。
 * 这一点前几代已经写进注释，却始终没有做成一刀砍下去的分支：
 *   · holdPeelWhenGrabbed 见到 lethal 就 return null ——「有武器就不用 peel」，
 *     可 peel 恰恰是贴身唯一被证明有效的那一手（实测 0.4 米 → 7.86 米）。
 *   · cornered 要等 reconcileStuck 连续 STUCK_FRAMES(8 帧 ≈ 2 秒) 证明「挪不动」
 *     才成立，而那 2 秒里人已经被咬了 2~3 口。
 *   · mayTradeBlows 要求 2.5 米内只剩一只 —— 实战里贴上来往往是两三只，
 *     于是「有致死武器」这张牌一次都打不出去。
 *
 * 第 55 代的规矩很简单，一句话：
 *   **手里那把真能打死东西（minDamage >= 0.9），而且已经贴到 GRAB_DIST 以内，
 *   就不要再下 nav_head —— 直接进 clear_pocket，让引擎推搡、脱离、顺势砸下去。**
 * 这不是「站桩」：它带了时长与进展双重闸门（见 grabFightWhenArmed），
 * 打不出效果就让路一小段，再重新起算。区别在于——这次让路的是「打」，
 * 不再是无位移的「跑」。
 *
 * ── 为什么以前不许站桩、现在可以 ────────────────────────────────
 * 第 43~53 代「打不疼的武器绝不许长站」是**对的**：菜刀 0.465、煎锅 0.45，
 * 站在 0.5 米上就是送命。那条规则一个字没改，仍然由 canKillNow 把门。
 * 现在多出来的是**另一扇门**：武器过了 0.9，贴脸就归它管。
 * 两扇门互斥，不会互相污染。
 *
 * ── 第 56 代（本次改的一笔）：这扇门的钥匙原来插错了孔 ─────────────
 * 「能不能打死」的判据第 55 代在本文件与 tactics 里各写了一份，都长这样：
 *     if (!lib.weapon || typeof lib.weapon.usableForCombat !== "function") return true;
 * 可 **lib 是扁平命名空间**：每个 lib/*.js 的导出直接挂在 lib 上，
 * 实测 lib.usableForCombat / lib.killPowerOf / lib.COMBAT_RULE 都在，
 * 没有 lib.weapon 这个子对象（同一条教训在 perception/view.js 的 sharedDoorHint、
 * lib/flee.js 的 staminaApi 里都写过）。于是那个 typeof 判定**恒为失败**，
 * canKillNow 对任何手持武器返回 true：厨房刀 0.465、煎锅 0.45、螺丝刀 0.3
 * 全被当成致命武器 —— grabFightWhenArmed（贴脸就打）被弱武器错误触发，
 * 同时 tactics 的姿态准入也被放开，两扇本该互斥的门一起开了。
 *
 * 现在：判据收进 lib/weapon.js 的 **canKillHeld(raw)**，它是扁平导出，
 * 所以调用点写 **lib.canKillHeld(raw)**。本文件与 tactics 都只调它，
 * 一行阈值都不自己写（0.9 只住在 lib/weapon 的 COMBAT_RULE 里）。
 * 那句「取不到就当能打死」被翻成**保守**：判据取不到 → false，
 * 于是贴身的弱武器走 holdPeelWhenGrabbed（peel 是贴身唯一实测有效的一手），
 * 绝不站桩。缺数据的代价必须落在「多跑几步」这一侧，不是「被啃死」那一侧。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * 整帧只扫一遍 nearestZombies；新增的分支只读写四个常数级 memo 字段。
 * canKillHeld 内部的取用链（先命名空间、再扁平）命中即返回，
 * 不遍历任何导出，也不在循环里调用；本文件每帧只碰它一次。
 *
 * ── 保留的硬规则（别回退）──────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：贴身只许 peel / 挣脱窗口，其余一律脱离（第 43~53 代）。
 * 三、贴身（<= GRAB_DIST）一律步行不冲刺（第 54 代）—— 那儿冲刺净位移为 0。
 * 四、默认逃跑与角斗两个分支共用同一道「不要 abort 自己刚下发的那一脚」闸门
 *     （第 54 代），且只认反射自己 2 帧内下发的账，技能的长路线照样可以被抢。
 * 五、航向锁存、拉黑账本、按进展续期的 peel 持有窗口全部原样保留。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。 */
const GLUE_HOLD_FRAMES = 4;
/** 贴身持有最多这么多帧（4Hz → 6 秒）**还没有任何进展**就让出方向盘。 */
const GLUE_HOLD_MAX = 24;
/** 持有窗口按**进展**续期：距离比本次持有的最小值又拉开这么多米，就重新起算。 */
const GLUE_PROGRESS_EPS = 0.3;
/** 没有进展时，先让普通撤离跑这么多帧（4Hz → 1 秒）再重新起算。 */
const GLUE_BREAK_GAP = 4;
/**
 * ★ 第 55 代：手里有致死武器、已经贴到 GRAB_DIST 以内 → 进 clear_pocket。
 * 最多连续这么多帧（4Hz → 5 秒）没有进展就让路，然后重新起算。
 * 窗口比 peel 的 6 秒略短：手里有家伙时，5 秒砸不死东西说明这一只不对劲
 * （被挤在墙角、或不止一只在挡），该换个打法。
 */
const GRAB_FIGHT_MAX = 20;
const CORNERED_CROWD = 2;       // 贴身圈里挤这么多只 = 被夹住
const CORNERED_MIN_HEALTH = 10; // 低于这个血量就别还手了，先赌一把跑
/** 角斗的硬时限：最多连续这么多帧（4Hz → 2 秒）挂在 combat_stance 上。 */
const CORNERED_FIGHT_FRAMES = 8;
/** 强制脱离窗口：这么多帧里只许撤离，不许再续租战斗姿态。 */
const CORNERED_BREAK_FRAMES = 8;
/** 血量在这条线以下，即使被夹住也不许站桩硬换。 */
const CORNERED_FIGHT_MIN_HEALTH = 55;
/** 被抓住时的挣脱窗口：手里那把打不疼、身体又已经证明挪不动，才允许一次推搡。 */
const SHOVE_BREAK_FRAMES = 4;
const SHOVE_COOLDOWN_FRAMES = 8;
const FLEE_LINE = 5;            // 米：这条线以内都要撤离
const FLEE_COOLDOWN_FRAMES = 4;
const STANCE_STICKY_FRAMES = 8;
const FIGHT_MIN_HEALTH = 70;
const TREAT_CLEAR_DIST = 5;
const STUCK_FRAMES = 8;         // 上一脚过了这么多帧才有资格判「跑不动」
const STUCK_MOVE = 1.2;         // 位移少于这么多格 = 基本没挪
const STUCK_TTL = 48;           // 拉黑的有效帧数
/** 航向锁存的有效帧数（4Hz → 8 秒）：逃生一旦选定方向就咬住它。 */
const FLEE_HEADING_TTL = 32;
/** 威胁趋势：这么多帧里最近距离缩水超过 CLOSING_EPS 米 = 真的在逼近。 */
const CLOSING_FRAMES = 6;
const CLOSING_EPS = 0.4;
/** 自己刚下发的撤离在这么多帧内算「还是我在跑」——只认自己的账。 */
const OWN_MOVE_FRAMES = 2;
const LOW_ENDURANCE_TAG = "low_endurance_walk";
/** 贴身（<= GRAB_DIST）强制步行的标记。 */
const GRAB_WALK_TAG = "grab_walk";

/** 整帧唯一一次僵尸扫描：nearest / 2.5 米只数 / 1.3 米只数 / 最近那只的细节。 */
function scan(raw, view) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));

  let nearest = Infinity;
  let crowd = 0;
  let contact = 0;
  let best = null;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
    if (distance <= 2.5) crowd += 1;
    if (distance <= CONTACT_DIST) contact += 1;
    if (best === null || distance < best.distance) {
      best = {
        distance: distance,
        knockedDown: zombie.knockedDown === true,
        meleeReachable: zombie.meleeReachable === true,
      };
    }
  }

  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    nearest = threats.hostileNearest;
  }

  return { nearest: nearest, crowd: crowd, contact: contact, best: best };
}

function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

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

function movingAlready(raw) {
  const move = raw && raw.state && raw.state.activeMove;
  return Boolean(move && typeof move.status === "string" && move.status !== "idle");
}

/** 这段正在跑的移动，是不是反射自己刚下发的那一脚（只认 2 帧内）。 */
function ownMoveRecent(memo, raw) {
  const frame = frameOf(raw);
  const last = Number(memo.guardFleeFrame);
  if (!Number.isFinite(frame) || !Number.isFinite(last)) return false;
  const age = frame - last;
  return age >= 0 && age <= OWN_MOVE_FRAMES;
}

/** 当前挂在身上的战斗姿态名（没有就是空串）。 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死 —— **判据不在这里，也不许在这里另写一份**。
 *
 * 唯一入口是 lib/weapon.js 导出的 canKillHeld(raw)，因为 lib 是扁平命名空间，
 * 调用点就是 **lib.canKillHeld(raw)**。它内部的取用链是：
 *   空手 false → lib.weapon.usableForCombat → lib.usableForCombat →
 *   killPowerOf 与 COMBAT_RULE.minDamage 比较 → 都取不到就是 false。
 * 阈值 0.9 只住在 lib/weapon 的 COMBAT_RULE 里，本文件一个数字都不重写。
 * 口径：杠铃 1.8 = true；菜刀 0.465 / 煎锅 0.45 / 螺丝刀 0.3 / 空手 = false。
 *
 * ── 第 56 代修掉的雷（第 55 代同一回合就发现了）──────────────────
 * 这里原来是：
 *     if (!lib.weapon || typeof lib.weapon.usableForCombat !== "function") return true;
 * 而 lib 是**扁平命名空间**（lib.usableForCombat 在，lib.weapon 子对象不存在；
 * 同一条教训见 perception/view.js 的 sharedDoorHint 与 lib/flee.js 的 staminaApi），
 * 于是这个 typeof 判定恒为失败 → 任何手持武器都 return true →
 * grabFightWhenArmed 与 tactics 的姿态准入被煎锅一起放开。
 *
 * 兜底方向也一起翻了过来：判据取不到时返回 **false**（保守）。
 * 弱武器绝不能被当成致命武器：这时本文件走 holdPeelWhenGrabbed ——
 * peel 是贴身唯一被实测证明有效的那一手（0.4 米 → 7.86 米），
 * 绝不是站桩；而第 54 代杠铃那种真家伙仍会照常命中 grabFightWhenArmed。
 *
 * 空手在这里直接 false，不做任何 lib 探测 —— 这是最常见的调用。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  const shared = typeof lib !== "undefined" && lib ? lib.canKillHeld : undefined;
  if (typeof shared !== "function") return false;
  return shared(raw) === true;
}

/** 威胁趋势：正数表示这一小段时间里距离缩水了多少米。 */
function threatDelta(memo, raw, nearest) {
  if (!Number.isFinite(nearest)) return 0;
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const prev = memo.guardThreatTrack;
  memo.guardThreatTrack = { d: nearest, frame: now };
  if (prev === null || typeof prev !== "object") return 0;
  const before = Number(prev.d);
  const then = Number(prev.frame);
  if (!Number.isFinite(before) || !Number.isFinite(then)) return 0;
  const span = now - then;
  if (span <= 0 || span > CLOSING_FRAMES) return 0;
  return before - nearest;
}

/** 有没有被感染的伤口 / 未包扎的流血 —— 只用来约束「非贴身」的还手。 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bleeding === true && injury.bandaged !== true) return true;
    if (injury.bitten === true) return true;
  }
  if (injuries.length > 0) return false;
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && (w.infected === true || (w.bleeding === true && w.bandaged !== true)));
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && w.bleeding === true && w.bandaged !== true);
}

function hasCleanDressing(raw) {
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = String((item && (item.fullType || item.name)) || "");
    if (/Bandage|RippedSheets|Sterilized/i.test(text) && !/Dirty/i.test(text)) return true;
  }
  return false;
}

/** 非贴身还手：血量够、伤口干净、武器真能打死东西、只一只、且已在近战距离。 */
function mayTradeBlows(view, raw, info) {
  if (info.crowd > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  if (!canKillNow(raw)) return false;
  const best = info.best;
  if (best === null) return false;
  return best.meleeReachable === true || best.knockedDown === true || best.distance <= 1.2;
}

function stuckBook(memo, raw) {
  const frame = frameOf(raw);
  let book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") {
    book = {};
    memo.guardStuckDirs = book;
  }
  if (Number.isFinite(frame)) {
    for (const dir of Object.keys(book)) {
      const bannedAt = Number(book[dir]);
      if (!Number.isFinite(bannedAt) || frame - bannedAt > STUCK_TTL) delete book[dir];
    }
  }
  return book;
}

function anyBanned(memo, raw) {
  const book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  const frame = frameOf(raw);
  for (const dir of Object.keys(book)) {
    const bannedAt = Number(book[dir]);
    if (!Number.isFinite(frame)) return true;
    if (Number.isFinite(bannedAt) && frame - bannedAt <= STUCK_TTL) return true;
  }
  return false;
}

/** 账本存的是帧号数字，判据只许是「键存在」（第 49 代的老坑）。 */
function isBanned(memo, dir) {
  const book = memo && memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  return book[dir] !== undefined;
}

/**
 * 对账：上一脚发出去之后人到底挪没挪。
 * guardEscapeBlocked 是**持久锁存**，只有「真的挪动了」才清零。
 */
function reconcileStuck(memo, raw) {
  const attempt = memo.guardEscapeAttempt;
  if (attempt === null || typeof attempt !== "object") return "";
  const dir = String(attempt.dir || "");
  if (dir === "") {
    memo.guardEscapeAttempt = null;
    return "";
  }
  const here = posOf(raw);
  if (here === null) return "";

  const dx = here.x - Number(attempt.x);
  const dy = here.y - Number(attempt.y);
  const moved = Math.sqrt(dx * dx + dy * dy);

  if (moved >= STUCK_MOVE) {
    delete stuckBook(memo, raw)[dir];
    memo.guardEscapeAttempt = null;
    memo.guardEscapeBlocked = false;
    return "";
  }

  const frame = frameOf(raw);
  const since = Number(attempt.frame);
  const elapsed = Number.isFinite(frame) && Number.isFinite(since) ? frame - since : NaN;
  if (!Number.isFinite(elapsed) || elapsed < STUCK_FRAMES) return "";

  stuckBook(memo, raw)[dir] = Number.isFinite(frame) ? frame : 0;
  memo.guardEscapeAttempt = null;
  memo.guardEscapeBlocked = true;
  return dir;
}

/** 逃生航向锁存 —— 不许每帧改主意（第 49 代：SW 冲到 4.79 米后改选 N，净位移为零）。 */
function headingOf(memo, raw, ranked, preferred) {
  const list = Array.isArray(ranked) ? ranked : [];
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const usable = (dir) => {
    if (typeof dir !== "string" || dir === "") return false;
    if (isBanned(memo, dir)) return false;
    return list.length === 0 || list.indexOf(dir) >= 0;
  };

  const head = memo.guardFleeHeading;
  if (head !== null && typeof head === "object") {
    const age = now - Number(head.frame || 0);
    if (usable(head.dir) && Number.isFinite(age) && age <= FLEE_HEADING_TTL) return head.dir;
  }

  let dir = "";
  if (usable(preferred)) dir = preferred;
  if (dir === "") {
    for (let i = 0; i < list.length; i += 1) {
      if (isBanned(memo, list[i])) continue;
      dir = list[i];
      break;
    }
  }
  if (dir === "" && list.length > 0) dir = list[0];
  if (dir === "") dir = typeof preferred === "string" && preferred !== "" ? preferred : "N";

  memo.guardFleeHeading = { dir: dir, frame: now };
  return dir;
}

/** 发出撤离意图并记账。同一条方向、仍然没挪动的重发不许刷新帧号。 */
function issueEscape(memo, raw, action) {
  const params = (action && action.params) || {};
  const ranked = lib.flee && typeof lib.flee.escapeRanked === "function"
    ? lib.flee.escapeRanked(raw, { banned: stuckBook(memo, raw) })
    : [];
  const dir = headingOf(memo, raw, ranked, String(params.dir || ""));

  const here = posOf(raw);
  if (here !== null) {
    const previous = memo.guardEscapeAttempt;
    let keep = false;
    if (previous && typeof previous === "object" && String(previous.dir || "") === dir) {
      const px = here.x - Number(previous.x);
      const py = here.y - Number(previous.y);
      keep = Math.sqrt(px * px + py * py) < STUCK_MOVE;
    }
    if (!keep) {
      const frame = frameOf(raw);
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

/** 这一脚该冲还是该走 —— 唯一口径在 lib.flee.escapePace（背后是 lib/stamina）。 */
function paceOf(raw) {
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  if (!flee || typeof flee.escapePace !== "function") return { run: true, tag: "", endurance: null };
  let verdict = null;
  try {
    verdict = flee.escapePace(raw);
  } catch (error) {
    return { run: true, tag: "", endurance: null };
  }
  if (!verdict || typeof verdict !== "object") return { run: true, tag: "", endurance: null };
  if (verdict.run === false) {
    const tag = typeof verdict.tag === "string" && verdict.tag !== "" ? verdict.tag : LOW_ENDURANCE_TAG;
    return { run: false, tag: tag, endurance: verdict.endurance };
  }
  return { run: true, tag: "", endurance: verdict.endurance };
}

/** 在 GRAB_DIST 以内无条件降成步行：那儿引擎不接受位移，冲刺只烧耐力。 */
function paceForContact(pace, info) {
  if (pace && pace.run === false) return pace;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return pace;
  return { run: false, tag: GRAB_WALK_TAG, endurance: pace ? pace.endurance : null };
}

function escapeReason(base, pace) {
  if (!pace || pace.run !== false || pace.tag === "") return base;
  return base + "|" + pace.tag;
}

function walkDistOf(flee) {
  if (flee && flee.CONSTANTS && Number.isFinite(flee.CONSTANTS.WALK_TILES)) {
    return flee.CONSTANTS.WALK_TILES;
  }
  return 8;
}

function applyPace(action, pace) {
  if (!action || !action.params || !pace || pace.run !== false) return action;
  if (action.params.run !== true) return action;
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  return {
    name: action.name,
    params: Object.assign({}, action.params, {
      run: false,
      dist: walkDistOf(flee),
    }),
  };
}

/** 切战斗姿态；同一姿态在粘滞窗口内不重复下发。 */
function stanceAction(memo, raw, reason) {
  const frame = frameOf(raw);
  const lastFrame = Number(memo.guardStanceFrame);
  const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
    ? true
    : frame - lastFrame >= STANCE_STICKY_FRAMES;
  const stance = stanceOf(raw);
  if (stance === "clear_pocket" && !fresh) return { interrupt: true, reason: "", action: null };
  memo.guardStanceFrame = frame;
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * ★★ 第 55 代的核心：**手里有致死武器、已经贴到 GRAB_DIST 以内 → 打，不跑。**
 *
 * 触发（全部成立）：
 *   ① lethal —— 由 lib.canKillHeld(raw) 判，口径就是 COMBAT_RULE.minDamage = 0.9
 *      （杠铃 1.8 过线；菜刀 0.465 / 煎锅 0.45 / 螺丝刀 0.3 / 空手都不过）。
 *      **判据取不到时 lethal 为 false**（第 56 代把兜底从 true 翻成 false）——
 *      弱武器和未知武器一律不许触发这条分支，它们走下面的 peel。
 *   ② contact >= 1 且 nearest <= GRAB_DIST —— 真的贴在身上。
 * 动作：下发 / 持有 clear_pocket，让引擎推搡、脱离、顺势砸下去。
 *
 * 为什么这是对的（第 54 代的血账）：0.42~0.82 米之间 nav_head 净位移为 0，
 * 7 秒里血量从 100% 掉到 43.4%、伤口 0 → 8 处。贴身档除了 clear_pocket
 * 没有第二个能改变状态的动作。手里有 2.8 均伤的家伙却在原地抽风，
 * 是本代唯一、也是最贵的错误。
 *
 * 闸门（不是无脑站桩）：
 *   · GRAB_FIGHT_MAX(20 帧 ≈ 5 秒) 没有进展 → 让路 GLUE_BREAK_GAP 帧再重新起算；
 *   · 距离只要比本次最小值得又拉开 GLUE_PROGRESS_EPS(0.3 米) 就续期 ——
 *     说明这一手正在生效，别掐断；
 *   · 已经在 clear_pocket 里 → 这一帧什么都不发，绝不 abort 它。
 * 返回 null 表示「这条不适用 / 这一帧该让路」，交回原来的逻辑。
 */
function grabFightWhenArmed(memo, raw, info, lethal) {
  if (!lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGrabFightNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  let since = Number(memo.guardGrabFightSince);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo.guardGrabFightSince = now;
    memo.guardGrabFightBest = info.nearest;
    since = now;
  }

  let best = Number(memo.guardGrabFightBest);
  if (!Number.isFinite(best) || best <= 0) {
    memo.guardGrabFightBest = info.nearest;
    best = info.nearest;
  }
  if (info.nearest < best) {
    memo.guardGrabFightBest = info.nearest; // 被拉近不是进展，只把基准下修
  } else if (info.nearest >= best + GLUE_PROGRESS_EPS) {
    memo.guardGrabFightBest = info.nearest;
    memo.guardGrabFightSince = now;         // 真的拉开了：续期
    since = now;
  }

  if (now - since > GRAB_FIGHT_MAX) {
    memo.guardGrabFightSince = now;
    memo.guardGrabFightBest = info.nearest;
    memo.guardGrabFightNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceOf(raw) === "clear_pocket") {
    return { interrupt: false, reason: "grab_fight_hold", action: null };
  }

  const last = Number(memo.guardGrabFightFrame);
  if (Number.isFinite(last) && now - last < GLUE_HOLD_FRAMES) {
    return { interrupt: false, reason: "", action: null };
  }
  memo.guardGrabFightFrame = now;
  memo.guardStanceFrame = now;
  return {
    interrupt: true,
    reason: "grab_fight_armed",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 第 51/54 代：**贴身持有 peel** —— 武器打不疼时，绝不把正在起作用的 clear_pocket 顶掉。
 * 持有窗口按**进展**判定，不按秒表（第 51 代铁证：peel 把 0.4 米拉到 7.86 米）。
 *
 * 第 56 代补一句：lethal 为 false 的情形现在包括「判据取不到」，
 * 于是弱武器 / 未知武器一律落到这条被实测证明有效的分支上，不再有站桩口子。
 */
function holdPeelWhenGrabbed(memo, raw, info, lethal) {
  if (lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGlueNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  let since = Number(memo.guardGlueSince);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo.guardGlueSince = now;
    since = now;
    memo.guardGlueClosest = info.nearest;
  }

  let closest = Number(memo.guardGlueClosest);
  if (!Number.isFinite(closest) || closest <= 0) {
    closest = info.nearest;
    memo.guardGlueClosest = closest;
  }
  if (info.nearest < closest) {
    memo.guardGlueClosest = info.nearest;
    closest = info.nearest;
  } else if (info.nearest >= closest + GLUE_PROGRESS_EPS) {
    memo.guardGlueClosest = info.nearest;
    memo.guardGlueSince = now;
    memo.guardGlueNext = 0;
    since = now;
  }

  if (now - since > GLUE_HOLD_MAX) {
    memo.guardGlueSince = now;
    memo.guardGlueClosest = info.nearest;
    memo.guardGlueNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceOf(raw) === "clear_pocket") {
    return { interrupt: false, reason: "", action: null };
  }

  const last = Number(memo.guardGlueFrame);
  if (Number.isFinite(last) && now - last < GLUE_HOLD_FRAMES) {
    return { interrupt: false, reason: "", action: null };
  }
  memo.guardGlueFrame = now;
  memo.guardStanceFrame = now;
  return {
    interrupt: true,
    reason: "grabbed_hold_peel",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/** 第 50 代：被「抱住」且打不疼、身体又证明挪不动时的挣脱窗口。 */
function shoveToFree(memo, raw, info, lethal, noRoute) {
  if (lethal) return null;
  if (noRoute !== true) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > CONTACT_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const next = Number(memo.guardShoveNext);
  if (Number.isFinite(next) && now < next) return null;

  memo.guardShoveNext = now + SHOVE_BREAK_FRAMES + SHOVE_COOLDOWN_FRAMES;
  memo.guardShoveFrame = now;
  memo.guardStanceFrame = Number.isFinite(frame) ? frame : memo.guardStanceFrame;
  return {
    interrupt: true,
    reason: "grabbed_shove_free",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/** 角斗的帧账本：打 CORNERED_FIGHT_FRAMES 帧，就必须进脱离窗口。 */
function corneredPhase(memo, raw) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  let book = memo.guardCornered;
  if (book === null || typeof book !== "object") {
    book = { since: now, breakUntil: -1 };
    memo.guardCornered = book;
  }

  const breakUntil = Number(book.breakUntil);
  if (Number.isFinite(breakUntil) && now < breakUntil) return "break";

  let since = Number(book.since);
  if (!Number.isFinite(since) || since < 0 || since > now) {
    book.since = now;
    since = now;
  }
  if (now - since >= CORNERED_FIGHT_FRAMES) {
    book.breakUntil = now + CORNERED_BREAK_FRAMES;
    book.since = now + CORNERED_BREAK_FRAMES;
    return "break";
  }
  return "fight";
}

/** 第 48 代：UI 平面兜底 —— 本帧第一件事。 */
function uiInterrupt(raw, memo) {
  if (typeof lib === "undefined" || !lib || !lib.ui) return null;
  const reflex = lib.ui.uiReflex;
  if (typeof reflex !== "function") return null;

  let verdict = null;
  try {
    verdict = reflex(raw, memo);
  } catch (error) {
    return null;
  }
  if (!verdict || typeof verdict !== "object") return null;

  const action = verdict.action;
  if (!action || typeof action !== "object") return null;
  if (typeof action.name !== "string" || action.name === "") return null;

  return { interrupt: true, reason: "ui_blocked", action: action };
}

export function step(view, raw, mem) {
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。放在僵尸扫描之前。
  const uiBlocked = uiInterrupt(raw, memo);
  if (uiBlocked !== null) return uiBlocked;

  const info = scan(raw, view);
  const health = healthOf(view, raw);
  const lethal = canKillNow(raw);
  const closing = threatDelta(memo, raw, info.nearest) > CLOSING_EPS;
  const pace = paceForContact(paceOf(raw), info);
  const ownMove = movingAlready(raw) && ownMoveRecent(memo, raw);

  if (info.nearest < ARM_REACH) {
    const stuckDir = reconcileStuck(memo, raw);
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) {
      // 接触解除：所有账本清空，下次重新算。
      memo.guardCornered = null;
      memo.guardEscapeBlocked = false;
      memo.guardFleeHeading = null;
      memo.guardShoveNext = 0;
      memo.guardGlueSince = 0;
      memo.guardGlueFrame = 0;
      memo.guardGlueNext = 0;
      memo.guardGlueClosest = 0;
      memo.guardGrabFightSince = 0;
      memo.guardGrabFightFrame = 0;
      memo.guardGrabFightNext = 0;
      memo.guardGrabFightBest = 0;
    }

    // ★★ 第 55 代：手里能打死东西 + 已经贴在身上 → 打。排在 peel 与逃跑之前。
    //     lethal 只由 lib.canKillHeld 判（第 56 代：判据取不到时为 false，
    //     弱武器 / 未知武器一律不进来，落到下面的 peel）。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // 第 51/53/54 代：打不疼的武器被抱住 → 让 peel 跑完，别用冲刺顶掉它。
    const glue = holdPeelWhenGrabbed(memo, raw, info, lethal);
    if (glue !== null) return glue;

    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      if (phase === "break") {
        const shove = shoveToFree(memo, raw, info, lethal, noRoute);
        if (shove !== null) return shove;

        const frame = frameOf(raw);

        if (ownMove && !closing) {
          return { interrupt: false, reason: "break_move_in_progress", action: null };
        }

        const lastFlee = Number(memo.guardFleeFrame);
        const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee)
          || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
        if (!cooled) return { interrupt: false, reason: "", action: null };

        const move = lib.flee && typeof lib.flee.escape === "function" ? lib.flee.escape(raw) : null;
        if (!move) return { interrupt: false, reason: "", action: null };
        memo.guardFleeFrame = frame;
        const baseReason = mayStand
          ? "cornered_break_contact_window"
          : (lethal ? "low_health_keep_moving" : "weak_weapon_keep_moving");
        return {
          interrupt: true,
          reason: escapeReason(baseReason, pace),
          action: issueEscape(memo, raw, applyPace(move, pace)),
        };
      }

      // 不清 guardEscapeBlocked —— 清掉就是第 47 代的死循环。
      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // 默认路径：能跑就跑。只认反射自己 2 帧内下发的那一脚（第 54 代）。
    if (ownMove && !closing) {
      return { interrupt: false, reason: "flee_move_in_progress", action: null };
    }

    const lastFlee = Number(memo.guardFleeFrame);
    if (Number.isFinite(frameOf(raw)) && Number.isFinite(lastFlee)
      && frameOf(raw) - lastFlee < FLEE_COOLDOWN_FRAMES) {
      return { interrupt: false, reason: "", action: null };
    }
    const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
    if (!move) return { interrupt: false, reason: "", action: null };
    memo.guardFleeFrame = frameOf(raw);
    return {
      interrupt: true,
      reason: escapeReason(
        stuckDir !== "" ? "zombie_stuck_switch_" + stuckDir : "zombie_at_arm_escape",
        pace
      ),
      action: issueEscape(memo, raw, applyPace(move, pace)),
    };
  }

  // 接触线外：角斗账本不再成立。
  memo.guardCornered = null;
  memo.guardGlueSince = 0;
  memo.guardGlueFrame = 0;
  memo.guardGlueNext = 0;
  memo.guardGlueClosest = 0;
  memo.guardGrabFightSince = 0;
  memo.guardGrabFightFrame = 0;
  memo.guardGrabFightNext = 0;
  memo.guardGrabFightBest = 0;

  // 2.2~5 米：静默步行拉开，同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    if (ownMove && !closing) {
      return { interrupt: false, reason: "retreat_in_progress", action: null };
    }

    const frame = frameOf(raw);
    const lastFlee = Number(memo.guardFleeFrame);
    const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
    if (cooled) {
      const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
      if (move) {
        memo.guardFleeFrame = frame;
        const stuck = reconcileStuck(memo, raw);
        const baseReason = stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat";
        return {
          interrupt: false,
          reason: escapeReason(baseReason, pace),
          action: issueEscape(memo, raw, applyPace(move, pace)),
        };
      }
    }
  } else {
    memo.guardFleeHeading = null;
    memo.guardShoveNext = 0;
  }

  const busy = Array.isArray(raw && raw.state && raw.state.currentActions) && raw.state.currentActions.length > 0;
  if (!busy && info.nearest > TREAT_CLEAR_DIST && hasBleeding(view) && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}

export const CONSTANTS = {
  ARM_REACH: ARM_REACH,
  CONTACT_DIST: CONTACT_DIST,
  GRAB_DIST: GRAB_DIST,
  GLUE_HOLD_FRAMES: GLUE_HOLD_FRAMES,
  GLUE_HOLD_MAX: GLUE_HOLD_MAX,
  GLUE_PROGRESS_EPS: GLUE_PROGRESS_EPS,
  GLUE_BREAK_GAP: GLUE_BREAK_GAP,
  GRAB_FIGHT_MAX: GRAB_FIGHT_MAX,
  CORNERED_CROWD: CORNERED_CROWD,
  CORNERED_MIN_HEALTH: CORNERED_MIN_HEALTH,
  CORNERED_FIGHT_FRAMES: CORNERED_FIGHT_FRAMES,
  CORNERED_BREAK_FRAMES: CORNERED_BREAK_FRAMES,
  CORNERED_FIGHT_MIN_HEALTH: CORNERED_FIGHT_MIN_HEALTH,
  SHOVE_BREAK_FRAMES: SHOVE_BREAK_FRAMES,
  SHOVE_COOLDOWN_FRAMES: SHOVE_COOLDOWN_FRAMES,
  FLEE_LINE: FLEE_LINE,
  FLEE_COOLDOWN_FRAMES: FLEE_COOLDOWN_FRAMES,
  FLEE_HEADING_TTL: FLEE_HEADING_TTL,
  CLOSING_FRAMES: CLOSING_FRAMES,
  CLOSING_EPS: CLOSING_EPS,
  OWN_MOVE_FRAMES: OWN_MOVE_FRAMES,
  LOW_ENDURANCE_TAG: LOW_ENDURANCE_TAG,
  GRAB_WALK_TAG: GRAB_WALK_TAG
};
