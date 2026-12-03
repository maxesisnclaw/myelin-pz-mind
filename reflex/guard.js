/**
 * reflex/guard.js —— 贴脸保命反射（第 50 代：姿态准入与 tactics 同一把尺）。
 *
 * ── 前几代修掉的账（保留，别回退）──────────────────────────────
 * 第 41 代：0.28–0.6 米连咬 5 秒，guard 每帧重发 nav_head 并 abort 自己的移动，
 *          一步没挪，生命 90% → 0。→ 加 FLEE_COOLDOWN 限流，不重发、不顶掉自己。
 * 第 43 代：still 用 run:false 步行 8 格拉不开，随后切 clear_pocket 原地站 5 秒，
 *          伤口 1 → 7 处。→ 非贴身还手条件收窄（血量/伤口/只一只）。
 * 第 44 代：方向选成正对僵尸的 N 扇区（nearestZombie 0.46），且「跑不动→重算还是 N」
 *          形成稳定不动点。→ lib.flee 改按 near+open+crowd 打分，guard 加 stuck 账本。
 * 第 45/46/47 代：两只压在 0.55/0.69 米时的还手、时限、以及「下发姿态的同一帧把
 *          guardEscapeBlocked 清掉导致下一帧默认分支 abort 掉刚下发的姿态」。
 * 第 48 代：SurvivalGuide 弹窗一直挂着 → step 第一件事问 uiReflex。
 * 第 49 代：拉黑账本判据写错（banned[dir] === true 而账本存帧号）、逃生没有航向记忆、
 *          钝厨房刀还在站桩（cornered 只卡血量 > 10）。
 *
 * ── 第 50 代要修的账：**姿态的人数口径比 tactics 松了 1 米**──────────
 * 现场铁证：上一世手里煎锅（最大伤害 0.45）、这一世厨房刀（均伤 0.465），
 * 两把都过不了 lib/weapon 的 minDamage >= 0.9，等于打不死东西。
 * 而 guard 的 mayTradeBlows 用的 `info.crowd`（2.5 米内）与 cornered 的贴身圈，
 * 都比 tactics 的 3.5 米松：一只站在 3 米外的第二只僵尸会被漏过去，
 * 于是「贴脸就打」抢先在 tactics 之前下单，人被 4~5 只围着站桩掉血
 * 83% → 67.8%，伤口 1 → 3 处，一刀没换来。
 *
 * 本代做三件事，全部是**收窄**，没有一处放宽：
 *   ① 人数口径统一成「3.5 米内**站着**的真威胁」（STANDING_RADIUS）；
 *      mayTradeBlows / cornered 都只在这条口径下判「只有一只」。
 *   ② 站桩的门槛与 tactics 第 50 代逐条相同：**武器真能打死东西**、血量 > 70、
 *      伤口干净（bleeding / deepWounded 都算未包扎的伤口），并且站着的恰好 1 只。
 *      任何一条不成立，姿态一律不下发 —— 只剩撤离。
 *   ③ 同帧绝不同时要两件事：本文件每个分支只 return 一个动作，而且**撤离判定
 *      永远排在姿态之前**（cornered 的 break 窗口先返回；count >= 2 直接不进竞态）。
 *      反射求值顺序是 guard → tactics，guard 给了动作的那一帧 tactics 根本不会被调用，
 *      所以「既要求移动又要求战斗姿态」在结构上不可能发生；万一哪天顺序被人改动，
 *      本文件仍然以逃为准（姿态只能出现在所有撤离分支之后）。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * UI 层：只在 raw.ui 有字段时扫一遍 windows，命中即返回。
 * 僵尸层：整帧只扫一遍 nearestZombies，一次循环同时算出 nearest / 2.5 米内只数 /
 * 3.5 米内站立只数 / 1.3 米内只数 / 最近那只是否倒地或近战可达。
 * 帧账本全是常数级读写，没有循环、没有数组重建。
 *
 * ── 保留的三条硬规则 ──────────────────────────────────────────
 * 一、能跑就跑（默认）：<= 2.2 米站立僵尸冲刺 12 格；2.2~5 米静默步行 8 格。
 *     按 FLEE_COOLDOWN 限流；方向问 lib.flee.escapeRanked(raw, {banned})，并锁存航向。
 * 二、非贴身还手严格：见上（3.5 米内只一只 + 血 > 70 + 伤口干净 + 武器能致死）。
 * 三、姿态不粘着，任何战斗分支都有帧数上限；打不疼的武器一秒都不许站。
 * 另外：附近干净（> 5 米）且在流血、有干净敷料时才蹲下包扎。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/**
 * 第 50 代：姿态准入的**唯一**人数口径 —— 这个半径内「站着」的真威胁有几只。
 * 与 reflex/tactics.js 的 STANDING_RADIUS 同一句；两处必须是同一个数，
 * 否则一边说「只有一只」、另一边说「两只」，人在两套判断之间被来回推。
 */
