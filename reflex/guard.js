/**
 * reflex/guard.js —— 贴脸保命反射（第 54 代：贴身时不许自己跟自己对撞）。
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
 * 第 49 代三笔账：拉黑判据写成 `=== true` 而账本存帧号（从不生效）；逃生没有航向记忆
 *          （SW 冲到 4.79 米后改选 N，净位移为零）；cornered 只看血量 > 10 不看武器
 *          能否打死东西（钝刀站桩 5 秒掉 24% 血、伤口 1→6 处、零击杀）。
 *          同代给 2.2~5 米档加了「已在移动且威胁没逼近 → 这一层不出声」的闸门。
 * 第 50 代：冲刺在「被抓」状态下是空转的（8.6 秒 6 次 run:true，距离始终 0.3~0.75 米）。
 *          → 加了有时限的挣脱窗口（grabbed_shove_free，推 1 秒 → 冲 2 秒）。
 * 第 51 代：那个挣脱窗口几乎没被用上，因为冲刺先把它顶掉了；而同一代开头留下正面铁证 ——
 *          control.combat 处于 clear_pocket / peel 时，最近距离从 0.4 米拉到 7.86 米。
 *          → 硬规则：贴身且武器打不疼时，绝不抢占正在跑的 clear_pocket。
 * 第 52 代：耐力见底还在空烧冲刺。→ 该冲还是该走一律问 lib.flee.escapePace。
 * 第 53 代：持有 peel 的时限一到就永久关掉唯一有效手段。→ 改成「6 秒 → 让路 2 秒 → 重新起算」。
 *
 * ── 第 54 代修的账：贴身逃命的两个分支在 1 秒内互相 abort ────────────
 * 第 53 代最后 30 秒原始轨迹（每一行都是真的，都是同一次接触）：
 *   [-10.1s] nav_head N30 run:false 还在跑 → FAIL(nav_failed)
 *   [-10.1s] guard -> nav_head NE12 run:true   (zombie_at_arm_escape)    最近 1.37 → 1.05
 *   [- 9.6s] guard INTERRUPT busy=nav_head -> nav_head SW12 run:true (weak_weapon_keep_moving)
 *   [- 8.6s] guard INTERRUPT busy=nav_head -> nav_head S12  run:true (zombie_at_arm_escape)
 *   [- 7.4s] guard INTERRUPT busy=nav_head -> nav_head SW12 run:true (weak_weapon_keep_moving)
 *   [- 7.1s] guard INTERRUPT busy=nav_head -> nav_head SW12 run:true (zombie_at_arm_escape)
 *   [- 5.9s] tactics -> nav_head W20 run:true  (crowded_break_out)        最近 0.72 → 0.48
 *   [- 5.1s] 第二处伤口（Neck）；[- 0.6s] 流血 7 处、感染未包 7 处，生命 41.1%
 * 也就是说：3 秒里 5 次 abort，方向 NE → SW → S → SW → SW，最近距离在
 * 0.48~1.75 米之间摆，最后**定在 0.44~0.48 米不动**，人被咬着站在原地。
 *
 * 病因有两处，都在 patch 里而不是在判据里：
 *
 * 一、`zombie_at_arm_escape`（末尾的默认逃跑路径）**没有**第 49 代给 2.2~5 米档
 *    加的那句「已在移动且威胁没在逼近 → 这一层不出声」。于是它每过 4 帧就把
 *    自己和 `cornered` 分支刚下发的那一步 abort 掉重来。两条路径各自打分、
 *    各自挑方向，谁也不认谁的账 —— 这就是「净位移为 0」的真正来源。
 *     本代补上同一条闸门，但**只信任 guard 自己刚下发的撤离**
 *     （guardMoveRecent：2 帧内），技能正在跑的长路线照样可以被反射抢下来。
 *
 * 二、`holdPeelWhenGrabbed` 的 6 秒上限是**按秒表**算的，不是按有没有效算的。
 *    第 51 代那条铁证恰恰是 peel 在 155 个 retreateFrames 里把距离拉到 7.86 米 ——
 *    这种「正在生效」的持有会被秒表无条件掐断，然后交还给那个无效冲刺。
 *     本代改成**按进展计**：持有期间最近距离只要比本次持有的最小值再拉开
 *    GLUE_PROGRESS_EPS(0.3 米)，就把窗口续期；没有进展才在 6 秒后让路，
 *    而且让路窗口从 2 秒压到 1 秒（peel 才是被证明有效的那一手）。
 *
 * 另外一条硬规矩（两代实测，不许再商量）：**在 GRAB_DIST(0.9 米) 以内，
 * 这一脚一律步行，永不冲刺。** 0.48 米处的 run:true 净位移为 0，只烧耐力；
 * 让路窗口里也一样。所以贴身档的 pace 被强制成 run:false 并打上 |grab_walk 标记。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * UI 层：只在 raw.ui 有字段时扫一遍 windows，命中即返回。
 * 僵尸层：整帧只扫一遍 nearestZombies，一次循环同时算出 nearest / 1.3 米内只数 /
 * 最近那只是否倒地或近战可达。帧账本全是常数级读写，没有循环、没有数组重建。
 * 第 54 代只多读写三个帧号/距离数字，没有新增任何扫描。
 *
 * ── 保留的硬规则 ──────────────────────────────────────────────
 * 一、能跑就跑（默认）：<= 2.2 米站立僵尸冲刺 12 格（贴身 0.9 米内改成步行）；
 *     2.2~5 米静默步行 8 格；耐力见底时两者都降成 run:false（第 52 代）。
 *     方向一律问 lib.flee.escapeRanked(raw, {banned})，并且**锁存航向**。
 * 二、非贴身还手仍严格：血量 > 70、伤口干净、2.5 米内只一只、已倒地或近战可达，
 *     而且手里那把真的能打死东西（canKillNow）。
 * 三、打不疼的武器不许长站：只允许挣脱窗口与「贴身持有 peel」，其余时间一律脱离。
 * 四、被抱住且打不疼时，peel 一直持有到「真的没有再拉开」为止（第 54 代），
 *    没有进展才让路 1 秒 —— 既不无限死等，也不把唯一有效的手段关掉。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/**
 * 真正「被抱住」的距离线（米）。
 * 这一条以内引擎不接受位移（两代实测净位移为 0），冲刺纯属烧耐力烧帧；
 * 这一段唯一的有效动作是 clear_pocket 的推搡与 peel。
 * 第 54 代起：这一条以内一律步行，永不冲刺。
 */
