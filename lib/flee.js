/**
 * lib/flee.js —— 撤离方向与撤离动作的唯一口径
 * （第 52 代：逃生节奏交给耐力闸门；第 61 代：空手脱离单独一条通路；
 *   第 65 代：空手脱离的方向选择不再有确定性偏差）。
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
 * 第 49 代修的账：拉黑清单从来没被读过 ────────────────────────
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
 *
 * ── 第 52 代要修的账：耐力见底还在空烧冲刺 ────────────────────────
 * 现场：guard 一帧接一帧下发 run:true 的 nav_head，身体一步没拉开，
 * 仅剩的那点耐力被烧光，随后 march 连第 0 步都走不动（连续两次被打断）。
 * 冲刺本来是「烧耐力换距离」的动作；耐力见底时它换不回距离，只能把人钉在原地，
 * 还顺手把上层技能的长路线顶掉。
 *
 * 判据不在这里，也不许另造一套：lib/stamina 早就是全仓唯一一份耐力闸门
 * （MIN_ENDURANCE = 0.15 分 + 至少 8 秒休息窗口），march / tactics / motion 都在用它。
 * 本文件只做两件事：
 *   ① **escapePace(raw)** —— 把「这一脚该冲还是该走」摊成一个纯函数，
 *      结论直接问 lib.stamina（isExhausted / canWalk）。见底 → run:false，
 *      并带上 LOW_ENDURANCE_TAG（low_endurance_walk），
 *      好让 reflex/guard 把它写进动作原因，黑盒从 reason 里就能核对。
 *   ② **escape()** —— 冲刺分支照 pace 落 run / dist：见底时用与 retreat 同等口径的
 *      静默步行（WALK_TILES 格、run:false、allowHop / allowWindow 照旧）。
 *      其余阈值（SPRINT_DIST / FLEE_RANGE / 候选打分 / 拉黑判据）一个字都没改。
 *
 * 口径归一（唯一的防御性处理）：lib/stamina 的阈值是 0..1 的分数
 * （它自己的历史账本是 endurance 0.17 → 0，掉到 0 的那种）。万一哪一代的桥把
 * endurance 报成百分制（读数 > 1），这里先折成 0..1 再交给 lib/stamina 判 ——
 * **不**在本文件另写一个「15%」的副本，判据永远只有 stamina 那一份。
 * 读不到耐力（enduranceOf 返回 null）时按「能冲」处理：缺数据不许把人钉成慢走。
 *
 * ── 第 61 代：空手脱离（unarmedExit）—— 这是本代修结构性失败的那一条 ─────
 *
 * 现场铁证（第 59 代，一整代死于同一件事）：
 *   木锤 condition 0/8（报废）之后仍被当武器，guard 连续下发 peel，
 *   实测 15 次挥砍 / 24 次命中 / **零伤害**；耐久从 8/8 掉到 0/8 用了约一小时，
 *   期间人被尸群推着**漂了 100 多米**，耐力从 1.0 烧到 0.3，目标一直在身后。
 *
 * 结论只有一句：**空手推打是最差的选项**——
 *   · 它不产生任何杀伤（minDamage 不够 = 打到也掉不了血）；
 *   · 它消耗耐力（peel 要把身体顶出去，冲刺更是烧命）；
 *   · 它制造噪音（推搡 + 脚步把整条街叫过来）；
 *   · 换来的东西只是 7~20 米距离，**30 秒后必然重连**（僵尸走路就回来了）。
 * 空手时唯一有效的动作是**把距离拉到它看不见的地方**：挑一扇
 * 「一只僵尸都没有（zombies === 0）而且至少 10 格开阔」的扇区，一次走 16~20 格，
 * 绕角 / 进屋关门切视线 —— 这三件才是真的脱离。
 *
 * 所以判据在这里单独一份（guard 与 tactics 都只调它，不许各写一套）：
 *   · **UNARMED_CLEAR_MIN = 10**：这一扇净空低于 10 格就不算「走完它看不见我」；
 *   · **UNARMED_TILES = 16~20**：一脚的位移区间，按扇区净空取上限；
 *   · **UNARMED_SPRINT_ENDURANCE = 0.35**：只有耐力在这条线以上才许跑
 *     （规矩来自 knowledge/long_haul.md 的本代实测：endurance <= 0.35 立刻改走，
 *      连跑最多两段）。它比 lib/stamina 的 0.15 硬闸更严，因为空手脱离的目标是
 *      **安静地走远**，不是把耐力烧光 —— 烧光了下一段连走都走不动。
 *     读不到耐力时落 run:false（步行比普通僵尸快、几乎无声，缺数据时走是便宜的那一侧）。
 *
 * 「手里有没有可用武器」的判据**不在这里**：那是 lib/weapon.js 的 canKillHeld(raw)
 * （minDamage >= 0.9 且耐久没报废），调用方自己问完再来取动作。
 * 本文件只回答「空手时这一脚该怎么走」。
 *
 * ── ★★ 第 65 代：空手撤离的**方向选择有确定性偏差**（本代修的）──────────
 *
 * 现场证据（本代实测，逐帧账）：
 *   · x 从 2191 **单调**增长到 2964（773 格），y 全程只从 5681 挪到 5702（21 格）——
 *     人不是在撤离，是**朝正东匀速漂**；
 *   · 目标超市在 x = 2044，也就是**正西**：这一代所有撤离买回来的距离，
 *     全部买在了背对目标的方向上；
 *   · 僵尸全程在身后 8~15 米跟着，bodyHealth 100%、一次都没咬到人 ——
 *     也就是说「距离」这件事本来就够用，漂的只是方向。
 *
 * 病根是一行判据：`if (best === null || clear > best.clear) best = {dir, clear}`
 * 用的是**严格大于**，于是净空相同时**先到者永胜**。而 raw.sectors 的数组顺序
 * 固定是 N/NE/E/SE/S/SW/W/NW —— E 常年 clearDist = 20，只要 E 也是 20 格、
 * 0 只僵尸，它就在每一帧都被选中。身体拿到的是同一条 nav_head dir=E，
 * 一个永远不会被推翻的答案，所以人朝正东无限漂。
 *
 * 取舍（写死，别再讨论）：**撤离是「花时间买距离」，而世界里的时间不免费。**
 * 买在背对目标的方向上，等于把这一代最稀缺的资源（时间）换成负资产：
 * 距离拉开了、目标更远了、僵尸还在身后十米。所以平手时绝不许再由数组顺序决出。
 *
 * 落地（三条，书写顺序就是判定顺序）：
 *   ① **安全底线**：候选方向与「背离最近僵尸」的夹角 > UNARMED_VETO_ANGLE(90°)
 *      一律不许选，**哪怕它净空最大** —— 不许朝僵尸走。
 *      背离向量只由 lib.awayFrom（全仓唯一实现）算，输入是
 *      UNARMED_VETO_RANGE(25 米) 内、真的带坐标的僵尸；
 *      附近一只都没有 / 向量彼此抵消（awayFrom 回空）时这一条**不生效**
 *      —— 缺数据不许凭空否决一条活路。
 *   ② **平手用对称的次要判据**：与偏置方向夹角小的胜。偏置方向的取用顺序写死：
 *      options.goalX / goalY（由 reflex/guard 从 memo.goalX / memo.goalY 读出来传）
 *      → 取不到就退回「背离最近僵尸」的方向 → 再取不到才轮到数组顺序。
 *      夹角相同也仍按数组顺序（这时两边确实没有可分辨的优劣）。
 *   ③ 两条硬门槛一个字符都没动：`zombies === 0`、`clearDist >= UNARMED_CLEAR_MIN(10)`。
 *
 * 角度工具**一份都不在本文件里新写**：方位 → 单位向量用 lib/geo 的 unitVector，
 * 退化一层用它的 compassIndex，朝目标方位用它的 bearingBetween，
 * 「背离僵尸」用 lib/awayFrom（就在 lib/geo 里）；扁平名优先
 * （lib.unitVector / lib.bearingBetween …，见 knowledge/lib_namespace.md）。
 * 取不到这些工具时夹角按「不知道」处理：不参与偏置、也不否决方向 ——
 * 缺一个几何工具不许让人站着不动，更不许报错。
 */

