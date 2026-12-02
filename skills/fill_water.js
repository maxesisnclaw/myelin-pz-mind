/**
 * Coroutine skill: 找水源，把空容器灌满。
 *
 * 背景：口渴一直在涨，水壶 1.5L / 纸盒 1L / 马克杯 0.2L 全空。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能靠 interact_invoke 带坐标的世界菜单去点。
 *
 * ── 两个事故记录（这一段最值钱，别再犯）────────────────
 * 事故一：曾经逐格用 path [0] 探测，跑了 160 个菜单项，全部回 "no option at path index 0"，
 *         于是得出「附近没有水源」的错误结论。
 * 事故二：随后又做了「对照实验」，拿已知有冰箱的格子也用 [0] 探，照样是空菜单，
 *         于是更笃定地认为「按坐标的世界菜单解析不出物体，这条通道是死的」。
 *         两次错判的根子是同一个：**菜单索引 0 永远为空，是 1 起算的**（物品菜单早就验证过）。
 * 真相：换成 [1] 之后，冰箱格返回 "that entry is a submenu header"，
 *       [1,1] 读出了 "ISDisassembleMenu.disassemble / 红色冰箱"，隔壁格读出 "开门"。
 *       世界菜单一直是好的，坏的是我的索引。
 *
 * 教训写成规则：探菜单从 index 1 开始；遇到 submenu header 就往下钻一层。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "Probe nearby squares for a water source using 1-based menu paths, drill into submenus, then fill empty carried containers and verify.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 16",
    depth: "子菜单最多往下钻几层，默认 2",
    probes: "每层最多试几个索引，默认 5",
    stopThirst: "口渴低于这个值就不折腾了，默认 0.05"
  }
};

const WATER_WORDS = [
  "water", "drink", "fill", "tap", "sink", "faucet", "rain", "well", "toilet",
  "水", "喝", "灌", "饮", "浴缸", "水槽", "水龙头", "水坑", "清洗"
];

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

function fluidReport(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  const empty = [];
  let total = 0;
  for (const item of items) {
    const fluid = item && item.fluid;
    if (!fluid || !(Number(fluid.capacity) > 0)) continue;
    const amount = Number(fluid.amount) || 0;
    total += amount;
    if (Number(fluid.capacity) - amount > 0.01) empty.push(item.name);
  }
  return { empty: empty, total: total };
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
  const probes = Math.max(1, Math.round(Number(options.probes) || 5));
  const stopThirst = Number.isFinite(Number(options.stopThirst)) ? Number(options.stopThirst) : 0.05;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const before = fluidReport(startRaw);
  const thirst = Number(state.thirst) || 0;

  if (before.empty.length === 0) return ctx.done("背的容器都是满的，不用找水");
  if (thirst > 0 && thirst < stopThirst) return ctx.done("不太渴（" + thirst.toFixed(2) + "），先不折腾");

  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;
  const cz = Number(state.z) || 0;

  yield ctx.emit("容器全空，开始找水源", "act");

  /**
   * 从 prefix 开始逐层探，返回第一个含取水字样的 { path, fn }。
   * 索引从 1 开始（0 恒为空），submenu header 往下一层钻。
   */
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
      if (!hasAny(info.text, WATER_WORDS)) continue;
      return { path: path, fn: info.fn, label: info.label };
    }
    return null;
  };

  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先不找水了", "warn");
      break;
    }
    const found = yield* findWaterOption(square.x, square.y, [], maxDepth);
    if (!found) continue;

    yield ctx.emit("这格能取水：" + (found.label || found.fn), "gain");
    for (const path of [found.path, found.path.concat([1]), found.path.concat([2])]) {
      const done = yield ctx.call("interact_invoke", {
        target: { kind: "world", x: square.x, y: square.y, z: cz },
        path: path,
        expectFn: found.fn || undefined
      });
      if (!done || done.ok !== true) continue;
      // 给游戏几帧把水倒进容器，再回读确认。
      yield ctx.call("nav_goto", { x: Math.round(cx), y: Math.round(cy), z: cz, arrivalRadius: 1 });
      const after = fluidReport(ctx.raw() || {});
      if (after.total > before.total + 0.01) {
        yield ctx.emit("水进来了，合计 " + after.total.toFixed(2) + " 升", "gain");
        return ctx.done("在 " + square.x + "," + square.y + " 灌到了水，共 " + after.total.toFixed(2) + " 升");
      }
      return ctx.done("点到了取水项（" + (found.label || found.fn) + "），但容器里还是没水，得换个手法");
    }
    return ctx.done("发现取水项但没能执行成功");
  }

  return ctx.done("扫了附近的格子，没找到能直接取水的世界物体");
}
