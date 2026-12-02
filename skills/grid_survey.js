/**
 * skills/grid_survey.js —— 割草机式网格普查：长直线横向扫过去，一行一行覆盖，替代小圈扫街。
 *
 * ── 为什么非要换一种走法 ─────────────────────────────────────
 * 现场实测：这一代沿着 y≈5800 的线往东走了 300 多格，sectors 八个方位几乎总有
 * 实心墙 / 矮栅栏在 2~20 格内，说明人一直在穿被矮栏围起来的农田和牧区；
 * 可 doors 与 containers 的计数**全程是 0**，landmarks 也是 0。
 * 不是那一带真的没有门，而是门快照只有贴身 5 格才列出来 ——
 * 一次手动走 40~60 格，整段路上经过的每一扇门都落在采样间隙里，一格都没被记下来。
 *
 * 所以这里换的是**采样密度**与**路线形状**：
 *   · 路线是割草机：沿当前朝向直走 legTiles（默认 40）格，走完垂直于前进方向平移
 *     rowSpacing（默认 24）格，再**反向**走下一段，形成矩形覆盖，绝不原路折返空跑；
 *   · 每走 sampleEvery（默认 3）格就回读一次快照的 doors + containers。
 *     门快照半径 5 格、采样间距 3 格，两者叠加就不会有门从缝隙里漏过去；
 *   · doors 一非空就 nav_approach 到最近那扇门、door_toggle(open)、nav_goto 进屋，
 *     再用 state.isOutside / roomName 验收「真的进来了」，报「在 (x,y) 找到入口」；
 *   · containers 里有带物品的箱子同样报出来并走过去（这趟的目标是找到入口，
 *     不是当场把箱子搬空 —— 搬货交给 enter_and_loot / house_raid）。
 *
 * ── 几条硬规矩 ───────────────────────────────────────────────
 * 一、**z 永远取 state.z 的真实值**，每次移动前重新读一次。写死 0 的老账本仓记过两次：
 *    人在 z=1 的楼里，导航却被带到地面层，整趟跑在另一栋楼上，还反复撞「实心外墙」。
 * 二、**速度恒为慢走（run:false）**：赤脚磨伤时跑起来甩不掉僵尸，只会把脚伤跑得更烂。
 * 三、**僵尸分两档**：abortDist（默认 2 米）内放弃整趟；2~6 米照常走、只提醒一句。
 *    为了不刷屏，跨越这条线时只提醒一次。
 * 四、**被墙挡住就换轴**：一次移动没走成先补一次 nav_goto；连续两次没走成才算
 *    「这一侧走不通」，于是换一条轴继续割（轴与轴是 90°），绝不在墙角反复顶同一脚。
 *    换轴次数封顶（MAX_SWITCHES），免得两条轴都被顶住时绕到天亮。
 * 五、**总步数封顶**：每下发一次移动意图记一步，到 maxSteps 就收工，收尾如实报
 *    「走了 N 段、覆盖 (x1,y1) 到 (x2,y2)，见到 M 个门、K 个容器」。
 * 六、移动一律回读坐标：桥回的 ok 只代表「意图被接受」，量不到位移就是没走成。
 *    等待统一走 lib.waitUntil（只打浮字、不碰身体），不会把正在跑的移动顶掉。
 *
 * ── 关于 lib 的用法 ─────────────────────────────────────────
 * lib 是扁平命名空间：这里只用 lib.asList / lib.unitVector / lib.distanceBetween /
 * lib.bearingBetween / lib.waitUntil 这种扁平调用，不碰任何 lib.xxx.* 的子命名空间。
 * 门窗的挑选判据按同一套硬规矩在本地实现：被钉死的、锁着没钥匙的、别的楼层的都不去顶
 * （带锁的门基本等于此路不通，这条账记在 lib/doors.js 里）。
 */

