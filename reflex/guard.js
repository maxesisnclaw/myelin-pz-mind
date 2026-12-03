/**
 * reflex/guard.js —— 贴脸保命反射（第 58 代：把 1.3~1.7 米这段空洞补上，并让上膛的枪不被撤离命令顶掉）。
 *
 * ── 第 57 代的血账（本次改的两笔，都有逐帧铁证）───────────────────
 * 那一代手上握着**已上膛的 JS-2000 霰弹枪 + 25 发子弹**，被单只僵尸咬到 27% 而死，
 * 一枪没放，击杀数 0。最后 8 秒：
 *   [-12.1s] guard -> nav_head NE8 run:false  → 距离 3.58 → 2.71（2 秒只拉开 0.87m，被追平）
 *   [-8.6s]  guard -> nav_head S12 run:true   → 距离 1.56m
 *   [-8.1s]  距离 0.39m                        ← run:true 之后半秒内崩掉
 *   [-7.6s] ~ [-1.1s] 距离锁死 0.23~0.60m，生命 93.8% → 27%，伤口 1 → 6 处
 * 同一代早些时候，僵尸贴到 1.03 米时**什么都不发、让 clear_pocket 跑完**，
 * 距离却从 1.03 → 1.34 → **5.31 米**，只挨了一口。
 *
 * 两笔账由此而来：
 *
 * 一、**PEEL_HOLD_DIST 原来等于 CONTACT_DIST(1.3)，1.3~1.7 米是个空洞。**
 *     这个空档里 peel 不接手（info.contact 要求 <= 1.3），代码落到「默认逃跑」分支发 nav_head；
 *     而 nav_head 在 1.56 米上被证明会把僵尸送进 0.39 米（净位移≈0，僵尸自己走进来）。
 *     改成等于 ARM_REACH(1.7)：**peel 是唯一被证明能在贴身圈把距离真正拉开的手段**
 *     （0.4 → 7.86 米），那就让它覆盖整个 ARM_REACH 圈，不留缝。
 *
 * 二、**贴身圈的「强制步行」门槛也从 GRAB_DIST(0.9) 提到 CONTACT_DIST(1.3)。**
 *     第 57 代在 1.56 米上发的是 run:true。冲刺贴身净位移为 0 这条已经实证三遍
 *     （第 54/55/57 代），所以只要进了 1.3 米就一律步行 —— 省下的耐力留给真正的脱离。
 *
 * 三、**新增：上膛的枪在场时，别拿撤离命令去顶它。**
 *     这是第 57 代「有枪一枪没放」的直接原因：枪是 ranged，
 *     lib/weapon 的 killPowerOf 对 ranged 永远返回 0（口径正确，别动），
 *     所以 canKillHeld 拿枪恒 false → guard 把「握着上膛霰弹枪」当空手，
 *     于是 3~5 米上一律发撤离命令，把任何开火尝试都顶掉。
 *     现在：只要 lib.firearm 说这把枪现在能开火（ranged + 有弹 + 耐久够），
 *     且僵尸落在它自己的交战带（2.5~12 米）里，guard 就**把方向盘让出去**
 *     （return null，不动作），由上层技能去装填/瞄准/开火。
 *     ★ 这让路只在 2.5 米以外生效：peel 的入口（贴到 1.3 米以内）排在它前面，
 *       所以贴身保命那条被实测证明有效的路一寸都没动。
 *
 * ── 保留的硬规则（别回退）────────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：绝不站桩换血，只走 peel / 挣脱窗口（第 43~56 代）。
 * 三、只有 minDamage >= 0.9 的武器才允许 grab_fight_armed 贴脸打（第 55 代）。
 * 四、姿态靠**续租**维持，新鲜度只认自己下发的帧账 —— 绝不看 control.combat.stance
 *    （那是租约到期后仍留着的旧值，第 55 代因此 10 秒一动不动）。
 * 五、航向锁存、拉黑账本、按进展续期的持有窗口全部原样。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资、开枪全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/**
 * ★ 第 56/58 代：peel / grab_fight 的**持有窗口**（米）。
 *
 * 第 56 代把它从 GRAB_DIST(0.9) 提到 CONTACT_DIST(1.3)：
 * 僵尸挤在门口时距离本来就在 0.4~1.1 米之间跳，一跳到 1.0 米 hold 就松手，
 * 掉进 cornered 分支发 nav_head —— 而 nav_head 会把正在跑的 clear_pocket 顶掉。
 * 第 58 代再提到 ARM_REACH(1.7)：1.3~1.7 米原来是**空洞**，
 * 那里 peel 不接手、只能发 nav_head，而第 57 代实测在 1.56 米发 nav_head 的结果
 * 是距离崩到 0.39 米。peel 是唯一被证明能把距离真正拉开的手段（0.4 → 7.86 米），
 * 那就让它覆盖整个 ARM_REACH 圈，一寸缝都不留。
 */
