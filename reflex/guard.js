/**
 * reflex/guard.js —— 贴脸保命反射（第 62 代：空手贴身状态滞回锁存 + 手上动作保护）。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★★ 第 61 代一整代的死因：**guard 自己的两条分支在 1.7 米边界上互踢。**
 *
 * 第 60 代最后 30 秒的黑盒轨迹，照抄（这是本版存在的唯一理由）：
 *
 *   [-8.9s] [reflex] guard INTERRUPT busy=combat_stance reason=unarmed_exit_walk
 *                     -> nav_head {"dir":"W","dist":20,"run":false}
 *   [-8.1s] [reflex] guard INTERRUPT busy=nav_head      reason=unarmed_shove_keep_alive
 *                     -> combat_stance {"stance":"clear_pocket"}
 *
 * 0.8 秒之内，**同一个 guard** 发了两条互相 abort 的命令。
 * 原因不是判据错了，而是两条分支的入口正好卡在同一个数上：
 *   · unarmedShoveStep 的入口：info.nearest <  ARM_REACH(1.7)
 *   · unarmedExitStep  的入口：info.nearest >= ARM_REACH(1.7)
 * 僵尸贴身时距离本来就在每帧跳 ±0.3 米（同一帧实测 0.28 / 0.52 / 0.87 / 1.12），
 * 于是它每跨过一次 1.7 米就换一条分支，而两条分支都是 interrupt:true，
 * **各自都会把对方正在跑的那一脚 abort 掉**：
 *   · nav_head 被 abort → 20 格的长位移一格都走不出去；
 *   · combat_stance 被 abort → peel 的相序永远从头再来，一次都没跑完整。
 * 两个动作都失效，代价是距离永远在 0.28~1.88 米之间摆动（同帧遥测逐字如此），
 * retreatFrames 反复归零，流血 1 处 → 4 处，最后死在 1.7 米这条线两侧。
 *
 * 结论（结构性，不是调参）：**贴身状态必须锁存。**
 * 判据不能每帧重算，必须带滞回（hysteresis）：
 *   · 已进 shove：一直推到 nearest > SHOVE_RELEASE_DIST(2.6) 才换成 exit
 *     （1.7 → 2.6 这段留白，就是给 peel 跑完相序用的跑道）；
 *   · 已进 exit：一直走，只有真被抱到 GRAB_DIST(0.9) 以内才退回 shove
 *     （0.9 米以内位移净值为零，那是唯一必须用手的区间）。
 * 锁存之后，同一时刻只有一条分支说话，谁都不会再打断自己。
 *
 * ══════════════════════════════════════════════════════════════════
 * ★★ 第 61 代的第二个结构性死因：**guard 每帧都 interrupt，多秒动作永远做不完。**
 *
 * 同代遥测：14:58 起就有 1 处流血（ForeArm_R）、没有干净敷料，
 * 身上一直挂着一件可撕的长袖 T 恤（condition 9/10，rippable:RipClothing）。
 * 从 14:58 到 15:13 整整 15 分钟，撕布 / 包扎一共被受理多次，
 * 但 `state.currentActions` 每次回读都是 []，T 恤始终没变成布条。
 * 原因不是菜单点错（interact_invoke 回的都是 accepted:true + ISHandcraftAction），
 * 而是 ISHandcraftAction 要跑几秒，而 guard 在这几秒里每 250ms 发一次
 * interrupt:true —— **动作一启动就被下一个 interrupt 掐掉**。
 * 于是人被咬之后既跑不掉（位移被 abort）也包不上（动作被 abort），
 * 15 分钟只流血、不处理，最后带着 4 处伤口死掉。
 *
 * 现在的处置（handsBusyGrace）：手上正有一个多秒动作在跑、且最近僵尸还在
 * SAFE_ACTION_DIST(2.0) 米以外 → 这一帧**不打断**，让它做完。
 * 过了 2.0 米就立刻恢复抢占（嘴快贴到身上时，包什么都是次要的）。
 * 加 HANDS_BUSY_GRACE_FRAMES 上限，防止某个卡死的动作把方向盘永久占住。
 *
 * ══════════════════════════════════════════════════════════════════
 * ── 第 60 代留下的历史（本次没动，别回退）────────────────────────
 * 一、**「伤口被咬就等死」是错的。** 第 59 代当场回读到：
 *      包扎前 Torso_Lower：bleeding:true, bitten:true, woundInfected:true, bandaged:false
 *      撕抹胸拿到干净 Base.RippedSheets → bandage{emergency:true} accepted →
 *      下一帧同一部位：bleeding:false, **bitten:false**, bandaged:true,
 *      pain 50.09 → 20.91（woundInfected 仍 true，那是要抗生素的另一件事）。
 *    也就是说 bitten 是**可逆字段**。现在 biteTreatStep 负责：只有咬伤、血还厚时，
 *    僵尸 > 6 米就当场包。
 *
 * 二、**摘要那句「有敷料 N 件」不可信。** 同一帧摘要写「有敷料 2 件」，
 *    包里唯一两件是 Base.RippedSheetsDirty（脏布条）与 Base.DishCloth（抹布），
 *    bandage 回 queued:[] + untreatedForLackOfBandages —— 一件都用不上。
 *    所以 hasCleanDressing 的本地兜底：抹布不算、脏的不算、
 *    穿在身上的 base:bandage 贴图不算（第 20 代的老坑）。
 *
 * ── 第 59 代的血账（那条活锁，第 60 代已堵一半、本代堵完）──────────
 *   [-11.0s] 1.37m  guard -> nav_head {"dir":"N","dist":12,"run":true}   ← abort 掉 combat_stance
 *   [-10.8s] 0.93m  guard -> combat_stance clear_pocket                   ← abort 掉 nav_head
 *   [-10.5s] 0.39m  距离崩了
 * 对比同一套姿态在无人打扰时：0.89 米 → 4.85 米、只掉 0.4% 血。
 * 也就是说**手是有效的，被打断才致死**。
 *
 * ── 第 58 代的第二种死法（流血，比咬伤更安静）────────────────────
 *   [-14.7s] 生命 73.9%  流血 4 处  有敷料 1 件  最近僵尸 0.41m
 *   [-5.2s]  生命 23.9%  流血 5 处  有敷料 1 件  最近僵尸 1.07m（已经出到室外）
 *   [-2.9s]  生命 13.2%  流血 5 处  有敷料 1 件  最近僵尸 5.10m ← 终于过 5 米线
 *   [-0.2s]  生命  0.2%  流血 5 处  有敷料 1 件  最近僵尸 10.31m
 * **结论：失血的时钟比僵尸的时钟快得多。**
 *
 * ── 仍然成立的铁律（一条都没放宽）─────────────────────────────────
 * 一、**ARM_REACH(1.7 米) 以内，只允许返回 combat_stance，绝不发 nav_head。**
 *     · 手里能致死 → grab_fight（续租 clear_pocket 打）—— 行为与上一代**完全一致**
 *     · 打不疼 / 空手 → **保命推搡**（unarmed_shove_keep_alive，带预算记账）
 *     · 被夹住 → 先试挣脱窗口（shove，也是姿态），然后仍然是姿态
 *     · 其余一切 → 「继续持有姿态」，什么都不发
 * 二、**血流成河时，包扎优先于拉开距离。**（重伤闸门 2 米 / 拼命闸门 8 米）
 * 三、**只有咬伤时守 6 米这条线**（第 60 代）。
 *
 * ── 保留的硬规则（别回退）────────────────────────────────────────
 * 一、UI 阻塞弹窗优先（第 48 代），在所有僵尸判定之前。
 * 二、打不疼的武器：绝不站桩换血（第 43~56 代）。
 * 三、只有 minDamage >= 0.9 的武器才允许 grab_fight_armed 贴脸打（第 55 代）。
 *    枪是 ranged，killPowerOf 恒 0 —— 这个口径正确，枪走 invokeFirearmBand。★
 *    ★ 空手分支一律排在 invokeFirearmBand **之后**：握枪的人先看枪的判定。
 * 四、姿态靠**续租**维持，新鲜度只认自己下发的帧账 —— 绝不看 control.combat.stance。
 * 五、「有没有绷带」只认引擎字段（第 55 / 59 / 60 代血账）。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资、开枪全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸 —— 贴身圈的唯一边界
const CONTACT_DIST = 1.3;       // 米：僵尸在咬人，身体被顶住走不动（只用于统计与逃脱窗口）
/** 真正「被抱住」的距离线（米）：这一条以内引擎不接受位移，冲刺纯属烧耐力。 */
const GRAB_DIST = 0.9;
/**
 * 保命推搡的**持有窗口**（米）＝ ARM_REACH。
 *
 * 第 56 代：0.9 → 1.3。第 58 代：1.3 → 1.7。第 59 代：把闸门真的接上它。
 * 第 61 代：名字从 PEEL_HOLD_DIST 的含义扩成「保命推搡的窗口」。
 */
