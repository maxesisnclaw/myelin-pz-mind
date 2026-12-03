const DRINK_HINT = /water|pop|soda|milk|juice|tea|coffee|lemonade|beer|wine|cider|cola|水|牛奶|果汁|茶|咖啡|汽水/i;
const TEAR_REJECT = /sock|tights|stocking|shoe|boot|sneaker|sandal|slipper|glove|mitten|belt|hat|cap|helmet|mask|leather|bandage|ripped|袜|鞋|靴|手套|皮带|帽|头盔|口罩|皮革|绷带|布条/i;
const MEDICAL_EXTRA = /antibiotic|painkiller|disinfectant|alcoholwipes|suture|tweezers|beta|vitamins|止痛|抗生素|消毒|镊子/i;

// 远程武器 / 弹药 / 布草 / 急救箱：
// 第 69 代实测，民居 dresser 里躺着一把 M1911（maxDamage 1.2、condition 10/10）+ 一整盒 .45 ACP 子弹，
// 货架上有急救箱、衣柜里有两卷窗帘布（RipSheets），而 loot_building 连翻 17 个容器一件都没捡。
// 原因很单纯：weaponScore 对 ranged===true 直接 return 0，布草/急救箱/弹药根本没有对应档位，
// lootGrade 于是对它们全部返回 null。这四类东西的价值都极高（远程武器是唯一能一枪一只僵尸的东西，
// 布草是这一代唯一能自己造出干净敷料的来源），必须各有自己的档位。
const AMMO_HINT = /bullets|shells|cartridge|ammo|子弹|弹药|霰弹|弹壳/i;
// 「Bulletproof vest」里有 bullet，弹匣/枪本身也不是弹药：这几类先剔掉，别把护甲当子弹背回来。
const AMMO_REJECT = /bulletproof|vest|armou?r|magazine|clip|防弹|护甲/i;
const RAG_HINT = /sheet|curtain|towel|pillow|tablecloth|bedding|窗帘|床单|毛巾|枕|桌布|布帘/i;
const RAG_REJECT = /ripped|torn|bandage|dirty|bloody|布条|脏布|绷带/i;
const MEDKIT_HINT = /firstaidkit|firstaid|medical/;
const MEDKIT_NAME = /急救|医疗|医药|药箱/;

// A weapon below 20% of its maxCondition breaks within a couple of swings: never trust it,
// never haul it home, and never let it bench a healthy weapon.
export const WEAPON_MIN_CONDITION_RATIO = 0.2;
const WEAPON_SWAP_MARGIN = 1.12;

// 「够不够得着」是硬底线，不是打分项。
// 空手时游戏自带 meleeReach 就是 1.1；实测 maxRange 0.9 的厨房刀/匕首整代击杀恒为 0、
// 每一下都空挥、反而被贴脸咬死；而 maxRange 1.1 的管钳单代 9 杀零伤。
// 所以 maxRange < 1.1 的近战武器一律不算武器：不敢用、不值得捡、比较里排到空手之后。
export const MELEE_MIN_RANGE = 1.1;
const SHORT_REACH_PENALTY = 0.5;

// 「能打」与「优质」是两件事，用两个门槛，别混：
//   isViableWeapon  —— 单只僵尸、状态好时敢不敢上。门槛低（只看综合分），但必须够得着；
//                      够不着的话分数再漂亮也是空挥，直接一票否决。
//   isCombatWeapon  —— 优质武器（能放心打多只）。绝对伤害线留在这里，不要拿它当「能打」用。
// 木桩(5/5, score≈0.296) 会被 isViableWeapon 拒掉：拿它硬拼单只僵尸还不如空手跑。
export const VIABLE_WEAPON_SCORE = 0.33;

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
  if (!wep) return 1;
  const cond = Number(wep.condition);
  if (!Number.isFinite(cond)) return 1;
  const condMax = Math.max(1, Number(wep.conditionMax) || 10);
  return Math.max(0, Math.min(1, cond / condMax));
}

export function isWornOutWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return false;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return true;
  if (!Number.isFinite(cond)) return false;
  return weaponConditionRatio(item) < WEAPON_MIN_CONDITION_RATIO;
}

// 有效攻击距离（格）。字段缺失时按空手基线处理，不因为缺字段误杀一把好武器。
export function meleeRangeOf(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return MELEE_MIN_RANGE;
  const range = Number(wep.maxRange);
  return Number.isFinite(range) && range > 0 ? range : MELEE_MIN_RANGE;
}

