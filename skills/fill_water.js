/**
 * Coroutine skill: 找水源，站到旁边，把随身容器灌满。
 *
 * 背景：口渴一直在涨，而水壶 1.5L / 纸盒 1L / 马克杯 0.2L 全是空的。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能用 interact_invoke 带坐标的世界菜单去点。
 *
 * ── 五次事故记录（这一段最值钱，别再犯）────────────────
 * 一、逐格用 path [0] 探测 160 个菜单项，全回 "no option at path index 0"，
 *     于是错判「附近没有水源」。
 * 二、拿已知有冰箱的格子也用 [0] 探，照样空，于是更笃定地错判
 *     「按坐标的世界菜单解析不出物体，这条通道是死的」。
 *     两次同源：**菜单索引 0 恒为空，是 1 起算的**。
 *     换 [1] 立刻读到 "submenu header"。
 * 三、找到「饮用」并成功下发，却报「容器里还是没水」。
 *     recentActions 显示 ISTakeWaterAction 触发即 cancelled，
 *     紧邻 ISPathFindAction 也 cancelled —— 人不在水边，凭空点菜单没用。
 * 四、改成「先走到那一格」后 nav 回 unreachable：设施**占着格子**，
 *     那格站不上去，只能站**旁边**（nav_approach）。
 * 五、以为「饮用」就是接水。其实真正灌容器的是 **onTakeWater("灌满全部")**，
 *     藏在 [1,2,1]；而「饮用」只解一时口渴，不装容器。
 *
 * 已验证可用的浴室水槽结构（白色立式水槽，2157,6088）：
 *   [1] 子菜单 → [1,1] 饮用 / [1,2] 子菜单 → [1,2,1] 灌满全部 / [1,2,2] 水壶(空)…
 *   [2] 子菜单 → [2,1] 拆解白色立式水槽
 *
 * 泛化规则（别的设施照这个走）：
 *   1) 索引 1 起算；submenu header 往下钻，最多 depth 层。
 *   2) 优先选 label/fn 里带「灌满/装水/onTakeWater」的项；「饮用」是次选。
 *   3) 动手前必须 nav_approach 站到旁边。
 *   4) 判据分开：容器水量涨了＝灌水成功；口渴掉了＝喝到水。
 *   5) 装水是异步的，要留时间并多处回读，别看到 0 就判失败。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "Probe a water fixture's 1-based world menu, pick the take-water entry, stand beside it, fill every carried container and verify amounts.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 12",
    depth: "子菜单最多往下钻几层，默认 3",
    probes: "每层最多试几个索引，默认 6",
    wantFill: "优先灌容器而不是只喝一口，默认 true"
  }
};

const FILL_WORDS = ["灌满", "装水", "取水", "接水", "灌", "ontakewater", "takewater", "fill"];
const DRINK_WORDS = ["饮用", "喝", "ondrink", "drink"];
const TRAP_WORDS = ["拆解", "disassemble", "装备", "equip", "穿上", "wear", "丢弃", "drop"];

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

/** 所有随身容器的水总量与可灌余量。 */
function fluidReport(raw) {
  let total = 0;
  let spare = 0;
  const empty = [];
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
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
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 4;
  const maxSquares = Number(options.maxSquares) || 12;
  const maxDepth = Math.max(0, Math.round(Number(options.depth) || 3));
  const probes = Math.max(1, Math.round(Number(options.probes) || 6));
  const wantFill = options.wantFill !== false;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const before = fluidReport(startRaw);

  if (before.spare <= 0.01) return ctx.done("随身容器已经全满，不用找水");

  const cz = Number(state.z) || 0;
  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;

  yield ctx.emit("容器还有 " + before.spare.toFixed(2) + " 升空位，去找水", "act");

  /** 1 起算递归探，收集所有取水类选项并排序。 */
  const collect = function* (x, y, prefix, depth, bag) {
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
        if (depth > 0) yield* collect(x, y, path, depth - 1, bag);
        continue;
      }
      if (hasAny(info.text, TRAP_WORDS)) continue;
      const isFill = hasAny(info.text, FILL_WORDS);
      const isDrink = hasAny(info.text, DRINK_WORDS);
      if (!isFill && !isDrink) continue;
      bag.push({ path: path, fn: info.fn, label: info.label, fill: isFill });
    }
  };

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先不取水了", "warn");
      break;
    }

    const bag = [];
    yield* collect(square.x, square.y, [], maxDepth, bag);
    if (bag.length === 0) continue;

    // 优先「灌满全部」，其次其它装水项，最后才是「饮用」。
    const ranked = bag.slice().sort((a, b) => {
      const score = (entry) => {
        if (hasAny(entry.label + entry.fn, ["灌满"])) return 0;
        if (entry.fill) return 1;
        return wantFill ? 2 : 0;
      };
      return score(a) - score(b);
    });

    const approach = yield ctx.call("nav_approach", {
      x: square.x + 0.5,
      y: square.y + 0.5,
      z: cz
    });
    if (!approach || approach.ok !== true) {
      yield ctx.emit("这格站不过去，换一个", "warn");
      continue;
    }

    for (const entry of ranked) {
      yield ctx.emit("用「" + (entry.label || entry.fn) + "」", "act");
      const done = yield ctx.call("interact_invoke", {
        target: { kind: "world", x: square.x, y: square.y, z: cz },
        path: entry.path,
        expectFn: entry.fn || undefined
      });
      if (!done || done.ok !== true) continue;

      // 装水是异步的：多次回读，别看到第一帧 0 就判失败。
      let after = fluidReport(ctx.raw() || {});
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (after.total > before.total + 0.01) break;
        yield ctx.call("nav_approach", { x: square.x + 0.5, y: square.y + 0.5, z: cz });
        after = fluidReport(ctx.raw() || {});
      }
      if (after.total > before.total + 0.01) {
        yield ctx.emit("灌到水了，共 " + after.total.toFixed(2) + " 升", "gain");
        return ctx.done(
          "在 " + square.x + "," + square.y + " 灌水成功：容器现在共 " + after.total.toFixed(2) +
          " 升" + (after.spare > 0.01 ? "，还剩 " + after.spare.toFixed(2) + " 升空位" : "，已全满")
        );
      }
    }
    return ctx.done("找到了取水项但水量没变，得换个手法");
  }

  return ctx.done("附近没找到能取水的世界物体");
}
