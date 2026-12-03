/**
 * Coroutine skill: march to a far target in short segments.
 *
 * ── 为什么需要它 ────────────────────────────────────────────────
 * 现场：角色在城外约 60 格处要回城区，耐力只剩 0.15，只能慢走。
 * 一次 nav_goto 报一个 60 格外的远点，桥几乎必然回 nav_failed ——
 * 不是路不存在，而是「落点那一格」被墙或矮栏吃掉（sectors 里 NE/E/SE 的
 * clearDist 只有 4、blockedBy=low_fence），导航算不出终点格就把整趟否掉。
 * 而 nav_head 只给方位、不挑落点，同一段路一直能走。
 *
 * ── 第 14 代：首选从 nav_goto 换成 nav_head ─────────────────────
 * 同一代同一现场连续实测，nav_goto 在这台桥上**经常直接走不动**：
 *   一、三只僵尸 targetsPlayer 追到 5.9 米，nav_goto 连发三次全 nav_failed
 *      （control.navGuard threat=true / bleed=true / interrupts=141），一步没动；
 *      换 nav_head{dir:'N', dist:18, run:true} 立刻生效，从 2171,6068 跑到 2186,6017。
 *   二、僵尸全脱锁到 52 米外、附近零威胁时，nav_goto 到 2185,6010 依然 nav_failed，
 *      同一现场 nav_head 每次成功。
 *   三、threatGuard:false / bleedGuard:false 都传过，不是护栏参数问题。
 *   四、本技能自己的报告也印证：34 段里落点段（nav_goto）失败 3 段、方位段（nav_head）全成功。
 * 第 3、4、6 代都死在「反复下发走不动的移动令」上，所以顺序反过来：
 *   **每段首选 nav_head{dir, dist: 8~12, run}；nav_goto 只在 nav_head 连续失败时兜底试一次。**
 * 这段逻辑不再写在本技能里，统一放在 lib/travel.advance（远行只该有那一份实现）：
 *   方位按「我 → 目标」算 8 向罗盘，步长按耐力在 8~12 之间收放，
 *   每段回读坐标确认真位移，量不到就当这一段没走成，绝不在同一个点上原地重试。
 *
 * ── 第 15 代：取不到 lib 的那一脚（本次改的）──────────────────
 * 上一版开头写的是 `const travel = lib.travel;` —— 但 **lib 是扁平命名空间**：
 * lib/travel.js 的导出（advance / positionOf / dangerOf / pickLandmark…）摊在 lib 本身上，
 * lib.travel 永远是 undefined。于是每一趟都在第一行就 ctx.done("长途移动模块没就位")，
 * 一段 nav_head 都没发出去，人站在 (2186,6017) 一步不动 —— 这是死路，不是保护。
 * 现在改成按名字扁平取：lib.advance / lib.positionOf / lib.distanceBetween / lib.dangerOf，
 * 并保留 `lib.travel && lib.travel.advance` 的兜底（万一哪天真的按聚簇导出），
 * 再不行才用本文件里的最小本地实现（人在哪、多远、威胁多近）—— 绝不再因为取不到函数就罢工。
 *
 * ── 三条踩过的坑，写在这里免得再踩 ─────────────────────────────
 * 一、位移一律回读确认，不信「桥说 ok」。桥可能只回执「意图被接受」，
 *    所以量到没挪动时先让几帧（lib.waitUntil 只打浮字、不碰身体），再量一次。
 *    只有回读到的位移才算数。
 * 二、判失败用 lib.flee 的口径：认 fail/block/unreach/stuck/no_path/timeout/interrupt，
 *    见到 arriv/reach/ok/done 一律当成功。nav_arrived 里也含 "nav"，
 *    老代码拿它当撞墙，这个坑 lib/flee 里已经记过一笔，这里不再重犯。
 * 三、威胁距离用 dangerOf（真实威胁：追我 / 够得到 / 同屋），
 *    再补一条「看得见且很近」—— 直线距离隔着墙就把人叫停，是 lib/threats
 *    修过的老坑；visible 是引擎的视线，不是几何距离。
 */

export const SKILL_META = {
  name: "march",
  description:
    "Walk to a far target tile in short 8-12 tile hops, leading with a bearing-only nav_head and only falling back to a landing-tile nav_goto after the bearing has failed twice in a row.",
  params: {
    x: "target tile x",
    y: "target tile y",
    stopDist: "hand the body back when a zombie we can see is closer than this, in metres (default 8)",
    arriveRadius: "report arrival within this many tiles of the target (default 3)",
    step: "preferred tiles per hop, always clamped to 8..12 (default 10)",
    maxHops: "hard cap on hops for this run (default 60)"
  }
};

const DEFAULT_STOP_DIST = 8;
const DEFAULT_ARRIVE = 3;
const MAX_HOPS = 60;
const DEFAULT_STEP = 10;

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function positiveOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

/** 一位小数，给报告用；取不到值就写 0，绝不拼出 NaN。 */
function tenths(value) {
  return lib.roundNumber(numberOr(value, 0), 1);
}

/** 米数写成人话：4.37 → "4.4"；取不到就写「很远处」。 */
function metres(distance) {
  const number = Number(distance);
  if (!Number.isFinite(number)) return "很远处";
  return (Math.round(number * 10) / 10).toFixed(1);
}

/** 上一次意图被松手时的理由，收尾报告里如实带上。 */
function releaseReason(raw) {
  const release = ((raw || {}).control || {}).lastRelease || {};
  return String(release.reason || "");
}

/* ── 取 lib 的函数：扁平优先，聚簇兜底，本地最后兜底 ──────────── */

