/**
 * Coroutine skill: 找水源，站到旁边，把随身容器灌满。
 *
 * 背景：口渴一直涨，随身的水壶 1.5L / 纸盒 1L / 马克杯 0.2L 需要装水。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能用 interact_invoke 带坐标的世界菜单去点。
 *
 * 探测逻辑全部在 lib/menu.js（扁平命名空间，导出名带 menu 前缀，如 lib.menuScan）。
 * 这里只负责脚本层面的三件事：
 *   1) 在周围找**有取水菜单**的格子（探针只读，不动作）
 *   2) nav_approach 站到设施旁边（设施占着格子，站不上去，只能贴边）
 *   3) 动手后按**正确判据**回读：灌水看容器水量，喝水看口渴
 *
 * ── 这一版补的账：本文件以前完全不看桥状态 ──────────────────────
 * 旧版一句话都没问过「桥还接不接指令」：游戏暂停时照样把 maxSquares 个格子、
 * 每格最多 60 个菜单项一路探下去，探针全部被拒也当成「这里没有取水项」，
 * 最后如实报「附近没找到能取水的世界物体」—— 把**桥没在听**写成了**没有水源**。
 * 反过来，armed = false 的时候它也不会留下一句提示，让人以为身体是被接管的。
 *
 * 现在的口径与 fridge_grab / grab_bag 完全一致，判据一个字都不自己抄，
 * 全部走 lib.bridge 的唯一出口：
 *   · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *   · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                            intent rejected，或游戏暂停；
 *   · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *   · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 * armed = false **不是**停止条件（现场 nav_approach / interact_invoke 在 armed=false
 * 时全部被接受并真的落地），只打一行提示，然后照常找水。
 * 探针（menuScan）返回空时也先问一句「是不是桥根本没在听」，命中桥拒绝就立刻收队，
 * 绝不把「桥没接指令」记成「这格没有取水项」。
 *
 * 已验证：浴室白色立式水槽（2157,6088）[1,2,1] = onTakeWater「灌满全部」，
 * 一次把纸盒 1.0L、马克杯 0.2L、水壶 1.5L 全灌满。
 * 灌水同样是异步的：回读水量时要靠 lib.waitUntil 只打浮字推进回合，
 * 不再拿 nav_approach 当 sleep 用（那会顶掉正在跑的 ISTakeWaterAction）。
 */

export const SKILL_META = {
  name: "fill_water",
  description:
    "Scan nearby world squares for a take-water menu, walk beside the fixture, then fill every " +
    "carried container and verify amounts. The scan step is read-only (menu probes never execute " +
    "anything), the walk is a nav_approach to the fixture edge because the fixture itself is " +
    "impassable, then interact_invoke fires the best 'fill all' entry and the result is confirmed by " +
    "re-reading the carried containers' fluid amounts (asynchronous, so it waits with empty emits " +
    "only, never with extra body intents). Whether the bridge still takes orders is decided only by " +
    "lib/bridge, same as fridge_grab and grab_bag: it stops at once only when the game is paused " +
    "(control.paused = true) or the error text itself says intent_lost / 'intent rejected' — and an " +
    "empty probe result is checked against that rule too, so 'the bridge was not listening' is never " +
    "reported as 'there is no water here'. control.armed = false is explicitly NOT a stop condition " +
    "(intents were accepted and items landed while it was false); it only prints one hint line and " +
    "the run carries on. A zombie closer than 4 metres ends the scan with an honest report.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 12",
    depth: "子菜单最多钻几层，默认 3",
    probes: "每层最多试几个索引，默认 6"
  }
};

/** 等灌水落地最多几回合（每回合只是一个空 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 6;
/** 有僵尸进到这个距离（米）就停手。 */
const THREAT_DIST = 4;

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常找水。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常找水";

/* ── 桥的判据：只借 lib.bridge，本文件不抄第二份 ──────────────── */

/**
 * lib.bridge 的唯一入口。「桥到底还接不接指令」的判据只此一份，
 * 抄一份就会出现「这边说能动、那边说动不了」。
 */
function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/**
 * 桥断了没有（别再发任何意图）。判据在 lib.bridge.bridgeDown：只认 control.paused === true。
 * armed === false 明确不算。取不到 lib.bridge 时按同一口径保守判（只认 paused）。
 */
function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/** 这一次失败是不是「桥根本不接指令」（只认 intent_lost / intent rejected / 游戏暂停）。 */
function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") {
    return shared.isBridgeRefusal(result, raw) === true;
  }
  return bridgeDown(raw);
}