export const SKILL_META = {
  name: "grid_survey",
  description:
    "Mow a rectangle instead of walking small circles: walk legTiles (default 40) in the current " +
    "heading, re-reading doors and containers every sampleEvery (default 3) tiles — the door " +
    "snapshot only reaches 5 tiles, so a 40-60 tile leg otherwise walks past every door without " +
    "ever sampling one. Then shift rowSpacing (default 24) sideways and walk the next leg in the " +
    "opposite direction, so rows cover a rectangle and nothing is retraced. Any usable door or " +
    "climbable window is approached, opened and entered, and the run ends with 'entrance found at " +
    "(x,y)'; containers that still hold items are reported and walked to as well. Two blocked moves " +
    "switch the mowing axis by 90° instead of grinding into the same corner. The floor always comes " +
    "from state.z, speed is always a walk, zombies within 2 m abandon the whole run while 2-6 m is " +
    "ignored, and a hard step cap keeps the report honest: legs walked, area covered, doors and " +
    "containers seen.",
  params: {
    legTiles: "tiles per mowing leg (default 40)",
    rowSpacing: "sideways shift between two legs, i.e. the row width (default 24)",
    legs: "how many legs before stopping (default 12)",
    sampleEvery: "re-read doors + containers every this many tiles (default 3; the door snapshot radius is 5, so 3-tile sampling cannot miss one)",
    maxSteps: "hard cap on movement intents for the whole run (default 420)",
    abortDist: "give up the whole run if a zombie is closer than this, in metres (default 2)",
    warnDist: "mention a nearby zombie once when it is closer than this, without stopping (default 6)"
  }
};

/** 一段 / 一行平移的默认尺度。 */
const DEFAULT_LEG_TILES = 40;
const DEFAULT_ROW_SPACING = 24;
const DEFAULT_LEGS = 12;
const DEFAULT_SAMPLE_EVERY = 3;
const DEFAULT_MAX_STEPS = 420;

/** 门快照的半径是 5 格，斜着看最多 7 格多；8 格以内的入口都值得走一趟。 */
const SAMPLE_REACH = 8;

/** 僵尸红线与提醒线（米）。 */
const ABORT_DIST = 2;
const WARN_DIST = 6;

/** 位移低于这个值就当这一脚没走成。 */
const MIN_MOVED = 0.6;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 14;
/** 一次没走成时补一次落点走法的租约。 */
const GOTO_MS = 14000;
/** 平移一行时单次最多下发多少格（nav_head 能接的尺度）。 */
const SHIFT_HOP = 8;
/** 连续两次没走成才算「这一侧走不通」。 */
const BLOCK_LIMIT = 2;
/** 换轴次数封顶。 */
const MAX_SWITCHES = 4;
/** 进屋等「状态真的翻成室内」最多几回合。 */
const ENTER_ROUNDS = 8;
/** 进屋那一步落点走法的租约。 */
const ENTER_MS = 12000;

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

/** 两条轴各自的正负方位：x 轴东西、y 轴南北（y 向南增大）。 */
const AXIS_DIR = {
  x: { pos: "E", neg: "W" },
  y: { pos: "S", neg: "N" }
};

const OPPOSITE = { N: "S", S: "N", E: "W", W: "E", NE: "SW", SW: "NE", NW: "SE", SE: "NW" };

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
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

/** 距离写成一位小数，方便观众看：4.37 → "4.4"。 */
function metres(distance) {
  if (!Number.isFinite(distance)) return "很近";
  return (Math.round(distance * 10) / 10).toFixed(1);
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

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/** 快照里这一扇门 / 窗的当前状态；找不到就返回 null（门可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/** 覆盖框：把每一次观测到的坐标都吃进矩形里，收尾时报 (x1,y1) 到 (x2,y2)。 */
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

/** 某个方位的净空（格）；没有那个扇区就当作 0（走不通）。 */
function clearOf(raw, dir) {
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
    if (!entry) continue;
    if (String(entry.dir || "").toUpperCase() !== String(dir).toUpperCase()) continue;
    const clear = Number(entry.clearDist);
    return Number.isFinite(clear) ? clear : 0;
  }
  return 0;
}

