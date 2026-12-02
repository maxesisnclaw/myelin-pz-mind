/**
 * 赤手空拳是最糟的状态：tactics 只有手里有武器时才肯应战。
 * 这个技能在附近容器里挑一把最像样的近战武器，走过去、拿走、握在手里。
 *
 * 上一版有两个毛病，这次补上：
 *  1) 拿完东西立刻握，常被「上一个动作的租约还没放」挡住，结果挑中的好家伙没握上，
 *     只好退而求其次抓了勺子 —— 现在握不住会重试，并且最后以真实手牌为准。
 *  2) 背包里已有的好东西没被优先考虑 —— 现在先看自己兜里。
 */

export const SKILL_META = {
  name: "arm_up",
  description: "Find the best reachable melee weapon nearby and put it in hand.",
  params: {
    maxDist: "container search radius in tiles (default 6)",
    minDamage: "ignore weapons weaker than this average damage (default 0.05)",
    tries: "how many times to retry a failed equip (default 3)"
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

export function* run(params, ctx) {
  const options = params || {};
  const maxDistance = Number(options.maxDist) || 6;
  const minDamage = options.minDamage === undefined ? 0.05 : Number(options.minDamage);
  const tries = Math.max(1, Math.round(Number(options.tries) || 3));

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
    return ctx.done("手里已经有 " + String(held.name) + "，不必再找");
  }

  for (const pick of candidates) {
    const name = String(pick.item.name || pick.item.fullType || "武器");
    let inHands = pick.from === "inventory";

    if (!inHands) {
      if (carried + weightOf(pick.item) > maxWeight) {
        yield ctx.emit("太重了，拿不动 " + name, "warn");
        continue;
      }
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
      inHands = true;
      yield ctx.emit("+1 " + name, "gain");
    }

    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (attempt > 0) {
        // 上一件刚挪完，手还占着；等一拍再来。
        yield ctx.call("release_body", { reason: "arm_up_retry" });
      }
      const result = yield ctx.call("equip_weapon", { itemId: pick.item.id });
      if (result && result.ok === true) {
        const after = heldWeapon(ctx.raw() || {});
        if (after && Number(after.id) === Number(pick.item.id)) {
          yield ctx.emit("握紧 " + name, "act");
          return ctx.done("手上有了 " + name + "（威力 " + pick.score.toFixed(2) + "）");
        }
      }
    }

    yield ctx.emit("握不住 " + name, "warn");
  }

  const final = heldWeapon(ctx.raw() || {});
  if (final) {
    return ctx.done("只握住了 " + String(final.name));
  }
  return ctx.done("翻了一圈也没能握上像样的家伙");
}
