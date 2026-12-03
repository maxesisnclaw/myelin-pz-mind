const DRINK_HINT = /water|pop|soda|milk|juice|tea|coffee|lemonade|beer|wine|cider|cola|水|牛奶|果汁|茶|咖啡|汽水/i;
const TEAR_REJECT = /sock|tights|stocking|shoe|boot|sneaker|sandal|slipper|glove|mitten|belt|hat|cap|helmet|mask|leather|bandage|ripped|袜|鞋|靴|手套|皮带|帽|头盔|口罩|皮革|绷带|布条/i;
const MEDICAL_EXTRA = /antibiotic|painkiller|disinfectant|alcoholwipes|suture|tweezers|beta|vitamins|firstaid|急救|医疗|止痛|抗生素|消毒|镊子/i;

export const MELEE_MIN_RANGE = 1.05;
export const WEAPON_MIN_CONDITION_RATIO = 0.2;
export const VIABLE_WEAPON_SCORE = 0.33;
const WEAPON_SWAP_MARGIN = 1.1;

export function inventoryItems(raw) {
  return Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
}

export function findItemById(raw, itemId) {
  const target = Number(itemId);
  if (!Number.isFinite(target)) return null;
  for (const item of inventoryItems(raw)) {
    if (item && Number(item.id) === target) return item;
  }
  return null;
}

export function weaponConditionRatio(item) {
  const wep = item && item.weapon;
  if (!wep || !Number.isFinite(Number(wep.condition))) return 1;
  const condMax = Math.max(1, Number(wep.conditionMax) || 10);
  return Math.max(0, Math.min(1, Number(wep.condition) / condMax));
}

export function isWornOutWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return false;
  const cond = Number(wep.condition);
  if (!Number.isFinite(cond)) return false;
  return cond <= 0 || weaponConditionRatio(item) < WEAPON_MIN_CONDITION_RATIO;
}

export function meleeRangeOf(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return MELEE_MIN_RANGE;
  const range = Number(wep.maxRange);
  return Number.isFinite(range) && range > 0 ? range : MELEE_MIN_RANGE;
}

export function hasUsableReach(item) {
  return meleeRangeOf(item) >= MELEE_MIN_RANGE;
}

export function weaponScore(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return 0;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return 0;
  const minD = Number(wep.minDamage) || 0;
  const maxD = Number(wep.maxDamage) || 0;
  if (maxD <= 0) return 0;
  const range = Math.max(0.5, Math.min(2.2, Number(wep.maxRange) || 1.0));
  const base = (minD * 0.65 + maxD * 0.35) * range * (0.4 + 0.6 * weaponConditionRatio(item));
  return hasUsableReach(item) ? base : base * 0.5;
}

export function weaponSwapWorthwhile(current, candidate) {
  if (!candidate || !candidate.weapon || candidate.weapon.ranged === true) return false;
  if (isWornOutWeapon(candidate) || !hasUsableReach(candidate)) return false;
  const candScore = weaponScore(candidate);
  if (candScore < VIABLE_WEAPON_SCORE) return false;
  if (!current) return true;
  if (Number(current.id) === Number(candidate.id)) return false;
  if (isWornOutWeapon(current) || !hasUsableReach(current)) return true;
  return candScore > weaponScore(current) * WEAPON_SWAP_MARGIN;
}

