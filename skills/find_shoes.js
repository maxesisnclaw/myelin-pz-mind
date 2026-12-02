/**
 * Coroutine skill: 赤脚的时候去把鞋找来穿上。
 *
 * ── 为什么这条链路必须单独存在 ────────────────────────────────
 * 第 7 代不是被打死的：shoesCondition 全程 null，Foot_L / Foot_R 从 scratched 一路
 * 磨到 woundInfected，Foot_R 局部 health 0。赤脚走路、赤脚跑步，脚就没了。
 * 第 8 代开局又是 barefoot=true、shoesCondition=null —— 同一条死路。
 * 第 22 代把这条死路走完了全程：开局赤脚 100% 血 → 五百多格 → 两脚 health:0 +
 * woundInfected:true → 每回合掉 2~3% 血 → 背包里剩下的四角裤 / 袜带 / 皮带 /
 * 防汗带 / 手上旧绷带贴图**右键菜单里全都没有「撕开衣服」** → 7.7% 归零。
 * 也就是说：找鞋这件事的价值不在「脚疼」，而在「磨穿之前穿上，否则这一世就结束了」。
 *
 * ── 这一版守住的规矩 ─────────────────────────────────────────
 * 1) 挑鞋的判据一行都不重写：槽位认鞋（长袜 base:socks 不算鞋）、磨穿计 0 分、
 *    按耐久比例 / 鞋底厚 / 护甲 / 破洞排序，全部来自 lib/dressing（shoeScore / bestShoeOf /
 *    shoeState 在软仓里是扁平导出的，直接 lib.shoeScore(...) 调用）。
 *    这里只多决定一件事：先跑哪个容器、以及要不要进屋。
 * 2) **默认半径 40 格**（第 22 代）：16 格在这片荒地里实测永远是「附近没有鞋」。
 *    那不是没鞋，是半径不对 —— 赤脚走 40 格换一双鞋，比赤脚走五百格换一条命划算。
 * 3) 先近后远：背包里已有的（不用走路）最优先，其余按容器距离升序，
 *    同一距离里先挑更扛磨的那双。
 * 4) **周边 doors / containers 全为空时不许收工**（第 22 代）：这种「快照一片空白」
 *    的地方只在两种情况下出现 —— 纯野地，或者人站在楼外面、门窗与家具都在采样半径之外。
 *    后一种情况靠 sectors 的 **indoorOutdoorToggleDist**（「走到这一格会从室外变室内」）
 *    来救：朝那个方位走过去、落进那一格、回读 state.isOutside 验收，进屋之后重扫容器。
 *    sectors 没有切换点时才退回 doorDist / windowDist；实在没有信号才如实收工。
 * 5) 搬运和穿戴都是异步的（ISInventoryTransferAction / ISWearClothing 要几帧才落地）：
 *    桥说 accepted 只代表意图被接受。所以每一笔都**重新下发 + 重新回读**，
 *    回读用 lib.waitUntil（只打空浮字、零身体意图，不会把正在跑的动作顶掉），
 *    绝不拿一帧快照就宣布「穿上了」。
 * 6) 没有鞋就说没有：附近 0 双、够不到、搬不动、穿不上，四种情况分开如实回报，
 *    不许把「拿在手上没穿上」说成「穿好了」。
 *
 * 全部动作走 ctx.call，步数封顶；威胁、流血之类的打断交给 reflex/guard，
 * 技能自己不发保命意图（那会把 guard 正在下的令顶掉）。
 * 移动一律 run:false：赤脚跑起来只会把脚磨得更快，而这一趟的目的就是保脚。
 */

export const SKILL_META = {
  name: "find_shoes",
  description:
    "Walk to the nearest container holding wearable shoes, take them, wear them, and confirm by re-reading " +
    "shoesCondition. The default search radius is 40 tiles, because in open ground a 16-tile radius never " +
    "sees a house. When the doors and containers snapshots are both empty it does not give up: it scans the " +
    "eight sectors for an indoorOutdoorToggleDist / doorDist / windowDist, walks that bearing, sends a " +
    "landing nav_goto with allowWindow, confirms state.isOutside actually flipped, and only then re-scans the " +
    "containers for shoes. Every movement is a walk, every transfer is re-issued and read back, and the " +
    "report always separates 'never had shoes nearby' from 'had shoes but could not get them on'.",
  params: {
    maxDist: "container search radius in tiles (default 40)",
    tries: "how many times to re-issue a failed wear attempt (default 3)",
    enterBuildings: "use sectors to walk into a house and look inside when nothing is in reach (default true)"
  }
};

