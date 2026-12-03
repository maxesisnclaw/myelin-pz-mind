/**
 * reflex/guard.js —— 贴脸保命反射（第 49 代：逃生航向锁存 + 钝刀不许站桩）。
 *
 * ── 前几代修掉的账（保留，别回退）──────────────────────────────
 * 第 41 代：0.28–0.6 米连咬 5 秒，guard 每帧重发 nav_head 并 abort 自己的移动，
 *          一步没挪，生命 90% → 0。→ 加 FLEE_COOLDOWN 限流，不重发、不顶掉自己。
 * 第 43 代：still 用 run:false 步行 8 格拉不开，随后切 clear_pocket 原地站 5 秒，
 *          伤口 1 → 7 处。→ 非贴身还手条件收窄（血量/伤口/只一只）。
 * 第 44 代：方向选成正对僵尸的 N 扇区（nearestZombie 0.46），且「跑不动→重算还是 N」
 *          形成稳定不动点。→ lib.flee 改按 near+open+crowd 打分（窄不再否决），
 *          guard 加 stuck 账本按帧号拉黑跑不动的方位。
 * 第 45 代：两只僵尸压在 0.55/0.69 米时「有未包扎流血伤口 → 永远不许还手」
 *          把唯一的脱身手段锁死。→ 加 cornered：贴身圈挤 2 只以上就还手。
 * 第 46 代：cornered 无时限，变成站着被吃。→ 加 CORNERED_FIGHT_FRAMES /
 *          CORNERED_BREAK_FRAMES（打 2 秒 → 逃 2 秒，交替）。
 * 第 47 代：时限写了但状态机自毁 —— 下发姿态的同一帧把 guardEscapeBlocked 清掉，
 *          下一帧 cornered 立刻变假、默认逃跑分支 abort 掉刚下发的姿态。
 *          → guardEscapeBlocked 改成持久锁存，只有「真的挪动了」或接触解除才清零。
 * 第 48 代：lib/ui.js 的 uiReflex 写好了没人调用，SurvivalGuide 弹窗一直挂着。
 *          → step 的第一件事就问 uiReflex，命中即 return { interrupt:true, reason:"ui_blocked" }。
 *
 * ── 第 49 代要修的账（这一代真正的死因，黑盒逐帧可查）──────────────
 * 末段 10 秒的原始轨迹：
 *   [-9.4s] 僵尸 0.51 米 → guard 冲刺 SW 12 格 → 距离 0.51 → 4.79 米   ← 冲刺本身有效
 *   [-5.9s] 冲刺跑完，guard 改发 nav_head N 8 格（run:false）→ 距离 4.72 → 0.83 米
 *   [-5.1s] 再冲 N 12 格；[-4.9s] 同一秒翻脸 combat_stance {clear_pocket}
 *   [-3.9s] 之后整整 5 秒：僵尸钉在 0.47~0.55 米，生命 84.3 → 60.2，伤口 1 → 6 处
 *
 * 三笔账，各自都有铁证：
 *  ① **拉黑账本从来没生效过**。stuckBook 存的是帧号（数字），可 issueEscape 和
 *     lib.flee.escapeRanked 都写成 `banned[dir] === true` —— 永远为假。
 *     于是「这条方向走过、身体证明挪不动」这条唯一的换路机制是空转的：
 *     每 FLEE_COOLDOWN 帧重发同一个走不动的方位，reconcileStuck 攒出 blocked，
 *     进 cornered 站桩。本版把判断改成「键存在即拉黑」（`book[dir] !== undefined`），
 *     并且两处各修一遍（本文件 + lib/flee 的过滤读的是同一份 options.banned，
 *     这里先把正确形态的 banned 传下去即可）。
 *  ② **逃生没有航向记忆**。SW 冲刺拉到 4.79 米是有效的，可下一脚重算扇区选成 N，
 *     全场 11 分钟净位移≈0（消防局地标 111→108→111 米来回晃）。人被两只以上的
 *     尸群追时，每次换向都是把之前跑出的距离交回去。本版加 FLEE_HEADING_TTL：
 *     逃生一旦开始就锁存这一条航向，只要它没被身体证明走不动（账本已拉黑）
 *     且 sectors 仍认为可以走，就一直用它；只有真的挪不动才旋转 45°。
 *  ③ **砍不动的刀还在站桩**。均伤 0.53 的钝厨房刀在 lib.weapon 里
 *     minDamage < COMBAT_RULE.minDamage(0.9) → usableForCombat 判 false，
 *     可 cornered 分支只卡了血量 > 10，完全不问手里那把能不能打死东西。
 *     结果就是 5 秒纯挨咬掉 24% 血、伤口 1 → 6 处，一刀没换来。
 *     本版加 canKillNow：打不疼的武器（含空手）**绝不下发 combat_stance**，
 *     cornered 一律走脱离窗口 —— 至少人是动的。同时血量 <= 55 也不许再站桩。
 *
 * 第四个改动（顺带止血）：2.2~5 米那段「慢退」以前每 4 帧重发一次，把上一脚
 *   abort 掉重来，技能的长路线永远跑不完（本代 march 刚启动 0.2 秒就被顶掉）。
 *   现在只要「已经有一段移动在跑」且「威胁没有在逼近」（最近僵尸距离 6 帧内
 *   缩水不到 0.4 米），这一层就不出声，让它跑完；一旦确认在逼近，照旧抢占。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * UI 层：只在 raw.ui 有字段时扫一遍 windows（现场 9 条），命中即返回。
 * 僵尸层：整帧只扫一遍 nearestZombies，一次循环同时算出 nearest / 2.5 米内只数 /
 * 1.3 米内只数 / 最近那只是否倒地或近战可达。
 * 帧账本全是常数级读写，没有循环、没有数组重建；威胁趋势追踪每帧只写两个数。
 *
 * ── 保留的三条硬规则 ──────────────────────────────────────────
 * 一、能跑就跑（默认）：<= 2.2 米站立僵尸冲刺 12 格；2.2~5 米静默步行 8 格。
 *     按 FLEE_COOLDOWN 限流；方向一律问 lib.flee.escapeRanked(raw, {banned})，
 *     并且**锁存航向**（FLEE_HEADING_TTL），不许每帧改主意。
 * 二、非贴身还手仍严格：血量 > 70、伤口干净、2.5 米内只一只、已倒地或近战可达，
 *     **而且手里那把真的能打死东西**（canKillNow）。
 * 三、姿态不粘着，且**任何战斗分支都有帧数上限**；打不疼的武器一秒都不许站。
 * 另外：附近干净（> 5 米）且在流血、有干净敷料时才蹲下包扎。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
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
 * 第 49 代：血量在这条线以下，即使被夹住也不许站桩硬换。
 * 本代铁证：0.5 米处站 5 秒掉 24% 血，换来 0 击杀。带伤换血永远是亏的。
 */