const DIR_TEXT = { N: "北", NE: "东北", E: "东", SE: "东南", S: "南", SW: "西南", W: "西", NW: "西北" };

/**
 * 8 向的分量：屏幕坐标 y 向南增大，所以 N 是 y-1。
 * 只用来**校验方位是否合法**（sectors 里给的 dir 认不认识）；
 * 换算夹角一律走 lib/geo，本文件不在这张表上再做一套三角。
 */
const DIR_VEC = {
  N: { x: 0, y: -1 }, NE: { x: 1, y: -1 }, E: { x: 1, y: 0 }, SE: { x: 1, y: 1 },
  S: { x: 0, y: 1 }, SW: { x: -1, y: 1 }, W: { x: -1, y: 0 }, NW: { x: -1, y: -1 },
};

/** 冲刺线：进了这条线就别再考虑「慢慢退」——此时已经在被咬的距离上。 */
const SPRINT_DIST = 2.2;
/** 冲刺跑多远：一口气拉到 12 格，别停在半路又被贴上。 */
const SPRINT_TILES = 12;
/** 慢退跑多远（静默步行）。耐力见底时冲刺档也降到这里，不另设数字。 */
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
/**
 * 第 52 代：因耐力见底而降成步行的标记。
 * 它只出现在动作原因里（guard 负责拼），供黑盒与观众核账。
 */
