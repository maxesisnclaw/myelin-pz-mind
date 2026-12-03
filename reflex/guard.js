/**
 * reflex/guard.js —— 贴脸保命反射（第 53 代：peel 到期后必须能重新接回来）。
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
 *
 * ── 第 50 代修的账：冲刺在「被抓」状态下是空转的 ─────────────────
 * 8.6 秒里 6 次 run:true，最近距离始终 0.3~0.75 米，生命 79%→39%。
 * 于是加了有时限的挣脱窗口（grabbed_shove_free，推 1 秒 → 冲 2 秒）。
 *
 * ── 第 51 代修的账：那个挣脱窗口几乎没被用上，因为冲刺先把它顶掉了 ──
 * 第 50 代最后 12.5 秒的原始轨迹（每一行都是真的）：
 *   [-12.5s] guard INTERRUPT busy=combat_stance reason=zombie_at_arm_escape
 *            → abort(call) combat_stance reason=guard preempted a sustained call
 *   [-11.7s] guard -> nav_head SW run:true  (weak_weapon_keep_moving)   0.55 米
 *   [-10.5s] guard -> nav_head SW run:true                               0.06 米
 *   [-8.5s]  guard -> nav_head SE run:true  (zombie_at_arm_escape)       1.11 米
 *   [-7.7s]  guard -> nav_head W  run:true  (weak_weapon_keep_moving)    0.37 米
 *   [ 0.0s]  生命 58.2%，流血 7 处、感染未包 5 处
 * 同期地标「超市 70→71 格」几乎不动 —— 又一次净位移≈0。
 *
 * 而**同一代开头**留下了正面的铁证：当时 control.combat 是
 *   stance=clear_pocket, phaseName=peel, retreatFrames=155
 * 就在那个状态下，最近距离从 0.4 米一路拉到 7.86 米（相邻两帧快照），
 * 人真的脱身了。也就是说：
 *   · clear_pocket 的 peel **在被抱住时有效**；
 *   · guard 的 run:true 冲刺在被抱住时**无效**；
 *   · 而第 51 代之前，guard 会在贴身瞬间把正在 peel 的战斗姿态 abort 掉，
 *     换成那个无效的冲刺 —— 把自己唯一的活路亲手掐了。
 *
 * 第 51 代第三条硬规则：**贴身且武器打不疼时，绝不抢占正在跑的 clear_pocket。**
 *   触发（同时）：① !lethal（含空手）；② contact >= 1 且 nearest <= GRAB_DIST(0.9 米)；
 *   动作：若 control.combat.stance 已经是 clear_pocket → 这一帧什么都不发
 *        （interrupt:false、action:null），让引擎把 peel 跑完；
 *        否则按 GLUE_HOLD_FRAMES 限流重新租一次 clear_pocket。
 *   硬上限：连续持有超过 GLUE_HOLD_MAX 帧（24 帧 = 6 秒）仍未拉开，
 *        就放弃持有、退回原来的「能跑就跑」，绝不无限等 —— 死等的形状
 *        第 43 代已经吃过一次（原地站 5 秒，伤口 1 → 7 处）。
 *
 * ── 第 52 代修的账：耐力见底还在空烧冲刺 ────────────────────────
 * 现场铁证：endurance 掉到 1（满值约 100，也就是约 1%），guard 却一帧接一帧
 * 下发 run:true 的 nav_head；角色一步没拉开，仅剩的耐力被烧光，
 * 紧接着 march 两次被打断在第 0 步 —— 上层技能连路都起不了步。
 *
 * 冲刺本质是「烧耐力换距离」。耐力见底时它换不回距离，只剩代价。
 * 所以本代只改一件事：**这一脚该冲还是该走，不再由 guard 自己拍**，
 * 一律问 lib.flee.escapePace（它背后是 lib/stamina 那份全仓唯一的耐力闸门）。
 *   · pace.run === true  → 原样（贴脸仍冲刺，2.2~5 米仍静默步行）；
 *   · pace.run === false → lib.flee 已经把动作降成 run:false 的静默步行，
 *     guard 在 reason 尾巴上加 `|low_endurance_walk` 标记，黑盒一眼可核。
 * 限流、航向锁存、拉黑账本、ARM_REACH / CONTACT_DIST / GRAB_DIST 一个字都没改：
 * 步行时仍然按 FLEE_COOLDOWN_FRAMES 限流，绝不每帧重发。
 * 也没有新增任何「站桩」分支 —— 步行仍是移动（nav_head 照旧下发）。
 *
 * ── 第 53 代修的账：持有 peel 的时限一到，就永久关掉了唯一有效的脱身手段 ──
 * 第 52 代最后 30 秒原始轨迹（每一行都是真的）：
 *   [-11.3s] guard INTERRUPT busy=nav_head reason=zombie_at_arm_escape
 *            -> nav_head {"dir":"S","dist":12,"run":true}      最近 1.44 → 1.0 米
 *   [- 6.6s] tactics -> nav_head {"dir":"E","dist":20,"run":true} (crowded_break_out)
 *   [- 6.1s] guard INTERRUPT busy=nav_head reason=zombie_at_arm_escape
 *            -> nav_head {"dir":"S","dist":12,"run":true}      最近 1.04 → 0.53 米
 *   [- 4.8s] 最近 0.30 米；[- 4.3s] 第二处伤口；[- 3.8s] 感染未包
 *   [- 0.6s] 最近 0.36 米，流血 4 处、感染未包 3 处，生命 78.2%
 * 也就是说：同一只僵尸从 -12 秒一直贴到最后（0.28~1.04 米来回摆动），
 * 5 秒里换了三个方向（S12 / E20 / S12）、6 次 run:true，净位移依然是 0。
 *
 * 病因不是没写对判据，而是**那条判据只在前 6 秒有效**：
 * holdPeelWhenGrabbed 的硬上限用满 GLUE_HOLD_MAX（24 帧）之后，旧代码
 * 直接 return null，而且从此再也不重租 —— 之后整段接触里
 * 每一帧都走「能跑就跑」，也就是那个被测过无数次证明无效的冲刺。
 * 第 43 代加那个上限的本意是「不许死等」，不是「从此不许再试」。
 *
 * 本代只改这一处：持有窗口到点后，**先交还方向盘让普通撤离跑 GLUE_BREAK_GAP 帧
 * （8 帧 = 2 秒），然后把持有窗口重新起算**，交替往复。
 *   · 不再有「永久放弃」这条路 —— 贴着不放就一直有 peel 可用；
 *   · 也没有「无限死等」—— 每 6 秒必让出 2 秒给冲刺/步行，形状与
 *     第 46 代的「打 2 秒 → 逃 2 秒」同源。
 * 接触解除时（贴身圈 0 只且路是通的）guardGlueSince / guardGlueFrame /
 * guardGlueNext 一起清零，下次从干净账本开始。
 * 其余一切原样：GLUE_HOLD_FRAMES 的重租限流、cornered 状态机、shoveToFree、
 * ARM_REACH / CONTACT_DIST / GRAB_DIST、航向锁存、拉黑账本、耐力闸门，
 * 一个字都没动，也没有新增任何站桩分支。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * UI 层：只在 raw.ui 有字段时扫一遍 windows（现场 9 条），命中即返回。
 * 僵尸层：整帧只扫一遍 nearestZombies，一次循环同时算出 nearest / 2.5 米内只数 /
 * 1.3 米内只数 / 最近那只是否倒地或近战可达。
 * 帧账本全是常数级读写，没有循环、没有数组重建；威胁趋势追踪每帧只写两个数。
 * 耐力判据每帧只解析一次函数（stamina 取用不计入循环），没有新增遍历。
 * 第 53 代的持有窗口只多读写一个帧号（guardGlueNext），没有新增扫描。
 *
 * ── 保留的硬规则 ──────────────────────────────────────────────
 * 一、能跑就跑（默认）：<= 2.2 米站立僵尸冲刺 12 格；2.2~5 米静默步行 8 格；
 *     耐力见底时 <- 两者都降成 run:false 步行（第 52 代）。
 *     按 FLEE_COOLDOWN 限流；方向一律问 lib.flee.escapeRanked(raw, {banned})，
 *     并且**锁存航向**（FLEE_HEADING_TTL），不许每帧改主意。
 * 二、非贴身还手仍严格：血量 > 70、伤口干净、2.5 米内只一只、已倒地或近战可达，
 *     **而且手里那把真的能打死东西**（canKillNow）。
 * 三、打不疼的武器不许长站：只允许挣脱窗口与上面那条「贴身持有 peel」，其余时间一律脱离。
 * 四、被抱住且打不疼时，peel 有 6 秒窗口 + 2 秒让路的节奏，永不永久关闭（第 53 代）。
 * 另外：附近干净（> 5 米）且在流血、有干净敷料时才蹲下包扎。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
/**
 * 第 51 代：真正「被抱住」的距离线（米）。
 * 这一条以内引擎不接受位移（两代实测净位移为 0），冲刺纯属烧耐力烧帧；
 * 这一段唯一的有效动作是 clear_pocket 的推搡与 peel。
 */
