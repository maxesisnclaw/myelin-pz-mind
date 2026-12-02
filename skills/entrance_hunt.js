/**
 * skills/entrance_hunt.js —— 用 sectors 当唯一向导去找入口，不再靠 doors 快照。
 *
 * ── 为什么换向导 ───────────────────────────────────────────────
 * 现场：沿一条线往东走了 300 多格，doors 快照恒定 count=0、containers=0、landmarks=0。
 * 不是那一带真没有门，是门快照的半径只有 5 格 —— 一次走十几格，整段路上的门
 * 全落在采样缝隙里。而 sectors 每帧都给八个方向的
 *   clearDist / firstWallDist / lowFenceDist / doorDist / windowDist /
 *   indoorOutdoorToggleDist
 * 其中 **indoorOutdoorToggleDist 就是「走到这一格会从室外变室内」的距离**。
 * 这是全仓没有任何模块读过的新线索，也是唯一能在大范围（20 格）里提前发现入口的信号：
 * 只要它非 null，方位与距离都是准的，直接走过去就进门。
 *
 * ── 这一趟的顺序（硬规矩）─────────────────────────────────────
 * 一、每走 tilePerLeg（默认 12）格就回读一次 raw，先扫 sectors 八个方向。
 * 二、**切换点最优先**：任一方向 indoorOutdoorToggleDist 非 null，
 *     立刻朝那个方向走到「该距离 - 1」格，再 nav_goto 落进那一格（allowWindow true），
 *     回读 state.isOutside 验收，真的进屋了就 ctx.done 报「在 (x,y) 从室外进了室内」。
 *     落点被门框吃掉时朝同一方位再顶一脚 —— 方位不会错，落点会被吃掉。
 * 三、其次门窗：任一方向 doorDist / windowDist 非 null，就朝那个方位走到 2 格内，
 *     再用 doors 快照挑门窗（口径同 lib/doors.js 的 pickEntries：被钉死的、
 *     锁着又没有对得上的钥匙的、别的楼层的，一律跳过），nav_approach + door_toggle open。
 *     doors 快照仍然是空的话（半径只有 5 格，采样可能还没走到），
 *     就直接朝 sectors 指的那一格硬走一次（allowWindow true）。
 * 四、两个信号都没有时：挑 clearDist 最大、且不在「已走废」方向里的那一边继续走一段；
 *     同时按 16 格的桶记录已覆盖坐标，走回走过的桶要扣分，避免原地来回。
 *     一侧连续两次走不动就把那个方向记成走废，换边。
 * 五、hunger > 0.8 或 thirst > 0.8 时，优先朝有物品的 containers 所在的方位走（能拿食物水）。
 * 六、僵尸 2 米内放弃整趟；2~6 米不停，只提醒一次。
 * 七、超时 / 走完都如实 ctx.done：走了 N 段、共 M 格、起止坐标、
 *     见到 X 个 indoorOutdoorToggle 信号（外加见到几个门窗信号、几个方向被顶住）。
 *
 * ── 几条踩过的坑 ─────────────────────────────────────────────
 * · z 永远取 state.z 的真实值，每次移动前重读：写死 0 的老账记过两次，
 *   人在 z=1 的楼里却被导航到地面层，整趟跑在另一栋楼上。
 * · 速度恒为慢走（run:false）：赤脚磨伤（Foot_L / Foot_R health 0）时跑起来
 *   甩不掉僵尸，只会把脚磨得更烂。
 * · 每脚都回读坐标：桥回的 ok 只代表「意图被接受」，量不到位移就是没走成。
 *   等待一律 lib.waitUntil（只打浮字、不碰身体），不会把正在跑的移动顶掉。
 * · 单次 nav_head 不超过 CHUNK(10) 格：超过 20 格时桥经常立刻回 arrived 却几乎没位移。
 * · lib 是扁平命名空间：只用 lib.asList / lib.distanceBetween / lib.unitVector /
 *   lib.bearingBetween / lib.waitUntil / lib.roundNumber 这种扁平调用。
 *   lib/doors.js 的 pickEntries 同样按扁平名字取，取不到就用本地同一套判据兜底。
 */

