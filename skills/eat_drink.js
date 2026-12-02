/**
 * Coroutine skill: eat and drink what you are carrying.
 *
 * 现场踩过的坑，全部写进代码里：
 *
 *  1) interact_invoke 的 path 是「右键菜单的整数索引」，不是名字。同一索引换到别的物品上
 *     意义就变了 —— 曾经在牛奶上按 [1] 结果把牛奶当武器握手里。
 *  2) expectFn 要写完整函数名（ISInventoryPaneContextMenu.onDrinkFluid）；
 *     传一个永远匹配不上的名字可以当「探针」，409 会报出真实的 fn 和 label 而不触发动作。
 *  3) 判定「吃到了没」不能只比前后两次快照的 hunger。
 *     刚才吃掉一整块 1560 卡火腿、饥饿已经归零，却回报「什么都没吃」——
 *     因为进食是异步动作，4Hz 快照还没轮到，两次读数一样就被判成失败。
 *     现在以两个独立证据为准：食物是否从背包消失，或饥饿/口渴是否真的下降。
 *  4) 吃到饱就该停：只吃「溢出一小部分」的那件，不要一块 1560 卡的火腿砸在 0.13 的饥饿上。
 *  5) 【本版修的】安全过滤不能只看 rotten / burnt。
 *     一块「鲑鱼肉 (新鲜, 未烹饪)」rotten=false、burnt=false、270 卡，于是被判成可吃 ——
 *     上一轮只是运气好：调用方传了 minCalories=275 才把它挡在门外。
 *     现在 food.dangerousUncooked === true 且没煮过（cooked !== true）的一律排除；
 *     并且挑食时按「熟食/罐头/即食 → 不明 → 生食」分档，生食永远排最后。
 *     「全都超 cap 就吃最小那件」这条退路也先过同一道安全门，绝不会退到生肉上。
 */

export const SKILL_META = {
  name: "eat_drink",
  description: "Eat carried food and drink carried fluids via the context menu, confirming by inventory and vitals.",
  params: {
    mode: "eat, drink, or both (default both)",
    hungerThreshold: "only eat when hunger is at least this high (default 0.15)",
    thirstThreshold: "only drink when thirst is at least this high (default 0.15)",
    maxItems: "attempt at most this many items (default 4)",
    minCalories: "skip foods below this many calories (default 0)",
    maxCalories: "prefer foods at or below this many calories; 0 means no cap (default 900)"
  }
};

const EAT_PATHS = [[1, 1], [1, 0], [2, 1], [2, 0], [0]];
const DRINK_PATHS = [[3, 1], [2, 1], [3, 0], [1, 1], [0]];
const EAT_FN = "ISInventoryPaneContextMenu.onEatItems";
const DRINK_FN = "ISInventoryPaneContextMenu.onDrinkFluid";

// 即食程度分档：数字越小越先吃。
const READY = 0; // 熟食、罐头（sealed）、本来就即食的东西
const UNKNOWN = 1; // 没写 cooked 字段的零食之类，默认当作能吃
const RAW = 2; // 需要烹饪 / 危险生食，只有没别的选择时才轮到它

function vitalsOf(raw) {
  const state = (raw || {}).state || {};
  return {
    hunger: Number(state.hunger) || 0,
    thirst: Number(state.thirst) || 0
  };
}

function carried(raw) {
  return lib.asList((raw || {}).inventory && raw.inventory.items);
}

function stillCarried(raw, id) {
  return carried(raw).some((item) => Number(item.id) === Number(id));
}

function caloriesOf(item) {
  return Number((item.food || {}).calories) || 0;
}

/** 危险的生食：标注了 dangerousUncooked，而且没有被烹饪过。 */
function isDangerousRaw(food) {
  if (!food) return false;
  return food.dangerousUncooked === true && food.cooked !== true;
}

/**
 * 这件的食物属性是否「不安全」——不看热量，只看吃了会不会出事。
 * 排除：腐烂、烧焦、有毒、被污染、未烹饪的危险生食。
 */
function unsafeFood(item) {
  const food = item && item.food;
  if (!food) return true;
  if (food.rotten === true || food.burnt === true) return true;
  if (food.poison === true || food.tainted === true) return true;
  if (isDangerousRaw(food)) return true;
  return false;
}

function edible(item, minCalories) {
  if (!item || !item.food) return false;
  if (item.equipped === true) return false;
  if (unsafeFood(item)) return false;
  return caloriesOf(item) >= minCalories;
}

function drinkable(item) {
  if (!item || item.equipped === true) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  if (fluid.poisonous === true) return false;
  return (Number(fluid.amount) || 0) > 0;
}

/** 即食程度：熟食/罐头 0，不明 1，需要烹饪或危险生食 2。 */
function readyRank(item) {
  const food = (item && item.food) || {};
  if (food.cooked === true || food.sealed === true) return READY;
  if (isDangerousRaw(food) || food.cooked === false) return RAW;
  return UNKNOWN;
}

/** 先按即食程度分档，同档里热量小的在前（方便挑「刚好够」的那件）。 */
function byPreference(a, b) {
  const rankDelta = readyRank(a) - readyRank(b);
  if (rankDelta !== 0) return rankDelta;
  return caloriesOf(a) - caloriesOf(b);
}

