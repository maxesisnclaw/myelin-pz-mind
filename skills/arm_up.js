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
    return ctx.done("附近没有能用的家伙，先空着手");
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
      // 已经在下一次快照里被捡过就不必再跑一趟。
      const box = pick.box;
      const approach = yield ctx.call("nav_approach", {
        x: box.x,
        y: box.y,
        z: box.z,
        standoff: 1
      });
      if (!approach || approach.ok !== true) {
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
        yield ctx.emit("没拿起来 " + name, "miss");
        continue;
      }
      carried += weightOf(pick.item);
      yield ctx.emit("+1 " + name, "gain");
    }

    // 每次重试都重新下发并重新回读：装备是异步的，一帧之内看不到结果很正常。
    let heldThis = false;
    for (let attempt = 0; attempt < tries; attempt += 1) {
      const result = yield ctx.call("equip_weapon", { itemId: pick.item.id });
      const after = heldWeapon(ctx.raw() || {});
      if (after && Number(after.id) === Number(pick.item.id)) {
        heldThis = true;
        break;
      }
      if (!result || result.ok !== true) {
        // 桥拒绝了就再来一次，别用别的武器垫背。
        continue;
      }
    }

    if (heldThis) {
      yield ctx.emit("握紧 " + name, "act");
      return ctx.done("手上有了 " + name + "（威力 " + pick.score.toFixed(2) + "）");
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
  return ctx.done("翻了一圈也没能握上像样的家伙");
}