/** 身体动作的硬上限：走过去、进屋、拿起、穿上、重试全算在内。 */
const STEP_LIMIT = 48;
/** 一趟的时间上限（毫秒）：靠 raw.tick 判断，读不到就不设限。 */
const DEFAULT_MAX_MS = 240000;
/** 一次搬运 / 穿戴落地要几帧，回读允许等这么多回合。 */
const CONFIRM_ROUNDS = 8;
/** 重催同一笔之后的再等待。 */
const RETRY_ROUNDS = 4;
/** 进屋之后等容器快照落地的回合数。 */
const CONTAINER_ROUNDS = 8;

/**
 * 默认搜索半径（第 22 代：从 8 放宽到 40）。
 * 现场：doors=0、containers=0、landmarks=0 的荒地里，16 格永远是「附近没有鞋」。
 */
const DEFAULT_RADIUS = 40;

/** 单次 nav_head 最多几格：超过 20 格时桥经常立刻回 arrived 却几乎没位移。 */
const CHUNK = 10;
/** 位移低于这个值就当这一脚没走成。 */
const MIN_MOVED = 0.6;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 14;
/** 进屋那一步的租约与等待回合。 */
const ENTER_MS = 12000;
const ENTER_ROUNDS = 8;
/** 落点兜底走法的租约。 */
const GOTO_MS = 14000;
/** 朝门窗信号走到几格内，再近距离操作。 */
const DOOR_REACH = 2;
/** 进屋最多试几个入口（切换点 / 门窗各算一个）。 */
const ENTRANCE_TRIES = 3;
/** 进屋这一段自己的步数上限：不许把「找鞋」变成一次没有尽头的远征。 */
const INDOOR_STEP_LIMIT = 22;

/** 方位中文，只给浮字用。 */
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

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
}

function itemsOf(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function boxesOf(raw) {
  return lib.asList(((raw || {}).containers || {}).containers);
}

function doorsOf(raw) {
  return lib.asList(((raw || {}).doors || {}).doors);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "一双鞋");
}

