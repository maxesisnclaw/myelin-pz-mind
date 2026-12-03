/**
 * skills/enter_building.js —— 就近找一扇**真能过**的门 / 窗，进屋，然后把门关上。
 *
 * ── 为什么这一趟这么值钱（现场实测）──────────────────────────────
 * 门一关上，raw.state.nearestZombies 里所有僵尸**立刻** visible:false / targetsPlayer:false：
 * 视线被墙体切断。也就是说「走进屋 + 关门」是当下最便宜的一间安全屋，
 * 比清理、比绕着街区逃、比在开阔地站着都便宜。
 * 所以这个技能只做这一件事，并且做到位：进屋 + 把门关上 + 回读确认门真的关上了。
 *
 * ── 步骤（顺序是硬规矩）──────────────────────────────────────────
 *  ① 读 raw.doors（门和窗都在里面），**先过滤再排序**：
 *     · barricaded === true            → 丢掉（被钉死，没撬棍就别想）；
 *     · row.z 与 state.z 对不上         → 丢掉（上层楼的入口走不到）；
 *     · objectKey / x / y 读不出来      → 丢掉（动不了、也走不到）；
 *     · 超过 maxDist 格                 → 丢掉；
 *     · 最后过一遍 lib.doors.entryVerdict：被钉死 / 锁着没对得上钥匙 / 翻不过 /
 *       别的楼层 —— 全是「不能进」，连同原因一起记下来，留给收尾那句话。
 *     剩下的按**距离**排序，最多取 maxCandidates 个。
 *  ② 逐个候选试（一个失败就换下一个）：
 *     门：door_toggle open（locked 且身上没有对得上的钥匙 → 直接跳过这扇门，改找窗）；
 *         然后 nav_approach 门那一格、nav_goto 到**门内侧那一格**（有 insideSquare 就用它，
 *         否则用「我 → 门」的罗盘方位往门后偏一格）；进屋后 nav_goto 到离门 settleTiles 格
 *         的内侧，最后 door_toggle close 并把门**回读**核一遍。
 *     窗：climb_window（翻不过就先 door_toggle open 再翻一次）；进屋后同样把门关上。
 *  ③ 全部候选都失败 → ctx.done 里明说「附近没有可用入口」，并把每个候选是怎么死的写清楚。
 *
 * ── 进门前后：2 米内有僵尸就**不发起动作** ────────────────────────
 * 判据和让路一个字都不在本文件里重写（那正是「同一帧两处相反结论」的老病）：
 *   · 判据 lib.armBandThreat(raw) —— 同层 + 站着 + 真威胁 + distance <= ARM_REACH，
 *     或者 cerebellum 正停在 peel / retreat 这类撤离相；
 *   · 另外本技能自己那条更硬的红线：**最近一只僵尸 < 2 米**（不管它是不是真威胁）——
 *     这时候去开门 / 翻窗，换来的只会是把姿态 abort 掉、把自己送进它嘴里。
 *   · 让路 lib.holdForGuard(ctx, {budget})：**只 emit 空浮字推进回合，绝不碰身体**，
 *     贴身圈一空就立刻返回；等满拍数还在圈里就如实收队，方向盘整块交回 guard。
 * 每一处「要动手」之前都过这道闸：开锁、开门、翻窗、关门，一个都不漏。
 *
 * ── 进屋的验收 ──────────────────────────────────────────────────
 * 桥回 ok 只代表「意图被接受」。进屋一律回读 state 验收：isOutside === false /
 * buildingId 非空 / roomName 非空才算真的进了室内。落在门框上被吃掉是常态，
 * 所以失败时先朝门内侧顶一脚 nav_head，再试 settle 那一格；仍然显示室外就如实报
 * 「进了那一格但状态还是室外」，绝不把「站在门口」说成「进屋了」。
 *
 * ── 不许死循环 ──────────────────────────────────────────────────
 * 三道硬上界：
 *   一、候选数（maxCandidates，≤ 6）—— 外层循环只走一遍；
 *   二、步数（maxSteps，默认 24）—— 每一次 syscall 都先扣一步，扣完就收手；
 *   三、时间（timeoutMs，默认 90 秒）—— tick 实测与「每拍 = 一帧 = 250ms」的累加估算取大者。
 *   另外让路、等门开、回读位移这几个循环本身都是固定拍数的上界。
 */

