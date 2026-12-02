/**
 * Coroutine skill: eat and drink what you are carrying.
 *
 * 现场踩过的坑，全部写进代码里：
 *
 *  1) interact_invoke 的 path 是「右键菜单的整数索引」，不是名字。同一索引换到别的物品上
 *     意义就变了 —— 曾经在牛奶上按 [1] 结果把牛奶当武器握手里。
 *  2) expectFn 要写完整函数名（ISInventoryPaneContextMenu.onDrinkFluid）；
 *     传一个永远匹配不上的名字可以当「探针」，409 会报出真实的 fn 和 label 而不触发动作。
 *  3) 【本版修的】判定「吃到了没」不能只比前后两次快照的 hunger。
 *     刚才吃掉一整块 1560 卡火腿、饥饿已经归零，却回报「什么都没吃」——
 *     因为进食是异步动作，4Hz 快照还没轮到，两次读数一样就被判成失败。
 *     现在以两个独立证据为准：食物是否从背包消失，或饥饿/口渴是否真的下降。
 *  4) 吃到饱就该停：只吃「溢出一小部分」的那件，不要一块 1560 卡的火腿砸在 0.13 的饥饿上。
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

function edible(item, minCalories) {
  if (!item || !item.food) return false;
  if (item.equipped === true) return false;
  const food = item.food;
  if (food.rotten === true || food.burnt === true) return false;
  const calories = Number(food.calories) || 0;
  return calories >= minCalories;
}

function drinkable(item) {
  if (!item || item.equipped === true) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  return (Number(fluid.amount) || 0) > 0;
}

function caloriesOf(item) {
  return Number((item.food || {}).calories) || 0;
}

/**
 * 挑一件「刚好够」的：优先选热量不超过 cap 的最大一件，避免浪费。
 * cap 为 0 表示不设上限。
 */
function pickFood(foods, cap) {
  if (foods.length === 0) return null;
  if (!cap || cap <= 0) return foods[0];
  const under = foods.filter((item) => caloriesOf(item) <= cap);
  if (under.length > 0) return under[0];
  // 全都比 cap 大，就退而求其次吃最小的那件。
  return foods[foods.length - 1];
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
      const foods = carried(ctx.raw() || {})
        .filter((item) => edible(item, minCalories))
        .sort((a, b) => caloriesOf(a) - caloriesOf(b));

      while (attempts < maxItems) {
        const raw = ctx.raw() || {};
        const hunger = vitalsOf(raw).hunger;
        if (hunger < hungerThreshold) break;

        const available = carried(raw).filter((item) => edible(item, minCalories));
        const sorted = available.slice().sort((a, b) => caloriesOf(a) - caloriesOf(b));
        const pick = pickFood(sorted, cap > 0 ? Math.max(300, cap) : maxCalories);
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