function weightOf(item) {
  const value = Number(lib.weightOf(item));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 真实负重：优先读角色本体，读不到就退回调用方给的估值。 */
function liveWeight(raw, fallback) {
  const weight = Number(((raw || {}).state || {}).inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

function errorOf(result, previous, fallback) {
  if (result && result.error) return String(result.error);
  return previous || fallback;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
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

/* ── 脚上到底穿上这双了没有 ─────────────────────────────────── */

/**
 * 主判据是回读 state.shoesCondition（引擎对「脚上有没有鞋」的唯一说法）：
 *   —— 有值且 > 0 → 真穿上了；
 *   —— 明写 null → 还是赤脚，别自我安慰；
 *   —— 字段整个缺失 → 退回「这件东西 equipped 了吗」，并让收尾如实说读不到耐久。
 */
function wornNow(raw, itemId) {
  const info = lib.shoeState(raw);
  if (info.known) return info.condition !== null && info.condition > 0;
  for (const item of itemsOf(raw)) {
    if (Number(item.id) === Number(itemId) && item.equipped === true) return true;
  }
  return false;
}

/* ── 候选鞋表 ───────────────────────────────────────────────── */

/**
 * 候选鞋表，按「先近后远」排。
 * 背包里已有的 distance 记 0（不用走路）；每个容器只出它里面最扛磨的那双，
 * 免得为了同一格容器里的两双破鞋多跑一趟。磨穿的鞋在 shoeScore 里已经是 0 分，进不来。
 */
function shoeCandidates(raw, maxDistance) {
  const out = [];

  const onHand = lib.bestShoeOf(itemsOf(raw));
  if (onHand) {
    out.push({ item: onHand.item, score: onHand.score, from: "inventory", box: null, distance: 0 });
  }

  for (const box of boxesOf(raw)) {
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > maxDistance) continue;
    if (box.explored === false) continue;
    const best = lib.bestShoeOf(lib.asList(box.items));
    if (!best) continue;
    const item = best.item;
    // 背包里那双已经从「手里」报过名了，别再走一趟同一件。
    if (onHand && Number(item.id) === Number(onHand.item.id)) continue;
    out.push({
      item: item,
      score: best.score,
      from: box.containerKey,
      box: box,
      distance: Number.isFinite(distance) ? distance : Number.MAX_SAFE_INTEGER
    });
  }

  out.sort((left, right) => {
    if (left.distance !== right.distance) return left.distance - right.distance;
    return right.score - left.score; // 同一距离：先穿更扛磨的那双
  });
  return out;
}

/* ── 进屋搜鞋：sectors 是唯一向导 ────────────────────────────── */

/**
 * 扫八个方向，把「室内外切换点」与「门窗」两种信号摊平出来。
 * 这两个字段就是进屋这一步的全部向导：非 null 才有意义，null 表示范围内没有。
 */
function scanSectors(raw) {
  const toggles = [];
  const entrances = [];
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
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
  toggles.sort((left, right) => left.dist - right.dist);
  entrances.sort((left, right) => left.dist - right.dist);
  return { toggles: toggles, entrances: entrances };
}

/**
 * 这一帧值不值得为「进屋」花一趟。
 * 硬条件（第 22 代）：周边 doors 与 containers 全为空 —— 这种地方只有两种解释，
 * 纯野地，或者门窗家具都在采样半径之外，而人就站在楼外面。两种情况都该先找门。
 * 放宽条件：sectors 已经报出切换点 / 门窗信号，那就顺手进去看看（鞋在卧室衣柜里）。
 */
function indoorsPlan(raw) {
  const scan = scanSectors(raw);
  const doors = doorsOf(raw).length;
  const boxes = boxesOf(raw).length;
  const empty = doors === 0 && boxes === 0;
  return {
    empty: empty,
    doors: doors,
    boxes: boxes,
    toggles: scan.toggles,
    entrances: scan.entrances,
    worth: empty || scan.toggles.length > 0 || scan.entrances.length > 0
  };
}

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

/** 一步身体动作都要过步数闸门：超了就不再下发，也不再假装还在干活。 */
function* call(ctx, cfg, name, args) {
  if (cfg.left <= 0) return { ok: false, error: "步数用尽" };
  cfg.left -= 1;
  return yield ctx.call(name, args);
}

/** 走一小脚（不超过 CHUNK 格）：没走动就重发，再不行补一次 nav_goto 落点。 */
function* moveChunk(ctx, cfg, dir, want) {
  const take = Math.min(CHUNK, Math.max(1, Math.round(num(want, 1))));
  const before = posOf(ctx.raw() || {});
  let moved = 0;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt === 2) {
      const here = posOf(ctx.raw() || {});
      const unit = lib.unitVector(dir);
      yield* call(ctx, cfg, "nav_goto", {
        x: Math.round(here.x + unit.x * take),
        y: Math.round(here.y + unit.y * take),
        z: floorOf(ctx.raw() || {}, 0),
        run: false,
        allowHop: true,
        allowWindow: false,
        threatGuard: false,
        bleedGuard: false,
        arrivalRadius: 1,
        timeoutMs: GOTO_MS
      });
    } else {
      yield* call(ctx, cfg, "nav_head", {
        dir: dir,
        dist: take,
        run: false,
        threatGuard: false,
        bleedGuard: false
      });
    }
    moved = yield* settle(ctx, before, SETTLE_ROUNDS);
    if (moved >= MIN_MOVED) return { ok: true, moved: moved };
  }
  return { ok: false, moved: 0 };
}

/** 朝一个方位走 tiles 格，每脚都回读坐标。返回实际走了几格。 */
function* walkToward(ctx, cfg, dir, tiles) {
  let left = Math.max(0, num(tiles, 0));
  let walked = 0;
  let stuck = 0;
  while (left > 0.5) {
    if (cfg.left <= 0) break;
    if (insideOf(ctx.raw() || {})) break;
    const move = yield* moveChunk(ctx, cfg, dir, Math.min(CHUNK, left));
    if (!move.ok) {
      stuck += 1;
      if (stuck >= 2) break;
      continue;
    }
    stuck = 0;
    left -= move.moved;
    walked += move.moved;
  }
  return walked;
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

/** 进屋之后等容器快照落地（容器也走同一份快照，进屋那几帧可能还是空的）。 */
function* waitContainers(ctx, rounds) {
  if (boxesOf(ctx.raw() || {}).length > 0) return true;
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => boxesOf(ctx.raw() || {}).length > 0, rounds);
  }
  return boxesOf(ctx.raw() || {}).length > 0;
}

