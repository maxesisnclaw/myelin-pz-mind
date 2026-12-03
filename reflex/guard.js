/**
 * reflex/guard.js —— 贴脸保命反射（第 56 代：姿态必须靠续租，不许被快照里的旧姿态名骗住）。
 *
 * ── 第 56 代的血账（本代唯一的死因）────────────────────────────
 * 手里是剁肉刀 minDamage 0.4（不过 0.9 线，走 peel 分支是对的），
 * 位置在废车场外空地。最后 14 秒轨迹：
 *   [-14.1s] 生命 86.2%，伤口 1 处，最近僵尸 1.74m
 *   [-12.1s] guard -> nav_head SE12 run:true (weak_weapon_keep_moving)  ← 全程唯一一条可见决策
 *   [-12.1s] ~ [-1.0s] 最近距离在 0.23 ~ 1.06 米之间来回摆，
 *            生命 75.9% → 1.3%，伤口 1 → 7 处（Hand_L/R、ForeArm_L/R、
 *            UpperArm_R、Torso_Upper、Neck 全中），pain 99.87，僵尸击杀数 0；
 *            **这整整 10 秒里 trajectory 里再没有任何一条 reflex 决策。**
 * 距离没有拉开、伤势单向变重，说明身体那 10 秒既没跑也没打 —— 并不是「跑了没跑掉」。
 *
 * 两个病灶，都在这份文件里：
 *
 * 一、**把姿态名当成了「姿态还在跑」。**
 *    holdPeelWhenGrabbed / grabFightWhenArmed 的开头都有这一句：
 *        if (stanceOf(raw) === "clear_pocket") return { interrupt:false, action:null };
 *    combat_stance 是带租约（ttlMs）的意图，租约到期身体就停了，
 *    但 raw.control.combat.stance 这个字段**仍是上一次写下的旧值**。
 *    于是 guard 每帧都判「姿态还在」，每帧都 return null，
 *    **一次都不再续租** —— 姿态名留在那儿当幌子，身体其实一动不动，人在 0.5 米上被咬了 10 秒。
 *    → 新鲜度只认**我自己下发的那一帧**（memo.guardGlueFrame / guardGrabFightFrame），
 *      超过 GLUE_HOLD_FRAMES(4 帧 ≈ 1 秒) 就重新下发一次。
 *      重复下达 combat_stance 等于续租、不是新动作，所以这是安全的。
 *
 * 二、**持有窗口 0.9 米太窄，被门口的来回摆顶死。**
 *    peel 持有的门槛原来是 GRAB_DIST(0.9m)。僵尸挤在门口时距离本来就在 0.4~1.1 米之间跳，
 *    一跳到 1.0 米 hold 就松手 → 掉到 cornered 分支 → 下发 nav_head；
 *    而 **nav_head 会把正在跑的 clear_pocket 顶掉**（这是第 54 代就记下的账）。
 *    等距离再缩回 0.9 米以内，GLUE_HOLD_FRAMES 的限流又让 guard 1 秒内不许重发。
 *    两个动作就这么互相踩，7 秒净位移 0。
 *    → 持有窗口改成 CONTACT_DIST(1.3m)：只要僵尸还在贴身圈里，就**咬住这一手不放**，
 *      绝不发 nav_head 去把它顶掉。真正该放手的是「僵尸退出 1.3 米」这一件事。
 *
 * 保留的硬规则（别回退）──────────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：绝不站桩换血，只走 peel / 挣脱窗口（第 43~53 代）。
 * 三、只有 minDamage >= 0.9 的武器才允许 grab_fight_armed 贴脸打（第 55 代）。
 * 四、贴身（<= GRAB_DIST）一律步行不冲刺（第 54 代）—— 那儿冲刺净位移为 0。
 * 五、航向锁存、拉黑账本、按进展续期的持有窗口、默认逃跑与角斗共用「不 abort 自己刚下发那一脚」的闸门全部原样。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/**
 * ★ 第 56 代：peel / grab_fight 的**持有窗口**（米）。
 *
 * 原来这里是 GRAB_DIST(0.9)。现场账本：僵尸挤在门口时距离本来就在 0.4~1.1 米之间跳，
 * 一跳到 1.0 米 hold 就松手，掉进 cornered 分支发 nav_head —— 而 nav_head 会把
 * 正在跑的 clear_pocket 顶掉（第 54 代就记下的账）；等距离再缩回来，
 * GLUE_HOLD_FRAMES 的限流又让 guard 1 秒内不许重发。两个动作互相踩，7 秒净位移 0。
 *
 * 持有窗口跟着「僵尸还在不在贴身圈里」走，不跟着「贴没贴上」走：
 * 只要它仍在 CONTACT_DIST(1.3 米) 以内，就咬住这一手不放，绝不拿 nav_head 去顶它。
 */