const GRAB_DIST = 0.9;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。 */
const GLUE_HOLD_FRAMES = 4;
/** 贴身持有最多这么多帧（4Hz → 6 秒）**还没有任何进展**就让出方向盘。 */
const GLUE_HOLD_MAX = 24;
/**
 * 第 54 代：持有窗口按**进展**续期 —— 距离比本次持有的最小值又拉开这么多米，
 * 就算 peel 正在生效，把窗户重新起算。
 * 铁证：clear_pocket / peel 状态下最近距离从 0.4 米拉到 7.86 米（第 51 代）。
 * 按秒表算会把这些正在生效的持有无条件掐断。
 */
const GLUE_PROGRESS_EPS = 0.3;
/**
 * 第 54 代：没有进展时，先让普通撤离跑这么多帧（4Hz → 1 秒）再重新起算。
 * 第 53 代用的 2 秒太长 —— 那 2 秒里 peel 被 abort、冲刺空转，人被咬了 4 口。
 */
const GLUE_BREAK_GAP = 4;
const CORNERED_CROWD = 2;       // 贴身圈里挤这么多只 = 被夹住
const CORNERED_MIN_HEALTH = 10; // 低于这个血量就别还手了，先赌一把跑
/**
 * 角斗的硬时限：最多连续这么多帧（4Hz → 2 秒）挂在 combat_stance 上。
 * 到点必须脱离 —— 否则 clear_pocket 在 0.46 米既推不开也挤不出。
 */
const CORNERED_FIGHT_FRAMES = 8;
/** 强制脱离窗口：这么多帧里只许冲刺撤离，不许再续租战斗姿态。 */
const CORNERED_BREAK_FRAMES = 8;
/** 血量在这条线以下，即使被夹住也不许站桩硬换。 */
const CORNERED_FIGHT_MIN_HEALTH = 55;
/**
 * 被抓住时的挣脱窗口：手里那把打不疼、身体又已经证明挪不动，
 * 就允许下发一次推搡姿态，最多这么多帧（4Hz → 1 秒）。
 */