/** 门窗快照里这一层值得试的行（被钉死 / 锁着 / 别的楼层一律跳过）。 */
function doorCandidates(raw, floor) {
  const out = [];
  for (const row of doorsOf(raw)) {
    if (!row) continue;
    if (row.barricaded === true) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (kind === "door" && row.locked === true) continue;
    if (kind === "window" && row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    out.push(row);
  }
  out.sort((left, right) => num(left.distance, 99) - num(right.distance, 99));
  return out;
}

/** 走到一扇门 / 窗并真的进去；能进去返回 true。 */
function* enterThroughRow(ctx, cfg, row) {
  const kind = kindOf(row);
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(ctx.raw() || {}, 0);

  const approach = yield* call(ctx, cfg, "nav_approach", {
    x: Number(row.x),
    y: Number(row.y),
    z: z
  });
  if (!approach || approach.ok !== true) return false;

  if (kind === "window") {
    let climb = yield* call(ctx, cfg, "climb_window", { objectKey: row.objectKey });
    if (!climb || climb.ok !== true) {
      yield* call(ctx, cfg, "door_toggle", { objectKey: row.objectKey, op: "open" });
      climb = yield* call(ctx, cfg, "climb_window", { objectKey: row.objectKey });
    }
    if (!climb || climb.ok !== true) return false;
  } else {
    if (row.open !== true) {
      const opened = yield* call(ctx, cfg, "door_toggle", { objectKey: row.objectKey, op: "open" });
      if (!opened || opened.ok !== true) return false;
    }
    const square = row.insideSquare;
    const goal = square && Number.isFinite(Number(square.x)) && Number.isFinite(Number(square.y))
      ? {
        x: Math.round(Number(square.x)),
        y: Math.round(Number(square.y)),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z
      }
      : { x: Math.round(Number(row.x)), y: Math.round(Number(row.y)), z: z };
    yield* call(ctx, cfg, "nav_goto", {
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
  }

  return (yield* waitInside(ctx, ENTER_ROUNDS)) === true;
}

/**
 * 按 sectors 的指引进屋。顺序：
 *   一、室内外切换点（最近的那个先试）：走到「该距离 - 1」格，
 *       再 nav_goto 落进那一格（allowWindow true），回读 isOutside 验收；
 *       落点被门吃掉时朝同一方位再顶两格。
 *   二、门窗信号：走到 2 格内，doors 快照里有行就 nav_approach + 开门 / 翻窗 +
 *       走进屋里；快照是空的（采样缝隙）就直接朝 sectors 指的那一格硬走一次。
 *   三、都没有：如实返回没进去。
 * 返回 { ok, how, note }。
 */
function* enterIndoors(ctx, cfg, plan) {
  const startRaw = ctx.raw() || {};
  if (insideOf(startRaw)) return { ok: true, how: "already_inside", note: "起步就在室内" };

  let tried = 0;

  for (const sig of plan.toggles) {
    if (tried >= ENTRANCE_TRIES || cfg.left <= 0) break;
    tried += 1;
    const raw0 = ctx.raw() || {};
    const here = posOf(raw0);
    const floor0 = floorOf(raw0, 0);
    const unit = lib.unitVector(sig.dir);

    yield ctx.emit(
      "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格会从室外变室内，走过去看看",
      "act"
    );

    yield* walkToward(ctx, cfg, sig.dir, Math.max(0, sig.dist - 1));
    if (insideOf(ctx.raw() || {})) {
      const at = posOf(ctx.raw() || {});
      return { ok: true, how: "toggle", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
    }

    yield* call(ctx, cfg, "nav_goto", {
      x: Math.round(here.x + unit.x * (sig.dist + 1)),
      y: Math.round(here.y + unit.y * (sig.dist + 1)),
      z: floorOf(ctx.raw() || {}, floor0),
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: ENTER_MS
    });

    if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
      const at = posOf(ctx.raw() || {});
      return { ok: true, how: "toggle", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
    }

    yield* call(ctx, cfg, "nav_head", {
      dir: sig.dir,
      dist: 2,
      run: false,
      threatGuard: false,
      bleedGuard: false
    });
    if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
      const at = posOf(ctx.raw() || {});
      return { ok: true, how: "toggle", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
    }
    yield ctx.emit("那个切换点没进去，换下一处", "warn");
  }

  for (const sig of plan.entrances) {
    if (tried >= ENTRANCE_TRIES || cfg.left <= 0) break;
    tried += 1;
    const raw0 = ctx.raw() || {};
    const here = posOf(raw0);
    const floor0 = floorOf(raw0, 0);
    const unit = lib.unitVector(sig.dir);
    const kindText = sig.kind === "window" ? "窗" : "门";

    yield ctx.emit(
      "sectors 报" + dirText(sig.dir) + " " + round1(sig.dist) + " 格有" + kindText + "，走过去",
      "act"
    );

    yield* walkToward(ctx, cfg, sig.dir, Math.max(0, sig.dist - DOOR_REACH));
    if (insideOf(ctx.raw() || {})) {
      const at = posOf(ctx.raw() || {});
      return { ok: true, how: "door", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
    }

    // 快照里有门窗行：近距离操作它，比硬走可靠。
    for (const row of doorCandidates(ctx.raw() || {}, floorOf(ctx.raw() || {}, floor0))) {
      if (cfg.left <= 0) break;
      if (kindOf(row) !== sig.kind) continue;
      if ((yield* enterThroughRow(ctx, cfg, row)) === true) {
        const at = posOf(ctx.raw() || {});
        return { ok: true, how: "door", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
      }
    }

    // 快照是空的（门窗的采样半径只有几格）：sectors 已经指明方位与距离，直接朝那一格硬走。
    yield* call(ctx, cfg, "nav_goto", {
      x: Math.round(here.x + unit.x * (sig.dist + 1)),
      y: Math.round(here.y + unit.y * (sig.dist + 1)),
      z: floorOf(ctx.raw() || {}, floor0),
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: ENTER_MS
    });
    if ((yield* waitInside(ctx, ENTER_ROUNDS)) === true) {
      const at = posOf(ctx.raw() || {});
      return { ok: true, how: "door", note: "在 (" + Math.round(at.x) + "," + Math.round(at.y) + ") 进了室内" };
    }
    yield ctx.emit("那处" + kindText + "没进得去，换下一处", "warn");
  }

  return { ok: false, how: "none", note: "sectors 没给出能用的入口" };
}

/* ── 拿 + 穿 ────────────────────────────────────────────────── */

/**
 * 把清单里的鞋一双双试过去：走过去 / 拿起来 / 穿上，每一步都回读验收。
 * rec 是跨趟共享的账：{ carried, lastError, grabbedName, wearAttempts }。
 * 穿上就直接返回 { ok:true, message }，由 run 收尾；一双没穿上返回 { ok:false }。
 */
function* tryWearAll(ctx, cfg, candidates, rec, maxWeight, tries) {
  for (const entry of candidates) {
    if (cfg.left <= 0) break;
    const name = nameOf(entry.item);

    // ── 1) 不在包里就先走过去拿 ─────────────────────────────────
    if (entry.from !== "inventory") {
      const weight = weightOf(entry.item);
      if (rec.carried + weight > maxWeight + 1e-6) {
        rec.lastError = rec.lastError || "负重 " + rec.carried.toFixed(1) + "/" + maxWeight + " 装不下鞋";
        yield ctx.emit("装不下，跳过 " + name, "warn");
        continue;
      }

      const approach = yield* call(ctx, cfg, "nav_approach", {
        x: Number(entry.box.x),
        y: Number(entry.box.y),
        z: Number(entry.box.z)
      });
      if (!approach || approach.ok !== true) {
        rec.lastError = errorOf(approach, rec.lastError, "走不到 " + name);
        yield ctx.emit("够不到 " + name, "miss");
        continue;
      }

      const request = { itemId: entry.item.id, from: entry.from, to: "inventory" };
      const taken = yield* call(ctx, cfg, "transfer_item", request);
      if (!taken || taken.ok !== true) {
        rec.lastError = errorOf(taken, rec.lastError, "没拿起来 " + name);
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      // 搬运是异步的：桥接了单子不等于东西已经在包里，回读允许等。
      let landed = yield* lib.waitUntil(
        ctx,
        () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
        CONFIRM_ROUNDS
      );
      if (!landed) {
        // 重复下达同一笔只是续租，不会多搬一件，只会把路上那次推完。
        const again = yield* call(ctx, cfg, "transfer_item", request);
        if (!again || again.ok !== true) rec.lastError = errorOf(again, rec.lastError, "重催搬运被拒");
        landed = yield* lib.waitUntil(
          ctx,
          () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
          RETRY_ROUNDS
        );
      }
      if (!landed) {
        rec.lastError = rec.lastError || "搬运没落地：" + name;
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      rec.carried = liveWeight(ctx.raw() || {}, rec.carried + weight);
      yield ctx.emit("+1 " + name, "gain");
    }
    if (rec.grabbedName === null) rec.grabbedName = name;

    // ── 2) 穿上；穿戴同样异步，每次重新下发 + 重新回读 ────────────
    let worn = false;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (cfg.left <= 0) break;
      rec.wearAttempts += 1;
      const result = yield* call(ctx, cfg, "wear_item", { itemId: entry.item.id });
      if (!result || result.ok !== true) {
        rec.lastError = errorOf(result, rec.lastError, "穿不上 " + name);
      }
      worn = yield* lib.waitUntil(
        ctx,
        () => wornNow(ctx.raw() || {}, entry.item.id),
        attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS
      );
      if (worn) break;
    }

    if (worn) {
      const info = lib.shoeState(ctx.raw() || {});
      yield ctx.emit("穿上 " + name, "gain");
      if (info.known && info.condition !== null && info.condition > 0) {
        return {
          ok: true,
          message: "穿上了 " + name + "（鞋耐久 " + Math.round(info.condition) + "），脚不再光着"
        };
      }
      return {
        ok: true,
        message: "穿上了 " + name + "，但快照里读不到鞋耐久，磨到什么程度没法确认"
      };
    }

    rec.lastError = rec.lastError || "穿不上 " + name;
    yield ctx.emit("穿不上 " + name, "warn");
  }

  return { ok: false, message: "" };
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const asked = Number(options.maxDist);
  const maxDistance = Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_RADIUS;
  const tries = Math.max(1, Math.round(Number(options.tries) || 3));
  const enterBuildings = options.enterBuildings !== false;

  const startRaw = ctx.raw() || {};
  if ((((startRaw || {}).state || {}).playerDead) === true) {
    return ctx.done("人已经死了，找鞋这趟不出发");
  }

  const startState = startRaw.state || {};
  const before = lib.shoeState(startRaw);

  // 已经穿着能用的鞋就别折腾了（condition 0 = 磨穿，等于赤脚，该换）。
  if (before.known && before.condition !== null && before.condition > 0) {
    return ctx.done("脚上已经有鞋（耐久 " + Math.round(before.condition) + "），不用再找");
  }

  const startTick = Number(startRaw.tick);
  const cfg = {
    left: STEP_LIMIT,
    startTick: Number.isFinite(startTick) && startTick > 0 ? startTick : null,
    maxMs: Math.max(10000, num(options.maxMs, DEFAULT_MAX_MS))
  };
  const maxWeight = Number(startState.maxWeight) || 12;
  const rec = {
    carried: liveWeight(startRaw, 0),
    lastError: "",
    grabbedName: null,
    wearAttempts: 0
  };

  /** 这一趟的时间闸门：读不到 tick 就不设限。 */
  const timeUp = () => {
    if (cfg.startTick === null) return false;
    const tick = Number((ctx.raw() || {}).tick);
    if (!Number.isFinite(tick) || tick <= 0) return false;
    return tick - cfg.startTick >= cfg.maxMs;
  };

  const nearest = nearestZombie(startRaw);
  yield ctx.emit(
    "找鞋：赤脚（" + (before.known ? "shoesCondition=" + String(before.condition) : "快照读不到鞋") +
      "），半径 " + maxDistance + " 格" + (Number.isFinite(nearest) && nearest < 8 ? "，身边有僵尸" : ""),
    "act"
  );

  let candidates = shoeCandidates(startRaw, maxDistance);
  let searchedIndoors = false;
  let indoorNote = "";

  // ── 一条鞋都没看见：先按 sectors 进屋，再收工（第 22 代，16 格教训）──
  if (candidates.length === 0 && enterBuildings) {
    const plan = indoorsPlan(startRaw);
    if (plan.worth) {
      const why = plan.empty
        ? "周边门窗与容器全为空（" + maxDistance + " 格内也没看见鞋）"
        : "半径内没有鞋";
      yield ctx.emit(why + "，按 sectors 的室内外切换点进屋搜鞋", "act");
      const indoorBudget = Math.min(INDOOR_STEP_LIMIT, cfg.left);
      const savedLeft = cfg.left;
      cfg.left = indoorBudget;
      const entered = yield* enterIndoors(ctx, cfg, plan);
      const usedIndoor = indoorBudget - cfg.left;
      cfg.left = savedLeft - usedIndoor;
      searchedIndoors = true;
      indoorNote = entered.note;
      if (entered.ok) {
        yield ctx.emit(indoorNote + "，先看看屋里的柜子和架子", "gain");
        yield* waitContainers(ctx, CONTAINER_ROUNDS);
        candidates = shoeCandidates(ctx.raw() || {}, maxDistance);
        if (candidates.length === 0) {
          yield ctx.emit("屋里能看到的容器里也没有鞋", "warn");
        }
      } else {
        yield ctx.emit("没进得去（" + indoorNote + "）", "warn");
      }
    }
  }

  if (candidates.length === 0) {
    const plan = indoorsPlan(ctx.raw() || {});
    let boxes = 0;
    for (const box of boxesOf(ctx.raw() || {})) {
      const distance = Number(box.distance);
      if (!Number.isFinite(distance) || distance <= maxDistance) boxes += 1;
    }
    const head = maxDistance + " 格内的 " + boxes + " 个容器和背包里都没有能穿的鞋";
    const tail = searchedIndoors
      ? "；sectors 那边也没能进屋（" + indoorNote + "）"
      : (plan.worth ? "；也没来得及进屋" : "；sectors 连室内外切换点都没报");
    return ctx.done("附近没有鞋：" + head + tail);
  }

  // ── 拿 + 穿 ─────────────────────────────────────────────────
  const first = yield* tryWearAll(ctx, cfg, candidates, rec, maxWeight, tries);
  if (first.ok) return ctx.done(first.message);

  // 第一轮一双都没弄上脚：进屋再试一次（屋里往往有成双的鞋）。
  if (!searchedIndoors && enterBuildings && cfg.left > 0 && !timeUp()) {
    const plan = indoorsPlan(ctx.raw() || {});
    if (plan.worth) {
      yield ctx.emit("这一轮没弄上脚，进屋再找一次", "warn");
      const indoorBudget = Math.min(INDOOR_STEP_LIMIT, cfg.left);
      const savedLeft = cfg.left;
      cfg.left = indoorBudget;
      const entered = yield* enterIndoors(ctx, cfg, plan);
      const usedIndoor = indoorBudget - cfg.left;
      cfg.left = savedLeft - usedIndoor;
      searchedIndoors = true;
      indoorNote = entered.note;
      if (entered.ok) {
        yield* waitContainers(ctx, CONTAINER_ROUNDS);
        const indoors = shoeCandidates(ctx.raw() || {}, maxDistance);
        if (indoors.length > 0) {
          const second = yield* tryWearAll(ctx, cfg, indoors, rec, maxWeight, tries);
          if (second.ok) return ctx.done(second.message);
        }
      }
    }
  }

  // ── 收尾：把「到底穿上了没有」和「为什么没穿上」分开说清 ─────
  const after = lib.shoeState(ctx.raw() || {});
  if (after.known && after.condition !== null && after.condition > 0) {
    return ctx.done("脚上有鞋了（耐久 " + Math.round(after.condition) + "）");
  }

  const note = rec.lastError ? "（" + rec.lastError + "）" : "";
  const indoorPart = searchedIndoors ? "，进屋也看过（" + indoorNote + "）" : "";
  if (rec.grabbedName !== null) {
    // 拿在手上但没穿上：如实说，别说成穿好了。
    return ctx.done(
      "拿上了 " + rec.grabbedName + "，但没穿上，脚还是光的" + note
    );
  }
  if (rec.wearAttempts === 0) {
    return ctx.done(
      "附近有 " + candidates.length + " 双鞋，可一双都没拿到手" +
        (cfg.left <= 0 ? "（步数用完了）" : "") + indoorPart + note
    );
  }
  return ctx.done(
    "附近有 " + candidates.length + " 双能穿的鞋，没一双弄到脚上，脚还是光的" + indoorPart + note
  );
}
