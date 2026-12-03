/**
 * lib/flee.js —— 撤离方向与撤离动作的唯一口径（第 49 代：修拉黑清单的判据）。
 *
 * ── 历史账本 ──────────────────────────────────────────────────
 * 第 44 代修的：方向选成了正对僵尸的那一扇（sectors 里 N 的 nearestZombie = 0.46），
 *   而且「窄」被当成「不能走」——E 扇区净空 3 格、zombies 0、4 格外一道矮栅栏，
 *   本来是唯一活路，却被 MIN_USABLE_CLEAR 否决，然后兜底退回「背离向量和」= 正是 N。
 *   排序改成 `min(near,30)*4 + min(open,20) - crowd*4`：先要没人，再要人少，
 *   最后才比开阔；**窄不再是否决项**。
 *
 * 第 45 代曾修的：2.2~5 米的「慢退」在被人追时是假动作 → 改成「有僵尸在追就冲刺」。
 *
 * 第 46 代修的账：跑到死的不是伤，是噪音。11 分钟里几乎每帧 run:true，人却一直
 *   在同一小片街区打转（教堂地标始终 63~85m），sectors 僵尸数 4→6→8→9 一路涨，
 *   最后 5 只压在 0.4~0.8 米被咬死。→ 速度分两档：贴身圈（<= 2.2 米）才冲刺，
 *   2.2~5 米一律静默步行 8 格。拉不开就让它跟着，真正的脱身靠进屋关门。
 *
 * ── 第 49 代要修的账：拉黑清单从来没被读过 ────────────────────────
 * 本模块的 escapeRanked 收 options.banned，过滤条件写成 `banned[dir] === true`；
 * 而唯一的生产者 reflex/guard.js 写进去的是**帧号数字**（`book[dir] = frame`）。
 * 数字永远不等于 true，于是「这条方向试过、身体证明挪不动」这条唯一的换路机制
 * 全场空转：人贴在 0.5 米上，每 4 帧重发同一个走不动的方位，一步没挪，
 * 生命 84.3% → 60.2%、伤口 1 → 6 处。
 *
 * 本版把判据改成「**键存在即拉黑**」，并且不用真值判断 —— 第 0 帧的账是 0，
 * 用 `Boolean()` 或 `banned[dir]` 直接取真值同样会漏掉它（这是同一笔账的第二个坑）。
 * 两种形态都认：数字帧号、以及显式 `{ dir: true }` 的老写法。
 *
 * ── 顺带保留的：**跑过但没挪动的那条路要拉黑**（第 44 代）──────────
 * 输入不变 → 输出不变，于是「方向 N 被挡 → 位置没变 → 再算还是 N」成了稳定不动点。
 * escapeDir / escape / retreat / action 全都接受可选黑名单 `{ banned: { N: 3 } }`；
 * escapeRanked 一次交出完整优先顺序，供反射层被挡住时按序换下一条。
 * 黑名单的生命周期（何时加、何时过期）在 reflex/guard —— 它才是能看见
 * 「发了意图、位置没动」的那个人。
 *
 * 撤离动作全部带 allowHop / allowWindow、关掉 threatGuard / bleedGuard，
 * 矮栏能跨、可开的窗能翻 —— 这也是第 44 代那条活路的来源。
 * 纯读纯算，不碰身体、不读时钟：4Hz 里就是几次字段读取。
 */

const DIR_TEXT = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };

/** 8 向的分量：屏幕坐标 y 向南增大，所以 N 是 y-1。 */
const DIR_VEC = {
  N: { x: 0, y: -1 }, NE: { x: 1, y: -1 }, E: { x: 1, y: 0 }, SE: { x: 1, y: 1 },
  S: { x: 0, y: 1 }, SW: { x: -1, y: 1 }, W: { x: -1, y: 0 }, NW: { x: -1, y: -1 },
};

