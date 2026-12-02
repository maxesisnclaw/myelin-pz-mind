/**
 * skills/break_in.js —— 门全锁、窗全钉死的时候，主动破开一个入口进屋。
 *
 * ── 为什么必须有这一条 ────────────────────────────────────────
 * 现场铁证：镇上 building 15 / 16 的三扇门全是 locked:true，钥匙圈里 0 件东西；
 * 唯一进得去的 building 18 已经翻过 10 个容器、没有鞋。
 * 其余房子门窗全锁 / 全钉死。于是整代人的死链是这样的：
 *   进不了屋 → 拿不到鞋和布 → 赤脚磨伤（Foot_L / Foot_R 一路掉血）→ 感染 →
 *   无布可包 → 血从 97 一直掉到 0。第 15 / 16 代都差点走在这条链上。
 * lib/doors.js 的 pickEntries 是**判断值不值得走过去**的口径（锁着没钥匙的直接跳过、
 * 钉死的直接跳过），它永远不会主动破开什么 —— 所以「没有入口」这件事它帮不上忙。
 * 这里补的就是那一层：**入口不是等来的，是砸出来的**。
 *
 * ── 这一版的顺序（硬规矩）────────────────────────────────────
 * ① 先用 doors 快照筛「12 格内、带 insideSquare、barricaded !== true、smashed !== true」的窗。
 *    已经 smashed / open 的窗排最前面（不用菜单，直接翻）；
 *    其次是可以砸的窗；再次是钉死的窗、锁着的门（要拆木板 / 撬）；最后是普通关着的门。
 * ② 走到窗前（nav_approach，慢走），**先探菜单再点**：
 *    interact_invoke 的 expectFn 故意传一个永不匹配的值，桥会在执行前拒绝并回显这一项真实的
 *    fn / label / message —— 这是唯一安全的读菜单手段（lib/menu.js 里记着「拿真实动作猜索引，
 *    把牛奶点成了装备」的旧账）。按 fn+label 打分，含 smash / destroy / 碎 / 砸 的拿最高分，
 *    含 equip / 装备 / 丢弃 / 钉上 的直接判死刑。只有分数 > 0 才真的点下去。
 * ③ 点完**回读这一行窗的 smashed === true**（玻璃拆掉 glassRemoved 同样算破开）才算破开，
 *    桥说 ok 不算。一扇窗最多试 tries（默认 3）次，菜单里根本没有砸窗这一项就不硬试。
 * ④ 窗破开后 climb_window 翻进去，落点被窗框吃掉时朝 insideSquare 补一脚 nav_goto，
 *    最后**回读 state.isOutside === false** 才算进屋，进屋立刻打浮字「在 (x,y) 砸窗进屋」。
 * ⑤ 所有窗都 barricaded === true 时，挑最近的一扇钉死窗或锁着的门，
 *    先用菜单拆木板 / 撬（removeBarricade / pry / unbarricade / 拆 / 撬），
 *    回读 barricaded !== true 之后再砸窗或开门。锁着的门也走同一条路：撬开 → door_toggle open。
 * ⑥ 全程慢走（run:false），僵尸 abortDist（默认 6 米）以内立刻收手 —— 破门时被人堵在门口是必死。
 * ⑦ 收尾如实报三件事：试了几扇窗 / 几扇门、破开没有、进屋没有；外加
 *    「最近一扇 X 没破开」的原始 error，或者「菜单里只看到 A、B」——猜不到就原样交回去。
 *
 * ── 几条踩过的坑，这一版都守住了 ─────────────────────────────
 * · 菜单索引从 1 起算，0 号恒为空（lib/menu.js 探了 160 项全空的旧账）：扫描一律从 1 开始。
 * · 数值兜底一律 numOr 风格：`Number(undefined)` 是 NaN 不是 undefined，条件恒假会静默失效。
 * · 等待只打浮字、绝不挪身体（lib/wait.js）：破窗 / 翻窗这种长动作最怕被自己的移动意图顶掉。
 * · z 永远取 state.z 的真实值，绝不写死 0；别的楼层的门窗不碰。
 * · lib 是扁平命名空间：lib.asList / lib.distanceBetween / lib.waitUntil / lib.keyMatches 直接取，
 *   一律带 typeof 判断（加载顺序会踩空）。
 */

