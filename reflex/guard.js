/**
 * reflex/guard.js —— 贴脸保命反射（第 60 代：咬伤可救，加一条「包咬伤」支）。
 *
 * ── 第 60 代修的是**两个基于错误前提的分支**（不是调参）───────────
 * 前提错了，后面每一条判据都会跟着错。这一代逐帧实测推翻了两句老话：
 *
 * 一、**「伤口被咬就等死」是错的。** 第 59 代当场回读到：
 *      包扎前 Torso_Lower：bleeding:true, bitten:true, woundInfected:true, bandaged:false
 *      撕抹胸拿到干净 Base.RippedSheets → bandage{emergency:true} accepted →
 *      下一帧同一部位：bleeding:false, **bitten:false**, bandaged:true,
 *      pain 50.09 → 20.91（woundInfected 仍 true，那是要抗生素的另一件事）。
 *    也就是说 bitten 是**可逆字段**，而旧代码里「只有咬伤、没在流血」的伤口
 *    根本没有任何一条分支去处理它（止血支只数 bleeding）—— 白白放掉一个可以压住的窗口。
 *    现在新增 biteTreatStep：只有咬伤、血还厚时，僵尸 > 6 米就当场包。
 *
 * 二、**摘要那句「有敷料 N 件」不可信。** 同一帧摘要写「有敷料 2 件」，
 *    包里唯一两件是 Base.RippedSheetsDirty（脏布条）与 Base.DishCloth（抹布），
 *    bandage 回 queued:[] + untreatedForLackOfBandages —— 一件都用不上。
 *    所以 hasCleanDressing 的本地兜底词表按引擎字段重写：抹布一律不算，
 *    脏的一律不算，穿在身上的 base:bandage 贴图也不算（第 20 代的老坑）。
 *
 * ── 第 59 代的血账（本文件的主体，本次没动）──────────────────────
 * 那一代活了约 10 分钟、击杀 4 只，最后 11 秒的黑盒轨迹是这样的：
 *
 *   [-11.0s] 1.37m  guard -> nav_head {"dir":"N","dist":12,"run":true}   ← abort 掉 combat_stance
 *   [-10.8s] 0.93m  guard -> combat_stance clear_pocket                   ← abort 掉 nav_head
 *   [-10.5s] 0.39m  距离崩了
 *   [-9.3s]  1.55m  guard -> nav_head run:true                            ← 又一次 abort
 *   [-8.3s]  0.45m  guard -> combat_stance clear_pocket                   ← 又一次 abort
 *   [-4.0s] ~ [-1.0s]  流血 1 → 5 处、感染 1 → 6 处、生命 86.9% → 56.1%
 *
 * 距离全程在 0.15~1.82 米之间摆动，**每跨过一次 1.3 米就换一次分支**，
 * 两条分支每 1~1.5 秒互相打断一次。后果不是「跑错了方向」，而是
 * **clear_pocket 的相序永远从头再来，一次都没跑完整**。
 * 对比同一套姿态在无人打扰时：0.89 米 → 4.85 米、只掉 0.4% 血；
 * 数次在 0.05~0.5 米被四只僵尸围着，靠姿态硬扛 5 秒只掉 0.5% 血。
 * 也就是说**手是有效的，被打断才致死**。
 *
 * ── 第 58 代（活过那一代之后立刻归档的那一代）的第二种死法 ──────────
 * 那一次不是被咬死，是**流血死**，而且发生得比任何一次咬伤都安静：
 *
 *   [-14.7s] 生命 73.9%  流血 4 处  有敷料 1 件  最近僵尸 0.41m
 *   [-5.2s]  生命 23.9%  流血 5 处  有敷料 1 件  最近僵尸 1.07m（已经出到室外）
 *   [-2.9s]  生命 13.2%  流血 5 处  有敷料 1 件  最近僵尸 5.10m ← 终于过 5 米线
 *   [-0.2s]  生命  0.2%  流血 5 处  有敷料 1 件  最近僵尸 10.31m
 *
 * 僵尸体在最后 5 秒已经一路退到 10 米开外，人却没有拿出那件敷料 ——
 * 因为止血分支的闸门是固定的 `TREAT_CLEAR_DIST = 5 米`：僵尸退到 5 米外时
 * 人只剩 13.2% 血，剩 2.9 秒，5 处伤口根本包不完。
 * **结论：失血的时钟比僵尸的时钟快得多。** 5 处流血 = 每秒约 1.2% 生命，
 * 四分钟就能从满血流到零；而一只 4 米外的僵尸走过来要三秒。等它退到 5 米
 * 再动手，等于把命押在「它一定不会再回来」上。
 *
 * ── 本版的铁律（一条都没放宽）─────────────────────────────────
 * 一、**ARM_REACH(1.7 米) 以内，只允许返回 combat_stance，绝不发 nav_head。**
 *     · 手里能致死 → grab_fight（续租 clear_pocket 打）
 *     · 打不疼 → peel（**无条件续租**，不再有「没进展就让路」的投降分支）
 *     · 被夹住 → 先试挣脱窗口（shove，也是姿态），然后仍然是姿态
 *     · 其余一切 → 「继续持有姿态」，什么都不发
 *   nav_head 只在 ARM_REACH 之外（2.2~5 米静默步行）使用。
 *   实际含义：贴身圈不再有第二个会抢方向盘的来源，活锁的物理条件消失。
 * 二、**血流成河时，包扎优先于拉开距离。**
 *    流血 >= 3 处，或者生命 <= 60%：闸门从 5 米降到 **2 米**，并且这一支排在
 *    撤离分支**之前**（否则「僵尸在 3~5 米」会一直抢占，人一边退一边流干）。
 *    生命 <= 35%：闸门放宽到 **8 米** —— 这时候宁可站着包，也不许再跑了。
 * 三、**只有咬伤时守 6 米这条线**（第 60 代）：`bitten:true` 且没在流血、血还厚，
 *    僵尸 > 6 米就当场包；两档距离（6 米 vs 撤离的 5 米）不重叠，不会互相穿越。
 *
 * ── 保留的硬规则（别回退）────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：绝不站桩换血，只走 peel / 挣脱窗口（第 43~56 代）。
 * 三、只有 minDamage >= 0.9 的武器才允许 grab_fight_armed 贴脸打（第 55 代）。
 *    枪是 ranged，killPowerOf 恒 0 —— 这个口径正确，枪走 invokeFirearmBand 独立通路。
 * 四、姿态靠**续租**维持，新鲜度只认自己下发的帧账 —— 绝不看 control.combat.stance
 *    （那是租约到期后仍留着的旧值，第 55 代因此 10 秒一动不动）。
 * 五、「有没有绷带」只认引擎字段：扁平 lib.carriedDressingCount → 逐件 lib.isDressingItem
 *    且非脏 → 最后才是本地兜底（抹布 / 脏布条 / 绷带贴图一律不算，第 55 / 59 / 60 代血账）。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资、开枪全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸 —— 贴身圈的唯一边界
const CONTACT_DIST = 1.3;       // 米：僵尸在咬人，身体被顶住走不动（只用于统计与逃脱窗口）
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/**
 * peel / grab_fight 的**持有窗口**（米）＝ ARM_REACH。
 *
 * 第 56 代：0.9 → 1.3（僵尸挤在门口时距离本来就在 0.4~1.1 米跳，一跳到 1.0 米
 *           hold 就松手，掉进 cornered 分支发 nav_head，把正在跑的 clear_pocket 顶掉）。
 * 第 58 代：1.3 → 1.7（1.3~1.7 米是空洞，那里只能发 nav_head，
 *           而 1.56 米发 nav_head 的实测结果是距离崩到 0.39 米）。
 * 第 59 代：常量不动，**把闸门真的接上它**（第 58 代只改了常量没改闸门，空洞依旧）。
 */
