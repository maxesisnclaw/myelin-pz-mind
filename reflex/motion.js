/**
 * reflex/motion.js —— 中距离「趁它还在一臂之外就走开」的静默反射（第 60 代重写）。
 *
 * ── 本代（第 57 代）的死因，逐帧铁证 ─────────────────────────────
 * 最后 30 秒的帧序列（每 0.25 秒一帧，只列"最近僵尸距离"）：
 *   1.54 → 2.16 → 3.01 → 4.26 → 4.86 → 6.11 → 7.39（最远）
 *   → 6.90 → 6.05 → 5.26 → 4.56 → 3.08 → 2.39 → 1.61 → 1.23 → 1.00
 *   → 0.94 → 0.57 → 0.46 → 生命开始掉：98.8% → 95.2% → 83.5% → 65.8%
 * 读法：
 *   · 前半段距离确实被拉开了（撒手让 peel 跑完，那笔教训是对的，第 59 代已固化）；
 *   · **中段整整 12 秒一条动作都没发**（那几分钟遥测里反复出现"桥待命"），
 *     僵尸就这么从 7.4 米走回 0.46 米，重新合围；
 *   · 空手、近战均伤 0.45，贴身后 peel 推不散四只，于是 42 秒从 100% 流到 65.8%。
 *
 * 所以这一代的根因**不是**"贴身圈抢方向盘"那笔老账（guard 第 59 代已修），
 * 是它的镜像：**缺口撕开之后没人接手**。guard 只覆盖 FLEE_LINE(5 米) 以内，
 * 5 米以外没有第二个来源，于是"脱身"变成"站着看它走回来"，
 * 一整个世代在开阔地里反复 4~7 米上下打转，24 分钟没进过一栋楼、没拿到一把武器。
 *
 * ── 本文件的位置（guard 一个字节都不改）──────────────────────────
 * 分层写死，谁也不抢谁：
 *   · guard  —— 1.7 米以内只发 combat_stance（第 59 代铁律）；2.2~5 米静默步行；
 *   · motion —— 本文件，只接手 **5~9 米这一条缝**；
 *   · 上层技能 —— 有 intent 时本文件一律让路。
 *
 * 触发条件（四条全部成立才动）：
 *   ① 人醒着、活着、**在室外**（室内关了门就是安全的，别在屋里瞎转）；
 *   ② 身上没有任何上层意图（技能自己下发的 nav_* / combat_stance 都算"上层在管"→ 让路）；
 *   ③ 最近僵尸在 **5 米以外、9 米以内**（1.7 米贴身圈与 5 米内撤离带全归 guard）；
 *   ④ 它**在逼近**（2 秒窗口内缩水 > 0.3 米）或者**自己根本没在动**（2 秒内位移 < 0.6 格）。
 *
 * 动作：**静默步行 8 格**（run:false、allowHop、allowWindow、关掉两道导航护栏）。
 *   跑步这件事第 46 代已经交过学费：全程 run:true，人没走远，
 *   sectors 里的僵尸数从 4 涨到 9，最后被 5 只压在 0.4 米咬死。
 *   手册口径也一样：正常步行比普通僵尸快且几乎无声，奔跑会把整条街叫过来。
 *   只走不跑，距离会慢慢长回来 —— 这就够了，脱身靠进屋，不靠大街狂奔。
 *
 * 方向：一律问 lib.flee.escapeDir（打分、拉黑、扇区优先级全在那一份里，不另造）。
 *
 * 定位不变：反射只做瞬时兜底，不承担长路线与目的地；它只保证"不站着被合围"。
 */

/** guard 的贴身圈（米）：这一条线以内一个字都不碰。 */
const ARM_REACH = 1.7;
/** guard 的撤离带（米）＝ lib.flee.FLEE_RANGE：本文件从这条线外接手。 */
const GUARD_BAND = 5.0;
/** 这条线以内、又没人管，就该走开了（米）。 */
const CLOSE_GUARD = 9.0;
/** 静默步行多少格：与 lib.flee 的 WALK_TILES 同一口径。 */
const WALK_TILES = 8;
/** 相邻两次下发之间至少隔这么多帧（4Hz → 1.5 秒），防抖。 */
const COOLDOWN_FRAMES = 6;
/** 趋势窗口（帧）与"缩水多少算逼近"（米）。 */
const TREND_FRAMES = 8;
const CLOSING_EPS = 0.3;
/** 趋势窗口内位移少于这么多格 = 基本停着没动。 */
const STILL_EPS = 0.6;

function num(value, fallback) {
  const parsed = Number(value);
  if (Number.isFinite(parsed)) return parsed;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

/** 脚下这一层；读不到返回 null（那就不过滤楼层）。 */
function floorOf(raw) {
  const z = Number((raw || {}).state && (raw || {}).state.z);
  return Number.isFinite(z) ? z : null;
}

/**
 * 最近一只**真能咬到我**的僵尸有多远（米）。
 *
 * 两笔老账都要照顾：
 *   ① 只有 targetsPlayer / meleeReachable /（同屋同楼）才算威胁，路过的不算；
 *   ② `state.nearestZombies` 会混进**别的楼层**的僵尸（第 55 代笔记：
 *      floor:1 的僵尸直线 8~12 米却根本咬不到），先比 floor 再比距离。
 * 判据优先问 lib.flee.isHostile，取不到再用本地兜底（口径与它一致）。
 */
function nearestOf(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const here = floorOf(raw);
  const isHostile = typeof lib !== "undefined" && lib && lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));

  let best = Infinity;
  for (let index = 0; index < zombies.length; index += 1) {
    const zombie = zombies[index];
    if (!zombie) continue;
    if (!isHostile(zombie)) continue;
    const floor = Number(zombie.floor);
    if (here !== null && Number.isFinite(floor) && floor !== here) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < best) best = distance;
  }
  return best;
}