const SHOVE_BREAK_FRAMES = 4;
/** 挣脱之后的冷却：这么多帧内只许冲刺，不许再要姿态。4Hz → 2 秒。 */
const SHOVE_COOLDOWN_FRAMES = 8;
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
 * 第 54 代：自己刚下发的撤离在这么多帧内算「还是我在跑」。
 * 只有这种情况才允许「这一层不出声」；超过这个窗口的移动一律视为
 * 别人的（技能的长路线），反射照样可以抢下来。
 */
const OWN_MOVE_FRAMES = 2;
/**
 * 第 52 代：耐力见底时写进 reason 的标记（与 lib.flee.CONSTANTS 同一串字符）。
 * reason 的约定是「基础原因|标记」，见 escapeReason。
 */
const LOW_ENDURANCE_TAG = "low_endurance_walk";
/**
 * 第 54 代：贴身（<= GRAB_DIST）强制步行时写进 reason 的标记。
 * 0.48 米处的 run:true 两代实测净位移为 0，只烧耐力，所以一律降成步行。
 */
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
 * 第 54 代：这段正在跑的移动，是不是**反射自己刚下发的**那一脚。
 *
 * 为什么必须问这一句：`movingAlready` 对技能的长路线也返回 true，
 * 如果见到「在跑」就不出声，一次正在走向僵尸的 march 会被放行。
 * 所以只有「2 帧内我刚下发过撤离」才算自己的账，其余一律可以被抢。
 */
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
 * 手里这把到底能不能把僵尸打死。
 * lib/weapon.js 已经定死了口径：只认 minDamage >= 0.9。
 * 空手 = false（拳头换不回命）；找不到 lib.weapon 时返回 true，退回旧行为。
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
 * 第 49 代：账本存的是**帧号数字**，旧代码判 `banned[dir] === true` 永远为假。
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
 * 逃生航向锁存 —— 不许每帧改主意。
 *
 * 第 49 代铁证：SW 冲刺把距离从 0.51 拉到 4.79 米，下一脚重算扇区选成 N，
 * 距离又交回 0.83 米，全场净位移≈0（消防局地标 111→108→111 米来回晃）。
 * 现在的规矩：
 *   ① 已锁存的航向只要 (a) 没被账本拉黑、(b) 还在 sectors 给的候选里、(c) 没超过
 *      FLEE_HEADING_TTL，就继续用它 —— 哪怕此刻另一扇区看着更空；
 *   ② 只有在被身体证明走不动（拉黑）或 sectors 明确不给这条时，才重新挑；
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

/**
 * 第 52 代：这一脚该冲还是该走 —— 唯一口径在 lib.flee.escapePace
 * （它背后是 lib.stamina 的耐力闸门，全仓共用一份判据）。
 *
 * 返回 { run, tag, endurance }。取不到 lib.flee 时一律按 { run:true, tag:"" }。
 */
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
 * 第 54 代：把「贴身」这两个字落到 pace 上。
 *
 * 在 GRAB_DIST(0.9 米) 以内，引擎根本不接受位移 —— 两代实测：
 * 0.28~1.04 米之间反复冲刺，净位移 0，只把耐力烧光。
 * 所以这一档无条件降成步行，并在 reason 里打上 |grab_walk，黑盒一眼可核。
 * 耐力见底那一路（lib.flee.escapePace 给的 run:false）优先照旧。
 */
function paceForContact(pace, info) {
  if (pace && pace.run === false) return pace;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return pace;
  return { run: false, tag: GRAB_WALK_TAG, endurance: pace ? pace.endurance : null };
}

/**
 * reason 的约定：基础原因，后面用 `|` 挂标记（耐力见底 / 贴身只能走）。
 * 写进 reason 而不是别处：动作账本只留 reason 这一栏，
 * 黑盒核对与直播间观众看一眼 reason 就知道这一脚为什么是走不是跑。
 */
function escapeReason(base, pace) {
  if (!pace || pace.run !== false || pace.tag === "") return base;
  return base + "|" + pace.tag;
}

/** 步行档给的距离：耐力见底 / 贴身时不要那一口气 12 格，按静默步行的 8 格走。 */
function walkDistOf(flee) {
  if (flee && flee.CONSTANTS && Number.isFinite(flee.CONSTANTS.WALK_TILES)) {
    return flee.CONSTANTS.WALK_TILES;
  }
  return 8; // 与 lib/flee.js 的 WALK_TILES 同一数字，仅在 lib 缺块时兜底。
}