// 「拿着它真的能打到僵尸」——够得着才算数。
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
  // Condition is not a rounding error: a 10% hammer has to lose against a fresh crowbar.
  const durFactor = 0.4 + 0.6 * weaponConditionRatio(item);
  const base = (minD * 0.65 + maxD * 0.35) * range * durFactor;
  // 臂展不够的刀再锋利也只能空挥：整体压到空手之下，任何比较里都排后面。
  return hasUsableReach(item) ? base : base * SHORT_REACH_PENALTY;
}

export function weaponSwapWorthwhile(current, candidate) {
  if (!candidate || !candidate.weapon || candidate.weapon.ranged === true) return false;
  if (isWornOutWeapon(candidate)) return false;
  if (!hasUsableReach(candidate)) return false;
  const candScore = weaponScore(candidate);
  if (candScore <= 0) return false;
  if (!current) return true;
  if (Number(current.id) === Number(candidate.id)) return false;
  if (isWornOutWeapon(current)) return candScore > 0.25;
  return candScore > weaponScore(current) * WEAPON_SWAP_MARGIN;
}

export function bestCarriedMeleeWeapon(raw) {
  let best = null;
  let bestScore = 0;
  for (const item of inventoryItems(raw)) {
    if (!item || !item.weapon || item.weapon.ranged === true) continue;
    if (item.equipped !== true && item.container !== "inventory") continue;
    if (isWornOutWeapon(item)) continue;
    const score = weaponScore(item);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best === null ? null : { item: best, score: bestScore };
}

// 远程武器（手枪/步枪/霰弹枪）：不能近战，但它是唯一能隔着几格一枪解决一只僵尸的东西。
// 判据与近战分开：够不够得着、武器分多少对这些枪毫无意义，只看伤害与是否报废。
// 注意：只判定「值得捡」，不判定「该拿在手上」——枪要装好了弹匣才有用，
// 而战斗反射只认手上的近战武器，所以捡到之后仍然让近战武器留在手里。
export function isRangedWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged !== true) return false;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return false;
  if (weaponConditionRatio(item) < WEAPON_MIN_CONDITION_RATIO) return false;
  return (Number(wep.maxDamage) || 0) >= 0.5;
}

// 身上已经带着的最好的枪的伤害，用来避免背着三把同款手枪满街跑。
export function bestCarriedRangedDamage(raw) {
  let best = 0;
  for (const item of inventoryItems(raw)) {
    const wep = item && item.weapon;
    if (!wep || wep.ranged !== true) continue;
    const cond = Number(wep.condition);
    if (Number.isFinite(cond) && cond <= 0) continue;
    if (weaponConditionRatio(item) < WEAPON_MIN_CONDITION_RATIO) continue;
    const dmg = Number(wep.maxDamage) || 0;
    if (dmg > best) best = dmg;
  }
  return best;
}

// 对应口径的弹药（盒装或散装）。盒子是「打开后才知道能装几发」的东西，
// 但它是让一把枪从废铁变成武器的唯一途径，重量又小，值得专门跑一趟。
export function isAmmoItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.equipped === true) return false;
  if (item.weapon) return false;
  const blob = String(item.fullType || "") + " " + String(item.name || "");
  if (AMMO_REJECT.test(blob)) return false;
  return AMMO_HINT.test(blob);
}

// 可撕成布条的布草（窗帘布 / 床单 / 毛巾，rippable 标着 RipSheets）。
// 这是「干净敷料」在本代唯一可自给自足的来源：没有干净绷带时，
// 它比一堆止痛药都值钱。已经穿在身上的、脏到只能撕出脏布条的，都不算。
export function isRagSource(item) {
  if (!item || typeof item !== "object") return false;
  if (item.equipped === true) return false;
  if (item.weapon) return false;
  const rip = item.rippable;
  const ripWorn = item.rippableWorn;
  const ripKind = typeof rip === "string" ? rip : (typeof ripWorn === "string" ? ripWorn : "");
  const marked =
    /rips?sheets?/i.test(ripKind) ||
    rip === true || ripWorn === true ||
    (typeof rip === "string" && rip !== "" && /sheet|cloth|rag/i.test(rip));
  const blob = String(item.fullType || "") + " " + String(item.name || "");
  if (!marked && !/Base\.Sheet\b/i.test(String(item.fullType || ""))) return false;
  if (RAG_REJECT.test(blob)) return false;
  const clothing = item.clothing;
  // 脏到 50 以上撕出来就是脏布条，bandage 会拒收，白占负重。
  if (clothing && (Number(clothing.dirtiness) >= 50 || Number(clothing.bloodLevel) >= 50)) return false;
  if (marked && RAG_HINT.test(blob)) return true;
  return /Base\.Sheet\b/i.test(String(item.fullType || ""));
}