export function equippedMeleeWeapon(raw) {
  let best = null;
  let bestScore = 0;
  for (const item of inventoryItems(raw)) {
    if (!item || item.equipped !== true || !item.weapon || item.weapon.ranged === true) continue;
    const score = weaponScore(item);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (best !== null) return best;
  const fb = raw && raw.state && raw.state.equippedWeapon;
  if (fb && typeof fb === "object" && fb.ranged !== true && Number(fb.maxDamage) > 0 && !(Number(fb.condition) <= 0)) {
    return {
      id: fb.id, name: fb.name || "weapon", fullType: fb.fullType || "", equipped: true,
      weapon: {
        minDamage: Number(fb.minDamage) || Number(fb.maxDamage) * 0.5,
        maxDamage: Number(fb.maxDamage),
        maxRange: Number(fb.maxRange) || 1.0,
        condition: Number.isFinite(Number(fb.condition)) ? Number(fb.condition) : 10,
        conditionMax: Number(fb.conditionMax) || 10,
        ranged: false,
      },
    };
  }
  return null;
}

export function isCombatWeapon(item) {
  return Boolean(item && item.weapon && item.weapon.ranged !== true && !isWornOutWeapon(item) && hasUsableReach(item) && weaponScore(item) >= VIABLE_WEAPON_SCORE);
}

export function isCleanBandage(item) {
  if (!item || !item.medical || item.medical.canBandage !== true) return false;
  if (/Dirty/i.test(String(item.fullType || ""))) return false;
  return !/bandage/i.test(String((item.clothing && item.clothing.bodyLocation) || ""));
}

export function countCleanBandages(raw) {
  let count = 0;
  for (const item of inventoryItems(raw)) {
    if (isCleanBandage(item)) count += 1;
  }
  return count;
}

export function isSafeFood(item) {
  const food = item && item.food;
  if (!food || item.equipped === true) return false;
  if (food.rotten === true || food.burnt === true || food.poison === true || food.tainted === true) return false;
  if (food.dangerousUncooked === true && food.cooked !== true) return false;
  return Number(food.hungerChange) < 0;
}

export function isSafeDrink(item) {
  const fluid = item && item.fluid;
  if (!fluid || item.equipped === true || fluid.poisonous === true || fluid.tainted === true) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  if (fluid.cleanWater === true || fluid.waterSource === true) return true;
  return DRINK_HINT.test(String(item.fullType || "") + " " + String(fluid.primary || "") + " " + String(item.name || ""));
}

export function isWaterContainer(item) {
  const fluid = item && item.fluid;
  return Boolean(fluid && item.equipped !== true && fluid.poisonous !== true && Number(fluid.capacity) >= 0.5);
}

export function isWearableBag(item) {
  const bag = item && item.bag;
  if (!bag || Number(bag.capacity) < 5) return false;
  if (bag.canBeEquipped === true || (typeof bag.canBeEquipped === "string" && bag.canBeEquipped !== "")) return true;
  return /back|shoulder/i.test(String((item.clothing && item.clothing.bodyLocation) || ""));
}

export function bagCapacityOf(item) {
  return item && item.bag ? Number(item.bag.capacity) || 0 : 0;
}

export function currentBackBag(raw) {
  let best = null;
  for (const item of inventoryItems(raw)) {
    if (item && item.equipped === true && isWearableBag(item) && (!best || bagCapacityOf(item) > bagCapacityOf(best))) best = item;
  }
  if (best !== null) {
    return { id: best.id, name: best.name, key: best.bag.key || ("inv:" + best.id), capacity: bagCapacityOf(best) };
  }
  const sb = raw && raw.state && raw.state.backBag;
  if (sb && typeof sb === "object" && Number(sb.capacity) >= 5) {
    return { id: sb.id || null, name: sb.name || "背包", key: sb.key || (sb.id ? "inv:" + sb.id : null), capacity: Number(sb.capacity) };
  }
  return null;
}

export function isShoesItem(item) {
  const cloth = item && item.clothing;
  if (!cloth || !/shoes/i.test(String(cloth.bodyLocation || ""))) return false;
  return !Number.isFinite(Number(cloth.condition)) || Number(cloth.condition) > 0;
}

export function isTearableGarment(item) {
  if (!item || typeof item !== "object") return false;
  const rip = item.rippable;
  const ripWorn = item.rippableWorn;
  const marked = rip === true || ripWorn === true || (typeof rip === "string" && rip !== "") || (typeof ripWorn === "string" && ripWorn !== "");
  if (!marked) return false;
  if (/bandage|shoes|socks|belt/i.test(String((item.clothing && item.clothing.bodyLocation) || ""))) return false;
  if (TEAR_REJECT.test(String(item.fullType || "") + " " + String(item.name || ""))) return false;
  const cloth = item.clothing;
  return !(cloth && (Number(cloth.dirtiness) >= 50 || Number(cloth.bloodLevel) >= 50));
}

export function makeLootContext(raw) {
  const myBag = currentBackBag(raw);
  const curWep = equippedMeleeWeapon(raw);
  let cleanBandages = 0;
  let waterBottles = 0;
  let bestCarriedScore = 0;
  for (const entry of inventoryItems(raw)) {
    if (isCleanBandage(entry)) cleanBandages += 1;
    if (isWaterContainer(entry)) waterBottles += 1;
    if (entry && entry.weapon && entry.weapon.ranged !== true && !isWornOutWeapon(entry) && hasUsableReach(entry)) {
      const score = weaponScore(entry);
      if (score > bestCarriedScore) bestCarriedScore = score;
    }
  }
  const shoesCond = Number(raw && raw.state && raw.state.shoesCondition);
  return {
    myBagCap: myBag ? myBag.capacity : 0,
    curWeaponScore: curWep ? weaponScore(curWep) : 0,
    curWeaponUsable: curWep ? (!isWornOutWeapon(curWep) && hasUsableReach(curWep)) : false,
    bestCarriedScore,
    cleanBandages,
    waterBottles,
    needShoes: !Number.isFinite(shoesCond) || shoesCond < 8,
  };
}

// 严格优先级：背包(100) > 近战武器(90) > 干净绷带/医疗/可撕布料(82/78/76) > 净水/安全食物/水瓶(65/60/45) > 缺鞋补鞋(55)
export function lootGrade(item, raw, precomputed) {
  if (!item || typeof item !== "object") return null;
  const ctxInfo = precomputed || makeLootContext(raw);
  if (isWearableBag(item) && bagCapacityOf(item) > ctxInfo.myBagCap) {
    return { tier: "bag", priority: 100, score: bagCapacityOf(item) };
  }
  if (item.weapon && item.weapon.ranged !== true && !isWornOutWeapon(item) && hasUsableReach(item)) {
    const score = weaponScore(item);
    const floor = ctxInfo.curWeaponUsable ? Math.max(VIABLE_WEAPON_SCORE, ctxInfo.curWeaponScore * WEAPON_SWAP_MARGIN) : VIABLE_WEAPON_SCORE;
    if (score >= floor && score > ctxInfo.bestCarriedScore) return { tier: "weapon", priority: 90, score };
  }
  if (isCleanBandage(item) && ctxInfo.cleanBandages < 6) {
    return { tier: "bandage", priority: 82, score: Number(item.medical.bandagePower) || 1 };
  }
  if (ctxInfo.cleanBandages < 2 && item.equipped !== true && isTearableGarment(item) && Number(item.weight) <= 1.2) {
    return { tier: "rag", priority: 78, score: 1 };
  }
  if (MEDICAL_EXTRA.test(String(item.fullType || "") + " " + String(item.name || "")) && Number(item.weight) <= 1.5) {
    return { tier: "medical", priority: 76, score: 1 };
  }
  if (isSafeDrink(item) && Number(item.weight) <= 2.0) {
    return { tier: "drink", priority: 65, score: Number(item.fluid.amount) || 0.5 };
  }
  if (isSafeFood(item) && Number(item.weight) <= 1.5) {
    const fill = Math.abs(Number(item.food.hungerChange) || 0);
    if (fill >= 0.08) return { tier: "food", priority: 60, score: fill + (item.food.sealed === true ? 0.3 : 0) };
  }
  if (isShoesItem(item) && ctxInfo.needShoes) {
    return { tier: "shoes", priority: 55, score: Number(item.clothing.condition) || 10 };
  }
  if (isWaterContainer(item) && Number(item.fluid.capacity) >= 1.0 && Number(item.weight) <= 0.6 && ctxInfo.waterBottles < 2) {
    return { tier: "bottle", priority: 45, score: Number(item.fluid.capacity) };
  }
  return null;
}