export const SKILL_META = {
  name: "entrance_hunt",
  description:
    "Find a way indoors using the sectors scan as the only guide. Every tilePerLeg (default 12) tiles " +
    "the run re-reads the raw frame and scans all eight sectors: a non-null indoorOutdoorToggleDist means " +
    "'walking onto that tile flips you from outdoors to indoors', which is the only signal that can see an " +
    "entrance from 20 tiles away — so the run heads there at once, walks to one tile short of it, sends a " +
    "landing nav_goto with allowWindow and confirms state.isOutside actually flipped before reporting " +
    "'entered indoors at (x,y)'. A non-null doorDist/windowDist walks toward that bearing and then uses the " +
    "doors snapshot within 2 tiles (barricaded, locked-without-key and other floors are skipped). With no " +
    "signal at all it walks the widest clear sector it has not already used, remembering covered " +
    "coordinates in 16-tile buckets so it never paces back and forth. Hunger or thirst above 0.8 steers " +
    "toward containers that still hold items. A zombie within 2 m abandons the run while 2-6 m is ignored. " +
    "Movement is always a walk, every hop reads its coordinates back, and the report is honest: legs " +
    "walked, tiles covered, start and end coordinates, and how many indoor/outdoor toggle signals were seen.",
  params: {
    maxLegs: "how many legs before stopping (default 14)",
    tilePerLeg: "tiles per leg before re-reading the sectors scan (default 12)",
    maxMs: "hard time budget for the whole run, in milliseconds (default 600000)",
    abortDist: "abandon the whole run if a zombie is closer than this, in metres (default 2)",
    warnDist: "mention a nearby zombie once when it is closer than this, without stopping (default 6)",
    needsLevel: "hunger or thirst above this steers the run toward containers that hold items (default 0.8)"
  }
};

/** 一趟的默认尺度。 */
const DEFAULT_MAX_LEGS = 14;
const DEFAULT_TILE_PER_LEG = 12;
const DEFAULT_MAX_MS = 600000;

/** 僵尸红线与提醒线（米）。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;

/** 饿 / 渴到这根线以上就先找能吃能喝的箱子。 */
const NEEDS_LEVEL = 0.8;

/** 单次 nav_head 最多几格：超过 20 格时桥常常立刻回 arrived 却几乎没位移。 */
const CHUNK = 10;
/** 位移低于这个值就当这一脚没走成。 */
const MIN_MOVED = 0.6;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 14;
/** 落点兜底走法的租约。 */
const GOTO_MS = 14000;
/** 进屋那一步的租约，以及等「状态真的翻成室内」的回合数。 */
const ENTER_MS = 12000;
const ENTER_ROUNDS = 8;
/** 连续两次走不动才算「这一侧走不通」。 */
const BLOCK_LIMIT = 2;
/** 朝 sectors 报的门窗走到几格内，再用 doors 快照找它。 */
const DOOR_REACH = 2;
/** 继续长走时至少要有这么宽的净空。 */
const MIN_CLEAR = 3;
/** 覆盖记录的桶边长（格），以及一个桶进过几次算「走过了」。 */
const BUCKET = 16;
const BUCKET_LIMIT = 2;
/** 同一条切换点信号最多试几次；试废了就把它那一边记成走废。 */
const TOGGLE_TRIES = 2;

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

const OPPOSITE = { N: "S", S: "N", E: "W", W: "E", NE: "SW", SW: "NE", NW: "SE", SE: "NW" };

/* ── 小工具 ─────────────────────────────────────────────────── */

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

function dirText(dir) {
  return DIR_TEXT[String(dir || "").toUpperCase()] || "前";
}

function oppositeOf(dir) {
  return OPPOSITE[String(dir || "").toUpperCase()] || "S";
}

/** 米数写成人话：4.37 → "4.4"。 */
function metres(distance) {
  if (!Number.isFinite(distance)) return "很近";
  return (Math.round(distance * 10) / 10).toFixed(1);
}

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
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

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** doors 快照里这一扇门 / 窗的当前状态；找不到返回 null（可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/** 覆盖框：把每次观测到的坐标吃进矩形，收尾时能说清走到哪一带。 */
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

/* ── 覆盖记录：16 格一个桶，走回走过的桶要扣分 ───────────────── */

function bucketKey(x, y) {
  return Math.floor(x / BUCKET) + "," + Math.floor(y / BUCKET);
}

function markBucket(cfg, pos) {
  const key = bucketKey(num(pos.x, 0), num(pos.y, 0));
  cfg.buckets[key] = num(cfg.buckets[key], 0) + 1;
}