/** 先割哪条轴：东西向与南北向谁更宽敞就沿谁走。 */
function chooseAxis(raw) {
  const horizontal = clearOf(raw, "E") + clearOf(raw, "W");
  const vertical = clearOf(raw, "N") + clearOf(raw, "S");
  return horizontal >= vertical ? "x" : "y";
}

/** 这条轴上哪个方向更空：+1 取正方位，-1 取反方位。 */
function betterSign(raw, axis) {
  const table = AXIS_DIR[axis] || AXIS_DIR.x;
  return clearOf(raw, table.pos) >= clearOf(raw, table.neg) ? 1 : -1;
}

/** 换一条轴（90°），并按当前扇区重新挑正负方向与平移方向。 */
function switchAxis(cfg, raw) {
  cfg.axis = cfg.axis === "x" ? "y" : "x";
  cfg.forward = betterSign(raw, cfg.axis);
  cfg.shiftSign = betterSign(raw, cfg.axis === "x" ? "y" : "x");
}

/** 第 leg 段的方向：偶数段朝正方位，奇数段反过来 —— 这才是割草机，不是原路折返。 */
function dirOf(cfg, leg) {
  const table = AXIS_DIR[cfg.axis] || AXIS_DIR.x;
  const base = cfg.forward >= 0 ? table.pos : table.neg;
  return leg % 2 === 0 ? base : oppositeOf(base);
}

/** 换行的方向：垂直于前进方向。 */
function shiftDirOf(cfg) {
  const table = AXIS_DIR[cfg.axis === "x" ? "y" : "x"];
  return cfg.shiftSign >= 0 ? table.pos : table.neg;
}

/** 回读位移：桥可能只回执「意图被接受」，所以量到没动就再让几帧。 */
function* settle(ctx, before, rounds) {
  const measured = () => lib.distanceBetween(before, posOf(ctx.raw() || {}));
  if (measured() >= MIN_MOVED) return measured();
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(ctx, () => measured() >= MIN_MOVED, rounds);
    return measured();
  }
  for (let round = 0; round < Math.max(1, Math.round(rounds)); round += 1) {
    yield ctx.emit("", "act");
  }
  return measured();
}

/**
 * 走一脚：nav_head 只给方位（被挡住的永远是那一格，不是那个方向），
 * 没走动才补一次 nav_goto 落点（两道导航护栏显式关掉：贴脸有僵尸时
 * threatGuard 会直接驳回起步，而那正是最该挪窝的时候）。
 * 返回 { ok, moved, via, error }。
 */
function* moveOnce(ctx, dir, span, cfg) {
  const before = posOf(ctx.raw() || {});
  const head = yield ctx.call("nav_head", { dir: dir, dist: span, run: false });
  let moved = yield* settle(ctx, before, SETTLE_ROUNDS);
  let via = "head";
  let error = head && head.ok === true ? "" : String((head && head.error) || "方位没走动");

  if (moved < MIN_MOVED) {
    const here = posOf(ctx.raw() || {});
    const unit = lib.unitVector(dir);
    const floor = floorOf(ctx.raw() || {}, cfg.floor);
    yield ctx.call("nav_goto", {
      x: Math.round(here.x + unit.x * span),
      y: Math.round(here.y + unit.y * span),
      z: floor,
      run: false,
      allowHop: true,
      allowWindow: false,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: GOTO_MS
    });
    moved = yield* settle(ctx, before, SETTLE_ROUNDS);
    via = "goto";
  }

  return { ok: moved >= MIN_MOVED, moved: moved, via: via, error: error };
}

/**
 * 每回合先看威胁：2 米内整趟作废，2~6 米只提醒一次、照常走。
 * 返回 { abort, distance }。
 */