export const SKILL_META = {
  name: "enter_building",
  description:
    "Walk in through the nearest entrance that is genuinely usable, then shut the door behind you — the " +
    "cheapest safe room there is, because the moment the door closes every zombie in nearestZombies flips " +
    "to visible:false / targetsPlayer:false. The doors snapshot is filtered first (barricaded entries, " +
    "entries on another floor, entries with no usable objectKey/coordinates, anything farther than maxDist " +
    "and anything lib.doors.entryVerdict turns down are dropped with their reason) and then sorted by " +
    "distance, keeping at most maxCandidates. Candidates are tried in order and a failing one is simply " +
    "dropped for the next: a door is opened with door_toggle (a door locked without a matching carried key " +
    "is skipped so a climbable window gets a turn), the run approaches its tile, walks onto the tile inside " +
    "it (row.insideSquare when the snapshot has one, otherwise one compass step past the door), settles " +
    "settleTiles (1 or 2) tiles inside and finally closes the door and reads the snapshot back to prove it " +
    "is really shut; a window is entered with climb_window (opening it first if the climb is refused) and " +
    "the door is closed the same way afterwards. Before every single action — unlocking, opening, climbing, " +
    "closing — the run refuses to move while the nearest zombie is inside 2 m or while lib.armBandThreat " +
    "reports the reflex is still peeling: it waits quietly with lib.holdForGuard (emit only, the body is " +
    "never touched) and hands the wheel back to the guard if the pocket never clears, because issuing " +
    "anything inside that circle only aborts the running peel. Being indoors is verified from state " +
    "(isOutside / buildingId / roomName), never from 'the bridge said ok', so 'standing in the doorway' is " +
    "never reported as 'inside'. When every candidate fails the run says 'no usable entrance nearby' and " +
    "lists why each one died. Bounded by a candidate cap, a step cap and timeoutMs.",
  params: {
    maxCandidates: "how many usable entrances to try, nearest first (default 3, at most 6)",
    settleTiles: "how many tiles inside the doorway to settle on before closing the door, 1..2 (default 1)",
    timeoutMs: "hard time budget for the whole run in milliseconds (default 90000)",
    maxSteps: "hard cap on how many body actions this run may issue, closing included (default 24)",
    maxDist: "ignore the doors snapshot reports farther than this many tiles (default 12)"
  }
};

/* ── 默认尺度 ────────────────────────────────────────────────────── */

const DEFAULT_MAX_CANDIDATES = 3;
const DEFAULT_SETTLE_TILES = 1;
const DEFAULT_TIMEOUT_MS = 90000;
const DEFAULT_MAX_STEPS = 24;
const DEFAULT_MAX_DIST = 12;

/** 进屋后离门的距离范围：1~2 格（door_toggle 够得到，也不挡门里那一步）。 */
const SETTLE_MIN = 1;
const SETTLE_MAX = 2;

/** 僵尸红线（米）：进到这个距离以内就不发起任何进门动作，先让路。 */
const ABORT_DIST = 2;
/** 让路最多等几轮（每轮内部再受 lib.holdForGuard 的拍数约束）。 */
const GATE_ROUNDS = 8;

/** 一帧大约多少毫秒（快照 4Hz），只用于时间预算的累加估算。 */
const FRAME_MS = 250;

/** 到达一格的容差（格）：桥的 arrivalRadius 是 1，回读时给一点余地。 */
const ARRIVE_RADIUS = 1.5;
/** 一次 nav_goto 的租约。 */
const GOTO_MS = 12000;
/** 回读位移最多等几拍。 */
const MOVE_ROUNDS = 10;
/** 等一个门状态变化（开 / 关）最多等几拍。 */
const WAIT_ROUNDS = 6;

/** 找「屋里那扇门」时，最多看门几格内的门。 */
const SEAL_RADIUS = 6;
/** 关门最多试几扇（屋里可能有好几扇开着的门）。 */
const SEAL_TRIES = 2;

/** 入口失败的人话。刻意不复用 lib.doors.FAIL_LABEL 的整句：那里的主语常常是门，套在窗上说不通。 */
const ENTRY_FAIL_LABEL = {
  barricade: "被钉死",
  locked: "锁着没钥匙",
  blocked: "打不开 / 翻不过",
  far: "不在同一层",
  unreachable: "够不到",
  other: "认不出来"
};

/* ── 小工具（纯函数，绝不拼出 NaN）──────────────────────────────── */

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function clampInt(value, fallback, low, high) {
  const number = Math.round(num(value, fallback));
  return Math.min(high, Math.max(low, number));
}

/** 脚下这一格；取不到就写 0，绝不拼出 NaN。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，只取真实值，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 距离写成人话：4.37 → "4.4"；量不到就写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/** 门 / 窗的人话。 */
function kindText(kind) {
  return kind === "window" ? "窗" : "门";
}

/** 这一帧最近一只僵尸的距离（米）；一只都没有返回 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/**
 * 僵尸现状的一句话统计：最近距离、还锁定着我的几只、还看得见几只、站着几只。
 * 关门前后各读一次，收尾报告里就是这样对比「门一关，视线就断了」的。
 */
function threatStat(raw) {
  let nearest = Infinity;
  let targeting = 0;
  let visible = 0;
  let standing = 0;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
    if (zombie.targetsPlayer === true) targeting += 1;
    if (zombie.visible === true) visible += 1;
    if (zombie.knockedDown !== true) standing += 1;
  }
  return { nearest: nearest, targeting: targeting, visible: visible, standing: standing };
}

/** 人现在是不是在室内 —— 进屋这一步唯一可靠的验收判据。 */
function insideNow(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/** 按 objectKey 在最新一帧 doors 快照里找那一行；找不到返回 null（可能已经出了快照半径）。 */
function rowByKey(raw, key) {
  const wanted = String(key === null || key === undefined ? "" : key);
  if (wanted === "") return null;
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (String(row.objectKey) === wanted) return row;
  }
  return null;
}

/* ── 门窗判据：唯一一份在 lib/doors，这里只负责问它 ──────────────── */

/**
 * 判据的唯一入口：优先命名空间 lib.doors，取不到就退回扁平的 lib 本身。
 * 本技能**不许**自写第二份「锁着就跳过」的兜底判据 —— 那正是「同一帧两处相反结论」的病根。
 */
function doorsRules() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.entryVerdict === "function") return shared;
  return lib;
}

