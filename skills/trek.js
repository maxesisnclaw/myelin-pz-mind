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
 * 四、两趟都在 (3255,5700) 这类地方收工报「被墙挡住」，
 *    可同一帧 sectors 显示八个方向里七向 firstWallDist=1 / blockedBy:"solid"，
 *    而 E / S / W 三向 clearDist=20 完全空旷；手动 nav_head 带 allowHop:true 就能跨矮栅栏走出去。
 *    也就是说：那不是墙，是**矮栅栏与院墙围出来的一格**。
 *
 * ── 这一版定死的五件事 ────────────────────────────────────────
 * ① **矮栏与窗不算墙**：每一脚 nav_head 都带 allowHop:true、allowWindow:true，
 *    并关掉 threatGuard / bleedGuard（那两道锁会在手无寸铁、伤口流血时把人钉在原地）；
 *    赤脚磨伤仍然 run:false，只慢走，绝不跑。
 * ② **「被挡」只认真挡**：位移不到本段一半，且回读后仍在原地附近（<2 格）= 真挡；
 *    位移偏少但方向仍朝目标（离目标确实近了）就照常走下一段，**不记障碍**、不换向。
 * ③ **换向改成「贴墙滑行」**：真挡时先试与目标方位垂直的两侧（各 6~10 格），
 *    哪边回读有真位移就往那边滑，滑完再重新朝目标走；连续 8 次真挡才如实收工。
 * ④ **入口信号优先于终点**：每段之后扫 sectors，任一方向出现 doorDist /
 *    windowDist / indoorOutdoorToggleDist 就立刻改把那一扇门 / 那一格当目标。
 * ⑤ **赤脚自检（第 23 代，本次）**：出发前先看 shoesCondition / barefoot。
 *    赤脚（barefoot === true 或 shoesCondition === null）且目标直线距离 > 60 格 →
 *    **整趟拒绝**，ctx.done 里如实报「赤脚，不走这种长途（目标 K 格）」。
 *    现场死因：赤脚赶路五百多格 → 脚磨穿 → 感染 → 无布可包 → 掉血到 0；
 *    穿上 Base.Socks_Heavy 也没用（裸脚字段仍是 true，袜子不填鞋槽）。
 *    60 格以内的赤脚短途仍然走，但只慢走、一段 ≤ 20 格。
 *
 * ── 主循环（每一圈 = 一段 = 一次 nav_head）──────────────────────
 *   ① 读 state.x / state.y，算出「我 → 当前目标」的 8 向罗盘方位；
 *   ② nav_head{dir, dist: 本段格数, run:false, allowHop:true, allowWindow:true,
 *      threatGuard:false, bleedGuard:false}；步长 = min(legTiles, 离目标还剩多少)；
 *   ③ 回读坐标量真实位移，按上面 ② 分档；
 *   ④ 真挡 → 贴墙滑行（上面 ③），再重新朝目标走；
 *   ⑤ 连续 8 次真挡 → 如实 ctx.done「被墙挡住：在 (x,y)，目标 (tx,ty)，还差 N 格」；
 *   ⑥ 每 10 段打一次浮字「离目标还差 N 格（方向 X）」；
 *   ⑦ 真实直线距离 ≤ 4 格 = 到了，报「到了 (x,y)，全程走了 N 格、M 段」。
 *
 * ── 三条硬规矩 ────────────────────────────────────────────────
 * 一、**z 只取 state.z 的真实值**，绝不写死 0。
 * 二、**绝对不许死循环**：`while (legs < maxLegs)` 每圈至少消耗一段（滑行也算段），
 *    段内等待有回合上限，整趟还有 maxMs 时间预算兜底，另外连续 8 次真挡就收手。
 * 三、**时间不靠 Date**：raw 顶层的 tick 是毫秒时间戳，control.frame 是帧号，
 *    两者都取不到就按「每次等待 = 一帧 = 250ms」自己累加。
 */

