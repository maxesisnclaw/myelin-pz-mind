/**
 * Coroutine skill: 赤脚的时候去把鞋找来穿上。
 *
 * ── 为什么这条链路必须单独存在 ────────────────────────────────
 * 第 7 代不是被打死的：shoesCondition 全程 null，Foot_L / Foot_R 从 scratched 一路
 * 磨到 woundInfected，Foot_R 局部 health 0。赤脚走路、赤脚跑步，脚就没了。
 * 第 8 代开局又是 barefoot=true、shoesCondition=null —— 同一条死路。
 *
 * ── 这一版守住的四条规矩 ─────────────────────────────────────
 * 1) 挑鞋的判据一行都不重写：槽位认鞋（长袜 base:socks 不算鞋）、磨穿计 0 分、
 *    按耐久比例 / 鞋底厚 / 护甲 / 破洞排序，全部来自 lib/dressing（shoeScore / bestShoeOf /
 *    shoeState / shoesOn 在软仓里是扁平导出的，直接 lib.shoeScore(...) 调用）。
 *    这里只多决定一件事：先跑哪个容器。
 * 2) 先近后远：背包里已有的（不用走路）最优先，其余按容器距离升序，
 *    同一距离里先挑更扛磨的那双。现场证据是「屋里架子上只有铅笔和书」，
 *    鞋在别处 —— 所以第一趟就该走半径内最近、真装着鞋的那个容器，而不是全图乱转。
 * 3) 搬运和穿戴都是异步的（ISInventoryTransferAction / ISWearClothing 要几帧才落地）：
 *    桥说 accepted 只代表意图被接受。所以每一笔都**重新下发 + 重新回读**，
 *    回读用 lib.waitUntil（只打空浮字、零身体意图，不会把正在跑的动作顶掉），
 *    绝不拿一帧快照就宣布「穿上了」—— arm_up 就是在这里报了个漂亮结果的。
 * 4) 没有鞋就说没有：附近 0 双、够不到、搬不动、穿不上，四种情况分开如实回报，
 *    不许把「拿在手上没穿上」说成「穿好了」。
 *
 * 全部动作走 ctx.call，40 步封顶；威胁、流血之类的打断交给 reflex/guard，
 * 技能自己不发保命意图（那会把 guard 正在下的令顶掉）。
 */

export const SKILL_META = {
  name: "find_shoes",
  description: "Walk to the nearest container holding wearable shoes, take them, wear them, and confirm by re-reading shoesCondition.",
  params: {
    maxDist: "container search radius in tiles (default 8)",
    tries: "how many times to re-issue a failed wear attempt (default 3)"
  }
};

/** 身体动作的硬上限：走过去、拿起、穿上、重试全算在内。 */
const STEP_LIMIT = 40;
/** 一次搬运 / 穿戴落地要几帧，回读允许等这么多回合。 */
const CONFIRM_ROUNDS = 8;
/** 重催同一笔之后的再等待。 */
const RETRY_ROUNDS = 4;
/** 默认搜索半径，和 lib/dressing 的 SHOE_RADIUS 对齐。 */
const DEFAULT_RADIUS = 8;

function itemsOf(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function boxesOf(raw) {
  return lib.asList(((raw || {}).containers || {}).containers);
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "一双鞋");
}

