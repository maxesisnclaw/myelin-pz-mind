/**
 * skills/break_in.js —— 进屋：先走「没锁没钉的门」，再砸「没钉的窗」。
 *
 * ── 这一版是被现场菜单逼出来的 ────────────────────────────────
 * 旧版会去拆木板、撬锁、硬试一试菜单里的每一项，代价是整趟白跑。实测铁证：
 *
 *   · window:2228,6093,0:2 —— smashed / glassRemoved 已经 true，但 barricaded:true。
 *     climb_window 直接回 window_barricaded「the window at ... is barricaded」。
 *     **钉死的窗连「砸窗」这一项菜单都没有**，砸、翻都无意义。
 *   · window（没钉的那种）实测菜单是：
 *       [1]    = 子菜单（标题项，本身不可执行）
 *       [1,1]  = onOpenCloseWindow  「打开窗户」
 *       [1,2]  = onSmashWindow      「打破玻璃」   ← 只有这一项是真破窗
 *       [1,3]  = onOpenCloseCurtain 「关闭窗帘」
 *   · door:2209,6096,0:3 —— barricaded:true 的门，菜单 [1,1] 是 onOpenCloseDoor 但调用回
 *     not_available，[2,1] 只有 ISDisassembleMenu.disassemble「门」——**拆钉死的门要工具**。
 *   · 这一局最早进得去的 18 号房，靠的是 open:true / locked:false 的那扇门。
 *
 * 结论写进硬规矩：**入口不是等来的，但更不是硬试出来的。**
 * 只碰引擎明确让碰的那几种门和窗；其余一律记下状态、报告、走人。
 *
 * ── 这一版修的账：判据自己又抄了一份 ───────────────────────────
 * 判据早就在 lib/doors.js 里定下了（锁着又没对得上钥匙的门直接跳过、能翻的窗优先于锁门），
 * 可这个技能还留着自己写的 skipReason：只看 locked === true，**完全不问身上有没有对得上的钥匙**，
 * 于是判词和别的技能各说各话，收尾也只能看到「门锁着没钥匙」这种硬编码中文。
 * 现场实证（building 18 livingroom，六处出入口）：
 *   · window:2152,6086（可翻、3 米）、window:2155,6093（可翻、5 米）—— 这两扇能走；
 *   · door:2152,6094 等三扇门 locked:true，身上没有任何能对得上的钥匙。
 * 旧账：building 16 那四扇 locked 门被挨个 unlock，recentActions 里连续四条 ISLockDoor
 * 全是 cancelled —— 没有匹配的钥匙，游戏连动作都不肯做完。
 * 现在的规矩（运行期判据全仓只有 lib/doors 这一份）：
 *   · 候选表整体交给 lib/doors.pickEntries：被钉死的、锁着又没对得上钥匙的、
 *     别的楼层的、太远的，在筛选阶段就出局，一步都不走过去；
 *   · 走到跟前再核一次 lib/doors.entryVerdict —— 这几帧里门可能刚被关上锁上；
 *   · **unlock 只在判词是 key（真握着对得上的钥匙）时才发一次**，其余一律不发；
 *   · 窗走 climb_window(objectKey)，门走 door_toggle；
 *   · 收尾的「没碰」原因和「一处也没破开」的原因都用 lib/doors.failureText 翻译，
 *     如实分「门锁着没钥匙」还是「门窗全被钉死」。
 *
 * ── 顺序（硬规矩）────────────────────────────────────────────
 * ① 门优先（开门安静、不要工具、不引僵尸）。候选来自 pickEntries：
 *    barricaded:true（菜单只剩拆解）与 locked:true 且没有对得上钥匙的门一律跳过，
 *    只在报告里记一行「没碰：门被钉死 / 门锁着没钥匙」。
 *    open !== true 的先 door_toggle open，再 nav_goto 走进屋里（有 insideSquare 就冲那一格）。
 * ② 窗：候选同样来自 pickEntries（barricaded !== true 才会在里面，climbable === false 已出局）。
 *    走到窗前 → 探菜单（只读）→ 只认 fn === ISWorldObjectContextMenu.onSmashWindow
 *    （label 里含「打破玻璃 / 砸窗」的同类项只作兜底）→ 点它 →
 *    回读这一行 smashed === true 才算破开 → climb_window → 回读 state.isOutside === false。
 * ③ 探菜单的手法固定：expectFn 传 PROBE_NEVER_MATCH，桥在执行前拒绝并回显真实 fn / label。
 *    先探 [1]（实测是子菜单标题），再探 [1,1] / [1,2] / [1,3]，空了就停。
 *    探到的每一项真实 label 都记进 cfg.labels，收尾原样交给观众。
 * ④ 全程慢走（所有 nav_goto / nav_head 一律 run:false），僵尸 abortDist（默认 6 米）以内立刻收手。
 * ⑤ 收尾如实报：看了几扇窗、几扇门，各自的原始状态（smashed / glassRemoved / open / locked /
 *    barricaded），破开没有，人在不在屋里，为什么没进去（门锁着没钥匙 / 门窗全被钉死），
 *    以及菜单里探到的真实 label 全列。
 *
 * ── 踩过、这一版都守住的坑 ───────────────────────────────────
 * · 菜单索引从 1 起算，0 号恒为空（lib/menu.js 探了 160 项全空的旧账）：从 1 开始。
 * · 数值兜底一律显式判断：Number(undefined) 是 NaN，条件恒假会静默失效。
 * · 等待只打浮字、绝不挪身体（lib/wait.js）：砸窗 / 翻窗这种长动作最怕被自己的移动意图顶掉。
 * · z 取 state.z 的真实值，绝不写死 0；别的楼层的门窗不碰。
 * · lib 是扁平命名空间：lib.asList / lib.distanceBetween / lib.waitUntil / lib.kindOf 直接取，
 *   一律带 typeof 判断（加载顺序会踩空）。
 * · 桥说 ok 不等于生效：砸窗只认回读 smashed，进屋只认回读 isOutside === false。
 */