const GRAB_DIST = 0.9;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。 */
const GLUE_HOLD_FRAMES = 4;
/** 贴身持有最多这么多帧（4Hz → 6 秒）；到点还没拉开就让出方向盘，绝不无限等。 */
const GLUE_HOLD_MAX = 24;
/**
 * 第 53 代：持有窗口到点之后，先让普通撤离跑这么多帧（4Hz → 2 秒），
 * 然后把持有窗口重新起算 —— 交替往复，不再「用满 6 秒就永久关闭」。
 * 现场铁证见文件头：一只僵尸连贴 12 秒，前 6 秒之外 peel 一次都没被重租，
 * 后 6 秒全是净位移为 0 的冲刺。
 */
const GLUE_BREAK_GAP = 8;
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
 * 铁证：0.5 米处站 5 秒掉 24% 血，换来 0 击杀。带伤换血永远是亏的。
 */
const CORNERED_FIGHT_MIN_HEALTH = 55;
/**
 * 第 50 代：被抓住时的挣脱窗口。手里那把打不疼、身体又已经证明挪不动，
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
 * 第 52 代：耐力见底时写进 reason 的标记（与 lib.flee.CONSTANTS 同一串字符）。
 * reason 的约定是「基础原因|标记」，见 escapeReason。
 */