const STANDING_RADIUS = 3.5;
const CORNERED_CROWD = 2;       // 贴身圈里挤这么多只 = 被夹住
const CORNERED_MIN_HEALTH = 10; // 低于这个血量就别还手了，先赌一把跑
/**
 * 角斗的硬时限：最多连续这么多帧（4Hz → 2 秒）挂在 combat_stance 上。
 * 到点必须脱离 —— 否则 clear_pocket 在 0.46 米既推不开也挤不出。
 */
const CORNERED_FIGHT_FRAMES = 8;
/** 强制脱离窗口：这么多帧里只许冲刺撤离，不许再续租战斗姿态。 */
const CORNERED_BREAK_FRAMES = 8;
/**
 * 第 50 代：站桩的血线门槛从 55 提到 70（与 tactics 的 HEALTH_FLOOR 同一条）。
 * 理由不是保守，是实测：带伤换血永远是亏的，67.8% 那一世就是在这个缝里掉下去的。
 */
const CORNERED_FIGHT_MIN_HEALTH = 70;
const FLEE_LINE = 5;            // 米：这条线以内都要撤离
const FLEE_COOLDOWN_FRAMES = 4;
const STANCE_STICKY_FRAMES = 8;
const FIGHT_MIN_HEALTH = 70;
const TREAT_CLEAR_DIST = 5;
const STUCK_FRAMES = 8;         // 上一脚过了这么多帧才有资格判「跑不动」
const STUCK_MOVE = 1.2;         // 位移少于这么多格 = 基本没挪
const STUCK_TTL = 48;           // 拉黑的有效帧数
/**
 * 航向锁存的有效帧数（4Hz → 8 秒）。逃生一旦选定方向就咬住它：
 * 第 49 代 SW 冲到 4.79 米后改选 N，距离全交回去 —— 换向就是白跑。
 */
const FLEE_HEADING_TTL = 32;
/** 威胁趋势：这么多帧里最近距离缩水超过 CLOSING_EPS 米 = 真的在逼近。 */
const CLOSING_FRAMES = 6;
const CLOSING_EPS = 0.4;

/**
 * 整帧唯一一次僵尸扫描：nearest / 2.5 米只数 / 3.5 米站立只数 / 1.3 米只数 / 最近那只的细节。
 * 第 50 代只在同一次循环里多累加一个 standingNear，没有新增遍历。
 */
function scan(raw, view) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));

  let nearest = Infinity;
  let crowd = 0;
  let standingNear = 0;
  let contact = 0;
  let best = null;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
    if (distance <= 2.5) crowd += 1;
    // 第 50 代：站着的才作数 —— 倒地的咬不到人，也不该把「只有一只」判成两只。
    if (zombie.knockedDown !== true && distance <= STANDING_RADIUS) standingNear += 1;
    if (distance <= CONTACT_DIST) contact += 1;
    if (best === null || distance < best.distance) {
      best = {
        distance: distance,
        knockedDown: zombie.knockedDown === true,
        meleeReachable: zombie.meleeReachable === true,
      };
    }
  }

  // view 里已经有更权威的口径就听它的（lib.threats 只认真威胁）。
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    nearest = threats.hostileNearest;
  }

  return { nearest: nearest, crowd: crowd, standingNear: standingNear, contact: contact, best: best };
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

/** 已经有一段移动在跑（不论是技能下的还是反射下的）。 */
function movingAlready(raw) {
  const move = raw && raw.state && raw.state.activeMove;
  return Boolean(move && typeof move.status === "string" && move.status !== "idle");
}

/**
 * 手里这把到底能不能把僵尸打死。
 *
 * lib/weapon 的口径：只认 minDamage >= 0.9，射程够不再单独放行。
 * 煎锅 0.45、厨房刀均伤 0.465、空手全部 false —— 「有武器就敢打」到这里结束。
 * 找不到 lib.weapon 时返回 true，退回旧行为，绝不让加载顺序把还手分支整个关掉。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib || !lib.weapon
    || typeof lib.weapon.usableForCombat !== "function") return true;
  return lib.weapon.usableForCombat(held) === true;
}

/**
 * 威胁趋势 —— 最近僵尸在逼近，还是被甩开了？
 * 返回正数表示这一小段时间里距离缩水了多少米（> CLOSING_EPS 就是在追上来）。
 * 只读写两个数，每帧一次。
 */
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

