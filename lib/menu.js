/**
 * 右键菜单（世界物体 & 背包物品）的通用读取与挑选。
 *
 * ── 这个文件为什么存在 ────────────────────────────
 * 为了让“喝到水”这一件事，我连续错了五次：
 *   1) 用 path [0] 探了 160 个菜单项，全回 "no option at path index 0"，
 *      错判“附近没有水源”。
 *   2) 拿已知有冰箱的格子也用 [0] 探，同样空，
 *      于是更笃定地错判“按坐标的世界菜单根本解析不出物体”。
 *      ——两次同源：**菜单索引从 1 起算，0 号恒为空**。
 *   3) 找到「饮用」下发成功却报“没接到水”：ISTakeWaterAction 一变即 cancelled，
 *      因为人站在几格外，寻路失败动作就被取消。
 *   4) 改成“走到那一格”，nav 回 unreachable —— 设施占着格子，只能站旁边。
 *   5) 以为「饮用」等于接水，真正灌容器的是 onTakeWater「灌满全部」，藏在 [1,2,1]。
 *
 * 这五步里有四步是“怎么读菜单”的问题，跟水无关。
 * 睡觉、做饭、读书、开冰箱全都要走同一条路，所以抽成公共能力。
 *
 * ── 两处已经踩过的实现坑（此文件自己犯的）────────────
 * A) 软仓的 lib 是**扁平命名空间**：所有模块的导出直接挂在 lib 上（如 lib.asList），
 *    不存在 lib.menu.xxx 这种按文件分组的子对象。所以这里导出的名字都带 menu 前缀，
 *    既避开扁平命名空间里的重名，也一眼看得出出处在哪。
 * B) 曾写 `Number(opts.depth) === undefined ? 3 : Number(opts.depth)`。
 *    Number(undefined) 是 NaN 不是 undefined，条件恒假 → maxDepth 变 NaN
 *    → `depth > 0` 恒假 → **子菜单永远不下钻**。
 *    “灌满全部”恰好在第二层，这个 bug 会让找水静默失效。数值参数一律走 numOr。
 *
 * ── 探针是什么 ───────────────────────────────────
 * interact_invoke 的 expectFn 是“预期函数名”校验。故意传一个永不匹配的值，
 * 桥会在**执行前**拒绝并回显该项真实的 fn / label / message —— 只读，无副作用。
 * 这是安全观察菜单的唯一手段；千万别拿真实动作去猜索引（曾把牛奶点成“装备”）。
 */

export const menuProbeMismatch = "PROBE_NEVER_MATCH";

/** 这些优先，因为它们是“灌进容器”而不是“当场消耗”。 */
const FILL_STRONG = ["灌满", "装水", "取水", "接水", "ontakewater", "takewater"];

function low(value) {
  return String(value === undefined || value === null ? "" : value).toLowerCase();
}

function hasAny(text, words) {
  const hay = low(text);
  const list = Array.isArray(words) ? words : [words];
  for (const word of list) {
    if (hay.indexOf(low(word)) >= 0) return true;
  }
  return false;
}

