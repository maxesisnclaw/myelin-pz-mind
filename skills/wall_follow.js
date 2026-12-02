/**
 * skills/wall_follow.js —— 真正贴着墙找门的协程。
 *
 * ── 为什么要这么走 ───────────────────────────────────────────────
 * 现场实测反复确认了两件事：
 *   一、doors 快照只在贴身 5 格内才列出门。沿着一条线走 300 多格，doors 恒为 0，
 *       不是那一带没门，是**从没从门的正前方路过**——采样缝隙把整片区域的门全漏掉了。
 *   二、sectors 每帧都给八个方向的 firstWallDist / blockedBy / lowFenceDist /
 *       doorDist / windowDist / indoorOutdoorToggleDist。这是唯一能定位「墙在哪」的信号，
 *       而 indoorOutdoorToggleDist（走到那一格会从室外变室内）是唯一能在 20 格外
 *       就看见入口的信号。
 * 结论：找门不能靠「往空旷处走」，得靠**贴着墙走**——门一定在墙上。
 *
 * ── 这一趟的规矩 ─────────────────────────────────────────────────
 * 一、先贴墙：在八向里挑 firstWallDist 最小、blockedBy 为 solid 的那一面，
 *     nav_head 朝它走 max(1, firstWallDist - 2) 格（allowHop / allowWindow 开，
 *     threatGuard / bleedGuard 关，run 恒为 false —— 赤脚磨伤时跑起来只会把脚磨得更烂）。
 * 二、再沿墙：进入贴墙循环，每挪 2~3 格（stepTiles，默认 3）就回读 raw。
 *     只要 doors 快照非空，或任一方向 doorDist / windowDist / indoorOutdoorToggleDist 非 null，
 *     就立刻停下处理入口，优先 indoorOutdoorToggleDist，其次门 / 窗。进门后一律回读
 *     state.isOutside（或 roomName / buildingId）验收 —— 桥回 ok 只代表意图被接受。
 * 三、墙的走向用什么判断：把墙放在哪一侧由 side 决定（left / right，默认 right）。
 *     朝向 H、墙在侧向 L = turn(H, side 那侧 ±90°)。
 *       · L 这一向仍然 blockedBy=solid、且 firstWallDist 不远 → 墙还在，继续沿 H 走；
 *       · H 正前方 2 格内就是 solid → 撞墙，向**背离墙**的那一侧拐 90°（右墙在右、撞墙向左）；
 *       · L 这一向已经看不到 solid（或远过 4 格）→ 墙往那一侧拐走了，向**墙那一侧**拐 90°。
 *     两条规则就是墙面跟随的「拐弯」：拐完之后墙永远还在同一肩。
 *     侧向远了（> 2 格）就先横着贴回去一点，保证接触不断。
 *     这一肩彻底走不动（连着两脚零位移）时，把墙换到另一肩 —— 那是掉头 180°，
 *     因为墙的绝对方位没变，只有我换了朝向。
 * 四、z 一律取 state.z 的真实值，每次导航前重读：写死 0 的老账记过两次。
 * 五、僵尸 2 格内放弃整趟；2~6 格只打一行提醒，不停。
 * 六、maxTiles（默认 120 格）/ maxSteps（默认 100 次下达）/ maxMs 三重上限，
 *     到顶就如实收工：「沿墙走了 N 格没找到门，起止坐标 (x1,y1)->(x2,y2)，共见到 K 个门窗信号」。
 * 七、每 10 次下达 emit 一次当前坐标与「这一面墙看到几个门窗信号」。
 *
 * ── 几条踩过的坑 ─────────────────────────────────────────────────
 * · lib 是扁平命名空间：只能是 lib.distanceBetween / lib.asList / lib.waitUntil /
 *   lib.pickEntries 这种扁平调用，写成 lib.geo.* / lib.travel.* 会直接失效。
 *   为了彻底不依赖聚簇形态，罗盘算术、距离、单位向量在本文件里各自留了一份本地实现。
 * · nav_head 只收方位不收落点，被挡住的永远是「那一格」而不是「那个方向」：
 *   一次走不动就补一脚 nav_goto 落点，两脚都不动才认定这一脚没走成。
 * · 单次 nav_head 不超过 CHUNK(6) 格；撞不动就拐，绝不在同一个点上死磕。
 * · 等待一律 lib.waitUntil（只打浮字、不碰身体），不会把正在跑的动作顶掉。
 */