/** 往这个方位再走 span 格会落在走过的桶里吗。 */
function bucketAheadVisited(cfg, pos, dir, span) {
  const unit = lib.unitVector(dir);
  const key = bucketKey(pos.x + unit.x * span, pos.y + unit.y * span);
  return num(cfg.buckets[key], 0) >= BUCKET_LIMIT;
}

/* ── sectors ─────────────────────────────────────────────────── */

function sectorEntries(raw) {
  return lib.asList(((raw || {}).sectors || {}).sectors);
}

function clearOf(entries, dir) {
  const target = String(dir || "").toUpperCase();
  for (const entry of entries) {
    if (!entry) continue;
    if (String(entry.dir || "").toUpperCase() !== target) continue;
    const clear = Number(entry.clearDist);
    return Number.isFinite(clear) ? clear : null;
  }
  return null;
}

/**
 * 扫一遍八个方向，把「室内外切换点」与「门窗」两种信号摊平出来。
 * 这两个字段就是这一趟的全部向导：非 null 才有意义，null 表示 20 格内没有。
 */
function scanSectors(raw) {
  const toggles = [];
  const entrances = [];
  for (const entry of sectorEntries(raw)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;

    const toggle = positiveOrNull(entry.indoorOutdoorToggleDist);
    if (toggle !== null) toggles.push({ dir: dir, dist: toggle });

    const door = positiveOrNull(entry.doorDist);
    if (door !== null) entrances.push({ dir: dir, dist: door, kind: "door" });
    const window = positiveOrNull(entry.windowDist);
    if (window !== null) entrances.push({ dir: dir, dist: window, kind: "window" });
  }
  return { toggles: toggles, entrances: entrances };
}

/** 快照里还有东西的容器，取最近的一个（同一层）。 */
function nearestLoot(raw, floor) {
  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const boxZ = Number(box.z);
    if (Number.isFinite(boxZ) && boxZ !== floor) continue;
    const items = lib.asList(box.items);
    const declared = Math.max(0, Math.round(Number(box.itemCount) || 0));
    if (items.length <= 0 && declared <= 0) continue;
    const distance = Number(box.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    if (best === null || near < best.distance) best = { box: box, distance: near };
  }
  return best;
}

/* ── 时间与饥饿 ──────────────────────────────────────────────── */

function timeUp(cfg, raw) {
  if (cfg.startTick === null) return false;
  const tick = Number((raw || {}).tick);
  if (!Number.isFinite(tick) || tick <= 0) return false;
  return tick - cfg.startTick >= cfg.maxMs;
}

function refreshNeeds(cfg, raw) {
  const state = (raw || {}).state || {};
  const hunger = Number(state.hunger);
  const thirst = Number(state.thirst);
  const hungry = Number.isFinite(hunger) && hunger > cfg.needsLevel;
  const thirsty = Number.isFinite(thirst) && thirst > cfg.needsLevel;
  cfg.needsFood = hungry || thirsty;
}

/* ── 挑方向 ─────────────────────────────────────────────────── */

/**
 * 这一段往哪走。顺序：饿渴时先朝有物品的箱子；否则 clearDist 最大的、没走废的、
 * 不是刚走过来的反方向那一边；都被标死了就清一次死账再来；实在没得挑就取最宽的那个。
 */
function chooseLegDir(raw, cfg, allowReset) {
  const here = posOf(raw);
  const entries = sectorEntries(raw);

  // 五、饿了渴了：先朝有东西的容器那边走（能拿食物水）。
  if (cfg.needsFood) {
    const loot = nearestLoot(raw, cfg.floor);
    if (loot) {
      const target = { x: Math.round(num(loot.box.x, here.x)), y: Math.round(num(loot.box.y, here.y)) };
      const dir = lib.bearingBetween(here, target);
      const clear = clearOf(entries, dir);
      if (clear === null || clear >= 2) return { dir: dir, why: "food" };
    }
  }

  // 四、clearDist 最大、没走废、不是刚来的反方向。
  let best = null;
  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;
    if (cfg.dead[dir] === true) continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear) || clear < MIN_CLEAR) continue;

    let score = Math.min(clear, 20);
    if (bucketAheadVisited(cfg, here, dir, Math.max(4, Math.min(clear, BUCKET)))) score -= 8;
    if (cfg.lastDir !== "" && dir === oppositeOf(cfg.lastDir)) score -= 4;
    if (best === null || score > best.score) best = { dir: dir, score: score, why: "open" };
  }
  if (best !== null) return best;

  // 四面八方都标死了：把死账清一次再挑（只清一次，不清就退到最宽的那个）。
  if (allowReset !== true && Object.keys(cfg.dead).length > 0) {
    cfg.dead = {};
    return chooseLegDir(raw, cfg, true);
  }

  let widest = null;
  for (const entry of entries) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (dir === "") continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear)) continue;
    if (widest === null || clear > widest.clear) widest = { dir: dir, clear: clear };
  }
  if (widest !== null && widest.clear >= 1) return { dir: widest.dir, why: "tight" };
  return null;
}