/** 这一行是门还是窗；认不出来返回空串（同一套口径：lib.doors.kindOf）。 */
function kindOfRow(row) {
  if (!row) return "";
  const rules = doorsRules();
  if (rules && typeof rules.kindOf === "function") {
    const kind = rules.kindOf(row);
    if (kind === "window" || kind === "door") return kind;
    if (kind === "") return "";
  }
  const type = String(row.type || "");
  const klass = String(row.class || "");
  if (type === "window" || klass === "IsoWindow") return "window";
  if (type === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 不能进的原因写成人话。 */
function failLabel(reason) {
  const key = String(reason === undefined || reason === null ? "" : reason);
  return ENTRY_FAIL_LABEL[key] || "进不去";
}

/**
 * 这一扇门窗能不能过 —— 只问 lib/doors.entryVerdict。
 * 判据取不到时退回最保守的三条否决（被钉死 / 翻不过的窗 / 锁着一律按过不去算）：
 * 宁可少走一趟，也不许再拿一扇翻不过去的窗当入口。
 */
function verdictOfRow(raw, row, floor) {
  const rules = doorsRules();
  if (rules && typeof rules.entryVerdict === "function") {
    const verdict = rules.entryVerdict(raw, row, { z: floor });
    if (verdict && typeof verdict === "object" && typeof verdict.ok === "boolean") return verdict;
  }
  if (!row) return { ok: false, reason: "other" };
  if (row.barricaded === true) return { ok: false, reason: "barricade" };
  const kind = kindOfRow(row);
  if (kind === "window") {
    if (row.climbable === false) return { ok: false, reason: "blocked" };
    return { ok: true, reason: "window" };
  }
  if (kind !== "door") return { ok: false, reason: "other" };
  if (row.locked === true) return { ok: false, reason: "locked" };
  return { ok: true, reason: "door" };
}

/* ── 候选清单：先过滤，再按距离排序 ─────────────────────────────── */

/**
 * 从 doors 快照里挑出**真能过**的入口，按距离排好，最多 maxCandidates 个。
 *
 * 过滤顺序（每一步都留原因，收尾那句「附近没有可用入口」要用）：
 *   ① 认不出是门还是窗 → 不是入口；
 *   ② barricaded === true → 被钉死；
 *   ③ row.z 与 state.z 对不上 → 上层楼 / 别层，走不到；
 *   ④ objectKey / x / y 读不出来 → 动不了它、也走不到它；
 *   ⑤ 比我脚下还远 maxDist 格 → 这一趟不值得；
 *   ⑥ lib.doors.entryVerdict 说不通 → 照实记原因（锁着没钥匙 / 翻不过 / 别的楼层…）。
 * 返回 { list, rejected, total }；rejected 里的 { label, why, distance } 只用于报告。
 */
function candidatesOf(raw, maxCandidates, maxDist) {
  const floor = floorOf(raw, 0);
  const here = posOf(raw);
  const list = [];
  const rejected = [];
  let total = 0;

  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    total += 1;
    const kind = kindOfRow(row);
    if (kind === "") continue;
    const label = kindText(kind);
    const key = row.objectKey === undefined || row.objectKey === null ? "" : String(row.objectKey);

    if (row.barricaded === true) {
      rejected.push({ label: label, why: "被钉死" });
      continue;
    }
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) {
      rejected.push({ label: label, why: "在别的楼层" });
      continue;
    }
    if (key === "") {
      rejected.push({ label: label, why: "没有 objectKey，动不了它" });
      continue;
    }
    const x = Number(row.x);
    const y = Number(row.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      rejected.push({ label: label, why: "坐标读不出来" });
      continue;
    }
    const distance = lib.distanceBetween(here, { x: x, y: y });
    if (distance > maxDist) {
      rejected.push({ label: label, why: "离得太远（" + Math.round(distance) + " 格）" });
      continue;
    }
    const verdict = verdictOfRow(raw, row, floor);
    if (verdict.ok !== true) {
      rejected.push({ label: label, why: failLabel(verdict.reason), distance: distance });
      continue;
    }

    list.push({
      row: row,
      kind: kind,
      label: label,
      key: key,
      x: x,
      y: y,
      z: Number.isFinite(rowZ) ? rowZ : floor,
      distance: distance,
      keyed: verdict.reason === "key"
    });
  }

  list.sort((left, right) => left.distance - right.distance);
  return { list: list.slice(0, maxCandidates), rejected: rejected, total: total };
}

/** 被筛掉的那些入口，汇成一句人话：「门锁着没钥匙 2 处、被钉死 1 处」。 */
function rejectionText(rejected) {
  if (rejected.length === 0) return "";
  const order = [];
  const counts = {};
  for (const one of rejected) {
    if (!one) continue;
    const why = String(one.why || "进不去");
    if (counts[why] === undefined) {
      counts[why] = 0;
      order.push(why);
    }
    counts[why] += 1;
  }
  const parts = [];
  for (const why of order) parts.push(why + " " + counts[why] + " 处");
  return parts.join("、");
}

/* ── 门内侧那一格 ───────────────────────────────────────────────── */

/**
 * 「往里走」的罗盘单位向量。
 *   一、row.insideSquare 是引擎给的门内侧格子（最可信），先拿它算方位；
 *   二、没有这一项就用「我 → 门」的方位 —— 穿过门就是往里；
 *   三、两个都算不出来（站在门那一格上、坐标缺失）就朝南兜底，绝不返回 NaN。
 */