/**
 * 把 pace 落到动作参数上。
 * lib.flee.escape / action 已经自己会降速，这里再兜一次底 ——
 * 万一别处给的 action 还是 run:true，也在这里改成步行。
 * 只改「怎么走」，**不改方向**：方向仍由 issueEscape 的航向锁存决定。
 */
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
 * 第 51/54 代：**贴身持有 peel** —— 被抱住时，绝不把正在起作用的 clear_pocket 顶掉。
 *
 * 触发（同时）：
 *   ① !lethal —— 手里那把打不死东西（含空手）。
 *   ② contact >= 1 且 nearest <= GRAB_DIST —— 真的贴在身上，不是隔墙。
 * 动作：
 *   · 已经挂着 clear_pocket → 这一帧什么都不发（interrupt:false / action:null），
 *     让引擎把 shove + peel 跑完。**这是第 51 代修复的核心**。
 *   · 还没挂 → 按 GLUE_HOLD_FRAMES 限流重新租一次，不每帧重发。
 *
 * 第 54 代：持有窗口改按**进展**判定，不再按秒表。
 *   ① 持有期间最近距离只要比本次持有的最小值又拉开 GLUE_PROGRESS_EPS，
 *      就说明 peel 正在生效（铁证：0.4 米 → 7.86 米），窗口立刻续期；
 *   ② 只有「连续 GLUE_HOLD_MAX 帧一点进展都没有」才让路 GLUE_BREAK_GAP 帧，
 *      然后重新起算 —— 既不无限死等（第 43 代教训），
 *      也不把正在生效的持有掐断（第 53 代最后 30 秒的血账）。
 *
 * 返回 null 表示「这条不适用 / 这一帧该让路」，交回原来的逻辑。
 */