const PEEL_HOLD_DIST = CONTACT_DIST;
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
 * 拿它当新鲜度判据，就会得到一个 10 秒一动不动、却自以为在 peel 的身体。
 * 新鲜度一律看 memo 里「我自己上次下发是第几帧」。
 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死 —— lib/weapon.js 定死口径：minDamage >= 0.9。
 * 杠铃 1.8 = true；菜刀 0.465 / 煎锅 0.45 / 剁肉刀 0.4 / 空手 = false。
 * 找不到判据时返回 false（保守）：弱武器绝不许被当成致命武器去贴脸站桩。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib) return false;
  const weapon = lib.weapon;
  if (weapon && typeof weapon.usableForCombat === "function") {
    return weapon.usableForCombat(held) === true;
  }
  if (typeof lib.usableForCombat === "function") return lib.usableForCombat(held) === true;
  const power = weapon && typeof weapon.killPowerOf === "function"
    ? weapon.killPowerOf(held)
    : (typeof lib.killPowerOf === "function" ? lib.killPowerOf(held) : NaN);
  return Number.isFinite(Number(power)) && Number(power) >= 0.9;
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
 * 包里有没有能直接包伤口的东西。
 * 口径转给 lib/dressing.carriedDressingCount（全仓唯一一份）—— 抹布 / 洗碗布这类
 * 本来就能直接当绷带用的，也必须算在内（第 32 代用命换来的那一条）。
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
    if (/Bandage|RippedSheets|Sterilized|DishCloth|DishTowel|Rag/i.test(text) && !/Dirty/i.test(text)) return true;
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
 * 就是第 56 代那 10 秒一动不动的原因。新鲜度只认自己的帧账。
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
 *
 * 触发（全部成立）：
 *   ① lethal —— minDamage >= 0.9（杠铃 1.8 过线，剁肉刀 0.4 不过）。
 *   ② contact >= 1 且 nearest <= GRAB_DIST —— 真的贴在身上。
 * 动作：下发 / **续租** clear_pocket，让引擎推搡、脱离、顺势砸下去。
 *
 * 第 56 代：姿态靠续租维持，每 GLUE_HOLD_FRAMES 帧重下一次（等于续租，不是新动作）。
 * 绝不再拿 stanceOf(raw) 当「还在跑」的证据。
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

  // 刚续过租：这一帧什么都不发（限流），但不许 abort 它。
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
 * 第 51/54/56 代：**贴身持有 peel** —— 武器打不疼时，绝不把正在起作用的 clear_pocket 顶掉。
 *
 * 持有窗口按**进展**判定，不按秒表（第 51 代铁证：peel 把 0.4 米拉到 7.86 米）。
 * 第 56 代改两处：
 *   ① 门槛从 GRAB_DIST(0.9m) 放宽到 PEEL_HOLD_DIST(1.3m) —— 僵尸在门口那一米来回摆时
 *      不许松手改发 nav_head（nav_head 会把 clear_pocket 顶掉，两代净位移都是 0）。
 *   ② 姿态新鲜度只看自己下发的帧账，每 GLUE_HOLD_FRAMES 帧**重下一次续租**，
 *      不再被快照里的旧姿态名骗住（第 56 代那 10 秒一动不动就是这么来的）。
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

  // 刚续过租：这一帧什么都不发（限流），但不许 abort 它。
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

    if (info.contact === 0 && !noRoute) clearContactLedgers(memo);

    // ★★ 第 55/56 代：手里能打死东西 + 已经贴在身上 → 打（并持续续租）。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // 第 51/54/56 代：打不疼的武器被贴住 → 让 peel 跑完，绝不拿 nav_head 顶掉它。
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
  GRAB_WALK_TAG: GRAB_WALK_TAG
};