/**
 * 有没有被感染的伤口 / 未包扎的流血或深伤口 —— 只用来约束「非贴身」的还手。
 * 第 50 代补上 deepWounded：未包扎的深伤口和流血是同一条命，不许只挡流血那一条。
 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bandaged !== true && injury.bleeding === true) return true;
    if (injury.bandaged !== true && injury.deepWounded === true) return true;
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

/**
 * 非贴身还手：血量够、伤口干净、**武器真能打死东西**、3.5 米内站着的只一只、且已在近战距离。
 *
 * 第 50 代：把 `info.crowd > 1`（2.5 米）换成 `info.standingNear > 1`（3.5 米，站立）。
 * 这一米就是煎锅那一世被吃掉的缝：第二只站在 3 米外时，旧判据认为「只有一只」。
 */
function mayTradeBlows(view, raw, info) {
  if (info.standingNear > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  if (!canKillNow(raw)) return false; // 砍不动的刀不值得为它站桩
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

/** 账本里还有没有仍然有效的拉黑方位 —— 有就说明「试过、挪不动」。 */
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

/**
 * 账本里这个方位是不是被拉黑了。
 * 第 49 代：这里就是那笔致命 bug 的正身 —— 账本存的是**帧号数字**，
 * 旧代码判 `banned[dir] === true` 永远为假。判据只许是「键存在」。
 */
function isBanned(memo, dir) {
  const book = memo && memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  return book[dir] !== undefined;
}

/**
 * 对账：上一脚发出去之后人到底挪没挪。挪了清嫌疑；几乎没挪且已过 STUCK_FRAMES 帧，
 * 就把那个方位拉黑，并留下一笔 guardEscapeBlocked（= 身体证明自己挪不动）。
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

/**
 * 逃生航向锁存 —— 不许每帧改主意（第 49 代）。
 * 已锁存的航向只要没被账本拉黑、还在候选里、没超时，就一直用它。
 */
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
  // 全被拉黑时宁可试一条旧路，也不许站在原地（账本不能把人钉死）。
  if (dir === "" && list.length > 0) dir = list[0];
  if (dir === "") dir = typeof preferred === "string" && preferred !== "" ? preferred : "N";

  memo.guardFleeHeading = { dir: dir, frame: now };
  return dir;
}

/**
 * 发出撤离意图并记账。
 * 同一条方向、仍然没挪动的重发**不许刷新帧号** —— 否则每次续租都把时钟归零，
 * STUCK_FRAMES 永远到不了，账本形同废纸（第 44 代的自查漏洞）。
 */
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
  // 撤离一律带 run:true + 允许跨矮栏 / 翻窗；threatGuard / bleedGuard 会把人钉在原地，关掉。
  return {
    name: "nav_head",
    params: Object.assign({}, params, {
      dir: dir,
      run: true,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    }),
  };
}

/** 切战斗姿态；同一姿态在粘滞窗口内不重复下发。**只许被通过硬门槛的分支调用**。 */
function stanceAction(memo, raw, reason) {
  const frame = frameOf(raw);
  const lastFrame = Number(memo.guardStanceFrame);
  const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
    ? true
    : frame - lastFrame >= STANCE_STICKY_FRAMES;
  const combat = raw && raw.control && raw.control.combat;
  const stance = combat && typeof combat.stance === "string" ? combat.stance : "";
  if (stance === "clear_pocket" && !fresh) return { interrupt: true, reason: "", action: null };
  memo.guardStanceFrame = frame;
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 角斗的帧账本：打 CORNERED_FIGHT_FRAMES 帧，就必须进 CORNERED_BREAK_FRAMES 帧的脱离窗口。
 * 返回 "fight"（还能打）/ "break"（必须脱离）。
 */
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
    // 打完一轮：开脱离窗口，把这一轮计时清零，窗口过后才允许再打。
    book.breakUntil = now + CORNERED_BREAK_FRAMES;
    book.since = now + CORNERED_BREAK_FRAMES;
    return "break";
  }
  return "fight";
}

/**
 * UI 平面兜底 —— 本帧第一件事。
 * 全部判定委托给 lib.ui.uiReflex；抛错 / 返回里没有带 name 的 action 一律静默跳过。
 */
