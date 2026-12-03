// Guard is the last line of defence, not a skill: it must never fight the front seat for the wheel.
// A real bandage takes roughly 6 seconds of held animation. Two reflexes both re-issuing it restarted
// ISApplyBandage forever (progress stuck at 0.1) and the character bled 100 -> 69. All bandage
// bookkeeping now lives in lib.bandageGate so guard and tactics share one cooldown and neither can
// touch a bandage that is already in flight.
//
// Combat stances are leases for the same reason: dispatching the same stance again RESTARTS it.
// Generation 63 died from that — guard answered every 250ms snapshot with a brand-new peel_retreat
// (interrupt:true), each one preempting the previous one, and the body froze on (1977,6171) for 18s
// while the pack around it went 4 -> 9. Every combat_stance below therefore goes through
// lib.stanceGate: already running -> hands off, less than ~2.5s since the last switch -> hands off.
//
// Vitals are unit-normalised: guard used to read numOf(state.bodyHealth, 100), and the moment it was
// pointed at state.health (0..1) every full-health character looked like 1% and "can fight" died.
// All health/endurance reads go through lib.metrics and come out as 0..100 percent — see the header
// of lib/metrics.js for the whole story. Stance params stay 0..1 ratios on purpose: they belong to
// the cerebellum, not to these thresholds.
//
// 敢不敢打，用 lib.isViableWeapon（综合武器分过线 = 能打死东西），不是 isCombatWeapon（优质武器）。
// 门槛低到厨房刀能过，否则永远只会撤退、zombieKills 永远是 0、占楼的尸群永远清不掉。
// 但放宽的只是「武器」，不是「局面」：只打单只、血量体力达标、不流血，stance 固定 maxEngaged:1。
// 成堆、状态一般、带伤流血 —— 照样 peel_retreat。
//
// 第 65 代死循环（见下面第 6 段）：够不着又不来 = 不是口袋，是背景。见 lib.pocketUnreachable。
//
// 第 66 代：这里的 2.2m / 3.0m 一条都不许用「直线距离」的 standing —— distance 是格数，墙不参与计算。
// 室内 office 时，同栋楼隔壁房间隔一道墙、meleeReachable:false、连同一个房间都不是的僵尸，
// 直线只有 1.x m，于是 guard 每几秒下发一次 clear_pocket（reason=guard_fight）把导航/搜楼全打断。
// lib.activeThreats 现在已经在源头把「隔墙、不同房间、不同楼层」的剔除掉（见该文件第一道闸），
// 本文件的触发线改用它的 fightable 系列：nearestFightableDist 与 fightableWithin(3.0)，
// 也就是「这一轮真能打到、或者马上会自己走进打击范围」的那些。距离量纲没变，仍是米/格。
// 别把触发线退回 standing：nearestStandingDist 现在虽然也只含同一空间里的僵尸，
// 但 fightable 还多排除了「够不着又不追」的背景目标，正是第 65 代空转死循环的成因。
//
// 第 66 代最终死因（本文件第 8、9 段）：撤退方向会翻转，两次相反的 peel 互相抵消。
// 轨迹证据：22:53 之后角色卡在 (2004,5893)，-13.1s 下发 peel{E,25}，-7.1s 下发 peel{W,25}，
// 四分半钟里位置从未离开 ±2 格；同期 3.5m 内僵尸 1 只 -> 8 只，最后 5 秒连咬 5 口，
// health 100 -> 23。教训有两条，都是硬约束：
//   a) 撤退幅度必须是「一步」而不是「半个街区」。25 格配上会翻转的方向 = 一步都没跑出去。
//      tactics.js 已经收到 6，本文件却还留着 25，这种不一致本身就是 bug，两边必须一致。
//   b) peel_retreat 正在握着身体时，绝不许重算方向再下发一次。stanceGate 的 2.5s 只是
//      「切换冷却」，它不保证上一次已经跑完；方向一翻，位移直接抵消。
//   c) 万一还是被围住了：连续两次 peel 都没让角色挪动 2 格，说明「撤」这条路已经死了。
//      这时站着不动必死，举起武器硬打反而有活路 —— 宁可打，不要抖。
//
// ── 第 68 代新增：包扎闸门必须看「原始距离」，不是过滤后的站立数 ────────────────
// 死因轨迹（本代 10:21~10:36）：角色在室外被 4 只僵尸吊着，-15s 一边翻窗进屋一边被抓伤，
// -9.8s 房间快照显示「0 站立僵尸」（全在隔壁房间/门外，被 activeThreats 的室内过滤剔光了），
// guard 立刻开始 6 秒缠绷带 —— 不能动、不能躲；4 只僵尸从隔壁贴到 0.5m，-8s 到 -2s 连咬 4 口，
// health 97 -> 36。绷带是对的，时机是致命的。
// 结论：判断「能不能停下来做长动画」必须用 lib.bandageThreat（lib.threats），它不做室内过滤，
// 室内要求「同房间/够得着/同栋楼/贴到 2 格内」的危险最近距离 > 3.0，室外要求 > 4.0。
// 流血是分钟级的账，被咬是秒级的死 —— 永远先跑，再包。
//
// ── 第 69 代新增：「3 格内恰好 1 只」在尸群中间是常态，不是战机 ──────────────
// 现场：zombieCount 58，一个批次里 standing 从 9 涨到 17，3.5 格内 0~2 只，最近的 7.3 格。
// 开阔地里 3 格内「恰好 1 只」几乎是每个快照都成立的，于是 guard 每轮都认定「能打单只」：
//   control.events 实测序列 → intent combat/clear_pocket → fuse too_many:2 -> disengaging
//   → fuse_cleared → navigate/head → release preempted → intent combat/clear_pocket → ……
// cerebellum 一进场就发现身边其实是两只以上（它数的是自己交战范围内的全体），立刻撤；
// guard 下一帧又把它推回去开打。每秒级振荡，导航永远走不完，人却一直站在尸群正中间。
// 所以 canFight 增加一条硬前提：8 格内站立僵尸总数（threats.standingWithin）超过 3 只，
// 一律不许开打，直接走下面的 peel_retreat 分支。
// 判据写死成一句：单只可清，成群必走。3 格内恰好 1 只不代表打得赢，它身后还有十几只。
// 这与 knowledge/survival_playbook.md 的「遇到 3 只以上成组绝不硬拼，先 peel_retreat 拉开」
// 是同一条铁律，代码和手册必须一致，不许一边说打一边说走。
//
// ── 第 70 代新增：peel 前必须先问「有没有人正在开车」────────────────────────
// 死因：窗口 window:2087,6106 距 2.05 格、可攀爬，角色正在 (2089,6111) 翻窗进屋，
// guard 只看见「2.05 < 2.2」，立刻下发 peel_retreat(interrupt:true)，实测 peeled travelled 14 格，
// 位置变成 (2075,6098)，翻窗作废；同一代反复发生，整个上午没能进过任何一栋楼，
// 就站在 14~15 只僵尸的开阔地里。根因和 tactics.js 第 67 代那条一模一样：
// 旧版本的触发判据完全不看 control.intent —— 进门/翻窗的最后几格，必然经过
// 「有僵尸在 2~4m 追」的状态，于是每个快照都夺一次方向盘，航线永远走不完。
// 修法（本文件第 7b 段）：下发 peel 之前先问 lib.navDriving（lib/navdrive.js）：
//   1) 有一条活着的导航类租约 —— kind/verb/target/stance 命中 navigat|nav|goto|head|approach|
//      enter|move|climb|travel 且 leaseRemainingMs > 0（缺字段按活着算）；
//   2) 或 control.navigator.status 还在 moving / state.activeMove 还在跑；
//   3) 或最近 NAV_GRACE_TICKS(~4s) 内出现过上面任一证据 —— 导航是分段的，两段之间会有一个
//      快照 intent 为空，只看「此刻」会在缝隙里误判成没人开车，然后又 peel。
// 只要它在开车、且最近的 fightable 还在 1.2 米以外，guard 就 return { interrupt:false }，
// 一点方向盘都不碰，让翻窗/进屋走完；只有真贴到 1.2 米（伸手就能被咬）才仍然强制 peel。
//
// ── 第 70 代补丁（本段）：让位闸只加在 peel 分支是不够的，canFight 也必须挂同一道 ──────
// 现场实测（本代室外开阔地）：search_area 在 (2130,6064) → (2126,6053) → (2144,6038) 之间
// 被 guard_fight / guard_peel 连续打断，每次都是「8 格内只有 1~3 只、但 15 只在周围」的地形。
// control.events 的序列是标准的自激振荡：
//   guard 判 canFight（packNear===1 且 8 格内 standing<=3）→ 下发 clear_pocket(interrupt:true)
//   → cerebellum 一进场就报 fuse too_many:2 立刻 disengaging
//   → search_area / 进屋导航恢复 → guard 下一帧又判 canFight …… 一秒级抖动，整代一次没进过楼。
// 根因：上一段的让位闸写在 7b（peel 分支之前），而 canFight 在它之前就 return interrupt:true 了，
// 所以「导航正在把角色带向门口/窗口」这件事对开打分支完全不可见。
// 修法（两处，都只动 canFight）：
//   1) canFight 分支开头同样问 lib.navDriving：在开车、且 nearestFightableDist 仍 > 1.2 米
//      （NAV_PEEL_FLOOR）→ 直接 return { interrupt:false }，把方向盘让给正在跑的导航/进屋技能；
//      只有贴到 1.2 米以内才仍然允许开打或撤退。「别打断导航」= 不许抢方向盘，
//      不是「允许在尸群里站着不动」：真正贴脸的那只照样走下面的 clear_pocket / peel。
//   2) canFight 再加一条成群判据：threats.chasingWithin(12.0) > 2 —— 12 格内有超过 2 只
//      正在追我的僵尸，一律不许开打。追我的那几只才是真会咬到我的；单只可清，成群必走。
//      这一条补的是 standingWithin 的盲点：远处明明有一串在追，只要它们刚好站在 8 格线外，
//      旧判据就会放行开打，然后 cerebellum 报 too_many 撤退 —— 与第 69 代同样的振荡。
// 严禁放宽的三条既有防线（包扎闸门 canBandageNow、幻觉口袋 phantom、peel 卡死 PEEL_STUCK_*）
// 本次一字未改。
//
// ── 第 69 代最终死因：撤退握着身体却一步没挪，「无条件让位」把人锁死在尸群中央 ──────
// 黑盒轨迹（最后 10 秒，位置与伤情逐帧）：
//   -10.7s (2075,6017) 3.5 格内 2 只，最近 1.5m
//   -8.8s  nav_goto 去 (2079,6021) 的窗（4.7 格外）—— 已经太晚，僵尸贴到 0.1m
//   -4.7s  nav_goto FAIL(nav_failed) → tactics 下发 peel_retreat{NE,6}
//   -4.7s ~ 0.0s  位置 **始终** 是 (2074,6017)，一个格子都没挪：
//          3.5 格内站立 5 → 6 → 7 → 8，未包伤口 1 → 3 → 5 → 7 → 9，咬伤 1 → 9，health 93 → 52 → 死
// 也就是说 peel_retreat 这次根本没跑起来（被四面围住、方向又被挡住），但本文件第 7 段
// `if (peelHoldingBody(safeRaw)) return { interrupt: false }` 是**无条件**让位：
// 它只知道「撤退 stance 还握着身体」，不知道「握着却挪不动」，于是每个快照都让位，
// 把「换个方向撤 / 举起武器打出去」全部锁死，人就在原地被啃到死。
// 第 66 代「卡在 (2004,5893) 18 秒」是同一条 bug 的另一次发作。
// 修法（第 7 段）：给这道闸加位移判据 —— 握着撤退、但自下发起已过 PEEL_STUCK_FRAMES（约 1.5s）
// 仍没挪动 PEEL_STUCK_MOVE（1 格），就判定「这次撤退是假的」：
//   · 有可用武器（lib.isViableWeapon）→ 转 clear_pocket 硬打出去。原地不动是确定死，
//     硬打至少有一线生机（与第 9 段「宁可打，不要抖」同一条逻辑）；
//   · 空手 → 朝与上次垂直的方向重下一次 peel（同方向重试等于再卡一次），并重置记账。
// 边界：只有「卡死」才换向，正常撤退仍然一步接一步、绝不被自己的下一次下发翻转（第 66 代铁律 b）。
const PEEL_DIST = 6;              // 撤退只走一步；与 tactics.js 的 6 保持一致
const PEEL_EFFECTIVE_MOVE = 2.0;  // 上次 peel 之后挪了不到 2 格，就当它没跑起来
const PEEL_MAX_INEFFECTIVE = 2;   // 连续两次无效 -> 判定被围死