function unitInward(row, here) {
  const square = row ? row.insideSquare : null;
  if (square && typeof square === "object") {
    const dx = Number(square.x) - Number(row.x);
    const dy = Number(square.y) - Number(row.y);
    if (Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) > 0.3) {
      return lib.unitVector(lib.compassOf(dx, dy));
    }
  }
  const dx = Number(row ? row.x : NaN) - here.x;
  const dy = Number(row ? row.y : NaN) - here.y;
  if (Number.isFinite(dx) && Number.isFinite(dy) && Math.hypot(dx, dy) > 0.3) {
    return lib.unitVector(lib.compassOf(dx, dy));
  }
  return lib.unitVector("S");
}

/** 门那一格往外（往里）偏 steps 格的落点（8 向罗盘量化，回读用格坐标）。 */
function tileBeyond(row, unit, steps, floor) {
  return {
    x: Math.round(Number(row.x) + unit.x * steps),
    y: Math.round(Number(row.y) + unit.y * steps),
    z: floor
  };
}

/** 引擎给的门内侧格子（有就用它，最准）；没有返回 null。 */
function insideSquareTile(row, floor) {
  const square = row ? row.insideSquare : null;
  if (!square || typeof square !== "object") return null;
  const x = Number(square.x);
  const y = Number(square.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const z = Number(square.z);
  return { x: Math.round(x), y: Math.round(y), z: Number.isFinite(z) ? z : floor };
}

/* ── 时间预算：tick 实测与「每拍 = 一帧」的累加估算，取大者 ───────── */

/** 这一帧的时间戳（毫秒）；tick 优先，其次 state.tick，再其次 control.frame × 帧长。绝不用 Date。 */
function stampMs(raw) {
  const root = raw || {};
  const direct = Number(root.tick);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inner = Number((root.state || {}).tick);
  if (Number.isFinite(inner) && inner > 0) return inner;
  const frame = Number((root.control || {}).frame);
  if (Number.isFinite(frame) && frame >= 0) return frame * FRAME_MS;
  return NaN;
}

function makeBudget(ctx, maxMs) {
  const startMs = stampMs(ctx.raw() || {});
  let estimated = 0;

  const elapsed = () => {
    const measured = stampMs(ctx.raw() || {});
    if (Number.isFinite(startMs) && Number.isFinite(measured)) {
      const span = measured - startMs;
      if (Number.isFinite(span) && span > 0) return Math.max(estimated, span);
    }
    return estimated;
  };

  return {
    limit: maxMs,
    spend: (ms) => {
      estimated += Math.max(0, num(ms, FRAME_MS));
    },
    elapsed: elapsed,
    exceeded: () => elapsed() >= maxMs
  };
}

/* ── 回执里的错误原文（借 lib.bridge.resultText，取不到就本地压一句）───── */

function errorText(result) {
  if (!result) return "";
  if (typeof lib.resultText === "function") {
    const shared = lib.resultText(result);
    if (typeof shared === "string" && shared !== "") return shared;
  }
  if (result.ok === true) return "";
  const error = result.error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object") {
    for (const field of ["reason", "code", "message"]) {
      if (typeof error[field] === "string" && error[field] !== "") return error[field];
    }
  }
  return "被驳回";
}

/* ── 只打浮字的等待 / 回读（绝不碰身体）──────────────────────────── */

/** 静默推进 rounds 拍，每拍重判一次条件；返回最后一次的判断结果。 */
function* waitFor(ctx, cfg, condition, rounds) {
  const total = clampInt(rounds, WAIT_ROUNDS, 1, 40);
  for (let index = 0; index < total; index += 1) {
    if (typeof condition === "function" && condition(ctx.raw() || {})) return true;
    cfg.budget.spend(FRAME_MS);
    yield ctx.emit("", "act");
  }
  return typeof condition === "function" ? Boolean(condition(ctx.raw() || {})) : false;
}

/** 回读位移：走到 target 附近就算到了（桥的 ok 只代表意图被接受）。 */
function* settleTo(ctx, cfg, target, rounds) {
  return yield* waitFor(ctx, cfg, (raw) => {
    return lib.distanceBetween(posOf(raw), target) <= ARRIVE_RADIUS;
  }, rounds);
}

/* ── 让路闸：2 米内有僵尸 / guard 还在 peel，就不发起动作 ─────────── */

/**
 * 动手之前的闸门。命中任一条件就先空等，绝不下发身体意图：
 *   一、state.nearestZombies 里最近一只 < 2 米（不管它是不是真威胁 —— 这个距离上
 *       去开门 / 翻窗，只会把自己送进它嘴里）；
 *   二、lib.armBandThreat(raw).busy === true —— 贴身圈里有站着的真威胁，
 *       或者 cerebellum 正停在 peel / retreat 这类撤离相，这时任何位移命令都是白 abort 一次。
 *
 * 让路只用 lib.holdForGuard（只 emit、不碰身体，最长 6 拍）：贴身圈一空就立刻返回；
 * 等满 GATE_ROUNDS 轮还在圈里就返回 ok:false，调用方**必须**如实收队，把方向盘交回 guard。
 *
 * 返回 { ok, near }；ok === false 时 why 就是收尾报告里那句实话。
 */