const PEEL_HOLD_DIST = ARM_REACH;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。这也是「续租」的节拍。 */
const GLUE_HOLD_FRAMES = 4;
/**
 * 贴身持有最多这么多帧（4Hz → 6 秒）没有进展就……**仍然续租**。
 * 第 59 代把它降级成纯审计字段：投降分支已被删除（见文件头「本版的铁律」）。
 * 保留常量是为了老的黑盒对账脚本不炸。
 */
const GLUE_HOLD_MAX = 24;
/** 持有窗口按**进展**续期：距离比本次持有的最小值又拉开这么多米，就重新起算。 */
const GLUE_PROGRESS_EPS = 0.3;
/** 没有进展时，先让普通撤离跑这么多帧（4Hz → 1 秒）再重新起算。 */
const GLUE_BREAK_GAP = 4;
/**
 * ★ 第 55 代：手里有致死武器、已经贴到 GRAB_DIST 以内 → 进 clear_pocket。
 * 最多连续这么多帧（4Hz → 5 秒）没有进展就让路，然后重新起算。
 * （致死分支的这一手是有意保留的：它让路之后落到的是排骨架，也是姿态，不会再发 nav_head。）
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
/** 常规止血的安全距离（米）：没伤到要命的程度时，僵尸退这么远才值得站着包。 */
const TREAT_CLEAR_DIST = 5;
/**
 * ★★ 第 59 代新增：**失血加急的三条线**。
 *
 * 5 处流血的实测失血速度约 1.2% 生命/秒（90.5% → 0 用了约 4 分钟，几乎线性）。
 * 一只僵尸从 4 米走到贴身要三秒。所以「等僵尸退到 5 米外再包」在重伤时是自杀：
 * 第 58 代就是在 13.2% 血量、5 处流血、僵尸 5.10 米的那一刻才开始有资格包，
 * 2.9 秒后人就没了。重伤时正确的取舍是**先包再跑**，因为跑不治流血，包能。
 */