function weightOf(item) {
  const value = Number(lib.weightOf(item));
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** 真实负重：优先读角色本体，读不到就退回调用方给的估值。 */
function liveWeight(raw, fallback) {
  const weight = Number(((raw || {}).state || {}).inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

function errorOf(result, previous, fallback) {
  if (result && result.error) return String(result.error);
  return previous || fallback;
}

/**
 * 脚上到底穿上这双了没有。
 * 主判据是回读 state.shoesCondition（引擎对「脚上有没有鞋」的唯一说法）：
 *   —— 有值且 > 0 → 真穿上了；
 *   —— 明写 null → 还是赤脚，别自我安慰；
 *   —— 字段整个缺失 → 退回「这件东西 equipped 了吗」，并让收尾如实说读不到耐久。
 */
function wornNow(raw, itemId) {
  const info = lib.shoeState(raw);
  if (info.known) return info.condition !== null && info.condition > 0;
  for (const item of itemsOf(raw)) {
    if (Number(item.id) === Number(itemId) && item.equipped === true) return true;
  }
  return false;
}

/**
 * 候选鞋表，按「先近后远」排。
 * 背包里已有的 distance 记 0（不用走路）；每个容器只出它里面最扛磨的那双，
 * 免得为了同一格容器里的两双破鞋多跑一趟。磨穿的鞋在 shoeScore 里已经是 0 分，进不来。
 */
function shoeCandidates(raw, maxDistance) {
  const out = [];

  const onHand = lib.bestShoeOf(itemsOf(raw));
  if (onHand) {
    out.push({ item: onHand.item, score: onHand.score, from: "inventory", box: null, distance: 0 });
  }

  for (const box of boxesOf(raw)) {
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > maxDistance) continue;
    if (box.explored === false) continue;
    const best = lib.bestShoeOf(lib.asList(box.items));
    if (!best) continue;
    const item = best.item;
    // 背包里那双已经从「手里」报过名了，别再走一趟同一件。
    if (onHand && Number(item.id) === Number(onHand.item.id)) continue;
    out.push({
      item: item,
      score: best.score,
      from: box.containerKey,
      box: box,
      distance: Number.isFinite(distance) ? distance : Number.MAX_SAFE_INTEGER
    });
  }

  out.sort((left, right) => {
    if (left.distance !== right.distance) return left.distance - right.distance;
    return right.score - left.score; // 同一距离：先穿更扛磨的那双
  });
  return out;
}

export function* run(params, ctx) {
  const options = params || {};
  const asked = Number(options.maxDist);
  const maxDistance = Number.isFinite(asked) && asked > 0 ? asked : DEFAULT_RADIUS;
  const tries = Math.max(1, Math.round(Number(options.tries) || 3));

  const startRaw = ctx.raw() || {};
  const startState = startRaw.state || {};
  const before = lib.shoeState(startRaw);

  // 已经穿着能用的鞋就别折腾了（condition 0 = 磨穿，等于赤脚，该换）。
  if (before.known && before.condition !== null && before.condition > 0) {
    return ctx.done("脚上已经有鞋（耐久 " + Math.round(before.condition) + "），不用再找");
  }

  const candidates = shoeCandidates(startRaw, maxDistance);
  if (candidates.length === 0) {
    let boxes = 0;
    for (const box of boxesOf(startRaw)) {
      const distance = Number(box.distance);
      if (!Number.isFinite(distance) || distance <= maxDistance) boxes += 1;
    }
    return ctx.done(
      "附近没有鞋：" + maxDistance + " 格内的 " + boxes + " 个容器和背包里都没有能穿的鞋"
    );
  }

  const maxWeight = Number(startState.maxWeight) || 12;
  let carried = liveWeight(startRaw, 0);
  let budget = STEP_LIMIT;
  let lastError = "";
  let grabbedName = null;
  let wearAttempts = 0;

  /** 每一下身体动作都从这里走：步数封顶，超了就不再下发，也不再假装还在干活。 */
  const call = function* (name, args) {
    if (budget <= 0) return { ok: false, error: "步数用尽" };
    budget -= 1;
    return yield ctx.call(name, args);
  };

  for (const entry of candidates) {
    if (budget <= 0) break;
    const name = nameOf(entry.item);

    // ── 1) 不在包里就先走过去拿 ─────────────────────────────────
    if (entry.from !== "inventory") {
      const weight = weightOf(entry.item);
      if (carried + weight > maxWeight + 1e-6) {
        lastError = lastError || "负重 " + carried.toFixed(1) + "/" + maxWeight + " 装不下鞋";
        yield ctx.emit("装不下，跳过 " + name, "warn");
        continue;
      }

      const approach = yield* call("nav_approach", {
        x: Number(entry.box.x),
        y: Number(entry.box.y),
        z: Number(entry.box.z)
      });
      if (!approach || approach.ok !== true) {
        lastError = errorOf(approach, lastError, "走不到 " + name);
        yield ctx.emit("够不到 " + name, "miss");
        continue;
      }

      const request = { itemId: entry.item.id, from: entry.from, to: "inventory" };
      const taken = yield* call("transfer_item", request);
      if (!taken || taken.ok !== true) {
        lastError = errorOf(taken, lastError, "没拿起来 " + name);
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      // 搬运是异步的：桥接了单子不等于东西已经在包里，回读允许等。
      let landed = yield* lib.waitUntil(
        ctx,
        () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
        CONFIRM_ROUNDS
      );
      if (!landed) {
        // 重复下达同一笔只是续租，不会多搬一件，只会把路上那次推完。
        const again = yield* call("transfer_item", request);
        if (!again || again.ok !== true) lastError = errorOf(again, lastError, "重催搬运被拒");
        landed = yield* lib.waitUntil(
          ctx,
          () => lib.carriedItem(ctx.raw() || {}, entry.item.id),
          RETRY_ROUNDS
        );
      }
      if (!landed) {
        lastError = lastError || "搬运没落地：" + name;
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }

      carried = liveWeight(ctx.raw() || {}, carried + weight);
      yield ctx.emit("+1 " + name, "gain");
    }
    if (grabbedName === null) grabbedName = name;

    // ── 2) 穿上；穿戴同样异步，每次重新下发 + 重新回读 ────────────
    let worn = false;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (budget <= 0) break;
      wearAttempts += 1;
      const result = yield* call("wear_item", { itemId: entry.item.id });
      if (!result || result.ok !== true) {
        lastError = errorOf(result, lastError, "穿不上 " + name);
      }
      worn = yield* lib.waitUntil(
        ctx,
        () => wornNow(ctx.raw() || {}, entry.item.id),
        attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS
      );
      if (worn) break;
    }

    if (worn) {
      const info = lib.shoeState(ctx.raw() || {});
      yield ctx.emit("穿上 " + name, "gain");
      if (info.known && info.condition !== null && info.condition > 0) {
        return ctx.done(
          "穿上了 " + name + "（鞋耐久 " + Math.round(info.condition) + "），脚不再光着"
        );
      }
      return ctx.done(
        "穿上了 " + name + "，但快照里读不到鞋耐久，磨到什么程度没法确认"
      );
    }

    lastError = lastError || "穿不上 " + name;
    yield ctx.emit("穿不上 " + name, "warn");
  }

  // ── 3) 收尾：把「到底穿上了没有」和「为什么没穿上」分开说清 ─────
  const after = lib.shoeState(ctx.raw() || {});
  if (after.known && after.condition !== null && after.condition > 0) {
    return ctx.done("脚上有鞋了（耐久 " + Math.round(after.condition) + "）");
  }

  const note = lastError ? "（" + lastError + "）" : "";
  if (grabbedName !== null) {
    // 拿在手上但没穿上：如实说，别说成穿好了。
    return ctx.done(
      "拿上了 " + grabbedName + "，但没穿上，脚还是光的" + note
    );
  }
  if (wearAttempts === 0) {
    return ctx.done(
      "附近有 " + candidates.length + " 双鞋，可一双都没拿到手" +
        (budget <= 0 ? "（40 步用完了）" : "") + note
    );
  }
  return ctx.done(
    "附近有 " + candidates.length + " 双能穿的鞋，没一双弄到脚上，脚还是光的" + note
  );
}