function* threatWindow(ctx, cfg, what) {
  const judge = typeof lib.armBandThreat === "function" ? lib.armBandThreat : null;
  const hold = typeof lib.holdForGuard === "function" ? lib.holdForGuard : null;
  let told = false;

  for (let round = 0; round < GATE_ROUNDS; round += 1) {
    if (cfg.budget.exceeded()) return { ok: false, why: "时间预算用完，没等到窗口" };

    const raw = ctx.raw() || {};
    const near = nearestZombie(raw);
    const band = judge !== null ? judge(raw) : null;
    const bandBusy = band !== null && band.busy === true;
    const tooNear = near < ABORT_DIST;

    if (!tooNear && !bandBusy) return { ok: true, near: near };

    if (!told) {
      told = true;
      const parts = [];
      if (tooNear) parts.push("最近僵尸 " + metres(near) + " 米");
      if (bandBusy && band.why !== "") parts.push(band.why);
      yield ctx.emit(
        (what !== "" ? what : "动手") + "之前先让路：贴身圈里有东西（" + parts.join("，") + "），等 guard 把它跑完",
        "warn"
      );
    }

    if (bandBusy && hold !== null) {
      const released = yield* hold(ctx, { budget: cfg.budget });
      if (released.cleared === true) continue; // 圈空了：下一轮再看 2 米那条
      return {
        ok: false,
        why: "贴身圈一直没清空（" + (released.why !== "" ? released.why : "2 米内有僵尸") + "）"
      };
    }

    // 没有 guard 可让（或只是 2 米内有僵尸）：纯空等一拍再看，什么都不碰。
    cfg.budget.spend(FRAME_MS);
    yield ctx.emit("", "act");
  }

  return {
    ok: false,
    why: "最近僵尸 " + metres(nearestZombie(ctx.raw() || {})) + " 米，等了几轮窗口一直没开"
  };
}

/* ── 位移原语 ───────────────────────────────────────────────────── */

/** 一次 nav_goto（慢走 + 矮栏窗都敢过 + 关掉两道会把人钉住的护栏），并回读坐标。 */
function* goTile(ctx, target, cfg) {
  if (cfg.steps >= cfg.maxSteps) return { ok: false, why: "步数到顶" };
  cfg.steps += 1;
  const resp = yield ctx.call("nav_goto", {
    x: target.x,
    y: target.y,
    z: target.z,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: 1,
    timeoutMs: GOTO_MS
  });
  if (yield* settleTo(ctx, cfg, target, MOVE_ROUNDS)) return { ok: true };
  return { ok: false, why: errorText(resp) || "没走到那一格" };
}

/** 走到一扇门 / 窗旁边（伸手可及）。 */
function* approachRow(ctx, row, cfg) {
  if (cfg.steps >= cfg.maxSteps) return { ok: false, why: "步数到顶" };
  cfg.steps += 1;
  const z = Number(row.z);
  const resp = yield ctx.call("nav_approach", {
    x: Number(row.x),
    y: Number(row.y),
    z: Number.isFinite(z) ? z : cfg.floor
  });
  if (resp && resp.ok === true) return { ok: true };
  return { ok: false, why: errorText(resp) || "够不到" };
}

/** 落点被门框吃掉时，朝门内侧顶一脚（方位不会错，落点会被吃掉）。 */
function* nudgeInward(ctx, unit, target, cfg) {
  if (cfg.steps >= cfg.maxSteps) return false;
  cfg.steps += 1;
  yield ctx.call("nav_head", {
    dir: lib.compassOf(unit.x, unit.y),
    dist: 2,
    run: false,
    allowHop: true,
    allowWindow: true,
    threatGuard: false,
    bleedGuard: false
  });
  yield* settleTo(ctx, cfg, target, WAIT_ROUNDS);
  return insideNow(ctx.raw() || {});
}

/**
 * 真的进屋（门 / 窗两条路共用）：
 *   ① 已经显示室内（翻窗 / 开门那一步就把人带进来了）→ 直接进第 ③ 步；
 *   ② nav_goto 到**门内侧那一格**（有 insideSquare 用它，否则门后偏一格）；
 *      回读还是室外就朝门内侧顶一脚，再试 settle 那一格；
 *   ③ nav_goto 到离门 settleTiles 格的内侧；
 *   ④ 回读 state 验收，仍然显示室外就如实失败。
 */
function* ensureInside(ctx, row, cfg) {
  const raw = ctx.raw() || {};
  const floor = floorOf(raw, cfg.floor);
  const here = posOf(raw);
  const unit = unitInward(row, here);
  const square = insideSquareTile(row, floor);
  const entry = square !== null ? square : tileBeyond(row, unit, 1, floor);
  const settle = cfg.settleTiles >= SETTLE_MAX
    ? tileBeyond(row, unit, SETTLE_MAX, floor)
    : entry;

  const moveToSettle = function* () {
    if (settle.x === entry.x && settle.y === entry.y) return;
    yield* goTile(ctx, settle, cfg);
  };

  if (insideNow(raw)) {
    yield* moveToSettle();
    return { ok: true };
  }

  const stepped = yield* goTile(ctx, entry, cfg);
  if (insideNow(ctx.raw() || {})) {
    yield* moveToSettle();
    return { ok: true };
  }

  yield* nudgeInward(ctx, unit, entry, cfg);
  if (insideNow(ctx.raw() || {})) {
    yield* moveToSettle();
    return { ok: true };
  }

  yield* moveToSettle();
  if (insideNow(ctx.raw() || {})) return { ok: true };

  return {
    ok: false,
    why: stepped.ok === true ? "进了那一格但状态还是室外" : "进不去门内侧（" + stepped.why + "）"
  };
}