export const SKILL_META = {
  name: "wall_follow",
  description:
    "Hug a real wall and hunt for a door on it. The run first picks the nearest solid wall out of the eight " +
    "sectors (smallest firstWallDist with blockedBy=solid) and walks to within two tiles of it, then follows " +
    "that wall keeping it on one shoulder (side, default right): while the lateral sector still reports a solid " +
    "wall it keeps walking, when the tile ahead is solid it turns ninety degrees away from the wall (corner), " +
    "and when the wall vanishes on its side it turns ninety degrees toward it (corner the other way) — so the " +
    "wall always stays on the same shoulder, and it steps back in whenever the lateral gap grows past two " +
    "tiles. Every two to three tiles it re-reads the raw frame and stops the moment the doors snapshot is " +
    "non-empty or any sector reports doorDist / windowDist / indoorOutdoorToggleDist: the indoor/outdoor " +
    "toggle comes first (walk to one tile short, then land on the tile and confirm state.isOutside actually " +
    "flipped), doors and windows second (within two tiles, using doors rows that are neither barricaded nor " +
    "locked-without-a-key, nav_approach then open or climb, then walk in). Never runs (bare feet), always " +
    "reads real state.z, abandons the trip if a zombie is within 2 m and just warns between 2 and 6 m. " +
    "Three hard caps — maxTiles, maxSteps, maxMs — and an honest report: tiles walked, start and end " +
    "coordinates, and how many door/window signals were seen.",
  params: {
    maxTiles: "tiles to walk along walls before giving up (default 120)",
    maxSteps: "syscalls allowed before giving up (default 100)",
    side: "which shoulder keeps the wall: 'left' or 'right' (default right)",
    maxMs: "hard time budget for the whole run, in milliseconds (default 600000)",
    stepTiles: "tiles per hop before re-reading the sectors scan, 1-6 (default 3)",
    abortDist: "abandon the whole run if a zombie is closer than this, in metres (default 2)",
    warnDist: "mention a nearby zombie once when it is closer than this, without stopping (default 6)"
  }
};

/* ── 尺度与阈值 ─────────────────────────────────────────────────── */

const DEFAULT_MAX_TILES = 120;
const DEFAULT_MAX_STEPS = 100;
const DEFAULT_MAX_MS = 600000;
const DEFAULT_STEP_TILES = 3;

/** 僵尸红线与提醒线（米）。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;

/** 单次 nav_head 最多几格：再长桥会立刻回 arrived 却几乎没位移。 */
const CHUNK = 6;
/** 位移低于这个值就当这一脚没走成。 */
const MIN_MOVED = 0.6;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 12;
/** 导航租约。 */
const GOTO_MS = 14000;
const ENTER_MS = 12000;
const ENTER_ROUNDS = 8;

/** 正前方 2 格内就是 solid → 算撞墙，拐弯。 */
const FRONT_BLOCK = 2;
/** 侧向墙超过 4 格 → 算墙在这一侧丢了。 */
const LATERAL_FAR = 4;
/** 贴墙要维持的距离：远过它就先横着贴回去。 */
const HUG_KEEP = 2;
/** 一次最多横着贴几格。 */
const HUG_MAX = 6;
/** 连续拐这么多次还没前进 → 认定在原地打转，换一面墙重来。 */
const TURN_LIMIT = 4;
/** 连续两脚走不动 → 这肩堵死，把墙换到另一肩（只许换两次）。 */
const BUMP_LIMIT = 2;
const SIDE_FLIP_LIMIT = 2;
/** 掉头：罗盘上 180°。 */
const ABOUT_FACE = 4;
/** 每 10 次下达报一次位置。 */
const NOTICE_STEPS = 10;
/** 朝 sectors 报的门窗走到几格内，再用 doors 快照找它。 */
const DOOR_REACH = 2;
/** 同一个入口信号最多试几次。 */
const SIGNAL_TRIES = 2;
/** 主循环的硬保险：正常情况下三重上限会先到。 */
const LOOP_GUARD = 400;

/* ── 罗盘（本地实现，不依赖 lib 的聚簇形态）───────────────────── */

const COMPASS = ["E", "SE", "S", "SW", "W", "NW", "N", "NE"];

const UNIT = {
  E: { x: 1, y: 0 },
  SE: { x: Math.SQRT1_2, y: Math.SQRT1_2 },
  S: { x: 0, y: 1 },
  SW: { x: -Math.SQRT1_2, y: Math.SQRT1_2 },
  W: { x: -1, y: 0 },
  NW: { x: -Math.SQRT1_2, y: -Math.SQRT1_2 },
  N: { x: 0, y: -1 },
  NE: { x: Math.SQRT1_2, y: -Math.SQRT1_2 }
};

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

function compassIndex(dir) {
  const index = COMPASS.indexOf(String(dir === undefined || dir === null ? "" : dir).toUpperCase());
  return index < 0 ? 0 : index;
}

function compassAt(index) {
  const value = Number(index);
  const safe = Number.isFinite(value) ? Math.round(value) : 0;
  return COMPASS[((safe % 8) + 8) % 8];
}

/** 从某个方位转 steps 个 45°（正数顺时针）。 */
function turn(dir, steps) {
  return compassAt(compassIndex(dir) + (Number(steps) || 0));
}

function unitOf(dir) {
  return UNIT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || UNIT.N;
}

function bearingOf(from, to) {
  const deltaX = num(to && to.x, 0) - num(from && from.x, 0);
  const deltaY = num(to && to.y, 0) - num(from && from.y, 0);
  return compassAt(Math.round(Math.atan2(deltaY, deltaX) / (Math.PI / 4)));
}

function dirText(dir) {
  return DIR_TEXT[String(dir === undefined || dir === null ? "" : dir).toUpperCase()] || "那一侧";
}

