/**
 * Coroutine skill: 找一张床，躺下睡觉，直到疲劳降下来。
 *
 * ── 五次弯路（都记在这，别再犯）────────────────────
 * 1) 直接 nav_room("bedroom")：这栋楼的卧室在 z=1，不带楼层会安静地停在 hall，不报错。
 * 2) 把「休息」(onRest) 当成睡觉项：“点了休息但疲劳没变”。
 *    onRest 只是坐下歇着，不推进时间、压不下疲劳 —— 必须算 0 分。
 * 3) 真正的「睡觉」是 ISWorldObjectContextMenu.onSleep，属于 **needs_input** 项：
 *    不带 confirm 会被 409 拒绝，桥于是静默退而选了次优的「休息」。
 * 4) 最要命的一个：想“等一帧”就用 nav_approach 挪一步，
 *    结果这个**移动意图把睡眠动作顶掉了**，recentActions 里全是 ISWaitWhileGettingUp，
 *    人一次次被自己叫起来，疲劳反而从 0.79 涨到 0.82。
 *    这和当初 idle 反射反复关门打断包扎是同一类错误 —— 见 lib/wait.js。
 * 5) 站在原地点扫描一片格子：右键菜单是**按人当前的位置**现算的，
 *    离床 2.5 格开外整棵菜单都是空的，于是把附近每格都误判成“没有床”，
 *    最后报「附近没找到真正能睡觉的床」——不是没床，是没走近。
 *    现场实测：站在 (2154.5,6086.5) 探 (2157,6086)，[1] 只回 submenu header，
 *    [1,1]=休息、[1,2]=睡觉。菜单本身没问题，纯粹是距离。
 *
 * 现在的顺序（顺序本身就是结论）：
 *   候选格 → **先 nav_approach 贴到伸手范围**（失败就换下一格，不扫）
 *          → 到位后测得够近才 menuScan（省探针，也避免用空菜单做判断）
 *          → 一旦扫到 onSleep，**原地**直接点那一项（含 confirm），不再挪动
 *          → 睡眠窗口内用 lib.waitQuiet / waitUntil 静默等待，零身体意图。
 *
 * 已知的床：卧室 (2157,6086,z=1)，菜单路径 [1,2] = onSleep、[1,1] = onRest。
 * 想省探针可以传 knownBed = "2157,6086,1"，会排在最前面先试。
 */

export const SKILL_META = {
  name: "sleep_bed",
  description: "Approach each candidate square first (the world menu only exists within reach), then probe it for onSleep and invoke that entry in place, then wait without touching the body.",
  params: {
    radius: "搜索半径（格），默认 5",
    maxSquares: "最多探查多少格，默认 24",
    reach: "贴近后离目标中心超过这个距离就不扫，默认 2.6 格",
    knownBed: "已知床坐标，形如 \"2157,6086,1\"，优先探查",
    depth: "子菜单最多钻几层，默认 2",
    probes: "每层最多试几个索引，默认 6",
    minThreat: "僵尸近于这个距离就不睡，默认 6",
    rounds: "最多静默等几轮，默认 10"
  }
};

/** menuSleepWants 里 onSleep 拿 20、onRest 只有 1；10 分是“真睡觉”的门槛。 */
const SLEEP_SCORE = 10;

function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

function fatigueOf(raw) {
  return Number(((raw || {}).state || {}).fatigue) || 0;
}

function positionOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0, z: Number(state.z) || 0 };
}

/** "2157,6086,1;2160,6090,1" → [{x,y,z}]。写错就忽略，不要因此整段崩掉。 */
function parseBeds(text, fallbackZ) {
  const out = [];
  const chunks = String(text === undefined || text === null ? "" : text).split(";");
  for (const chunk of chunks) {
    const parts = chunk.split(",");
    if (parts.length < 2) continue;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const z = parts.length > 2 && Number.isFinite(Number(parts[2])) ? Number(parts[2]) : fallbackZ;
    out.push({ x: x, y: y, z: z });
  }
  return out;
}

/**
 * 候选格：已知床 → 自己脚下那一格（人可能正站在床边上）→ 半径内的格子。
 * 全部去重、按到身体的真实距离升序；这样床通常第一两个就试到。
 */
function candidateSquares(px, py, radius, limit, known) {
  const out = [];
  const seen = {};

  const push = (gx, gy) => {
    const key = gx + ":" + gy;
    if (seen[key]) return;
    seen[key] = true;
    out.push({ x: gx, y: gy, dist: Math.hypot(gx + 0.5 - px, gy + 0.5 - py) });
  };

  for (const bed of lib.asList(known)) push(Math.round(bed.x), Math.round(bed.y));
  push(Math.floor(px), Math.floor(py));
  push(Math.round(px), Math.round(py));

  const r = Math.max(1, Math.round(radius));
  const bx = Math.round(px);
  const by = Math.round(py);
  for (let dx = -r; dx <= r; dx += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      if (Math.hypot(dx, dy) > r + 0.5) continue;
      push(bx + dx, by + dy);
    }
  }

  out.sort((a, b) => a.dist - b.dist);
  return out.slice(0, Math.max(1, Math.round(limit)));
}

