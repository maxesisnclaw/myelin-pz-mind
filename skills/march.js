/**
 * Coroutine skill: march to a far target in short segments.
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 * 现场：角色在城外约 60 格处要回城区，耐力只剩 0.15，只能慢走。
 * 一次 nav_goto 报一个 60 格外的远点，桥几乎必然回 nav_failed ——
 * 不是路不存在，而是「落点那一格」被墙或矮栏吃掉（sectors 里 NE/E/SE 的
 * clearDist 只有 4、blockedBy=low_fence），导航算不出终点格就把整趟否掉。
 * 而 nav_head 只给方位、不挑落点，同一段路一直能走。
 *
 * 所以远距离移动要拆开：
 *   1) 每段 8~12 格（耐力越低段越短），先把「一步」缩小到导航敢接的尺度；
 *   2) 每段先 nav_goto 一个近落点；这一步失败（或同一个落点已经试过两次）就退化成
 *      nav_head 朝目标方位走一段 —— 绝不原地重试同一个点；
 *   3) 连续两次落点走不通就先只用方位走几段（GOTO_COOLDOWN），
 *      别把整趟路都花在撞同一堵墙上；
 *   4) 看得见的僵尸进了 8 米立刻收手，把身体交回护栏 ——
 *      远距离行军时反射层的判断永远比这里快；
 *   5) 到了目标 3 格内就报到达。
 *
 * 每一步失败都只是「这一步没走成」，不是整趟作废：报告里如实写走了多远、
 * 卡在哪、是不是被僵尸叫停。
 *
 * ── 三条踩过的坑，写在这里免得再踩 ─────────────────────────────
 * 一、位移一律回读确认，不信「桥说 ok」。桥可能只回执「意图被接受」，
 *    所以量到没挪动时先让几帧（lib.waitUntil 只打浮字、不碰身体），再量一次。
 *    只有回读到的位移才算数。
 * 二、判失败用 lib.flee 的口径：认 fail/block/unreach/stuck/no_path/timeout/interrupt，
 *    见到 arriv/reach/ok/done 一律当成功。nav_arrived 里也含 "nav"，
 *    老代码拿它当撞墙，这个坑 lib/flee 里已经记过一笔，这里不再重犯。
 * 三、威胁距离用 lib.flee.nearestOf（真实威胁：追我 / 够得到 / 同屋），
 *    再补一条「看得见且很近」—— 直线距离隔着墙就把人叫停，是 lib/threats
 *    修过的老坑；visible 是引擎的视线，不是几何距离。
 */

export const SKILL_META = {
  name: "march",
  description:
    "Walk to a far target tile in short 8-12 tile hops; when a landing tile is blocked, fall back to a bearing-only head step instead of retrying the same point.",
  params: {
    x: "target tile x",
    y: "target tile y",
    stopDist: "hand the body back when a zombie we can see is closer than this, in metres (default 8)",
    arriveRadius: "report arrival within this many tiles of the target (default 3)",
    step: "preferred tiles per hop, always clamped to 8..12 (default 10)",
    maxHops: "hard cap on hops for this run (default 60)"
  }
};

/** 每段的格数下限/上限：8 格是导航还敢接的尺度，12 格是一段能换来的最大便宜。 */
const MIN_STEP = 8;
const MAX_STEP = 12;
const DEFAULT_STEP = 10;
/** 退化成一脚方位走多远。 */
const HEAD_DIST = 8;
/** nav_goto 的落点容差与租约。 */
const GOTO_ARRIVAL = 2;
const GOTO_TIMEOUT_MS = 20000;
/** 耐力低于这个值就别跑：跑起来只会把最后一点体力烧光，还换不来速度。 */
const LOW_ENDURANCE = 0.3;
/** 回读位移低于这个值就当「没走成」，别把桥的 accepted 当成走到了。 */
const MIN_PROGRESS = 0.5;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 3;
/** 同一个落点最多试几次（含第一次）。 */
const MAX_POINT_TRIES = 2;
/** 连续这么多段落点都走不通，就先切纯方位模式。 */
const GOTO_STRIKES = 2;
/** 纯方位模式至少保持这么多段，再回头试落点。 */
const GOTO_COOLDOWN = 3;
/** 连续这么多段几乎没挪动，就认「推不动了」，别在原地耗到天亮。 */
const STALL_LIMIT = 3;
/** 一段走不到 1 格，不算前进（对停滞判据而言）。 */
const STALL_PROGRESS = 1;

const DEFAULT_STOP_DIST = 8;
const DEFAULT_ARRIVE = 3;
const MAX_HOPS = 60;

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

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

/** 一位小数，给报告用；取不到值就写 0，绝不拼出 NaN。 */
function tenths(value) {
  return lib.roundNumber(numberOr(value, 0), 1);
}