/**
 * 挑一件「刚好够」的：在最好的那一档里，选热量不超过 cap 的最大一件，避免浪费。
 * cap 为 0 表示不设上限。
 * 全都超 cap 时退而吃最小的那件 —— 但退路同样先过安全门，且优先非生食。
 */
function pickFood(candidates, cap) {
  const safe = (candidates || []).filter((item) => !unsafeFood(item));
  if (safe.length === 0) return null;

  const ranked = safe.slice().sort(byPreference);
  const capNum = Number(cap) || 0;
  const under = capNum > 0 ? ranked.filter((item) => caloriesOf(item) <= capNum) : [];

  if (under.length > 0) {
    const bestRank = readyRank(under[0]);
    const group = under.filter((item) => readyRank(item) === bestRank);
    return group[group.length - 1];
  }

  // 全都超 cap：吃最小的那件，但绝不退到生食上。
  const notRaw = ranked.filter((item) => readyRank(item) < RAW);
  const pool = (notRaw.length > 0 ? notRaw : ranked)
    .slice()
    .sort((a, b) => caloriesOf(a) - caloriesOf(b));
  return pool[0];
}

export function* run(params, ctx) {
  const options = params || {};
  const mode = String(options.mode || "both").toLowerCase();
  const hungerThreshold = options.hungerThreshold === undefined ? 0.15 : Number(options.hungerThreshold);
  const thirstThreshold = options.thirstThreshold === undefined ? 0.15 : Number(options.thirstThreshold);
  const maxItems = Number(options.maxItems) || 4;
  const minCalories = Number(options.minCalories) || 0;
  const maxCalories = options.maxCalories === undefined ? 900 : Number(options.maxCalories);

  const wantEat = mode === "both" || mode === "eat";
  const wantDrink = mode === "both" || mode === "drink";

  let attempts = 0;
  const spoken = [];

  // ---- 喝 ----
  if (wantDrink) {
    const before = vitalsOf(ctx.raw() || {});
    if (before.thirst >= thirstThreshold) {
      const fluids = carried(ctx.raw() || {}).filter(drinkable);
      for (const item of fluids) {
        if (attempts >= maxItems) break;
        attempts += 1;
        const name = String(item.name || item.fullType || "液体");
        let confirmed = false;
        for (const path of DRINK_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: item.id },
            path: path,
            expectFn: DRINK_FN
          });
          if (!result || result.ok !== true) continue;
          const after = ctx.raw() || {};
          const now = vitalsOf(after);
          // 两个证据任一成立即可：口渴下降，或容器空了/消失。
          if (now.thirst < before.thirst - 1e-6 || !stillCarried(after, item.id)) {
            confirmed = true;
          }
          break;
        }
        if (confirmed) {
          yield ctx.emit("喝了 " + name, "gain");
          spoken.push("喝了" + name);
        }
        if (vitalsOf(ctx.raw() || {}).thirst < thirstThreshold) break;
      }
    }
  }

  // ---- 吃 ----
  if (wantEat) {
    const startHunger = vitalsOf(ctx.raw() || {}).hunger;
    if (startHunger >= hungerThreshold) {
      const cap = hungerThreshold > 0 ? (startHunger / hungerThreshold) * 900 : maxCalories;

      // 背包里有危险生食就先说明白：别指望它，得先有火。
      const blocked = carried(ctx.raw() || {})
        .filter((item) => item && item.food && isDangerousRaw(item.food))
        .map((item) => String(item.name || item.fullType || "生食"));
      if (blocked.length > 0) {
        yield ctx.emit("生的 " + blocked.join("、") + " 不能直接吃", "warn");
      }

      while (attempts < maxItems) {
        const raw = ctx.raw() || {};
        const hunger = vitalsOf(raw).hunger;
        if (hunger < hungerThreshold) break;

        const available = carried(raw).filter((item) => edible(item, minCalories));
        const pick = pickFood(available, cap > 0 ? Math.max(300, cap) : maxCalories);
        if (!pick) break;

        attempts += 1;
        const name = String(pick.name || pick.fullType || "食物");
        let confirmed = false;

        for (const path of EAT_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: pick.id },
            path: path,
            expectFn: EAT_FN
          });
          if (!result || result.ok !== true) continue;
          const after = ctx.raw() || {};
          const now = vitalsOf(after);
          // 【关键】食物从背包消失也是成功证据，别只看数值。
          if (now.hunger < hunger - 1e-6 || !stillCarried(after, pick.id)) {
            confirmed = true;
          } else {
            // 动作可能还在走，再等一次机会复核。
            const later = ctx.raw() || {};
            if (!stillCarried(later, pick.id) || vitalsOf(later).hunger < hunger - 1e-6) {
              confirmed = true;
            }
          }
          break;
        }

        if (confirmed) {
          yield ctx.emit("吃了 " + name, "gain");
          spoken.push("吃了" + name);
        } else {
          yield ctx.emit("咬了 " + name + " 但没生效", "warn");
          break;
        }
      }
    }
  }

  const final = vitalsOf(ctx.raw() || {});
  const tail = "饥饿 " + final.hunger.toFixed(2) + " 口渴 " + final.thirst.toFixed(2);
  if (spoken.length === 0) return ctx.done("这轮没吃成，" + tail);
  return ctx.done(spoken.join("、") + "，" + tail);
}
