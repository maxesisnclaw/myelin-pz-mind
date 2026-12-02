/**
 * Coroutine skill: 找水源，把空容器灌满。
 *
 * 背景：口渴一直在涨，水壶 1.5L / 纸盒 1L / 马克杯 0.2L 全空。
 * 水槽、浴缸、水龙头在 PZ 里是「世界物体」，不在 containers 列表里，
 * 只能靠 interact_invoke 带坐标的世界菜单去点。
 *
 * ── 事故记录（别忘）──────────────────────────
 * 曾经逐格探测、跑了 160 个菜单项、耗时好几分钟，结论都是「附近没有水源」。
 * 后来做了一次对照实验：挑一个**确定有冰箱容器**的格子（2156,6089）去读世界菜单，
 * 结果同样是 "no option at path index 0"。
 * 也就是说：世界菜单这条通道按坐标根本解析不出物体，
 * 之前所有「这里没有水槽」的判断都是误读，不是现场的真相。
 *
 * 所以现在的第一步是**接口自检**，而不是盲目扫格子：
 *   先探一个已知容器的坐标，若它也是空菜单，就立刻中止并如实报告
 *   「世界菜单不可用」，绝不浪费几百次调用去证明一件已经知道的事。
 * 只有自检通过（世界菜单确实能读到东西），才进入扫格子流程。
 */

export const SKILL_META = {
  name: "fill_water",
  description: "First self-test the world-menu channel against a known container; only if it works, probe squares for a water source and fill empty containers.",
  params: {
    radius: "搜索半径（格），默认 4",
    maxSquares: "最多探查多少格，默认 16",
    probes: "每格尝试的菜单索引数，默认 3",
    stopThirst: "口渴低于这个值就不折腾了，默认 0.05"
  }
};

const WATER_WORDS = [
  "water", "drink", "fill", "tap", "sink", "faucet", "rain", "well", "toilet",
  "水", "喝", "灌", "饮", "浴缸", "水槽", "水龙头", "水坑"
];

const TRAP_WORDS = ["equip", "装备", "wear", "穿上", "inspect", "检查", "drop", "丢弃"];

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

/** 背包里的液体容器现状。 */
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
  const probes = Math.max(1, Math.round(Number(options.probes) || 3));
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

  // ── 第一步：接口自检 ──────────────────────────
  // 找一个已知的容器坐标当对照物。连它都读不到菜单，说明通道不可用。
  const known = lib.asList((startRaw.containers || {}).containers)[0];
  if (known) {
    const selfTest = yield ctx.call("interact_invoke", {
      target: { kind: "world", x: Number(known.x), y: Number(known.y), z: Number(known.z) || 0 },
      path: [0],
      expectFn: "PROBE_NEVER_MATCH"
    });
    const info = toResult(selfTest);
    const sawSomething = info.text !== "" && info.text.indexOf("no option") < 0;
    if (!sawSomething) {
      yield ctx.emit("世界菜单读不出物体，这条取水通道现在是死的", "warn");
      return ctx.done(
        "自检失败：连已知的 " + String(known.type) + "（" + known.containerKey + "）都读不到菜单，" +
        "说明按坐标的世界菜单通道解析不出物体；盲目扫格子没有意义，得换别的取水办法"
      );
    }
    yield ctx.emit("世界菜单可用，开始扫格子", "act");
  } else {
    return ctx.done("附近没有任何容器可以当对照物，先不盲扫");
  }

  // ── 第二步：扫格子找水源 ──────────────────────
  let probed = 0;
  for (const square of candidateSquares(cx, cy, radius, maxSquares)) {
    if (nearestZombie(ctx.raw() || {}) < 4) {
      yield ctx.emit("有僵尸靠近，先不找水了", "warn");
      break;
    }
    for (let index = 0; index < probes; index += 1) {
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
      for (const path of [[index], [index, 0], [index, 1]]) {
        const done = yield ctx.call("interact_invoke", {
          target: { kind: "world", x: square.x, y: square.y, z: cz },
          path: path,
          expectFn: info.fn || undefined
        });
        if (done && done.ok === true) {
          yield ctx.call("nav_goto", { x: Math.round(cx), y: Math.round(cy), z: cz, arrivalRadius: 1 });
          const after = fluidReport(ctx.raw() || {});
          if (after.total > before.total + 0.01) {
            yield ctx.emit("水进来了，合计 " + after.total.toFixed(2) + " 升", "gain");
            return ctx.done("在 " + square.x + "," + square.y + " 灌到了水，共 " + after.total.toFixed(2) + " 升");
          }
          return ctx.done("点到了取水项，但容器里还是没水");
        }
      }
      return ctx.done("发现水源但没能装进容器");
    }
  }

  return ctx.done("自检通过，但扫了 " + probed + " 个菜单项仍没找到取水点");
}