export const SKILL_META = {
  name: "break_in",
  description:
    "Get indoors only through openings the game actually allows, and let lib/doors decide which " +
    "opening that is. Doors first: any door with barricaded === true (its menu only offers " +
    "ISDisassembleMenu.disassemble, which needs a tool) or locked without a matching carried key is " +
    "skipped and merely reported, and a door is only unlocked when lib/doors says the carried key " +
    "really matches it; unlocked, unbarricaded doors are approached, opened with door_toggle and " +
    "entered with a walking nav_goto. Windows second: only unbarricaded, climbable windows qualify " +
    "(a barricaded window has no smash entry at all and climb_window answers window_barricaded). It " +
    "walks to the window, reads the menu by probing path [1] with a never-matching expectFn, then " +
    "[1,1] / [1,2] / [1,3], invokes only the entry whose fn is " +
    "ISWorldObjectContextMenu.onSmashWindow, and accepts the window as broken solely when re-reading " +
    "that row shows smashed === true; then it climbs through and confirms state.isOutside === false. " +
    "Movement is always a walk, a zombie closer than abortDist metres cancels the trip, and the " +
    "report always states how many windows and doors were looked at with their raw " +
    "smashed/open/locked/barricaded flags, whether anything broke open, whether the body ended up " +
    "indoors, whether the way was blocked by 'locked without a key' or by 'everything boarded up', " +
    "and every real menu label that was probed.",
  params: {
    maxDist: "how far to look for an opening, in tiles (default 12)",
    tries: "how many times one window may be smashed before moving on (default 3)",
    maxTargets: "how many openings to work through at most (default 6)",
    abortDist: "cancel the trip while a zombie is closer than this, in metres (default 6)",
    maxMs: "hard time budget for the whole run, in milliseconds (default 150000)"
  }
};

/** 身体动作的硬上限（走位、探菜单、点菜单、翻窗全算）。 */
const STEP_LIMIT = 72;
const DEFAULT_MAX_MS = 150000;
const DEFAULT_RADIUS = 12;
const DEFAULT_MAX_TARGETS = 6;
const DEFAULT_TRIES = 3;
const DEFAULT_ABORT_DIST = 6;

/** 实测：砸窗的真身就是这一项。 */
const SMASH_FN = "ISWorldObjectContextMenu.onSmashWindow";
/** 实测：路径 [1] 是子菜单标题，砸窗在它的下面。 */
const MENU_HEAD_PATH = [1];
/** 实测 [1,1] 打开窗户 / [1,2] 打破玻璃 / [1,3] 关闭窗帘；多探一项用来判断「没了」。 */
const SUB_INDEXES = [1, 2, 3, 4];
/** 兜底：fn 认不出来时，label 里带这些词也算砸窗。 */
const SMASH_LABEL_WORDS = ["打破玻璃", "砸窗", "打碎", "敲碎", "break glass", "smash"];
/** 探针用的「永不匹配」expectFn：桥在执行前拒绝并回显真实入口，只读无副作用。 */
const MENU_PROBE_MISMATCH = "PROBE_NEVER_MATCH";

const CONFIRM_ROUNDS = 8;
const CLIMB_ROUNDS = 8;
const APPROACH_MS = 14000;
const ENTER_MS = 12000;

/* ── 小工具 ─────────────────────────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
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

function round1(value) {
  return Math.round(num(value, 0) * 10) / 10;
}

function metres(distance) {
  if (!Number.isFinite(distance)) return "没测到";
  return round1(distance).toFixed(1);
}

function doorsOf(raw) {
  return lib.asList(((raw || {}).doors || {}).doors);
}

/**
 * 门窗判据（lib/doors.js）的唯一入口。
 * 优先命名空间 lib.doors，取不到就退回扁平的 lib 本身 —— 两条路给的是同一套函数，
 * 这个技能不许再自己抄一份「锁着就跳过」的判据（那正是这一版修掉的账）。
 */
function doorRules() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.entryVerdict === "function") return shared;
  return lib;
}

