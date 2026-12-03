/**
 * 「什么才算真正危险到必须停下正在进行的移动」—— 全仓唯一一份判据。
 *
 * ── 第 40 代的账（本文件存在的全部理由）─────────────────────────────
 * 现场：最近十几次打断全是 guard 的 zombie_at_arm / zombie_closing，
 *   而 state.bodyHealth 一直是 100、injuries 为空 —— 一次血都没掉。
 *   打断之后身体站在路上一动不动（被叫醒），下一脚还没迈出去又被同一条理由打断，
 *   一趟 trek 走出零格，僵尸反而越贴越近。
 *
 * 病根不是「判据太松」，而是**打断用的距离线和「真危险」根本不是一回事**：
 *   · guard 的老 pinned 判据是「1.5 米内有真实威胁」；
 *   · zombie_closing 的门槛是「2.5 米内、且最近两帧距离差为负」；
 *   · tactics 的收队线是 4 米，motion 的接管线是 3.5 米。
 * 这四条在「一只僵尸以同样速度吊在 2–4 米外跟着你走」的常态里**恒为真**，
 * 于是每 2~3 秒打断一次移动。而真正的危险（伸手就够到、已经贴到身上、
 * 脚下倒着两只）其实是另一组数字。
 *
 * 本文件只回答一个问题：**现在是不是已经危险到必须停下正在进行的移动。**
 * 四档，任意一档成立才算：
 *   ① 贴到身上：真实威胁 < 0.8 米（OVERLAP_RANGE）；
 *   ② 伸手可及：真实威胁 meleeReachable 为真，且 < 1.2 米（REAL_RANGE）；
 *   ③ 同一侧围拢：1.5 米内（SWARM_RANGE）站着两只及以上（SWARM_MIN）真实威胁；
 *   ④ 脚下有人：倒地 / 趴着的那只（knockedDown / prone）贴到 1.2 米内 ——
 *      倒地的照样能抓脚踝、能被踩；引擎标记 steppedOn 为真则是正在被踩。
 *
 * 其余一律**不是**打断理由，只记账（`tag` / `note` 两个字段就是那一笔账）：
 *   · 2–4 米尾随：targetsPlayer 为真、但 meleeReachable 为假 —— 它在跟着，还够不到；
 *   · 隔墙 / 隔窗：targetsPlayer / meleeReachable / 同屋三个标记全为假 ——
 *     distance 是**直线距离**，墙外那只永远「很近」，这笔债见 lib/threats 文件头；
 *   · 4 米以外的一切。
 *
 * 判据只在这里，反射层一律来取（取不到时写一份**同阈值**的本地副本，
 * 绝不另定一套数字 —— 第 39 代刚为「同一份链抄了两份」付过账）。
 * 纯计算：不读时钟、不写记忆、不下发动作；4Hz 里就是一次 ≤15 项的数组遍历。
 */

/** 判据用到的四个数字。改这里就是改全仓口径，别在别处再写一遍。 */
const OVERLAP_RANGE = 0.8;   // 已经贴到身上
const REAL_RANGE = 1.2;      // 伸手可及（meleeReachable）且这么近
const SWARM_RANGE = 1.5;     // 同一侧围拢的半径
const SWARM_MIN = 2;         // 围拢需要几只站立僵尸
const NOTE_RANGE = 4;        // 2–4 米尾随：只记账，绝不打断

/** 通用列表兜底：lib.asList 可用就用它，不可用就本地取数组。 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib !== "undefined" && lib && typeof lib.asList === "function") {
    const viaLib = lib.asList(value);
    if (Array.isArray(viaLib)) return viaLib;
  }
  return [];
}

/** 只认真正的 number：Number(null) === 0 这笔老债不许再犯。 */
function strictNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 一位小数的展示值；取不到就是 null（绝不写 0 冒充「贴脸」）。 */
function round1(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.round(number * 10) / 10;
}

/**
 * 这只僵尸算不算真实威胁。
 * 唯一口径是 lib.threats.isHostile（追我 / 够得到 / 同屋），
 * 取不到时用同规则的本地副本 —— 判据只有一份，这里不许另立一条。
 */