function* threatGate(ctx, cfg) {
  const near = nearestZombie(ctx.raw() || {});
  if (near < cfg.abortDist) return { abort: true, distance: near };
  if (near < cfg.warnDist) {
    if (cfg.warned !== true) {
      cfg.warned = true;
      yield ctx.emit("附近 " + metres(near) + " 米有僵尸，不停，接着走", "warn");
    }
  } else {
    cfg.warned = false;
  }
  return { abort: false, distance: near };
}

/**
 * 读一次样本：这一帧视野里的门 / 窗 / 容器。
 * doors 与 containers 的快照半径本来就只有 5 格，所以「回读快照」就是采样本身。
 * 顺带去重计数（同一个 objectKey / containerKey 只算一次），收尾报「见到 M 个门、K 个容器」。
 */
function readSample(raw, cfg) {
  const floor = floorOf(raw, cfg.floor);
  const rows = lib.asList(((raw || {}).doors || {}).doors);
  const boxes = lib.asList(((raw || {}).containers || {}).containers);

  let entrance = null;
  for (const row of rows) {
    if (!row) continue;
    const key = String(row.objectKey);
    if (cfg.seenDoors[key] !== true) cfg.seenDoors[key] = true;

    if (row.barricaded === true) continue;
    // 锁着又没有对得上的钥匙：一步都不走（带锁的门基本等于此路不通）。
    if (row.locked === true) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (kind === "window" && row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    if (cfg.triedDoors[key] === true) continue;

    const distance = Number(row.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    if (near > SAMPLE_REACH) continue;

    const cand = {
      row: row,
      kind: kind,
      key: key,
      distance: near,
      shut: row.open === true ? 0 : 1
    };
    if (entrance === null || cand.shut < entrance.shut
      || (cand.shut === entrance.shut && cand.distance < entrance.distance)) {
      entrance = cand;
    }
  }

  let loot = null;
  for (const box of boxes) {
    if (!box) continue;
    const key = String(box.containerKey);
    if (cfg.seenBoxes[key] !== true) cfg.seenBoxes[key] = true;
    if (cfg.triedBoxes[key] === true) continue;
    if (box.explored === false) continue;
    const boxZ = Number(box.z);
    if (Number.isFinite(boxZ) && boxZ !== floor) continue;

    const items = lib.asList(box.items);
    const listed = items.length;
    const declared = Math.max(0, Math.round(Number(box.itemCount) || 0));
    const count = listed > 0 ? listed : declared;
    if (count <= 0) continue;

    const distance = Number(box.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    const cand = { box: box, key: key, count: count, distance: near };
    if (loot === null || cand.distance < loot.distance) loot = cand;
  }

  return { entrance: entrance, loot: loot };
}

/**
 * 走到一个入口并真的进去：nav_approach → 开门（或翻窗）→ 走进屋里那一格 →
 * 用 state.isOutside / roomName 验收，不是「桥说 ok」就算到了室内。
 * 返回 { ok, reason }。
 */
function* enterThrough(ctx, cand, cfg) {
  const row = cand.row;
  const floor = floorOf(ctx.raw() || {}, cfg.floor);
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floor;

  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) return { ok: false, reason: "够不到" };

  // 走动这几帧里门的状态可能变了，一律以最新快照为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  if (live.barricaded === true) return { ok: false, reason: "被钉死" };

  if (cand.kind === "window") {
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
      allowWindow: false,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: ENTER_MS
    });
    if (!walked || walked.ok !== true) {
      // 落点被门框吃掉：朝门口硬走一步，方位不挑落点。
      const dir = lib.bearingBetween(posOf(ctx.raw() || {}), goal);
      yield ctx.call("nav_head", { dir: dir, dist: 2, run: false });
    }
  }

  const inNow = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
  if (inNow) return { ok: true, reason: "" };
  return { ok: false, reason: "门开了没迈进去" };
}