const TREAT_URGENT_WOUNDS = 3;      // 未包扎流血 >= 3 处 = 加急
const TREAT_URGENT_HEALTH = 60;     // 生命 <= 60% = 加急
const TREAT_URGENT_CLEAR = 2.0;     // 加急时的安全距离（米）：基本只要求「嘴不在身上」
const TREAT_DESPERATE_HEALTH = 35;  // 生命 <= 35% = 拼命
const TREAT_DESPERATE_CLEAR = 8.0;  // 拼命时宁可站着包，僵尸多远都不许再换成逃跑
/** 加急止血的最短重发间隔（4Hz → 1 秒），避免每帧刷一条 bandage。 */
const TREAT_REISSUE_FRAMES = 4;
/**
 * ★★ 第 60 代新增：**包咬伤的安全距离（米）**。
 *
 * 铁证：第 59 代僵尸 > 6 米时 `bandage{emergency:true}` 当场 accepted
 * （queued 里 ISApplyBandage 带 bandageItemId），下一帧同一部位 bitten 由 true 变 false、
 * bleeding 转 false、pain 50.09 → 20.91。贴身（< 1.7 米）时不许调 ——
 * 那一圈归 peel，嘴不在身上才轮得到低头包。
 *
 * 和撤离线（FLEE_LINE = 5 米）**刻意不重叠**：这一支只要 >= 6 米，
 * 撤离支只在 <= 5 米动手，5~6 米之间谁都不抢，不存在互相穿越 1.3/1.7 那种缝。
 */
const BITE_TREAT_CLEAR = 6.0;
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
/** 贴身（<= ARM_REACH）强制步行的标记。 */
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
 * 唯一入口是 lib.weapon 的 canKillHeld(raw)（minDamage >= 0.9，枪一律 false，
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
 * 上膛的枪在场时，不许拿撤离命令去顶它（第 58 代新增，本版保留）。
 *
 * 握着已上膛的霰弹枪和 25 发子弹，一只僵尸从 1.56 米贴到 0.39 米把血咬到 27%，
 * 一枪没放。原因不是没有枪，是**枪在近战判据里等于空手**
 * （lib/weapon 对 ranged 返回 0/false，这条口径正确、必须保留），
 * 于是 guard 在 3~5 米上一律发撤离命令，把任何开火尝试都顶掉。
 *
 * 现在把「枪的能力」当作**独立的一条通路**问一次（lib.firearm.fireBand）：
 *   · 手里是枪 + 有弹 + 耐久够；
 *   · 僵尸落在枪自己的交战带（2.5 ~ 12 米）里。
 * 两者都成立就让出方向盘（return true），由上层技能去装填/瞄准/开火。
 *
 * ★ 安全边界：这条**只在 2.5 米以外**生效（fireBand 自己会回 too_close），
 *   而 ARM_REACH 圈内的分支排在它前面，贴身保命那条路一寸都没动。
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