const LOW_ENDURANCE_TAG = "low_endurance_walk";

/* ── 第 65 代：空手脱离的偏置与安全底线（唯一一份，见文件头那一节）──── */

/**
 * 「不许朝僵尸走」的夹角红线（度）：候选方向与背离僵尸向量的夹角**大于**它就不许选。
 * 90° = 半圈的一半，正是「往僵尸那一侧走」与「横向 / 反向走」的分界。
 * 判据用严格大于：恰好 90°（纯横向）允许 —— 横向是绕行，不是迎上去。
 */
export const UNARMED_VETO_ANGLE = 90;

/**
 * 「背离僵尸」只看这么远的僵尸（米）：再远的直线方向对「这一脚往哪走」没有意义，
 * 拿它去否决方向只会把可走的方向全部砍光。25 米大约是两个街区的量级。
 */
export const UNARMED_VETO_RANGE = 25;

/* ── 第 61 代：空手脱离的三个数字（唯一一份，见文件头那一节）────────── */

/**
 * 空手脱离的扇区门槛（格）：这一扇必须**一只僵尸都没有、而且至少 10 格开阔**。
 * 0 只僵尸是硬条件 —— 朝有僵尸的那一边「挤过去」不叫脱离；
 * 10 格是「走完这一脚之后它已经看不见我」的最短尺度。
 */
export const UNARMED_CLEAR_MIN = 10;

/** 空手脱离一脚走多少格：16~20，按扇区净空取上限。 */
export const UNARMED_TILES = { MIN: 16, MAX: 20 };

/**
 * 空手脱离时允许冲刺的耐力线 —— 来自 knowledge/long_haul.md 的本代实测规矩
 * （endurance <= 0.35 立刻改走）。比 lib/stamina 的 0.15 硬闸更严：
 * 空手脱离要的是「安静地走远」，不是把耐力烧光。
 */
export const UNARMED_SPRINT_ENDURANCE = 0.35;

/** 空手脱离因耐力不够而降成步行的标记（与 LOW_ENDURANCE_TAG 分开，黑盒要能分辨）。 */
const UNARMED_WALK_TAG = "unarmed_low_endurance_walk";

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