/** 冲刺线：进了这条线就别再考虑「慢慢退」——此时已经在被咬的距离上。 */
const SPRINT_DIST = 2.2;
/** 冲刺跑多远：一口气拉到 12 格，别停在半路又被贴上。 */
const SPRINT_TILES = 12;
/** 慢退跑多远（静默步行）。 */
const WALK_TILES = 8;
/** 超过这个距离根本不叫「威胁」，不产生任何动作。 */
const FLEE_RANGE = 5;
/**
 * 这一扇区「已经站着僵尸」的红线（米）：near 比它更近就不进候选。
 */
const SECTOR_BLOCKED_NEAR = 2.5;
/** 扇区里一只僵尸都没有时，near 就按这个封顶值算（避免 Infinity 破坏排序）。 */
const NOBODY_NEAR = 30;
/** 净空封顶，免得 200 格的空地一票压死一切。 */
const OPEN_CAP = 20;

export function isHostile(zombie) {
  if (!zombie) return false;
  if (zombie.targetsPlayer === true || zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

/** 僵尸是不是真的在追我（会主动缩短距离的那种）。 */
function isChasing(zombie) {
  if (!zombie) return false;
  return zombie.targetsPlayer === true || zombie.meleeReachable === true;
}

export function hostilesOf(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies) ? raw.state.nearestZombies : [];
  return zombies.filter(isHostile);
}

export function nearestOf(raw) {
  let best = Infinity;
  for (const zombie of hostilesOf(raw)) {
    const dist = Number(zombie.distance);
    if (Number.isFinite(dist) && dist < best) best = dist;
  }
  return best;
}

/** 最近那只「确实在追我」的僵尸离多远；没有就 Infinity。 */
export function nearestChaser(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies) ? raw.state.nearestZombies : [];
  let best = Infinity;
  for (const zombie of zombies) {
    if (!isChasing(zombie)) continue;
    const dist = Number(zombie.distance);
    if (Number.isFinite(dist) && dist < best) best = dist;
  }
  return best;
}

export function shouldFlee(raw) {
  return nearestOf(raw) <= FLEE_RANGE;
}

export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/**
 * 这一条方位是不是被拉黑了（第 49 代修正）。
 *
 * 账本里存的是**帧号数字**（`{ N: 412 }`），也可能是显式 `{ N: true }`；
 * 旧写法 `banned[dir] === true` 对数字永远为假，于是整条换路机制是空转的。
 * 这里一律按「键存在」判，**不用真值** —— 第 0 帧的账是 0，truthy 判断同样会漏。
 */
function isBanned(banned, dir) {
  if (banned === null || typeof banned !== "object") return false;
  return banned[dir] !== undefined && banned[dir] !== null;
}

/** sectors 段（可以是 raw.sectors.sectors，也可以直接是数组）；拿不到给空数组。 */
function sectorsOf(raw) {
  const sectors = raw && raw.sectors;
  if (Array.isArray(sectors)) return sectors;
  if (sectors && Array.isArray(sectors.sectors)) return sectors.sectors;
  return [];
}

/** 一扇区的三个数；字段缺失一律当「没有信息」处理，不硬猜。 */
function readSector(sector) {
  const dir = String((sector && sector.dir) || "").toUpperCase();
  if (!DIR_VEC[dir]) return null;
  const clear = Number(sector.clearDist);
  const crowd = Number(sector.zombies);
  const near = Number(sector.nearestZombie);
  return {
    dir: dir,
    open: Number.isFinite(clear) ? Math.min(clear, OPEN_CAP) : 0,
    crowd: Number.isFinite(crowd) ? crowd : 0,
    // nearestZombie 为 null / 缺失 = 这一扇区没看到僵尸 = 最安全。
    near: Number.isFinite(near) ? near : NOBODY_NEAR,
  };
}

/** min(near,30)*4 + min(open,20) - crowd*4。 */
function scoreOf(sector) {
  return Math.min(sector.near, NOBODY_NEAR) * 4 + sector.open - sector.crowd * 4;
}

/**
 * 撤离方向的完整优先顺序（最好的一条在前）。
 * 反射层被挡住时按这个顺序换下一条，而不是把同一个方向再发一百次。
 *
 * options: { banned: { N: 帧号 | true, ... } }
 *   被拉黑的方位直接跳过（判据见 isBanned：键存在即拉黑，不看真值）；
 *   全部被拉黑时忽略黑名单重排一遍 —— 宁可试一条旧路，也不许站在原地。
 */
