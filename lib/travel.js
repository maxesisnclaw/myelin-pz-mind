/**
 * lib/travel.js —— 长途移动的唯一一份实现：先按目标算 8 向罗盘方位，再用 nav_head 一小段一小段推进。
 *
 * ── 为什么 nav_goto 不能当主力（同一代同一现场，连续实测）────────────
 * 一、三只僵尸 targetsPlayer 追到 5.9 米，nav_goto 连发三次全 nav_failed
 *    （control.navGuard threat=true / bleed=true / interrupts=141），一步没动；
 *    换 nav_head{dir:'N', dist:18, run:true} 立刻生效，从 2171,6068 跑到 2186,6017。
 * 二、僵尸全脱锁到 52 米外、附近零威胁时，nav_goto 到 2185,6010 依然 nav_failed，
 *    同一现场 nav_head 每次成功。
 * 三、threatGuard:false / bleedGuard:false 都传过，不是护栏参数问题。
 * 四、march 自己的报告也印证：34 段里落点段（nav_goto）失败 3 段、方位段（nav_head）全成功。
 *
 * 结论：nav_goto 要的是「目标那一格」本身可站立、可寻路，被墙 / 矮栏 / 门槛吃掉就整趟否掉；
 * nav_head 只要一个方位，被挡住的永远是「那一格」，不是「那个方向」。
 * 第 3、4、6 代都死在「反复下发走不动的移动令」上，所以这里的顺序定死：
 *   **nav_head 是首选，nav_goto 只在 nav_head 连续失败 HEAD_STRIKES 次之后兜底试一次。**
 *
 * ── 位移一律回读，绝不信 accepted ──────────────────────────────
 * 桥回的 ok 只代表「意图被接受」。每一段都量真实坐标，量不到位移就当这一段没走成，
 * 然后才轮到兜底，绝不在同一个点上原地重试。
 * 等待统一走 lib.waitUntil（只打浮字、不碰身体），不会把正在跑的移动顶掉。
 *
 * ── 谁在用 ────────────────────────────────────────────────────
 * skills/march.js 的每一段都从这里取方位与步长；任何要走远路的技能都该用 advance()，
 * 不要自己写「nav_goto 一个远点」——那是这台桥上最不稳的一脚。
 */

const DIR_TEXT = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

/** 一段的格数：8 格是导航还敢接的尺度，12 格是一段能换来的最大便宜。 */
export const LEG_MIN = 8;
export const LEG_MAX = 12;
const DEFAULT_LEG = 10;

/** 回读位移低于这个值就当「这一段没走成」。 */
const MIN_PROGRESS = 0.5;
/** 一段走不到 1 格，不算前进（对停滞判据而言）。 */
const STALL_PROGRESS = 1;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 4;

/** nav_head 连续失败这么多次，才用 nav_goto 兜底试一次。 */
const HEAD_STRIKES = 2;
/** nav_goto 兜底用的落点容差与租约。 */
const GOTO_ARRIVAL = 2;
const GOTO_TIMEOUT_MS = 8000;

/** 耐力低于这个值就别跑：跑起来只会把最后一点体力烧光，还换不来速度。 */
const LOW_ENDURANCE = 0.3;

/** 连续这么多段几乎没挪动，就认「推不动了」，别在原地耗到天亮。 */
const STALL_LIMIT = 3;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
export function positionOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
export function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 方位字母 → 中文，只给浮字用。 */
export function dirTextOf(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "北";
}

/** 从一点到另一点的 8 向罗盘方位（COMPASS 字母，nav_head 直接收）。 */
export function compassTo(from, to) {
  const origin = { x: num(from && from.x, 0), y: num(from && from.y, 0) };
  const goal = { x: num(to && to.x, 0), y: num(to && to.y, 0) };
  return lib.bearingBetween(origin, goal);
}

/**
 * 行军时该不该停下来：真实威胁（追我 / 够得到 / 同屋）最近的距离，
 * 再补一条「引擎视线里看得见、站着、又进了 limit」——看不见的近处僵尸在墙那边。
 * 取不到数值一律返回 Infinity，绝不因为缺数据就把人钉在原地。
 */
export function dangerOf(raw, limit) {
  const bound = Number.isFinite(Number(limit)) ? Number(limit) : Infinity;
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let best = Infinity;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const distance = Number(shared.nearestOf(raw));
    if (Number.isFinite(distance)) best = distance;
  } else {
    for (const zombie of zombies) {
      if (!zombie) continue;
      const hostile = zombie.targetsPlayer === true
        || zombie.meleeReachable === true
        || (zombie.sameBuilding === true && zombie.sameRoom === true);
      if (!hostile) continue;
      const distance = Number(zombie.distance);
      if (Number.isFinite(distance) && distance < best) best = distance;
    }
  }

  for (const zombie of zombies) {
    if (!zombie) continue;
    if (zombie.knockedDown === true) continue;
    if (zombie.visible !== true) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance) || distance > bound) continue;
    if (distance < best) best = distance;
  }
  return best;
}