/** 撤离方向：唯一口径在 lib.flee（打分 / 拉黑 / 扇区优先级都在那儿）。 */
function dirOf(raw, memo) {
  const flee = typeof lib !== "undefined" && lib ? lib.flee : null;
  const banned = (memo && memo.motionBanned) || {};
  if (flee && typeof flee.escapeDir === "function") {
    try {
      const dir = flee.escapeDir(raw, { banned: banned });
      if (typeof dir === "string" && dir !== "") return dir;
    } catch (error) {
      // 落到下一层兜底
    }
  }
  if (flee && typeof flee.direction === "function") {
    try {
      const dir = flee.direction(raw);
      if (typeof dir === "string" && dir !== "") return dir;
    } catch (error) {
      // 落到字面量
    }
  }
  return "N";
}

/**
 * 它在逼我吗：拿 TREND_FRAMES 帧作窗口，窗口满了才结算一次，
 * 缩水超过 CLOSING_EPS 米就算逼近（并立刻把基准换成当前值）。
 * 这样每帧只做两次字段读写，4Hz 里没有负担。
 */
function closingOf(memo, nearest, now) {
  const base = memo.motionTrack;
  if (base === null || typeof base !== "object") {
    memo.motionTrack = { d: nearest, frame: now };
    return false;
  }
  const before = Number(base.d);
  const then = Number(base.frame);
  if (!Number.isFinite(before) || !Number.isFinite(then)) {
    memo.motionTrack = { d: nearest, frame: now };
    return false;
  }
  const span = now - then;
  if (!Number.isFinite(span) || span < TREND_FRAMES) return false;
  memo.motionTrack = { d: nearest, frame: now };
  return before - nearest > CLOSING_EPS;
}

/** 自己是不是站着没动（窗口满了才结算）。用来兜住"不动 = 等着被围"这种情况。 */
function stillOf(memo, raw, now) {
  const here = posOf(raw);
  if (here === null) return false;
  const base = memo.motionPos;
  if (base === null || typeof base !== "object") {
    memo.motionPos = { x: here.x, y: here.y, frame: now };
    return false;
  }
  const span = now - Number(base.frame);
  if (!Number.isFinite(span) || span < TREND_FRAMES) return false;
  const dx = here.x - num(base.x, here.x);
  const dy = here.y - num(base.y, here.y);
  const moved = Math.sqrt(dx * dx + dy * dy);
  memo.motionPos = { x: here.x, y: here.y, frame: now };
  return moved < STILL_EPS;
}

export function step(view, raw, mem) {
  const memo = mem || {};
  const state = (raw || {}).state || {};

  // ① 死 / 睡：不动作。
  if (state.playerDead === true) return { action: null, reason: "player_dead" };
  if (state.isAsleep === true) return { action: null, reason: "asleep" };

  // ② 室内不归本文件管：关了门就是安全的，别在屋里瞎转。
  if (state.isOutside !== true) return { action: null, reason: "indoors" };

  // ③ 有上层意图（技能下发的移动 / 姿态租约）→ 一律让路。反射不和技能抢方向盘。
  const intent = raw && raw.control && raw.control.intent;
  if (intent) return { action: null, reason: "yield_to_intent" };

  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest)) {
    memo.motionTrack = null;
    return { action: null, reason: "no_threat" };
  }

  // ④ 5 米以内：贴身圈与撤离带全归 guard（第 59 代铁律），本文件一个字都不碰。
  if (nearest <= GUARD_BAND) return { action: null, reason: "guard_band" };

  if (nearest > CLOSE_GUARD) {
    memo.motionTrack = null;
    return { action: null, reason: "path_clear" };
  }

  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;

  const closing = closingOf(memo, nearest, now);
  const still = stillOf(memo, raw, now);
  if (!closing && !still) return { action: null, reason: "not_closing" };

  const last = Number(memo.motionFrame);
  if (Number.isFinite(last) && now - last < COOLDOWN_FRAMES) {
    return { action: null, reason: "motion_cooldown" };
  }
  memo.motionFrame = now;

  return {
    action: {
      name: "nav_head",
      params: {
        dir: dirOf(raw, memo),
        dist: WALK_TILES,
        run: false,
        allowHop: true,
        allowWindow: true,
        threatGuard: false,
        bleedGuard: false
      }
    },
    reason: closing ? "closing_keep_distance" : "parked_near_threat",
  };
}

export const CONSTANTS = {
  ARM_REACH: ARM_REACH,
  GUARD_BAND: GUARD_BAND,
  CLOSE_GUARD: CLOSE_GUARD,
  WALK_TILES: WALK_TILES,
  COOLDOWN_FRAMES: COOLDOWN_FRAMES,
  TREND_FRAMES: TREND_FRAMES,
  CLOSING_EPS: CLOSING_EPS,
  STILL_EPS: STILL_EPS
};
