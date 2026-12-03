/**
 * 赤手空拳是最糟的状态：tactics 只有手里有武器时才肯应战。
 * 这个技能在附近容器里挑一把最像样的近战武器，走过去、拿走、握在手里。
 *
 * 修过的毛病：
 *  1) 拿完东西立刻握，常被「上一个动作的租约还没放」挡住 —— 现在握不上会重试。
 *  2) 背包里已有的好东西没被优先考虑 —— 现在先看自己兜里。
 *  3) 这一版修的是「报了个漂亮结果却握着次品」：
 *     刚才架子上有威力 0.75 的哑铃，它拿进包里却没握上，
 *     最后握着 0.32 的开罐器，还回报「手上有了 开罐器」。
 *     原因是用一次快照就下结论 —— 装备动作是异步的，4Hz 的快照还没轮到。
 *     现在每握一次都重新下发、重新回读（每次下发天然隔了一帧），
 *     并且收尾时诚实区分「握上了想要的」和「只握到了差的」。
 *  4) 重试不再调用 release_body：那会把身体交还出去，技能等于自己把自己停了。
 *  5) 这一版修的是「桥不接指令被胖成够不到」：
 *     以前 nav_approach / transfer_item 失败一律 emit「够不到 X」/「没拿起来 X」，
 *     control.paused = true 或者 error 原文是 intent_lost 的时候，
 *     身体一步都没动过，收尾却说「翻了一圈也没能握上像样的家伙」——
 *     前台据此会以为附近真没家伙，而其实是桥根本没接指令。
 *     现在判据只走 lib.bridge，一个字都不自己抄：
 *       · lib.bridge.bridgeDown(raw)          —— 只认 control.paused === true；
 *       · lib.bridge.isBridgeRefusal(r, raw) —— 只认 error 原文有 intent_lost /
 *                                                intent rejected，或游戏暂停；
 *       · lib.bridge.refusalText(raw, r)     —— 收队那句话（含实况与 armed 提示）；
 *       · lib.bridge.armedHint(raw)          —— armed=false 时的一句人话提示。
 *     命中就立刻收队：不把这件武器记成够不到，也不换下一把。
 *     armed = false 明确**不是**停止条件 —— 它只说明 cerebellum 此刻没抓着方向盘，
 *     nav_approach / transfer_item / equip_weapon 照样会被接受，所以只打一行提示。
 */

export const SKILL_META = {
  name: "arm_up",
  description: "Find the best reachable melee weapon nearby and put it in hand.",
  params: {
    maxDist: "container search radius in tiles (default 6)",
    minDamage: "ignore weapons weaker than this average damage (default 0.05)",
    tries: "how many times to retry a failed equip (default 4)"
  }
};

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常找家伙。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常找家伙";

/**
 * lib.bridge 的唯一入口。「桥到底还接不接指令」的判据只此一份，
 * 本文件只借不抄 —— 抄一份就会出现「这边说能动、那边说动不了」。
 */
function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/**
 * 桥断了没有（别再发任何意图）。判据在 lib.bridge.bridgeDown：只认 control.paused === true。
 * armed === false 明确不算 —— 它不是「桥不接指令」的证据。
 * 取不到 lib.bridge 时按同一口径保守判（只认 paused），绝不退回 armed 硬停。
 */
function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/** 这一次失败是不是「桥根本不接指令」（只认 intent_lost / intent rejected / 游戏暂停）。 */
function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") return shared.isBridgeRefusal(result, raw) === true;
  return bridgeDown(raw);
}

/** 收队那句话（含 control 实况与 armed 提示）。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") return String(shared.refusalText(raw, result) || "");
  return "桥没接管，身体动不了";
}

/** armed=false 的人话提示；armed 为真时返回空串。 */
function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

/** 平均伤害打底，掉耐久按比例打折；枪没有子弹就是废铁，直接跳过。 */
function weaponScore(item) {
  const weapon = item && item.weapon;
  if (!weapon || weapon.ranged === true) return 0;
  const max = Number(weapon.maxDamage) || 0;
  const min = Number(weapon.minDamage) || 0;
  const condition = Number(weapon.condition);
  const conditionMax = Number(weapon.conditionMax) || 1;
  let wear = 1;
  if (Number.isFinite(condition) && conditionMax > 0) {
    wear = lib.clamp(condition / conditionMax, 0, 1);
  }
  if (wear <= 0) return 0;
  const reach = Number(weapon.maxRange) >= 1 ? 1 : 0.9;
  return ((max + min) / 2) * wear * reach;
}

function weightOf(item) {
  const weight = Number(item && item.weight);
  return Number.isFinite(weight) ? weight : 0;
}