/* ── 关门：把「安全屋」这件事真正做实 ───────────────────────────── */

/**
 * 关上门。优先关**刚走的那一扇**（usedKey），否则关屋里最近那扇还开着的门。
 * 每一扇都：过让路闸 → nav_approach → door_toggle close → **回读快照确认 open !== true**。
 * 桥回 ok 不算数，门是不是真关上了只看快照。
 *
 * 返回 { closed, key, why }：closed > 0 才叫真的封好了。
 */
function* sealRoom(ctx, cfg, usedKey) {
  const raw = ctx.raw() || {};
  const floor = floorOf(raw, cfg.floor);
  const here = posOf(raw);
  const wanted = String(usedKey === null || usedKey === undefined ? "" : usedKey);
  const list = [];

  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (kindOfRow(row) !== "door") continue;
    if (row.barricaded === true) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    if (row.open !== true) continue;
    const key = row.objectKey === undefined || row.objectKey === null ? "" : String(row.objectKey);
    if (key === "") continue;
    const x = Number(row.x);
    const y = Number(row.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const distance = lib.distanceBetween(here, { x: x, y: y });
    if (!(distance <= SEAL_RADIUS)) continue;
    list.push({ key: key, row: row, distance: distance, mine: wanted !== "" && key === wanted });
  }

  if (list.length === 0) return { closed: 0, key: "", why: "屋里没有开着的门" };
  list.sort((left, right) => {
    if (left.mine !== right.mine) return left.mine ? -1 : 1;
    return left.distance - right.distance;
  });

  let tries = 0;
  let lastWhy = "";

  for (const one of list) {
    if (tries >= SEAL_TRIES) break;
    if (cfg.steps >= cfg.maxSteps) {
      lastWhy = "步数到顶";
      break;
    }
    if (cfg.budget.exceeded()) {
      lastWhy = "时间预算用完";
      break;
    }
    tries += 1;

    const gate = yield* threatWindow(ctx, cfg, "关门");
    if (!gate.ok) return { closed: 0, key: "", why: gate.why };

    const approach = yield* approachRow(ctx, one.row, cfg);
    if (!approach.ok) {
      lastWhy = "走不到门边（" + approach.why + "）";
      continue;
    }

    const live = rowByKey(ctx.raw() || {}, one.key);
    if (live !== null && live.open !== true) return { closed: 1, key: one.key, why: "" };
    if (live === null) {
      lastWhy = "快照里已经看不见这扇门了";
      continue;
    }

    const shut = yield ctx.call("door_toggle", { objectKey: one.key, op: "close" });
    cfg.steps += 1;
    const closedNow = yield* waitFor(ctx, cfg, (frame) => {
      const now = rowByKey(frame, one.key);
      return now !== null && now.open !== true;
    }, WAIT_ROUNDS);
    if (closedNow) return { closed: 1, key: one.key, why: "" };

    lastWhy = shut && shut.ok !== true
      ? "关门被驳回（" + (errorText(shut) || "被驳回") + "）"
      : "门没关上（回读还是开着）";
  }

  return { closed: 0, key: "", why: lastWhy !== "" ? lastWhy : "门关不上" };
}

/* ── 两个候选处理器 ─────────────────────────────────────────────── */

/**
 * 走门：开锁（只在真握着对得上的钥匙时）→ 走到门边 → 开门 → 进屋 → 关门。
 * locked 且没有对得上的钥匙 → 立刻放手（door_toggle 只会回 409 locked），让窗接棒。
 */
function* tryDoor(ctx, cand, cfg) {
  const key = cand.key;
  let raw = ctx.raw() || {};
  let row = rowByKey(raw, key) || cand.row;
  const floor = floorOf(raw, cfg.floor);
  const rowZ = Number(row.z);

  if (row.barricaded === true) return { ok: false, why: "被钉死" };
  if (Number.isFinite(rowZ) && rowZ !== floor) return { ok: false, why: "不在同一层" };

  // 锁着的门：只有身上真握着对得上的钥匙（entryVerdict 判 key）才允许试一次解锁。
  if (row.locked === true) {
    const verdict = verdictOfRow(raw, row, floor);
    if (verdict.reason !== "key") return { ok: false, why: "锁着没钥匙" };
    const gate = yield* threatWindow(ctx, cfg, "开锁");
    if (!gate.ok) return { ok: false, why: gate.why, threat: true };
    cfg.steps += 1;
    yield ctx.call("door_toggle", { objectKey: key, op: "unlock" });
    yield* waitFor(ctx, cfg, (frame) => {
      const now = rowByKey(frame, key);
      return now !== null && now.locked !== true;
    }, WAIT_ROUNDS);
    raw = ctx.raw() || {};
    row = rowByKey(raw, key) || row;
    if (row.locked === true) return { ok: false, why: "钥匙对不上，锁打不开" };
  }

  const approach = yield* approachRow(ctx, row, cfg);
  if (!approach.ok) return { ok: false, why: "走不到门边（" + approach.why + "）" };

  raw = ctx.raw() || {};
  row = rowByKey(raw, key) || row;
  if (row.open !== true) {
    const gate = yield* threatWindow(ctx, cfg, "开门");
    if (!gate.ok) return { ok: false, why: gate.why, threat: true };
    const opened = yield ctx.call("door_toggle", { objectKey: key, op: "open" });
    cfg.steps += 1;
    if (!opened || opened.ok !== true) {
      return { ok: false, why: "开不开（" + (errorText(opened) || "被驳回") + "）" };
    }
    // 等门真的开了再迈腿：开门这个动作还没跑完就去走，会被顶掉。
    const isOpen = yield* waitFor(ctx, cfg, (frame) => {
      const now = rowByKey(frame, key);
      return now !== null && now.open === true;
    }, WAIT_ROUNDS);
    if (!isOpen) return { ok: false, why: "门没开（回读还是关着）" };
    row = rowByKey(ctx.raw() || {}, key) || row;
  }

  const inside = yield* ensureInside(ctx, row, cfg);
  if (inside.ok !== true) return { ok: false, why: inside.why };

  const sealed = yield* sealRoom(ctx, cfg, key);
  return { ok: true, sealed: sealed };
}

