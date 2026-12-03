/**
 * lib/flee.js —— 撤离方向与撤离动作的唯一口径（第 44 代重写）。
 *
 * ── 这一版要修的账（黑盒轨迹原文）──────────────────────────────
 * 第 44 代最后 10 秒，遥测与轨迹一一对上：
 *   sectors: N{clear 7, zombies 1, nearestZombie 0.46}  NE{3, 3, 0.81}
 *            E{3, 0, null, low_fence@4}  SE{3, 4, 0.64}
 *            S{20, 3, 0.11}  SW{4, 2, 16.98}  W{20, 16, 0.49}  NW{2, 5, 9.52}
 *   [-10.0s] guard -> nav_head {"dir":"N", dist:12, run:true}
 *   [-8.8s..-0.2s] 僵尸 0.5 → 0.24 米一路贴身，人一步没挪，
 *                  伤口 1 处 → 8 处（Hand_L/Hand_R/ForeArm_L/UpperArm_L/
 *                  Torso_Upper/Torso_Lower/Head/Neck），生命 100% → 47.3%。
 *
 * 旧 escapeDir 的两处硬伤，正好合成这次死亡：
 *   一、**「窄」被当成了「不能走」**：E 扇区净空只有 3 格，
 *      低于 MIN_USABLE_CLEAR = 6 就被否决 —— 可 E 是全场**唯一**
 *      zombies = 0 的方向，而且 4 格外只是一道矮栅栏（nav_head 带
 *      allowHop / allowWindow 本来就能跨）。把可跨越的障碍当成死路，
 *      等于把唯一的活路划掉。
 *   二、**否决之后退回的兜底算法指错了头**：所有扇区都「窄」时退回
 *      `direction(raw)`（背离僵尸的向量和），而向量和算出的是 **N** ——
 *      正北 0.46 米处站着那只僵尸。于是身体朝僵尸走，走不动，
 *      在原地被咬 10 秒。
 *
 * ── 这一版定死的排序（escapeDir）───────────────────────────────
 * 对每一扇区取三个数：near（该扇区最近的僵尸，米）、crowd（僵尸数）、
 * open（可走净空格数，封顶 20）。然后：
 *   ① **先按 near 筛**：near < 2.5 米的扇区是「那里就站着僵尸」，
 *      一律不进候选（走进去就是送）。一只都没有的扇区 near = 30（封顶）。
 *   ② 候选按 `min(near,30)*4 + min(open,20) - crowd*4` 打分：
 *      先要没人，再要人少，最后才比开阔。**窄不再是否决项** ——
 *      矮栏能跨、可开的窗能翻，净空 3 格的扇区照样可能是一条活路。
 *   ③ 全部扇区都 near < 2.5（真被围了）时，退而求其次挑 near **最大**
 *      的那一扇（被围也要朝最松的那一边挤），绝不再退回向量和。
 *   ④ 连 sectors 都没有（数据缺失）才退回 `direction(raw)` 的老算法。
 *
 * ── 第 44 代第二个补丁：**跑过但没挪动的那条路要拉黑**────────────
 * 上面那次死亡还有一层：10 秒里 guard 每隔几帧就重发同一脚，
 * 而它每次算出来的都是**同一个 N** —— 因为输入没变，输出就不会变。
 * 于是「撞墙」成了一个稳定不动点：方向 N 被挡 → 位置没变 → 再算还是 N。
 * 现在 escapeDir 接受可选的黑名单（`{ banned: {N: true, ...} }`），
 * 被拉黑的方位**直接跳过**，改用下一条活路；`escapeRanked` 则把整条
 * 优先顺序一次交出来，供反射层在被挡住时按序换一条。
 * 黑名单本身的生命周期（什么时候加、什么时候过期）在 reflex/guard：
 * 它才是那个能看见「发了意图、位置没动」的人。
 *
 * 撤离动作本身一个字没改：<= 2.2 米冲刺 12 格，2.2~5 米步行 8 格，
 * 全部带 allowHop / allowWindow、关掉 threatGuard / bleedGuard。
 * 为什么贴脸必须 run:true 见第 43 代的账（步行不比僵尸快，退一步跟一步）。
 *
 * 纯读纯算，不碰身体、不读时钟：4Hz 里就是几次字段读取。
 */