/** 收尾那句话：走了几段、覆盖哪块矩形、见到多少门和容器。 */
function surveyText(cfg, box, legCount) {
  const legs = Math.max(0, Math.round(num(legCount, cfg.legsDone)));
  return "走了 " + legs + " 段、覆盖 (" + box.minX + "," + box.minY + ") 到 (" +
    box.maxX + "," + box.maxY + ")，见到 " + Object.keys(cfg.seenDoors).length +
    " 个门、" + Object.keys(cfg.seenBoxes).length + " 个容器";
}

function finishText(cfg, box, note) {
  const parts = [surveyText(cfg, box, cfg.legsDone)];
  if (cfg.switches > 0) parts.push("换轴 " + cfg.switches + " 次");
  if (cfg.bumps > 0) parts.push("被挡 " + cfg.bumps + " 次");
  if (note) parts.push(note);
  return parts.join("，");
}

/**
 * 处理一次采样的结果：门 / 窗优先（这趟就是来找入口的），其次带物品的箱子。
 * 命中就返回 ctx.done(...) 的结果（由调用方直接 return），没命中返回 null 继续走。
 */
function* actOnSample(ctx, sample, cfg, box, legCount) {
  if (sample.entrance) {
    const target = sample.entrance;
    cfg.triedDoors[target.key] = true;
    const tx = Math.round(num(target.row.x, 0));
    const ty = Math.round(num(target.row.y, 0));
    const floor = floorOf(ctx.raw() || {}, cfg.floor);
    yield ctx.emit(
      (target.kind === "window" ? "看到一扇窗 (" : "看到一扇门 (") + tx + "," + ty + ") " +
        Math.round(num(target.distance, 0)) + " 格，走过去",
      "act"
    );
    const result = yield* enterThrough(ctx, target, cfg);
    if (result.ok) {
      updateBox(box, posOf(ctx.raw() || {}));
      return ctx.done(
        "在 (" + tx + "," + ty + ") 找到入口（" + (target.kind === "window" ? "翻窗进去" : "开门进去") +
          "，第 " + floor + " 层）；" + surveyText(cfg, box, legCount + 1)
      );
    }
    yield ctx.emit("这个入口进不去（" + result.reason + "），接着普查", "warn");
  }

  if (sample.loot) {
    const target = sample.loot;
    cfg.triedBoxes[target.key] = true;
    const bx = Math.round(num(target.box.x, 0));
    const by = Math.round(num(target.box.y, 0));
    const floor = floorOf(ctx.raw() || {}, cfg.floor);
    const boxZ = Number.isFinite(Number(target.box.z)) ? Number(target.box.z) : floor;
    yield ctx.emit("看到箱子 (" + bx + "," + by + ") 里有 " + target.count + " 件，走过去", "act");
    const approach = yield ctx.call("nav_approach", { x: bx, y: by, z: boxZ });
    if (approach && approach.ok === true) {
      updateBox(box, posOf(ctx.raw() || {}));
      return ctx.done(
        "在 (" + bx + "," + by + ") 找到带物品的箱子（" + target.count + " 件），已经走到箱子边；" +
          surveyText(cfg, box, legCount + 1)
      );
    }
    yield ctx.emit("箱子够不到，接着普查", "warn");
  }

  return null;
}

/**
 * 走完一段之后平移一行，方向和前进方向垂直；平移本身也采样（那一带同样是新格子）。
 * 返回 { ok, played }：ok 为 false 表示两个方向都推不动（该换轴了），
 * played 非空时调用方要立刻 return 它（在平移路上撞见入口 / 箱子）。
 */
