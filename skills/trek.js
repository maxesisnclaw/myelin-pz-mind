/**
 * skills/trek.js —— 长途移动：一段一段自己走完，替代「一句话一句 nav_head」。
 *
 * ── 为什么需要它（现场账本）──────────────────────────────────────
 * 一、nav_goto 到大目标（例如 3000 格外的坐标）经常直接回 nav_failed ——
 *    它要的是「目标那一格」本身可站立、可寻路，落点被墙 / 矮栏 / 门槛吃掉就整趟否掉。
 * 二、nav_head 的 dist 大于 20 时常立刻返回却几乎没位移：那是「意图被接受」的回执，
 *    不是「人已经走了」的证明。所以步长必须自己压在 20 格以内，位移必须自己回读。
 * 三、grid_survey 在一个 90×40 格的矩形里试了 8 段、被挡 10 次、两条轴都被墙顶住就收工，
 *    而那里其实是室外开阔地 —— 它被判「走不通」是因为把「一脚没走成」直接当成了「这一侧是墙」。
 *    这里改口径：**一段的实测位移小于这一段格数的一半才算被挡**，
 *    被挡也只是换 45°/90° 再试，连续 6 次推不动才承认前面真有墙。
 *
 * ── 主循环（每一圈 = 一段 = 一次 nav_head）──────────────────────
 *   ① 读 state.x / state.y，算出「我 → 目标」的 8 向罗盘方位；
 *   ② nav_head{dir, dist: 本段格数, run: false} —— 赤脚磨伤只慢走，永不跑；
 *      步长 = min(legTiles, 离目标还剩多少)，绝不越过目标；
 *   ③ 回读坐标，量本段真实位移：
 *        位移 ≥ 本段格数的一半  → 这一段算走成了，连续被挡计数清零，
 *                                  这一侧之前的「临时障碍」记录也一并清掉（它是临时的）；
 *        位移 < 一半              → 判「被挡」，把这一侧记成临时障碍，
 *                                  下一段按 偏转 45° → 90° → -45° → -90° 换方向再试；
 *   ④ 连续 6 次被挡 → 如实 ctx.done「被墙挡住：在 (x,y)，目标 (tx,ty)，还差 N 格」；
 *   ⑤ 每 10 段打一次浮字「离目标还差 N 格（方向 X）」；
 *   ⑥ 真实直线距离 ≤ 4 格 = 到了，报「到了 (x,y)，全程走了 N 格、M 段」。
 *
 * ── 三条硬规矩 ────────────────────────────────────────────────
 * 一、**z 只取 state.z 的真实值**，绝不写死 0。人在哪一层就报哪一层；
 *    写死 0 的老账记过两次（人在 z=1 的楼里，导航被带到地面层，整趟跑在另一栋楼上）。
 * 二、**绝对不许死循环**：`while (legs < maxLegs)` 每圈 leg 必加一，
 *    段内等待有回合上限（按格数配，再封顶），整趟还有 maxMs 时间预算兜底，
 *    另外连续被挡 6 次就收手。任意两条同时坏掉也停得住。
 * 三、**时间不靠 Date**：raw 顶层的 tick 是毫秒时间戳，control.frame 是帧号，
 *    两者都取不到就按「每次等待 = 一帧 = 250ms」自己累加。取「测量值」与「累加值」
 *    的较大者，误差只会让预算更早到，不会让它永远不到。
 *
 * ── 关于 lib 的用法 ───────────────────────────────────────────
 * lib 是扁平命名空间：只用 lib.distanceBetween / lib.bearingBetween / lib.compassTurn /
 * lib.unitVector / lib.roundNumber / lib.asList 这种扁平调用，不碰任何 lib.xxx.* 子命名空间。
 * 本技能**不依赖 lib.travel**：那边修好也不复用，这边只走 nav_head 一条路，
 * 免得两个模块互相拖住。
 */