const PEEL_HOLD_DIST = ARM_REACH;
/** 贴身持有时，重新租一次 clear_pocket 的最小间隔（4Hz → 1 秒）。这也是「续租」的节拍。 */
const GLUE_HOLD_FRAMES = 4;
/**
 * 贴身持有最多这么多帧（4Hz → 6 秒）没有进展 —— 第 59 代把它降级成纯审计字段。
 * 安全底线的判据只能是距离，不能是「推了很久」。
 */
const GLUE_HOLD_MAX = 24;
/** 持有窗口按**进展**续期：距离比本次持有的最小值又拉开这么多米，就重新起算。 */
const GLUE_PROGRESS_EPS = 0.3;
/** 没有进展时，先让普通撤离跑这么多帧（4Hz → 1 秒）再重新起算。 */
const GLUE_BREAK_GAP = 4;
/** 手里有致死武器、已经贴到 GRAB_DIST 以内 → 进 clear_pocket，最多这么多帧没进展就让路。 */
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
 * ★★ 第 59 代：**失血加急的三条线**。
 *
 * 5 处流血的实测失血速度约 1.2% 生命/秒。一只僵尸从 4 米走到贴身要三秒。
 * 所以「等僵尸退到 5 米外再包」在重伤时是自杀。重伤时正确的取舍是**先包再跑**。
 */