/**
 * 翻窗：走到窗边 → climb_window（翻不过就先开一次再翻）→ 进屋 → 把门关上。
 * 窗户 locked 时不判死 —— lib/doors.entryVerdict 只否 climbable === false 的窗，
 * 现场也确认过 locked 的窗照样能 climb_window 进去。
 */
function* tryWindow(ctx, cand, cfg) {
  const key = cand.key;
  const raw = ctx.raw() || {};
  let row = rowByKey(raw, key) || cand.row;
  const floor = floorOf(raw, cfg.floor);

  if (row.barricaded === true) return { ok: false, why: "被钉死" };
  const verdict = verdictOfRow(raw, row, floor);
  if (verdict.ok !== true) return { ok: false, why: failLabel(verdict.reason) };

  const approach = yield* approachRow(ctx, row, cfg);
  if (!approach.ok) return { ok: false, why: "走不到窗边（" + approach.why + "）" };

  const gate = yield* threatWindow(ctx, cfg, "翻窗");
  if (!gate.ok) return { ok: false, why: gate.why, threat: true };

  cfg.steps += 1;
  let climb = yield ctx.call("climb_window", { objectKey: key });
  if (!climb || climb.ok !== true) {
    // 窗可能还关着：先推开再翻一次（推不开就如实报翻不过）。
    cfg.steps += 1;
    yield ctx.call("door_toggle", { objectKey: key, op: "open" });
    yield* waitFor(ctx, cfg, (frame) => {
      const now = rowByKey(frame, key);
      return now === null || now.open === true;
    }, WAIT_ROUNDS);
    cfg.steps += 1;
    climb = yield ctx.call("climb_window", { objectKey: key });
  }
  if (!climb || climb.ok !== true) {
    return { ok: false, why: "翻不过这扇窗（" + (errorText(climb) || "被驳回") + "）" };
  }

  row = rowByKey(ctx.raw() || {}, key) || row;
  const inside = yield* ensureInside(ctx, row, cfg);
  if (inside.ok !== true) return { ok: false, why: inside.why };

  // 进屋后同样把门关上：翻进来的那扇窗挡不住视线，屋里的门才挡得住。
  const sealed = yield* sealRoom(ctx, cfg, "");
  return { ok: true, sealed: sealed };
}