// 第 69 代最终死因防线：握着撤退却挪不动。4Hz 快照下 6 帧 ≈ 1.5s，够 cerebellum 起步；
// 超过这么久还是原地不动，就不是「正在撤」，而是「撤不了」。
const PEEL_STUCK_FRAMES = 6;
const PEEL_STUCK_MOVE = 1.0;

// 第 69 代：成群阈值。半径 8 格是「它几步就能挤进我的打击范围」的量级，
// 上限 3 只是知识库那条「3 只以上成组绝不硬拼」的数字化。
const CROWD_RADIUS = 8.0;
const CROWD_MAX = 3;

// 第 70 代补丁：追人僵尸的成群阈值。12 格是「十几秒内就能贴上来」的量级；
// 超过 2 只在追我，就不是「清一只」的局面，而是「边打边被包」。
const CHASE_RADIUS = 12.0;
const CHASE_MAX = 2;

// 第 70 代：导航在开车时的让位底线 —— 1.2 格是「它已经能咬到我」的距离（与
// lib.threats 的 CONTACT_DIST 同一个语义：伸手可及，过滤不能剔除）。比这更远就让导航赢。
// canFight 与 peel（7b）共用这一条线，两边必须是同一个数，否则又会出现
// 「guard 允许开打、cerebellum 却在同距离上要求撤退」的振荡。
const NAV_FLOOR = 1.2;

