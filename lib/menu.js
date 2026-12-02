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
 * 这五步里有四步是“怎么读菜单”的问题，跟水无关。睡觉、做饭、读书都要走同一条路。
 *
 * ── 本文件自己踩过的实现坑 ────────────────────────
 * A) 软仓的 lib 是**扁平命名空间**：所有模块导出直接挂在 lib 上（如 lib.asList），
 *    不存在 lib.menu 这种按文件分组的子对象。所以导出名统一带 menu 前缀。
 * B) 曾写 `Number(opts.depth) === undefined ? 3 : ...`。Number(undefined) 是 NaN 不是
 *    undefined，条件恒假 → maxDepth 变 NaN → `depth > 0` 恒假 → **子菜单永不下钻**。
 *    “灌满全部”与「睡觉」都藏在第二层，这个 bug 会让功能静默失效。数值一律走 numOr。
 * C) 有些菜单项**不是直接执行**，而是打开弹窗要输入：桥会回 409
 *    unsupported_interactive_input，并带 `needs: "confirm" | "placeAt" | "inputText"`。
 *    典型是「睡觉」（要确认时长）。不带 confirm 去点，会被拒绝，或被静默跳过后
 *    选中了次优项（比如把「休息」当成睡觉）。所以 menuInvokeBest 支持 input 透传。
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
    /** 这一项要弹窗输入（坑 C）：needs 告诉我们缺什么。 */
    needsInput: hay.indexOf("unsupported_interactive_input") >= 0,
    needs: String(data.needs || ""),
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

/**
 * 睡觉配方。
 * 注意：「休息」(onRest) 只是坐下歇一会儿，**不会**推进时间、也压不下疲劳，
 * 所以它只能算很低分的备选，且必须在报告里说清没睡成。
 */
export const menuSleepWants = [
  { words: ["onsleep", "睡觉"], score: 20 },
  { words: ["休息", "onrest"], score: 1 }
];

export const menuSleepRejects = ["拆解", "disassemble", "装备", "equip", "丢弃", "drop", "关", "close", "坐在地上"];

/** 这一项是不是真的要装水。 */
export function menuIsFillEntry(entry) {
  const text = String((entry && entry.label) || "") + " " + String((entry && entry.fn) || "");
  return hasAny(text, FILL_STRONG);
}

/**
 * 执行一个菜单项。extra 会合并进 interact_invoke 的参数里，
 * 用来喂那些 needs_input 的项（如 confirm: true 给「睡觉」）。
 *
 * 返回 { ok, needs, needsInput, result }：
 *   ok=false 且 needsInput=true 表示这一项要弹窗，需要带对应输入再试。
 */
export function* menuInvokeEntry(target, ctx, entry, extra) {
  const base = { target: target, path: entry.path };
  if (entry.fn) base.expectFn = entry.fn;
  const withExtra = Object.assign(base, extra || {});
  const result = yield ctx.call("interact_invoke", withExtra);
  const info = menuReadProbe(result);
  return {
    ok: Boolean(result && result.ok === true),
    needsInput: info.needsInput,
    needs: info.needs,
    result: result
  };
}

/**
 * 一次完整动作：扫描菜单 → 挑最高分项 → 执行；若该项要输入，自动补上默认输入重试。
 * 返回 { ok, entry, result, entries }。ok 只表示**桥接受了动作**，不等于效果已生效。
 */
export function* menuInvokeBest(target, ctx, wants, rejects, options) {
  const opts = options || {};
  const entries = yield* menuScan(target, ctx, opts);
  if (entries.length === 0) return { ok: false, entry: null, result: null, entries: entries };
  const ranked = menuScore(entries, wants, rejects);
  const best = ranked[0];
  if (!best || best.score <= -1000) return { ok: false, entry: best, result: null, entries: ranked };

  let attempt = yield* menuInvokeEntry(target, ctx, best, opts.input);
  if (!attempt.ok && attempt.needsInput) {
    // 坑 C：这一项要弹窗。按桥提示的 needs 补一个安全的默认输入再试一次。
    const defaults = { confirm: true, inputText: "1" };
    const patch = {};
    if (attempt.needs && defaults[attempt.needs] !== undefined) patch[attempt.needs] = defaults[attempt.needs];
    else patch.confirm = true;
    attempt = yield* menuInvokeEntry(target, ctx, best, Object.assign({}, opts.input, patch));
  }
  return { ok: attempt.ok, entry: best, result: attempt.result, entries: ranked };
}