export const SKILL_META = {
  name: "trek",
  description:
    "Long-haul walk to a far tile, one bearing leg at a time. Each leg is nav_head{dir, dist: legTiles(=20 max), run:false} " +
    "towards the 8-way compass bearing of the target; the coordinate is read back afterwards and the leg only counts as " +
    "walked when the real displacement reaches half of the leg length. A blocked leg records that side as a temporary " +
    "obstacle and the next leg deflects 45°, 90°, -45°, -90°; six blocked legs in a row end the run with an honest " +
    "'wall in the way' report. Emits remaining tiles every 10 legs, stops and reports inside 4 tiles of the target, " +
    "gives up the whole run when a zombie is within 2 m while 2-6 m is only mentioned, always takes z from state.z, " +
    "and is bounded by both maxLegs and a maxMs time budget so it can never loop forever.",
  params: {
    targetX: "target tile x (required)",
    targetY: "target tile y (required)",
    legTiles: "tiles per leg, always clamped to 1..20 (default 12)",
    maxLegs: "hard cap on legs for this run (default 120)",
    maxMs: "hard time budget for this run in milliseconds (default 300000)"
  }
};

/** 方位字母 → 中文，只给浮字和报告用。 */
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

/** 到达判定：真实直线距离进 4 格就算到了。 */
const ARRIVE_RADIUS = 4;

/** 一段的格数：默认 12，硬顶 20（nav_head 收得了的尺度）。 */
const DEFAULT_LEG_TILES = 12;
const LEG_TILE_CAP = 20;

/** 段数与时间双保险。 */
const DEFAULT_MAX_LEGS = 120;
const DEFAULT_MAX_MS = 300000;

/** 僵尸红线（米）：2 米内放弃整趟，2~6 米只提醒一次、照常走。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;

/** 连续这么多次被挡，才如实报告「被墙挡住」。 */
const BLOCK_LIMIT = 6;

/** 段内等待的耐心：每格给 8 回合（4Hz → 2 秒一格，够一个跛脚的人走完），再封顶。 */
const ROUNDS_PER_TILE = 8;
const LEG_ROUNDS_MAX = 160;
/** 刚下发意图的几回合里人还没迈开腿，这段时间不许算「停住了」。 */
const START_GRACE = 6;
/** 连续这么多回合完全没有新位移 = 这一脚已经停了。 */
const STILL_ROUNDS = 8;
/** 位移小于这个值就当没有动的细节噪声。 */
const PROGRESS_EPS = 0.1;
/** 一帧大约多少毫秒（快照 4Hz），只用来在拿不到 tick 时估时间。 */
const FRAME_MS = 250;

/**
 * 换方向的顺序（单位：转几个 45°，正数是顺时针）。
 * 默认：直走 → 偏 45° → 偏 90° → 反偏 45° → 反偏 90° → 掉头 135°。
 * 某一侧被记成临时障碍之后，先试另一侧 —— 这就是「把这一侧记为临时障碍」的用处。
 */
const TURNS_FREE = [0, 1, 2, -1, -2, 3];
const TURNS_PLUS_BLOCKED = [0, -1, -2, 1, 2, -3];
const TURNS_BOTH_BLOCKED = [0, 3, -3, 1, -1, 2];

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function clampInt(value, fallback, low, high) {
  const number = Math.round(num(value, fallback));
  return Math.min(high, Math.max(low, number));
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，只取真实值，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function dirText(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "前";
}

/** 距离写成人话：4.37 → "4.4"；量不到就写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/** 最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/**
 * 这一帧的时间戳（毫秒）。raw 顶层 tick 优先，其次 state.tick，再其次 control.frame × 帧长；
 * 都取不到就返回 NaN，交给累加估算兜底。绝不用 Date。
 */
function stampMs(raw) {
  const root = raw || {};
  const direct = Number(root.tick);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inner = Number((root.state || {}).tick);
  if (Number.isFinite(inner) && inner > 0) return inner;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame >= 0) return frame * FRAME_MS;
  return NaN;
}

/**
 * 时间预算：测量值（tick / frame）与累加估算（每个等待回合算一帧）取较大者。
 * 测量值缺失或者时间戳不跳的时候，累加值顶上；两者都在，只会让预算更早到，不会永远不到。
 */
function makeBudget(ctx, maxMs) {
  const startMs = stampMs(ctx.raw() || {});
  let estimated = 0;

  const elapsed = () => {
    const measured = stampMs(ctx.raw() || {});
    if (Number.isFinite(startMs) && Number.isFinite(measured)) {
      const span = measured - startMs;
      if (Number.isFinite(span) && span > 0) return Math.max(estimated, span);
    }
    return estimated;
  };

  return {
    limit: maxMs,
    spend: (ms) => {
      estimated += Math.max(0, num(ms, FRAME_MS));
    },
    elapsed: elapsed,
    exceeded: () => elapsed() >= maxMs
  };
}