/** 这一行是门还是窗；认不出来返回空串。 */
function rowKind(row) {
  if (!row) return "";
  const rules = doorRules();
  const helper = rules && typeof rules.kindOf === "function" ? rules.kindOf : lib.kindOf;
  if (typeof helper === "function") {
    const kind = helper(row);
    if (kind === "window" || kind === "door") return kind;
    return "";
  }
  const type = String(row.type || "");
  if (type === "window") return "window";
  if (type === "door") return "door";
  return "";
}

/**
 * 这一扇门 / 窗值不值得走过去试 —— 判据只在 lib/doors.entryVerdict 这一处。
 * 判 locked 的门（锁着、身上没有对得上的钥匙）在这里就出局：不走过去、不试 unlock。
 * 连判据都取不到时按最保守的口径办：认不出的一律不动。
 */
function verdictOf(raw, row, options) {
  const rules = doorRules();
  if (rules && typeof rules.entryVerdict === "function") {
    const verdict = rules.entryVerdict(raw, row, options);
    if (verdict && typeof verdict === "object") return verdict;
  }
  return { ok: false, reason: "other" };
}

/** 失败种类的短标签（门锁着没钥匙 / 门窗全被钉死 / …），直接用 lib/doors 的那一份。 */
function failLabel(reason) {
  const rules = doorRules();
  const table = rules && rules.FAIL_LABEL;
  if (table && typeof table === "object" && typeof table[String(reason)] === "string") {
    return table[String(reason)];
  }
  const local = {
    barricade: "门窗全被钉死",
    locked: "门锁着没钥匙",
    unreachable: "够不到",
    blocked: "打不开",
    far: "离得太远",
    other: "认不出入口"
  };
  return local[String(reason)] || "进不去";
}