/* ── 小工具 ─────────────────────────────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 只认真的是个数字的字段：Number(null) === 0 的老债不许再犯。 */
function positiveOrNull(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  if (value <= 0) return null;
  return value;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function distanceBetween(origin, target) {
  const from = origin || { x: 0, y: 0 };
  const to = target || { x: 0, y: 0 };
  return Math.hypot(num(to.x, 0) - num(from.x, 0), num(to.y, 0) - num(from.y, 0));
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
}

function metres(distance) {
  if (!Number.isFinite(distance)) return "很近";
  return (Math.round(distance * 10) / 10).toFixed(1);
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  if (state.buildingDefId !== undefined && state.buildingDefId !== null) return true;
  return Boolean(state.roomName);
}

/** 最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 这一行是门还是窗；认不出来返回空串。 */
function rowKind(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** doors 快照里这一扇门 / 窗的当前状态；找不到返回 null。 */
function doorRow(raw, objectKey) {
  for (const row of listOf(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

function updateBox(box, pos) {
  const x = Math.round(num(pos && pos.x, NaN));
  const y = Math.round(num(pos && pos.y, NaN));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return box;
  if (x < box.minX) box.minX = x;
  if (x > box.maxX) box.maxX = x;
  if (y < box.minY) box.minY = y;
  if (y > box.maxY) box.maxY = y;
  return box;
}

/* ── sectors：这一趟唯一的向导 ─────────────────────────────────── */

function entriesOf(raw) {
  return listOf(((raw || {}).sectors || {}).sectors);
}

/** 一个方位的四个关键距离与通断。缺字段一律给 null / 空串，绝不让 null 变成 0。 */
function probe(entries, dir) {
  const target = String(dir === undefined || dir === null ? "" : dir).toUpperCase();
  for (const entry of entries) {
    if (!entry) continue;
    if (String(entry.dir || "").toUpperCase() !== target) continue;
    const clear = Number(entry.clearDist);
    return {
      dir: target,
      clear: Number.isFinite(clear) ? clear : null,
      blockedBy: String(entry.blockedBy || "").toLowerCase(),
      solid: String(entry.blockedBy || "").toLowerCase() === "solid",
      firstWall: positiveOrNull(entry.firstWallDist),
      lowFence: positiveOrNull(entry.lowFenceDist),
      door: positiveOrNull(entry.doorDist),
      window: positiveOrNull(entry.windowDist),
      toggle: positiveOrNull(entry.indoorOutdoorToggleDist)
    };
  }
  return {
    dir: target,
    clear: null,
    blockedBy: "",
    solid: false,
    firstWall: null,
    lowFence: null,
    door: null,
    window: null,
    toggle: null
  };
}

/**
 * 八向扫描摊平成「入口信号」列表。
 * 只有真的是个数字（非 null）的字段才算信号：null 表示 20 格内没有。
 */
function scanEntrances(raw) {
  const out = [];
  for (const entry of entriesOf(raw)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;
    const toggle = positiveOrNull(entry.indoorOutdoorToggleDist);
    if (toggle !== null) out.push({ dir: dir, dist: toggle, kind: "toggle" });
    const door = positiveOrNull(entry.doorDist);
    if (door !== null) out.push({ dir: dir, dist: door, kind: "door" });
    const window = positiveOrNull(entry.windowDist);
    if (window !== null) out.push({ dir: dir, dist: window, kind: "window" });
  }
  return out;
}

function signalKey(one) {
  const tag = one.kind === "toggle" ? "T" : one.kind === "window" ? "W" : "D";
  return tag + ":" + one.dir + "@" + Math.round(one.dist);
}

/**
 * 一、先选一面「最近的实体墙」：firstWallDist 最小、blockedBy 为 solid 的那一向。
 * 一面 solid 都没有时退一步看矮栏（lowFenceDist），当边界用 —— 总比原地不动强。
 */
function chooseWall(raw) {
  const entries = entriesOf(raw);
  let best = null;
  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;
    if (String(entry.blockedBy || "").toLowerCase() !== "solid") continue;
    const dist = positiveOrNull(entry.firstWallDist);
    if (dist === null) continue;
    if (best === null || dist < best.dist) best = { dir: dir, dist: dist, solid: true };
  }
  if (best !== null) return best;

  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;
    const dist = positiveOrNull(entry.lowFenceDist);
    if (dist === null) continue;
    if (best === null || dist < best.dist) best = { dir: dir, dist: dist, solid: false };
  }
  return best;
}

/* ── 三条护栏：时间、威胁、上限 ─────────────────────────────────── */

function timeUp(cfg, raw) {
  if (cfg.startTick === null) return false;
  const tick = Number((raw || {}).tick);
  if (!Number.isFinite(tick) || tick <= 0) return false;
  return tick - cfg.startTick >= cfg.maxMs;
}

function capped(cfg, raw) {
  if (cfg.steps >= cfg.maxSteps) {
    cfg.stepCap = true;
    return true;
  }
  if (cfg.walked >= cfg.maxTiles) {
    cfg.tileCap = true;
    return true;
  }
  if (timeUp(cfg, raw)) {
    cfg.timedOut = true;
    return true;
  }
  return false;
}

/**
 * 每回合先看威胁：2 格内整趟作废；2~6 格只提醒一次、照常走。
 */
function* threatGate(ctx, cfg) {
  const near = nearestZombie(ctx.raw() || {});
  if (near < cfg.abortDist) {
    cfg.aborted = true;
    if (!(cfg.abortDistance <= near)) cfg.abortDistance = near;
    return { abort: true, distance: near };
  }
  if (near < cfg.warnDist) {
    if (cfg.warned !== true) {
      cfg.warned = true;
      yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着贴墙找门", "warn");
    }
  } else {
    cfg.warned = false;
  }
  return { abort: false, distance: near };
}

/* ── 走一小脚：nav_head 只给方位，没走动补一脚落点 ───────────────── */

function* settle(ctx, before, rounds) {
  const measured = () => distanceBetween(before, posOf(ctx.raw() || {}));
  if (measured() >= MIN_MOVED) return measured();

  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(ctx, () => measured() >= MIN_MOVED, rounds);
    return measured();
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return measured();
}

/** 记一步：坐标框与楼层跟着刷新。 */
function noteMove(cfg, ctx) {
  const raw = ctx.raw() || {};
  const now = posOf(raw);
  cfg.floor = floorOf(raw, cfg.floor);
  updateBox(cfg.box, now);
  return now;
}

/** 落地报一次位置：每 NOTICE_STEPS 次下达一次。 */
function* notice(ctx, cfg) {
  if (cfg.steps - cfg.lastNoticeStep < NOTICE_STEPS) return;
  cfg.lastNoticeStep = cfg.steps;
  const here = posOf(ctx.raw() || {});
  yield ctx.emit(
    "贴墙第 " + cfg.steps + " 步：在 (" + Math.round(here.x) + "," + Math.round(here.y) +
      ")，这一面墙看到 " + cfg.wallSignalCount + " 个门窗信号",
    "act"
  );
}

/**
 * 沿一个方位走 tiles 格，边走边量位移。
 * 一脚不动就补一次 nav_goto 落点；两脚都不动才算这一脚失败。
 * 返回 { ok, walked }。
 */
function* advance(ctx, dir, tiles, cfg) {
  let left = Math.max(0, num(tiles, 0));
  let walked = 0;

  while (left > 0.5) {
    if (capped(cfg, ctx.raw() || {})) return { ok: false, walked: walked };
    const gate = yield* threatGate(ctx, cfg);
    if (gate.abort) return { ok: false, walked: walked };

    const take = Math.min(CHUNK, Math.max(1, Math.round(left)));
    const before = posOf(ctx.raw() || {});

    yield ctx.call("nav_head", {
      dir: dir,
      dist: take,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false
    });
    cfg.steps += 1;

    let moved = yield* settle(ctx, before, SETTLE_ROUNDS);

    if (moved < MIN_MOVED) {
      // 被挡住的永远是那一格，不是那个方向：换一次落点式导航再顶一脚。
      const here = posOf(ctx.raw() || {});
      const unit = unitOf(dir);
      yield ctx.call("nav_goto", {
        x: Math.round(here.x + unit.x * take),
        y: Math.round(here.y + unit.y * take),
        z: floorOf(ctx.raw() || {}, cfg.floor),
        run: false,
        allowHop: true,
        allowWindow: true,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: 1,
        timeoutMs: GOTO_MS
      });
      cfg.steps += 1;
      moved = yield* settle(ctx, before, SETTLE_ROUNDS);
    }

    if (moved < MIN_MOVED) return { ok: false, walked: walked };

    left -= moved;
    walked += moved;
    cfg.walked += moved;
    noteMove(cfg, ctx);
    yield* notice(ctx, cfg);
  }

  return { ok: true, walked: walked };
}

/** 等「真的进屋了」：只打浮字、不碰身体，不会把进屋那一步顶掉。 */
function* waitInside(ctx, rounds) {
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => insideOf(ctx.raw() || {}), rounds);
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return insideOf(ctx.raw() || {});
}

/** 朝一个方位再落 dist 格，然后回读是否已经在室内。 */
function* landing(ctx, dir, dist, cfg) {
  const raw = ctx.raw() || {};
  const here = posOf(raw);
  const unit = unitOf(dir);
  const span = Math.max(1, Math.round(num(dist, 1)));
  yield ctx.call("nav_goto", {
    x: Math.round(here.x + unit.x * span),
    y: Math.round(here.y + unit.y * span),
    z: floorOf(raw, cfg.floor),
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  cfg.steps += 1;
  return yield* waitInside(ctx, ENTER_ROUNDS);
}

/* ── 入口候选：doors 快照里值得试的门窗 ───────────────────────── */

/**
 * 口径同 lib/doors.js 的 pickEntries（扁平名取不到就本地照抄判据）：
 * 被钉死的、锁着又没有对得上的钥匙的、别的楼层的、超出半径的，一律跳过。
 */
function pickDoorRows(raw, cfg) {
  const out = [];
  const floor = floorOf(raw, cfg.floor);
  const picker = lib.pickEntries;

  if (typeof picker === "function") {
    const picked = picker(raw, { maxDist: 8, z: floor, limit: 6 });
    for (const row of listOf(picked && picked.list)) {
      if (!row) continue;
      if (cfg.tried[String(row.objectKey)] === true) continue;
      out.push(row);
    }
    return out;
  }

  for (const row of listOf(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (cfg.tried[String(row.objectKey)] === true) continue;
    if (row.barricaded === true) continue;
    if (row.locked === true) continue;
    const kind = rowKind(row);
    if (kind === "") continue;
    if (kind === "window" && row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    const distance = Number(row.distance);
    if (Number.isFinite(distance) && distance > 8) continue;
    out.push(row);
  }
  return out;
}

/**
 * 走到一扇门 / 窗并真的进去：nav_approach → 开门（或翻窗）→ 走进屋里 →
 * 用 isOutside / roomName 验收，不是「桥说 ok」就算到了室内。
 */
function* enterThroughRow(ctx, row, cfg) {
  const key = String(row.objectKey);
  cfg.tried[key] = true;
  const raw = ctx.raw() || {};
  const floor = floorOf(raw, cfg.floor);
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floor;
  const kind = rowKind(row);

  if (row.barricaded === true) return { ok: false, reason: "被钉死" };
  if (kind === "door" && row.locked === true) return { ok: false, reason: "锁着没钥匙" };

  const approach = yield ctx.call("nav_approach", {
    x: Number(row.x),
    y: Number(row.y),
    z: z
  });
  cfg.steps += 1;
  if (!approach || approach.ok !== true) return { ok: false, reason: "够不到" };

  // 走动这几帧里门的状态可能变了，一律以最新快照为准。
  const live = doorRow(ctx.raw() || {}, key) || row;
  if (live.barricaded === true) return { ok: false, reason: "被钉死" };

  if (kind === "window") {
    if (live.climbable === false) return { ok: false, reason: "翻不进去" };
    let climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    cfg.steps += 1;
    if (!climb || climb.ok !== true) {
      yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      cfg.steps += 1;
      climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
      cfg.steps += 1;
    }
    if (!climb || climb.ok !== true) return { ok: false, reason: "翻不进去" };
  } else {
    if (live.locked === true) return { ok: false, reason: "锁着没钥匙" };
    if (live.open !== true) {
      const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      cfg.steps += 1;
      if (!opened || opened.ok !== true) return { ok: false, reason: "门打不开" };
    }
  }

  const square = live.insideSquare || row.insideSquare;
  let goal = null;
  if (square && Number.isFinite(Number(square.x)) && Number.isFinite(Number(square.y))) {
    goal = {
      x: Math.round(Number(square.x)),
      y: Math.round(Number(square.y)),
      z: Number.isFinite(Number(square.z)) ? Number(square.z) : z
    };
  } else {
    goal = { x: Math.round(num(live.x, 0)), y: Math.round(num(live.y, 0)), z: z };
  }

  const walked = yield ctx.call("nav_goto", {
    x: goal.x,
    y: goal.y,
    z: goal.z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  cfg.steps += 1;

  if (!walked || walked.ok !== true) {
    const dir = bearingOf(posOf(ctx.raw() || {}), goal);
    yield* advance(ctx, dir, 2, cfg);
  }

  if (yield* waitInside(ctx, ENTER_ROUNDS)) {
    return { ok: true, pos: posOf(ctx.raw() || {}), how: kind === "window" ? "窗" : "门" };
  }
  return { ok: false, reason: "开了也没迈进去" };
}

/* ── 入口：切换点信号（最优先，20 格外也能看见）───────────────── */

function* enterOnToggle(ctx, sig, cfg) {
  const dist = Math.max(1, Math.round(num(sig.dist, 1)));
  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格外是室内外切换点，贴过去落进那一格",
    "act"
  );

  // 走到「该距离 - 1」格，剩下的最后一格用落点式导航踩进去。
  yield* advance(ctx, sig.dir, Math.max(0, dist - 1), cfg);
  if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };
  if (insideOf(ctx.raw() || {})) return { ok: true, pos: posOf(ctx.raw() || {}) };

  if (yield* landing(ctx, sig.dir, 1, cfg)) {
    return { ok: true, pos: posOf(ctx.raw() || {}) };
  }
  if (yield* landing(ctx, sig.dir, 2, cfg)) {
    return { ok: true, pos: posOf(ctx.raw() || {}) };
  }
  return { ok: false, reason: "走到切换点边上，状态还是室外" };
}

/* ── 入口：门窗信号 ────────────────────────────────────────────── */

function* enterOnDoorSignal(ctx, sig, cfg) {
  const dist = Math.max(1, Math.round(num(sig.dist, 1)));
  const kindText = sig.kind === "window" ? "窗" : "门";
  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格有" + kindText + "，贴过去",
    "act"
  );

  // 三、走到 2 格内，再用 doors 快照挑门窗（快照半径只有 5 格，正好在这个位置才有货）。
  yield* advance(ctx, sig.dir, Math.max(0, dist - DOOR_REACH), cfg);
  if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };

  let raw = ctx.raw() || {};
  if (insideOf(raw)) return { ok: true, pos: posOf(raw), how: "走过去就站在门里了" };

  for (const row of pickDoorRows(raw, cfg)) {
    const result = yield* enterThroughRow(ctx, row, cfg);
    if (result.ok) return result;
    if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };
  }

  // 快照还是空的：sectors 已经把方位与距离指得很清楚，直接朝那一格硬走一次。
  raw = ctx.raw() || {};
  const here = posOf(raw);
  const unit = unitOf(sig.dir);
  yield ctx.call("nav_goto", {
    x: Math.round(here.x + unit.x * DOOR_REACH),
    y: Math.round(here.y + unit.y * DOOR_REACH),
    z: floorOf(raw, cfg.floor),
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  cfg.steps += 1;

  if (yield* waitInside(ctx, ENTER_ROUNDS)) {
    return { ok: true, pos: posOf(ctx.raw() || {}), how: kindText };
  }
  return { ok: false, reason: "门窗快照是空的，硬走也没进屋" };
}

/* ── 每挪几格就回读一次的采样 ─────────────────────────────────── */

/** 把这一帧看到的门窗 / 切换点信号记账：全趟计数 + 这一面墙计数。 */
function noteSignals(cfg, raw) {
  for (const one of scanEntrances(raw)) {
    const key = signalKey(one);
    if (cfg.signals[key] !== true) {
      cfg.signals[key] = true;
      cfg.signalCount += 1;
    }
    if (cfg.wallSignals[key] !== true) {
      cfg.wallSignals[key] = true;
      cfg.wallSignalCount += 1;
    }
  }
}

/**
 * 回读这一帧：doors 快照非空，或任一方向有门 / 窗 / 室内外切换点，就立刻停下处理。
 * 优先级：室内外切换点 > sectors 报的门窗 > 只是 doors 快照里有东西。
 * 真的进了屋就把 ctx.done 的结果返回出去，由主循环直接 return。
 */
function* survey(ctx, raw, cfg) {
  noteSignals(cfg, raw);

  const scan = scanEntrances(raw);
  const snapshot = listOf(((raw || {}).doors || {}).doors);

  // 一、室内外切换点：唯一能在 20 格外看见入口的信号，最优先。
  let toggle = null;
  for (const one of scan) {
    if (one.kind !== "toggle") continue;
    const key = signalKey(one);
    if (num(cfg.tries[key], 0) >= SIGNAL_TRIES) continue;
    if (toggle === null || one.dist < toggle.dist) toggle = one;
  }
  if (toggle !== null) {
    const key = signalKey(toggle);
    cfg.tries[key] = num(cfg.tries[key], 0) + 1;
    const result = yield* enterOnToggle(ctx, toggle, cfg);
    if (result.ok) {
      const at = result.pos || posOf(ctx.raw() || {});
      return ctx.done(
        successText(cfg, at, "进室内（sectors 报" + dirText(toggle.dir) + " " + round1(toggle.dist) +
          " 格有室内外切换点）")
      );
    }
    if (cfg.aborted || cfg.timedOut) return null;
    yield ctx.emit("那个切换点没进去（" + String(result.reason || "没挪动") + "），接着贴墙", "warn");
  }

  // 二、sectors 报的门 / 窗：取最近的一处，走到 2 格内再用快照找它。
  let door = null;
  for (const one of scan) {
    if (one.kind === "toggle") continue;
    const key = signalKey(one);
    if (num(cfg.tries[key], 0) >= SIGNAL_TRIES) continue;
    if (door === null || one.dist < door.dist) door = one;
  }
  if (door !== null) {
    const key = signalKey(door);
    cfg.tries[key] = num(cfg.tries[key], 0) + 1;
    const result = yield* enterOnDoorSignal(ctx, door, cfg);
    if (result.ok) {
      const at = result.pos || posOf(ctx.raw() || {});
      const kindText = door.kind === "window" ? "窗" : "门";
      return ctx.done(
        successText(cfg, at, kindText + "（sectors 报" + dirText(door.dir) + " " + round1(door.dist) +
          " 格有" + kindText + "）")
      );
    }
    if (cfg.aborted || cfg.timedOut) return null;
    yield ctx.emit(
      "那处" + (door.kind === "window" ? "窗" : "门") + "没进去（" + String(result.reason || "没辙") + "），接着贴墙",
      "warn"
    );
  }

  // 三、只是 doors 快照里有东西（贴身 5 格内才会列出来）：挨个试值得试的。
  if (snapshot.length > 0) {
    for (const row of pickDoorRows(raw, cfg)) {
      const result = yield* enterThroughRow(ctx, row, cfg);
      if (result.ok) {
        const kindText = rowKind(row) === "window" ? "窗" : "门";
        return ctx.done(successText(cfg, result.pos || posOf(ctx.raw() || {}), kindText + "，就在身边这一格"));
      }
      if (cfg.aborted || cfg.timedOut) return null;
      yield ctx.emit(
        "那扇" + (rowKind(row) === "window" ? "窗" : "门") + "进不去（" + String(result.reason || "没辙") + "），接着贴墙",
        "warn"
      );
    }
  }

  return null;
}

/* ── 贴墙的方向决策 ───────────────────────────────────────────── */

/** 墙在我哪一侧：朝向 heading 时，side 那一侧的垂直方位。 */
function lateralOf(heading, side) {
  return turn(heading, side === "left" ? -2 : 2);
}

/** 「背离墙」的转法：右墙在右 → 向左拐；左墙在左 → 向右拐。 */
function awaySteps(side) {
  return side === "right" ? -2 : 2;
}

/**
 * 每一步该朝哪走：
 *   · 正前方 2 格内就是 solid → 撞墙，向背离墙的一侧拐 90°；
 *   · 侧向已经看不到 solid（或远过 4 格）→ 墙往那一侧拐走了，向墙那一侧拐 90°；
 *   · 其余继续沿当前朝向走。
 * 拐完之后墙仍然在同一肩，这就是「墙拐弯就换成拐弯后仍 solid 的那一侧继续贴」。
 */
function decideHeading(raw, cfg) {
  const entries = entriesOf(raw);
  const heading = cfg.heading;
  const lateralDir = lateralOf(heading, cfg.side);
  const side = probe(entries, lateralDir);
  const front = probe(entries, heading);

  const frontBlocked = front.solid && front.firstWall !== null && front.firstWall <= FRONT_BLOCK;
  const lateralLost = !side.solid || side.firstWall === null || side.firstWall > LATERAL_FAR;

  if (frontBlocked) return { heading: turn(heading, awaySteps(cfg.side)), turn: "corner_away" };
  if (lateralLost) return { heading: turn(heading, -awaySteps(cfg.side)), turn: "corner_toward" };
  return { heading: heading, turn: "" };
}

/** 侧向离墙太远就先横着贴回去一点，保证接触不断。 */
function* hug(ctx, cfg) {
  const entries = entriesOf(ctx.raw() || {});
  const side = probe(entries, lateralOf(cfg.heading, cfg.side));
  if (!side.solid || side.firstWall === null) return 0;
  if (side.firstWall <= HUG_KEEP + 0.5) return 0;
  const tiles = Math.min(HUG_MAX, Math.max(1, Math.round(side.firstWall - HUG_KEEP)));
  const move = yield* advance(ctx, lateralOf(cfg.heading, cfg.side), tiles, cfg);
  return move.walked;
}

/* ── 收尾报告 ─────────────────────────────────────────────────── */

function successText(cfg, pos, how) {
  const at = pos || { x: 0, y: 0 };
  return "在 (" + Math.round(num(at.x, 0)) + "," + Math.round(num(at.y, 0)) + ") 找到入口：" + how +
    "；沿墙走了 " + Math.round(cfg.walked) + " 格、下达 " + cfg.steps + " 次，共见到 " +
    cfg.signalCount + " 个门窗信号";
}

function reportText(cfg, raw, tail) {
  const end = posOf(raw || {});
  const start = cfg.startPos;
  let text = "沿墙走了 " + Math.round(cfg.walked) + " 格没找到门，起止坐标 (" +
    Math.round(start.x) + "," + Math.round(start.y) + ")->(" +
    Math.round(end.x) + "," + Math.round(end.y) + ")，共见到 " + cfg.signalCount + " 个门窗信号";
  if (tail !== "" && tail !== undefined && tail !== null) text += "；" + tail;
  return text;
}

/* ── 主体 ─────────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const cfg = {
    maxTiles: Math.max(20, Math.round(num(options.maxTiles, DEFAULT_MAX_TILES))),
    maxSteps: Math.max(20, Math.round(num(options.maxSteps, DEFAULT_MAX_STEPS))),
    maxMs: Math.max(10000, num(options.maxMs, DEFAULT_MAX_MS)),
    side: String(options.side === undefined || options.side === null ? "right" : options.side).toLowerCase() === "left"
      ? "left"
      : "right",
    stepTiles: Math.max(1, Math.min(6, Math.round(num(options.stepTiles, DEFAULT_STEP_TILES)))),
    abortDist: Math.max(0.5, num(options.abortDist, ABORT_DIST)),
    warnDist: Math.max(1, num(options.warnDist, WARN_DIST)),
    floor: 0,
    startTick: null,
    steps: 0,
    walked: 0,
    startPos: { x: 0, y: 0 },
    box: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
    heading: "N",
    turnStreak: 0,
    bumpStreak: 0,
    sideFlips: 0,
    signals: {},
    signalCount: 0,
    wallSignals: {},
    wallSignalCount: 0,
    tried: {},
    tries: {},
    warned: false,
    aborted: false,
    abortDistance: Infinity,
    timedOut: false,
    tileCap: false,
    stepCap: false,
    noWall: false,
    lastNoticeStep: 0
  };

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，贴墙找门这趟不出发");

  cfg.floor = floorOf(first, 0);
  cfg.startPos = posOf(first);
  cfg.box = {
    minX: Math.round(cfg.startPos.x),
    maxX: Math.round(cfg.startPos.x),
    minY: Math.round(cfg.startPos.y),
    maxY: Math.round(cfg.startPos.y)
  };

  const startTick = Number(first.tick);
  cfg.startTick = Number.isFinite(startTick) && startTick > 0 ? startTick : null;

  const startNear = nearestZombie(first);
  if (startNear < cfg.abortDist) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，贴墙找门不出发");
  }
  if (insideOf(first)) {
    const room = String(((first.state || {}).roomName) || "屋里");
    return ctx.done("已经站在室内（" + room + "），这趟不用贴墙找门");
  }

  // 一、先选一面最近的实体墙，贴上去。
  const wall = chooseWall(first);
  if (!wall) {
    return ctx.done("八向都没给出 firstWallDist，附近连一面墙都定位不到，这趟不硬走");
  }
  cfg.heading = turn(wall.dir, cfg.side === "left" ? 2 : -2);

  yield ctx.emit(
    "贴墙找门：最近一面墙在" + dirText(wall.dir) + " " + round1(wall.dist) + " 格，墙留在我的" +
      (cfg.side === "left" ? "左" : "右") + "手边",
    "act"
  );
  if (wall.solid !== true) {
    yield ctx.emit("那一侧不是实体墙，只有矮栏，先拿它当边界用", "warn");
  }

  const approach = yield* advance(ctx, wall.dir, Math.max(1, Math.round(wall.dist) - 2), cfg);
  if (cfg.aborted) {
    return ctx.done(reportText(cfg, ctx.raw(), "贴墙的路上僵尸贴到 " + metres(cfg.abortDistance) + " 米，放弃"));
  }
  if (cfg.timedOut) return ctx.done(reportText(cfg, ctx.raw(), "时间到，还没贴到墙边"));
  if (cfg.steps >= cfg.maxSteps) return ctx.done(reportText(cfg, ctx.raw(), "下达次数到顶，还没贴到墙边"));
  if (!approach.ok && approach.walked <= 0) {
    yield ctx.emit("朝" + dirText(wall.dir) + "贴不上去，就地从这里往回读一遍墙在哪", "warn");
  }

  yield ctx.emit(
    "贴上了，沿" + dirText(cfg.heading) + "走，墙一直在我的" + (cfg.side === "left" ? "左" : "右") + "手边",
    "act"
  );

  // 二、进入贴墙循环。
  for (let guard = 0; guard < LOOP_GUARD; guard += 1) {
    if (capped(cfg, ctx.raw() || {})) break;

    const gate = yield* threatGate(ctx, cfg);
    if (gate.abort) break;

    let raw = ctx.raw() || {};
    cfg.floor = floorOf(raw, cfg.floor);

    // 每挪几格回读一次：有入口信号就立刻停。
    const hit = yield* survey(ctx, raw, cfg);
    if (hit) return hit;
    if (cfg.aborted || cfg.timedOut) break;
    if (cfg.steps >= cfg.maxSteps || cfg.walked >= cfg.maxTiles) break;

    // 墙的走向：撞墙拐、墙丢了拐回来。
    raw = ctx.raw() || {};
    const decision = decideHeading(raw, cfg);
    if (decision.turn !== "") {
      cfg.turnStreak += 1;
      if (decision.heading !== cfg.heading) {
        cfg.heading = decision.heading;
        yield ctx.emit(
          decision.turn === "corner_away"
            ? "前面是墙，向" + dirText(cfg.heading) + "拐，墙还在" + (cfg.side === "left" ? "左" : "右") + "手边"
            : "这一侧的墙到头了，向" + dirText(cfg.heading) + "拐过去接着贴",
          "act"
        );
      }
    } else {
      cfg.turnStreak = 0;
    }

    // 连续拐弯却一直没前进：认定在原地打转，重新挑一面最近的墙。
    if (cfg.turnStreak > TURN_LIMIT) {
      const again = chooseWall(ctx.raw() || {});
      cfg.turnStreak = 0;
      if (!again) {
        cfg.noWall = true;
        break;
      }
      cfg.heading = turn(again.dir, cfg.side === "left" ? 2 : -2);
      cfg.wallSignals = {};
      cfg.wallSignalCount = 0;
      yield ctx.emit(
        "贴着这面绕不出弯来，换" + dirText(again.dir) + " " + round1(again.dist) + " 格那面墙重新贴",
        "warn"
      );
      yield* advance(ctx, again.dir, Math.max(1, Math.round(again.dist) - 2), cfg);
      if (cfg.aborted || cfg.timedOut) break;
    }

    // 离墙太远就先贴回去一点。
    yield* hug(ctx, cfg);
    if (cfg.aborted || cfg.timedOut) break;
    if (cfg.steps >= cfg.maxSteps || cfg.walked >= cfg.maxTiles) break;

    // 三、沿墙挪 2~3 格。
    const move = yield* advance(ctx, cfg.heading, cfg.stepTiles, cfg);
    if (move.ok && move.walked > 0) {
      cfg.bumpStreak = 0;
      continue;
    }

    cfg.bumpStreak += 1;
    if (cfg.bumpStreak < BUMP_LIMIT) continue;

    // 连着走不动：这一肩堵死了，把墙换到另一肩（只许两次）。
    cfg.bumpStreak = 0;
    if (cfg.sideFlips >= SIDE_FLIP_LIMIT) {
      cfg.noWall = true;
      break;
    }
    cfg.sideFlips += 1;
    cfg.side = cfg.side === "left" ? "right" : "left";
    // 墙的绝对方位没变，只有我换了朝向：换肩就是掉头 180°。
    cfg.heading = turn(cfg.heading, ABOUT_FACE);
    cfg.turnStreak = 0;
    cfg.wallSignals = {};
    cfg.wallSignalCount = 0;
    yield ctx.emit(
      "这" + (cfg.side === "left" ? "右" : "左") + "边走不动了，掉头把墙换到" + (cfg.side === "left" ? "左" : "右") + "手边接着贴",
      "warn"
    );
  }

  // 七、如实收工。
  if (cfg.aborted) {
    return ctx.done(reportText(cfg, ctx.raw(), "僵尸贴到 " + metres(cfg.abortDistance) + " 米，整趟放弃"));
  }
  if (cfg.timedOut) return ctx.done(reportText(cfg, ctx.raw(), "时间到"));
  if (cfg.stepCap) return ctx.done(reportText(cfg, ctx.raw(), "下达次数到顶（" + cfg.maxSteps + " 次）"));
  if (cfg.tileCap) return ctx.done(reportText(cfg, ctx.raw(), "走满 " + cfg.maxTiles + " 格上限"));
  if (cfg.noWall) return ctx.done(reportText(cfg, ctx.raw(), "这一片墙绕到头了，周围找不到能接着贴的墙"));
  return ctx.done(reportText(cfg, ctx.raw(), "路走到这里，sectors 全程没给出新的入口信号"));
}