/** 这一段该朝哪个角度（转几个 45°）：被挡几次就按顺序往后挪一位。 */
function turnOf(blocks, mem) {
  let order = TURNS_FREE;
  if (mem.plusBlocked === true && mem.minusBlocked === true) order = TURNS_BOTH_BLOCKED;
  else if (mem.plusBlocked === true) order = TURNS_PLUS_BLOCKED;
  const index = Math.min(Math.max(0, Math.round(num(blocks, 0))), order.length - 1);
  return order[index];
}

/** 僵尸分档：2 米内整趟作废；2~6 米只提醒一次，不抢身体。返回新的「已提醒」状态。 */
function* warnGate(ctx, near, warned) {
  if (!(near < WARN_DIST)) return false;
  if (warned !== true) {
    yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着走", "warn");
  }
  return true;
}

/**
 * 等这一段走完（只打浮字、不碰身体，不会把正在跑的移动顶掉）。
 * 位移达到本段格数的一半就提前收工；连续 STILL_ROUNDS 个回合没有新位移也算停住了；
 * 回合数按格数配上限，另外整趟时间预算到点立即返回。
 * 返回 { moved, rounds, aborted }：aborted 表示这一段里僵尸贴到了 2 米内。
 */
function* settleLeg(ctx, before, want, budget) {
  const half = Math.max(0.5, want * 0.5);
  const cap = Math.min(LEG_ROUNDS_MAX, START_GRACE + Math.ceil(want * ROUNDS_PER_TILE));

  let moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  let quiet = 0;
  let rounds = 0;
  let aborted = false;

  while (rounds < cap) {
    if (moved >= half) break;
    if (budget.exceeded()) break;

    const raw = ctx.raw() || {};
    if (nearestZombie(raw) < ABORT_DIST) {
      aborted = true;
      break;
    }

    const now = lib.distanceBetween(before, posOf(raw));
    if (now > moved + PROGRESS_EPS) {
      moved = now;
      quiet = 0;
    } else if (moved > PROGRESS_EPS || rounds >= START_GRACE) {
      quiet += 1;
    }
    if (quiet >= STILL_ROUNDS) break;

    budget.spend(FRAME_MS);
    rounds += 1;
    yield ctx.emit("", "act");
  }

  moved = lib.distanceBetween(before, posOf(ctx.raw() || {}));
  return { moved: moved, rounds: rounds, aborted: aborted };
}