const PEEL_HOLD_DIST = ARM_REACH;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。这也是「续租」的节拍。 */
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
/** 被抓住时的挣脱窗口。 */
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
/** 贴身（<= CONTACT_DIST）强制步行的标记。 */
const GRAB_WALK_TAG = "grab_walk";
/** 握着上膛的枪、僵尸落在枪的交战带里 → 把方向盘让给上层技能。 */
const GUN_ENGAGE_REASON = "gun_hold_fire_band";

/** 整帧唯一一次僵尸扫描：nearest / 贴身圈计数 / 最近那只的细节。 */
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

/**
 * 当前挂在身上的战斗姿态名（没有就是空串）。
 *
 * ★ 第 56 代警告：**这个字段只能用来显示，绝不能用来判断「姿态还在起作用」**。
 * combat_stance 带租约，租约到期身体就停了，可这个字段仍留着上一次写下的旧值。
 * 新鲜度一律看 memo 里「我自己上次下发是第几帧」。
 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死 —— 只管**近战**。
 * 唯一入口是 lib/weapon 的 canKillHeld(raw)（minDamage >= 0.9，枪一律 false，
 * 因为它排除了 ranged）。枪走 invokeFirearmBand，绝不混进这里。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib) return false;
  if (typeof lib.canKillHeld === "function") return lib.canKillHeld(raw) === true;
  // 老桥兜底：扁平命名空间（lib 上直接挂着 usableForCombat），取不到就按「打不了」处理。
  if (typeof lib.usableForCombat === "function") return lib.usableForCombat(held) === true;
  return false;
}

/**
 * ★ 第 58 代新增：**上膛的枪在场时，不许拿撤离命令去顶它。**
 *
 * 第 57 代握着已上膛的 JS-2000 霰弹枪和 25 发子弹，一只僵尸从 1.56 米贴到 0.39 米
 * 把血咬到 27%，一枪没放。原因不是没有枪，是**枪在近战判据里等于空手**
 * （lib/weapon 对 ranged 返回 0/false，这条口径正确、必须保留），
 * 于是 guard 在 3~5 米上一律发撤离命令，把任何开火尝试都顶掉。
 *
 * 现在把「枪的能力」当作**独立的一条通路**问一次（lib/firearm.fireBand）：
 *   · 手里是枪 + 有弹 + 耐久够；
 *   · 僵尸落在枪自己的交战带（2.5 ~ 12 米）里。
 * 两者都成立就 return null（不动作），把方向盘让给上层技能去装填/瞄准/开火。
 *
 * ★ 安全边界：这条**只在 2.5 米以外**生效。peel 的入口（贴到 ARM_REACH 1.7 米以内，
 *   由 holdPeelWhenGrabbed 处理）排在调用顺序的更前面，所以贴身保命那条
 *   被三代实测证明有效的路一寸都没动。
 */