/** 「门锁着没钥匙 4 扇，门窗全被钉死 2 处」这种一句话；一条都没命中返回空串。 */
function failureText(votes) {
  const rules = doorRules();
  if (rules && typeof rules.countReasons === "function" && typeof rules.failureText === "function") {
    return String(rules.failureText(rules.countReasons(votes)) || "");
  }
  const counts = {};
  for (const key of Object.keys(votes || {})) {
    const reason = String(votes[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
  }
  const parts = [];
  for (const reason of ["barricade", "locked", "unreachable", "blocked", "far", "other"]) {
    if (num(counts[reason], 0) > 0) parts.push(failLabel(reason) + " " + num(counts[reason], 0));
  }
  return parts.join("，");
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

/** 快照里这一扇门窗的最新一行；不在视野里返回 null。 */
function rowOf(raw, objectKey) {
  const key = String(objectKey);
  for (const row of doorsOf(raw)) {
    if (!row) continue;
    if (String(row.objectKey) === key) return row;
  }
  return null;
}

/** 人是不是**确定在室内**：只认引擎明说 isOutside === false。 */
function insideConfirmed(raw) {
  return ((raw || {}).state || {}).isOutside === false;
}

function squareOf(row) {
  const square = row && row.insideSquare;
  if (!square) return null;
  const x = Number(square.x);
  const y = Number(square.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    z: Number.isFinite(Number(square.z)) ? Number(square.z) : null
  };
}

/** 世界物体的菜单目标：坐标 + kind 必填（漏了桥会 400）。 */
function worldTarget(row) {
  return { kind: "world", x: Number(row.x), y: Number(row.y), z: num(row.z, 0) };
}

function short(text, limit) {
  const value = String(text === undefined || text === null ? "" : text).trim();
  const cap = Math.max(8, Math.round(num(limit, 40)));
  if (value === "") return "没回原因";
  return value.length > cap ? value.slice(0, cap) + "…" : value;
}

/** 一行门窗的原始状态，报告里原样交给观众。 */
function stateText(row) {
  if (!row) return "快照里已经看不到了";
  return [
    "smashed:" + (row.smashed === true),
    "glassRemoved:" + (row.glassRemoved === true),
    "open:" + (row.open === true),
    "locked:" + (row.locked === true),
    "barricaded:" + (row.barricaded === true)
  ].join(" ");
}

/** 玻璃真的没了：smashed 为准，glassRemoved 作同等证据（钉死的窗已在候选阶段被排除）。 */
function windowBroken(row) {
  if (!row) return false;
  if (row.barricaded === true) return false;
  return row.smashed === true || row.glassRemoved === true;
}

/* ── 一次身体动作：过步数闸门 ─────────────────────────────── */

function* call(ctx, cfg, name, args) {
  if (cfg.left <= 0) return { ok: false, error: "步数用尽" };
  cfg.left -= 1;
  const result = yield ctx.call(name, args);
  return result || { ok: false, error: "桥没回话" };
}

/* ── 威胁闸门 ───────────────────────────────────────────────── */

function threatOk(ctx, cfg) {
  const near = nearestZombie(ctx.raw() || {});
  if (near < cfg.threatAbort) {
    cfg.aborted = true;
    if (!(cfg.abortDistance <= near)) cfg.abortDistance = near;
    return false;
  }
  return true;
}

/* ── 菜单：探（只读）→ 认 → 点 ─────────────────────────────── */

function readProbe(result) {
  const data = (result && result.data) || {};
  const rawError = String((result && result.error) || "");
  const message = String(data.message || "");
  const hay = (rawError + " " + message + " " + String(data.fn || "") + " " + String(data.label || "")).toLowerCase();
  return {
    ok: Boolean(result && result.ok === true),
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    raw: rawError !== "" ? rawError : message,
    empty: hay.indexOf("no option at path") >= 0,
    submenu: hay.indexOf("submenu header") >= 0,
    needsInput: hay.indexOf("unsupported_interactive_input") >= 0
  };
}

function pathText(path) {
  return "/" + lib.asList(path).join(".");
}

/** fn 名太长，报告里把命名空间前缀剥掉。 */
function fnShort(fn) {
  return String(fn || "").replace(/^ISWorldObjectContextMenu\./, "");
}

/** 记一条真实的菜单项：path + label + fn，去重后进 cfg.labels。 */
function noteLabel(cfg, path, info) {
  const label = String(info.label || "").trim();
  const fn = String(info.fn || "").trim();
  if (label === "" && fn === "") return;
  const text =
    pathText(path) + " " + (label !== "" ? label : "（没有 label）") + (fn !== "" ? "[" + fnShort(fn) + "]" : "");
  if (cfg.labels.indexOf(text) < 0) cfg.labels.push(text);
}

function* probeAt(ctx, cfg, target, path) {
  const result = yield* call(ctx, cfg, "interact_invoke", {
    target: target,
    path: path,
    expectFn: MENU_PROBE_MISMATCH
  });
  const info = readProbe(result);
  noteLabel(cfg, path, info);
  return info;
}

function labelLooksLikeSmash(entry) {
  const text = String(entry.label || "").toLowerCase() + " " + String(entry.fn || "").toLowerCase();
  for (const word of SMASH_LABEL_WORDS) {
    if (text.indexOf(String(word).toLowerCase()) >= 0) return true;
  }
  return false;
}

/**
 * 读一扇窗的菜单（纯观察，不点任何真实动作）。
 * ① 先探 [1]：实测那是子菜单标题；
 * ② 再探 [1,1] / [1,2] / [1,3]（[1,4] 用来确认「这一层没了」）；
 * ③ 只认 fn === SMASH_FN 那一项；认不到才退回 label 里的「打破玻璃 / 砸窗」。
 * 返回 { entry|null, note }。
 */
function* readWindowMenu(ctx, cfg, target) {
  const head = yield* probeAt(ctx, cfg, target, MENU_HEAD_PATH.slice());
  if (head.fn === SMASH_FN) {
    return { entry: { path: MENU_HEAD_PATH.slice(), fn: head.fn, label: head.label }, note: "" };
  }
  if (head.empty) {
    return { entry: null, note: "路径 [1] 就空了（" + short(head.raw, 32) + "）" };
  }

  const children = [];
  for (const index of SUB_INDEXES) {
    if (cfg.left <= 0) break;
    const path = MENU_HEAD_PATH.concat([index]);
    const info = yield* probeAt(ctx, cfg, target, path);
    if (info.empty) break;
    if (info.submenu) continue;
    if (info.fn === "" && info.label === "") continue;
    children.push({ path: path, fn: info.fn, label: info.label });
  }

  for (const child of children) {
    if (child.fn === SMASH_FN) return { entry: child, note: "" };
  }
  for (const child of children) {
    if (labelLooksLikeSmash(child)) return { entry: child, note: "按 label 认的砸窗项" };
  }
  if (children.length === 0) {
    return { entry: null, note: "[1] 下面没读到可执行项" + (head.submenu ? "（只有子菜单标题）" : "") };
  }
  return { entry: null, note: "子菜单里没有 onSmashWindow" };
}

/** 真的点一项；要弹窗输入时补一次 confirm 再试（桥说 ok 也不等于生效，调用方必须回读）。 */
function* invokeEntry(ctx, cfg, target, entry) {
  const args = { target: target, path: entry.path };
  if (entry.fn) args.expectFn = entry.fn;

  let result = yield* call(ctx, cfg, "interact_invoke", args);
  let info = readProbe(result);
  if (info.needsInput && info.ok !== true) {
    const again = { target: target, path: entry.path, confirm: true };
    if (entry.fn) again.expectFn = entry.fn;
    result = yield* call(ctx, cfg, "interact_invoke", again);
    info = readProbe(result);
  }
  const ok = Boolean(result && result.ok === true);
  return { ok: ok, error: ok ? "" : info.raw || "菜单没执行" };
}

/* ── 回读验收 ───────────────────────────────────────────────── */

/** 等这一行门窗的某个条件成立（只打浮字，不碰身体）。 */
function* waitRow(ctx, objectKey, test, rounds) {
  const check = () => {
    const row = rowOf(ctx.raw() || {}, objectKey);
    if (!row) return null;
    return test(row) ? row : null;
  };
  const now = check();
  if (now) return now;

  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    const got = yield* waiter(ctx, () => check() !== null, rounds);
    return got ? check() : null;
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return check();
}

/** 等「人真的在屋里」：判据只认 state.isOutside === false。 */
function* waitInside(ctx, rounds) {
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    return yield* waiter(ctx, () => insideConfirmed(ctx.raw() || {}), rounds);
  }
  const total = Math.max(1, Math.round(Number(rounds) || 1));
  for (let index = 0; index < total; index += 1) yield ctx.emit("", "act");
  return insideConfirmed(ctx.raw() || {});
}

/* ── 候选 ───────────────────────────────────────────────────── */

/**
 * 候选表整体交给 lib/doors.pickEntries：被钉死的、锁着又没对得上钥匙的、别的楼层的、
 * 太远的，在筛选阶段就出局 —— 这里的 doors / windows 每一个都值得走一趟。
 * 出局的每一处都进 skipped，并带着 lib/doors 的判词（门锁着没钥匙 / 门窗全被钉死 / …），
 * 报告里点名，收尾再用 failureText 汇总。
 */
function buildPlan(raw, cfg) {
  const rules = doorRules();
  const limit = Math.max(1, cfg.maxTargets + 4);
  const picked = rules && typeof rules.pickEntries === "function"
    ? rules.pickEntries(raw, { maxDist: cfg.radius, z: cfg.floor, limit: limit })
    : null;

  const skipped = [];
  for (const one of lib.asList(picked && picked.rejected)) {
    if (!one) continue;
    const row = rowOf(raw, one.objectKey) || { objectKey: one.objectKey, type: "" };
    const kind = rowKind(row) || "door";
    const reason = String(one.reason || "other");
    skipped.push({
      kind: kind,
      key: String(one.objectKey),
      row: row,
      reason: reason,
      why: failLabel(reason)
    });
    cfg.verdicts[String(one.objectKey)] = reason;
  }

  const doors = [];
  const windows = [];
  for (const row of lib.asList(picked && picked.list)) {
    if (!row) continue;
    const kind = rowKind(row);
    if (kind === "") continue;
    const declared = Number(row.distance);
    const distance = Number.isFinite(declared)
      ? declared
      : lib.distanceBetween(posOf(raw), { x: num(row.x, 0), y: num(row.y, 0) });
    const item = { kind: kind, key: String(row.objectKey), row: row, distance: distance };
    if (kind === "window") windows.push(item);
    else doors.push(item);
  }

  doors.sort((left, right) => {
    const leftOpen = left.row.open === true ? 0 : 1;
    const rightOpen = right.row.open === true ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    return left.distance - right.distance;
  });
  windows.sort((left, right) => {
    const leftBroken = windowBroken(left.row) ? 0 : 1;
    const rightBroken = windowBroken(right.row) ? 0 : 1;
    if (leftBroken !== rightBroken) return leftBroken - rightBroken;
    return left.distance - right.distance;
  });

  return { doors: doors, windows: windows, skipped: skipped };
}

/* ── 走位 ───────────────────────────────────────────────────── */

/** 走到门窗旁边：nav_approach 优先，被占用就慢走补一脚。全程 run:false。 */
function* approachTo(ctx, cfg, row) {
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : cfg.floor;
  const first = yield* call(ctx, cfg, "nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (first && first.ok === true) return { ok: true };

  const second = yield* call(ctx, cfg, "nav_goto", {
    x: Number(row.x),
    y: Number(row.y),
    z: z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1.5,
    timeoutMs: APPROACH_MS
  });
  if (second && second.ok === true) return { ok: true };
  return {
    ok: false,
    error: String((first && first.error) || (second && second.error) || "")
  };
}

/** 慢走进屋里：优先 insideSquare，没有就顶门口那一格；落点被吃掉时朝方位补一脚。 */
function* walkInside(ctx, cfg, row) {
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : cfg.floor;
  const square = squareOf(row);
  const goal = square !== null
    ? { x: square.x, y: square.y, z: Number.isFinite(Number(square.z)) ? Number(square.z) : z }
    : { x: Number(row.x), y: Number(row.y), z: z };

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
  if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: square !== null ? "走进屋里那一格" : "从门口迈进去" };

  if (typeof lib.bearingBetween === "function" && cfg.left > 0) {
    const dir = lib.bearingBetween(posOf(ctx.raw() || {}), goal);
    yield* call(ctx, cfg, "nav_head", {
      dir: dir,
      dist: 2,
      run: false,
      threatGuard: false,
      bleedGuard: false
    });
    if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "朝屋里顶了一步" };
  }
  return { ok: false, error: "", note: "开了没迈进去" };
}

/* ── 门：open → 走进屋 ─────────────────────────────────────── */

function* breachDoor(ctx, cfg, item) {
  let live = rowOf(ctx.raw() || {}, item.key) || item.row;

  // 判据同一份：走到这儿了也再核一次，锁着又没对得上钥匙的门一步都不多走、一条 unlock 都不发。
  const verdict = verdictOf(ctx.raw() || {}, live, { z: cfg.floor });
  if (verdict.ok !== true) {
    const reason = String(verdict.reason || "other");
    cfg.verdicts[item.key] = reason;
    return { ok: false, skip: true, why: failLabel(reason) };
  }

  const approach = yield* approachTo(ctx, cfg, live);
  if (!approach.ok) return { ok: false, error: approach.error, why: "走不到门口" };
  if (threatOk(ctx, cfg) !== true) return { ok: false, aborted: true };

  live = rowOf(ctx.raw() || {}, item.key) || live;
  const again = verdictOf(ctx.raw() || {}, live, { z: cfg.floor });
  if (again.ok !== true) {
    const reason = String(again.reason || "other");
    cfg.verdicts[item.key] = reason;
    return { ok: false, skip: true, why: failLabel(reason) };
  }

  // 只有判词是 key —— 身上真握着对得上的钥匙 —— 才允许解一次锁。
  if (live.locked === true && again.reason === "key") {
    yield* call(ctx, cfg, "door_toggle", { objectKey: item.key, op: "unlock" });
    const unlocked = yield* waitRow(ctx, item.key, (one) => one.locked !== true, CONFIRM_ROUNDS);
    if (!unlocked) {
      cfg.verdicts[item.key] = "locked";
      return { ok: false, skip: true, why: failLabel("locked") };
    }
    live = unlocked;
    cfg.locksPicked += 1;
  }

  if (live.open !== true) {
    const toggled = yield* call(ctx, cfg, "door_toggle", { objectKey: item.key, op: "open" });
    const after = yield* waitRow(ctx, item.key, (one) => one.open === true, CONFIRM_ROUNDS);
    if (!after) {
      cfg.verdicts[item.key] = "blocked";
      return {
        ok: false,
        error: String((toggled && toggled.error) || ""),
        why: "门推不开（回读 open 还是 false）"
      };
    }
    live = after;
    cfg.doorsOpened += 1;
    yield ctx.emit("门开了（" + item.key + "）", "gain");
  }

  const inside = yield* walkInside(ctx, cfg, live);
  if (inside.ok) return { ok: true, how: "开门进屋", detail: String(inside.how || "") };
  return { ok: false, error: inside.error || "", why: inside.note || "开了没迈进去" };
}

/* ── 窗：探菜单 → 砸 → 回读 smashed → 翻 ──────────────────── */

function* breachWindow(ctx, cfg, item) {
  let live = rowOf(ctx.raw() || {}, item.key) || item.row;

  const verdict = verdictOf(ctx.raw() || {}, live, { z: cfg.floor });
  if (verdict.ok !== true) {
    const reason = String(verdict.reason || "other");
    cfg.verdicts[item.key] = reason;
    return { ok: false, skip: true, why: failLabel(reason) };
  }

  const approach = yield* approachTo(ctx, cfg, live);
  if (!approach.ok) return { ok: false, error: approach.error, why: "走不到窗前" };
  if (threatOk(ctx, cfg) !== true) return { ok: false, aborted: true };

  let lastError = "";
  let lastNote = "";
  let smashed = windowBroken(rowOf(ctx.raw() || {}, item.key) || live);

  for (let attempt = 0; !smashed && attempt < cfg.tries; attempt += 1) {
    if (cfg.left <= 0) return { ok: false, error: "步数用尽", why: "步数用尽" };
    if (threatOk(ctx, cfg) !== true) return { ok: false, aborted: true };

    live = rowOf(ctx.raw() || {}, item.key) || live;
    // 这几帧里窗可能刚被钉死：判据同一份，出局就把 lib/doors 的判词记上。
    const now = verdictOf(ctx.raw() || {}, live, { z: cfg.floor });
    if (now.ok !== true) {
      const reason = String(now.reason || "other");
      cfg.verdicts[item.key] = reason;
      return { ok: false, skip: true, why: failLabel(reason) };
    }

    const menu = yield* readWindowMenu(ctx, cfg, worldTarget(live));
    if (menu.entry === null) {
      // 菜单里根本没有砸窗这一项：再探多少次都是同一份菜单，别浪费步数。
      lastNote = menu.note || "菜单里没有砸窗项";
      return { ok: false, error: lastError, why: lastNote };
    }

    const invoked = yield* invokeEntry(ctx, cfg, worldTarget(live), menu.entry);
    if (!invoked.ok) {
      lastError = invoked.error || lastError;
      yield ctx.emit("点「" + short(menu.entry.label || fnShort(menu.entry.fn), 12) + "」没成（" + short(lastError, 28) + "）", "warn");
      continue;
    }

    const broken = yield* waitRow(ctx, item.key, windowBroken, CONFIRM_ROUNDS);
    if (broken) {
      smashed = true;
      cfg.windowsBroken += 1;
      yield ctx.emit("砸开了窗（" + item.key + "，回读 smashed:" + (broken.smashed === true) + "）", "gain");
      live = broken;
      break;
    }
    lastNote = "点了「" + String(menu.entry.label || fnShort(menu.entry.fn)) + "」也 ok，但回读 smashed 还是 false";
    yield ctx.emit("这一下没砸开（回读 smashed:false）", "warn");
  }

  if (!smashed) {
    live = rowOf(ctx.raw() || {}, item.key) || live;
    return { ok: false, error: lastError, why: lastNote || "砸不开" };
  }

  // 破开了：翻进去，只认 isOutside === false。
  if (cfg.left <= 0) return { ok: false, error: "步数用尽", why: "破开了但步数用尽没翻" };
  const climb = yield* call(ctx, cfg, "climb_window", { objectKey: item.key });
  if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "砸窗翻进去" };

  const inside = yield* walkInside(ctx, cfg, rowOf(ctx.raw() || {}, item.key) || live);
  if (inside.ok) return { ok: true, how: inside.how };

  if (cfg.left > 0) {
    const again = yield* call(ctx, cfg, "climb_window", { objectKey: item.key });
    if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "砸窗翻进去" };
    return {
      ok: false,
      error: String((again && again.error) || (climb && climb.error) || (inside.error || "")),
      why: "破开了没翻进去"
    };
  }
  return { ok: false, error: String((climb && climb.error) || ""), why: "破开了没翻进去" };
}