export function escapeRanked(raw, options) {
  const banned = (options && options.banned) || {};
  const sectors = sectorsOf(raw);
  if (sectors.length === 0) return [direction(raw)];

  const all = [];
  for (const sector of sectors) {
    const read = readSector(sector);
    if (read !== null) all.push(read);
  }
  if (all.length === 0) return [direction(raw)];

  // ① 先把「那里就站着僵尸」的扇区筛到一边（兜底时还能用）。
  const usable = [];
  const blocked = [];
  for (const sector of all) {
    if (sector.near >= SECTOR_BLOCKED_NEAR) usable.push(sector);
    else blocked.push(sector);
  }

  usable.sort((left, right) => {
    const diff = scoreOf(right) - scoreOf(left);
    if (diff !== 0) return diff;
    return right.open - left.open;
  });

  // ② 有人站着的扇区排最后，且按 near 从大到小（被围时朝最松的那边挤）。
  blocked.sort((left, right) => {
    if (right.near !== left.near) return right.near - left.near;
    return left.crowd - right.crowd;
  });

  const ranked = usable.concat(blocked).map((sector) => sector.dir);

  // ③ 黑名单过滤；全被拉黑就忽略黑名单（不许因为账本把人钉在原地）。
  const kept = [];
  for (const dir of ranked) {
    if (isBanned(banned, dir)) continue;
    kept.push(dir);
  }
  return kept.length > 0 ? kept : ranked;
}

/**
 * 撤离方向：先看「哪一扇没有僵尸」，再看人多人少，最后才看开阔。
 * 窄不再否决 —— 矮栏能跨、可开的窗能翻，净空 3 格也可能是一条活路。
 */
export function escapeDir(raw, options) {
  const ranked = escapeRanked(raw, options);
  return ranked.length > 0 ? ranked[0] : direction(raw);
}

/** 背离僵尸的老算法（只在 sectors 完全读不到时兜底）。 */
export function direction(raw) {
  const state = (raw && raw.state) || {};
  const origin = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const hostiles = hostilesOf(raw);
  return lib.awayFrom(origin, hostiles, "N");
}

/** 贴脸冲刺脱离：run:true，一口气 12 格。只在 <= 2.2 米时用。 */
export function escape(raw, options) {
  return {
    name: "nav_head",
    params: {
      dir: escapeDir(raw, options),
      dist: SPRINT_TILES,
      run: true,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}

/**
 * 中距离撤离（2.2~5 米）：**静默步行 8 格，永不奔跑**。
 *
 * 第 45 代曾经在这里改成「有僵尸在追就冲刺 12 格」，结果第 46 代
 * 每一帧都在大街上狂奔，人没走远，sectors 里的僵尸数从 4 涨到 9，
 * 最后被 5 只压在 0.4 米咬死。步行与普通僵尸同速只意味着拉不开，
 * 而拉不开不会死：它差那 1 米就咬不到。为了甩掉一只跟屁虫去招半条街，是亏本买卖。
 *
 * 真要脱身靠进建筑关门（引擎事实：绕转角、进屋关门才切得断视线），
 * 那属于上层技能与 reflex/guard 的判断，不再靠在大街上狂奔。
 */
export function retreat(raw, options) {
  return {
    name: "nav_head",
    params: {
      dir: escapeDir(raw, options),
      dist: WALK_TILES,
      run: false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
  };
}

/**
 * 兼容旧调用点的统一入口：<= 2.2 米冲刺，2.2~5 米静默步行，之外不动作。
 */
export function action(raw, options) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest) || nearest > FLEE_RANGE) return null;
  return nearest <= SPRINT_DIST ? escape(raw, options) : retreat(raw, options);
}

export const CONSTANTS = {
  SPRINT_DIST: SPRINT_DIST,
  SPRINT_TILES: SPRINT_TILES,
  WALK_TILES: WALK_TILES,
  FLEE_RANGE: FLEE_RANGE,
  SECTOR_BLOCKED_NEAR: SECTOR_BLOCKED_NEAR
};