function heldWeapon(raw) {
  const weapon = ((raw || {}).state || {}).equippedWeapon;
  return weapon && weapon.id !== undefined ? weapon : null;
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "武器");
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDistance = Number(options.maxDist) || 6;
  const minDamage = options.minDamage === undefined ? 0.05 : Number(options.minDamage);
  const tries = Math.max(1, Math.round(Number(options.tries) || 4));

  const raw = ctx.raw() || {};
  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(vitals.maxWeight) || 11;
  let carried = Number(vitals.inventoryWeight) || 0;

  // 出发前先看桥：只有游戏暂停才算硬停。armed = false 只打一行提示。
  if (bridgeDown(raw)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(raw, null));
  }
  if (armedHint(raw) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  const pockets = lib.asList((raw.inventory || {}).items);
  const candidates = [];
  for (const item of pockets) {
    const score = weaponScore(item);
    if (score > 0 && score >= minDamage) {
      candidates.push({ item: item, score: score, from: "inventory", box: null });
    }
  }

  const boxes = lib.asList((raw.containers || {}).containers);
  for (const box of boxes) {
    if (Number(box.distance) > maxDistance) continue;
    for (const item of lib.asList(box.items)) {
      const score = weaponScore(item);
      if (score > 0 && score >= minDamage) {
        candidates.push({ item: item, score: score, from: box.containerKey, box: box });
      }
    }
  }

  if (candidates.length === 0) {
    return ctx.done("附近没有能用的家伙，先空着手" + armedHint(raw));
  }

  candidates.sort((a, b) => b.score - a.score);

  const held = heldWeapon(raw);
  const heldScore = held ? weaponScore({ weapon: held }) : 0;
  if (heldScore >= candidates[0].score) {
    return ctx.done("手里已经有 " + nameOf(held) + "，不必再找");
  }

  const best = candidates[0];
  let equippedSomething = null;

  for (const pick of candidates) {
    const name = nameOf(pick.item);

    if (pick.from !== "inventory") {
      const box = pick.box;
      const approach = yield ctx.call("nav_approach", {
        x: box.x,
        y: box.y,
        z: box.z,
        standoff: 1
      });
      if (!approach || approach.ok !== true) {
        // 桥根本不接指令：身体一步都没动过，这不是「够不到」，立刻收队。
        const failedRaw = ctx.raw() || {};
        if (isBridgeRefusal(approach, failedRaw)) {
          yield ctx.emit("指令被拒，身体动不了", "warn");
          return ctx.done(refusalText(failedRaw, approach));
        }
        yield ctx.emit("够不到 " + name, "miss");
        continue;
      }
      if (carried + weightOf(pick.item) > maxWeight) {
        yield ctx.emit("太重了，拿不动 " + name, "warn");
        continue;
      }
      const taken = yield ctx.call("transfer_item", {
        itemId: pick.item.id,
        from: pick.from,
        to: "inventory"
      });
      if (!taken || taken.ok !== true) {
        const failedRaw = ctx.raw() || {};
        if (isBridgeRefusal(taken, failedRaw)) {
          yield ctx.emit("指令被拒，身体动不了", "warn");
          return ctx.done(refusalText(failedRaw, taken));
        }
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }
      carried += weightOf(pick.item);
      yield ctx.emit("+1 " + name, "gain");
    }

    // 每次重试都重新下发并重新回读：装备是异步的，一帧之内看不到结果很正常。
    let heldThis = false;
    let refused = false;
    let refusal = null;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      const result = yield ctx.call("equip_weapon", { itemId: pick.item.id });
      const after = heldWeapon(ctx.raw() || {});
      if (after && Number(after.id) === Number(pick.item.id)) {
        heldThis = true;
        break;
      }
      if (!result || result.ok !== true) {
        // 桥根本不接指令：再重试一百次也还是同一句话，立刻收队。
        const failedRaw = ctx.raw() || {};
        if (isBridgeRefusal(result, failedRaw)) {
          refused = true;
          refusal = failedRaw;
          break;
        }
        // 桥拒绝了就再来一次，别用别的武器垫背。
        continue;
      }
    }

    if (heldThis) {
      yield ctx.emit("握紧 " + name, "act");
      const hint = armedHint(ctx.raw() || {});
      return ctx.done("手上有了 " + name + "（威力 " + pick.score.toFixed(2) + "）" + hint);
    }

    if (refused) {
      yield ctx.emit("指令被拒，身体动不了", "warn");
      return ctx.done(refusalText(refusal || ctx.raw() || {}, null));
    }

    if (equippedSomething === null) equippedSomething = name;
    yield ctx.emit("握不住 " + name, "warn");
  }

  const final = heldWeapon(ctx.raw() || {});
  if (final) {
    // 诚实地把「想要的最好」和「实际握着的」分开说，别再报个漂亮结果。
    return ctx.done(
      "只握住了 " + nameOf(final) + "，没能握上 " + nameOf(best.item)
    );
  }
  return ctx.done("翻了一圈也没能握上像样的家伙" + armedHint(ctx.raw() || {}));
}