// 上一次下发的 peel 出发位置与连续无效次数。模块级：guard 是常驻反射，跨快照要记住。
const peelMemo = { x: null, y: null, ineffective: 0, frame: null, dir: null };

const DIRS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

// 撤退方向被挡住时，与其同向重试（原地再卡一次），不如转到垂直方向找一条新路。
// 只做「左右各转一格」这种最小改动：转 180° 等于往尸群里冲。
function perpendicularDir(dir) {
  const idx = DIRS.indexOf(String(dir || ""));
  if (idx < 0) return "S";
  return DIRS[(idx + 2) % DIRS.length];
}

function peelHoldingBody(raw) {
  const combat = (raw && raw.control && raw.control.combat) || {};
  return String(combat.stance || "") === "peel_retreat";
}

// 半径内站立僵尸总数。优先用 lib.activeThreats 提供的 standingWithin（同一套室内过滤，
// 隔墙的影子不算）；万一它不在，就自己数 standing 里的 dist —— 但绝不允许因为拿不到数
// 就默认「很空旷」，那种缺省正是振荡的来源。
function countStandingWithin(threats, radius) {
  if (!threats || typeof threats !== "object") return Infinity;
  if (typeof threats.standingWithin === "function") {
    const value = Number(threats.standingWithin(radius));
    return Number.isFinite(value) ? value : Infinity;
  }
  const standing = Array.isArray(threats.standing) ? threats.standing : [];
  let count = 0;
  for (let i = 0; i < standing.length; i += 1) {
    const entry = standing[i];
    const dist = Number(entry && entry.dist);
    if (Number.isFinite(dist) && dist <= radius) count += 1;
  }
  return count;
}