function uiInterrupt(raw, memo) {
  if (typeof lib === "undefined" || !lib || !lib.ui) return null;
  const reflex = lib.ui.uiReflex;
  if (typeof reflex !== "function") return null;

  let verdict = null;
  try {
    verdict = reflex(raw, memo);
  } catch (error) {
    return null; // 抛错一律降级为「这一帧不碰 UI」，绝不打断正常反射。
  }
  if (!verdict || typeof verdict !== "object") return null;

  const action = verdict.action;
  if (!action || typeof action !== "object") return null;
  if (typeof action.name !== "string" || action.name === "") return null;

  return { interrupt: true, reason: "ui_blocked", action: action };
}

export function step(view, raw, mem) {
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。命中时本帧根本不需要知道僵尸在哪。
  const uiBlocked = uiInterrupt(raw, memo);
  if (uiBlocked !== null) return uiBlocked;

  const info = scan(raw, view);
  const health = healthOf(view, raw);
  const lethal = canKillNow(raw);
  const closing = threatDelta(memo, raw, info.nearest) > CLOSING_EPS;

  if (info.nearest < ARM_REACH) {
    // 每帧只对账一次，结果后面几个分支复用。
    const stuckDir = reconcileStuck(memo, raw);
    // 「身体证明自己挪不动」是持久锁存：只有真的挪动或接触解除才清零。
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) {
      // 贴身圈里 0 只且路是通的 = 接触解除，角斗账本与航向都清空，下次重新算。
      memo.guardCornered = null;
      memo.guardEscapeBlocked = false;
      memo.guardFleeHeading = null;
    }

    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      /**
       * 第 50 代：能不能站桩，按顺序问四句 —— 武器真能致死、血 > 70、
       * 3.5 米内站着的只一只、伤口干净。任一不成立 → 只有脱离窗口，一秒都不许站。
       */
      const mayStand = lethal
        && health > CORNERED_FIGHT_MIN_HEALTH
        && info.standingNear <= 1
        && !woundedBadly(view, raw);
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      // ★ 必须脱离的窗口：只许冲刺撤离，绝不续租姿态（撤离永远排在姿态之前）。
      if (phase === "break") {
        const frame = frameOf(raw);

        // 这一脚已经在跑、而且威胁没有在逼近 → 让它跑完，别再 abort 重来。
        if (movingAlready(raw) && !closing) {
          return { interrupt: false, reason: "", action: null };
        }

        const lastFlee = Number(memo.guardFleeFrame);
        const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee)
          || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
        if (!cooled) return { interrupt: false, reason: "", action: null };

        const move = lib.flee && typeof lib.flee.escape === "function" ? lib.flee.escape(raw) : null;
        memo.guardFleeFrame = frame;
        return {
          interrupt: true,
          reason: mayStand
            ? "cornered_break_contact_window"
            : (lethal ? "low_health_keep_moving" : "weak_weapon_keep_moving"),
          action: issueEscape(memo, raw, move),
        };
      }

      // 注意：这里**不再**清 guardEscapeBlocked（第 47 代死循环的引信）。
      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    // 非贴身还手：规则同上，任何一条不成立就往下走撤离。
    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // 默认路径：能跑就跑。限流，绝不顶掉自己正在跑的位移。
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
      reason: stuckDir !== "" ? "zombie_stuck_switch_" + stuckDir : "zombie_at_arm_escape",
      action: issueEscape(memo, raw, move),
    };
  }

  // 接触线外：角斗账本不再成立。
  memo.guardCornered = null;

  // 2.2~5 米：静默步行拉开（第 46 代：不再奔跑），同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    // 已经在走、且僵尸没在缩短距离 → 这一层不出声，让技能的长路线跑完。
    if (movingAlready(raw) && !closing) {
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
        return {
          interrupt: false,
          reason: stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat",
          action: issueEscape(memo, raw, move),
        };
      }
    }
  } else {
    // 附近彻底干净了：航向记忆作废，下次重新算。
    memo.guardFleeHeading = null;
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
  STANDING_RADIUS: STANDING_RADIUS,
  CORNERED_CROWD: CORNERED_CROWD,
  CORNERED_MIN_HEALTH: CORNERED_MIN_HEALTH,
  CORNERED_FIGHT_FRAMES: CORNERED_FIGHT_FRAMES,
  CORNERED_BREAK_FRAMES: CORNERED_BREAK_FRAMES,
  CORNERED_FIGHT_MIN_HEALTH: CORNERED_FIGHT_MIN_HEALTH,
  FLEE_LINE: FLEE_LINE,
  FLEE_COOLDOWN_FRAMES: FLEE_COOLDOWN_FRAMES,
  FLEE_HEADING_TTL: FLEE_HEADING_TTL,
  CLOSING_FRAMES: CLOSING_FRAMES,
  CLOSING_EPS: CLOSING_EPS
};