function whyText(why) {
  if (why === "food") return "那边有箱子，先顾肚子";
  if (why === "tight") return "只剩这一边能挪";
  return "这一边最空";
}

/* ── 移动 ───────────────────────────────────────────────────── */

/** 回读位移：桥可能只回执「意图被接受」，量到没动就再让几帧。 */
function* settle(ctx, before, rounds) {
  const measured = () => lib.distanceBetween(before, posOf(ctx.raw() || {}));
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

/**
 * 走一小脚（不超过 CHUNK 格）：nav_head 只给方位（被挡住的永远是那一格，不是那个方向），
 * 没走动就重发同一脚，再不行才补一次 nav_goto 落点。
 * 两道导航护栏显式关掉：贴脸有僵尸时 threatGuard 会直接驳回起步，而那正是最该挪窝的时候。
 * 返回 { ok, moved }。
 */
function* moveChunk(ctx, dir, want, cfg) {
  const take = Math.min(CHUNK, Math.max(1, Math.round(num(want, 1))));
  const before = posOf(ctx.raw() || {});
  let moved = 0;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt === 2) {
      const here = posOf(ctx.raw() || {});
      const unit = lib.unitVector(dir);
      const floor = floorOf(ctx.raw() || {}, cfg.floor);
      yield ctx.call("nav_goto", {
        x: Math.round(here.x + unit.x * take),
        y: Math.round(here.y + unit.y * take),
        z: floor,
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: 1,
        timeoutMs: GOTO_MS
      });
    } else {
      yield ctx.call("nav_head", {
        dir: dir,
        dist: take,
        run: false,
        threatGuard: false,
        bleedGuard: false
      });
    }
    cfg.steps += 1;
    moved = yield* settle(ctx, before, SETTLE_ROUNDS);
    if (moved >= MIN_MOVED) return { ok: true, moved: moved };
  }
  return { ok: false, moved: 0 };
}

/**
 * 朝一个方位走 tiles 格，边走边让回合推进（每脚都回读坐标）。
 * 返回 { ok, walked, blocked }；威胁 / 超时写在 cfg.aborted / cfg.timedOut 上。
 */
function* walkToward(ctx, dir, tiles, cfg) {
  let left = Math.max(0, num(tiles, 0));
  let walked = 0;
  let stuck = 0;

  while (left > 0.5) {
    if (cfg.steps >= cfg.maxSteps) return { ok: false, walked: walked, blocked: false };
    if (timeUp(cfg, ctx.raw() || {})) {
      cfg.timedOut = true;
      return { ok: false, walked: walked, blocked: false };
    }
    const gate = yield* threatGate(ctx, cfg);
    if (gate.abort) return { ok: false, walked: walked, blocked: false };

    const move = yield* moveChunk(ctx, dir, Math.min(CHUNK, left), cfg);
    if (!move.ok) {
      stuck += 1;
      if (stuck >= BLOCK_LIMIT) return { ok: false, walked: walked, blocked: true };
      continue;
    }
    stuck = 0;
    left -= move.moved;
    walked += move.moved;
    cfg.walked += move.moved;
    const now = posOf(ctx.raw() || {});
    cfg.floor = floorOf(ctx.raw() || {}, cfg.floor);
    updateBox(cfg.box, now);
    markBucket(cfg, now);
  }
  return { ok: true, walked: walked, blocked: false };
}

/**
 * 每回合先看威胁：2 米内整趟作废；2~6 米只提醒一次、照常走。
 * 真的放弃时把 cfg.aborted 置上，收尾由主循环如实报。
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
      yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着找", "warn");
    }
  } else {
    cfg.warned = false;
  }
  return { abort: false, distance: near };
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

/* ── 进屋：切换点信号 ───────────────────────────────────────── */