function holdPeelWhenGrabbed(memo, raw, info, lethal) {
  if (lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  // 让路窗口：这段里一律返回 null，交给普通撤离走（走，不是冲 —— 见 paceForContact）。
  const pauseUntil = Number(memo.guardGlueNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  // 持有窗口的起点：一旦开始持有就记账。全新一次接触时把进展账本清空。
  let since = Number(memo.guardGlueSince);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo.guardGlueSince = now;
    since = now;
    memo.guardGlueClosest = info.nearest;
  }

  // ★ 第 54 代：按进展续期。距离比本次持有的最小值又拉开一截 = peel 在生效。
  let closest = Number(memo.guardGlueClosest);
  if (!Number.isFinite(closest) || closest <= 0) {
    closest = info.nearest;
    memo.guardGlueClosest = closest;
  }
  if (info.nearest < closest) {
    // 被拉得更近了：把最小值下修（但不续期 —— 被拉近不是进展）。
    memo.guardGlueClosest = info.nearest;
    closest = info.nearest;
  } else if (info.nearest >= closest + GLUE_PROGRESS_EPS) {
    // 真的拉开了：续期，并且把新的基准抬上来，免得下一帧又被当成没进展。
    memo.guardGlueClosest = info.nearest;
    memo.guardGlueSince = now;
    memo.guardGlueNext = 0;
    since = now;
  }

  // 硬上限：这一段持有一直没进展 —— 让路 GLUE_BREAK_GAP 帧，再重新起算。
  if (now - since > GLUE_HOLD_MAX) {
    memo.guardGlueSince = now;
    memo.guardGlueClosest = info.nearest;
    memo.guardGlueNext = now + GLUE_BREAK_GAP;
    return null;
  }

  if (stanceOf(raw) === "clear_pocket") {
    // 正在 peel —— 什么都别做，尤其别 abort 它。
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

/**
 * 第 50 代：被「抱住」时的挣脱窗口。
 *
 * 触发要四个条件同时成立，缺一个都不做：
 *   ① !lethal —— 手里那把打不死东西（含空手）。
 *   ② info.contact >= 1 且 info.nearest <= CONTACT_DIST —— 确实贴着，不是隔墙。
 *   ③ noRoute —— 身体已经证明自己挪不动（上一脚没挪 / 账本还有拉黑方位）。
 *   ④ 挣脱冷却已过。
 */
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

/**
 * 角斗的帧账本：打 CORNERED_FIGHT_FRAMES 帧，就必须进 CORNERED_BREAK_FRAMES 帧的脱离窗口。
 * 返回 "fight"（还能打）/ "break"（必须脱离）。只读写常数级字段，没有循环。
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
    book.breakUntil = now + CORNERED_BREAK_FRAMES;
    book.since = now + CORNERED_BREAK_FRAMES;
    return "break";
  }
  return "fight";
}

/**
 * 第 48 代：UI 平面兜底 —— 本帧第一件事。
 * 全部判定都委托给 lib.ui.uiReflex，本函数只做三件收窄的事：
 *   ① 找不到 lib.ui → null，静默跳过；
 *   ② 抛错 / 返回 null / 没有带 name 的 action → null；
 *   ③ 拿到有效 action → 翻成 { interrupt:true, reason:"ui_blocked", action }。
 */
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
  // memo 缺失时给 lib.ui 一份一次性账本：它优先读 mem 再读模块级兜底。
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。放在僵尸扫描之前。
  const uiBlocked = uiInterrupt(raw, memo);
  if (uiBlocked !== null) return uiBlocked;

  const info = scan(raw, view);
  const health = healthOf(view, raw);
  const lethal = canKillNow(raw);
  const closing = threatDelta(memo, raw, info.nearest) > CLOSING_EPS;
  // 第 52 / 54 代：这一脚该冲还是该走 —— 先问耐力闸门，再看是不是贴身（贴身一律走）。
  const pace = paceForContact(paceOf(raw), info);
  // 第 54 代：这一脚已经在跑、而且是反射自己刚下发的那一脚 → 别 abort 重来。
  const ownMove = movingAlready(raw) && ownMoveRecent(memo, raw);

  if (info.nearest < ARM_REACH) {
    // 每帧只对账一次，结果后面几个分支复用。
    const stuckDir = reconcileStuck(memo, raw);
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) {
      // 贴身圈里 0 只且路是通的 = 接触解除，所有账本清空，下次重新算。
      memo.guardCornered = null;
      memo.guardEscapeBlocked = false;
      memo.guardFleeHeading = null;
      memo.guardShoveNext = 0;
      memo.guardGlueSince = 0;
      memo.guardGlueFrame = 0;
      memo.guardGlueNext = 0;
      memo.guardGlueClosest = 0;
    }

    // ★ 第 51/53/54 代最优先的一条：被抱住 + 打不疼 → 让 peel 跑完，别用冲刺顶掉它。
    const glue = holdPeelWhenGrabbed(memo, raw, info, lethal);
    if (glue !== null) return glue;

    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      // 能不能站桩，先问手里那把能不能打死东西、再问血够不够。
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      // ★ 必须脱离的窗口：先试着挣脱，再撤离，绝不续租长姿态。
      if (phase === "break") {
        const shove = shoveToFree(memo, raw, info, lethal, noRoute);
        if (shove !== null) return shove;

        const frame = frameOf(raw);

        // 第 54 代：已经在跑、而且是**我自己刚下发**的那一步，威胁也没在逼近 → 让它跑完。
        //   旧代码用的是裸 movingAlready，会把技能的长路线也放行；这里只认自己的账。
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

      // 注意：这里**不再**清 guardEscapeBlocked。清掉就等于把下一帧的 cornered 掀翻，
      // 让默认逃跑分支插进来 abort 掉刚下发的姿态 —— 那正是第 47 代的死循环。
      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // 默认路径：能跑就跑。
    // ★ 第 54 代的要害：这里以前**没有**第 49 代给 2.2~5 米档加的那句闸门，
    //   于是它每 4 帧就把自己和 cornered 分支刚下发的那一步 abort 掉重来 ——
    //   第 53 代最后 30 秒 3 秒内 5 次 abort、方向 NE→SW→S→SW→SW、净位移 0。
    //   现在只认「反射自己 2 帧内下发的那一脚」，技能的长路线照样可以被抢。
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

  // 2.2~5 米：静默步行拉开（第 46 代：不再奔跑），同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    // 第 49 代：已经在走、且僵尸没在缩短距离 → 这一层不出声。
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
    // 附近彻底干净了：航向记忆与挣脱账本一起作废，下次重新算。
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
