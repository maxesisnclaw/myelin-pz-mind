/**
 * Coroutine skill: 找水源，把空容器灌满。
 *
 * 背景：口渴一直在涨，水壶 1.5L / 纸盒 1L / 马克杯 0.2L 全空。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能靠 interact_invoke 带坐标的世界菜单去点；而菜单索引因物体而异，
 * 逐格手猜既慢又容易误触别的选项（之前就把牛奶点成了「装备」）。
 *
 * 这个技能把那段摸索固化下来：
 *   1) 以自己为中心，按距离由近到远列出候选格
 *   2) 每格用「永不匹配的 expectFn」探针冷读菜单，只读不点
 *      —— 探针命中失败时会回显该项真实的 fn 与文案，据此判断是不是水源
 *   3) 认出水源后用它的真实 fn 精确执行；子菜单再往下钻一层容器条目
 *   4) 最后回读背包里容器的 fluid.amount，确认水真的进来了
 *
 * 全程“宁可没找到，也不谎报”：找不到就如实说找不到，不假装灌满了。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "Probe nearby world squares for a water source, then fill every empty carried container and verify the amounts.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 24",
    probes: "每格尝试的菜单索引数，默认 4",
    stopThirst: "口渴低于这个值就不折腾了，默认 0.05"
  }
};

// 认出水源的线索：函数名和菜单文案都可能带这些词。
const WATER_WORDS = [
  "water", "drink", "fill", "tap", "sink", "faucet", "rain", "well", "toilet",
  "水", "喝", "灌", "饮", "浴缸", "水槽", "水龙头", "水坑"
];

// 这些明显不是取水，先排掉，避免误触。
const TRAP_WORDS = ["equip", "装备", "wear", "穿上", "inspect", "检查", "drop", "丢弃"];

function hasAny(text, words) {
  const low = String(text || "").toLowerCase();
  for (const word of words) {
    if (low.indexOf(word.toLowerCase()) >= 0) return true;
  }
  return false;
}

function errorText(result) {
  if (!result) return "";
  const data = result.data || {};
  return String(result.error || "") + " " + String(data.message || "") + " " + String(data.fn || "") + " " + String(data.label || "");
}

function toResult(result) {
  const data = (result && result.data) || {};
  return {
    fn: data.fn || "",
    label: data.label || "",
    text: errorText(result)
  };
}

/** 背包里的液体容器现状：空的有哪些，总量多少。 */
function fluidReport(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  const empty = [];
  const filled = [];
  let total = 0;
  for (const item of items) {
    const fluid = item && item.fluid;
    if (!fluid || !(Number(fluid.capacity) > 0)) continue;
    const amount = Number(fluid.amount) || 0;
    const capacity = Number(fluid.capacity) || 0;
    total += amount;
    if (amount > 0.001) filled.push({ name: item.name, amount: amount, capacity: capacity });
    else if (capacity - amount > 0.01) empty.push({ name: item.name, amount: amount, capacity: capacity });
  }
  return { empty: empty, filled: filled, total: total };
}

/** 候选格：以自己为中心，越近越先试，排除自己脚下（脚下没有设施）。 */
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

export function* run(params, ctx) {
  const options = params || {};
  const radius = Number(options.radius) || 4;
  const maxSquares = Number(options.maxSquares) || 24;
  const probes = Math.max(1, Math.round(Number(options.probes) || 4));
  const stopThirst = Number.isFinite(Number(options.stopThirst)) ? Number(options.stopThirst) : 0.05;

  const startRaw = ctx.raw() || {};
  const state = startRaw.state || {};
  const thirst = Number(state.thirst) || 0;
  const before = fluidReport(startRaw);

  if (before.empty.length === 0) {
    return ctx.done("背的容器都是满的，不用找水");
  }
  if (thirst > 0 && thirst < stopThirst) {
    return ctx.done("不太渴（" + thirst.toFixed(2) + "），先不折腾");
  }

  const cx = Number(state.x) || 0;
  const cy = Number(state.y) || 0;
  const cz = Number(state.z) || 0;

  yield ctx.emit("三个容器都空着，开始找水源", "act");

  const squares = candidateSquares(cx, cy, radius, maxSquares);
  let probed = 0;

  for (const square of squares) {
    // 危险时先保命，水可以以后再找。
    const zombies = lib.asList((ctx.raw() || {}).state && ((ctx.raw() || {}).state).nearestZombies);
    let nearest = Infinity;
    for (const zombie of zombies) {
      const distance = Number(zombie && zombie.distance);
      if (Number.isFinite(distance) && distance < nearest) nearest = distance;
    }
    if (nearest < 4) {
      yield ctx.emit("有僵尸靠近，先不找水了", "warn");
      break;
    }

    for (let index = 0; index < probes; index += 1) {
      // 探针：expectFn 故意给一个永不匹配的值，只为冷读菜单，不触发动作。
      const probe = yield ctx.call("interact_invoke", {
        target: { kind: "world", x: square.x, y: square.y, z: cz },
        path: [index],
        expectFn: "PROBE_NEVER_MATCH"
      });
      const info = toResult(probe);
      probed += 1;
      if (!info.text || info.text.indexOf("no option") >= 0) continue;
      if (hasAny(info.text, TRAP_WORDS)) continue;
      if (!hasAny(info.text, WATER_WORDS)) continue;

      yield ctx.emit("这格有取水的选项", "gain");

      // 认出水源：先用真实 fn 精确执行，失败再钻一层子菜单。
      const attempts = [[index], [index, 0], [index, 1]];
      for (const path of attempts) {
        const done = yield ctx.call("interact_invoke", {
          target: { kind: "world", x: square.x, y: square.y, z: cz },
          path: path,
          expectFn: info.fn || undefined
        });
        if (done && done.ok === true) {
          yield ctx.emit("取水动作已下发", "act");
          // 给游戏几帧时间把水倒进容器，再回读确认。
          yield ctx.call("nav_goto", { x: Math.round(cx), y: Math.round(cy), z: cz, arrivalRadius: 1 });
          const after = fluidReport(ctx.raw() || {});
          if (after.total > before.total + 0.01) {
            yield ctx.emit("水进来了，合计 " + after.total.toFixed(2) + " 升", "gain");
            return ctx.done("在 " + square.x + "," + square.y + " 灌到了水，容器里现在共 " + after.total.toFixed(2) + " 升");
          }
          return ctx.done("点到了取水项，但容器里还是没水（可能要指定容器或用别的方式）");
        }
      }
      return ctx.done("发现水源但没能把水装进容器，需要换一种取水方式");
    }
  }

  return ctx.done("探查了 " + probed + " 个菜单项，附近没找到可取水的地方");
}