export const SKILL_META = {
  name: "break_in",
  description:
    "Break into a building when every door is locked and every window is barricaded. Windows inside " +
    "maxDist that carry an insideSquare and are neither barricaded nor smashed come first: it walks up, " +
    "reads the real right-click menu by probing with a never-matching expectFn, picks the smash / " +
    "break-glass entry, invokes it, and only accepts success when re-reading that window row shows " +
    "smashed === true. When every window is barricaded it takes the nearest barricaded window or locked " +
    "door and probes for a remove-barricade / pry entry first, then smashes or opens. Once a window is " +
    "open it climbs through, steps onto the insideSquare if the window frame eats the landing, and " +
    "confirms state.isOutside === false before reporting 'broke in at (x,y)'. Movement is always a walk, " +
    "a zombie closer than abortDist metres cancels the break-in, each opening gets at most tries attempts, " +
    "and the closing report always states how many windows and doors were tried, whether anything broke " +
    "open and whether the body actually ended up indoors — quoting the raw bridge error or the menu labels " +
    "it did see when a guess failed.",
  params: {
    maxDist: "how far to look for a window or door to break, in tiles (default 12)",
    tries: "how many times one window or door may be attempted before moving on (default 3)",
    maxTargets: "how many openings to work through at most (default 5)",
    abortDist: "cancel the break-in while a zombie is closer than this, in metres (default 6)",
    maxMs: "hard time budget for the whole run, in milliseconds (default 150000)"
  }
};

/** 身体动作的硬上限（探菜单、走位、点菜单、翻窗、补走位全算）。 */
const STEP_LIMIT = 64;
/** 一趟的时间上限（毫秒）：靠 raw.tick 判断，读不到就不设限。 */
const DEFAULT_MAX_MS = 150000;
/** 默认搜索半径（格）。 */
const DEFAULT_RADIUS = 12;
/** 默认最多试几处入口。 */
const DEFAULT_MAX_TARGETS = 5;
/** 同一处入口最多试几次（一扇窗最多试 3 次）。 */
const DEFAULT_TRIES = 3;
/** 僵尸这根线以内立刻收手（米）。 */
const DEFAULT_ABORT_DIST = 6;
/** 每层菜单探几个索引：索引从 1 起，0 号恒空。 */
const PROBE_COUNT = 6;
/** 菜单往下钻几层：砸窗 / 拆木板都在第一层，留 1 层给子菜单。 */
const PROBE_DEPTH = 1;
/** 一处入口最多真的点几个菜单项（第一个不行再试第二个）。 */
const MENU_TRIES = 2;
/** 回读落地（smashed / barricaded / isOutside）允许等几回合。 */
const CONFIRM_ROUNDS = 8;
const CLIMB_ROUNDS = 8;
/** 一次走位 / 落点的租约。 */
const APPROACH_MS = 14000;
const ENTER_MS = 12000;
/** 探针用的「永不匹配」expectFn：桥会在执行前拒绝并回显真实入口，只读无副作用。 */
const MENU_PROBE_MISMATCH = "PROBE_NEVER_MATCH";

/** 砸窗：smash / break / 碎 / 砸。分数最高的两档分开写，「砸」比「玻璃」更能说明这是动作。 */
const SMASH_WANTS = [
  { words: ["smash", "breaksmash", "shatter", "breakwindow", "smashwindow", "砸", "打碎", "敲碎", "破窗"], score: 12 },
  { words: ["destroy", "removeglass", "remove glass", "碎玻璃", "玻璃", "break"], score: 6 }
];

/** 砸窗时要明确躲开的项：装备 / 丢弃 / 钉上木板（那是加固，不是破开）。 */
const SMASH_REJECTS = [
  "装备", "equip", "穿上", "wear", "丢弃", "drop", "拆解", "disassemble",
  "钉上", "加固", "nail", "barricade it", "封上", "关上", "close", "锁上", "lock"
];

/** 拆木板 / 撬：拆、撬、拔钉、pry、removeBarricade、unbarricade、crowbar。 */
const PRY_WANTS = [
  { words: ["removebarricade", "unbarricade", "remove barricade", "pry", "撬", "拆板", "拆木板", "拔钉", "拆钉"], score: 12 },
  { words: ["board", "plywood", "crowbar", "木板", "取下", "拆"], score: 5 }
];

/** 拆木板时绝不能点的项：那是往上钉，会把路彻底封死。 */
const PRY_REJECTS = [
  "钉上", "加固", "封上", "钉死", "addbarricade", "barricade it", "nail",
  "装备", "equip", "丢弃", "drop", "拆解", "disassemble"
];

/** 锁着的门：撬 / 开锁 / 撞开。没钥匙时 door_toggle unlock 一定被 cancelled，所以先走菜单。 */
const OPEN_WANTS = [
  { words: ["pryopen", "pry open", "撬", "开锁", "unlock", "force", "crowbar", "kick", "撞开", "破门"], score: 10 },
  { words: ["bash", "smash", "break", "砸", "打碎"], score: 5 }
];

const OPEN_REJECTS = [
  "装备", "equip", "穿上", "wear", "丢弃", "drop", "拆解", "disassemble",
  "钉上", "加固", "封上", "nail", "关上", "close", "锁上"
];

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
  if (!Number.isFinite(distance)) return "很近";
  return round1(distance).toFixed(1);
}