/* ── 耐力闸门（第 52 代）：判据只有一个家，就在 lib/stamina ────────── */

/**
 * 取 lib/stamina 的判据函数。
 *
 * lib 是扁平命名空间（全仓教训：`lib.doors.xxx` 这种嵌套取用常常拿到 undefined），
 * 所以先取扁平名，万一哪天换成命名空间形状再退一步取 lib.stamina 上的同名函数；
 * 两处都没有就返回 null，调用方按「能冲」处理 —— 缺数据不许把人钉成慢走。
 * 每帧只解析一次，不放进循环。
 */
function staminaApi() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (!ns) return null;
  const nested = ns.stamina && typeof ns.stamina === "object" ? ns.stamina : null;
  const pick = (name) => {
    if (typeof ns[name] === "function") return ns[name];
    if (nested && typeof nested[name] === "function") return nested[name];
    return null;
  };
  const enduranceOf = pick("enduranceOf");
  const isExhausted = pick("isExhausted");
  const canWalk = pick("canWalk");
  if (enduranceOf === null && isExhausted === null && canWalk === null) return null;
  return { enduranceOf: enduranceOf, isExhausted: isExhausted, canWalk: canWalk };
}

/**
 * 把 endurance 折成 lib/stamina 认的 0..1 分数口径。
 * 读数 > 1 说明这一代的桥报的是百分制 → 除以 100 再交回去判；
 * 其余（含拿不到）原样返回，**不复制、不多开开销**（4Hz 两次字段读取）。
 */
function fractionRaw(raw, value) {
  if (!Number.isFinite(value) || value <= 1) return raw;
  const state = Object.assign({}, (raw || {}).state || {}, { endurance: value / 100 });
  return Object.assign({}, raw || {}, { state: state });
}

/**
 * 这一脚该冲刺还是该步行 —— 第 52 代的唯一入口。
 *
 * 返回 { run, tag, endurance }：
 *   · run === true  —— lib/stamina 认为迈得动（没见底、也不在休息窗口里）；
 *   · run === false —— 判据成立（isExhausted，或 canWalk 说「不许走」），
 *                      tag = LOW_ENDURANCE_TAG，调用方把它拼进动作原因；
 *   · endurance     —— 顺手交回折算后的读数（0..1），方便黑盒对账，不参与判断。
 * 阈值一个字都不在本文件里：全都取自 lib/stamina 的 MIN_ENDURANCE / 休息窗口。
 */
export function escapePace(raw) {
  const stamina = staminaApi();
  if (stamina === null) return { run: true, tag: "", endurance: null };

  let value = null;
  if (stamina.enduranceOf !== null) {
    const read = Number(stamina.enduranceOf(raw));
    value = Number.isFinite(read) ? read : null;
  }
  const scaled = value === null ? raw : fractionRaw(raw, value);
  if (scaled !== raw) value = value / 100;

  let tired = false;
  if (stamina.isExhausted !== null && stamina.isExhausted(scaled) === true) tired = true;
  // canWalk 额外覆盖了 stamina 的休息窗口（见底后那 8 秒）——同样是「跑不动」。
  if (!tired && stamina.canWalk !== null && stamina.canWalk(scaled) !== true) tired = true;

  if (!tired) return { run: true, tag: "", endurance: value };
  return { run: false, tag: LOW_ENDURANCE_TAG, endurance: value };
}

/**
 * 贴脸脱离：默认 run:true，一口气 12 格。只在 <= 2.2 米时用。
 *
 * 第 52 代：run / dist 交给 escapePace。耐力见底时这一脚改成静默步行
 * （WALK_TILES 格、run:false，与 retreat 同一口径）—— 冲刺在那种身体状态下
 * 换不回距离，只会把最后一点耐力烧光，然后连上层技能的路线都启动不了。
 * 其余参数（allowHop / allowWindow / 关掉 threatGuard 与 bleedGuard）一个字没动。
 *
 * options 仍然只有 { banned }（见 escapeRanked），pace 与它互不影响：
 * 换路机制、航向锁存在 reflex/guard，本函数只管「这一脚怎么动」。
 */