const TREAT_URGENT_WOUNDS = 3;      // 未包扎流血 >= 3 处 = 加急
const TREAT_URGENT_HEALTH = 60;     // 生命 <= 60% = 加急
const TREAT_URGENT_CLEAR = 2.0;     // 加急时的安全距离（米）：基本只要求「嘴不在身上」
const TREAT_DESPERATE_HEALTH = 35;  // 生命 <= 35% = 拼命
const TREAT_DESPERATE_CLEAR = 8.0;  // 拼命时宁可站着包，僵尸多远都不许再换成逃跑
/** 加急止血的最短重发间隔（4Hz → 1 秒），避免每帧刷一条 bandage。 */
const TREAT_REISSUE_FRAMES = 4;
/** ★★ 第 60 代：**包咬伤的安全距离（米）**。bitten 可逆，>= 6 米就动手。 */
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

/* ── 第 61 代：空手那两条路的记账口径（都是审计字段，判据只看距离）── */

/**
 * 一段贴合里最多承认几次「保命推搡」（4Hz → 3 次 ≈ 3 秒）。
 *
 * 它不是安全闸门（安全闸门只有距离：还在 1.7 米内就必须继续保命），
 * 而是**审计闸门**：超过这个数就换成 unarmed_shove_capped_keep_alive 记账，
 * 黑盒一看到它就知道「推了半天没脱离」，那是该换一级手段的信号。
 */
const UNARMED_SHOVE_BUDGET = 3;
/** 空手脱离的最小重发间隔（4Hz → 1 秒）：让正在跑的那 16~20 格走完。 */
const UNARMED_EXIT_GAP_FRAMES = 4;
/** 空手脱离的两个原因标记（黑盒 + 观众都能直接看懂跑没跑）。 */
const UNARMED_EXIT_RUN = "unarmed_exit_run";
const UNARMED_EXIT_WALK = "unarmed_exit_walk";

/* ── 第 62 代：两道结构性闸门（本版的正身）───────────────────────── */

/**
 * ★ 空手贴身状态的**滞回释放线**（米）。
 *
 * 已进「保命推搡」之后，必须真的把这群僵尸推到 2.6 米开外才允许换成「长距脱离」。
 * 1.7 → 2.6 这 0.9 米是刻意的留白：peel 一次实测能从 0.4 米推到 7~12 米，
 * 但推力是渐进的，如果一到 1.71 米就换成 nav_head，姿态会在相序中途被 abort，
 * 距离立刻回落到 0.5 米 —— 这正是第 60 代整代在做的事。
 *
 * 2.6 这个数不是拍的：CONTACT_DIST(1.3) 的两倍，保证「嘴肯定已经离开身体」，
 * 同时远小于 FLEE_LINE(5)，不至于长到把脱离窗口整整让掉。
 */
const SHOVE_RELEASE_DIST = 2.6;