/**
 * 有没有**还敞着、会拖死人的**伤口 —— 只用来约束「非贴身」的还手。
 *
 * ★ 第 60 代改口径：**已经包上的咬伤不再算伤口**。
 * 第 59 代逐帧实测：干净布条包上之后同一部位 bitten 由 true 变 false、bandaged 变 true、
 * pain 50.09 → 20.91，所以「被咬 = 永久失去还手资格」这个前提是错的。
 * 但**还在流血 / 还没包的咬伤**照旧一律拦住 —— 带着敞开的伤口去换血，
 * 第 54/55/57 代各用一条命验证过一次。
 * woundInfected 仍算（那是要抗生素的、真会持续掉血的状态），这条一个字没放宽。
 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    const bandaged = injury.bandaged === true;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bleeding === true && !bandaged) return true;
    // 咬伤：已经包住的不再算（第 60 代），没包的仍算。
    if (injury.bitten === true && !bandaged) return true;
  }
  if (injuries.length > 0) return false;
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && (w.infected === true || ((w.bleeding === true || w.bitten === true) && w.bandaged !== true)));
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && w.bleeding === true && w.bandaged !== true);
}

/**
 * 数一数**还没包扎的流血伤口**有几处。
 *
 * 为什么要数而不是只判「有没有」：止血的紧迫程度完全由处数决定。
 * 1 处流血可以边退边等安全窗口；3 处以上必须立刻停下包，
 * 因为失血速度是叠加的（5 处实测约 1.2% 生命/秒，四分钟流干）。
 *
 * 两个来源都看：raw.state.injuries（引擎原值，最权威）优先，
 * view.signals.wounds 兜底（软层压缩后的摘要）。
 */
function bleedingCount(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  let count = 0;
  let authoritative = false;
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    authoritative = true;
    if (injury.bleeding === true && injury.bandaged !== true) count += 1;
  }
  if (authoritative) return count;

  const wounds = (view && view.signals && view.signals.wounds) || [];
  if (!Array.isArray(wounds)) return 0;
  for (let i = 0; i < wounds.length; i += 1) {
    const wound = wounds[i];
    if (wound && wound.bleeding === true && wound.bandaged !== true) count += 1;
  }
  return count;
}

/**
 * ★★ 第 60 代新增：数一数**还没包扎的咬伤**有几处（bitten === true 且 bandaged !== true）。
 *
 * 第 59 代逐帧铁证（这是本函数存在的全部理由）：
 *   bandage{emergency:true} 之前 Torso_Lower: bleeding:true, bitten:true, bandaged:false
 *   → 撕出干净 Base.RippedSheets → bandage accepted →
 *   下一帧 Torso_Lower: bleeding:false, **bitten:false**, bandaged:true, pain 50.09 → 20.91。
 * 也就是说咬伤这个字段是**可逆的**，只要在感染扩散前用干净敷料包上。
 * 旧代码只数 bleeding，于是「只有咬伤、没在流血」的伤口一条分支都不会碰它 ——
 * 本来能压住的窗口就这么放走了。
 */
function biteCount(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  let count = 0;
  let authoritative = false;
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    authoritative = true;
    if (injury.bitten === true && injury.bandaged !== true) count += 1;
  }
  if (authoritative) return count;

  const wounds = (view && view.signals && view.signals.wounds) || [];
  if (!Array.isArray(wounds)) return 0;
  for (let i = 0; i < wounds.length; i += 1) {
    const wound = wounds[i];
    if (wound && wound.bitten === true && wound.bandaged !== true) count += 1;
  }
  return count;
}

/** 引擎显式说是脏的（名字 / 全名带 dirty / soiled）：引擎不收它当干净敷料。 */
const DIRTY_DRESSING_HINT = /dirty|soiled|bloody|血污|肮脏|脏/i;
/** 本地兜底只认这两种绷带类名字（抹布 / 洗碗布 / 毛巾一律不在里面）。 */
const CLEAN_DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|sterilized|绷带|创可贴|纱布|布条/i;