// 半径内「正在追我」的僵尸数（threats.chasing 已经排除了趴下/站不起来的）。
// 拿不到数据时返回 Infinity：宁可放弃开打、走撤退，也不要在信息缺失时假定「没人追我」。
function countChasingWithin(threats, radius) {
  if (!threats || typeof threats !== "object") return Infinity;
  if (typeof threats.chasingWithin === "function") {
    const value = Number(threats.chasingWithin(radius));
    return Number.isFinite(value) ? value : Infinity;
  }
  const chasing = Array.isArray(threats.chasing) ? threats.chasing : null;
  if (chasing === null) return Infinity;
  let count = 0;
  for (let i = 0; i < chasing.length; i += 1) {
    const entry = chasing[i];
    const dist = Number(entry && entry.dist);
    if (Number.isFinite(dist) && dist <= radius) count += 1;
  }
  return count;
}

// control.frame 是引擎给的单调帧号（4Hz 快照下每帧 +1），拿它当秒表用，
// 比任何 tick 换算都稳，也不依赖 Date（沙盒禁用）。
function frameOf(raw) {
  const value = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(value) ? value : null;
}

// 有没有人正在开车把角色带向某个坐标。getattr 保护：万一 lib.navdrive 没加载，
// 退回旧行为（当作没人开车），绝不抛错打断整个反射链。
function navDriving(raw) {
  return typeof lib.navDriving === "function" ? lib.navDriving(raw) === true : false;
}

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};

  // 1. Blocking modals / unexpected pause freeze the whole simulation: interrupt and clear at once.
  const uiCmd = lib.uiGuardAction(safeRaw);
  if (uiCmd !== null) {
    return { interrupt: true, reason: uiCmd.reason, action: uiCmd.action };
  }

  // 2. Never wake up a sleeping character unless something real is in the room.
  const threats = lib.activeThreats(safeRaw);
  if (lib.isPlayerAsleep(safeRaw)) {
    if (threats.nearestFightableDist > 4.0) return { interrupt: false };
  }

  const hp = lib.healthPct(safeRaw);
  const endurance = lib.endurancePct(safeRaw);
  const wounds = lib.woundSummary(safeRaw);

  // 3. Bleeding: only when the shared gate is open AND the room is genuinely clear at raw distance.
  //    长动画，必须用 lib.bandageThreat（不做室内过滤）：第 66 代就是被「过滤后 0 只」骗了，
  //    在 4 只僵尸隔壁的房间里开始缠绷带，然后被连咬 4 口咬死。
  const gate = lib.bandageGate(safeRaw);
  const bleedWindow = lib.bandageThreat(safeRaw);
  const canBandageNow =
    gate.ready &&
    gate.wounds.bleeding > 0 &&
    lib.countCleanBandages(safeRaw) > 0 &&
    bleedWindow.safe;

  if (canBandageNow) {
    lib.markBandageSent(safeRaw);
    return {
      interrupt: true,
      reason: "guard_bleed",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  // 4. Indoors with every zombie walled off is genuinely safe: never pull the player back outside.
  if (lib.isIndoorSafe(safeRaw)) {
    return { interrupt: false };
  }

  // 5. Immediate close-quarters danger: preempt once a genuinely fightable zombie is inside 2.2m,
  //    or once 2+ of them are inside 3.0m. Anything looser is left to the 60Hz NavGuard / combat layer.
  //    距离来自 lib.activeThreats 的 fightable（已排除隔墙/跨房间/跨楼层/够不着又不追的），
  //    墙后的影子再也压不动这两条线。
  const nearDist = threats.nearestFightableDist;
  const packNear = threats.fightableWithin(3.0);

  // 5b. 正在流血又包不了（尸群就在跟前）时，把战线提前：4.5m 内有会走进来的僵尸就先撤，
  //     别等它贴到 2.2m。带伤的人没有本钱换血，这一条专治「包不成、也不撤」。
  const bleedingStuck = wounds.bleeding > 0 && !bleedWindow.safe;

  if (nearDist > 2.2 && packNear < 2 && !(bleedingStuck && threats.nearestFightableDist <= 4.5)) {
    return { interrupt: false };
  }

  // 6. 幻影口袋：够不着，又不上前来。
  //    第 65 代实测——小学门厅搜柜，僵尸 3987 停在 1.72m、targetsPlayer:false、visible:false；
  //    管钳 weaponReach 只有 1.1。guard 每 250ms 快照都看到「2.2m 内有站立僵尸」，每轮下发一次
  //    clear_pocket，而 cerebellum 对着打不到又不靠近的目标只会空转（phase 0 idle、targetId -1、
  //    swings 0）。每次下发都是一次 interrupt，正在跑的 loot_building 被连续打断 3 次，柜子永远
  //    搜不完。这种目标不会自己走进 reach，等它没有意义、为它开打必然 0 挥砍，所以这里不下发，
  //    直接把方向盘让给正在跑的技能。
  //    边界写清楚：混进任何一只 targetsPlayer:true（会自己走进 reach，届时正常开打）或者够得着的，
  //    phantom 就是 false，下面的战斗/撤退逻辑一字不改。只有「够不着且不追」才让出。
  //    唯一的例外是 bleedingStuck：正在流血又包不上，此时「让位」等于站在原地流死。
  const phantom = lib.pocketUnreachable(threats, lib.meleeReachOf(safeRaw), 3.0);
  if (phantom.phantom && !bleedingStuck) {
    return { interrupt: false };
  }

  // 只打「单只 + 身边不挤 + 状态良好 + 武器够用」。任一条件不满足就走下面的 peel_retreat，成群绝不硬拼。
  //   packNear  —— fightable 的计数：1 只 = 这一轮真能打到/会自己上来的单只，2 只以上立刻撤。
  //   crowdNear —— 8 格内站立僵尸总数，> CROWD_MAX(3) 就一律不许开打（第 69 代振荡的根因，见文件头）。
  //                3 格内恰好 1 只只说明「这一秒只有它挤进来了」，它身后还排着十几只；
  //                cerebellum 的 too_many:2 一进场就会要求撤退，这时开打只是把方向盘抢来抢去。
  //   chasers   —— 12 格内正在追我的僵尸数，> CHASE_MAX(2) 一律不许开打（第 70 代补丁）。
  //                追我的才是真会咬到我的；「单只可清、成群必走」在这里数字化。
  // 带伤流血（bleedingStuck）时绝不开打：换血换死是这一代的实际死法之一。
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const crowdNear = countStandingWithin(threats, CROWD_RADIUS);
  const chasers = countChasingWithin(threats, CHASE_RADIUS);
  const canFight =
    lib.isViableWeapon(weapon) &&
    packNear === 1 &&
    crowdNear <= CROWD_MAX &&
    chasers <= CHASE_MAX &&
    hp >= 80 &&
    endurance >= 55 &&
    wounds.bleeding === 0;

  // 导航是不是正在握着方向盘（翻窗 / 进门 / 走楼梯的最后几格）。每帧算一次，canFight 与 7b 共用。
  const driving = navDriving(safeRaw);

  if (canFight) {
    // 第 70 代补丁：导航在开车、最近的 fightable 还在 1.2 米以外 —— 一个方向盘都不许碰。
    // 实测振荡：canFight → clear_pocket → cerebellum 报 fuse too_many:2 立刻 disengaging
    // → search_area 恢复 → guard 又判 canFight，一秒级抖动，整代一次没进过楼。
    // 贴到 1.2 米以内（伸手就能被咬）才继续往下走开打/撤退，一步也不省。
    if (driving && nearDist > NAV_FLOOR) return { interrupt: false };

    // A clear_pocket already holding the body: hands off, let the cerebellum finish it.
    const fightGate = lib.stanceGate(safeRaw, "clear_pocket");
    if (fightGate.same || !fightGate.ready) return { interrupt: false };
    lib.markStanceSent(safeRaw, "clear_pocket");
    return {
      interrupt: true,
      reason: "guard_fight",
      action: {
        name: "combat_stance",
        params: { stance: "clear_pocket", params: { maxEngaged: 1, staminaFloor: 0.25 } },
      },
    };
  }

  // 7. 第 66 代死因防线（a）+ 第 69 代最终死因防线：撤退握着身体时默认让位，
  //    但**必须先确认这次撤退真的在挪动**。
  //    第 69 代实测：最后 5 秒位置钉在 (2074,6017)，3.5 格内僵尸 5→8 只、咬伤 1→9，
  //    而 peel_retreat 全程握着身体 —— 旧代码在这里无条件 return interrupt:false，
  //    等于把「换方向撤」「举武器打出去」全部锁死，人在原地被啃到死。
  //    现在的判据：PEEL_STUCK_FRAMES（≈1.5s）内位移 < PEEL_STUCK_MOVE（1 格）= 撤退是假的。
  //       · 有可用武器 → 转 clear_pocket 硬打出去（原地不动是确定死，与第 9 段同一逻辑）；
  //       · 空手 → 朝垂直方向重下一次 peel（同向重试只会再卡一次），并重置记账。
  //    只在卡死时才换向：正常撤退仍然一步接一步，绝不被自己的下一次下发翻转（第 66 代铁律 b）。
  if (peelHoldingBody(safeRaw)) {
    const pos = lib.playerPos(safeRaw);
    const frame = frameOf(safeRaw);
    const moved = peelMemo.x === null ? Infinity : lib.dist2d(pos.x, pos.y, peelMemo.x, peelMemo.y);
    const frames = frame !== null && peelMemo.frame !== null ? frame - peelMemo.frame : 0;
    const stuck = moved < PEEL_STUCK_MOVE && frames >= PEEL_STUCK_FRAMES;
    if (!stuck) return { interrupt: false };

    if (lib.isViableWeapon(weapon)) {
      const corneredGate = lib.stanceGate(safeRaw, "clear_pocket");
      if (corneredGate.same || !corneredGate.ready) return { interrupt: false };
      lib.markStanceSent(safeRaw, "clear_pocket");
      peelMemo.x = null;
      peelMemo.y = null;
      peelMemo.frame = null;
      peelMemo.ineffective = 0;
      return {
        interrupt: true,
        reason: "guard_peel_stuck_fight",
        action: {
          name: "combat_stance",
          params: { stance: "clear_pocket", params: { maxEngaged: 2, staminaFloor: 0.1 } },
        },
      };
    }

    // 空手：换个垂直方向再撤一次。方向翻转的害处（互相抵消）只在「正常撤退途中」成立，
    // 而这里已经测到这次撤退连一步都没走成，换向是唯一剩下的选择。
    const nextDir = perpendicularDir(peelMemo.dir || lib.pickEscapeDir(safeRaw, null));
    lib.markStanceSent(safeRaw, "peel_retreat");
    peelMemo.x = pos.x;
    peelMemo.y = pos.y;
    peelMemo.frame = frame;
    peelMemo.dir = nextDir;
    return {
      interrupt: true,
      reason: "guard_peel_redirect",
      action: {
        name: "combat_stance",
        params: { stance: "peel_retreat", params: { dir: nextDir, distance: PEEL_DIST } },
      },
    };
  }

  // A peel_retreat already holding the body: hands off, let the cerebellum run it out.
  const peelGate = lib.stanceGate(safeRaw, "peel_retreat");
  if (peelGate.same || !peelGate.ready) return { interrupt: false };

  // 7b. 第 70 代：让位给正在开车的导航（翻窗/进屋/走楼梯的最后几格）。
  //     判据全部来自 lib.navDriving（lib/navdrive.js）：活着的导航类租约，或 ~4s 宽限内出现过
  //     导航证据（覆盖分段导航之间的空快照）。只要它在开车，且最近的 fightable 还在 1.2 米以外，
  //     就一点都不碰方向盘 —— 翻窗 2 秒的动画比「被一只 2 米外的僵尸吓一跳」重要得多。
  //     贴到 1.2 米以内（伸手就能被咬）时仍然走下面的真撤退，一步也不省。
  if (driving && nearDist > NAV_FLOOR) {
    return { interrupt: false };
  }

  // 8. 第 66 代死因防线（b）：撤退到底有没有用，用真实位移量它，而不是用「我下发过了」自我安慰。
  const pos = lib.playerPos(safeRaw);
  if (peelMemo.x !== null) {
    const moved = lib.dist2d(pos.x, pos.y, peelMemo.x, peelMemo.y);
    peelMemo.ineffective = moved < PEEL_EFFECTIVE_MOVE ? peelMemo.ineffective + 1 : 0;
  }

  // 9. 被围死了：连撤两次都没挪动 2 格，说明退路被封、再撤也是原地被啃。
  //    这时站着不动是确定死，举起武器硬打还有活路——宁可打，不要抖。
  //    但手上没武器（空手 meleeReach 1.1、无伤害）时硬打只是送死，仍然继续找方向撤。
  if (peelMemo.ineffective >= PEEL_MAX_INEFFECTIVE && lib.isViableWeapon(weapon)) {
    const corneredGate = lib.stanceGate(safeRaw, "clear_pocket");
    if (!corneredGate.same && corneredGate.ready) {
      lib.markStanceSent(safeRaw, "clear_pocket");
      peelMemo.ineffective = 0;
      return {
        interrupt: true,
        reason: "guard_cornered",
        action: {
          name: "combat_stance",
          params: { stance: "clear_pocket", params: { maxEngaged: 2, staminaFloor: 0.1 } },
        },
      };
    }
    return { interrupt: false };
  }

  // 10. 真撤退：幅度是一步（PEEL_DIST），并记下出发点与帧号，下一次用它量这次撤退有没有效果。
  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  lib.markStanceSent(safeRaw, "peel_retreat");
  peelMemo.x = pos.x;
  peelMemo.y = pos.y;
  peelMemo.frame = frameOf(safeRaw);
  peelMemo.dir = escapeDir;
  return {
    interrupt: true,
    reason: "guard_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: PEEL_DIST } },
    },
  };
}