function doorsOf(raw) {
  return lib.asList(((raw || {}).doors || {}).doors);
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

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 快照里这一扇门 / 窗的当前状态；不在视野里就返回 null（一律以最新帧为准）。 */
function doorRow(raw, objectKey) {
  const key = String(objectKey);
  for (const row of doorsOf(raw)) {
    if (!row) continue;
    if (String(row.objectKey) === key) return row;
  }
  return null;
}

/** 人是不是**确定在室内**：只认引擎明说 isOutside === false（进屋这一步的验收判据）。 */
function insideConfirmed(raw) {
  const state = (raw || {}).state || {};
  return state.isOutside === false;
}

function squareOf(row) {
  const square = row && row.insideSquare;
  if (!square) return null;
  const x = Number(square.x);
  const y = Number(square.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: Math.round(x), y: Math.round(y), z: Number.isFinite(Number(square.z)) ? Number(square.z) : null };
}

/** 菜单目标：世界物体用坐标（kind 必填，漏了桥会 400）。 */
function menuTarget(row) {
  return { kind: "world", x: Number(row.x), y: Number(row.y), z: num(row.z, 0) };
}

/** 一段原始文字写进浮字里：太长就截断，别把屏幕刷爆。 */
function short(text, limit) {
  const value = String(text === undefined || text === null ? "" : text).trim();
  const cap = Math.max(8, Math.round(num(limit, 40)));
  if (value === "") return "没回原因";
  return value.length > cap ? value.slice(0, cap) + "…" : value;
}

/* ── 一次身体动作：过步数闸门 ─────────────────────────────── */

function* call(ctx, cfg, name, args) {
  if (cfg.left <= 0) return { ok: false, error: "步数用尽" };
  cfg.left -= 1;
  const result = yield ctx.call(name, args);
  return result || { ok: false, error: "桥没回话" };
}

/* ── 威胁闸门 ───────────────────────────────────────────────── */

/** 僵尸 abortDist 米以内就不再破门：被人堵在门口是必死，破门这趟直接交回去。 */
function threatOk(ctx, cfg) {
  const near = nearestZombie(ctx.raw() || {});
  if (near < cfg.threatAbort) {
    cfg.aborted = true;
    if (!(cfg.abortDistance <= near)) cfg.abortDistance = near;
    return false;
  }
  return true;
}

/* ── 菜单：探 → 打分 → 点 ─────────────────────────────────── */

/** 把一次 interact_invoke 的回执压成可判断的形状（含原始 error，收尾要原样报）。 */
function probeInfo(result) {
  const data = (result && result.data) || {};
  const rawError = String((result && result.error) || "");
  const text = [rawError, String(data.message || ""), String(data.fn || ""), String(data.label || "")].join(" ");
  const low = text.toLowerCase();
  const empty = low.indexOf("no option at path") >= 0;
  const submenu = low.indexOf("submenu header") >= 0;
  const needsInput = low.indexOf("unsupported_interactive_input") >= 0;
  return {
    ok: Boolean(result && result.ok === true),
    fn: String(data.fn || ""),
    label: String(data.label || ""),
    raw: rawError !== "" ? rawError : String(data.message || ""),
    empty: empty,
    submenu: submenu,
    needsInput: needsInput,
    resolved: !empty && !submenu && String(data.fn || data.label || text).trim() !== ""
  };
}

/**
 * 把一层的右键菜单读出来：索引 1..PROBE_COUNT 各发一次探针，
 * expectFn 传永不匹配的值 —— 桥在执行前就拒绝，并回显这一项真实的 fn / label / message。
 * 纯观察，不点任何真实动作。notes 收着桥的原始回话，收尾要原样交出去。
 */
function* scanMenu(ctx, cfg, target) {
  const entries = [];
  const notes = [];
  const seenIndex = {};

  const walk = function* (prefix, depth) {
    for (let index = 1; index <= PROBE_COUNT; index += 1) {
      if (cfg.left <= 0) return;
      const path = prefix.concat([index]);
      const pathKey = path.join(".");
      const result = yield* call(ctx, cfg, "interact_invoke", {
        target: target,
        path: path,
        expectFn: MENU_PROBE_MISMATCH
      });
      const info = probeInfo(result);
      if (info.raw !== "" && notes.length < 6) notes.push(info.raw);
      // 「这一层没有更多项了」= 再往后探都是同一个回答，立刻停，别浪费步数。
      if (info.empty) return;
      if (info.submenu) {
        if (depth > 0) yield* walk(path, depth - 1);
        continue;
      }
      if (!info.resolved) continue;
      if (seenIndex[pathKey] === true) continue;
      seenIndex[pathKey] = true;
      entries.push({ path: path, fn: info.fn, label: info.label, score: 0 });
    }
  };

  yield* walk([], PROBE_DEPTH);
  return { entries: entries, notes: notes };
}

/** 给菜单项打分：命中不要的一律 -1000，命中想要的一路加分。 */
function scoreEntries(entries, wants, rejects) {
  for (const entry of entries) {
    const text = String(entry.label || "") + " " + String(entry.fn || "");
    const low = text.toLowerCase();
    let score = 0;
    for (const word of rejects) {
      if (low.indexOf(String(word).toLowerCase()) >= 0) {
        score = -1000;
        break;
      }
    }
    if (score > -1000) {
      for (const want of wants) {
        const words = want.words || [];
        for (const word of words) {
          if (low.indexOf(String(word).toLowerCase()) >= 0) {
            score += num(want.score, 1);
            break;
          }
        }
      }
    }
    entry.score = score;
  }
  entries.sort((left, right) => num(right.score, 0) - num(left.score, 0));
  return entries;
}

/** 菜单里到底见到哪些项（收尾用）：「菜单里只看到 打开、关上」。 */
function seenText(scan) {
  const labels = [];
  for (const entry of lib.asList(scan && scan.entries)) {
    const one = String(entry.label || entry.fn || "");
    if (one === "") continue;
    if (labels.indexOf(one) >= 0) continue;
    if (labels.length >= 4) break;
    labels.push(one);
  }
  if (labels.length > 0) return "菜单里看到 " + labels.join("、");
  const notes = lib.asList(scan && scan.notes);
  if (notes.length > 0) return "桥只回了「" + short(notes[0], 32) + "」";
  return "菜单一个可执行项都没读到";
}

/** 真的点一个菜单项；要弹窗输入时补一次 confirm 再试（桥说 ok 也不等于生效，调用方必须回读）。 */
function* invokeEntry(ctx, cfg, target, entry) {
  const base = { target: target, path: entry.path };
  if (entry.fn) base.expectFn = entry.fn;

  let result = yield* call(ctx, cfg, "interact_invoke", base);
  let info = probeInfo(result);
  if (!info.ok && info.needsInput) {
    result = yield* call(ctx, cfg, "interact_invoke", {
      target: target,
      path: entry.path,
      expectFn: entry.fn || undefined,
      confirm: true
    });
    info = probeInfo(result);
  }
  const ok = Boolean(result && result.ok === true);
  return { ok: ok, error: ok ? "" : (info.raw || "菜单没执行") };
}

/**
 * 一个目标上「探菜单 → 挑最高分 → 点」的完整一回合。
 * 只有分数 > 0 才点：分数为 0 的项（比如「钉上木板」）点下去是把路自己封死。
 * 返回 { ok, note, error, seen }：ok 只表示**桥接受了动作**，效果一律由调用方回读验收。
 */
function* menuAttempt(ctx, cfg, target, wants, rejects) {
  const scan = yield* scanMenu(ctx, cfg, target);
  const ranked = scoreEntries(scan.entries, wants, rejects);
  const usable = [];
  for (const entry of ranked) {
    if (num(entry.score, 0) <= 0) continue;
    if (usable.length >= MENU_TRIES) break;
    usable.push(entry);
  }

  const seen = seenText(scan);
  if (usable.length === 0) return { ok: false, entry: null, error: "", seen: seen };

  let lastError = "";
  for (const entry of usable) {
    if (cfg.left <= 0) break;
    const result = yield* invokeEntry(ctx, cfg, target, entry);
    if (result.ok) return { ok: true, entry: entry, error: "", seen: seen };
    lastError = result.error || lastError;
    yield ctx.emit("点「" + short(entry.label || entry.fn, 12) + "」没成（" + short(lastError, 28) + "）", "warn");
  }
  return { ok: false, entry: usable[0], error: lastError, seen: seen };
}

/* ── 回读验收 ───────────────────────────────────────────────── */

/** 等这一行门窗的某个字段翻过来（只打浮字，不碰身体）。 */
function* waitRow(ctx, objectKey, test, rounds) {
  const check = () => {
    const row = doorRow(ctx.raw() || {}, objectKey);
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

/* ── 入口候选 ───────────────────────────────────────────────── */

/**
 * 候选入口表，按优先级再按距离排：
 *   0 已破开的窗（不用菜单，直接翻）
 *   1 能砸的窗，且带 insideSquare（手册口径：这才是能落脚的入口）
 *   2 能砸的窗，但没有 insideSquare（兜底，靠 climb_window 落点）
 *   3 钉死的窗（先拆木板再砸）
 *   4 锁着的门（先撬 / 开锁，再 open）
 *   5 钉死的门（先拆木板，再 open）
 *   6 普通关着的门（open 就行）
 * 试死的记进 cfg.dead，不重复撞同一堵墙。
 */
function buildTargets(raw, cfg) {
  const here = posOf(raw);
  const floor = floorOf(raw, cfg.floor);
  const out = [];

  for (const row of doorsOf(raw)) {
    if (!row) continue;
    const kind = kindOf(row);
    if (kind === "") continue;
    if (cfg.dead[String(row.objectKey)] === true) continue;

    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;

    const at = { x: num(row.x, here.x), y: num(row.y, here.y) };
    const declared = Number(row.distance);
    const distance = Number.isFinite(declared) ? declared : lib.distanceBetween(here, at);
    if (distance > cfg.radius + 0.6) continue;

    const square = squareOf(row);
    const sealed = row.barricaded === true;
    let priority = 0;
    let mode = "";
    let why = "";

    if (kind === "window") {
      if (row.smashed === true || row.glassRemoved === true || row.open === true) {
        priority = 0;
        mode = "climb";
        why = "窗已经破开";
      } else if (!sealed && square !== null) {
        priority = 1;
        mode = "smash";
        why = "能砸的窗";
      } else if (!sealed) {
        priority = 2;
        mode = "smash";
        why = "能砸的窗";
      } else {
        priority = 3;
        mode = "smash";
        why = "钉死的窗";
      }
    } else {
      if (sealed) {
        priority = 5;
        mode = "door";
        why = "钉死的门";
      } else if (row.locked === true) {
        priority = 4;
        mode = "door";
        why = "锁着的门";
      } else {
        priority = 6;
        mode = "door";
        why = "关着的门";
      }
    }

    out.push({
      row: row,
      key: String(row.objectKey),
      kind: kind,
      mode: mode,
      why: why,
      priority: priority,
      distance: distance,
      square: square
    });
  }

  out.sort((left, right) => {
    if (left.priority !== right.priority) return left.priority - right.priority;
    return left.distance - right.distance;
  });
  return out;
}

/* ── 窗：拆木板 → 砸 → 翻 ─────────────────────────────────── */

/** 钉死的窗先拆木板；回读 barricaded !== true 才算拆开。 */
function* stripWindow(ctx, cfg, target) {
  const row = doorRow(ctx.raw() || {}, target.key) || target.row;
  if (row.barricaded !== true) return { ok: true, stripped: false };

  const attempt = yield* menuAttempt(ctx, cfg, menuTarget(row), PRY_WANTS, PRY_REJECTS);
  const freed = yield* waitRow(ctx, target.key, (one) => one.barricaded !== true, CONFIRM_ROUNDS);
  if (freed) {
    cfg.stripped += 1;
    yield ctx.emit("窗上的木板拆开了", "gain");
    return { ok: true, stripped: true };
  }
  return {
    ok: false,
    stripped: false,
    error: attempt.error || "",
    seen: attempt.seen,
    note: attempt.entry === null ? "菜单里没有拆木板的项" : "拆不动木板"
  };
}

/** 砸一扇窗；回读 smashed === true（玻璃拆掉也算）才算破开。最多试 cfg.tries 次。 */
function* smashWindow(ctx, cfg, target) {
  const live = doorRow(ctx.raw() || {}, target.key) || target.row;
  if (live.smashed === true || live.glassRemoved === true || live.open === true) {
    return { ok: true, already: true };
  }

  let lastError = "";
  let seen = "";
  let menuEmpty = false;

  for (let attempt = 0; attempt < cfg.tries; attempt += 1) {
    if (cfg.left <= 0) break;
    if (threatOk(ctx, cfg) !== true) return { ok: false, aborted: true };
    if (menuEmpty) break;

    const before = doorRow(ctx.raw() || {}, target.key) || live;
    const tried = yield* menuAttempt(ctx, cfg, menuTarget(before), SMASH_WANTS, SMASH_REJECTS);
    if (tried.seen) seen = tried.seen;
    if (tried.entry === null) {
      // 菜单里根本没有砸窗这一项：再点多少次都只会重复同一份菜单，别浪费步数。
      menuEmpty = true;
      if (tried.error) lastError = tried.error;
      break;
    }
    if (tried.error) lastError = tried.error;

    const broken = yield* waitRow(
      ctx,
      target.key,
      (one) => one.smashed === true || one.glassRemoved === true || one.open === true,
      CONFIRM_ROUNDS
    );
    if (broken) {
      cfg.broken += 1;
      yield ctx.emit("砸开了窗（第 " + (attempt + 1) + " 次）", "gain");
      return { ok: true, seen: seen };
    }
    yield ctx.emit("这一下没砸开，再来一次", "warn");
  }

  return { ok: false, error: lastError, seen: seen, note: "砸不开" };
}

/** 翻进屋里；落点被窗框吃掉时朝 insideSquare 补一脚，最后只认 isOutside === false。 */
function* climbIn(ctx, cfg, target) {
  const live = doorRow(ctx.raw() || {}, target.key) || target.row;
  const z = Number.isFinite(Number(live.z)) ? Number(live.z) : floorOf(ctx.raw() || {}, cfg.floor);

  let climbed = yield* call(ctx, cfg, "climb_window", { objectKey: target.key });
  if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "翻窗" };

  const square = squareOf(live) || target.square;
  if (square) {
    yield* call(ctx, cfg, "nav_goto", {
      x: square.x,
      y: square.y,
      z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1,
      timeoutMs: ENTER_MS
    });
    if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "落进屋里那一格" };
  }

  if (cfg.left > 0) {
    climbed = yield* call(ctx, cfg, "climb_window", { objectKey: target.key });
    if (yield* waitInside(ctx, CLIMB_ROUNDS)) return { ok: true, how: "翻窗" };
  }

  return { ok: false, error: String((climbed && climbed.error) || ""), note: "破开了没翻进去" };
}

/** 一扇窗的完整一趟：拆木板（钉死才要）→ 砸 → 翻。 */
function* breachWindow(ctx, cfg, target) {
  const row = doorRow(ctx.raw() || {}, target.key) || target.row;
  let stripped = false;
  let seen = "";

  if (row.barricaded === true) {
    const strip = yield* stripWindow(ctx, cfg, target);
    if (strip.aborted) return { ok: false, aborted: true };
    if (!strip.ok) {
      return { ok: false, error: strip.error || "", seen: strip.seen || "", note: strip.note || "拆不动木板" };
    }
    stripped = strip.stripped === true;
  }

  if (cfg.left <= 0) return { ok: false, error: "步数用尽", seen: seen, note: "步数用尽" };

  const smash = yield* smashWindow(ctx, cfg, target);
  if (smash.aborted) return { ok: false, aborted: true };
  if (!smash.ok) {
    return {
      ok: false,
      error: smash.error || "",
      seen: smash.seen || seen,
      note: (stripped ? "木板拆了但" : "") + String(smash.note || "砸不开")
    };
  }
  if (smash.seen) seen = smash.seen;

  const climb = yield* climbIn(ctx, cfg, target);
  if (climb.ok) return { ok: true, how: climb.how, stripped: stripped };
  return { ok: false, error: climb.error || "", seen: seen, note: climb.note || "破开了没翻进去" };
}

/* ── 门：拆木板 / 撬 → open → 走进屋里那一格 ─────────────── */

/** 一扇门的完整一趟：拆木板（钉死才要）→ 撬 / 开锁（锁着才要）→ open → 走进 insideSquare。 */
function* breachDoor(ctx, cfg, target) {
  let seen = "";
  let live = doorRow(ctx.raw() || {}, target.key) || target.row;

  if (live.barricaded === true) {
    const attempt = yield* menuAttempt(ctx, cfg, menuTarget(live), PRY_WANTS, PRY_REJECTS);
    if (attempt.seen) seen = attempt.seen;
    const freed = yield* waitRow(ctx, target.key, (one) => one.barricaded !== true, CONFIRM_ROUNDS);
    if (!freed) {
      return {
        ok: false,
        error: attempt.error || "",
        seen: seen,
        note: attempt.entry === null ? "菜单里没有拆木板的项" : "门上的木板拆不动"
      };
    }
    cfg.stripped += 1;
    yield ctx.emit("门上的木板拆开了", "gain");
    live = freed;
  }

  if (live.locked === true) {
    // 包里真有对得上的钥匙才值得一次 door_toggle unlock（lib/doors 同一份判断）。
    let unlocked = false;
    const matcher = lib.keyMatches;
    if (typeof matcher === "function" && matcher(ctx.raw() || {}, live) === true) {
      const one = yield* call(ctx, cfg, "door_toggle", { objectKey: target.key, op: "unlock" });
      unlocked = Boolean(one && one.ok === true);
    }
    if (!unlocked) {
      const attempt = yield* menuAttempt(ctx, cfg, menuTarget(live), OPEN_WANTS, OPEN_REJECTS);
      if (attempt.seen) seen = attempt.seen;
      const opened = yield* waitRow(ctx, target.key, (one) => one.locked !== true, CONFIRM_ROUNDS);
      if (!opened) {
        return {
          ok: false,
          error: attempt.error || "",
          seen: seen,
          note: attempt.entry === null ? "菜单里没有撬门 / 开锁的项" : "撬不开这把锁"
        };
      }
      cfg.unlocked += 1;
      yield ctx.emit("锁被撬开了", "gain");
      live = opened;
    } else {
      cfg.unlocked += 1;
      yield ctx.emit("用钥匙开了锁", "gain");
      live = doorRow(ctx.raw() || {}, target.key) || live;
    }
  }

  if (live.open !== true) {
    const opened = yield* call(ctx, cfg, "door_toggle", { objectKey: target.key, op: "open" });
    const after = yield* waitRow(ctx, target.key, (one) => one.open === true, CONFIRM_ROUNDS);
    if (!after) {
      return {
        ok: false,
        error: String((opened && opened.error) || ""),
        seen: seen,
        note: "门推不开"
      };
    }
    live = after;
  }

  // 走进屋里那一格：门框会吃掉落点，补一脚 nav_head 朝同一方位顶进去。
  const square = squareOf(live) || target.square;
  const z = Number.isFinite(Number(live.z)) ? Number(live.z) : floorOf(ctx.raw() || {}, cfg.floor);
  const goal = square !== null
    ? { x: square.x, y: square.y, z: Number.isFinite(Number(square.z)) ? Number(square.z) : z }
    : { x: Math.round(num(live.x, 0)), y: Math.round(num(live.y, 0)), z: z };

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
  if (yield* waitInside(ctx, CONFIRM_ROUNDS)) return { ok: true, how: "开门进屋", seen: seen };

  if (typeof lib.bearingBetween === "function" && cfg.left > 0) {
    const dir = lib.bearingBetween(posOf(ctx.raw() || {}), goal);
    yield* call(ctx, cfg, "nav_head", {
      dir: dir,
      dist: 2,
      run: false,
      threatGuard: false,
      bleedGuard: false
    });
    if (yield* waitInside(ctx, CONFIRM_ROUNDS)) return { ok: true, how: "开门进屋", seen: seen };
  }

  return { ok: false, error: "", seen: seen, note: "门开了没迈进去" };
}

/* ── 收尾报告 ───────────────────────────────────────────────── */

function reportOf(cfg, raw) {
  const parts = [];
  parts.push("试了 " + cfg.windowsTried + " 扇窗、" + cfg.doorsTried + " 扇门");
  const broke = [];
  if (cfg.broken > 0) broke.push("破开 " + cfg.broken + " 扇窗");
  if (cfg.unlocked > 0) broke.push("撬开 " + cfg.unlocked + " 把锁");
  if (cfg.stripped > 0) broke.push("拆掉 " + cfg.stripped + " 处木板");
  parts.push(broke.length > 0 ? broke.join("、") : "一处也没破开");
  parts.push(insideConfirmed(raw) ? "人已经在屋里" : "人还在室外");

  const tail = [];
  if (cfg.lastNote !== "") tail.push(cfg.lastNote);
  if (cfg.lastSeen !== "") tail.push(cfg.lastSeen);
  if (cfg.lastError !== "") tail.push("桥回：" + short(cfg.lastError, 48));
  if (cfg.lastTarget !== "") tail.push("最后一处是 " + cfg.lastTarget);
  if (cfg.aborted === true) tail.unshift("僵尸贴到 " + metres(cfg.abortDistance) + " 米");
  else if (cfg.timedOut === true) tail.unshift("超时收工（" + Math.round(cfg.maxMs / 1000) + " 秒）");
  else if (cfg.left <= 0) tail.unshift("步数用完了");

  return parts.join("，") + (tail.length > 0 ? "；" + tail.join("；") : "");
}

/* ── 主体 ───────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};

  if (startState.playerDead === true) return ctx.done("人已经死了，破门这趟不出发");

  const cfg = {
    radius: Math.max(2, num(options.maxDist, DEFAULT_RADIUS)),
    tries: Math.max(1, Math.round(num(options.tries, DEFAULT_TRIES))),
    maxTargets: Math.max(1, Math.round(num(options.maxTargets, DEFAULT_MAX_TARGETS))),
    threatAbort: Math.max(0.5, num(options.abortDist, DEFAULT_ABORT_DIST)),
    maxMs: Math.max(10000, num(options.maxMs, DEFAULT_MAX_MS)),
    left: STEP_LIMIT,
    floor: floorOf(startRaw, 0),
    startTick: null,
    dead: {},
    windowsTried: 0,
    doorsTried: 0,
    broken: 0,
    unlocked: 0,
    stripped: 0,
    lastError: "",
    lastSeen: "",
    lastNote: "",
    lastTarget: "",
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

  // 已经在屋里就不必破门（这一步是在帮倒忙）。
  if (insideConfirmed(startRaw)) {
    return ctx.done("人已经在屋里（isOutside=false），不用破门");
  }

  const startNear = nearestZombie(startRaw);
  if (startNear < cfg.threatAbort) {
    return ctx.done("身边 " + metres(startNear) + " 米就有僵尸，破门这趟先放，先躲");
  }

  const targets = buildTargets(startRaw, cfg);
  const windowsNear = targets.filter((one) => one.kind === "window").length;
  const doorsNear = targets.length - windowsNear;
  yield ctx.emit(
    "破门：半径 " + Math.round(cfg.radius) + " 格内 " + windowsNear + " 扇窗、" + doorsNear +
      " 扇门（窗先砸、钉死的先拆木板），只慢走" +
      (Number.isFinite(startNear) ? "，最近僵尸 " + metres(startNear) + " 米" : ""),
    "act"
  );

  if (targets.length === 0) {
    const inSnapshot = doorsOf(startRaw).length;
    return ctx.done(
      inSnapshot === 0
        ? "门窗快照是空的（半径只有几格），这一带没有能下手的入口，得先走近点再看"
        : "半径 " + Math.round(cfg.radius) + " 格内没有值得破的门窗（快照里一共 " + inSnapshot + " 处，都在别的楼层或更远）"
    );
  }

  let worked = 0;
  for (const target of targets) {
    if (worked >= cfg.maxTargets) break;
    if (cfg.left <= 0) break;
    if (timeUp() === true) {
      cfg.timedOut = true;
      break;
    }
    if (threatOk(ctx, cfg) !== true) break;
    if (insideConfirmed(ctx.raw() || {})) break;

    // 走动这几帧里门窗可能变了（刚被人钉死 / 刚被砸开）：一律以最新快照为准。
    const live = doorRow(ctx.raw() || {}, target.key) || target.row;
    const kindText = target.kind === "window" ? "窗" : "门";
    const hereNow = posOf(ctx.raw() || {});
    const at = { x: num(live.x, target.row.x), y: num(live.y, target.row.y) };
    const reachNow = lib.distanceBetween(hereNow, at);
    if (reachNow > cfg.radius + 2) continue;

    worked += 1;
    cfg.lastTarget = target.key;
    if (target.kind === "window") cfg.windowsTried += 1;
    else cfg.doorsTried += 1;

    yield ctx.emit(
      "去够" + kindText + " " + target.key + "（" + target.why + "，" + round1(reachNow) + " 格）",
      "act"
    );

    const approachZ = Number.isFinite(Number(live.z)) ? Number(live.z) : floorOf(ctx.raw() || {}, cfg.floor);
    const approach = yield* call(ctx, cfg, "nav_approach", {
      x: Number(live.x),
      y: Number(live.y),
      z: approachZ
    });
    if (!approach || approach.ok !== true) {
      cfg.lastError = String((approach && approach.error) || "");
      cfg.lastNote = "走不到这扇" + kindText;
      yield ctx.emit("走不到这扇" + kindText + "（" + short(cfg.lastError, 28) + "）", "warn");
      cfg.dead[target.key] = true;
      continue;
    }

    if (threatOk(ctx, cfg) !== true) break;

    const result = target.kind === "window"
      ? yield* breachWindow(ctx, cfg, target)
      : yield* breachDoor(ctx, cfg, target);

    if (result.ok === true) {
      const atNow = posOf(ctx.raw() || {});
      yield ctx.emit(
        "在 (" + Math.round(atNow.x) + "," + Math.round(atNow.y) + ") 砸窗进屋" +
          (target.kind === "window" ? "" : "（走的门）"),
        "gain"
      );
      return ctx.done(
        "在 (" + Math.round(atNow.x) + "," + Math.round(atNow.y) + ") 进了屋（" +
          String(result.how || (target.kind === "window" ? "砸窗翻进去" : "开门走进去")) + "）；" +
          reportOf(cfg, ctx.raw() || {})
      );
    }

    if (result.aborted === true) break;
    cfg.lastError = String(result.error || cfg.lastError || "");
    cfg.lastSeen = String(result.seen || cfg.lastSeen || "");
    cfg.lastNote = String(result.note || "");
    cfg.dead[target.key] = true;
    yield ctx.emit(
      "这扇" + kindText + "没成（" + (cfg.lastNote || "没辙") +
        (cfg.lastError !== "" ? "：" + short(cfg.lastError, 24) : "") + "），换下一处",
      "warn"
    );
  }

  if (insideConfirmed(ctx.raw() || {})) {
    return ctx.done("人已经在屋里了；" + reportOf(cfg, ctx.raw() || {}));
  }
  if (cfg.aborted === true) {
    return ctx.done("僵尸贴到 " + metres(cfg.abortDistance) + " 米，破门收手先躲；" + reportOf(cfg, ctx.raw() || {}));
  }
  return ctx.done(reportOf(cfg, ctx.raw() || {}));
}