/**
 * 背包里到底有几件**引擎真的会用的干净敷料**（唯一入口，三层回退）。
 *
 * ★ 第 60 代改写（这一条是本代实测的现场账）：
 *   同一帧 `state.health` 88.3%，而摘要写「有敷料 2 件」；
 *   背包里那两件是 `Base.RippedSheetsDirty`（脏布条）与 `Base.DishCloth`（抹布），
 *   `bandage{emergency:true}` 回 `{queued:[], untreatedForLackOfBandages:["Torso_Lower"]}`
 *   —— 一件都用不上，一帧都没包上。所以：
 *     · 抹布（DishCloth / DishTowel / HandTowel / WashCloth / 抹布）**不算**；
 *     · 脏的（RippedSheetsDirty / BandageDirty / 名字带脏）**不算**；
 *     · 穿在身上的 base:bandage 贴图（第 20 代那个坑）**不算**；
 *     · 用光的（drainable.usesLeft <= 0）**不算**。
 *
 * 三层顺序写死（lib 是扁平命名空间，全仓教训 knowledge/lib_namespace.md）：
 *   ① 扁平 `lib.carriedDressingCount(raw)` —— 唯一权威实现（lib/dressing.js 已按上面四条收窄）；
 *   ② 逐件问 `lib.isDressingItem` 且 `lib.isDirtyDressing` 为假 —— 形状变了也不失明；
 *   ③ 本地兜底：只认绷带类名字 + 引擎 medical.canBandage，并排掉脏 / 贴图 / 用光。
 * 「取不到」时返回 0（宁可安静，也不许刷一发注定失败的 bandage）。
 */
function cleanDressingCount(raw) {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns !== null) {
    if (typeof ns.carriedDressingCount === "function") {
      try {
        const read = Number(ns.carriedDressingCount(raw));
        if (Number.isFinite(read)) return Math.max(0, read);
      } catch (error) {
        // 掉到下一层
      }
    }
    if (typeof ns.isDressingItem === "function") {
      const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
      let count = 0;
      try {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (!item) continue;
          if (ns.isDressingItem(item) !== true) continue;
          if (typeof ns.isDirtyDressing === "function" && ns.isDirtyDressing(item) === true) continue;
          count += 1;
        }
        return count;
      } catch (error) {
        // 掉到下一层
      }
    }
  }

  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  let count = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    // 穿在身上的一律不算：那是装备，不是手上能用的敷料。
    if (item.equipped === true) continue;
    // base:bandage 槽位 = 缠在身上的绷带贴图（第 20 代：被算成敷料，于是整条找布的路被关掉）。
    const clothing = item.clothing;
    const slot = clothing && typeof clothing === "object" ? String(clothing.bodyLocation || "") : "";
    if (slot !== "" && /bandage/i.test(slot)) continue;
    // 用光的布包不住伤口。
    const drainable = item.drainable;
    if (drainable && typeof drainable === "object") {
      const left = Number(drainable.usesLeft);
      if (Number.isFinite(left) && left <= 0) continue;
    }
    const text = String(item.fullType || "") + " " + String(item.name || "");
    if (DIRTY_DRESSING_HINT.test(text)) continue;
    const medical = item.medical;
    if (medical && medical.canBandage === true) {
      count += 1;
      continue;
    }
    if (CLEAN_DRESSING_HINT.test(text)) count += 1;
  }
  return count;
}

