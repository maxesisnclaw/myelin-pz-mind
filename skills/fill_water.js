/**
 * Coroutine skill: 找水源，站到旁边，把容器灌满 / 直接喝。
 *
 * 背景：口渴一直在涨，水壶 1.5L / 纸盒 1L / 马克杯 0.2L 全空。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能靠 interact_invoke 带坐标的世界菜单去点。
 *
 * ── 四次事故记录（这一段最值钱，别再犯）────────────────
 * 事故一：逐格用 path [0] 探测，160 个菜单项全回 "no option at path index 0"，
 *         于是错判「附近没有水源」。
 * 事故二：拿已知有冰箱的格子也同样用 [0] 探，照样空，于是更笃定地错判
 *         「按坐标的世界菜单解析不出物体」。
 *         两次同源：**菜单索引 0 恒为空，是 1 起算的**。
 * 事故三：找到「饮用」并成功下发，却报「容器里还是没水」。
 *         查 recentActions 才看清 ISTakeWaterAction 被触发但 **cancelled**，
 *         紧跟着 ISPathFindAction 也 cancelled —— 人不在水边，凭空点菜单没有用。
 * 事故四：改成「先走到那一格」后，nav 回 **unreachable**（planNodes 4000 打满）。
 *         原因：水槽/冰箱这类设施**占着格子**，那格根本站不上去，只能站**旁边**。
 *
 * 现在的规则：
 *   1) 索引用 1 起；submenu header 往下钻。
 *   2) 先到设施**相邻**的可站格，用 nav_approach 停到手够得着的位置。
 *   3) 判据分开：「饮用」看口渴值掉没掉，「装水」看容器水量涨没涨。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "Find a water source with 1-based world-menu probing, stand in a reachable adjacent square, then drink or fill containers and verify the right metric.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 16",
    depth: "子菜单最多往下钻几层，默认 2",
    probes: "每层最多试几个索引，默认 6",
    stopThirst: "口渴低于这个值且已有水就不折腾，默认 0.05"
  }
};

const DRINK_WORDS = ["饮用", "喝", "drink"];
const FILL_WORDS = ["装水", "灌", "fill", "取水", "接水"];

const TRAP_WORDS = ["equip", "装备", "wear", "穿上", "disassemble", "拆解", "drop", "丢弃"];

function hasAny(text, words) {
  const low = String(text || "").toLowerCase();
  for (const word of words) {
    if (low.indexOf(word.toLowerCase()) >= 0) return true;
  }
  return false;
}

function toResult(result) {
  const data = (result && result.data) || {};
  const text = String((result && result.error) || "") + " " + String(data.message || "") + " " +
    String(data.fn || "") + " " + String(data.label || "");
  return { fn: data.fn || "", label: data.label || "", text: text };
}

function fluidTotal(raw) {
  let total = 0;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    const fluid = item && item.fluid;
    if (!fluid || !(Number(fluid.capacity) > 0)) continue;
    total += Number(fluid.amount) || 0;
  }
  return total;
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
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 4;
  const maxSquares = Number(options.maxSquares) || 16;
  const maxDepth = Math.max(0, Math.round(Number(options.depth) || 2));
  const probes = Math.max(1, Math.round(Number(options.probes) || 6));
  const stopThirst = Number.isFinite(Number(options.stopThirst)) ? Number(options.stopThirst) : 0.05;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const thirstBefore = Number(state.thirst) || 0;
  const waterBefore = fluidTotal(startRaw);

  if (thirstBefore > 0 && thirstBefore < stopThirst && waterBefore > 0.5) {
    return ctx.done("不渴也有水，先不折腾");
  }

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  yield ctx.emit("开始找能喝水的世界物体", "act");

  /** 1 起算逐层探，返回第一个取水类选项。 */
  const findWaterOption = function* (x, y, prefix, depth) {
    for (let index = 1; index <= probes; index += 1) {
      const path = prefix.concat([index]);
      const probe = yield ctx.call("interact_invoke", {
        target: { kind: "world", x: x, y: y, z: cz },
        path: path,
        expectFn: "PROBE_NEVER_MATCH"
      });
      const info = toResult(probe);
      if (info.text.indexOf("no option") >= 0) continue;
      if (info.text.indexOf("submenu header") >= 0) {
        if (depth <= 0) continue;
        const deeper = yield* findWaterOption(x, y, path, depth - 1);
        if (deeper) return deeper;
        continue;
      }
      if (hasAny(info.text, TRAP_WORDS)) continue;
      const isDrink = hasAny(info.text, DRINK_WORDS);
      const isFill = hasAny(info.text, FILL_WORDS);
      if (!isDrink && !isFill && !hasAny(info.text, ["water", "水", "tap", "sink"])) continue;
      return { path: path, fn: info.fn, label: info.label, kind: isDrink && !isFill ? "drink" : "fill" };
    }
    return null;
  };

  /** 站到设施旁边：先试 nav_approach，再试周围的可站格。 */
  const standNear = function* (x, y) {
    const approach = yield ctx.call("nav_approach", { x: x + 0.5, y: y + 0.5, z: cz });
    if (approach && approach.ok === true) return true;
    for (const offset of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const move = yield ctx.call("nav_goto", {
        x: x + offset[0],
        y: y + offset[1],
        z: cz,
        arrivalRadius: 1
      });
      if (move && move.ok === true) return true;
    }
    return false;
  };

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先不喝水了", "warn");
      break;
    }
    const found = yield* findWaterOption(square.x, square.y, [], maxDepth);
    if (!found) continue;

    yield ctx.emit("这格能用：" + (found.label || found.fn), "gain");

    const stood = yield* standNear(square.x, square.y);
    if (!stood) {
      yield ctx.emit("这格站不过去，换下一个", "warn");
      continue;
    }
    yield ctx.emit("已经站到水边", "act");

    for (const path of [found.path, found.path.concat([1]), found.path.concat([2])]) {
      const done = yield ctx.call("interact_invoke", {
        target: { kind: "world", x: square.x, y: square.y, z: cz },
        path: path,
        expectFn: found.fn || undefined
      });
      if (!done || done.ok !== true) continue;
      yield ctx.emit("取水动作已下发，等它做完", "act");
      // 让动作有时间跑完，同时给身体一点余量。
      yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });

      const afterState = (ctx.raw() || {}).state || {};
      const thirstAfter = Number(afterState.thirst) || 0;
      const waterAfter = fluidTotal(ctx.raw() || {});
      if (thirstAfter < thirstBefore - 0.005) {
        yield ctx.emit("喝到了，口渴 " + thirstBefore.toFixed(2) + "→" + thirstAfter.toFixed(2), "gain");
        return ctx.done("在 " + square.x + "," + square.y + " 喝到水，口渴降到 " + thirstAfter.toFixed(2));
      }
      if (waterAfter > waterBefore + 0.01) {
        yield ctx.emit("装到了 " + waterAfter.toFixed(2) + " 升水", "gain");
        return ctx.done("在 " + square.x + "," + square.y + " 装到水，容器共 " + waterAfter.toFixed(2) + " 升");
      }
      return ctx.done("点了「" + (found.label || found.fn) + "」但口渴和水量都没变，得换手法");
    }
    return ctx.done("在水边没能执行取水动作");
  }

  return ctx.done("附近没找到能喝水的世界物体");
}