function* shiftRow(ctx, cfg, box, legCount) {
  const shiftDir = shiftDirOf(cfg);
  let shifted = 0;
  let reversed = false;
  const maxHops = Math.ceil(cfg.rowSpacing / MIN_MOVED) + 8;

  for (let hop = 0; hop < maxHops; hop += 1) {
    if (shifted >= cfg.rowSpacing - 0.5) break;
    if (cfg.steps >= cfg.maxSteps) break;

    const gate = yield* threatGate(ctx, cfg);
    if (gate.abort) {
      return {
        ok: false,
        played: ctx.done("僵尸贴到 " + metres(gate.distance) + " 米，整趟普查放弃；" +
          surveyText(cfg, box, legCount))
      };
    }

    const dir = reversed ? oppositeOf(shiftDir) : shiftDir;
    const span = Math.max(1, Math.min(SHIFT_HOP, Math.ceil(cfg.rowSpacing - shifted)));
    const before = posOf(ctx.raw() || {});
    const move = yield* moveOnce(ctx, dir, span, cfg);
    cfg.steps += 1;
    const nowRaw = ctx.raw() || {};
    cfg.floor = floorOf(nowRaw, cfg.floor);

    if (!move.ok) {
      if (!reversed) {
        reversed = true;
        cfg.bumps += 1;
        yield ctx.emit("往" + dirText(shiftDir) + "平移不动，先往反面试", "warn");
        continue;
      }
      return { ok: false, played: null };
    }

    const nowPos = posOf(nowRaw);
    updateBox(box, nowPos);
    shifted += lib.distanceBetween(before, nowPos);

    const played = yield* actOnSample(ctx, readSample(nowRaw, cfg), cfg, box, legCount);
    if (played) return { ok: true, played: played };
  }

  if (shifted >= cfg.rowSpacing - 0.5) {
    yield ctx.emit("第 " + (legCount + 1) + " 段平移完，下一段反向走", "act");
  }
  return { ok: true, played: null };
}