/** 米数写成人话：4.37 → "4.4"。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: numberOr(state.x, 0), y: numberOr(state.y, 0) };
}

/** 真实楼层：脚下这一层，绝不写死 0（sweep_area 修过的坑）。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(fallback) ? fallback : 0;
}

/** 方位字母 → 中文；优先 lib.flee 的唯一一份。 */
function dirText(dir) {
  const shared = lib.flee;
  if (shared && typeof shared.dirText === "function") return shared.dirText(dir);
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/**
 * 真实威胁里最近的距离（米）。优先 lib.flee.nearestOf（唯一一份判据）；
 * 取不到时用同口径的本地副本 —— 只认 targetsPlayer / meleeReachable / 同屋同间，
 * 隔墙的直线距离不算。
 */
function threatDistance(raw) {
  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const sharedDistance = Number(shared.nearestOf(raw));
    if (!Number.isNaN(sharedDistance)) return sharedDistance;
  }
  let best = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/**
 * 行军时该不该停下来的距离。
 * 在真实威胁之外再补一条：**看得见**（引擎视线，不是几何距离）、站着、又进了 stopDist 的，
 * 也算。看不见的近处僵尸是墙那边或窗外的，把那种算进来就会在空地上莫名停住。
 */
function dangerDistance(raw, range) {
  const limit = Number.isFinite(Number(range)) ? Number(range) : Infinity;
  let best = threatDistance(raw);
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    if (zombie.knockedDown === true) continue;
    if (zombie.visible !== true) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance > limit) continue;
    if (distance < best) best = distance;
  }
  return best;
}

/**
 * 回读位移。桥可能只回执「意图被接受」，所以量到没动时先让几帧再量一次
 * —— lib.waitUntil 只打浮字、不碰身体，不会顶掉正在跑的移动。
 */
function* settle(ctx, before) {
  let moved = lib.distanceBetween(before, posOf(ctx.raw()));
  if (moved >= MIN_PROGRESS) return moved;
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(
      ctx,
      () => lib.distanceBetween(before, posOf(ctx.raw())) >= MIN_PROGRESS,
      SETTLE_ROUNDS
    );
    return lib.distanceBetween(before, posOf(ctx.raw()));
  }
  // lib 没加载好也至少让出几帧，别在同一个回合里空转。
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    yield ctx.emit("", "act");
  }
  moved = lib.distanceBetween(before, posOf(ctx.raw()));
  return moved;
}

/** 上一次意图被松手时的理由，收尾报告里如实带上。 */
function releaseReason(raw) {
  const release = ((raw || {}).control || {}).lastRelease || {};
  return String(release.reason || "");
}