/**
 * ★ 手上多秒动作的保护线（米）。
 *
 * 撕布（ISHandcraftAction）与包扎（ISApplyBandage）都要跑好几秒，
 * 而 guard 每 250ms 就能发一次 interrupt —— 这是「带着 1 处流血 15 分钟没包上」的全部原因。
 * 只要最近僵尸还在这一条线以外，就允许那个动作做完。
 *
 * 2.0 与 TREAT_URGENT_CLEAR 对齐：既然加急止血已经承认「2 米外可以先包」，
 * 那保护线就不该比它更严。贴到 2.0 米以内立刻恢复抢占。
 */
const SAFE_ACTION_DIST = 2.0;

/**
 * 「让手上的动作做完」最多容忍这么多帧（4Hz → 5 秒）。
 * 上限存在的理由：某个动作卡死（引擎队列丢了）时，绝不许它把方向盘永久占住。
 */
const HANDS_BUSY_GRACE_FRAMES = 20;

/** 空手贴身状态的三种取值（写进 memo 做锁存）。 */
const MODE_NONE = "";
const MODE_SHOVE = "shove";
const MODE_EXIT = "exit";
/** 保护手上动作时的 reason 标记（静默必须留痕）。 */
const HANDS_BUSY_REASON = "hands_busy_let_finish";
const UNARMED_EXIT_HOLD = "unarmed_exit_hold";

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
 */
function stanceOf(raw) {
  const combat = raw && raw.control && raw.control.combat;
  return combat && typeof combat.stance === "string" ? combat.stance : "";
}

/**
 * 手里这把到底能不能把僵尸打死 —— 只管**近战**。
 * 唯一入口是 lib.weapon 的 canKillHeld(raw)（minDamage >= 0.9，枪一律 false）。
 */
function canKillNow(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  if (typeof lib === "undefined" || !lib) return false;
  if (typeof lib.canKillHeld === "function") return lib.canKillHeld(raw) === true;
  if (typeof lib.usableForCombat === "function") return lib.usableForCombat(held) === true;
  return false;
}

/**
 * 取 lib/flee 里的**空手脱离**入口（lib 是扁平命名空间，两处都试）。
 * 两处都没有就返回 null —— 调用方退回上一代的老路，绝不自己另写一套阈值。
 */
function fleeApi() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return { unarmedExit: null };
  const nested = ns.flee && typeof ns.flee === "object" ? ns.flee : null;
  if (typeof ns.unarmedExit === "function") return { unarmedExit: ns.unarmedExit };
  if (nested !== null && typeof nested.unarmedExit === "function") {
    return { unarmedExit: nested.unarmedExit };
  }
  return { unarmedExit: null };
}

/**
 * 上膛的枪在场时，不许拿撤离命令去顶它（第 58 代）。
 * 空手脱离（unarmedExitStep）排在它**之后** —— 握枪的人先看枪。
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
 * ★ 第 60 代改口径：**已经包上的咬伤不再算伤口**（bitten 是可逆的，已逐帧验证）。
 * 但**还在流血 / 还没包的咬伤**照旧一律拦住；woundInfected 仍算。
 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    const bandaged = injury.bandaged === true;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bleeding === true && !bandaged) return true;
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
 * 止血的紧迫程度完全由处数决定：1 处可以边退边等，3 处以上必须立刻停下包
 * （5 处实测约 1.2% 生命/秒，四分钟流干）。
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
 * ★★ 第 60 代：数一数**还没包扎的咬伤**有几处（bitten === true 且 bandaged !== true）。
 * 第 59 代逐帧铁证：bandage accepted 之后下一帧 bitten 从 true 变回 false、pain 50.09 → 20.91。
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
 * ★ 第 60 代改写：抹布不算、脏的不算、穿在身上的 base:bandage 贴图不算、用光的不算。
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
    if (item.equipped === true) continue;
    const clothing = item.clothing;
    const slot = clothing && typeof clothing === "object" ? String(clothing.bodyLocation || "") : "";
    if (slot !== "" && /bandage/i.test(slot)) continue;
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

/** 这一脚该冲还是该走 —— 唯一口径在 lib.flee.escapePace（背后是 lib.stamina）。 */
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

/** 在 **ARM_REACH(1.7) 以内**无条件降成步行（冲刺在贴身圈净位移为 0，已实证四遍）。 */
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
 * 返回 interrupt:false + action:null，意思是**这一帧不动作**，
 * 让上一次下发的 combat_stance 租约继续跑完 —— 而不是掉进「默认路径：能跑就跑」。
 */