/** 安全取数：Number(undefined) 是 NaN，必须显式兜底（坑 B）。 */
function numOr(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/** 把一次 interact_invoke 的结果压成可判断的形状。 */
export function menuReadProbe(result) {
  const data = (result && result.data) || {};
  const text = [
    (result && result.error) || "",
    data.message || "",
    data.fn || "",
    data.label || ""
  ].join(" ");
  const hay = low(text);
  return {
    ok: Boolean(result && result.ok === true),
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    text: text,
    /** 这一层没有更多项了。 */
    empty: hay.indexOf("no option at path") >= 0,
    /** 这一项是子菜单标题，本身不可执行，要往下钻。 */
    submenu: hay.indexOf("submenu header") >= 0,
    /** 探针成功读到了真实入口。 */
    resolved: hay.indexOf("no option") < 0 && hay.indexOf("submenu header") < 0 && hay.trim() !== ""
  };
}

/** 目标描述：世界物体用坐标，背包物品用 itemId。kind 必填，漏了桥会 400。 */
export function menuWorldTarget(x, y, z) {
  return { kind: "world", x: Number(x), y: Number(y), z: numOr(z, 0) };
}

export function menuItemTarget(itemId) {
  return { kind: "item", itemId: itemId };
}

/**
 * 递归读出一棵菜单树里所有可执行项。**纯观察**，只发探针，不点任何一项。
 * 返回 [{ path, fn, label, score }]。
 */
export function* menuScan(target, ctx, options) {
  const opts = options || {};
  const maxDepth = Math.max(0, Math.round(numOr(opts.depth, 3)));
  const maxIndex = Math.max(1, Math.round(numOr(opts.probes, 6)));
  const maxItems = Math.max(1, Math.round(numOr(opts.maxItems, 128)));
  const out = [];
  let spent = 0;

  const walk = function* (prefix, depth) {
    for (let index = 1; index <= maxIndex; index += 1) {
      if (spent >= maxItems) return;
      const path = prefix.concat([index]);
      spent += 1;
      const probe = yield ctx.call("interact_invoke", {
        target: target,
        path: path,
        expectFn: menuProbeMismatch
      });
      const info = menuReadProbe(probe);
      if (info.empty) continue;
      if (info.submenu) {
        if (depth > 0) yield* walk(path, depth - 1);
        continue;
      }
      if (!info.resolved) continue;
      out.push({ path: path, fn: info.fn, label: info.label, score: 0 });
    }
  };

  yield* walk([], maxDepth);
  return out;
}

/**
 * 给菜单项按“想要什么”打分并排序。分数越高越优先，-1000 表示明确不要。
 * wants 里每项形如 { words: [...], score: 10 }。
 */
export function menuScore(entries, wants, rejects) {
  const list = Array.isArray(entries) ? entries : [];
  const wantList = Array.isArray(wants) ? wants : [];
  const rejectList = Array.isArray(rejects) ? rejects : [];
  for (const entry of list) {
    const text = String(entry.label || "") + " " + String(entry.fn || "");
    let score = 0;
    for (const reject of rejectList) {
      if (hasAny(text, reject)) {
        score = -1000;
        break;
      }
    }
    if (score > -1000) {
      for (const want of wantList) {
        if (hasAny(text, want.words)) score += numOr(want.score, 1);
      }
    }
    entry.score = score;
  }
  list.sort((a, b) => numOr(b.score, 0) - numOr(a.score, 0));
  return list;
}

/** 装水配方：优先“灌满全部”，其次其它装水项，最后才是喝一口。 */
export const menuWaterWants = [
  { words: FILL_STRONG, score: 10 },
  { words: ["灌", "fill", "水"], score: 4 },
  { words: ["饮用", "喝", "ondrink"], score: 1 }
];

export const menuWaterRejects = ["拆解", "disassemble", "装备", "equip", "穿上", "wear", "丢弃", "drop"];

/** 睡觉配方。 */
export const menuSleepWants = [
  { words: ["睡觉", "isSleep", "sleep"], score: 10 },
  { words: ["休息", "rest"], score: 3 }
];

export const menuSleepRejects = ["拆解", "disassemble", "装备", "equip", "丢弃", "drop", "关", "close"];

/** 这一项是不是真的要装水。 */
export function menuIsFillEntry(entry) {
  const text = String((entry && entry.label) || "") + " " + String((entry && entry.fn) || "");
  return hasAny(text, FILL_STRONG);
}

/**
 * 一次完整动作：扫描菜单 → 挑最高分项 → 用它真实的 fn 精确执行。
 * 返回 { ok, entry, result, entries }。ok 只表示**桥接受了动作**，不等于效果已生效。
 */
export function* menuInvokeBest(target, ctx, wants, rejects, options) {
  const entries = yield* menuScan(target, ctx, options);
  if (entries.length === 0) return { ok: false, entry: null, result: null, entries: entries };
  const ranked = menuScore(entries, wants, rejects);
  const best = ranked[0];
  if (!best || best.score <= -1000) return { ok: false, entry: best, result: null, entries: ranked };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: best.path,
    expectFn: best.fn || undefined
  });
  return { ok: Boolean(result && result.ok === true), entry: best, result: result, entries: ranked };
}