export const SKILL_META = {
  name: "trek",
  description:
    "Long-haul walk to a far tile, one bearing leg at a time. Every leg is nav_head{dir, dist: legTiles(=20 max), " +
    "run:false, allowHop:true, allowWindow:true, threatGuard:false, bleedGuard:false} towards the 8-way compass bearing " +
    "of the current goal, so low fences and openable windows stop counting as walls while a barefoot limping walker " +
    "still never runs. **Barefoot self-check first**: when state.barefoot === true or state.shoesCondition === null " +
    "and the goal is farther than 60 tiles away, the whole run is refused on the spot and the reason is reported " +
    "as 'barefoot, no long haul like this (goal K tiles)' — walking five hundred tiles barefoot is how the feet wear " +
    "through, get infected and bleed the body to zero, and putting on socks does not help because socks do not fill " +
    "the shoe slot. Barefoot trips within 60 tiles still run, but strictly at run:false in legs of at most 20 tiles. " +
    "The coordinate is read back after each leg: a leg only counts as walked when the real displacement reaches half " +
    "of the leg length; a leg that moved a little but still got closer to the goal simply continues to the next leg " +
    "and records no obstacle; a leg that both fell short and left the walker within 2 tiles of where it started is a " +
    "true block, and a true block first tries the two directions perpendicular to the goal bearing (6-10 tiles each) " +
    "and slides along whichever one really moves, then re-aims. Eight true blocks in a row end the run with an honest " +
    "'wall in the way' report. After every leg the sectors are scanned and any direction with a doorDist / windowDist " +
    "/ indoorOutdoorToggleDist immediately becomes the new goal, because that doorstep is the only real entrance " +
    "signal out here; the entrance coordinates are reported when the run ends. avoidRepeatDir demotes a direction " +
    "after two consecutive blocks. Emits remaining tiles every 10 legs, stops and reports inside 4 tiles of the goal, " +
    "gives up the whole run when a zombie is within 2 m while 2-6 m is only mentioned, always takes z from state.z, " +
    "and is bounded by both maxLegs and a maxMs time budget so it can never loop forever.",
  params: {
    targetX: "target tile x (required)",
    targetY: "target tile y (required)",
    legTiles: "tiles per leg, always clamped to 1..20 (default 12)",
    maxLegs: "hard cap on legs for this run, slide legs included (default 120)",
    maxMs: "hard time budget for this run in milliseconds (default 300000)",
    avoidRepeatDir:
      "demote a direction after it was blocked twice in a row and stop preferring it (default true)"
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

/** 连续这么多次「真挡」，才如实报告「被墙挡住」。 */
const BLOCK_LIMIT = 8;

/** 回读到原地不到 2 格 = 这一脚其实没挪窝（真挡的第二个条件）。 */
const NEAR_ORIGIN = 2;
/** 位移不足一半、但离目标至少近了这么多格，就算「方向仍对」，照常走下一段。 */
const PARTIAL_GAIN = 0.5;

/** 贴墙滑行：与目标方位垂直的两侧各滑这么长（格）。 */
const SLIDE_MIN = 6;
const SLIDE_MAX = 10;
/** 滑行侧回读到这么多真位移，才认「这一边是通的」。 */
const SLIDE_MIN_PROGRESS = 2;
const SLIDE_MOVE_RATIO = 0.3;

/** 同一方向连续被挡这么多次就降权（avoidRepeatDir）。 */
const REPEAT_LIMIT = 2;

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
 * 赤脚长途的红线（第 23 代）：目标比这更远就整趟拒绝。
 * 现场：赤脚走了五百多格把脚走烂、感染、掉血到死；而 60 格以内还有点救。
 */
const BAREFOOT_LONG_TRIP = 60;

/**
 * 换方向的顺序（单位：转几个 45°，正数是顺时针）。
 * 默认：直走 → 偏 45° → 偏 90° → 反偏 45° → 反偏 90° → 掉头 135°。
 */
const TURNS_FREE = [0, 1, 2, -1, -2, 3];
const TURNS_PLUS_BLOCKED = [0, -1, -2, 1, 2, -3];
const TURNS_BOTH_BLOCKED = [0, 3, -3, 1, -1, 2];

/**
 * sectors 里的入口信号：门最值钱，其次是室内外过渡那一格（院子门 / 门槛），
 * 最后才是要翻的可开窗。penalty 把「种类」折算成几格的代价，和距离一起比。
 */
const SIGNAL_KINDS = [
  { key: "door", label: "门", penalty: 0, fields: ["doorDist"] },
  { key: "toggle", label: "进出屋的门槛", penalty: 1.5, fields: ["indoorOutdoorToggleDist"] },
  { key: "window", label: "可翻的窗", penalty: 3, fields: ["windowDist", "windowDest"] }
];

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
 * 现在是不是赤脚（第 23 代）。只认引擎字段，绝不猜：
 *   state.barefoot === true，或 state.shoesCondition === null。
 * **穿袜子不会改变这两个字段** —— 现场实测穿上 Base.Socks_Heavy 之后仍是 true / null，
 * 所以穿上袜子也照样算赤脚，长途一样拒绝。
 * 字段整个缺失（undefined）不算赤脚：缺数据不许凭空把人拦下来。
 */
function barefootNow(raw) {
  const state = (raw || {}).state || {};
  if (state.barefoot === true) return true;
  return state.shoesCondition === null;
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

/** sectors 的扇区数组：raw.sectors 既可能是数组，也可能是带 .sectors 的盒子。 */
function sectorList(raw) {
  const box = (raw || {}).sectors;
  if (Array.isArray(box)) return box;
  if (box && Array.isArray(box.sectors)) return box.sectors;
  return [];
}

/** 扇形统计的圆心（survey 的原点，可能和脚下这一格差一点）；取不到就用脚下。 */
function sectorOrigin(raw) {
  const box = (raw || {}).sectors;
  const origin = box && box.origin ? box.origin : null;
  if (origin) {
    const x = Number(origin.x);
    const y = Number(origin.y);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x: x, y: y };
  }
  return posOf(raw);
}

/**
 * 扫 sectors 找入口：任一方向出现 doorDist / windowDist / indoorOutdoorToggleDist，
 * 就把那一格算成坐标返回 { kind, label, dir, distance, x, y, score }。
 */
function entranceSignal(raw) {
  const entries = sectorList(raw);
  if (entries.length === 0) return null;
  const origin = sectorOrigin(raw);
  let best = null;

  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir === undefined || entry.dir === null ? "" : entry.dir).toUpperCase();
    if (dir === "") continue;
    const unit = lib.unitVector(dir);

    for (const kind of SIGNAL_KINDS) {
      let distance = Infinity;
      for (const field of kind.fields) {
        const value = entry[field];
        if (value === null || value === undefined) continue;
        const number = Number(value);
        if (Number.isFinite(number) && number > 0 && number < distance) distance = number;
      }
      if (!Number.isFinite(distance)) continue;

      const score = distance + kind.penalty;
      if (best !== null && score >= best.score) continue;
      best = {
        score: score,
        kind: kind.key,
        label: kind.label,
        dir: dir,
        distance: distance,
        x: Math.round(origin.x + unit.x * distance),
        y: Math.round(origin.y + unit.y * distance)
      };
    }
  }
  return best;
}