function keepStance(reason) {
  return { interrupt: false, reason: reason, action: null };
}

/**
 * 姿态续租的唯一出口（第 56 代）：距离上一次**由我自己**下发过去了多少帧。
 * 这里刻意**不看** stanceOf(raw)：字段是旧值，租约到期身体就停了。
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
 * 按进展给持有窗口续期（保命推搡与 grab_fight 共用同一套算法）。
 * 距离比本次最小值得又拉开 GLUE_PROGRESS_EPS 米 = 真的在生效 → 重新起算。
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
 * ★ lethal === false 时这个分支一个字都没变（!lethal 直接 null）。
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

/* ══════════════════════════════════════════════════════════════════
 * ★★★ 第 62 代：空手贴身状态的**滞回锁存**（本版的正身之一）
 * ══════════════════════════════════════════════════════════════════ */

/**
 * 这一帧空手（或武器报废）该处在哪个状态；并把结果写回 memo 做锁存。
 *
 * 为什么必须锁存（第 60 代的死因，逐帧铁证见文件头）：
 *   「< 1.7 就推、>= 1.7 就走」这条规则在 1.7 米上是一把没有宽度的刀，
 *   而贴身时距离每帧跳 ±0.3 米，于是每帧都在换分支、每帧都在 abort 对方。
 *   滞回 = 给这条边加两把尺子：进门一把（1.7）、出门一把（2.6 / 0.9）。
 *
 * 三条迁移规则（写死）：
 *   1. 已经出了 FLEE_LINE(5 米) → 状态清空，交回常规流程。
 *   2. 在推搡态：只有 nearest > SHOVE_RELEASE_DIST(2.6) 才允许换成脱离。
 *      这一条是给 peel 留跑道 —— 一到 1.71 米就换手，姿态会在相序中途被掐断。
 *   3. 在脱离态：只有真被抱到 GRAB_DIST(0.9) 以内才允许退回推搡。
 *      0.9 米以内位移净值为零，那是唯一必须用手的区间；
 *      1.0~1.7 米这一段坚决走，绝不许姿态回来打断它。
 *
 * lethal === true（手里真能打死东西）时整个不生效，走原来的 grab_fight 路。
 */
function closeModeOf(memo, raw, info, lethal) {
  if (lethal) {
    memo.guardCloseMode = MODE_NONE;
    return MODE_NONE;
  }
  if (!Number.isFinite(info.nearest)) {
    memo.guardCloseMode = MODE_NONE;
    return MODE_NONE;
  }

  const prev = typeof memo.guardCloseMode === "string" ? memo.guardCloseMode : MODE_NONE;
  let mode = prev;

  if (info.nearest > FLEE_LINE) {
    mode = MODE_NONE;
  } else if (prev === MODE_SHOVE) {
    mode = info.nearest > SHOVE_RELEASE_DIST ? MODE_EXIT : MODE_SHOVE;
  } else if (prev === MODE_EXIT) {
    mode = info.nearest < GRAB_DIST ? MODE_SHOVE : MODE_EXIT;
  } else if (info.nearest < ARM_REACH) {
    mode = MODE_SHOVE;
  } else if (info.nearest <= FLEE_LINE) {
    mode = MODE_EXIT;
  } else {
    mode = MODE_NONE;
  }

  memo.guardCloseMode = mode;
  return mode;
}

/**
 * ★★ 第 62 代：**手上多秒动作的保护**。
 *
 * 第 60 代带着 1 处流血 + 一件可撕长袖 T 恤活了 15 分钟，一次都没包上：
 * 撕布被受理了多次（interact_invoke 回 accepted:true + ISHandcraftAction），
 * 但 state.currentActions 每次回读都是 [] —— 因为 guard 每 250ms 发一次 interrupt，
 * 几秒的动作永远跑不完。这不是技能的问题，是反射层把「慢但正确的事」全部否决了。
 *
 * 判据（三条，缺一不可）：
 *   · state.currentActions 非空（引擎手上真有一个动作在跑）；
 *   · 最近僵尸还在 SAFE_ACTION_DIST(2.0) 米以外（嘴还没贴上来）；
 *   · 容忍帧数没超过 HANDS_BUSY_GRACE_FRAMES（防止卡死的动作永久占盘）。
 * 三条都成立 → 这一帧什么都不发（interrupt:false），让那个动作做完。
 *
 * ★ 安全边界：贴到 2.0 米以内立刻恢复抢占；这条**不适用于** lethal === true
 *   的贴脸打（有武器时该打就打，不陪它撕布）。
 */