/**
 * lib 是扁平命名空间：lib/travel.js 的导出直接挂在 lib 上（lib.advance）。
 * 先认扁平名，再认 `lib.travel.<name>`（万一将来改成聚簇导出），都没有就返回 null。
 */
function pickFn(name) {
  const flat = lib[name];
  if (typeof flat === "function") return flat;
  const clustered = lib.travel;
  if (clustered && typeof clustered[name] === "function") return clustered[name];
  return null;
}

/** 兜底：人在哪一格。取不到就写 0，绝不拼出 NaN。 */
function localPositionOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0
  };
}

/** 兜底：两点直线距离。 */
function localDistanceBetween(origin, target) {
  const from = origin || { x: 0, y: 0 };
  const to = target || { x: 0, y: 0 };
  return Math.hypot(numberOr(to.x, 0) - numberOr(from.x, 0), numberOr(to.y, 0) - numberOr(from.y, 0));
}

/**
 * 兜底：最近的真实威胁距离。口径同 lib/travel.dangerOf ——
 * 追我 / 够得到 / 同屋的算威胁，另补「看得见、站着、且进了 limit」的。
 * 一只都没有返回 Infinity，绝不因为缺数据就把人钉在原地。
 */
function localDangerOf(raw, limit) {
  const bound = Number.isFinite(Number(limit)) ? Number(limit) : Infinity;
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let best = Infinity;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const distance = Number(shared.nearestOf(raw));
    if (Number.isFinite(distance)) best = distance;
  }

  for (const zombie of zombies) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    const seen = zombie.visible === true && zombie.knockedDown !== true && distance <= bound;
    if (!hostile && !seen) continue;
    if (distance < best) best = distance;
  }
  return best;
}

export function* run(params, ctx) {
  const options = params || {};
  const targetX = Number(options.x);
  const targetY = Number(options.y);
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) {
    return ctx.done("没给目标坐标，原地不动");
  }
  const target = { x: targetX, y: targetY };
  const stopDist = positiveOr(options.stopDist, DEFAULT_STOP_DIST);
  const arriveRadius = positiveOr(options.arriveRadius, DEFAULT_ARRIVE);
  const step = numberOr(options.step, DEFAULT_STEP);
  const maxHops = Math.max(4, Math.round(numberOr(options.maxHops, MAX_HOPS)));

  // 扁平取用（上一版写成 lib.travel.* 是死路：lib.travel 永远是 undefined）。
  const advance = pickFn("advance");
  const positionOf = pickFn("positionOf") || localPositionOf;
  const distanceBetween = pickFn("distanceBetween") || localDistanceBetween;
  const dangerOf = pickFn("dangerOf") || localDangerOf;

  if (typeof advance !== "function") {
    return ctx.done("长途移动模块没就位，这趟先不走");
  }

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = positionOf(first);
  const startRemaining = distanceBetween(startPos, target);

  if (startRemaining <= arriveRadius) {
    return ctx.done("已经站在目标 " + arriveRadius + " 格内，不用走");
  }

  const startDanger = dangerOf(first, stopDist);
  if (startDanger < stopDist) {
    return ctx.done("出发前 " + metres(startDanger) + " 米就有僵尸，这趟先不走");
  }

  yield ctx.emit(
    "出发去 (" + Math.round(targetX) + "," + Math.round(targetY) + ")，还有 " +
      Math.round(startRemaining) + " 格，一段一段走",
    "act"
  );

  // 主体全在 lib/travel.advance：首选 nav_head，nav_goto 只做兜底。
  const raw_result = yield* advance(ctx, target, {
    step: step,
    maxHops: maxHops,
    arriveRadius: arriveRadius,
    stopDist: stopDist,
    allowHop: true,
    allowWindow: false
  });
  const result = raw_result && typeof raw_result === "object" ? raw_result : {};

  const endPos = positionOf(ctx.raw() || {});
  const remainingNow = distanceBetween(endPos, target);
  const hops = numberOr(result.hops, 0);
  const headHops = numberOr(result.headHops, 0);
  const gotoHops = numberOr(result.gotoHops, 0);
  const blockedHops = numberOr(result.blockedHops, 0);
  const net = numberOr(result.net, distanceBetween(startPos, endPos));
  const walked = numberOr(result.walked, net);
  const stoppedBy = String(result.stoppedBy || "");
  const lastError = String(result.lastError || "");

  const fromText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";
  const toText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const legs = hops + " 段（方位 " + headHops + " 段、落点 " + gotoHops + " 段）";
  const walkedText = "从 " + fromText + " 走到 " + toText + "，直线 " + tenths(net) +
    " 格、累计 " + tenths(walked) + " 格，共 " + legs;
  const blockedNote = blockedHops > 0 ? "，" + blockedHops + " 段被挡" : "";

  if (remainingNow <= arriveRadius || stoppedBy === "arrived") {
    return ctx.done("到目标了：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote);
  }

  if (stoppedBy === "zombie") {
    const dangerNow = dangerOf(ctx.raw() || {}, stopDist);
    return ctx.done(
      "被僵尸叫停（" + metres(dangerNow) + " 米）：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格，身体交回护栏"
    );
  }

  if (stoppedBy === "stall") {
    // 方位段和落点段都试过了还推不动：把最后一条驳回理由原样写出来。
    const reason = releaseReason(ctx.raw());
    const why = lastError !== ""
      ? lastError
      : (reason !== "" ? reason : "方向也走不动");
    return ctx.done(
      "推不动了，卡在 " + toText + "（" + why + "）：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格" + blockedNote
    );
  }

  if (stoppedBy === "no_target") {
    return ctx.done("目标坐标在推进行里失效了，原地收工：" + walkedText);
  }

  return ctx.done(
    "段数用完，还没到：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote
  );
}
