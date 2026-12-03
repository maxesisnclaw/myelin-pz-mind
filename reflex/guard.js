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

  // 3. Bleeding: only when the shared gate is open (no bandage animation running, cooldown elapsed).
  //    这一条故意用「同一空间内最近的站立僵尸」而不是 fightable：手上正缠绷带 = 放下武器，
  //    判定要偏保守，够不着又不追的也宁可先别包。
  const gate = lib.bandageGate(safeRaw);
  const canBandageNow =
    gate.ready &&
    gate.wounds.bleeding > 0 &&
    lib.countCleanBandages(safeRaw) > 0 &&
    threats.nearestStandingDist > 1.8;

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
  if (nearDist > 2.2 && packNear < 2) {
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
  const phantom = lib.pocketUnreachable(threats, lib.meleeReachOf(safeRaw), 3.0);
  if (phantom.phantom) {
    return { interrupt: false };
  }

  // 只打「单只 + 状态良好 + 武器够用」。三项任一不满足就走下面的 peel_retreat，成群绝不硬拼。
  // packNear 是 fightable 的计数：1 只 = 这一轮真能打到/会自己上来的单只，2 只以上立刻撤。
  const weapon = lib.equippedMeleeWeapon(safeRaw);
  const canFight =
    lib.isViableWeapon(weapon) &&
    packNear === 1 &&
    hp >= 80 &&
    endurance >= 55 &&
    wounds.bleeding === 0;

  if (canFight) {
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

  // A peel_retreat already holding the body: hands off, let the cerebellum run it out.
  const peelGate = lib.stanceGate(safeRaw, "peel_retreat");
  if (peelGate.same || !peelGate.ready) return { interrupt: false };

  const escapeDir = lib.pickEscapeDir(safeRaw, null);
  lib.markStanceSent(safeRaw, "peel_retreat");
  return {
    interrupt: true,
    reason: "guard_peel",
    action: {
      name: "combat_stance",
      params: { stance: "peel_retreat", params: { dir: escapeDir, distance: 25 } },
    },
  };
}