export function* run(params, ctx) {
  const options = params || {};
  const targetX = Number(options.x);
  const targetY = Number(options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标，原地不动");
  }
  const target = { x: targetX, y: targetY };
  const stopDist = positiveOr(options.stopDist, DEFAULT_STOP_DIST);
  const arriveRadius = positiveOr(options.arriveRadius, DEFAULT_ARRIVE);
  const preferred = lib.clamp(numberOr(options.step, DEFAULT_STEP), MIN_STEP, MAX_STEP);
  const hopCap = Math.max(4, Math.round(numberOr(options.maxHops, MAX_HOPS)));

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = posOf(first);
  const startFloor = floorOf(first, 0);
  const startRemaining = lib.distanceBetween(startPos, target);

  if (startRemaining <= arriveRadius) {
    return ctx.done("已经站在目标 " + arriveRadius + " 格内，不用走");
  }

  const startDanger = dangerDistance(first, stopDist);
  if (startDanger < stopDist) {
    return ctx.done("出发前 " + metres(startDanger) + " 米就有僵尸，这趟先不走");
  }

  yield ctx.emit(
    "出发去 (" + Math.round(targetX) + "," + Math.round(targetY) + ")，还有 " +
      Math.round(startRemaining) + " 格，一段一段走",
    "act"
  );

  /** 落点 → 已经试过几次。绝不原地重试同一点超过 MAX_POINT_TRIES 次。 */
  const attempts = {};
  let hops = 0;
  let gotoHops = 0;
  let headHops = 0;
  let blockedHops = 0;
  let walked = 0;
  let stalled = 0;
  let gotoStrikes = 0;
  let gotoCooldown = 0;
  let lastError = "";
  let stoppedBy = "hops";

  for (let hop = 0; hop < hopCap; hop += 1) {
    const raw = ctx.raw() || {};
    const cursor = posOf(raw);
    const floor = floorOf(raw, startFloor);
    const remaining = lib.distanceBetween(cursor, target);

    if (remaining <= arriveRadius) {
      stoppedBy = "arrived";
      break;
    }

    // 僵尸叫停：立刻收手，身体交回护栏。
    const danger = dangerDistance(raw, stopDist);
    if (danger < stopDist) {
      stoppedBy = "zombie";
      break;
    }

    // 这一段走多远：耐力越低段越短；耐力 < 0.3 只慢走。
    const enduranceRaw = Number((raw.state || {}).endurance);
    const stamina = Number.isFinite(enduranceRaw) ? lib.clamp(enduranceRaw, 0, 1) : 1;
    const run = !(Number.isFinite(enduranceRaw) && enduranceRaw < LOW_ENDURANCE);
    const step = Math.round(lib.clamp(MIN_STEP + (preferred - MIN_STEP) * stamina, MIN_STEP, MAX_STEP));

    const dir = lib.bearingBetween(cursor, target);
    const unit = lib.unitVector(dir);
    const reach = Math.min(step, Math.max(remaining, 1));
    const waypoint = {
      x: Math.round(cursor.x + unit.x * reach),
      y: Math.round(cursor.y + unit.y * reach)
    };
    // 落点被四舍五入吃回脚下这一格时，至少往前迈一格，别下个「原地」的令。
    if (waypoint.x === Math.round(cursor.x) && waypoint.y === Math.round(cursor.y)) {
      waypoint.x = Math.round(cursor.x + unit.x);
      waypoint.y = Math.round(cursor.y + unit.y);
    }

    const key = waypoint.x + "," + waypoint.y;
    const tries = numberOr(attempts[key], 0);
    const before = cursor;
    let advanced = 0;
    let gotoFailed = false;

    // ① 先按落点走。导航护栏关掉：2.8 格内有站着僵尸就不许起步的那道锁，
    //    在长距离行军里只会把人钉在原地（lib/flee 记过这条血债）。
    if (tries < MAX_POINT_TRIES && gotoCooldown <= 0) {
      attempts[key] = tries + 1;
      const result = yield ctx.call("nav_goto", {
        x: waypoint.x,
        y: waypoint.y,
        z: floor,
        run: run,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: GOTO_ARRIVAL,
        timeoutMs: GOTO_TIMEOUT_MS
      });
      advanced = yield* settle(ctx, before);
      if (!result || result.ok !== true) {
        gotoFailed = true;
        lastError = result && result.error ? String(result.error) : "桥没接这一脚";
      } else if (advanced < MIN_PROGRESS) {
        gotoFailed = true;
        lastError = "落点没走到";
      }
      if (gotoFailed) {
        advanced = 0;
        gotoStrikes += 1;
        if (gotoStrikes >= GOTO_STRIKES) {
          gotoCooldown = GOTO_COOLDOWN;
          gotoStrikes = 0;
        }
      } else {
        gotoHops += 1;
        gotoStrikes = 0;
        gotoCooldown = 0;
      }
    } else if (gotoCooldown > 0) {
      gotoCooldown -= 1;
    }

    // ② 落点走不通（或这一段本来就在方位模式）：按方位走一段。
    //    方位不挑落点，被墙挡住的永远是「那一格」，不是「那个方向」。
    if (advanced < MIN_PROGRESS) {
      const headDist = Math.max(1, Math.min(HEAD_DIST, Math.ceil(remaining)));
      const head = yield ctx.call("nav_head", { dir: dir, dist: headDist });
      advanced = yield* settle(ctx, before);
      if (head && head.ok === true && advanced >= MIN_PROGRESS) {
        headHops += 1;
        if (headHops === 1 || headHops % 3 === 0) {
          yield ctx.emit("这一格到不了，改按" + dirText(dir) + "走一段", "warn");
        }
      } else {
        if (!lastError) {
          lastError = head && head.error ? String(head.error) : "方位也走不动";
        }
        const reason = releaseReason(ctx.raw());
        if (reason !== "" && lib.flee && typeof lib.flee.isFailureReason === "function"
          && lib.flee.isFailureReason(reason)) {
          lastError = reason;
        }
      }
    }

    hops += 1;
    walked += advanced;
    if (advanced < MIN_PROGRESS) blockedHops += 1;

    // 停滞判据：连着几段几乎没挪动，就是推不动了，别拿同一段路耗光整趟。
    if (advanced >= STALL_PROGRESS) {
      stalled = 0;
      if (hops % 3 === 0) {
        yield ctx.emit("还剩 " + Math.round(lib.distanceBetween(posOf(ctx.raw()), target)) + " 格", "act");
      }
    } else {
      stalled += 1;
      if (stalled >= STALL_LIMIT) {
        stoppedBy = "stall";
        break;
      }
    }
  }

  const endRaw = ctx.raw() || {};
  const endPos = posOf(endRaw);
  const remainingNow = lib.distanceBetween(endPos, target);
  const net = lib.distanceBetween(startPos, endPos);
  const fromText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";
  const toText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const legs = hops + " 段（落点 " + gotoHops + " 段、方位 " + headHops + " 段）";
  const walkedText = "从 " + fromText + " 走到 " + toText + "，直线 " + tenths(net) +
    " 格、累计 " + tenths(walked) + " 格，共 " + legs;
  const blockedNote = blockedHops > 0 ? "，" + blockedHops + " 段被挡" : "";

  if (remainingNow <= arriveRadius) {
    return ctx.done("到目标了：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote);
  }

  if (stoppedBy === "zombie") {
    const dangerNow = dangerDistance(endRaw, stopDist);
    return ctx.done(
      "被僵尸叫停（" + metres(dangerNow) + " 米）：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格，身体交回护栏"
    );
  }

  if (stoppedBy === "stall") {
    const note = lastError !== "" ? "（" + lastError + "）" : "";
    return ctx.done(
      "推不动了，卡在 " + toText + note + "：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格" + blockedNote
    );
  }

  return ctx.done(
    "段数用完，还没到：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote
  );
}