/** 收队那句话（含 control 实况与 armed 提示）。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") {
    return String(shared.refusalText(raw, result) || "");
  }
  return "桥没接管，身体动不了";
}

/** armed=false 的人话提示；armed 为真 / 读不到 control 时返回空串。 */
function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

/** 把一次 syscall 的失败压成一句能放进报告的原文（唯一实现也在 lib.bridge）。 */
function resultText(result) {
  const shared = bridgeOf();
  if (shared && typeof shared.resultText === "function") return String(shared.resultText(result) || "");
  if (!result || !result.error) return "";
  return String(result.error);
}

/* ── 只读小工具 ─────────────────────────────────────────────── */

function fluidList(raw) {
  const fn = lib.asList;
  const items = ((raw || {}).inventory || {}).items;
  if (typeof fn === "function") {
    const out = fn(items);
    return Array.isArray(out) ? out : [];
  }
  return Array.isArray(items) ? items : [];
}

function fluidReport(raw) {
  let total = 0;
  let spare = 0;
  const empty = [];
  for (const item of fluidList(raw)) {
    const fluid = item && item.fluid;
    if (!fluid) continue;
    const capacity = Number(fluid.capacity) || 0;
    if (capacity <= 0) continue;
    const amount = Number(fluid.amount) || 0;
    total += amount;
    spare += Math.max(0, capacity - amount);
    if (capacity - amount > 0.01) empty.push(String(item.name));
  }
  return { total: total, spare: spare, empty: empty };
}

function candidateSquares(cx, cy, radius, limit) {
  const out = [];
  const r = Math.max(1, Math.round(radius));
  for (let dx = -r; dx <= r; dx += 1) {
    for (let dy = -r; dy <= r; dy += 1) {
      if (dx === 0 && dy === 0) continue;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > r + 0.5) continue;
      out.push({ x: Math.round(cx) + dx, y: Math.round(cy) + dy, dist: dist });
    }
  }
  out.sort((a, b) => a.dist - b.dist);
  return out.slice(0, Math.max(1, Math.round(limit)));
}