export function* run(params, ctx) {
  const options = params || {};
  const cfg = {
    legTiles: Math.max(4, Math.round(num(options.legTiles, DEFAULT_LEG_TILES))),
    rowSpacing: Math.max(4, Math.round(num(options.rowSpacing, DEFAULT_ROW_SPACING))),
    legs: Math.max(1, Math.round(num(options.legs, DEFAULT_LEGS))),
    sampleEvery: Math.max(1, Math.round(num(options.sampleEvery, DEFAULT_SAMPLE_EVERY))),
    maxSteps: Math.max(10, Math.round(num(options.maxSteps, DEFAULT_MAX_STEPS))),
    abortDist: Math.max(0.5, num(options.abortDist, ABORT_DIST)),
    warnDist: Math.max(1, num(options.warnDist, WARN_DIST)),
    floor: 0,
    axis: "x",
    forward: 1,
    shiftSign: 1,
    switches: 0,
    steps: 0,
    legsDone: 0,
    bumps: 0,
    warned: false,
    seenDoors: {},
    seenBoxes: {},
    triedDoors: {},
    triedBoxes: {}
  };

  const first = ctx.raw() || {};
  cfg.floor = floorOf(first, 0);
  const startPos = posOf(first);
  const box = {
    minX: Math.round(startPos.x),
    maxX: Math.round(startPos.x),
    minY: Math.round(startPos.y),
    maxY: Math.round(startPos.y)
  };

  // 出发前就贴在身上：整趟不值得赌。
  const startNear = nearestZombie(first);
  if (startNear < cfg.abortDist) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，网格普查不出发");
  }

  // 先割哪条轴：按扇区净空挑宽敞的那一条，正负方向也按净空定。
  cfg.axis = chooseAxis(first);
  cfg.forward = betterSign(first, cfg.axis);
  cfg.shiftSign = betterSign(first, cfg.axis === "x" ? "y" : "x");

  yield ctx.emit(
    "网格普查：从 (" + box.minX + "," + box.minY + ") 第 " + cfg.floor + " 层起步，先向" +
      dirText(dirOf(cfg, 0)) + "走 " + cfg.legs + " 段 × " + cfg.legTiles +
      " 格，每 " + cfg.sampleEvery + " 格看一眼门窗，行距 " + cfg.rowSpacing,
    "act"
  );
  if (insideOf(first)) {
    yield ctx.emit("起步时在屋里，出门之后才铺得开", "warn");
  }
  if (Number.isFinite(startNear) && startNear < cfg.warnDist) {
    yield ctx.emit("附近 " + metres(startNear) + " 米有僵尸，边走边看着", "warn");
    cfg.warned = true;
  }

  for (let leg = 0; leg < cfg.legs; leg += 1) {
    if (cfg.steps >= cfg.maxSteps) break;

    const dir = dirOf(cfg, leg);
    const legStartRaw = ctx.raw() || {};
    cfg.floor = floorOf(legStartRaw, cfg.floor);
    const legStart = posOf(legStartRaw);
    const unit = lib.unitVector(dir);
    yield ctx.emit(
      "第 " + (leg + 1) + " 段：向" + dirText(dir) + "走 " + cfg.legTiles + " 格（第 " + cfg.floor + " 层）",
      "act"
    );

    let along = 0;
    let bumps = 0;
    let legBlocked = false;
    const maxHops = Math.ceil(cfg.legTiles / MIN_MOVED) + 8;

    for (let hop = 0; hop < maxHops; hop += 1) {
      if (along >= cfg.legTiles - 0.5) break;
      if (cfg.steps >= cfg.maxSteps) break;

      const gate = yield* threatGate(ctx, cfg);
      if (gate.abort) {
        return ctx.done("僵尸贴到 " + metres(gate.distance) + " 米，整趟普查放弃；" +
          surveyText(cfg, box, leg));
      }

      const span = Math.max(1, Math.min(cfg.sampleEvery, Math.ceil(cfg.legTiles - along)));
      const move = yield* moveOnce(ctx, dir, span, cfg);
      cfg.steps += 1;

      const nowRaw = ctx.raw() || {};
      cfg.floor = floorOf(nowRaw, cfg.floor);

      if (!move.ok) {
        bumps += 1;
        cfg.bumps += 1;
        if (bumps >= BLOCK_LIMIT) {
          legBlocked = true;
          break;
        }
        yield ctx.emit("向" + dirText(dir) + "这一脚没走成，再试一次", "warn");
        continue;
      }
      bumps = 0;

      const nowPos = posOf(nowRaw);
      updateBox(box, nowPos);
      const advanced = (nowPos.x - legStart.x) * unit.x + (nowPos.y - legStart.y) * unit.y;
      if (advanced > along) along = advanced;

      // 采样：门 / 窗 / 带物品的箱子。命中就直接收工报坐标。
      const played = yield* actOnSample(ctx, readSample(nowRaw, cfg), cfg, box, leg);
      if (played) return played;
    }

    cfg.legsDone = leg + 1;

    if (legBlocked) {
      // 这一侧顶到墙了：不要在墙角反复顶，换一条 90° 的轴继续割。
      cfg.switches += 1;
      if (cfg.switches > MAX_SWITCHES) {
        return ctx.done(finishText(cfg, box, "两条轴都被墙顶住，收工"));
      }
      switchAxis(cfg, ctx.raw() || {});
      yield ctx.emit("往" + dirText(dir) + "被顶住了，改向" + dirText(dirOf(cfg, 0)) + "继续", "warn");
      continue;
    }

    if (cfg.steps >= cfg.maxSteps) break;

    const shift = yield* shiftRow(ctx, cfg, box, leg);
    if (shift.played) return shift.played;
    if (!shift.ok) {
      cfg.switches += 1;
      if (cfg.switches > MAX_SWITCHES) {
        return ctx.done(finishText(cfg, box, "平移也出不去，收工"));
      }
      switchAxis(cfg, ctx.raw() || {});
      yield ctx.emit("这一行平移不出去，换条轴继续", "warn");
    }
  }

  const note = cfg.steps >= cfg.maxSteps ? "步数到顶" : "这一片网走完了";
  return ctx.done(finishText(cfg, box, note));
}
