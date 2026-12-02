/**
 * 「谁真的能碰到我」——全仓唯一一份判据。
 *
 * 事故：raw 里的 distance 是**直线距离**，墙外、窗外、隔壁房间的僵尸也会被算到身上。
 * 现场抓到的样本：distance 0.89~1.67，而同一个对象同时是
 *   sameBuilding=false、sameRoom=false、meleeReachable=false、visible=false、targetsPlayer=false。
 * guard 只看 distance < 1.2 就 interrupt，motion 只看 distance < 3.5 就撤退，
 * 于是人没有一个僵尸也每帧被"看不见的威胁"推着走（卧室 → 走廊 → 储藏间 → 浴室），
 * 正在跑的长动作被连续打断。
 *
 * 规则（三者取或，缺一不可）：
 *   1) meleeReachable === true —— 伸手就够得到。
 *   2) sameBuilding === true 且 sameRoom === true —— 同一间房里，躲不掉。
 *   3) targetsPlayer === true —— 它已经锁定我了，墙不墙的先按威胁算。
 * 其余一律是隔墙/隔窗的直线距离，只做提示，不抢身体。
 */

/** 贴脸半径：同一空间里小于这个距离就必须跑。 */
const MELEE_RANGE = 1.2;

function distanceOf(zombie) {
  const distance = Number(zombie && zombie.distance);
  return Number.isFinite(distance) ? distance : Infinity;
}

function listOf(zombies) {
  return Array.isArray(zombies) ? zombies : [];
}

/** 这只僵尸算不算真实威胁。 */
export function isHostile(zombie) {
  if (!zombie) return false;
  if (zombie.targetsPlayer === true) return true;
  if (zombie.meleeReachable === true) return true;
  return zombie.sameBuilding === true && zombie.sameRoom === true;
}

export function hostileOf(zombies) {
  return listOf(zombies).filter(isHostile);
}

/** 隔墙/隔窗的那些，只用来给提示。 */
export function blockedOf(zombies) {
  return listOf(zombies).filter((zombie) => !isHostile(zombie));
}

/** 真实威胁里最近的一只。没有威胁时 distance = Infinity、zombie = null。 */
export function realNearest(zombies) {
  let zombie = null;
  let distance = Infinity;
  for (const candidate of hostileOf(zombies)) {
    const value = distanceOf(candidate);
    if (value < distance) {
      zombie = candidate;
      distance = value;
    }
  }
  return { zombie: zombie, distance: distance };
}

/** 隔墙僵尸里最近的那只的直线距离；一只都没有时返回 Infinity。 */
export function blockedNearest(zombies) {
  let distance = Infinity;
  for (const zombie of blockedOf(zombies)) {
    const value = distanceOf(zombie);
    if (value < distance) distance = value;
  }
  return distance;
}

/** 有没有僵尸真的贴着身子（够得到，或者同一空间里 1.2 格内）。 */
export function touching(zombies) {
  for (const zombie of hostileOf(zombies)) {
    if (zombie.meleeReachable === true) return true;
    if (distanceOf(zombie) < MELEE_RANGE) return true;
  }
  return false;
}

/**
 * 撤离方位：只躲真实威胁，隔墙的不参与计算（否则会被墙外僵尸往墙里推）。
 * 一只真实威胁都没有时返回 null——没有威胁就不该有撤退动作。
 */
export function retreatDirection(origin, zombies, fallback) {
  const hostile = hostileOf(zombies);
  if (hostile.length === 0) return null;
  const point = {
    x: Number(origin && origin.x) || 0,
    y: Number(origin && origin.y) || 0
  };
  return lib.awayFrom(point, hostile, fallback || "N");
}