/**
 * 二、sectors 报了室内外切换点：走到「该距离 - 1」格，再落进那一格，回读 isOutside 验收。
 * 返回 { ok, pos, reason }。
 */
function* enterOnToggleSignal(ctx, sig, cfg) {
  const raw0 = ctx.raw() || {};
  const here0 = posOf(raw0);
  const floor0 = floorOf(raw0, cfg.floor);
  const unit = lib.unitVector(sig.dir);
  const dist = Math.max(1, num(sig.dist, 1));

  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(dist) + " 格会从室外变室内，先走过去",
    "act"
  );

  yield* walkToward(ctx, sig.dir, Math.max(0, dist - 1), cfg);
  if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };
  if (insideOf(ctx.raw() || {})) return { ok: true, pos: posOf(ctx.raw() || {}) };

  const goal = {
    x: Math.round(here0.x + unit.x * (dist + 1)),
    y: Math.round(here0.y + unit.y * (dist + 1))
  };
  const z = floorOf(ctx.raw() || {}, floor0);
  const walked = yield ctx.call("nav_goto", {
    x: goal.x,
    y: goal.y,
    z: z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  cfg.steps += 1;

  let inside = yield* waitInside(ctx, ENTER_ROUNDS);
  if (!inside) {
    // 落点被门框吃掉：方位不会错，朝同一方位再顶一脚。
    yield ctx.call("nav_head", {
      dir: sig.dir,
      dist: 2,
      run: false,
      threatGuard: false,
      bleedGuard: false
    });
    cfg.steps += 1;
    inside = yield* waitInside(ctx, ENTER_ROUNDS);
  }
  if (inside) return { ok: true, pos: posOf(ctx.raw() || {}) };

  const why = walked && walked.ok === true
    ? "进了那一格但状态还是室外"
    : String((walked && walked.error) || "没走进去");
  return { ok: false, reason: why };
}

/* ── 进屋：门窗信号 ─────────────────────────────────────────── */

/**
 * doors 快照里值得试的门窗。口径同 lib/doors.js 的 pickEntries（扁平名取不到就本地照抄判据）：
 * 被钉死的不去，锁着又没有对得上的钥匙的不去（带锁的门基本等于此路不通），别的楼层不去。
 */
function pickDoorCandidates(raw, floor, cfg) {
  const out = [];
  const picker = typeof lib.pickEntries === "function" ? lib.pickEntries : null;

  if (picker) {
    const picked = picker(raw, { maxDist: 8, z: floor, limit: 6 });
    for (const row of lib.asList(picked && picked.list)) {
      if (!row) continue;
      if (cfg.triedDoors[String(row.objectKey)] === true) continue;
      out.push(row);
    }
    return out;
  }

  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (cfg.triedDoors[String(row.objectKey)] === true) continue;
    if (row.barricaded === true) continue;
    if (row.locked === true) continue;
    const kind = kindOf(row);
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
  cfg.triedDoors[key] = true;
  const rawNow = ctx.raw() || {};
  const floor = floorOf(rawNow, cfg.floor);
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floor;
  const kind = kindOf(row);

  if (row.barricaded === true) return { ok: false, reason: "被钉死" };
  if (kind === "door" && row.locked === true) return { ok: false, reason: "锁着没钥匙" };

  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) return { ok: false, reason: "够不到" };

  // 走动这几帧里门的状态可能变了，一律以最新快照为准。
  const live = doorRow(ctx.raw() || {}, key) || row;
  if (live.barricaded === true) return { ok: false, reason: "被钉死" };

  if (kind === "window") {
    if (live.climbable === false) return { ok: false, reason: "翻不进去" };
    let climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    if (!climb || climb.ok !== true) {
      yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    }
    if (!climb || climb.ok !== true) return { ok: false, reason: "翻不进去" };
  } else {
    if (live.locked === true) return { ok: false, reason: "锁着没钥匙" };
    if (live.open !== true) {
      const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      if (!opened || opened.ok !== true) return { ok: false, reason: "门打不开" };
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
      goal = { x: Math.round(Number(live.x)), y: Math.round(Number(live.y)), z: z };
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
      const dir = lib.bearingBetween(posOf(ctx.raw() || {}), goal);
      yield ctx.call("nav_head", {
        dir: dir,
        dist: 2,
        run: false,
        threatGuard: false,
        bleedGuard: false
      });
      cfg.steps += 1;
    }
  }

  const inside = yield* waitInside(ctx, ENTER_ROUNDS);
  if (inside) return { ok: true, pos: posOf(ctx.raw() || {}) };
  return { ok: false, reason: "门开了没迈进去" };
}