// 急救箱 / 医疗容器：里面常常一次就是好几条干净绷带 + 消毒酒精，干净敷料见底时优先级接近绷带本身。
export function isMedkitItem(item) {
  if (!item || typeof item !== "object") return false;
  if (item.equipped === true) return false;
  const fullType = String(item.fullType || "");
  const name = String(item.name || "");
  const category = String(item.category || "");
  const containerish = Boolean(item.bag) || category === "Container";
  if (!containerish) return false;
  if (MEDKIT_HINT.test(fullType)) return true;
  if (MEDKIT_NAME.test(name)) return true;
  return false;
}

// 语义保持：手上有什么就返回什么（含够不着的短刀），
// 「敢不敢打」由 isViableWeapon 判，不在这里偷偷换掉身体的动作。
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
  const fallback = raw && raw.state && raw.state.equippedWeapon;
  if (fallback && typeof fallback === "object" && fallback.ranged !== true) {
    const cond = Number(fallback.condition);
    if (Number.isFinite(cond) && cond <= 0) return null;
    if (Number(fallback.maxDamage) > 0) {
      return {
        id: fallback.id,
        name: fallback.name || "weapon",
        fullType: fallback.fullType || "",
        equipped: true,
        weapon: {
          minDamage: Number(fallback.minDamage) || Number(fallback.maxDamage) * 0.5,
          maxDamage: Number(fallback.maxDamage),
          maxRange: Number(fallback.maxRange) || 1.0,
          condition: Number.isFinite(cond) ? cond : 10,
          conditionMax: Number(fallback.conditionMax) || 10,
          ranged: false,
        },
      };
    }
  }
  return null;
}

// 「手上这把能不能真的打死东西」——单只僵尸、状态良好时敢不敢上，用这个。
// 条件：未报废 + 够得着（硬底线）+ 综合武器分过线，不卡绝对伤害。
export function isViableWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return false;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return false;
  if (isWornOutWeapon(item)) return false;
  if (!hasUsableReach(item)) return false;
  return weaponScore(item) >= VIABLE_WEAPON_SCORE;
}

// 「优质武器」——能放心打多只的那种。绝对伤害线留在这里，不要拿它当「能打」的门槛。
export function isCombatWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return false;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return false;
  if (isWornOutWeapon(item)) return false;
  if (!hasUsableReach(item)) return false;
  return Number(wep.minDamage) >= 0.5 && Number(wep.maxDamage) >= 0.8;
}

export function isLethalWeapon(item) {
  const wep = item && item.weapon;
  if (!wep || wep.ranged === true) return false;
  const cond = Number(wep.condition);
  if (Number.isFinite(cond) && cond <= 0) return false;
  if (isWornOutWeapon(item)) return false;
  return Number(wep.minDamage) >= 0.9;
}

export function isCleanBandage(item) {
  if (!item || !item.medical || item.medical.canBandage !== true) return false;
  const fullType = String(item.fullType || "");
  if (/Dirty/i.test(fullType)) return false;
  const bodyLoc = String(item.clothing && item.clothing.bodyLocation || "");
  if (/bandage/i.test(bodyLoc)) return false;
  return true;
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
  if (!fluid || item.equipped === true) return false;
  if (fluid.poisonous === true || fluid.tainted === true) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  if (fluid.cleanWater === true || fluid.waterSource === true) return true;
  const blob = String(item.fullType || "") + " " + String(fluid.primary || "") + " " + String(item.name || "");
  return DRINK_HINT.test(blob);
}

export function isWaterContainer(item) {
  const fluid = item && item.fluid;
  if (!fluid || item.equipped === true) return false;
  if (fluid.poisonous === true) return false;
  return Number(fluid.capacity) >= 0.5;
}