function invokeFirearmBand(raw, info) {
  if (typeof lib === "undefined" || !lib) return false;
  if (typeof lib.fireBand !== "function") return false;
  let band = "";
  try {
    band = String(lib.fireBand(raw, info.nearest) || "");
  } catch (error) {
    return false;
  }
  // 只有「真的可以开火」这一种结论才让路；too_close / no_ammo / too_far 都不让。
  return band === "fire";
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

/**
 * 包里有没有引擎真正认的绷带（Bandage / RippedSheets 这类）。
 * 口径转给 lib/dressing —— 第 55 代的账：抹布 Base.DishCloth 遥测算「有敷料」，
 * bandage 原语却回 untreatedForLackOfBandages，一帧都没包上。
 */
function hasCleanDressing(raw) {
  if (typeof lib !== "undefined" && lib && lib.dressing
    && typeof lib.dressing.carriedDressingCount === "function") {
    if (lib.dressing.carriedDressingCount(raw) > 0) return true;
  }
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = String((item && (item.fullType || item.name)) || "");
    // 抹布 / 洗碗布**不再**算绷带（第 55 代实测引擎不收）。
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

/**
 * ★ 第 58 代：在 **CONTACT_DIST(1.3) 以内**无条件降成步行。
 * 原来是 GRAB_DIST(0.9)，于是第 57 代在 1.56 米上还能发 run:true ——
 * 而冲刺在贴身圈净位移为 0 这条已经实证三遍（第 54/55/57 代），
 * 1.56 米发的 run:true 之后距离直接崩到 0.39 米。省下的耐力留给真正的脱离。
 */
function paceForContact(pace, info) {
  if (pace && pace.run === false) return pace;
  if (!Number.isFinite(info.nearest) || info.nearest > CONTACT_DIST) return pace;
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
  if (!fresh) return { interrupt: true, reason: "", action: null };
  memo.guardStanceFrame = frame;
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 姿态续租的唯一出口（第 56 代）：距离上一次**由我自己**下发过去了多少帧。
 *
 * 这里刻意**不看** stanceOf(raw)。快照里的姿态名是上一次写下的旧值，
 * 租约（ttlMs）到期后身体就停了，字段却还留着 "clear_pocket" —— 拿它判「还在跑」
 * 就是第 55 代那 10 秒一动不动的原因。新鲜度只认自己的帧账。
 */
function stanceFresh(memo, slot, raw, window) {
  const frame = frameOf(raw);
  const last = Number(memo[slot]);
  if (!Number.isFinite(frame) || !Number.isFinite(last)) return false;
  const age = frame - last;
  if (age < 0) return false;
  return age < window;
}

/**
 * 按进展给持有窗口续期（peel 与 grab_fight 共用同一套算法，只是账本槽位不同）。
 * 返回 { since, closest }。距离比本次最小值得又拉开 GLUE_PROGRESS_EPS 米 = 真的在生效 → 重新起算。
 */
function renewHold(memo, sinceSlot, closestSlot, raw, nearest) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  let since = Number(memo[sinceSlot]);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo[sinceSlot] = now;
    memo[closestSlot] = nearest;
    return { since: now, closest: nearest };
  }

  let closest = Number(memo[closestSlot]);
  if (!Number.isFinite(closest) || closest <= 0) {
    memo[closestSlot] = nearest;
    closest = nearest;
  }
  if (nearest < closest) {
    memo[closestSlot] = nearest;      // 被拉近不是进展，只把基准下修
    closest = nearest;
  } else if (nearest >= closest + GLUE_PROGRESS_EPS) {
    memo[closestSlot] = nearest;      // 真的拉开了：续期
    memo[sinceSlot] = now;
    since = now;
  }
  return { since: since, closest: closest };
}

/**
 * ★★ 第 55 代的核心：**手里有致死武器、已经贴到 GRAB_DIST 以内 → 打，不跑。**
 * 姿态靠续租维持，每 GLUE_HOLD_FRAMES 帧重下一次（等于续租，不是新动作）。
 */
function grabFightWhenArmed(memo, raw, info, lethal) {
  if (!lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGrabFightNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  const hold = renewHold(memo, "guardGrabFightSince", "guardGrabFightBest", raw, info.nearest);

  if (now - hold.since > GRAB_FIGHT_MAX) {
    memo.guardGrabFightSince = now;
    memo.guardGrabFightBest = info.nearest;
    memo.guardGrabFightNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceFresh(memo, "guardGrabFightFrame", raw, GLUE_HOLD_FRAMES)) {
    return { interrupt: false, reason: "grab_fight_hold", action: null };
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
 * 第 51/54/56/58 代：**贴身持有 peel** —— 武器打不疼时，绝不把正在起作用的 clear_pocket 顶掉。
 *
 * 持有窗口按**进展**判定，不按秒表（第 51 代铁证：peel 把 0.4 米拉到 7.86 米）。
 * 第 58 代把门槛提到 ARM_REACH(1.7)：1.3~1.7 米原来是空洞，
 * 那里只能发 nav_head，而第 57 代实测在 1.56 米发 nav_head 的结果是崩到 0.39 米。
 */
function holdPeelWhenGrabbed(memo, raw, info, lethal) {
  if (lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > PEEL_HOLD_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGlueNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  const hold = renewHold(memo, "guardGlueSince", "guardGlueClosest", raw, info.nearest);

  if (now - hold.since > GLUE_HOLD_MAX) {
    memo.guardGlueSince = now;
    memo.guardGlueClosest = info.nearest;
    memo.guardGlueNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceFresh(memo, "guardGlueFrame", raw, GLUE_HOLD_FRAMES)) {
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

/** 接触解除：所有贴身的账本清空，下次重新算。 */
function clearContactLedgers(memo) {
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

export function step(view, raw, mem) {
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。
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

    if (info.contact === 0 && !noRoute) clearContactLedgers(memo);

    // ★★ 第 55/56 代：手里能打死东西 + 已经贴在身上 → 打（并持续续租）。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // 第 51/54/56/58 代：打不疼的武器被贴住 → 让 peel 跑完，绝不拿 nav_head 顶掉它。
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

  // 接触线外：贴身的账本不再成立。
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
    // ★ 第 58 代：握着上膛的枪、僵尸正好落在枪的交战带里 → 别拿撤离命令顶掉开火，
    //   把方向盘让给上层技能（第 57 代有枪一枪没放的直接原因）。
    if (invokeFirearmBand(raw, info)) {
      return { interrupt: false, reason: GUN_ENGAGE_REASON, action: null };
    }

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
  PEEL_HOLD_DIST: PEEL_HOLD_DIST,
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
  GRAB_WALK_TAG: GRAB_WALK_TAG,
  GUN_ENGAGE_REASON: GUN_ENGAGE_REASON
};