/** 这一段跑不跑：耐力见底就快走。 */
export function runAllowed(raw) {
  const endurance = Number(((raw || {}).state || {}).endurance);
  if (!Number.isFinite(endurance)) return true;
  return endurance >= LOW_ENDURANCE;
}

/**
 * 规划一段（纯函数，不动身体）：
 *   { origin, remaining, dir, dist, run, waypoint, floor }
 * 方位是「从我到目标」的罗盘方位，步长按耐力在 8~12 之间收放，
 * 落点只用于兜底的 nav_goto —— 首选永远只下发方位。
 */
export function legOf(raw, target, options) {
  const opts = options || {};
  const origin = positionOf(raw);
  const goal = { x: num(target && target.x, 0), y: num(target && target.y, 0) };
  const remaining = lib.distanceBetween(origin, goal);
  const dir = lib.bearingBetween(origin, goal);
  const unit = lib.unitVector(dir);

  const preferred = lib.clamp(num(opts.step, DEFAULT_LEG), LEG_MIN, LEG_MAX);
  const endurance = Number(((raw || {}).state || {}).endurance);
  const stamina = Number.isFinite(endurance) ? lib.clamp(endurance, 0, 1) : 1;
  const span = Math.round(lib.clamp(LEG_MIN + (preferred - LEG_MIN) * stamina, LEG_MIN, LEG_MAX));
  const dist = Math.max(1, Math.min(span, Math.ceil(remaining)));

  let waypointX = Math.round(origin.x + unit.x * dist);
  let waypointY = Math.round(origin.y + unit.y * dist);
  // 落点被四舍五入吃回脚下这一格时，至少往前迈一格，别下个「原地」的令。
  if (waypointX === Math.round(origin.x) && waypointY === Math.round(origin.y)) {
    waypointX = Math.round(origin.x + unit.x);
    waypointY = Math.round(origin.y + unit.y);
  }

  let run = runAllowed(raw);
  if (opts.run === false) run = false;
  if (opts.run === true && !Number.isFinite(endurance)) run = true;

  return {
    origin: origin,
    remaining: remaining,
    dir: dir,
    dist: dist,
    run: run,
    waypoint: { x: waypointX, y: waypointY },
    floor: floorOf(raw, 0)
  };
}

/**
 * 回读位移。桥可能只回执「意图被接受」，所以量到没动时先让几帧再量一次
 * —— lib.waitUntil 只打浮字、不碰身体，不会顶掉正在跑的移动。
 * 返回真实位移（格），量不到就是 0。
 */
export function* settle(ctx, before, rounds) {
  const total = Math.max(1, Math.round(num(rounds, SETTLE_ROUNDS)));
  const measured = () => lib.distanceBetween(before, positionOf(ctx.raw() || {}));
  let moved = measured();
  if (moved >= MIN_PROGRESS) return moved;

  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(ctx, () => measured() >= MIN_PROGRESS, total);
    return measured();
  }
  for (let round = 0; round < total; round += 1) {
    yield ctx.emit("", "act");
  }
  return measured();
}

/**
 * 长途推进的主体。每一段：
 *   ① nav_head{dir, dist(8~12), run} —— 首选，只给方位；
 *   ② 回读坐标，量到真位移才算这一段走成了；
 *   ③ nav_head 连续失败 HEAD_STRIKES 次，才用 nav_goto 兜底试一次落点
 *      （照样关掉 threatGuard / bleedGuard：2.8 格内有僵尸就不许起步的那道锁，
 *       正好在最该跑的时候把人钉在原地）；
 *   ④ 连续几段都推不动就收手，把「走不出去」如实报上去。
 *
 * options: { step, maxHops, arriveRadius, stopDist, run, allowHop, allowWindow }
 * 返回：{ ok, stoppedBy, hops, headHops, gotoHops, blockedHops, walked, lastError,
 *         start, end, remaining, net }
 *   stoppedBy ∈ arrived / zombie / stall / hops / no_target
 */