export function isWearableBag(item) {
  const bag = item && item.bag;
  if (!bag) return false;
  if (Number(bag.capacity) < 5) return false;
  const canEquip = bag.canBeEquipped;
  if (typeof canEquip === "string" && canEquip !== "") return true;
  if (canEquip === true) return true;
  const loc = String(item.clothing && item.clothing.bodyLocation || "");
  return /back|shoulder/i.test(loc);
}

export function bagCapacityOf(item) {
  const bag = item && item.bag;
  return bag ? Number(bag.capacity) || 0 : 0;
}

export function currentBackBag(raw) {
  const stateBag = raw && raw.state && raw.state.backBag;
  let equippedBest = null;
  for (const item of inventoryItems(raw)) {
    if (!item || item.equipped !== true || !isWearableBag(item)) continue;
    if (equippedBest === null || bagCapacityOf(item) > bagCapacityOf(equippedBest)) {
      equippedBest = item;
    }
  }
  if (equippedBest !== null) {
    return {
      id: equippedBest.id,
      name: equippedBest.name,
      key: equippedBest.bag.key || ("inv:" + equippedBest.id),
      capacity: bagCapacityOf(equippedBest),
      weightReduction: Number(equippedBest.bag.weightReduction) || 0,
    };
  }
  if (stateBag && typeof stateBag === "object" && Number(stateBag.capacity) >= 5) {
    return {
      id: stateBag.id || null,
      name: stateBag.name || "背包",
      key: stateBag.key || (stateBag.id ? "inv:" + stateBag.id : null),
      capacity: Number(stateBag.capacity),
      weightReduction: Number(stateBag.weightReduction) || 0,
    };
  }
  return null;
}

export function isShoesItem(item) {
  const clothing = item && item.clothing;
  if (!clothing) return false;
  if (!/shoes/i.test(String(clothing.bodyLocation || ""))) return false;
  const cond = Number(clothing.condition);
  return !Number.isFinite(cond) || cond > 0;
}

export function isTearableGarment(item) {
  if (!item || typeof item !== "object") return false;
  const rip = item.rippable;
  const ripWorn = item.rippableWorn;
  const hasEngineMark =
    rip === true || ripWorn === true ||
    (typeof rip === "string" && rip !== "") ||
    (typeof ripWorn === "string" && ripWorn !== "");
  if (!hasEngineMark) return false;
  const loc = String(item.clothing && item.clothing.bodyLocation || "");
  if (/bandage|shoes|socks|belt/i.test(loc)) return false;
  const blob = String(item.fullType || "") + " " + String(item.name || "");
  if (TEAR_REJECT.test(blob)) return false;
  const clothing = item.clothing;
  // Dirty or bloody garments tear into dirty rags which bandage refuses.
  if (clothing && (Number(clothing.dirtiness) >= 50 || Number(clothing.bloodLevel) >= 50)) return false;
  return true;
}

export function makeLootContext(raw) {
  const myBag = currentBackBag(raw);
  const curWep = equippedMeleeWeapon(raw);
  let cleanBandages = 0;
  let waterBottles = 0;
  let bestGunDamage = 0;
  for (const entry of inventoryItems(raw)) {
    if (isCleanBandage(entry)) cleanBandages += 1;
    if (isWaterContainer(entry)) waterBottles += 1;
    const wep = entry && entry.weapon;
    if (wep && wep.ranged === true) {
      const cond = Number(wep.condition);
      const usable = !(Number.isFinite(cond) && cond <= 0) &&
        weaponConditionRatio(entry) >= WEAPON_MIN_CONDITION_RATIO;
      const dmg = Number(wep.maxDamage) || 0;
      if (usable && dmg > bestGunDamage) bestGunDamage = dmg;
    }
  }
  const shoesCond = Number(raw && raw.state && raw.state.shoesCondition);
  const carried = bestCarriedMeleeWeapon(raw);
  return {
    myBagCap: myBag ? myBag.capacity : 0,
    curWeaponScore: curWep ? weaponScore(curWep) : 0,
    curWeaponWorn: curWep ? isWornOutWeapon(curWep) : false,
    bestCarriedScore: carried ? carried.score : 0,
    bestGunDamage,
    cleanBandages,
    waterBottles,
    needShoes: !Number.isFinite(shoesCond) || shoesCond < 8,
  };
}

