// ── 「有没有人正在开车，把角色带向某个地方」─────────────────────────────────────
// 第 67 代血案：进门前最后几格必然经过「有僵尸在 4~5m 追」的状态，反射层每 250ms 下发一次
// peel_retreat，导航永远走不完，整代一个下午没进过一栋楼。tactics.js 当时用一套本地检测
// （活着的导航类租约 + ~4s 宽限）解决了让位；guard 没有，于是同一件事在第 70 代换了个门面
// 又发生：窗口 window:2087,6106 距 2.05 格、未上锁，guard 选中了它 2.2m 的触发线，下发
// combat/peel_retreat，实测 peeled travelled 14 tiles，位置从 (2089,6111) 变 (2075,6098)，
// 翻窗作废；同一代重复多次，游戏内 09:20→11:30 没能进过任何一栋楼，暴露在 15 只僵尸的开阔地里。
//
// 判据只能写「可观测证据」——raw 里没有「现在在跑哪个技能」的字段（顶层只有
// state/inventory/control/sectors/doors/containers/fences/ui/tick/landmarks）：
//   1) control.intent 是一条活着的导航类租约：leaseRemainingMs > 0（缺失也算活着），
//      且 kind/verb/target 里出现 navigat|nav|goto|head|approach|enter|move|climb|travel；
//   2) control.navigator.status 还在移动（"arrived"/"stuck" 不算，一次走完就结束，
//      不能让它长时间冒充「在开车」）；
//   3) state.activeMove 存在且状态不是 fail/done/finish/abort/idle/stop/cancel/end。
// 导航是分段的：实测 control.events 里两段之间会有一个快照 intent 为空，单看「此刻有没有
// intent」会在缝隙里误判成没人开车 → 又夺权。所以加 NAV_GRACE_TICKS（~4s，按 250ms 快照
// 折算）宽限：最近 4 秒内出现过活的导航证据，就认为导航仍在开车。
//
// 与 lib/stance.js 的分工：那块管「姿态租约（combat_stance 是不是正握着身体）」，
// 这块管「导航租约」。两者互不覆盖：导航在开车时，紧急姿态仍然可以下发（由调用方决定），
// 这里只负责如实回答「现在是不是有人在把角色往某个坐标带」。
// reflex/tactics.js 里还有一份同样逻辑的本地实现（generation 67 写的，已实测有效）；
// 后来者若要合并，把那边 refreshNavDriving 换成这里的 navDriving 即可，语义一致。
export const NAV_GRACE_TICKS = 16;   // ~4s @ 4Hz 快照

const TICK_MS = 250;
const MAX_DELTA_TICKS = 60;
const NAV_KIND = /navigat|nav|goto|head|approach|enter|move|climb|travel/i;
const MOVE_DONE = /fail|done|finish|abort|idle|stop|cancel|end|arrived/i;
const MOVE_RUNNING = /mov|walk|run|nav|start|progress|plan|climb/i;

// 本模块自己的 250ms 时钟（与 lib/stance.js、lib/bandage.js 同一写法：用 tick 时间戳推进，
// 同一帧重复求值只算一次）。drivenAt 是「最近一次看到活的导航证据」的时刻。
const clock = { ticks: 0, lastStamp: 0, lastFrame: -1, drivenAt: -1000000 };

function stampOf(raw) {
  const tick = raw && raw.tick;
  if (typeof tick === "number" && Number.isFinite(tick) && tick > 1000) return tick;
  const frame = raw && raw.control && raw.control.frame;
  if (typeof frame === "number" && Number.isFinite(frame)) return frame * TICK_MS;
  return 0;
}

function advanceClock(raw) {
  const stamp = stampOf(raw);
  if (stamp > 0) {
    if (clock.lastStamp > 0 && stamp > clock.lastStamp) {
      const rawDelta = Math.round((stamp - clock.lastStamp) / TICK_MS);
      const delta = Math.max(1, Math.min(MAX_DELTA_TICKS, rawDelta > 0 ? rawDelta : 1));
      clock.ticks = Math.min(1000000, clock.ticks + delta);
    }
    clock.lastStamp = stamp;
    return;
  }
  const frame = Number(raw && raw.control && raw.control.frame);
  if (Number.isFinite(frame) && frame !== clock.lastFrame) {
    clock.lastFrame = frame;
    clock.ticks = Math.min(1000000, clock.ticks + 1);
  }
}

// 这一刻是否存在「导航正在执行」的活证据（不含宽限窗）。纯读 raw，不改变内部状态。
export function navIntentLive(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  const control = safeRaw.control || {};

  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const lease = Number(control.leaseRemainingMs);
    const alive = !Number.isFinite(lease) || lease > 0;
    if (alive) {
      const shape =
        String(intent.kind || "") +
        " " +
        String(intent.verb || "") +
        " " +
        String(intent.target || "") +
        " " +
        String(intent.stance || "");
      if (NAV_KIND.test(shape)) return true;
    }
  }

  const navStatus = String((control.navigator && control.navigator.status) || "");
  if (navStatus !== "" && !MOVE_DONE.test(navStatus) && MOVE_RUNNING.test(navStatus)) return true;

  const move = (safeRaw.state && safeRaw.state.activeMove) || {};
  const moveStatus = String(move.status || "");
  if (moveStatus !== "" && !MOVE_DONE.test(moveStatus) && MOVE_RUNNING.test(moveStatus)) return true;

  return false;
}

// 结论：导航现在是不是在开车（含 ~4s 宽限，覆盖分段导航之间的空 snapshot）。
// 每帧调用一次即可推进内部的宽限时钟，读起来便宜。
export function navDriving(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);
  if (navIntentLive(safeRaw)) clock.drivenAt = clock.ticks;
  return clock.ticks - clock.drivenAt <= NAV_GRACE_TICKS;
}

// 给需要写日志/浮字的调用方：连同「多久以前看到过」一起返回。
export function navDriveDetail(raw) {
  const safeRaw = raw && typeof raw === "object" ? raw : {};
  advanceClock(safeRaw);
  const live = navIntentLive(safeRaw);
  if (live) clock.drivenAt = clock.ticks;
  const sinceTicks = clock.ticks - clock.drivenAt;
  return {
    live,
    driving: sinceTicks <= NAV_GRACE_TICKS,
    sinceTicks,
    graceTicks: NAV_GRACE_TICKS,
  };
}