/* ── 收尾报告 ───────────────────────────────────────────────── */

function reportOf(cfg, raw) {
  const parts = [];
  const looked = cfg.records.length;
  parts.push("看了 " + cfg.windowsLooked + " 扇窗、" + cfg.doorsLooked + " 扇门" + (looked > 0 ? "" : "（一个候选都没有）"));

  const detail = [];
  for (const record of cfg.records) {
    const unit = record.kind === "window" ? "窗" : "门";
    detail.push(unit + " " + record.key + "（" + record.state + "）→ " + (record.outcome || "没走到"));
  }
  if (detail.length > 0) parts.push(detail.join("；"));

  for (const skip of cfg.skippedRows) {
    const unit = skip.kind === "window" ? "窗" : "门";
    detail.push(unit + " " + skip.key + "（" + stateText(skip.row) + "）→ 没碰：" + skip.why);
  }

  const broke = [];
  if (cfg.windowsBroken > 0) broke.push("砸开 " + cfg.windowsBroken + " 扇窗");
  if (cfg.doorsOpened > 0) broke.push("推开 " + cfg.doorsOpened + " 扇门");
  if (cfg.locksPicked > 0) broke.push("用对上的钥匙开了 " + cfg.locksPicked + " 把锁");
  parts.push(broke.length > 0 ? broke.join("、") : "一处也没破开");
  parts.push(insideConfirmed(raw) ? "人已经在屋里" : "人还在室外");

  // 哪一处是因为什么没进去：门锁着没钥匙该换楼，门窗全被钉死等撬棍。
  const why = failureText(cfg.verdicts);
  if (why !== "") parts.push("没进去的原因：" + why);

  if (cfg.labels.length > 0) parts.push("探到的菜单：" + cfg.labels.join("；"));

  const tail = [];
  if (cfg.aborted === true) tail.push("僵尸贴到 " + metres(cfg.abortDistance) + " 米收手");
  else if (cfg.timedOut === true) tail.push("超时收工（" + Math.round(cfg.maxMs / 1000) + " 秒）");
  else if (cfg.left <= 0) tail.push("步数用完了");
  if (cfg.lastError !== "") tail.push("桥最后回：" + short(cfg.lastError, 48));

  return parts.join("；") + (tail.length > 0 ? "；" + tail.join("；") : "");
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};

  if (startState.playerDead === true) return ctx.done("人已经死了，进屋这趟不出发");

  const cfg = {
    radius: Math.max(2, num(options.maxDist, DEFAULT_RADIUS)),
    tries: Math.max(1, Math.round(num(options.tries, DEFAULT_TRIES))),
    maxTargets: Math.max(1, Math.round(num(options.maxTargets, DEFAULT_MAX_TARGETS))),
    threatAbort: Math.max(0.5, num(options.abortDist, DEFAULT_ABORT_DIST)),
    maxMs: Math.max(10000, num(options.maxMs, DEFAULT_MAX_MS)),
    left: STEP_LIMIT,
    floor: floorOf(startRaw, 0),
    startTick: null,
    records: [],
    skippedRows: [],
    labels: [],
    verdicts: {},
    windowsLooked: 0,
    doorsLooked: 0,
    windowsBroken: 0,
    doorsOpened: 0,
    locksPicked: 0,
    dead: {},
    lastError: "",
    aborted: false,
    abortDistance: Infinity,
    timedOut: false
  };

  const startTick = Number(startRaw.tick);
  cfg.startTick = Number.isFinite(startTick) && startTick > 0 ? startTick : null;

  const timeUp = () => {
    if (cfg.startTick === null) return false;
    const tick = Number((ctx.raw() || {}).tick);
    if (!Number.isFinite(tick) || tick <= 0) return false;
    return tick - cfg.startTick >= cfg.maxMs;
  };

  // 已经在屋里就不必动手（这一步是在帮倒忙）。
  if (insideConfirmed(startRaw)) {
    return ctx.done("人已经在屋里（isOutside=false），不用进屋");
  }

  const startNear = nearestZombie(startRaw);
  if (startNear < cfg.threatAbort) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，进屋这趟先放，先躲");
  }

  const plan = buildPlan(startRaw, cfg);
  cfg.skippedRows = plan.skipped;

  yield ctx.emit(
    "进屋：半径 " + Math.round(cfg.radius) + " 格内 " + plan.doors.length + " 扇门、",
    "act"
  );
  yield ctx.emit(
    plan.windows.length + " 扇窗能试；钉死/锁着没钥匙的 " + plan.skipped.length + " 处不碰，先走门再砸窗，只慢走",
    "act"
  );

  if (plan.doors.length === 0 && plan.windows.length === 0) {
    const inSnapshot = doorsOf(startRaw).length;
    const why = failureText(cfg.verdicts);
    const reason = inSnapshot === 0
      ? "门窗快照是空的（半径 " + Math.round(cfg.radius) + " 格内一处都没有），得先走近点再看"
      : "快照里 " + inSnapshot + " 处入口，没有一处是能走的（" + (why || "全被筛掉了") + "）";
    return ctx.done(reason + "；" + reportOf(cfg, ctx.raw() || {}));
  }

  const queue = plan.doors.concat(plan.windows);
  let worked = 0;

  for (const item of queue) {
    if (worked >= cfg.maxTargets) break;
    if (cfg.left <= 0) break;
    if (cfg.dead[item.key] === true) continue;
    if (timeUp() === true) {
      cfg.timedOut = true;
      break;
    }
    if (threatOk(ctx, cfg) !== true) break;
    if (insideConfirmed(ctx.raw() || {})) break;

    // 走动这几帧里门窗可能变了（刚被钉死 / 刚被人推开）：一律以最新快照为准。
    const live = rowOf(ctx.raw() || {}, item.key) || item.row;
    const kindText = item.kind === "window" ? "窗" : "门";
    const hereNow = posOf(ctx.raw() || {});
    const at = { x: num(live.x, item.row.x), y: num(live.y, item.row.y) };
    const reachNow = lib.distanceBetween(hereNow, at);
    if (reachNow > cfg.radius + 2) continue;

    // 同一份判据：走到跟前再核一次。
    const early = verdictOf(ctx.raw() || {}, live, { z: cfg.floor });
    if (early.ok !== true) {
      const reason = String(early.reason || "other");
      cfg.verdicts[item.key] = reason;
      cfg.skippedRows.push({ kind: item.kind, key: item.key, row: live, reason: reason, why: failLabel(reason) });
      cfg.dead[item.key] = true;
      yield ctx.emit(kindText + " " + item.key + " 不动手（" + failLabel(reason) + "）", "warn");
      continue;
    }

    worked += 1;
    if (item.kind === "window") cfg.windowsLooked += 1;
    else cfg.doorsLooked += 1;

    const record = { kind: item.kind, key: item.key, state: stateText(live), outcome: "" };
    cfg.records.push(record);

    yield ctx.emit(
      "去够" + kindText + " " + item.key + "（" + round1(reachNow) + " 格，" +
        (item.kind === "window" ? (windowBroken(live) ? "玻璃已经没了" : "探菜单找砸窗") : (live.open === true ? "本来就开着" : "推开它")) + "）",
      "act"
    );

    const result = item.kind === "window"
      ? yield* breachWindow(ctx, cfg, item)
      : yield* breachDoor(ctx, cfg, item);

    if (result.ok === true) {
      const atNow = posOf(ctx.raw() || {});
      record.outcome = "进去了（" + String(result.how || (item.kind === "window" ? "砸窗翻进去" : "开门进屋")) +
        (result.detail ? "，" + result.detail : "") + "）";
      yield ctx.emit(
        "在 (" + Math.round(atNow.x) + "," + Math.round(atNow.y) + ") 进了屋（" + record.outcome + "）",
        "gain"
      );
      return ctx.done(
        "在 (" + Math.round(atNow.x) + "," + Math.round(atNow.y) + ") 进了屋（" + record.outcome + "）；" +
          reportOf(cfg, ctx.raw() || {})
      );
    }

    if (result.aborted === true) {
      record.outcome = "僵尸太近，收手";
      break;
    }
    if (result.skip === true) {
      record.outcome = "没碰：" + String(result.why || "这一处不能用");
      cfg.dead[item.key] = true;
      continue;
    }
    record.outcome = String(result.why || "没成") + (result.error ? "（桥回：" + short(result.error, 40) + "）" : "");
    cfg.lastError = String(result.error || cfg.lastError || "");
    cfg.dead[item.key] = true;
    yield ctx.emit(
      "这" + (item.kind === "window" ? "扇窗" : "扇门") + "没成（" + short(record.outcome, 44) + "），换下一处",
      "warn"
    );
  }

  if (insideConfirmed(ctx.raw() || {})) {
    return ctx.done("人已经在屋里了；" + reportOf(cfg, ctx.raw() || {}));
  }
  if (cfg.aborted === true) {
    return ctx.done("僵尸贴到 " + metres(cfg.abortDistance) + " 米，进屋收手先躲；" + reportOf(cfg, ctx.raw() || {}));
  }
  return ctx.done(reportOf(cfg, ctx.raw() || {}));
}