// 档位与优先级（数字越小越先被搬走，比较用 priority 从大到小排序）：
//   bag 100 > weapon 90 > gun 88 > ammo 86 > bandage 82 > medkit 80 > rag 78 > medical 76 > shoes 74
//   > drink 65 > food 60 > bottle 45
// gun / ammo / medkit / rag 四档是第 69 代新增的，全部插在已有档位之间，不改动任何旧档的判据与优先级。
export function lootGrade(item, raw, precomputed) {
  if (!item || typeof item !== "object") return null;
  const ctxInfo = precomputed || makeLootContext(raw);
  const wornOut = isWornOutWeapon(item);
  if (isWearableBag(item) && bagCapacityOf(item) > ctxInfo.myBagCap) {
    return { tier: "bag", priority: 100, score: bagCapacityOf(item) };
  }
  const candScore = wornOut ? 0 : weaponScore(item);
  // A nearly broken weapon is worse than bare hands: leave it exactly where it lies.
  // 门槛对齐 isViableWeapon：只要比手上这把明显更好就带走，不再要求绝对伤害。
  const needScore = ctxInfo.curWeaponWorn
    ? Math.max(VIABLE_WEAPON_SCORE * 0.9, ctxInfo.curWeaponScore * 0.9)
    : Math.max(VIABLE_WEAPON_SCORE, ctxInfo.curWeaponScore * 1.08);
  // 捡武器的前提是它真的能打：够不着的一律不算「值得捡」，哪怕分刚好过线。
  const usableWeapon = !wornOut && hasUsableReach(item);
  if (usableWeapon && candScore > needScore && candScore > ctxInfo.bestCarriedScore) {
    return { tier: "weapon", priority: 90, score: candScore };
  }
  // 远程武器：只判「值得捡」，不判「该拿在手上」。手上还是要攥着近战武器（战斗反射只认近战），
  // 枪先背回家再按手册「拆盒 → 取弹匣 → 压弹 → 插回弹匣」的流程装弹。
  if (isRangedWeapon(item)) {
    const gunDmg = Number(item.weapon.maxDamage) || 0;
    const carriedGun = Number.isFinite(ctxInfo.bestGunDamage)
      ? ctxInfo.bestGunDamage
      : bestCarriedRangedDamage(raw);
    if (gunDmg > carriedGun) {
      return { tier: "gun", priority: 88, score: gunDmg };
    }
  }
  // 弹药：盒子或散装单发，重量很小，但是枪能不能变成武器的唯一前提。
  if (isAmmoItem(item) && Number(item.weight) <= 2.0) {
    return { tier: "ammo", priority: 86, score: 1 };
  }
  if (isCleanBandage(item) && ctxInfo.cleanBandages < 6) {
    return { tier: "bandage", priority: 82, score: Number(item.medical.bandagePower) || 1 };
  }
  // 急救箱：干净敷料见底时，一个箱子常常等于好几条绷带 + 消毒酒精。
  if (ctxInfo.cleanBandages === 0 && isMedkitItem(item)) {
    return { tier: "medkit", priority: 80, score: 1 };
  }
  // 可撕布条：干净敷料少于 2 条时，布草是唯一能自己造出干净敷料的来源（本代实测就靠它从 0 变有）。
  if (ctxInfo.cleanBandages < 2 && isRagSource(item)) {
    return { tier: "rag", priority: 78, score: 1 };
  }
  const blob = String(item.fullType || "") + " " + String(item.name || "");
  if (MEDICAL_EXTRA.test(blob) && Number(item.weight) <= 1.2) {
    return { tier: "medical", priority: 76, score: 1 };
  }
  if (isShoesItem(item) && ctxInfo.needShoes) {
    return { tier: "shoes", priority: 74, score: Number(item.clothing.condition) || 10 };
  }
  if (isSafeDrink(item) && Number(item.weight) <= 2.0) {
    return { tier: "drink", priority: 65, score: Number(item.fluid.amount) || 0.5 };
  }
  if (isSafeFood(item) && Number(item.weight) <= 1.5) {
    const fill = Math.abs(Number(item.food.hungerChange) || 0);
    if (fill >= 0.08) {
      const sealedBonus = item.food.sealed === true ? 0.3 : 0;
      return { tier: "food", priority: 60, score: fill + sealedBonus };
    }
  }
  if (isWaterContainer(item) && Number(item.fluid.capacity) >= 1.0 && Number(item.weight) <= 0.6) {
    if (ctxInfo.waterBottles < 2) return { tier: "bottle", priority: 45, score: Number(item.fluid.capacity) };
  }
  return null;
}