const LOW_ENDURANCE_TAG = "low_endurance_walk";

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

/** 当前挂在身上的战斗姿态名（没有就是空串）。 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死。
 *
 * 第 14 代在 lib/weapon.js 里已经定死了口径：只认 minDamage >= 0.9。
 * 本代手里那把开罐器均伤 0.4（minDamage 0.3）、空手更是 0 ——
 * 也就是说站桩的每一刀都换不回一只僵尸，纯粹在挨咬。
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
 * 逃生航向锁存 —— 不许每帧改主意。
 *
 * 第 49 代铁证：SW 冲刺把距离从 0.51 拉到 4.79 米，下一脚重算扇区选成 N，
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

/**
 * 第 52 代：这一脚该冲还是该走 —— 唯一口径在 lib.flee.escapePace
 * （它背后是 lib.stamina 的耐力闸门，全仓共用一份判据）。
 *
 * 返回 { run, tag, endurance }。取不到 lib.flee（旧桥 / 加载顺序异常）时
 * 一律按 { run:true, tag:"" } 处理 —— 缺数据不许把人降成慢走。
 * 每帧只调一次，没有循环。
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
 * reason 的约定：基础原因，耐力见底降成步行时在后面加 `|low_endurance_walk`。
 * 之所以写进 reason 而不是别处：动作账本只留 reason 这一栏，
 * 黑盒核对（以及直播间观众）看一眼 reason 就知道这一脚是被耐力降速的。
 */
function escapeReason(base, pace) {
  if (!pace || pace.run !== false || pace.tag === "") return base;
  return base + "|" + pace.tag;
}

/** 步行档给的距离：耐力见底时不要那一口气 12 格，按静默步行的 8 格走。 */
function walkDistOf(flee) {
  if (flee && flee.CONSTANTS && Number.isFinite(flee.CONSTANTS.WALK_TILES)) {
    return flee.CONSTANTS.WALK_TILES;
  }
  return 8; // 与 lib/flee.js 的 WALK_TILES 同一数字，仅在 lib 缺块时兜底。
}

/**
 * 第 52 代：把「耐力见底」落到动作参数上。
 * lib.flee.escape / action 已经自己会降速（见 lib/flee.js 的 escapePace），
 * 这里再兜一次底 —— 万一别处给的 action 还是 run:true，也在这里改成步行。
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
 * 第 51 代：**贴身持有 peel** —— 被抱住时，绝不把正在起作用的 clear_pocket 顶掉。
 *
 * 触发（同时）：
 *   ① !lethal —— 手里那把打不死东西（含空手）。能杀就交给角斗状态机，不在这里插嘴。
 *   ② contact >= 1 且 nearest <= GRAB_DIST —— 真的贴在身上，不是隔墙。
 *   ③ 持有时间没超过 GLUE_HOLD_MAX 帧 —— 到点就交还方向盘（见下）。
 * 动作：
 *   · 已经挂着 clear_pocket → 这一帧什么都不发（interrupt:false / action:null），
 *     让引擎把 shove + peel 跑完。**这一条是第 51 代修复的核心**：
 *     第 50 代末段那一句 `abort(call) combat_stance reason=guard preempted`
 *     就是把 0.4 米拉到 7.9 米的那只手掐断的地方。
 *   · 还没挂 → 按 GLUE_HOLD_FRAMES 限流重新租一次，不每帧重发。
 *
 * 第 53 代：**期限到了不等于永久关闭**。
 *   持有满 GLUE_HOLD_MAX 之后，先把方向盘交还普通撤离跑 GLUE_BREAK_GAP 帧，
 *   然后把持有窗口重新起算 —— 贴着不放就一直有这个交替节奏，
 *   既不无限死等（第 43 代的教训），也不把唯一有效的脱身手段关掉
 *   （第 52 代末段：连贴 12 秒，后 6 秒全是净位移为 0 的冲刺）。
 *
 * 返回 null 表示「这条不适用 / 这一帧该让路」，交回原来的逻辑。
 */