const DIR_TEXT = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };

/** 8 向的分量：屏幕坐标 y 向南增大，所以 N 是 y-1。 */
const DIR_VEC = {
  N: { x: 0, y: -1 }, NE: { x: 1, y: -1 }, E: { x: 1, y: 0 }, SE: { x: 1, y: 1 },
  S: { x: 0, y: 1 }, SW: { x: -1, y: 1 }, W: { x: -1, y: 0 }, NW: { x: -1, y: -1 },
};

/** 冲刺线：进了这条线就别再考虑「慢慢退」。 */
const SPRINT_DIST = 2.2;
/** 冲刺跑多远：一口气拉到 12 格，别停在半路又被贴上。 */
const SPRINT_TILES = 12;
/** 慢退跑多远。 */
const WALK_TILES = 8;
/** 超过这个距离根本不叫「威胁」，不产生任何动作。 */
const FLEE_RANGE = 5;
/**
 * 这一扇区「已经站着僵尸」的红线（米）：near 比它更近就不进候选。
 * 现场：N 扇区 nearestZombie = 0.46，而它正是旧版选中的方向。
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

export function shouldFlee(raw) {
  return nearestOf(raw) <= FLEE_RANGE;
}

export function dirText(dir) {
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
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

/** min(near,30)*4 + min(open,20) - crowd*4：一只僵尸压在 2.5 米内等于灾难，所以权重给足。 */
function scoreOf(sector) {
  return Math.min(sector.near, NOBODY_NEAR) * 4 + sector.open - sector.crowd * 4;
}

/**
 * 撤离方向的完整优先顺序（最好的一条在前）。
 * 反射层被挡住时按这个顺序换下一条，而不是把同一个方向再发一百次。
 *
 * options: { banned: { N: true, ... } }
 *   被拉黑的方位直接跳过（它们在「发了意图但位置没动」之后就不该再试）。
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

  const order = (list) => {
    const sorted = list.slice();
    sorted.sort((left, right) => {
      const diff = scoreOf(right) - scoreOf(left);
      if (diff !== 0) return diff;
      return right.open - left.open;
    });
    return sorted;
  };

  // ② 有人站着的扇区排在最后，且按 near 从大到小（被围时朝最松的那边挤）。
  const tail = blocked.slice();
  tail.sort((left, right) => {
    if (right.near !== left.near) return right.near - left.near;
    return left.crowd - right.crowd;
  });

  const ranked = order(usable).concat(tail).map((sector) => sector.dir);

  // ③ 黑名单过滤；全被拉黑就忽略黑名单（不许因为账本把人钉在原地）。
  const kept = [];
  for (const dir of ranked) {
    if (banned[dir] === true) continue;
    kept.push(dir);
  }
  return kept.length > 0 ? kept : ranked;
}

/**
 * 撤离方向：先看「哪一扇没有僵尸」，再看人多人少，最后才看开阔。
 * 返回 8 向罗盘字母，一定是个合法方向。
 *
 * 关键改动（第 44 代）：**窄不再否决**。E 扇区净空 3 格、zombies 0、
 * 4 格外一道矮栅栏 —— 那是活路，不是死路。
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

/** 贴脸冲刺脱离：run:true，一口气 12 格。 */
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

/** 中距离慢退：run:false，8 格，不引尸潮。 */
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
 * 兼容旧调用点的统一入口：<= 2.2 米冲刺，2.2~5 米慢退，之外不动作。
 */
export function action(raw, options) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest) || nearest > FLEE_RANGE) return null;
  return nearest <= SPRINT_DIST ? escape(raw, options) : retreat(raw, options);
}