function handsBusyGrace(memo, raw, info, lethal) {
  if (lethal) return null;
  const actions = raw && raw.state && raw.state.currentActions;
  if (!Array.isArray(actions) || actions.length === 0) {
    memo.guardHandsBusySince = 0;
    return null;
  }
  if (!Number.isFinite(info.nearest) || info.nearest < SAFE_ACTION_DIST) {
    memo.guardHandsBusySince = 0;
    return null;
  }

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  let since = Number(memo.guardHandsBusySince);
  if (!Number.isFinite(since) || since <= 0 || now < since) {
    memo.guardHandsBusySince = now > 0 ? now : 1;
    since = memo.guardHandsBusySince;
  }
  if (now - since > HANDS_BUSY_GRACE_FRAMES) {
    memo.guardHandsBusySince = 0;
    return null;
  }

  return { interrupt: false, reason: HANDS_BUSY_REASON, action: null };
}

/**
 * ★★ 第 61 代：**空手贴身时只许「最小限度的保命推搡」，不许 peel 循环。**
 *
 * 为什么把 peel 换掉（第 59 代一整代的死因）：木锤 condition 报废后仍被当成有武器，
 * 无条件续租 clear_pocket：15 次挥砍 / 24 次命中 / **零伤害**，
 * 人被推着漂了一百多米，endurance 1.0 → 0.3，僵尸被推开 7~20 米后 30 秒必然重连。
 *
 * 但**救命底线一寸不让**：仍在 PEEL_HOLD_DIST(1.7 米) 以内时，
 * 身体在这一圈里挪不出净位移，唯一能换到距离的手就是推搡。
 *
 * ★ 第 62 代：入口条件改成「由 closeModeOf 锁存决定」。
 *   force === true 时即使这一帧距离漂到 1.75 米也照推 ——
 *   那正是防止「自己 abort 自己」的关键（见文件头）。
 */