function nearestZombie(raw) {
  let nearest = Infinity;
  const fn = lib.asList;
  const zombies = ((raw || {}).state || {}).nearestZombies;
  const list = typeof fn === "function" ? fn(zombies) : zombies;
  for (const zombie of Array.isArray(list) ? list : []) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/**
 * 只打浮字推进回合，不碰身体 —— 灌水动作在跑的时候任何身体意图都会把它顶掉。
 * 优先用 lib.waitUntil（唯一实现），取不到就用字面相同的本地循环。
 */
function* waitFor(ctx, condition, rounds) {
  const fn = lib.waitUntil;
  if (typeof fn === "function") {
    const got = yield* fn(ctx, condition, rounds);
    return got === true;
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition()) return true;
    yield ctx.emit("", "act");
  }
  return typeof condition === "function" ? Boolean(condition()) : false;
}

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 4;
  const maxSquares = Number(options.maxSquares) || 12;
  const depth = Number.isFinite(Number(options.depth)) ? Number(options.depth) : 3;
  const probes = Number(options.probes) || 6;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const before = fluidReport(startRaw);
  const thirstBefore = Number(state.thirst) || 0;

  if (before.spare <= 0.01) return ctx.done("随身容器已经全满，不用找水");

  // 出发前先看桥：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 此刻没抓着方向盘 —— 现场它在 armed = false 时
  // 照样把 nav_approach / interact_invoke 全部落地，所以这里只打一行提示，然后照常找水。
  if (bridgeDown(startRaw)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(startRaw, null));
  }
  if (armedHint(startRaw) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  yield ctx.emit("还有 " + before.spare.toFixed(2) + " 升空位，去找水", "act");

  // 这趟到底是「扫完了没有水」还是「桥没在听」—— 收尾必须分得清。
  let scanned = 0;
  let sawMenu = 0;
  let bridgeBroke = null; // { result, raw } —— 命中桥拒绝时记下当场那一刻

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < THREAT_DIST) {
      yield ctx.emit("有僵尸靠近，先不取水了", "warn");
      break;
    }

    const target = lib.menuWorldTarget(square.x, square.y, cz);
    const entries = yield* lib.menuScan(target, ctx, { depth: depth, probes: probes, maxItems: 60 });
    scanned += 1;

    // 探针全空有两种原因：这一格真没有取水菜单，或者桥根本没在听？
    // 后者由 lib.bridge 判（暂停 / intent_lost），命中就立刻收队，
    // 绝不把「桥没接指令」记成「这格没有取水项」。
    const probeRaw = ctx.raw() || {};
    if (entries.length === 0 && bridgeDown(probeRaw)) {
      bridgeBroke = { result: null, raw: probeRaw };
      break;
    }
    if (entries.length === 0) continue;
    sawMenu += 1;

    const ranked = lib.menuScore(entries, lib.menuWaterWants, lib.menuWaterRejects);
    const best = ranked[0];
    if (!best || best.score <= 0) continue;

    // 设施占着格子，人只能贴边站。
    const approach = yield ctx.call("nav_approach", {
      x: square.x + 0.5,
      y: square.y + 0.5,
      z: cz
    });
    if (!approach || approach.ok !== true) {
      const nowRaw = ctx.raw() || {};
      // 走不过去分两种：桥根本不接指令（立刻收队）／ 真的够不到（接着看下一格）。
      if (isBridgeRefusal(approach, nowRaw) || bridgeDown(nowRaw)) {
        bridgeBroke = { result: approach, raw: nowRaw };
        break;
      }
      continue;
    }

    yield ctx.emit("用「" + (best.label || best.fn) + "」", "act");
    const done = yield ctx.call("interact_invoke", {
      target: target,
      path: best.path,
      expectFn: best.fn || undefined
    });
    if (!done || done.ok !== true) {
      const nowRaw = ctx.raw() || {};
      if (isBridgeRefusal(done, nowRaw) || bridgeDown(nowRaw)) {
        bridgeBroke = { result: done, raw: nowRaw };
        break;
      }
      continue;
    }

    // 装水是异步的：多次回读，别拿第一帧的 0 判失败。
    // 等待只用空 emit —— 回读时再发 nav_approach 会顶掉正在跑的 ISTakeWaterAction。
    let after = fluidReport(ctx.raw() || {});
    for (let attempt = 0; attempt < CONFIRM_ROUNDS && after.total <= before.total + 0.01; attempt += 1) {
      // 顺手再催一次同一笔：重复下达等于续租，不是新动作。
      yield ctx.call("interact_invoke", {
        target: target,
        path: best.path,
        expectFn: best.fn || undefined
      });
      yield* waitFor(ctx, () => fluidReport(ctx.raw() || {}).total > before.total + 0.01, 2);
      after = fluidReport(ctx.raw() || {});
    }

    if (after.total > before.total + 0.01) {
      yield ctx.emit("灌到水了，共 " + after.total.toFixed(2) + " 升", "gain");
      return ctx.done(
        "在 " + square.x + "," + square.y + " 灌水成功：共 " + after.total.toFixed(2) + " 升" +
        (after.spare > 0.01 ? "，还剩 " + after.spare.toFixed(2) + " 升空位" : "，已全满")
      );
    }

    // 点了、也接受了，但水和口渴都没动：先分清是不是桥在耍人，再说效果。
    const endRaw = ctx.raw() || {};
    if (bridgeDown(endRaw)) {
      yield ctx.emit("身体动不了，先如实收队", "warn");
      return ctx.done(refusalText(endRaw, done));
    }

    // 喝了但没灌进容器，也要如实区分。
    const thirstAfter = Number((endRaw.state || {}).thirst) || 0;
    if (thirstAfter < thirstBefore - 0.005) {
      yield ctx.emit("只喝了一口，口渴降到 " + thirstAfter.toFixed(2), "gain");
      return ctx.done("只解了渴（" + thirstAfter.toFixed(2) + "），容器没灌上，可能这项不是装水项");
    }
    return ctx.done("点了「" + (best.label || best.fn) + "」但水和口渴都没变" + armedHint(endRaw));
  }

  // 桥被拒：不重试、不换格子，如实说清身体为什么动不了。
  if (bridgeBroke !== null) {
    yield ctx.emit("指令被拒，身体动不了", "warn");
    const why = resultText(bridgeBroke.result);
    const text = refusalText(bridgeBroke.raw, bridgeBroke.result);
    return ctx.done(
      (why !== "" && text.indexOf(why) < 0 ? text + "，最后一次：" + why : text) +
      "；已探过 " + scanned + " 格（还没排除有水源的可能）"
    );
  }

  const hint = armedHint(ctx.raw() || {});
  if (scanned === 0) {
    return ctx.done("附近没找到能取水的世界物体（一格都没探到：四周都堵，站不出去）" + hint);
  }
  return ctx.done(
    "附近没找到能取水的世界物体（探了 " + scanned + " 格" +
    (sawMenu === 0 ? "，没有一个格子有右键菜单" : "，有菜单的 " + sawMenu + " 格都没有取水项") +
    "；随身容器还剩 " + before.spare.toFixed(2) + " 升空位）" + hint
  );
}
