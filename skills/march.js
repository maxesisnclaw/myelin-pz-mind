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
 * ── 第 14 代：首选从 nav_goto 换成 nav_head（本次改的）────────────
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
 * ── 三条踩过的坑，写在这里免得再踩 ─────────────────────────────
 * 一、位移一律回读确认，不信「桥说 ok」。桥可能只回执「意图被接受」，
 *    所以量到没挪动时先让几帧（lib.waitUntil 只打浮字、不碰身体），再量一次。
 *    只有回读到的位移才算数。
 * 二、判失败用 lib.flee 的口径：认 fail/block/unreach/stuck/no_path/timeout/interrupt，
 *    见到 arriv/reach/ok/done 一律当成功。nav_arrived 里也含 "nav"，
 *    老代码拿它当撞墙，这个坑 lib/flee 里已经记过一笔，这里不再重犯。
 * 三、威胁距离用 lib.flee.nearestOf（真实威胁：追我 / 够得到 / 同屋），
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

  const travel = lib.travel;
  if (!travel || typeof travel.advance !== "function") {
    return ctx.done("长途移动模块没就位，这趟先不走");
  }

  const first = ctx.raw() || {};
  if (((first.state || {}).playerDead) === true) return ctx.done("人已经死了，走不动");

  const startPos = travel.positionOf(first);
  const startRemaining = lib.distanceBetween(startPos, target);

  if (startRemaining <= arriveRadius) {
    return ctx.done("已经站在目标 " + arriveRadius + " 格内，不用走");
  }

  const startDanger = travel.dangerOf(first, stopDist);
  if (startDanger < stopDist) {
    return ctx.done("出发前 " + metres(startDanger) + " 米就有僵尸，这趟先不走");
  }

  yield ctx.emit(
    "出发去 (" + Math.round(targetX) + "," + Math.round(targetY) + ")，还有 " +
      Math.round(startRemaining) + " 格，一段一段走",
    "act"
  );

  // 主体全在 lib.travel.advance：首选 nav_head，nav_goto 只做兜底。
  const result = yield* travel.advance(ctx, target, {
    step: step,
    maxHops: maxHops,
    arriveRadius: arriveRadius,
    stopDist: stopDist,
    allowHop: true,
    allowWindow: false
  });

  const endPos = travel.positionOf(ctx.raw() || {});
  const remainingNow = lib.distanceBetween(endPos, target);
  const fromText = "(" + Math.round(startPos.x) + "," + Math.round(startPos.y) + ")";
  const toText = "(" + Math.round(endPos.x) + "," + Math.round(endPos.y) + ")";
  const legs = result.hops + " 段（方位 " + result.headHops + " 段、落点 " +
    result.gotoHops + " 段）";
  const walkedText = "从 " + fromText + " 走到 " + toText + "，直线 " + tenths(result.net) +
    " 格、累计 " + tenths(result.walked) + " 格，共 " + legs;
  const blockedNote = result.blockedHops > 0 ? "，" + result.blockedHops + " 段被挡" : "";

  if (remainingNow <= arriveRadius) {
    return ctx.done("到目标了：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote);
  }

  if (result.stoppedBy === "zombie") {
    const dangerNow = travel.dangerOf(ctx.raw() || {}, stopDist);
    return ctx.done(
      "被僵尸叫停（" + metres(dangerNow) + " 米）：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格，身体交回护栏"
    );
  }

  if (result.stoppedBy === "stall") {
    // 方位段和落点段都试过了还推不动：把最后一条驳回理由原样写出来。
    const reason = releaseReason(ctx.raw());
    const why = result.lastError !== ""
      ? result.lastError
      : (reason !== "" ? reason : "方向也走不动");
    return ctx.done(
      "推不动了，卡在 " + toText + "（" + why + "）：" + walkedText + "，离目标还剩 " +
        tenths(remainingNow) + " 格" + blockedNote
    );
  }

  return ctx.done(
    "段数用完，还没到：" + walkedText + "，离目标还剩 " + tenths(remainingNow) + " 格" + blockedNote
  );
}