function unarmedShoveStep(memo, raw, info, lethal, force) {
  if (lethal) return null;
  if (!Number.isFinite(info.nearest)) return null;
  if (!force && info.nearest > PEEL_HOLD_DIST) return null;

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  renewHold(memo, "guardGlueSince", "guardGlueClosest", raw, info.nearest);

  if (stanceFresh(memo, "guardUnarmedFrame", raw, GLUE_HOLD_FRAMES)) {
    return keepStance("unarmed_shove_hold");
  }

  memo.guardUnarmedFrame = now;
  memo.guardStanceFrame = now;
  const pushes = Number(memo.guardUnarmedPushes);
  const count = (Number.isFinite(pushes) ? pushes : 0) + 1;
  memo.guardUnarmedPushes = count;

  return {
    interrupt: true,
    reason: count > UNARMED_SHOVE_BUDGET
      ? "unarmed_shove_capped_keep_alive"
      : "unarmed_shove_keep_alive",
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * ★★ 第 61 代：**空手脱离** —— 走到它看不见的地方（16~20 格，耐力 > 0.35 才跑）。
 * 判据只有一份，住在 lib/flee.js 的 unarmedExit。
 *
 * ★ 第 62 代：force === true 时不再要求 nearest >= ARM_REACH。
 *   closeModeOf 已经决定「现在是脱离态」，这一帧距离哪怕漂到 1.5 米，
 *   也必须把那条 20 格的位移续下去 —— 否则就是第 60 代那个 0.8 秒互踢。
 */
function unarmedExitStep(memo, raw, info, lethal, force) {
  if (lethal) return null;
  if (!Number.isFinite(info.nearest)) return null;
  if (!force && info.nearest < ARM_REACH) return null;
  if (info.nearest > FLEE_LINE) return null;

  const api = fleeApi();
  if (api.unarmedExit === null) return null;      // 取不到判据 → 退回上一代的老路

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  const last = Number(memo.guardUnarmedExitFrame);
  if (Number.isFinite(last) && now - last < UNARMED_EXIT_GAP_FRAMES) return null;

  let action = null;
  try {
    action = api.unarmedExit(raw);
  } catch (error) {
    return null;
  }
  if (!action || typeof action !== "object") return null;
  if (!action.params || typeof action.params.dir !== "string" || action.params.dir === "") return null;

  memo.guardUnarmedExitFrame = now;
  memo.guardFleeFrame = frame;                    // 帧号：tactics 的 guardEscapeRecently 用的就是它
  // 这一段贴合已经结束：把推搡预算清零，下一次贴着身子会重新算。
  memo.guardUnarmedPushes = 0;

  return {
    interrupt: true,
    reason: action.params.run === true ? UNARMED_EXIT_RUN : UNARMED_EXIT_WALK,
    action: action,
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
 * ★★ 第 59 代：**失血加急止血**（第 58 代是流血流死的，不是被咬死的）。
 * 必须排在撤离分支**之前**：否则「僵尸在 3~5 米」会一直抢占，人一边退一边流干。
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
 * ★★ 第 60 代：**包咬伤**。`bitten:true` 是可逆的，只要干净敷料 + 够安全（>= 6 米）。
 * 距离带 6 米与撤离线 5 米刻意不重叠，杜绝两条分支互相穿越的活锁。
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

/** 接触解除：所有贴身的账本清空，下次重新算。★ 刻意**不动** guardCloseMode（那是滞回锁）。 */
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
  memo.guardUnarmedPushes = 0;
  memo.guardUnarmedFrame = 0;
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
   * ★★ 第 62 代（一）：手上正有一个多秒动作在跑、僵尸还在 2 米外 → 不打断。
   * 第 60 代带着 1 处流血活了 15 分钟一次都没包上，根因就在这一行之前。
   * ════════════════════════════════════════════════════════════════ */
  const handsBusy = handsBusyGrace(memo, raw, info, lethal);
  if (handsBusy !== null) return handsBusy;

  /* ════════════════════════════════════════════════════════════════
   * ★★ 第 62 代（二）：先算出空手贴身的**锁存状态**，再决定谁来动手。
   * 这一步必须发生在任何「< 1.7 就推 / >= 1.7 就走」的判断之前，
   * 否则两条分支会重新在 1.7 米上互踢（第 60 代整代的死因）。
   * ════════════════════════════════════════════════════════════════ */
  const unarmedMode = closeModeOf(memo, raw, info, lethal);

  // ★ 失血加急 / 包咬伤：排在所有撤离之前（第 59/60 代的铁律）。
  const urgentTreat = urgentTreatStep(memo, view, raw, info, health);
  if (urgentTreat !== null) return urgentTreat;

  const biteTreat = biteTreatStep(memo, view, raw, info);
  if (biteTreat !== null) return biteTreat;

  /* ════════════════════════════════════════════════════════════════
   * ★★ 处于「空手脱离」锁存态：这一整段**不许任何 combat_stance 出现**。
   * 距离哪怕漂到 1.2 米，也要把那条 16~20 格的位移续下去。
   * ════════════════════════════════════════════════════════════════ */
  if (unarmedMode === MODE_EXIT) {
    // 握着上膛的枪、僵尸正好落在枪的交战带里 → 别拿撤离命令顶掉开火（第 57 代）。
    if (invokeFirearmBand(raw, info)) {
      return { interrupt: false, reason: GUN_ENGAGE_REASON, action: null };
    }

    // 自己那一脚正在跑、而且距离没在缩水 → 别续一次新命令把它顶掉。
    if (ownMove && !closing) {
      return { interrupt: false, reason: "retreat_in_progress", action: null };
    }

    const exit = unarmedExitStep(memo, raw, info, lethal, true);
    if (exit !== null) return exit;

    // 取不到干净扇区（或还在限流窗口里）：只在位移已经收尾时，才用旧的 lib.flee 补一脚。
    if (!ownMove) {
      const frame = frameOf(raw);
      const lastFlee = Number(memo.guardFleeFrame);
      const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
      if (cooled && lib.flee && typeof lib.flee.action === "function") {
        const move = lib.flee.action(raw);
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
    }

    // 什么都没有：安静地等这一脚跑完，**绝不**在这里换成 combat_stance。
    return { interrupt: false, reason: UNARMED_EXIT_HOLD, action: null };
  }

  /* ════════════════════════════════════════════════════════════════
   * ★★ 处于「保命推搡」锁存态：一直推到 2.6 米外才换手。
   * 距离漂到 1.75 米也照推 —— 那正是防止自己 abort 自己的关键。
   * ════════════════════════════════════════════════════════════════ */
  if (unarmedMode === MODE_SHOVE) {
    const shove = unarmedShoveStep(memo, raw, info, lethal, true);
    if (shove !== null) return shove;
    return keepStance("unarmed_shove_hold");
  }

  /* ════════════════════════════════════════════════════════════════
   * ★★ 贴身圈（ARM_REACH 1.7 米以内）：**只允许 combat_stance**。
   * 走到这里意味着 lethal === true（或空手但没有威胁），行为与上一代逐字相同。
   * ════════════════════════════════════════════════════════════════ */
  if (info.nearest < ARM_REACH) {
    const stuckDir = reconcileStuck(memo, raw);
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) clearContactLedgers(memo);

    // ★★ 打得死就贴脸打（并持续续租）—— 有致死武器时行为完全不变。
    const grabFight = grabFightWhenArmed(memo, raw, info, lethal);
    if (grabFight !== null) return grabFight;

    // ★★ 第 61 代：打不疼 / 空手 → 只许最小限度的保命推搡。
    const shove = unarmedShoveStep(memo, raw, info, lethal, false);
    if (shove !== null) return shove;

    const cornered = health > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      const mayStand = lethal && health > CORNERED_FIGHT_MIN_HEALTH;
      const phase = mayStand ? corneredPhase(memo, raw) : "break";

      if (phase === "break") {
        const free = shoveToFree(memo, raw, info, lethal, noRoute);
        if (free !== null) return free;

        // ★ 第 59 代：break 相**也不发 nav_head**（那两次致命 nav_head 就是从这里出去的）。
        const keep = stanceAction(memo, raw, "cornered_hold_peel");
        if (keep.interrupt && keep.action !== null) return keep;
        return keepStance("cornered_stance_hold");
      }

      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // ★ 第 59 代：原来是「默认路径：能跑就跑」（发 nav_head），圈内净位移为零 + 打断姿态。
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
  memo.guardUnarmedPushes = 0;
  memo.guardUnarmedFrame = 0;

  // 1.7~5 米：撤离。空手时这一段改走「走到它看不见的地方」（第 61 代）。
  if (info.nearest <= FLEE_LINE) {
    // 握着上膛的枪、僵尸正好落在枪的交战带里 → 别拿撤离命令顶掉开火（第 57 代）。
    if (invokeFirearmBand(raw, info)) {
      return { interrupt: false, reason: GUN_ENGAGE_REASON, action: null };
    }

    // 自己那一脚正在跑、而且距离没在缩水 → 别续一次新命令把它顶掉。
    if (ownMove && !closing) {
      return { interrupt: false, reason: "retreat_in_progress", action: null };
    }

    // ★★ 第 61 代：空手 → 一次 16~20 格走到它看不见的地方（耐力 > 0.35 才跑）。
    const unarmedExit = unarmedExitStep(memo, raw, info, lethal, false);
    if (unarmedExit !== null) return unarmedExit;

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
  /** 第 61 代：空手时贴身圈内**只许保命推搡**（不再有无限 peel）。 */
  UNARMED_SHOVE_ONLY: true,
  UNARMED_SHOVE_BUDGET: UNARMED_SHOVE_BUDGET,
  UNARMED_EXIT_GAP_FRAMES: UNARMED_EXIT_GAP_FRAMES,
  UNARMED_EXIT_RUN: UNARMED_EXIT_RUN,
  UNARMED_EXIT_WALK: UNARMED_EXIT_WALK,
  /**
   * ★ 第 62 代：空手贴身状态**滞回锁存**的三条线 —— 黑盒对账用。
   * 进门 1.7（ARM_REACH）、推出门 2.6、退出门 0.9（GRAB_DIST）。
   * 这三条不相等就是滞回；若哪天有人把它们调成同一个数，0.8 秒互踢会立刻回来。
   */
  SHOVE_RELEASE_DIST: SHOVE_RELEASE_DIST,
  UNARMED_MODE_LATCHED: true,
  MODE_NONE: MODE_NONE,
  MODE_SHOVE: MODE_SHOVE,
  MODE_EXIT: MODE_EXIT,
  /** ★ 第 62 代：手上多秒动作的保护线 —— 黑盒看到 hands_busy_let_finish 就是它在起作用。 */
  SAFE_ACTION_DIST: SAFE_ACTION_DIST,
  HANDS_BUSY_GRACE_FRAMES: HANDS_BUSY_GRACE_FRAMES,
  HANDS_BUSY_REASON: HANDS_BUSY_REASON,
  UNARMED_EXIT_HOLD: UNARMED_EXIT_HOLD,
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