/** 手里有没有一件引擎真的会用的干净敷料 —— hasCleanDressing 的唯一实现。 */
function hasCleanDressing(raw) {
  return cleanDressingCount(raw) > 0;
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
 * 第 59 代起它只在 ARM_REACH 之外有意义（圈内不再发 nav_head）。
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
 * 在 **ARM_REACH(1.7) 以内**无条件降成步行（第 59 代把门槛从 CONTACT_DIST 提上来）。
 *
 * 第 57 代在 1.56 米上发的是 run:true，半秒后距离崩到 0.39 米；
 * 第 58 代同样在 1.37 / 1.55 米上发了 run:true，同样崩到 0.39 / 0.45 米。
 * 冲刺在贴身圈净位移为 0 这条已经实证三遍，省下的耐力留给真正的脱离。
 * （第 59 代起圈内基本不再发 nav_head，这条闸门是最后一道防线。）
 */
function paceForContact(pace, info) {
  if (pace && pace.run === false) return pace;
  if (!Number.isFinite(info.nearest) || info.nearest > ARM_REACH) return pace;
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
 * 「继续持有姿态」的唯一出口（第 59 代新增）。
 *
 * 用途：ARM_REACH 圈内，所有需要「什么都不发、但也不许别人抢方向盘」的场合。
 * 返回 interrupt:false + action:null，意思是**这一帧不动作**，
 * 让上一次下发的 combat_stance 租约继续跑完 —— 而不是像第 58 代那样
 * 掉进「默认路径：能跑就跑」再发一个会 abort 姿态的 nav_head。
 * （让路必须留痕、必须带 reason，见 knowledge/close_quarters.md 6.3。）
 */
function keepStance(reason) {
  return { interrupt: false, reason: reason, action: null };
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
    return keepStance("grab_fight_hold");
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
 * ★★ 第 51/54/56/58/59 代：**贴身持有 peel** —— 武器打不疼时，
 * 绝不许任何东西把正在起作用的 clear_pocket 顶掉。
 *
 * 第 59 代的两处改动（都是同一代最后 11 秒的直接死因）：
 *
 * 一、**闸门接到 PEEL_HOLD_DIST 上。** 原来第一行是 `if (info.contact < 1) return null`，
 *    而 info.contact 按 CONTACT_DIST(1.3) 计数 —— 上一代只把 PEEL_HOLD_DIST 改成 1.7，
 *    闸门没改，于是 1.3~1.7 米这个空洞原封未动：1.37 米和 1.55 米那两帧 peel 不接手，
 *    代码掉进默认分支发 nav_head run:true，距离当场崩到 0.39 / 0.45 米。
 *    现在闸门就是「最近那只 <= PEEL_HOLD_DIST」，和常量同一条线。
 *
 * 二、**删掉「没进展就投降」分支。** 投降之后唯一的去处就是那个会 abort 姿态的 nav_head，
 *    等于用「每秒重建一次相序」换一点理论位移。实测：peel 在 0.05~0.5 米被四只围着
 *    硬扛 5 秒只掉 0.5% 血，而每次被 nav_head 打断后距离都崩进 0.4 米以内。
 *    所以现在是无条件续租 —— 只有 UI 弹窗、上层技能自己下发的动作能让它停下。
 */
function holdPeelWhenGrabbed(memo, raw, info, lethal) {
  if (lethal) return null;
  if (!Number.isFinite(info.nearest) || info.nearest > PEEL_HOLD_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const pauseUntil = Number(memo.guardGlueNext);
  if (Number.isFinite(pauseUntil) && pauseUntil > now) return null;

  renewHold(memo, "guardGlueSince", "guardGlueClosest", raw, info.nearest);

  if (stanceFresh(memo, "guardGlueFrame", raw, GLUE_HOLD_FRAMES)) {
    return keepStance("grabbed_hold_peel");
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

/**
 * ★★ 第 59 代新增：**失血加急止血**。
 *
 * 第 58 代最后 4 分钟的逐帧遥测（这是本条存在的全部理由）：
 *   13:39  90.5%  流血 2 处  有敷料 1 件  僵尸 0.47m
 *   13:40  62.0%  流血 5 处  有敷料 1 件  僵尸 0.50m
 *   13:42  23.9%  流血 5 处  有敷料 1 件  僵尸 1.07m（人已经逃到室外）
 *   13:43  13.2%  流血 5 处  有敷料 1 件  僵尸 5.10m ← 直到这一刻才过 5 米线
 *   13:43   0.2%  流血 5 处  有敷料 1 件  僵尸 10.31m
 *
 * 也就是说：**敷料一直带在身上，僵尸也早就退了，人是流血流死的。**
 * 旧的唯一闸门是 `nearest > TREAT_CLEAR_DIST(5)`，等到满足时只剩 2.9 秒。
 *
 * 这一支的取舍是显式的：跑不治流血，包能。所以
 *   · 流血 >= 3 处，或生命 <= 60%  → 只要僵尸不在 2 米以内就先包；
 *   · 生命 <= 35%                  → 8 米以内一律先包，宁可站着挨一下也不许再跑。
 * 反过来，轻伤（1~2 处、血还厚）仍守 5 米这条老规矩，避免为了包一下
 * 而把正在拉开的距离送给僵尸。
 *
 * 这一支必须排在撤离分支**之前**：否则「僵尸在 3~5 米」这一档会一直抢占，
 * 人就会一边退一边流干（第 58 代就是这样耗掉最后一分钟）。
 */
function urgentTreatStep(memo, view, raw, info, health) {
  const wounds = bleedingCount(view, raw);
  if (wounds <= 0) return null;
  if (!hasCleanDressing(raw)) return null;

  const desperate = health <= TREAT_DESPERATE_HEALTH;
  const urgent = desperate || wounds >= TREAT_URGENT_WOUNDS || health <= TREAT_URGENT_HEALTH;
  if (!urgent) return null;

  const clear = desperate ? TREAT_DESPERATE_CLEAR : TREAT_URGENT_CLEAR;
  if (!Number.isFinite(info.nearest) || info.nearest < clear) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const next = Number(memo.guardTreatNext);
  if (Number.isFinite(next) && now < next) return null;
  memo.guardTreatNext = now + TREAT_REISSUE_FRAMES;

  return {
    interrupt: true,
    reason: (desperate ? "bleeding_desperate_treat_" : "bleeding_urgent_treat_") + wounds,
    action: { name: "bandage", params: { emergency: true } },
  };
}

/**
 * ★★ 第 60 代新增：**包咬伤**。`bitten:true` 是可逆的，只要干净敷料、只要够安全。
 *
 * 逐帧铁证（第 59 代当场）：
 *   包扎前 Torso_Lower: bleeding:true, bitten:true, woundInfected:true, bandaged:false, pain:50.09
 *   用脏布条 → bandage 回 queued:[] + untreatedForLackOfBandages（引擎不收脏的）
 *   撕抹胸得到干净 Base.RippedSheets → bandage accepted →
 *   下一帧同一部位 bitten:false, bleeding:false, bandaged:true,
 *   pain 50.09 → 20.91（woundInfected 仍 true，那是抗生素的事，不是失败）
 *
 * 所以这一支只做三件事、只在自己那一格距离带上动手：
 *   · 有未包的咬伤（biteCount > 0）；
 *   · 手上有**引擎真的会用**的干净敷料（cleanDressingCount > 0，抹布 / 脏布条不算）；
 *   · 最近僵尸 >= BITE_TREAT_CLEAR(6 米) —— 贴身圈归 peel，低头包会把命交出去。
 * 出血那几档交给 urgentTreatStep 先判（它更急，闸门更松），这里只兜「只有咬伤、血还厚」。
 * 距离带 6 米与撤离线 5 米刻意不重叠，杜绝第 58 代那种两条分支互相穿越的活锁。
 */
function biteTreatStep(memo, view, raw, info) {
  const bites = biteCount(view, raw);
  if (bites <= 0) return null;
  if (!hasCleanDressing(raw)) return null;
  if (!Number.isFinite(info.nearest)) return null;
  if (info.nearest < BITE_TREAT_CLEAR) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const next = Number(memo.guardBiteTreatNext);
  if (Number.isFinite(next) && now < next) return null;
  memo.guardBiteTreatNext = now + TREAT_REISSUE_FRAMES;

  return {
    interrupt: true,
    reason: "bite_treat_" + bites,
    action: { name: "bandage", params: { emergency: true } },
  };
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

  /* ════════════════════════════════════════════════════════════════
   * ★★ 贴身圈（ARM_REACH 1.7 米以内）：**只允许 combat_stance**。
   *
   * 第 59 代的唯一铁律。理由写在文件头：最后 11 秒里，
   * 1.37 / 1.55 米发 nav_head(run:true)、0.93 / 0.45 米又发 combat_stance，
   * 两条分支每 1~1.5 秒互相 abort 一次，clear_pocket 的相序永远重来，
   * 于是流血 1 → 5 处、感染 1 → 6 处，人就在 0.2~1.5 米之间被磨死。
   * 这一圈里被三代实测证明有效的手只有一只：peel（推搡 + 脱离 + 顺势踩）。
   * 所以从此**这一圈里不会再有第二个来源去抢方向盘**，活锁的物理条件消失。
   * （第 60 代的包咬伤支要求 >= 6 米，压根进不了这一圈。）
   * ════════════════════════════════════════════════════════════════ */
  if (info.nearest < ARM_REACH) {
    const stuckDir = reconcileStuck(memo, raw);
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) clearContactLedgers(memo);

    // ★★ 打得死就贴脸打（并持续续租）。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // ★★ 打不疼就被贴住 → peel 无条件续租，绝不拿 nav_head 顶掉它。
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

        // ★ 第 59 代：break 相**也不再发 nav_head**。那两次致命 nav_head
        //   （1.37 / 1.55 米、run:true）正是从这个分支和默认分支出去的。
        //   现在一律落到「继续持有姿态」，让租约自己跑完。
        const keep = stanceAction(memo, raw, "cornered_hold_peel");
        if (keep.interrupt && keep.action !== null) return keep;
        return keepStance("cornered_stance_hold");
      }

      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // ★ 第 59 代：原来是「默认路径：能跑就跑」（发 nav_head）。
    //   在 ARM_REACH 圈内那一条被证明是净位移为零 + 打断姿态的双输动作，
    //   现在改成继续持有姿态 —— 什么都不发，但也绝不换手。
    const keep = stanceAction(memo, raw, "arm_band_keep_stance");
    if (keep.interrupt && keep.action !== null) return keep;
    return keepStance("arm_band_stance_hold");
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

  /* ════════════════════════════════════════════════════════════════
   * ★★ 失血加急：**排在撤离分支之前**（第 59 代新增）。
   * 血厚、只有一两处小口子时它什么都不做，一切照旧；
   * 一旦流血 >= 3 处或生命 <= 60%，它就抢在「继续拉开距离」前面把人按下来包。
   * ════════════════════════════════════════════════════════════════ */
  const urgentTreat = urgentTreatStep(memo, view, raw, info, health);
  if (urgentTreat !== null) return urgentTreat;

  /* ════════════════════════════════════════════════════════════════
   * ★★ 包咬伤（第 60 代新增）：只有咬伤、没在流血、血还厚的那一档。
   * bitten 是**可逆字段**（干净布条包上就 true→false、pain 50→21），
   * 所以这里不是「抢救性收尾」，就是一条普通的包扎支。
   * 距离带 >= 6 米，与撤离线（<= 5 米）不重叠 —— 不会重演 1.3/1.7 那种活锁。
   * ════════════════════════════════════════════════════════════════ */
  const biteTreat = biteTreatStep(memo, view, raw, info);
  if (biteTreat !== null) return biteTreat;

  // 2.2~5 米：静默步行拉开，同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    // 握着上膛的枪、僵尸正好落在枪的交战带里 → 别拿撤离命令顶掉开火，
    // 把方向盘让给上层技能（第 57 代有枪一枪没放的直接原因）。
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
  /** 第 59 代：贴身圈内只发 combat_stance —— 黑盒对账用。 */
  ARM_BAND_STANCE_ONLY: true,
  /** 第 59 代：失血加急的三条线 —— 黑盒对账用。 */
  TREAT_URGENT_WOUNDS: TREAT_URGENT_WOUNDS,
  TREAT_URGENT_HEALTH: TREAT_URGENT_HEALTH,
  TREAT_URGENT_CLEAR: TREAT_URGENT_CLEAR,
  TREAT_DESPERATE_HEALTH: TREAT_DESPERATE_HEALTH,
  TREAT_DESPERATE_CLEAR: TREAT_DESPERATE_CLEAR,
  /** 第 60 代：包咬伤的安全线（米）—— bitten:true 可逆，>= 6 米就动手。 */
  BITE_TREAT_CLEAR: BITE_TREAT_CLEAR,
  /** 第 60 代：咬伤不再是「永久失去还手资格」（已包住的不算伤口）。 */
  BITE_REVERSIBLE: true,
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