export function* run(params, ctx) {
  const options = params || {};
  // 目标坐标：优先 targetX/targetY，也认 x/y 的老写法。
  const targetX = Number(options.targetX !== undefined ? options.targetX : options.x);
  const targetY = Number(options.targetY !== undefined ? options.targetY : options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标（targetX / targetY），原地不动");
  }

  const goal = { x: targetX, y: targetY };
  const goalText = "(" + Math.round(targetX) + "," + Math.round(targetY) + ")";
  const legTiles = clampInt(options.legTiles, DEFAULT_LEG_TILES, 1, LEG_TILE_CAP);
  const maxLegs = clampInt(options.maxLegs, DEFAULT_MAX_LEGS, 1, 4000);
  const maxMs = positiveOr(options.maxMs, DEFAULT_MAX_MS);

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = posOf(first);
  const startFloor = floorOf(first, 0);
  const startRemaining = lib.distanceBetween(startPos, goal);
  const startText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";

  if (startRemaining <= ARRIVE_RADIUS) {
    return ctx.done("已经站在 " + startText + "，离目标 " + goalText + " 只剩 " +
      lib.roundNumber(startRemaining, 1) + " 格，不用走");
  }

  const startNear = nearestZombie(first);
  if (startNear < ABORT_DIST) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，这趟先不走；在 " + startText +
      "，离目标 " + goalText + " 还差 " + Math.round(startRemaining) + " 格");
  }

  const budget = makeBudget(ctx, maxMs);
  let warned = startNear < WARN_DIST;

  yield ctx.emit(
    "走长途：从 " + startText + " 去 " + goalText + "，还有 " + Math.round(startRemaining) +
      " 格，一段 " + legTiles + " 格慢慢走（第 " + startFloor + " 层）",
    "act"
  );

  // 连续被挡计数、累计位移、段数；mem 记「哪一侧是临时障碍」。
  let legs = 0;
  let walked = 0;
  let blocks = 0;
  let lastError = "";
  let stopBy = "legs";
  const mem = { plusBlocked: false, minusBlocked: false };

  // 双保险之一：段数上限。每圈 legs 必加一，循环一定收敛。
  while (legs < maxLegs) {
    // 双保险之二：时间预算。
    if (budget.exceeded()) {
      stopBy = "time";
      break;
    }

    const raw = ctx.raw() || {};
    const here = posOf(raw);
    const remaining = lib.distanceBetween(here, goal);

    // ⑤ 到达判定：真实距离 ≤ 4 格。
    if (remaining <= ARRIVE_RADIUS) {
      stopBy = "arrived";
      break;
    }

    // ⑤ 僵尸 2 米内放弃整趟；2~6 米只提醒不停。
    const near = nearestZombie(raw);
    if (near < ABORT_DIST) {
      stopBy = "zombie";
      break;
    }
    warned = yield* warnGate(ctx, near, warned);

    // ①② 算方位、发这一段：只给方位不给落点，位移自己量。
    const turn = turnOf(blocks, mem);
    const base = lib.bearingBetween(here, goal);
    const dir = lib.compassTurn(base, turn);
    const span = Math.max(1, Math.min(legTiles, Math.ceil(remaining)));
    const before = { x: here.x, y: here.y };

    const resp = yield ctx.call("nav_head", { dir: dir, dist: span, run: false });
    const settled = yield* settleLeg(ctx, before, span, budget);

    legs += 1;
    walked += settled.moved;

    if (settled.aborted) {
      stopBy = "zombie";
      break;
    }

    // ③ 本段实际位移够一半：这一段走成了。
    if (settled.moved >= span * 0.5) {
      blocks = 0;
      // 临时障碍是「临时」的：走开了就忘掉，别记恨一整趟。
      mem.plusBlocked = false;
      mem.minusBlocked = false;
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ③ 被挡：记这一侧为临时障碍，下一段按 45° → 90° → -45° → -90° 换方向再试。
    blocks += 1;
    if (turn > 0) mem.plusBlocked = true;
    else if (turn < 0) mem.minusBlocked = true;
    lastError = resp && resp.error ? String(resp.error) : "";

    if (legs % 10 === 0) {
      const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
      yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
    }

    if (blocks >= BLOCK_LIMIT) {
      stopBy = "wall";
      break;
    }

    const nextDir = lib.compassTurn(base, turnOf(blocks, mem));
    yield ctx.emit(
      "往" + dirText(dir) + "这一脚被挡（连续第 " + blocks + " 次），改朝" + dirText(nextDir) + "再试",
      "warn"
    );
  }

  // ── 收尾：一律以回读到的真实坐标说话 ───────────────────────────
  const endRaw = ctx.raw() || {};
  const endPos = posOf(endRaw);
  const endText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const left = lib.distanceBetween(endPos, goal);
  const legsText = legs + " 段";
  const walkedText = lib.roundNumber(walked, 0) + " 格";

  if (left <= ARRIVE_RADIUS) {
    return ctx.done("到了 " + endText + "，全程走了 " + walkedText + "、" + legsText);
  }

  if (stopBy === "zombie") {
    const nearNow = nearestZombie(endRaw);
    return ctx.done(
      "僵尸贴到 " + metres(nearNow) + " 米，这趟放弃；在 " + endText + "，目标 " + goalText +
        "，还差 " + Math.round(left) + " 格（已走 " + walkedText + "、" + legsText + "）"
    );
  }

  if (stopBy === "wall") {
    const note = lastError !== "" ? "；最后一次驳回：" + lastError : "";
    return ctx.done(
      "被墙挡住：在 " + endText + "，目标 " + goalText + "，还差 " + Math.round(left) + " 格" +
        note
    );
  }

  if (stopBy === "time") {
    return ctx.done(
      "时间预算用完，先停：在 " + endText + "，目标 " + goalText + "，还差 " + Math.round(left) +
        " 格（已走 " + walkedText + "、" + legsText + "）"
    );
  }

  return ctx.done(
    "段数到顶，还没到：在 " + endText + "，目标 " + goalText + "，还差 " + Math.round(left) +
      " 格（已走 " + walkedText + "、" + legsText + "）"
  );
}