/** 身体此刻离这一格中心还有多远（格）。用来确认“真的贴到伸手范围内了”。 */
function gapTo(raw, square) {
  const at = positionOf(raw);
  return Math.hypot(square.x + 0.5 - at.x, square.y + 0.5 - at.y);
}

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 5;
  const maxSquares = Number(options.maxSquares) || 24;
  const reach = Number.isFinite(Number(options.reach)) ? Number(options.reach) : 2.6;
  const depth = Number.isFinite(Number(options.depth)) ? Number(options.depth) : 2;
  const probes = Number(options.probes) || 6;
  const minThreat = Number.isFinite(Number(options.minThreat)) ? Number(options.minThreat) : 6;
  const rounds = Number(options.rounds) || 10;

  const startRaw = ctx.raw() || {};
  const start = positionOf(startRaw);
  const fatigueBefore = fatigueOf(startRaw);
  const known = parseBeds(options.knownBed, start.z);

  const threat = nearestZombie(startRaw);
  if (threat < minThreat) {
    return ctx.done("附近 " + threat.toFixed(1) + " 格就有僵尸，睡着太危险");
  }

  yield ctx.emit("疲劳 " + fatigueBefore.toFixed(2) + "，找张床", "act");

  const squares = candidateSquares(start.x, start.y, radius, maxSquares, known);
  let probed = 0;
  let sawRestOnly = false;

  for (const square of squares) {
    if (nearestZombie(ctx.raw() || {}) < minThreat) {
      yield ctx.emit("僵尸靠近了，不睡了", "warn");
      return ctx.done("有僵尸逼近，放弃睡觉");
    }

    // 第一顺位：先靠近。菜单只在伸手范围内才有内容，远处扫等于扫空气。
    const approach = yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: start.z });
    if (!approach || approach.ok !== true) continue;

    // 靠近可能只是“以为到了”，用坐标复核一次；太远就不浪费探针。
    if (gapTo(ctx.raw() || {}, square) > reach) continue;

    const target = lib.menuWorldTarget(square.x, square.y, start.z);
    probed += 1;
    const entries = yield* lib.menuScan(target, ctx, { depth: depth, probes: probes, maxItems: 60 });
    if (entries.length === 0) continue;

    const ranked = lib.menuScore(entries, lib.menuSleepWants, lib.menuSleepRejects);
    const best = ranked[0];
    // 只认真正能推进时间的睡觉项；「休息」压不下疲劳，换下一格。
    if (!best || best.score < SLEEP_SCORE) {
      sawRestOnly = true;
      continue;
    }

    yield ctx.emit("这格有床：" + (best.label || best.fn), "gain");

    // 已经站在伸手范围内了 —— 原地就点，绝不再挪动身体（挪动会顶掉动作）。
    let attempt = yield* lib.menuInvokeEntry(target, ctx, best, { confirm: true });
    if (!attempt.ok && attempt.needsInput) {
      attempt = yield* lib.menuInvokeEntry(target, ctx, best, { confirm: true, inputText: "1" });
    }
    if (!attempt.ok) {
      yield ctx.emit("睡觉没能点下去：" + (attempt.needs || "未知原因"), "warn");
      continue;
    }

    yield ctx.emit("躺下了，安静等它睡过去", "act");

    // 关键：等待期间**绝不下发身体意图**，否则会把自己从床上叫起来。
    const settled = yield* lib.waitUntil(
      ctx,
      () => {
        const raw = ctx.raw() || {};
        return lib.isAsleep(raw) || fatigueOf(raw) < fatigueBefore - 0.02;
      },
      rounds,
      () => nearestZombie(ctx.raw() || {}) < 3
    );

    const endRaw = ctx.raw() || {};
    const after = fatigueOf(endRaw);
    if (settled) {
      yield ctx.emit("睡上了，疲劳 " + fatigueBefore.toFixed(2) + "→" + after.toFixed(2), "gain");
      return ctx.done("在 " + square.x + "," + square.y + " 睡下，疲劳降到 " + after.toFixed(2));
    }
    if (nearestZombie(endRaw) < 3) {
      yield ctx.emit("睡着时僵尸贴脸，得醒", "warn");
      return ctx.done("刚躺下就有僵尸靠近，醒了");
    }
    return ctx.done("点下了 onSleep、也静默等了，但疲劳没降（" + after.toFixed(2) + "），需要别的条件");
  }

  if (sawRestOnly) return ctx.done("贴着 " + probed + " 格看过菜单，只有「休息」这类项，没有 onSleep");
  return ctx.done("走近探查了 " + probed + " 格，菜单里都没有睡觉项（床可能不在这片）");
}