function holdPeelWhenGrabbed(memo, raw, info, lethal) {
  if (lethal) return null;
  if (info.contact < 1) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > GRAB_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  // 让路窗口：这段里一律返回 null，交给普通撤离去冲/走。
  const pauseUntil = Number(memo.guardGlueNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  // 持有窗口的起点：一旦开始持有就记账；挪开了自然会重新算。
  let since = Number(memo.guardGlueSince);
  if (!Number.isFinite(since) || since < 0 || now < since) {
    memo.guardGlueSince = now;
    since = now;
  }
  // 硬上限：这一次持有到点了 —— 交还方向盘跑 GLUE_BREAK_GAP 帧，再重新起算。
  if (now - since > GLUE_HOLD_MAX) {
    memo.guardGlueSince = now;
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
 *   ① !lethal —— 手里那把打不死东西（含空手）。能杀就交给角斗状态机，不在这里插嘴。
 *   ② info.contact >= 1 且 info.nearest <= CONTACT_DIST —— 确实贴着，不是隔墙。
 *   ③ noRoute —— 身体已经证明自己挪不动（上一脚没挪 / 账本还有拉黑方位）。
 *      这一条最要紧：它把「一次正常的有效冲刺」排除在外，只在冲刺被证明无效时才用推搡。
 *   ④ 挣脱冷却已过。
 *
 * 返回一个动作或 null。用帧号记账，不读时钟。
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
  // 推搡也算「姿态」，粘滞账本要一起记账，免得姿态分支下一帧立刻秒续。
  memo.guardStanceFrame = Number.isFinite(frame) ? frame : memo.guardStanceFrame;
  return {
    interrupt: true,
    reason: "grabbed_shove_free",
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
  // 第 52 代：耐力闸门 —— 本帧只问一次，后面所有撤离分支共用同一个结论。
  // 见底时这一脚降成静默步行，并且 reason 带上 low_endurance_walk 标记。
  const pace = paceOf(raw);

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
      memo.guardShoveNext = 0;
      memo.guardGlueSince = 0;
      memo.guardGlueFrame = 0;
      memo.guardGlueNext = 0;
    }

    // ★ 第 51/53 代最优先的一条：被抱住 + 打不疼 → 让 peel 跑完，别用冲刺顶掉它。
    const glue = holdPeelWhenGrabbed(memo, raw, info, lethal);
    if (glue !== null) return glue;

    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      // 能不能站桩，先问手里那把能不能打死东西、再问血够不够。
      //   两者任一不成立 → 只有脱离窗口，一秒都不许长站。
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      // ★ 必须脱离的窗口：先试着挣脱，再冲刺，绝不续租长姿态。
      if (phase === "break") {
        // 第 50 代：被抓着的时候冲刺是空转的（本代 6 次 run:true、净位移≈0）。
        //   武器打不疼 + 身体已证明挪不动 → 花 1 秒推搡把对方推开，再回来冲。
        const shove = shoveToFree(memo, raw, info, lethal, noRoute);
        if (shove !== null) return shove;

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

    // 默认路径：能跑就跑。限流，绝不顶掉自己正在跑的位移。
    // 第 52 代：能不能冲刺问 pace（耐力见底 → 静默步行），限流门槛一个字没改，
    // 步行时同样按 FLEE_COOLDOWN_FRAMES 限流，不许每帧重发。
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

  // 2.2~5 米：静默步行拉开（第 46 代：不再奔跑），同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    // 第 49 代：已经在走、且僵尸没在缩短距离 → 这一层不出声。
    //   以前这段每 4 帧重发一次，把上一脚 abort 掉重来，技能的长路线永远跑不完。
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
        const baseReason = stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat";
        return {
          interrupt: false,
          // 这一档本来就是步行；耐力见底时同样打上标记，便于黑盒把「为什么慢」对上账。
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
  LOW_ENDURANCE_TAG: LOW_ENDURANCE_TAG
};