export function* advance(ctx, target, options) {
  const opts = options || {};
  const goal = { x: Number(target && target.x), y: Number(target && target.y) };
  const start = positionOf(ctx.raw() || {});
  if (!Number.isFinite(goal.x) || !Number.isFinite(goal.y)) {
    return {
      ok: false,
      stoppedBy: "no_target",
      hops: 0,
      headHops: 0,
      gotoHops: 0,
      blockedHops: 0,
      walked: 0,
      lastError: "没有目标坐标",
      start: start,
      end: start,
      remaining: Infinity,
      net: 0
    };
  }

  const step = num(opts.step, DEFAULT_LEG);
  const maxHops = Math.max(1, Math.round(num(opts.maxHops, 60)));
  const arriveRadius = Math.max(0, num(opts.arriveRadius, 2));
  const stopDist = Math.max(0, num(opts.stopDist, 0));
  const allowHop = opts.allowHop !== false;
  const allowWindow = opts.allowWindow === true;
  const forcedRun = opts.run === false ? false : null;

  let hops = 0;
  let headHops = 0;
  let gotoHops = 0;
  let blockedHops = 0;
  let walked = 0;
  let stalls = 0;
  let headFails = 0;
  let lastError = "";
  let stoppedBy = "hops";

  for (let hop = 0; hop < maxHops; hop += 1) {
    const raw = ctx.raw() || {};
    const origin = positionOf(raw);
    const remaining = lib.distanceBetween(origin, goal);

    if (remaining <= arriveRadius) {
      stoppedBy = "arrived";
      break;
    }
    // 看得见 / 追着我的僵尸进了 stopDist：立刻收手，身体交回护栏。
    if (stopDist > 0 && dangerOf(raw, stopDist) < stopDist) {
      stoppedBy = "zombie";
      break;
    }

    const leg = legOf(raw, goal, { step: step, run: forcedRun === null ? undefined : forcedRun });
    let moved = 0;
    let via = "none";

    // ① 首选：只给方位。被挡住的永远是「那一格」，不是「那个方向」。
    const head = yield ctx.call("nav_head", { dir: leg.dir, dist: leg.dist, run: leg.run });
    moved = yield* settle(ctx, origin);
    if (moved >= MIN_PROGRESS) {
      via = "head";
      headFails = 0;
    } else {
      headFails += 1;
      lastError = head && head.error ? String(head.error) : "方位没走动";
    }

    // ② 兜底：方位连续失败，才试一次落点。这是全仓唯一允许 nav_goto 的地方。
    if (via === "none" && headFails >= HEAD_STRIKES) {
      headFails = 0;
      yield ctx.emit("按" + dirTextOf(leg.dir) + "走不动，改用落点试一次", "warn");
      const fallback = yield ctx.call("nav_goto", {
        x: leg.waypoint.x,
        y: leg.waypoint.y,
        z: leg.floor,
        run: leg.run,
        allowHop: allowHop,
        allowWindow: allowWindow,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: GOTO_ARRIVAL,
        timeoutMs: GOTO_TIMEOUT_MS
      });
      moved = yield* settle(ctx, origin);
      if (moved >= MIN_PROGRESS) {
        via = "goto";
      } else if (fallback && fallback.error) {
        lastError = String(fallback.error);
      }
    }

    hops += 1;
    walked += moved;
    if (via === "head") headHops += 1;
    else if (via === "goto") gotoHops += 1;
    if (moved < MIN_PROGRESS) blockedHops += 1;

    if (moved >= STALL_PROGRESS) {
      stalls = 0;
      if (hops % 3 === 0) {
        const left = lib.distanceBetween(positionOf(ctx.raw() || {}), goal);
        yield ctx.emit("还剩 " + Math.round(left) + " 格", "act");
      }
    } else {
      stalls += 1;
      if (stalls >= STALL_LIMIT) {
        stoppedBy = "stall";
        break;
      }
    }
  }

  const end = positionOf(ctx.raw() || {});
  const remainingNow = lib.distanceBetween(end, goal);
  return {
    ok: remainingNow <= arriveRadius,
    stoppedBy: stoppedBy,
    hops: hops,
    headHops: headHops,
    gotoHops: gotoHops,
    blockedHops: blockedHops,
    walked: walked,
    lastError: lastError,
    start: start,
    end: end,
    remaining: remainingNow,
    net: lib.distanceBetween(start, end)
  };
}

export const CONSTANTS = {
  LEG_MIN: LEG_MIN,
  LEG_MAX: LEG_MAX,
  MIN_PROGRESS: MIN_PROGRESS,
  STALL_PROGRESS: STALL_PROGRESS,
  SETTLE_ROUNDS: SETTLE_ROUNDS,
  HEAD_STRIKES: HEAD_STRIKES,
  GOTO_ARRIVAL: GOTO_ARRIVAL,
  GOTO_TIMEOUT_MS: GOTO_TIMEOUT_MS,
  LOW_ENDURANCE: LOW_ENDURANCE,
  STALL_LIMIT: STALL_LIMIT
};