const CORNERED_FIGHT_MIN_HEALTH = 55;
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
 * 本代 SW 冲到 4.79 米后改选 N，距离全交回去 —— 换向就是白跑。
 */
const FLEE_HEADING_TTL = 32;
/** 威胁趋势：这么多帧里最近距离缩水超过 CLOSING_EPS 米 = 真的在逼近。 */
const CLOSING_FRAMES = 6;
const CLOSING_EPS = 0.4;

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

  // view 里已经有更权威的口径就听它的（lib.threats 只认真威胁）。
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

/** 已经有一段移动在跑（不论是技能下的还是反射下的）。 */
function movingAlready(raw) {
  const move = raw && raw.state && raw.state.activeMove;
  return Boolean(move && typeof move.status === "string" && move.status !== "idle");
}

/**
 * 第 49 代：手里这把到底能不能把僵尸打死。
 *
 * 第 14 代在 lib/weapon.js 里已经定死了口径：只认 minDamage >= 0.9，射程够
 * 不再单独放行。本代手里那把钝厨房刀均伤 0.53，usableForCombat 判 false ——
 * 也就是说 cornered 站桩的那 5 秒里，挥的每一刀都换不回一只僵尸，纯粹在挨咬。
 * 所以「能不能站桩」必须问这一句，而不是只问血量 > 10。
 *
 * 空手 = false（拳头换不回命）；找不到 lib.weapon 时返回 true，退回旧行为，
 * 绝不让加载顺序问题把整个还手分支关掉。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib || !lib.weapon
    || typeof lib.weapon.usableForCombat !== "function") return true;
  return lib.weapon.usableForCombat(held) === true;
}

/**
 * 第 49 代：威胁趋势 —— 最近僵尸在逼近，还是被甩开了？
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

/** 非贴身还手：血量够、伤口干净、**武器真能打死东西**、只一只、且已在近战距离。 */
function mayTradeBlows(view, raw, info) {
  if (info.crowd > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  if (!canKillNow(raw)) return false; // 第 49 代：砍不动的刀不值得为它站桩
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
 * 旧代码判 `banned[dir] === true` 永远为假，于是「试过、确实挪不动」从没被跳过。
 * 判据只许是「键存在」，不要再去比 true。
 */
function isBanned(memo, dir) {
  const book = memo && memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  return book[dir] !== undefined;
}

/**
 * 对账：上一脚发出去之后人到底挪没挪。挪了清嫌疑；几乎没挪且已过 STUCK_FRAMES 帧，
 * 就把那个方位拉黑，并留下一笔 guardEscapeBlocked（= 身体证明自己挪不动）。
 *
 * guardEscapeBlocked 是**持久锁存**，只有「真的挪动了」才清零。
 * 谁都不许在别的地方把它抹掉 —— 那正是第 47 代死循环的引信。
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
 * 第 49 代：逃生航向锁存 —— 不许每帧改主意。
 *
 * 本代铁证：SW 冲刺把距离从 0.51 拉到 4.79 米，下一脚重算扇区选成 N，
 * 距离又交回 0.83 米，全场净位移≈0（消防局地标 111→108→111 米来回晃）。
 * 现在的规矩：
 *   ① 已锁存的航向只要 (a) 没被账本拉黑、(b) 还在 sectors 给的候选里、(c) 没超过
 *      FLEE_HEADING_TTL，就继续用它 —— 哪怕此刻另一扇区看着更空；
 *   ② 只有在被身体证明走不动（拉黑）或 sectors 明确不给这条时，才重新挑，
 *      于是换向只发生在「真的堵住」的时候，45° 一次，不是 180° 一次；
 *   ③ 选完立刻记账，任何人（包括下一帧的自己）都看得见这一脚朝哪。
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
  return { name: "nav_head", params: Object.assign({}, params, { dir: dir }) };
}

/** 切战斗姿态；同一姿态在粘滞窗口内不重复下发。 */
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
 * 只读写常数级字段，没有循环。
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
 * 第 48 代：UI 平面兜底 —— 本帧第一件事。
 *
 * 全部判定都委托给 lib.ui.uiReflex（解暂停 + 关阻塞弹窗 + 保护背包/快捷栏 HUD），
 * 本函数只做三件收窄的事：
 *   ① 找不到 lib.ui（旧桥 / 加载顺序异常）→ null，静默跳过；
 *   ② 抛错 / 返回 null / 返回的对象里没有带 name 的 action → null，静默跳过
 *      （一条绑错字段的弹窗不该让人站着被咬）；
 *   ③ 拿到有效 action → 翻成 guard 的出口形状 { interrupt:true, reason:"ui_blocked", action }。
 *      ui_action 是带外操作，不驱动机器人身体，所以抢这一帧不会顶掉任何路线。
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
  // memo 缺失时给 lib.ui 一份一次性账本：它优先读 mem 再读模块级兜底，
  // 这样防抖计数一定落在它自己那份兜底上，不会变成 4Hz 连发关窗。
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。放在僵尸扫描之前 —— 命中时本帧根本不需要知道僵尸在哪。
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
    // 账本里还有没过期的拉黑方位 = 前几帧试过、确实挪不动。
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
      // 第 49 代：能不能站桩，先问手里那把能不能打死东西、再问血够不够。
      //   两者任一不成立 → 只有脱离窗口，一秒都不许站。
      //   理由：本代钝厨房刀站桩 5 秒 = 掉 24% 血、伤口 1→6 处、零击杀。
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      // ★ 必须脱离的窗口：只许冲刺撤离，绝不续租姿态。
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

      // 注意：这里**不再**清 guardEscapeBlocked。清掉就等于把下一帧的 cornered 掀翻，
      // 让默认逃跑分支插进来 abort 掉刚下发的姿态 —— 那正是第 47 代的死循环。
      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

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
    // 第 49 代：已经在走、且僵尸没在缩短距离 → 这一层不出声。
    //   以前这段每 4 帧重发一次，把上一脚 abort 掉重来，技能的长路线永远跑不完
    //   （本代 march 刚启动 0.2 秒就被顶掉，人一步没往目标去）。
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