/* ── 主体 ───────────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const options = params || {};
  const cfg = {
    maxCandidates: clampInt(options.maxCandidates, DEFAULT_MAX_CANDIDATES, 1, 6),
    settleTiles: clampInt(options.settleTiles, DEFAULT_SETTLE_TILES, SETTLE_MIN, SETTLE_MAX),
    maxDist: positiveOr(options.maxDist, DEFAULT_MAX_DIST),
    maxSteps: clampInt(options.maxSteps, DEFAULT_MAX_STEPS, 4, 80),
    steps: 0,
    floor: 0,
    budget: null
  };
  cfg.budget = makeBudget(ctx, positiveOr(options.timeoutMs, DEFAULT_TIMEOUT_MS));

  const first = ctx.raw() || {};
  const state = first.state || {};
  if (state.playerDead === true) return ctx.done("人已经死了，进不了屋");

  cfg.floor = floorOf(first, 0);
  const startPos = posOf(first);
  const startText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";
  const before = threatStat(first);

  // 已经在屋里：那就只做这一趟真正值钱的那半件事 —— 把门关上。
  if (insideNow(first)) {
    const room = typeof state.roomName === "string" && state.roomName !== "" ? state.roomName : "屋里";
    const gate = yield* threatWindow(ctx, cfg, "关门");
    if (!gate.ok) {
      return ctx.done("已经在室内（" + startText + "，" + room + "），但" + gate.why + "，门没去关");
    }
    const sealed = yield* sealRoom(ctx, cfg, "");
    if (sealed.closed > 0) {
      const after = threatStat(ctx.raw() || {});
      yield ctx.emit("把门关上了，僵尸视线被墙体截断", "gain");
      return ctx.done(
        "已经在室内（" + startText + "，" + room + "），顺手把门关上了；僵尸：关门后锁定 " +
          after.targeting + " 只、可见 " + after.visible + " 只"
      );
    }
    return ctx.done("已经在室内（" + startText + "，" + room + "），但没关上门：" + (sealed.why || "没找到开着的门"));
  }

  // ① 邻近僵尸先看一眼：2 米内连候选都不筛，先让路。
  const opening = yield* threatWindow(ctx, cfg, "找入口");
  if (!opening.ok) {
    return ctx.done("僵尸太近，这趟没发起进门动作：" + opening.why + "；还在 " + startText + " 原地不动");
  }

  // ② 读 doors 快照，过滤 + 排序，取最近的几个候选。
  const scan = candidatesOf(ctx.raw() || first, cfg.maxCandidates, cfg.maxDist);
  if (scan.list.length === 0) {
    const why = rejectionText(scan.rejected);
    const head = scan.total === 0
      ? "门窗快照里一个门窗都没有（半径只有 5 格）"
      : "门窗都不合用";
    return ctx.done(
      "附近没有可用入口：" + head + (why !== "" ? "：" + why : "") + "；在 " + startText + " 原地不动"
    );
  }

  const plan = [];
  for (let index = 0; index < scan.list.length; index += 1) {
    const one = scan.list[index];
    plan.push(
      (index + 1) + "）" + one.label + " (" + Math.round(one.x) + "," + Math.round(one.y) + ") " +
        Math.round(one.distance) + " 格"
    );
  }
  yield ctx.emit(
    "找入口：按距离排了 " + scan.list.length + " 个候选 —— " + plan.join(" ") +
      "；最近僵尸 " + metres(before.nearest) + " 米",
    "act"
  );
  const skipped = rejectionText(scan.rejected);
  if (skipped !== "") yield ctx.emit("不用的那些入口：" + skipped, "warn");

  const failures = [];
  const tried = {};

  // ③ 逐个候选试，一个失败就换下一个。上界：候选数（≤6）× 每次动作的步数上限。
  for (const cand of scan.list) {
    if (tried[cand.key] === true) continue;
    tried[cand.key] = true;

    if (cfg.budget.exceeded()) {
      failures.push("时间预算用完");
      break;
    }
    if (cfg.steps >= cfg.maxSteps) {
      failures.push("步数到顶");
      break;
    }

    // 每次都重新过让路闸：走到半路可能已经有东西贴上来了。
    const gate = yield* threatWindow(ctx, cfg, "动手进" + cand.label);
    if (!gate.ok) {
      const endPos = posOf(ctx.raw() || {});
      return ctx.done(
        "僵尸太近，没敢进" + cand.label + "：" + gate.why + "（让位给反射）；现在在 (" +
          Math.round(endPos.x) + "," + Math.round(endPos.y) + ")，用了 " + cfg.steps + " 步"
      );
    }

    const outcome = cand.kind === "window"
      ? yield* tryWindow(ctx, cand, cfg)
      : yield* tryDoor(ctx, cand, cfg);

    if (outcome.ok === true) {
      const endRaw = ctx.raw() || {};
      const endPos = posOf(endRaw);
      const after = threatStat(endRaw);
      const floorNow = floorOf(endRaw, cfg.floor);
      const roomName = endRaw.state && typeof endRaw.state.roomName === "string" && endRaw.state.roomName !== ""
        ? "，房间 " + endRaw.state.roomName
        : "";
      const indoors = insideNow(endRaw)
        ? "状态确认室内" + roomName
        : "状态还显示室外（别当安全屋）";
      const sealed = outcome.sealed || { closed: 0, why: "" };
      const sealText = sealed.closed > 0
        ? "门已经关上，僵尸视线被墙体截断"
        : "门没关上（" + (sealed.why !== "" ? sealed.why : "没找到能关的门") + "）";

      yield ctx.emit(
        "进屋了：从" + cand.label + " (" + Math.round(cand.x) + "," + Math.round(cand.y) + ") 进来，" + sealText,
        "gain"
      );
      return ctx.done(
        "进屋成功：" + cand.label + "在 (" + Math.round(cand.x) + "," + Math.round(cand.y) + ")，" +
          "现在站在 (" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")（第 " + floorNow + " 层，" +
          indoors + "）；" + sealText + "；僵尸：进门前最近 " + metres(before.nearest) + " 米、锁定 " +
          before.targeting + " 只 → 现在最近 " + metres(after.nearest) + " 米、锁定 " + after.targeting +
          " 只、可见 " + after.visible + " 只；全程 " + cfg.steps + " 步" +
          (failures.length > 0 ? "（先试废了 " + failures.length + " 个入口）" : "")
      );
    }

    failures.push(
      cand.label + " (" + Math.round(cand.x) + "," + Math.round(cand.y) + ")：" + String(outcome.why || "进不去")
    );
    yield ctx.emit(cand.label + "这条道不通（" + String(outcome.why || "进不去") + "），换下一个候选", "warn");

    // 贴身圈没清空：再换一扇门也是把姿态再 abort 一次，如实收队。
    if (outcome.threat === true) break;
  }

  // ④ 全部候选都失败：如实说「附近没有可用入口」，并把每个候选是怎么死的写清楚。
  const endPos = posOf(ctx.raw() || {});
  return ctx.done(
    "附近没有可用入口：" + (failures.length > 0 ? failures.join("；") : "没有可试的候选") +
      "；现在还在 (" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")，用了 " + cfg.steps + " 步"
  );
}