/**
 * 每一段的 nav_head 参数，全仓只在这里拼一次：
 * 矮栅栏能跨（allowHop）、可开的窗能翻（allowWindow），
 * 两道护栏都关掉，但赤脚就是赤脚 —— run 永远是 false，只慢走。
 */
function headParams(dir, dist) {
  return {
    dir: dir,
    dist: dist,
    run: false,
    allowHop: true,
    allowWindow: true,
    bleedGuard: false,
    threatGuard: false
  };
}

/** 「同一方向连续被挡几次」的账本：普通对象，键是 COMPASS 字母。 */
function streakOf(streaks, dir) {
  const value = Number(streaks[dir]);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function bumpStreak(streaks, dir) {
  if (dir === undefined || dir === null || dir === "") return;
  streaks[dir] = streakOf(streaks, dir) + 1;
}

function clearStreak(streaks, dir) {
  if (dir === undefined || dir === null || dir === "") return;
  streaks[dir] = 0;
}

/** 这一类现场该用哪张偏转表。 */
function turnTable(mem) {
  if (mem.plusBlocked === true && mem.minusBlocked === true) return TURNS_BOTH_BLOCKED;
  if (mem.plusBlocked === true) return TURNS_PLUS_BLOCKED;
  return TURNS_FREE;
}

/** 偏转候选：从「被挡几次」对应的那一格开始，把整张表绕一圈排成优先顺序。 */
function turnCandidates(blocks, mem) {
  const order = turnTable(mem);
  const index = Math.min(Math.max(0, Math.round(num(blocks, 0))), order.length - 1);
  const out = [];
  for (let step = 0; step < order.length; step += 1) {
    out.push(order[(index + step) % order.length]);
  }
  return out;
}

/**
 * 这一段该转几个 45°。avoidRepeatDir 打开时，先把「同一方向连续被挡 ≥ 2 次」的候选降权。
 */
function chooseTurn(base, blocks, mem, streaks, avoidRepeat) {
  const candidates = turnCandidates(blocks, mem);
  if (avoidRepeat !== true) return candidates[0];

  for (const turn of candidates) {
    if (streakOf(streaks, lib.compassTurn(base, turn)) < REPEAT_LIMIT) return turn;
  }

  let best = candidates[0];
  let bestStreak = Infinity;
  for (const turn of candidates) {
    const streak = streakOf(streaks, lib.compassTurn(base, turn));
    if (streak < bestStreak) {
      bestStreak = streak;
      best = turn;
    }
  }
  return best;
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
 * 返回 { moved, rounds, aborted }。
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

/**
 * 贴墙滑行：与目标方位垂直的两侧各试一次，谁回读到真位移就往那边滑。
 * 返回 { moved, attempts, dir, readError, aborted }。
 */
function* slideAlong(ctx, base, span, budget, mem, streaks, avoidRepeat) {
  const plus = lib.compassTurn(base, 2);
  const minus = lib.compassTurn(base, -2);
  const sides = [];

  if (mem.plusBlocked === true && mem.minusBlocked !== true) sides.push(minus, plus);
  else if (mem.minusBlocked === true && mem.plusBlocked !== true) sides.push(plus, minus);
  else sides.push(plus, minus);

  if (avoidRepeat === true && sides.length > 1 &&
      streakOf(streaks, sides[1]) < streakOf(streaks, sides[0])) {
    sides.reverse();
  }

  const need = Math.max(SLIDE_MIN_PROGRESS, span * SLIDE_MOVE_RATIO);
  let moved = 0;
  let attempts = 0;
  let used = "";
  let readError = "";

  for (const dir of sides) {
    if (budget.exceeded()) break;

    const before = posOf(ctx.raw() || {});
    const resp = yield ctx.call("nav_head", headParams(dir, span));
    const settled = yield* settleLeg(ctx, before, span, budget);
    attempts += 1;

    if (settled.aborted) {
      return { moved: moved, attempts: attempts, dir: used, readError: readError, aborted: true };
    }

    if (settled.moved >= need) {
      moved += settled.moved;
      used = dir;
      break;
    }

    bumpStreak(streaks, dir);
    if (resp && resp.error) readError = String(resp.error);
  }

  return { moved: moved, attempts: attempts, dir: used, readError: readError, aborted: false };
}

export function* run(params, ctx) {
  const options = params || {};
  // 目标坐标：优先 targetX/targetY，也认 x/y 的老写法。
  const targetX = Number(options.targetX !== undefined ? options.targetX : options.x);
  const targetY = Number(options.targetY !== undefined ? options.targetY : options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标（targetX / targetY），原地不动");
  }

  const originalGoal = { x: targetX, y: targetY };
  const goalText = "(" + Math.round(targetX) + "," + Math.round(targetY) + ")";
  const legTiles = clampInt(options.legTiles, DEFAULT_LEG_TILES, 1, LEG_TILE_CAP);
  const maxLegs = clampInt(options.maxLegs, DEFAULT_MAX_LEGS, 1, 4000);
  const maxMs = positiveOr(options.maxMs, DEFAULT_MAX_MS);
  const avoidRepeat = options.avoidRepeatDir !== false;
  const slideSpan = Math.min(SLIDE_MAX, Math.max(SLIDE_MIN, legTiles));

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = posOf(first);
  const startFloor = floorOf(first, 0);
  const startRemaining = lib.distanceBetween(startPos, originalGoal);
  const startText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";

  // ⑤ 赤脚自检（第 23 代）：赤脚 + 目标大于 60 格 = 整趟拒绝，绝不出发。
  // 现场死因：赤脚走五百多格 → 脚磨穿 → 感染 → 包不上（包里 0 块布）→ 掉血到 0。
  // 穿上 Base.Socks_Heavy 也救不了 —— 袜子占袜子槽，barefoot / shoesCondition 一个字都不变。
  if (barefootNow(first) && startRemaining > BAREFOOT_LONG_TRIP) {
    const goalK = Math.round(startRemaining);
    yield ctx.emit(
      "赤脚，不走这种长途（目标 " + goalK + " 格）—— 先去找鞋",
      "warn"
    );
    return ctx.done(
      "赤脚，不走这种长途（目标 " + goalK + " 格）：现在在 " + startText + "，目标 " + goalText +
        "，离 " + goalK + " 格，超过赤脚一次 " + BAREFOOT_LONG_TRIP +
        " 格的上限；没有鞋就走这么远，脚会磨穿、感染、然后包不上（包里没有布）一路掉血。" +
        "先换上鞋（袜子不算鞋），或者改成 " + BAREFOOT_LONG_TRIP + " 格以内的分段慢走"
    );
  }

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
      " 格，一段 " + legTiles + " 格慢慢走（第 " + startFloor + " 层，矮栏和窗都敢过）",
    "act"
  );

  // 当前目标：默认是终点，看到门窗就换成那一格。
  let goal = { x: originalGoal.x, y: originalGoal.y };
  let goalNowText = goalText;
  let entrance = null;
  let entranceActive = false;

  // 连续真挡计数、累计位移、段数；mem 记「哪一侧是临时障碍」，streaks 记「哪个方向连着被挡几次」。
  let legs = 0;
  let walked = 0;
  let blocks = 0;
  let lastError = "";
  let stopBy = "legs";
  const mem = { plusBlocked: false, minusBlocked: false };
  const streaks = {};

  // 双保险之一：段数上限。每圈至少消耗一段（滑行也算），循环一定收敛。
  while (legs < maxLegs) {
    // 双保险之二：时间预算。
    if (budget.exceeded()) {
      stopBy = "time";
      break;
    }

    const raw = ctx.raw() || {};
    const here = posOf(raw);
    const remaining = lib.distanceBetween(here, goal);

    // 到达判定：真实距离 ≤ 4 格。到了入口也在这里收手。
    if (remaining <= ARRIVE_RADIUS) {
      stopBy = entranceActive ? "entrance" : "arrived";
      break;
    }

    // 僵尸 2 米内放弃整趟；2~6 米只提醒不停。
    const near = nearestZombie(raw);
    if (near < ABORT_DIST) {
      stopBy = "zombie";
      break;
    }
    warned = yield* warnGate(ctx, near, warned);

    // ④ 入口信号优先于终点：sectors 里出现门 / 窗 / 室内外门槛，就改去那一格。
    if (!entranceActive) {
      const signal = entranceSignal(raw);
      if (signal !== null) {
        entrance = signal;
        entranceActive = true;
        goal = { x: signal.x, y: signal.y };
        goalNowText = "(" + signal.x + "," + signal.y + ")";
        yield ctx.emit(
          "发现" + signal.label + "：在 " + goalNowText + "（" + dirText(signal.dir) + "边 " +
            Math.round(signal.distance) + " 格），先不去终点，改去这道门",
          "gain"
        );
        continue;
      }
    }

    // ①② 算方位、发这一段：只给方位不给落点，位移自己量。
    const base = lib.bearingBetween(here, goal);
    const turn = chooseTurn(base, blocks, mem, streaks, avoidRepeat);
    const dir = lib.compassTurn(base, turn);
    const span = Math.max(1, Math.min(legTiles, Math.ceil(remaining)));
    const before = { x: here.x, y: here.y };
    const half = Math.max(0.5, span * 0.5);

    const resp = yield ctx.call("nav_head", headParams(dir, span));
    const settled = yield* settleLeg(ctx, before, span, budget);

    legs += 1;
    walked += settled.moved;

    if (settled.aborted) {
      stopBy = "zombie";
      break;
    }

    const moved = settled.moved;
    const after = posOf(ctx.raw() || {});
    const gain = remaining - lib.distanceBetween(after, goal);
    const parked = moved < NEAR_ORIGIN;

    // ③ 本段位移够一半：这一段走成了。
    if (moved >= half) {
      blocks = 0;
      mem.plusBlocked = false;
      mem.minusBlocked = false;
      clearStreak(streaks, dir);
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ③ 位移偏少、但方向仍对（离目标确实近了）：照常走下一段，不记障碍。
    if (!parked && gain > PARTIAL_GAIN) {
      clearStreak(streaks, dir);
      if (legs % 10 === 0) {
        const left = lib.distanceBetween(posOf(ctx.raw() || {}), goal);
        yield ctx.emit("离目标还差 " + Math.round(left) + " 格（方向" + dirText(dir) + "）", "act");
      }
      continue;
    }

    // ③ 真挡（位移不足一半且仍在原地 2 格内），或者明明挪了几格却离目标更远：记障碍。
    blocks += 1;
    bumpStreak(streaks, dir);
    if (turn > 0) mem.plusBlocked = true;
    else if (turn < 0) mem.minusBlocked = true;
    lastError = resp && resp.error ? String(resp.error) : "";

    if (blocks >= BLOCK_LIMIT) {
      stopBy = "wall";
      break;
    }

    // ③ 贴墙滑行：先往垂直的两侧各走一段，哪边有真位移就往那边滑。
    yield ctx.emit(
      "往" + dirText(dir) + "这一脚被挡（连续第 " + blocks + " 次），贴着墙横着滑一段",
      "warn"
    );
    const slide = yield* slideAlong(ctx, base, slideSpan, budget, mem, streaks, avoidRepeat);
    legs += slide.attempts;
    walked += slide.moved;

    if (slide.aborted) {
      stopBy = "zombie";
      break;
    }
    if (slide.dir !== "") {
      mem.plusBlocked = false;
      mem.minusBlocked = false;
      clearStreak(streaks, slide.dir);
      yield ctx.emit("往" + dirText(slide.dir) + "滑开了 " + lib.roundNumber(slide.moved, 0) +
        " 格，重新朝目标走", "act");
    } else {
      if (slide.readError !== "") lastError = slide.readError;
      yield ctx.emit("两侧都滑不动，下一段换个方向再试", "warn");
    }
  }

  // ── 收尾：一律以回读到的真实坐标说话 ───────────────────────────
  const endRaw = ctx.raw() || {};
  const endPos = posOf(endRaw);
  const endText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const left = lib.distanceBetween(endPos, originalGoal);
  const leftCurrent = lib.distanceBetween(endPos, goal);
  const legsText = legs + " 段";
  const walkedText = lib.roundNumber(walked, 0) + " 格";
  const barefootTag = barefootNow(endRaw) ? "（赤脚慢慢走的）" : "";

  // ④ 到了入口：如实把入口坐标交出去，这是这趟最值钱的产出。
  if (entrance !== null && leftCurrent <= ARRIVE_RADIUS) {
    return ctx.done(
      "找到入口：" + entrance.label + "在 (" + entrance.x + "," + entrance.y + ")，已经走到跟前；" +
        "全程走了 " + walkedText + "、" + legsText + barefootTag
    );
  }

  if (left <= ARRIVE_RADIUS) {
    return ctx.done("到了 " + endText + "，全程走了 " + walkedText + "、" + legsText + barefootTag);
  }

  const entranceNote = entrance !== null
    ? "；路上看见" + entrance.label + "在 (" + entrance.x + "," + entrance.y + ")，离那儿还差 " +
      Math.round(leftCurrent) + " 格"
    : "";

  if (stopBy === "zombie") {
    const nearNow = nearestZombie(endRaw);
    return ctx.done(
      "僵尸贴到 " + metres(nearNow) + " 米，这趟放弃；在 " + endText + "，目标 " + goalNowText +
        "，还差 " + Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" +
        entranceNote
    );
  }

  if (stopBy === "wall") {
    const note = lastError !== "" ? "；最后一次驳回：" + lastError : "";
    return ctx.done(
      "被墙挡住：在 " + endText + "，目标 " + goalNowText + "，还差 " + Math.round(leftCurrent) +
        " 格（连续 " + blocks + " 次真挡）" + note + entranceNote
    );
  }

  if (stopBy === "time") {
    return ctx.done(
      "时间预算用完，先停：在 " + endText + "，目标 " + goalNowText + "，还差 " +
        Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" + entranceNote
    );
  }

  return ctx.done(
    "段数到顶，还没到：在 " + endText + "，目标 " + goalNowText + "，还差 " +
      Math.round(leftCurrent) + " 格（已走 " + walkedText + "、" + legsText + "）" + entranceNote
  );
}

export const CONSTANTS = {
  ARRIVE_RADIUS: ARRIVE_RADIUS,
  DEFAULT_LEG_TILES: DEFAULT_LEG_TILES,
  LEG_TILE_CAP: LEG_TILE_CAP,
  ABORT_DIST: ABORT_DIST,
  WARN_DIST: WARN_DIST,
  BLOCK_LIMIT: BLOCK_LIMIT,
  BAREFOOT_LONG_TRIP: BAREFOOT_LONG_TRIP
};