export function hostileZombie(zombie) {
  if (!zombie) return false;
  const shared = (typeof lib !== "undefined" && lib) ? lib.threats : null;
  if (shared && typeof shared.isHostile === "function") return shared.isHostile(zombie) === true;
  if (zombie.targetsPlayer === true) return true;
  if (zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

/**
 * 有没有僵尸正在踩在身上：引擎在 control.pocket.zombies 里给了 steppedOn 标记。
 * 这是「被倒地踩踏」这件事唯一可读的现场证据，所以单独读一遍（最多几只，够便宜）。
 */
function steppedOnNow(raw) {
  const control = (raw || {}).control || {};
  const pocket = control.pocket || {};
  for (const zombie of listOf(pocket.zombies)) {
    if (zombie && zombie.steppedOn === true) return true;
  }
  return false;
}

/**
 * 一行账：给 reason / 浮字 / 日志用的实话。
 * 例：threat_note(trail=2.4,swarm=1,reach=0,prone=0)
 * 这是「有僵尸、但还不够危险，所以没打断」这件事唯一的出口 —— 静默是允许的，
 * 无声无息不允许。
 */
export function dangerNote(info) {
  const src = info || {};
  const trail = round1(src.nearestHostile);
  const parts = [
    "trail=" + (trail === null ? "none" : trail),
    "swarm=" + (Number.isFinite(Number(src.swarm)) ? Math.round(Number(src.swarm)) : 0),
    "reach=" + (Number.isFinite(Number(src.reachable)) ? Math.round(Number(src.reachable)) : 0),
    "prone=" + (Number.isFinite(Number(src.prone)) ? Math.round(Number(src.prone)) : 0)
  ];
  if (src.steppedOn === true) parts.push("stepped=1");
  return "threat_note(" + parts.join(",") + ")";
}

/**
 * 这一帧到底有多危险。返回：
 *   {
 *     danger        —— 是不是真的危险到必须停下正在进行的移动（唯一的布尔）
 *     tag           —— 哪一档：stepped_on / overlap / reachable / underfoot / swarm /
 *                     trailing / concealed / clear
 *     nearestHostile —— 最近的真实威胁（格，一位小数）；一只都没有是 null
 *     nearestAny    —— 最近的僵尸（含隔墙的直线距离）；只做对照，绝不据此打断
 *     hostiles / standing / swarm / overlap / reachable / prone / steppedOn —— 明细
 *     note          —— dangerNote() 那一行账
 *   }
 *
 * 判据顺序就是优先级：被踩 > 贴到身上 > 伸手可及 > 脚下有人 > 围拢。
 * **隔墙 / 隔窗的一律不参与**：它们连 nearestHostile 都不进 ——
 * 拿直线距离去打断移动，是 lib/threats 文件头记的那笔老债。
 */
export function realDangerOf(raw) {
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);

  let nearestHostile = Infinity;
  let nearestAny = Infinity;
  let hostiles = 0;
  let standing = 0;
  let swarm = 0;
  let overlap = 0;
  let reachable = 0;
  let prone = 0;

  for (const zombie of zombies) {
    if (!zombie) continue;
    const distance = strictNumber(zombie.distance);
    if (distance === null) continue;
    if (distance < nearestAny) nearestAny = distance;

    // 隔墙 / 隔窗的那只只留一个「直线距离」的对照值，不参与任何危险判据。
    if (!hostileZombie(zombie)) continue;

    hostiles += 1;
    if (distance < nearestHostile) nearestHostile = distance;
    if (distance < OVERLAP_RANGE) overlap += 1;
    if (zombie.meleeReachable === true && distance < REAL_RANGE) reachable += 1;

    const down = zombie.knockedDown === true || zombie.prone === true;
    if (down) {
      // 倒地的绝不参加「站立围拢」计数，但贴到伸手可及的距离照样危险。
      if (distance < REAL_RANGE) prone += 1;
      continue;
    }
    standing += 1;
    if (distance <= SWARM_RANGE) swarm += 1;
  }

  const steppedOn = steppedOnNow(raw);
  const danger = steppedOn || overlap > 0 || reachable > 0 || prone > 0 || swarm >= SWARM_MIN;

  let tag = "clear";
  if (steppedOn) tag = "stepped_on";
  else if (overlap > 0) tag = "overlap";
  else if (reachable > 0) tag = "reachable";
  else if (prone > 0) tag = "underfoot";
  else if (swarm >= SWARM_MIN) tag = "swarm";
  else if (hostiles > 0 && nearestHostile <= NOTE_RANGE) tag = "trailing";
  else if (hostiles > 0) tag = "hostile_far";
  else if (nearestAny < NOTE_RANGE) tag = "concealed";

  const nearHostile = Number.isFinite(nearestHostile) ? round1(nearestHostile) : null;
  const nearAny = Number.isFinite(nearestAny) ? round1(nearestAny) : null;

  return {
    danger: danger === true,
    tag: tag,
    nearestHostile: nearHostile,
    nearestAny: nearAny,
    hostiles: hostiles,
    standing: standing,
    swarm: swarm,
    overlap: overlap,
    reachable: reachable,
    prone: prone,
    steppedOn: steppedOn,
    note: dangerNote({
      nearestHostile: nearHostile,
      swarm: swarm,
      reachable: reachable,
      prone: prone,
      steppedOn: steppedOn
    })
  };
}

/**
 * 取不到 realDangerOf（极端加载顺序）时，反射层会退到本文件的这份兜底。
 * 它做的事只有一件：把一个 info 的 danger 字段读出来，缺数据一律 false ——
 * 「不知道」绝不许被当成「危险」（那正是第 40 代要治的病）。
 */
export function isDanger(info) {
  return Boolean(info && info.danger === true);
}

export const CONSTANTS = {
  OVERLAP_RANGE: OVERLAP_RANGE,
  REAL_RANGE: REAL_RANGE,
  SWARM_RANGE: SWARM_RANGE,
  SWARM_MIN: SWARM_MIN,
  NOTE_RANGE: NOTE_RANGE
};