export function escape(raw, options) {
  const pace = escapePace(raw);
  return {
    name: "nav_head",
    params: {
      dir: escapeDir(raw, options),
      dist: pace.run ? SPRINT_TILES : WALK_TILES,
      run: pace.run,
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
 * 兼容旧调用点的统一入口：<= 2.2 米冲刺（耐力见底时降成步行，见 escape），
 * 2.2~5 米静默步行，之外不动作。
 */
export function action(raw, options) {
  const nearest = nearestOf(raw);
  if (!Number.isFinite(nearest) || nearest > FLEE_RANGE) return null;
  return nearest <= SPRINT_DIST ? escape(raw, options) : retreat(raw, options);
}

/* ══ 第 61 代：空手脱离（唯一一份判据，guard 与 tactics 都只调这里）══════ */

/** 耐力读数折成 0..1；读不到返回 null（缺数据不等于没体力）。 */
function enduranceFraction(raw) {
  const stamina = staminaApi();
  let value = null;
  if (stamina !== null && stamina.enduranceOf !== null) {
    const read = Number(stamina.enduranceOf(raw));
    if (Number.isFinite(read)) value = read;
  }
  if (value === null) {
    const read = Number(((raw || {}).state || {}).endurance);
    if (Number.isFinite(read)) value = read;
  }
  if (value === null) return null;
  return value > 1 ? value / 100 : value;
}

/**
 * 空手脱离这一脚该冲还是该走。
 *
 * 只有 endurance **严格大于** UNARMED_SPRINT_ENDURANCE(0.35) 才许跑；
 * 读不到耐力时落 run:false（步行比普通僵尸快、几乎无声，缺数据时走是便宜的那一侧）。
 * 返回 { run, tag, endurance }，tag 只给动作原因用（黑盒从这里就能分辨是哪条闸门）。
 */
export function unarmedPace(raw) {
  const value = enduranceFraction(raw);
  if (value === null) return { run: false, tag: UNARMED_WALK_TAG, endurance: null };
  if (value > UNARMED_SPRINT_ENDURANCE) return { run: true, tag: "", endurance: value };
  return { run: false, tag: UNARMED_WALK_TAG, endurance: value };
}

/* ── 第 65 代：几何工具的唯一来源（lib/geo 与 lib/awayFrom，扁平名优先）── */

/**
 * 取本代要用的几个纯几何函数。
 *
 * lib 是**扁平命名空间**（`lib/unitVector` 而不是 `lib.geo.unitVector`），
 * 所以先取扁平名，取不到再退一步取 lib.geo 上的同名函数；两处都没有就是 null。
 * 每帧只解析一次，不放进扇区循环里反复探测。
 */
function geoApi() {
  const ns = typeof lib !== "undefined" && lib ? lib : null;
  if (ns === null) return null;
  const nested = ns.geo && typeof ns.geo === "object" ? ns.geo : null;
  const pick = (name) => {
    if (typeof ns[name] === "function") return ns[name];
    if (nested !== null && typeof nested[name] === "function") return nested[name];
    return null;
  };
  const unitVector = pick("unitVector");
  const compassIndex = pick("compassIndex");
  const bearingBetween = pick("bearingBetween");
  const awayFrom = pick("awayFrom");
  if (unitVector === null && compassIndex === null && bearingBetween === null && awayFrom === null) {
    return null;
  }
  return {
    unitVector: unitVector,
    compassIndex: compassIndex,
    bearingBetween: bearingBetween,
    awayFrom: awayFrom,
  };
}

/**
 * 两个方位之间的夹角（度，0~180）。
 *
 * ── 为什么这十行不自己写三角 ─────────────────────────────────
 * 「方位 ↔ 向量 ↔ 角度」的换算全仓只有一份，住在 lib/geo（它也定义了 N 是 y-1、
 * 正东是 atan2 的 0 度）。本文件若再写一份，两处对「哪边是北」的假设只要差一点，
 * 空手撤离就会朝一个夹角的补角方向走 —— 那是比原来的漂移更贵的 bug。
 *   一、unitVector(dir) 拿单位向量，点积 → acos，这是首选（8 向都是 45° 的整数倍）；
 *   二、退化一层：compassIndex 之间的距离 × 45°（同一套 COMPASS 顺序）；
 *   三、两处都取不到 → 返回 NaN =「不知道夹角」。
 * 调用方必须把 NaN 读成「没意见」：不参与平手偏置，也**不**否决一条方向。
 */
function angleBetween(geo, dirA, dirB) {
  if (!dirA || !dirB) return NaN;
  if (dirA === dirB) return 0;

  if (geo !== null && geo.unitVector !== null) {
    const first = geo.unitVector(dirA);
    const second = geo.unitVector(dirB);
    const lenA = Math.hypot(Number(first.x) || 0, Number(first.y) || 0);
    const lenB = Math.hypot(Number(second.x) || 0, Number(second.y) || 0);
    if (lenA > 0 && lenB > 0) {
      const dot = ((Number(first.x) || 0) * (Number(second.x) || 0)
        + (Number(first.y) || 0) * (Number(second.y) || 0)) / (lenA * lenB);
      const clamped = dot > 1 ? 1 : dot < -1 ? -1 : dot;
      return Math.acos(clamped) * (180 / Math.PI);
    }
  }

  if (geo !== null && geo.compassIndex !== null) {
    const first = Number(geo.compassIndex(dirA));
    const second = Number(geo.compassIndex(dirB));
    if (Number.isFinite(first) && Number.isFinite(second)) {
      const steps = Math.abs(first - second) % 8;
      return Math.min(steps, 8 - steps) * 45;
    }
  }

  return NaN;
}

/** 脚下这一格；读不到返回 null（没有原点就没法谈「朝哪个方向」）。 */
function originOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

/**
 * 这一带**带坐标**的僵尸（不看是否 hostile、不看是否看得见我）。
 *
 * 只取 UNARMED_VETO_RANGE(25 米) 以内：再远的直线方向对「这一脚往哪走」没有意义，
 * 拿它去否决方向只会把可走的方向全部砍光。缺坐标的点一个都不进 —— 猜出来的坐标
 * 会把背离向量拐到墙上去。一只都没有就返回空数组（= 本代的两条新判据都不生效）。
 */
function nearbyZombies(raw) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const out = [];
  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance > UNARMED_VETO_RANGE) continue;
    const x = Number(zombie.x);
    const y = Number(zombie.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push({ x: x, y: y });
  }
  return out;
}

/**
 * 「背离最近这一群僵尸」的方位（罗盘字母）；算不出来返回空串。
 *
 * 唯一实现在 **lib.awayFrom**（它把每只僵尸的背离单位向量加起来再取方位，
 * 抵消得干干净净时回 fallback）。这里传 fallback = "" 正是为了让「僵尸把我围成一圈」
 * 这种情况显式地变成「没有偏置」，而不是随便挑一个方向当真。
 */
export function awayDirOf(raw) {
  const origin = originOf(raw);
  if (origin === null) return "";
  const points = nearbyZombies(raw);
  if (points.length === 0) return "";
  const geo = geoApi();
  if (geo === null || geo.awayFrom === null) return "";
  let dir = "";
  try {
    dir = String(geo.awayFrom(origin, points, "") || "");
  } catch (error) {
    return "";
  }
  const upper = dir.toUpperCase();
  return DIR_VEC[upper] ? upper : "";
}

/**
 * 「朝目标」的方位（罗盘字母）；没给目标或算不出来返回空串。
 *
 * 目标坐标只从 options.goalX / options.goalY 来 —— 由 reflex/guard 从
 * memo.goalX / memo.goalY 读出来传（上层技能知道这一代要去哪）。
 * 方位换算走 lib/bearingBetween，本文件不另写一份罗盘角度。
 */
export function goalDirOf(raw, options) {
  const opts = options || {};
  const goalX = Number(opts.goalX);
  const goalY = Number(opts.goalY);
  if (!Number.isFinite(goalX) || !Number.isFinite(goalY)) return "";
  const origin = originOf(raw);
  if (origin === null) return "";
  const geo = geoApi();
  if (geo === null || geo.bearingBetween === null) return "";
  let dir = "";
  try {
    dir = String(geo.bearingBetween(origin, { x: goalX, y: goalY }) || "");
  } catch (error) {
    return "";
  }
  const upper = dir.toUpperCase();
  return DIR_VEC[upper] ? upper : "";
}

/**
 * 挑一扇「真的能走远」的扇区：**zombies 明确为 0**，而且 **clearDist >= 10**。
 *
 * 两条硬门槛与第 61 代一字不差：字段缺失一律跳过（「不知道」不等于「没人」）——
 * 空手时朝一扇其实是尸群的方位走 16 格是自杀，而多绕一扇的代价只是几步路。
 *
 * ── 第 65 代：选法（现场证据见文件头那一节）──────────────────────
 *   ① **安全底线**：与「背离最近僵尸」夹角 > UNARMED_VETO_ANGLE(90°) 的方向
 *      直接跳过，哪怕它净空最大 —— 不许朝僵尸走；
 *   ② 净空最大的先（走得最远的那一条）；
 *   ③ 净空**相同时不再由数组顺序决出**：与偏置方向夹角小的胜。
 *      偏置 = 朝目标方位（options.goalX/goalY）→ 取不到就退回背离僵尸的方向
 *      → 再取不到才回到数组顺序。夹角一样也按数组顺序（这时确实无优劣）。
 *
 * 一条都不合格（或全被安全底线否决）返回 null —— 调用方那时**必须**停下来
 * 重新评估，不许退回「朝有僵尸的那一边推一把」这种赔本动作。
 *
 * options: { goalX, goalY }（都可选；缺了只少一层偏置，绝不影响返回动作）。
 * 返回值：{ dir, clear, biasSource, biasAngle, awayAngle }，多出来的三个字段只给对账用。
 */
export function unarmedSector(raw, options) {
  const sectors = sectorsOf(raw);
  const geo = geoApi();
  const awayDir = awayDirOf(raw);
  const goalDir = goalDirOf(raw, options);
  const biasDir = goalDir !== "" ? goalDir : awayDir;
  const biasSource = goalDir !== "" ? "goal" : (awayDir !== "" ? "away" : "none");

  let best = null;
  for (const sector of sectors) {
    if (!sector) continue;
    const dir = String(sector.dir || "").toUpperCase();
    if (!DIR_VEC[dir]) continue;

    /* ── 两条硬门槛：第 61 代原文，一个字符都没动 ─────────────── */
    const crowd = Number(sector.zombies);
    if (!Number.isFinite(crowd) || crowd !== 0) continue;
    const clear = Number(sector.clearDist);
    if (!Number.isFinite(clear) || clear < UNARMED_CLEAR_MIN) continue;

    /* ── ① 安全底线：不许朝僵尸走（夹角 > 90° 一票否决）───────── */
    const awayAngle = angleBetween(geo, dir, awayDir);
    if (Number.isFinite(awayAngle) && awayAngle > UNARMED_VETO_ANGLE) continue;

    /* ── ②③ 净空优先，平手时才看偏置夹角 ─────────────────────── */
    const biasAngle = angleBetween(geo, dir, biasDir);
    if (best === null) {
      best = { dir: dir, clear: clear, biasSource: biasSource, biasAngle: biasAngle, awayAngle: awayAngle };
      continue;
    }
    if (clear > best.clear) {
      best = { dir: dir, clear: clear, biasSource: biasSource, biasAngle: biasAngle, awayAngle: awayAngle };
      continue;
    }
    if (clear === best.clear) {
      // 只有「这一条更靠偏置方向」时替换；夹角一样（含都取不到）→ 先到者胜，
      // 这时数组顺序只是最后一层兜底，不再是结论的唯一来源。
      if (Number.isFinite(biasAngle)) {
        if (!Number.isFinite(best.biasAngle) || biasAngle < best.biasAngle) {
          best = { dir: dir, clear: clear, biasSource: biasSource, biasAngle: biasAngle, awayAngle: awayAngle };
        }
      }
    }
  }
  return best;
}

/** 16~20 格之间取一档，按扇区净空。 */
function tilesFor(clear) {
  const open = Number.isFinite(clear) ? clear : UNARMED_TILES.MIN;
  if (open >= UNARMED_TILES.MAX) return UNARMED_TILES.MAX;
  if (open <= UNARMED_TILES.MIN) return UNARMED_TILES.MIN;
  return Math.round(open);
}

/**
 * ★★ 空手时**唯一**允许的位移动作：朝一扇没有僵尸、至少 10 格开阔的方位，
 * 一次走 16~20 格（耐力 > 0.35 才跑）。没有合格扇区时返回 null。
 *
 * 为什么不是 peel / 推打（第 59 代一整代的死因，见文件头）：
 * 空手推打零杀伤、烧耐力、造噪音，换来的 7~20 米 30 秒后必然重连；
 * 真正有效的只有「走到它看不见的地方」——绕角、进屋、拉窗帘。
 *
 * 参数口径与 escape / retreat 完全一致（allowHop / allowWindow、
 * 关掉 threatGuard / bleedGuard），免得被两道护栏钉在原地。
 *
 * 第 65 代：options 原样传给 unarmedSector（{ goalX, goalY } 可选）。
 * 动作对象上多一个 pick 字段（选了哪一扇、靠哪一层偏置、夹角多少），
 * 只给黑盒对账用 —— 真正下发的是 params，nav_head 只认它。
 */
export function unarmedExit(raw, options) {
  const sector = unarmedSector(raw, options);
  if (sector === null) return null;
  const pace = unarmedPace(raw);
  return {
    name: "nav_head",
    params: {
      dir: sector.dir,
      dist: tilesFor(sector.clear),
      run: pace.run === true,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
    },
    pick: {
      dir: sector.dir,
      clear: sector.clear,
      bias: sector.biasSource,
      biasAngle: sector.biasAngle,
      awayAngle: sector.awayAngle,
    },
  };
}

export const CONSTANTS = {
  SPRINT_DIST: SPRINT_DIST,
  SPRINT_TILES: SPRINT_TILES,
  WALK_TILES: WALK_TILES,
  FLEE_RANGE: FLEE_RANGE,
  SECTOR_BLOCKED_NEAR: SECTOR_BLOCKED_NEAR,
  LOW_ENDURANCE_TAG: LOW_ENDURANCE_TAG,
  /** 第 61 代：空手脱离的三个数字（与 UNARMED_* 导出同源）。 */
  UNARMED_CLEAR_MIN: UNARMED_CLEAR_MIN,
  UNARMED_TILES: UNARMED_TILES,
  UNARMED_SPRINT_ENDURANCE: UNARMED_SPRINT_ENDURANCE,
  UNARMED_WALK_TAG: UNARMED_WALK_TAG,
  /**
   * ★★ 第 65 代：平手偏置与安全底线。
   * 黑盒对账：unarmedExit 动作上的 pick.bias 说明这一脚靠哪一层偏置选中
   * （goal = 朝目标 / away = 背离僵尸 / none = 只能按数组顺序）；
   * pick.awayAngle > UNARMED_VETO_ANGLE 的方向根本不会出现在候选里。
   */
  UNARMED_VETO_ANGLE: UNARMED_VETO_ANGLE,
  UNARMED_VETO_RANGE: UNARMED_VETO_RANGE
};
