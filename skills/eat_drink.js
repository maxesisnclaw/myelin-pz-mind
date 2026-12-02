/**
 * Coroutine skill: eat and drink what you are already carrying.
 *
 * 现场踩过的坑，全部写进代码里：
 *  1) interact_invoke 的 path 是「右键菜单的整数索引」，不是名字。桃子的吃法在 [1,1]，
 *     但同一个索引换到牛奶身上就成了「装备[右手]」—— 曾把牛奶当武器握在手里。
 *     所以这里的做法是：在候选路径里逐个尝试，用 expectFn 挡着，只有真的执行了
 *     ISEatFoodAction / ISDrinkFluidAction 才算成功，绝不把「把食物装备了」当成吃过。
 *  2) expectFn 要写完整的函数名（ISInventoryPaneContextMenu.onDrinkFluid），
 *     写成 "Drink" 永远匹配不上。
 *  3) 吃完要回读真实饥饿/口渴值，菜单接受了不等于数值动了。
 *
 * 菜单项的常见位置（宽松候选，宁可试多一次也不猜死）：
 *   吃：[1,1]、[1,0]、[2,1]、[2,0]、[0]
 *   喝：[3,1]、[2,1]、[3,0]、[1,1]、[0]
 */

export const SKILL_META = {
  name: "eat_drink",
  description: "Eat carried food and drink carried fluids using the game context menu, re-reading hunger/thirst to confirm.",
  params: {
    mode: "eat, drink, or both (default both)",
    hungerThreshold: "only eat when hunger is at least this high (default 0.15)",
    thirstThreshold: "only drink when thirst is at least this high (default 0.15)",
    maxItems: "attempt at most this many items (default 4)",
    minCalories: "prefer foods with at least this many calories (default 0)"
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

/** 可吃：有 food 段、不是腐烂/烧焦、没被当成武器拿在手上。 */
function edible(item, minCalories) {
  if (!item || !item.food) return false;
  if (item.equipped === true) return false;
  const food = item.food;
  if (food.rotten === true || food.burnt === true) return false;
  const calories = Number(food.calories) || 0;
  return calories >= minCalories;
}

/** 可喝：容器里有东西（奶、水都算）。 */
function drinkable(item) {
  if (!item || item.equipped === true) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  return (Number(fluid.amount) || 0) > 0;
}

function caloriesOf(item) {
  return Number((item.food || {}).calories) || 0;
}

export function* run(params, ctx) {
  const options = params || {};
  const mode = String(options.mode || "both").toLowerCase();
  const hungerThreshold = options.hungerThreshold === undefined ? 0.15 : Number(options.hungerThreshold);
  const thirstThreshold = options.thirstThreshold === undefined ? 0.15 : Number(options.thirstThreshold);
  const maxItems = Number(options.maxItems) || 4;
  const minCalories = Number(options.minCalories) || 0;

  const wantEat = mode === "both" || mode === "eat";
  const wantDrink = mode === "both" || mode === "drink";

  let attempts = 0;
  const spoken = [];

  // ---- 喝 ----
  if (wantDrink) {
    const before = vitalsOf(ctx.raw() || {});
    if (before.thirst < thirstThreshold) {
      spoken.push("不渴");
    } else {
      const fluids = carried(ctx.raw() || {}).filter(drinkable);
      for (const item of fluids) {
        if (attempts >= maxItems) break;
        attempts += 1;
        const name = String(item.name || item.fullType || "液体");
        for (const path of DRINK_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: item.id },
            path: path,
            expectFn: DRINK_FN
          });
          if (!result || result.ok !== true) continue;
          // 回读：菜单接受了不算，数值要真的动。
          const after = vitalsOf(ctx.raw() || {});
          if (after.thirst < before.thirst - 1e-6) {
            yield ctx.emit("喝了 " + name, "gain");
            spoken.push("喝了" + name);
          } else {
            yield ctx.emit("喝了 " + name + " 但没解渴", "warn");
          }
          break;
        }
        const now = vitalsOf(ctx.raw() || {});
        if (now.thirst < thirstThreshold) break;
      }
    }
  }

  // ---- 吃 ----
  if (wantEat) {
    const before = vitalsOf(ctx.raw() || {});
    if (before.hunger < hungerThreshold) {
      spoken.push("不饿");
    } else {
      const foods = carried(ctx.raw() || {})
        .filter((item) => edible(item, minCalories))
        .sort((a, b) => caloriesOf(b) - caloriesOf(a));
      for (const item of foods) {
        if (attempts >= maxItems) break;
        attempts += 1;
        const name = String(item.name || item.fullType || "食物");
        let ate = false;
        for (const path of EAT_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: item.id },
            path: path,
            expectFn: EAT_FN
          });
          if (!result || result.ok !== true) continue;
          const after = vitalsOf(ctx.raw() || {});
          if (after.hunger < before.hunger - 1e-6) {
            yield ctx.emit("吃了 " + name, "gain");
            spoken.push("吃了" + name);
            ate = true;
          } else {
            yield ctx.emit("咬了 " + name + " 但没饱", "warn");
          }
          break;
        }
        if (!ate) continue;
        const now = vitalsOf(ctx.raw() || {});
        if (now.hunger < hungerThreshold) break;
      }
    }
  }

  const final = vitalsOf(ctx.raw() || {});
  const tail = "饥饿 " + final.hunger.toFixed(2) + " 口渴 " + final.thirst.toFixed(2);
  if (spoken.length === 0) return ctx.done("什么都没吃，" + tail);
  return ctx.done(spoken.join("、") + "，" + tail);
}