/**
 * 三、sectors 报了门窗：朝那个方位走到 2 格内，再用 doors 快照挑门窗走过去。
 * 快照仍然是空的（半径只有 5 格）就直接朝 sectors 指的那一格硬走一次。
 * 返回 { ok, pos, reason }。
 */
function* enterOnDoorSignal(ctx, sig, cfg) {
  const raw0 = ctx.raw() || {};
  const here0 = posOf(raw0);
  const dist = Math.max(1, num(sig.dist, 1));
  const kindText = sig.kind === "window" ? "窗" : "门";

  yield ctx.emit(
    "sectors 报" + dirText(sig.dir) + " " + round1(dist) + " 格有" + kindText + "，走过去",
    "act"
  );

  yield* walkToward(ctx, sig.dir, Math.max(0, dist - DOOR_REACH), cfg);
  if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };

  const raw1 = ctx.raw() || {};
  if (insideOf(raw1)) return { ok: true, pos: posOf(raw1) };

  const floor = floorOf(raw1, cfg.floor);
  const picks = pickDoorCandidates(raw1, floor, cfg);
  for (const row of picks) {
    const result = yield* enterThroughRow(ctx, row, cfg);
    if (result.ok) return result;
    if (cfg.aborted || cfg.timedOut) return { ok: false, reason: "半路收工" };
    yield ctx.emit(
      "那扇" + (kindOf(row) === "window" ? "窗" : "门") + "进不去（" + String(result.reason || "没辙") + "），看下一扇",
      "warn"
    );
  }

  // doors 快照还是空的（或全被筛掉）：sectors 已经指明方位与距离，直接朝那一格硬走。
  const unit = lib.unitVector(sig.dir);
  const goal = {
    x: Math.round(here0.x + unit.x * (dist + 1)),
    y: Math.round(here0.y + unit.y * (dist + 1))
  };
  const z = floorOf(ctx.raw() || {}, floor);
  yield ctx.call("nav_goto", {
    x: goal.x,
    y: goal.y,
    z: z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: ENTER_MS
  });
  cfg.steps += 1;
  const inside = yield* waitInside(ctx, ENTER_ROUNDS);
  if (inside) return { ok: true, pos: posOf(ctx.raw() || {}) };
  return { ok: false, reason: "门窗快照是空的，硬走也没进屋" };
}

/* ── 每走几格就回读一次的采样 ───────────────────────────────── */

/**
 * 回读这一帧：先吃室内外切换点（唯一能在大范围里提前发现入口的信号），
 * 再吃门窗信号。命中并真的进屋了就把 ctx.done 的结果返回出去，由调用方直接 return。
 */
function* survey(ctx, raw, cfg) {
  const scan = scanSectors(raw);

  // 一、室内外切换点：认方位、认距离，走到跟前落进去。
  let toggle = null;
  for (const one of scan.toggles) {
    const key = one.dir + "@" + Math.round(one.dist);
    if (cfg.toggleKeys[key] !== true) cfg.toggleKeys[key] = true;
    if (cfg.dead[one.dir] === true) continue;
    if (num(cfg.toggleTries[key], 0) >= TOGGLE_TRIES) continue;
    if (toggle === null || one.dist < toggle.dist) toggle = one;
  }

  if (toggle !== null) {
    const key = toggle.dir + "@" + Math.round(toggle.dist);
    cfg.toggleTries[key] = num(cfg.toggleTries[key], 0) + 1;
    const result = yield* enterOnToggleSignal(ctx, toggle, cfg);
    if (result.ok) {
      const at = result.pos || posOf(ctx.raw() || {});
      return ctx.done(
        "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 从室外进了室内（sectors 报" +
          dirText(toggle.dir) + " " + round1(toggle.dist) + " 格有室内外切换点）；" + finishText(cfg, ctx.raw())
      );
    }
    if (cfg.aborted || cfg.timedOut) return null;
    cfg.dead[toggle.dir] = true;
    cfg.deadCount = num(cfg.deadCount, 0) + 1;
    yield ctx.emit(
      "那个切换点没进去（" + String(result.reason || "没挪动") + "），这一边先记下，接着找",
      "warn"
    );
  }

  // 三、门窗信号：取最近的一处门或窗。
  let entry = null;
  for (const one of scan.entrances) {
    const key = one.dir + "@" + Math.round(one.dist) + (one.kind === "window" ? "W" : "D");
    if (cfg.doorKeys[key] !== true) cfg.doorKeys[key] = true;
    if (cfg.dead[one.dir] === true) continue;
    if (entry === null || one.dist < entry.dist) {
      entry = { dir: one.dir, dist: one.dist, kind: one.kind };
    }
  }

  if (entry !== null) {
    const result = yield* enterOnDoorSignal(ctx, entry, cfg);
    if (result.ok) {
      const at = result.pos || posOf(ctx.raw() || {});
      return ctx.done(
        "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 从室外进了室内（sectors 报" +
          dirText(entry.dir) + " " + round1(entry.dist) + " 格有" +
          (entry.kind === "window" ? "窗" : "门") + "）；" + finishText(cfg, ctx.raw())
      );
    }
    if (cfg.aborted || cfg.timedOut) return null;
    cfg.dead[entry.dir] = true;
    cfg.deadCount = num(cfg.deadCount, 0) + 1;
    yield ctx.emit("那个入口没进去（" + String(result.reason || "没辙") + "），接着找", "warn");
  }

  return null;
}

