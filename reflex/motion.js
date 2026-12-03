// 反射层的下发优先级高于技能：技能 yield 的 nav_goto / nav_head 只是一条「意图租约」，
// 而 4Hz 反射每 250ms 都能再下一条 intent 把它顶掉（见 knowledge/engine_facts.md 第 8 条）。
//
// 第 66 代实测证据：一整个下午几十次 nav_goto / nav_head 全部返回 nav_failed，
// control.navigator.reason 反复是 stuck，而且位移方向跟目标反着来
// （下「西」20 格结果往东走，下「西北」3 格结果往西走 17 格）。
// 根因就在本文件：旧逻辑是
//     threats.chasingWithin(7.0) > 0 && nearestStandingDist > 4.5
//        → 无条件 nav_head{ pickEscapeDir, dist: 12 }
// 这片城区常年有 13~15 只站立僵尸散在 6~9m，条件恒为真，于是每个快照都下发一次 12 格的拉扯，
// 技能的导航永远拿不到方向盘，连「走进建筑」这一步都完不成。反射层把「保持距离」的优先级
// 排在了「执行目标」之上，这是本代最致命的结构性问题。
//
// 现行规则（顺序即优先级）：
//   1) 只要存在「有人故意在开车」的证据 —— 活着的 control.intent 租约、
//      control.navigator.status 正在移动、state.activeMove 未完成 —— 立刻 return null，
//      不下发任何 nav_head；同时把当前位置记为 anchor（既定目标的落脚点）。
//   2) 睡着 / 室内隔墙安全 → 不动（保留原本的短路）。
//   3) 战斗姿态正握着身体（lib.combatLive）→ 不动，交给 60Hz  cerebellum。
//   4) 以上全不成立（身体真的闲着、玩家没有目标）才允许拉开，且必须过限速闸门：
//      重复下发 nav_head 等于续租/重启，不是新动作，所以两次之间至少隔 ~3s。
//   5) dist 固定 5 格（要求 4~6）：12 格一次就甩出半个街区，把好不容易推进的位置全部作废。
//      这里的定位是「低声拉开距离」，不是「逃命冲刺」；真贴身了有 guard 的 peel_retreat。
//   6) 连续同向抑制：最近 3 次 motion 下发的方向相同，且角色确实已经离 anchor 越走越远，
//      这一轮就不下发，并把限速窗拉长到 ~6s（不是立刻换个方向再甩一次）。
const TICK_MS = 250;
const MAX_DELTA_TICKS = 60;

const FLEE_DIST = 5;                 // 单次拉开幅度，必须留在 4~6
const FLEE_TRIGGER_RADIUS = 6.0;     // 6m 内有会追人的站立僵尸才算「有点热闹」
const FLEE_MIN_GAP = 4.0;            // 4m 以内贴脸，归 guard / tactics，不归 motion
const MIN_GAP_TICKS = 12;            // ~3s
const SUPPRESS_COOLDOWN_TICKS = 24;  // 抑制后 ~6s
const SAME_DIR_LIMIT = 3;            // 连续同向几次就开始抑制
const DRIFT_LIMIT = 6.0;             // 已经离 anchor 多远算「持续远离」
const MAX_KEPT_DIRS = 6;

const gate = { ticks: 9999, lastStamp: 0, lastFrame: -1, dirs: [], suppressed: false };
// 最近一次「有人开车」时所在的位置：也就是目标路线上的落脚点。motion 往后甩多远，就量它离这里多远。
const anchor = { x: null, y: null };

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

// 4Hz 快照 -> 以 250ms 为单位的跳数；同一帧重复求值只算一次（与 lib/bandage.js、lib/stance.js 同一写法）。
function advanceClock(raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (gate.lastStamp > 0 && stamp > gate.lastStamp) {
      const rawDelta = Math.round((stamp - gate.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(MAX_DELTA_TICKS, rawDelta > 0 ? rawDelta : 1));
      gate.ticks = Math.min(9999, gate.ticks + delta);
    }
    gate.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== gate.lastFrame) {
    gate.lastFrame = frame;
    gate.ticks = Math.min(9999, gate.ticks + 1);
  }
}

// 「有人故意在开车」的全部证据。任何一条成立，motion 就完全让位。
//   - control.intent 非空且租约未过期：技能正在跑的动作（导航或战斗），顶掉它就是改向；
//   - control.navigator.status 还在移动：导航器自己正在走这一步；
//   - state.activeMove 存在且未完成：引擎侧的一次移动还没结束。
// 缺字段时按「有人在开车」处理（保守）：宁可这一次不下发，也不要覆盖掉目标的导航。
function goalDriven(raw) {
  const control = (raw && raw.control) || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const lease = Number(control.leaseRemainingMs);
    if (!Number.isFinite(lease) || lease > 0) return true;
  }
  const navStatus = String((control.navigator && control.navigator.status) || "");
  if (/mov|walk|run|nav|start|progress|plan/i.test(navStatus)) return true;
  const move = (raw && raw.state && raw.state.activeMove) || {};
  const moveStatus = String(move.status || "");
  if (moveStatus !== "" && !/fail|done|finish|abort|idle|stop|cancel|end/i.test(moveStatus)) return true;
  return false;
}

export function step(view, raw, mem) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);
  const pos = lib.playerPos(safeRaw);

  // 1) 有人在开车：完全让位，并把这里记成目标路线上的落脚点。
  if (goalDriven(safeRaw)) {
    anchor.x = pos.x;
    anchor.y = pos.y;
    gate.dirs.length = 0;
    gate.suppressed = false;
    return null;
  }

  // 2) 睡着、或室内隔墙安全：不动。
  if (lib.isPlayerAsleep(safeRaw) || lib.isIndoorSafe(safeRaw)) return null;

  // 3) 战斗姿态握着身体：交给 60Hz cerebellum，motion 不插嘴。
  if (lib.combatLive(safeRaw)) return null;

  // 4) 限速闸门：重复下发等于续租/重启，只会让身体原地抽搐。
  const cooldown = gate.suppressed ? SUPPRESS_COOLDOWN_TICKS : MIN_GAP_TICKS;
  if (gate.ticks < cooldown) return null;

  // 5) 真的「有点热闹」才动，且贴脸时不归我管。
  const threats = lib.activeThreats(safeRaw);
  if (threats.chasingWithin(FLEE_TRIGGER_RADIUS) === 0) return null;
  if (threats.nearestStandingDist <= FLEE_MIN_GAP) return null;

  const dir = lib.pickEscapeDir(safeRaw, null);

  // 6) 连续同向抑制：方向重复三遍且已经离 anchor 越走越远 → 这一轮不下发。
  const dirs = gate.dirs;
  const streak = dirs.length >= SAME_DIR_LIMIT
    && dirs[dirs.length - 1] === dir
    && dirs[dirs.length - 2] === dir
    && dirs[dirs.length - 3] === dir;
  const drift = anchor.x === null ? 0 : lib.dist2d(pos.x, pos.y, anchor.x, anchor.y);
  if (streak && drift >= DRIFT_LIMIT) {
    gate.suppressed = true;
    gate.ticks = 0;
    dirs.length = 0;
    return null;
  }

  gate.suppressed = false;
  gate.ticks = 0;
  dirs.push(dir);
  if (dirs.length > MAX_KEPT_DIRS) dirs.shift();

  return {
    reason: "motion_space",
    action: {
      name: "nav_head",
      params: {
        dir,
        dist: FLEE_DIST,
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: true,
        bleedGuard: true,
      },
    },
  };
}
