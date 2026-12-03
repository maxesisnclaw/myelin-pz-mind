// ── 「有东西正以冲锋速度贴上我」——跨快照的原始距离下降监测器 ──────────────────
// 第 71 代死因（不是理论，是逐帧遥测）：
//   角色用 nav_goto(threatGuard:false) 在开阔街区赶路，最近僵尸的距离在 2.3 秒里
//   从 4.4m 掉到 0.3m：4.4 → 3.5 → 3.2 → 2.9 → 2.6 → 2.4 → 2.3 → 1.8 → 1.0 → 0.3。
//   折合 4m/s 量级的冲锋，而不是我们一直假设的「僵尸走得比我慢」。
//   这 2.3 秒里 guard 与 tactics 一次都没插手，因为三道「让位」闸全部判「没事」：
//     · guard 第 5 段：nearestFightableDist > 2.2 → interrupt:false
//     · guard 7b    ：lib.navDriving 为真且 nearDist > 1.2 → interrupt:false
//     · tactics     ：threats.chasingWithin(4.8) === 0 → return null
//   这三条依据的都是 **过滤后的** 集合：fightable 要求 meleeReachable / closing(targetsPlayer)
//   / 进 strikeBand；chasing 更要求 targetsPlayer === true。而一只正在悄悄逼近、还没被引擎
//   标成 targetsPlayer、又还在 strikeBand(约 1.5m) 之外的僵尸，在这三张表里都是「不存在」。
//   于是两边一直让位给导航，直到 nav_goto 自己被堵到失败（-4.5s）才第一次 peel——
//   那一刻最近僵尸已经 0.3m、3.5m 内 3 只，紧接着 3 秒内被咬 5 口，感染致死。
//
// 结论（本模块存在的唯一理由）：
//   「现在是不是有东西在贴上来」必须用**原始距离的变化率**判断，
//   绝不能用任何经过墙面/朝向/仇恨过滤的集合。
//
// 只做一件事，供 guard 与 tactics 共用一份 —— 第 66 代 peel 幅度 6 vs 25 的教训就是
// 同一件事在两个反射里各写一遍，阈值迟早漂移，然后一边撤一边冲，互相抵消。
export const CONTACT_RAW = 2.0;   // 原始距离 ≤ 2.0 格 = 下一步就能咬到（4m/s 冲锋只要半秒）
export const LUNGE_WINDOW = 4.2;  // 只有在 4.2 格以内逼近才叫「冲锋」；更远的接近是正常游荡
export const LUNGE_DROP = 0.45;   // 一个 250ms 快照内逼近 ≥ 0.45 格 = 冲锋（步行约 0.25 格/快照）
export const HOT_FRAMES = 4;      // 触发后保持约 1 秒，别在两个快照之间松手

const memo = {
  stamp: 0,
  frame: null,
  nearest: null,
  drop: 0,
  hotUntilFrame: -1,
};

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame)) return frame * 250;
  return 0;
}

function frameOf(raw) {
  const value = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(value) ? value : null;
}

// 同层、站立（不含趴下/被打倒的，围着尸体跳没有意义）的最近原始距离。
// 这里刻意不做任何 sameRoom / sameBuilding / visible / targetsPlayer 过滤：
// 隔墙的那只下一刻可能从门口进来，而我们要的正是「物理上离我几步」。
export function rawNearest(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const state = safeRaw.state || {};
  const playerZ = Math.round(Number(state.z) || 0);
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  let nearest = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const zombie = list[i];
    if (!zombie || typeof zombie !== "object") continue;
    const zFloor = zombie.floor === undefined ? playerZ : Math.round(Number(zombie.floor));
    if (zFloor !== playerZ) continue;
    if (zombie.knockedDown === true || zombie.prone === true) continue;
    const dist = Number(zombie.distance);
    if (!Number.isFinite(dist)) continue;
    if (dist < nearest) nearest = dist;
  }
  return nearest;
}

// 返回 { nearest, drop, close, hot, lunging }：
//   nearest  —— 同层站立僵尸的最近原始距离（无过滤）
//   drop     —— 相对上一个快照逼近了多少格（> 0 表示在靠近）
//   close    —— 已经进到 CONTACT_RAW 以内，随时会被咬
//   lunging  —— LUNGE_WINDOW 内且单快照逼近 ≥ LUNGE_DROP，也就是在冲锋
//   hot      —— close || lunging || 触发后 HOT_FRAMES 的保持期
// guard / tactics 只认 hot 这一个布尔值：hot 为真时**不许再让位给导航**。
export function closingWatch(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const nearest = rawNearest(safeRaw);
  const frame = frameOf(safeRaw);
  const stamp = stampOf(safeRaw);

  // 同一帧被重复求值（反射链每帧可能问两次）只算一次，否则 drop 会被算成 0 抹掉冲锋。
  const fresh = stamp > 0 ? stamp > memo.stamp : frame !== null && frame !== memo.frame;

  let drop = memo.drop;
  if (fresh) {
    if (memo.nearest !== null && Number.isFinite(memo.nearest) && Number.isFinite(nearest)) {
      drop = memo.nearest - nearest;
    } else {
      drop = 0;
    }
    memo.nearest = nearest;
    memo.drop = drop;
    if (stamp > 0) memo.stamp = stamp;
    memo.frame = frame;
  }

  const close = Number.isFinite(nearest) && nearest <= CONTACT_RAW;
  const lunging = Number.isFinite(nearest) && nearest <= LUNGE_WINDOW && drop >= LUNGE_DROP;

  if (fresh && frame !== null && (close || lunging)) {
    const until = frame + HOT_FRAMES;
    if (until > memo.hotUntilFrame) memo.hotUntilFrame = until;
  }

  const holding = frame !== null && frame <= memo.hotUntilFrame;
  return {
    nearest,
    drop,
    close,
    lunging,
    hot: close || lunging || holding,
  };
}