/* ── 收尾报告 ───────────────────────────────────────────────── */

function finishText(cfg, raw) {
  const end = posOf(raw || {});
  const start = cfg.startPos;
  const parts = [];
  parts.push("走了 " + cfg.legsDone + " 段、共 " + Math.round(cfg.walked) + " 格");
  parts.push(
    "从 (" + Math.round(start.x) + "," + Math.round(start.y) + ") 到 (" +
      Math.round(end.x) + "," + Math.round(end.y) + ")"
  );
  parts.push(
    "见到 " + Object.keys(cfg.toggleKeys).length + " 个 indoorOutdoorToggle 信号、" +
      Object.keys(cfg.doorKeys).length + " 个门窗信号"
  );
  if (num(cfg.deadCount, 0) > 0) parts.push("顶不进去 " + Math.round(num(cfg.deadCount, 0)) + " 个方向");
  return parts.join("，");
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const cfg = {
    maxLegs: Math.max(1, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS))),
    tilePerLeg: Math.max(3, Math.round(num(options.tilePerLeg, DEFAULT_TILE_PER_LEG))),
    maxMs: Math.max(5000, num(options.maxMs, DEFAULT_MAX_MS)),
    abortDist: Math.max(0.5, num(options.abortDist, ABORT_DIST)),
    warnDist: Math.max(1, num(options.warnDist, WARN_DIST)),
    needsLevel: Math.min(1, Math.max(0.1, num(options.needsLevel, NEEDS_LEVEL))),
    floor: 0,
    startTick: null,
    steps: 0,
    maxSteps: 0,
    walked: 0,
    legsDone: 0,
    deadCount: 0,
    toggleKeys: {},
    doorKeys: {},
    toggleTries: {},
    triedDoors: {},
    dead: {},
    buckets: {},
    lastDir: "",
    warned: false,
    needsFood: false,
    aborted: false,
    abortDistance: Infinity,
    timedOut: false,
    startPos: { x: 0, y: 0 },
    box: { minX: 0, maxX: 0, minY: 0, maxY: 0 }
  };
  cfg.maxSteps = Math.max(20, cfg.maxLegs * (cfg.tilePerLeg + 8) + 20);

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，找入口这趟不出发");

  cfg.floor = floorOf(first, 0);
  cfg.startPos = posOf(first);
  cfg.box = {
    minX: Math.round(cfg.startPos.x),
    maxX: Math.round(cfg.startPos.x),
    minY: Math.round(cfg.startPos.y),
    maxY: Math.round(cfg.startPos.y)
  };
  markBucket(cfg, cfg.startPos);

  const startTick = Number(first.tick);
  cfg.startTick = Number.isFinite(startTick) && startTick > 0 ? startTick : null;

  const startNear = nearestZombie(first);
  if (startNear < cfg.abortDist) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，找入口不出发");
  }
  refreshNeeds(cfg, first);

  yield ctx.emit(
    "找入口：从 (" + cfg.box.minX + "," + cfg.box.minY + ") 第 " + cfg.floor +
      " 层起步，每 " + cfg.tilePerLeg + " 格回读一次 sectors，只认 indoorOutdoorToggleDist 指的方位",
    "act"
  );
  if (insideOf(first)) {
    yield ctx.emit("起步就在室内，这趟从屋里往外找下一个入口", "warn");
  }
  if (Number.isFinite(startNear) && startNear < cfg.warnDist) {
    yield ctx.emit("附近 " + metres(startNear) + " 米有僵尸，边走边看着", "warn");
    cfg.warned = true;
  }
  if (cfg.needsFood) {
    yield ctx.emit("又饿又渴（过了 " + cfg.needsLevel + "），顺路朝有箱子的那边走", "warn");
  }

  for (let leg = 0; leg < cfg.maxLegs; leg += 1) {
    if (cfg.steps >= cfg.maxSteps) break;
    if (timeUp(cfg, ctx.raw() || {})) {
      cfg.timedOut = true;
      break;
    }

    const gate = yield* threatGate(ctx, cfg);
    if (gate.abort) break;

    const legRaw = ctx.raw() || {};
    cfg.floor = floorOf(legRaw, cfg.floor);
    refreshNeeds(cfg, legRaw);

    const pick = chooseLegDir(legRaw, cfg, false);
    if (!pick) {
      yield ctx.emit("八个方向都堵死了，这一片进不去", "warn");
      break;
    }
    cfg.lastDir = pick.dir;

    const from = posOf(legRaw);
    yield ctx.emit(
      "第 " + (leg + 1) + " 段：向" + dirText(pick.dir) + "走 " + cfg.tilePerLeg +
        " 格（" + whyText(pick.why) + "）",
      "act"
    );

    let along = 0;
    let bumps = 0;
    let blocked = false;

    while (along < cfg.tilePerLeg - 0.5) {
      if (cfg.steps >= cfg.maxSteps) break;
      if (timeUp(cfg, ctx.raw() || {})) {
        cfg.timedOut = true;
        break;
      }
      const inner = yield* threatGate(ctx, cfg);
      if (inner.abort) break;

      const move = yield* moveChunk(ctx, pick.dir, Math.min(CHUNK, cfg.tilePerLeg - along), cfg);
      if (!move.ok) {
        bumps += 1;
        if (bumps >= BLOCK_LIMIT) {
          blocked = true;
          break;
        }
        continue;
      }
      bumps = 0;
      along += move.moved;
      cfg.walked += move.moved;

      const nowRaw = ctx.raw() || {};
      cfg.floor = floorOf(nowRaw, cfg.floor);
      const nowPos = posOf(nowRaw);
      updateBox(cfg.box, nowPos);
      markBucket(cfg, nowPos);

      // 每走一小脚就回读一次：切换点最优先，其次门窗。
      const played = yield* survey(ctx, nowRaw, cfg);
      if (played) return played;
      if (cfg.aborted || cfg.timedOut) break;
    }

    cfg.legsDone = leg + 1;

    // 这一段到底走了多少格，也进覆盖账（避免原地来回）。
    updateBox(cfg.box, posOf(ctx.raw() || {}));
    if (cfg.aborted || cfg.timedOut) break;

    if (blocked) {
      cfg.dead[pick.dir] = true;
      cfg.deadCount = num(cfg.deadCount, 0) + 1;
      yield ctx.emit(
        "往" + dirText(pick.dir) + "被顶住了（这一段只走到 " + Math.round(along) + " 格），换个方向",
        "warn"
      );
      continue;
    }

    const movedNow = lib.distanceBetween(from, posOf(ctx.raw() || {}));
    if (movedNow < 1) {
      cfg.dead[pick.dir] = true;
      cfg.deadCount = num(cfg.deadCount, 0) + 1;
      yield ctx.emit("这一段几乎没挪动，把" + dirText(pick.dir) + "记成走废", "warn");
    }
  }

  if (cfg.aborted) {
    return ctx.done(
      "僵尸贴到 " + metres(cfg.abortDistance) + " 米，找入口放弃；" + finishText(cfg, ctx.raw())
    );
  }
  if (cfg.timedOut) {
    return ctx.done("超时收工；" + finishText(cfg, ctx.raw()));
  }
  const note = cfg.steps >= cfg.maxSteps ? "步数到顶" : "这一段路走完了，sectors 全程没给出切换点";
  return ctx.done(finishText(cfg, ctx.raw()) + "，" + note);
}
