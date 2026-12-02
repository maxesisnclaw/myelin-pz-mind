/**
 * Coroutine skill: eat and drink what you are carrying.
 *
 * 现场踩过的坑，全部写进代码里：
 *
 *  1) interact_invoke 的 path 是「右键菜单的整数索引」，不是名字。同一索引换到别的物品上
 *     意义就变了 —— 曾经在牛奶上按 [1] 结果把牛奶当武器握手里。
 *  2) expectFn 要写完整函数名（ISInventoryPaneContextMenu.onDrinkFluid）；
 *     传一个永远匹配不上的名字可以当「探针」，409 会报出真实的 fn 和 label 而不触发动作。
 *  3) 判定「吃到了没」不能只比前后两次快照的 hunger —— 进食是异步动作，4Hz 快照还没轮到，
 *     两次读数一样就被判成失败。要同时看「物品还在不在背包里」。
 *  4) 吃到饱就该停：只吃「溢出一小部分」的那件，不要一大份砸在很低的饥饿上。
 *  5) 安全过滤不能只看 rotten / burnt：dangerousUncooked === true 一律排除
 *     （生鲑鱼肉就是这样被判成可吃的，别再靠调用方传 minCalories 侥幸躲开）。
 *  6) 【修的 · 一】热量 ≠ 能填饱。豌豆罐头 calories=280，但 food.hungerChange = 0，
 *     吃下去饥饿一点不掉 —— 上一版把它当正餐吃掉，白费一轮还占着胃。
 *     现在只有 food.hungerChange < 0 的东西才算正餐；hungerChange >= 0（含没有该字段的）
 *     一律跳过，并在开吃前把这几件点名说明为什么不吃。
 *     挑选改成按「能降多少饥饿」算：在最好的即食档里，先找刚好够压住当前饥饿的那件，
 *     找不到就吃能降最多的一件，最多吃 maxItems 件。
 *  7) 【修的 · 二】「吃成了却报失败」。吃完后罐头变成空罐（Base.TinCanEmpty）、
 *     饥饿因为 hungerChange = 0 没动，上一版据此判失败并中断 —— 其实动作是成功的。
 *     现在生效证据是「目标物品消失」或「背包里多出一个空容器（名字里带 empty / 空）」，
 *     饥饿、口渴下降只当加分项，没下降也不影响判定。
 *  8) minCalories / maxCalories 两个参数只为兼容旧调用方保留，不再参与挑选。
 *  9) 【修的 · 三】**能不能吃 / 能不能喝，判据不在这个文件里**。
 *     本文件原先自带第三份口径（unsafeFood / drinkable）：drinkable 只看
 *     fluid.poisonous，tainted 的脏水照样张嘴；而 guard 那边还有第四份只看 amount > 0。
 *     现场结果就是「水 3 件」里两件是漂白剂和染发剂。
 *     现在一律复用 lib/value 的唯一条数：
 *       · 能吃 = lib.isEdibleFood（有位兜底 localEdibleFood，同口径）；
 *       · 能喝 = lib.isDrinkItem （有位兜底 localDrinkItem，同口径，含毒液判断）；
 *       · equipped === true 的东西仍然排除（穿身上的衣物不能拿来吃喝）。
 *     「能不能填饱」（hungerChange < 0）是本技能自己的事，留在本文件，不往 lib 里塞。
 */

export const SKILL_META = {
  name: "eat_drink",
  description:
    "Eat carried food and drink carried fluids via the context menu; edibility/drinkability come from lib/value, only foods with hungerChange < 0 count as a meal, and success is confirmed by the item vanishing or turning into an empty container.",
  params: {
    mode: "eat, drink, or both (default both)",
    hungerThreshold: "only eat when hunger is at least this high (default 0.15)",
    thirstThreshold: "only drink when thirst is at least this high (default 0.15)",
    maxItems: "attempt at most this many items (default 4)",
    minCalories: "legacy, kept for old callers, no longer used for picking food",
    maxCalories: "legacy, kept for old callers, no longer used for picking food"
  }
};

const EAT_PATHS = [[1, 1], [1, 0], [2, 1], [2, 0], [0]];
const DRINK_PATHS = [[3, 1], [2, 1], [3, 0], [1, 1], [0]];
const EAT_FN = "ISInventoryPaneContextMenu.onEatItems";
const DRINK_FN = "ISInventoryPaneContextMenu.onDrinkFluid";

// 即食程度分档：数字越小越先吃。
const READY = 0; // 熟食、罐头（sealed）、本来就即食的东西
const UNKNOWN = 1; // 没写 cooked 字段的零食之类，默认当作能吃
const RAW = 2; // 需要烹饪，只有没别的选择时才轮到它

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

function idSet(raw) {
  const set = {};
  for (const item of carried(raw)) {
    const id = Number(item && item.id);
    if (isFinite(id)) set[id] = true;
  }
  return set;
}

function stillCarried(raw, id) {
  const wanted = Number(id);
  return carried(raw).some((item) => Number(item && item.id) === wanted);
}

/** 背包里新出现的东西（上一帧没有的 id）。 */
function freshItems(beforeIds, raw) {
  return carried(raw).filter((item) => {
    if (!item) return false;
    const id = Number(item.id);
    return isFinite(id) && beforeIds[id] !== true;
  });
}

/**
 * 空容器残留：吃掉/喝完之后的空罐、空罐头皮、空瓶之类。
 * 判定只看名字，别拿热量或数量去猜。
 */
function isEmptyLeftover(item) {
  if (!item) return false;
  const blob = String(item.fullType || "") + " " + String(item.name || "");
  if (/empty/i.test(blob)) return true; // Base.TinCanEmpty / EmptyJar / EmptyBottle...
  if (String(item.name || "").indexOf("空") >= 0) return true;
  return false;
}

/** 食物能降多少饥饿（负数才有意义）。没有该字段的当 0：不明热量，不算正餐。 */
function hungerDelta(item) {
  const value = Number(((item || {}).food || {}).hungerChange);
  return isFinite(value) ? value : 0;
}

function caloriesOf(item) {
  return Number(((item || {}).food || {}).calories) || 0;
}

/** 能降饥饿 = 真正的正餐。hungerChange >= 0 只是垃圾热量。 */
function fillsHunger(item) {
  return !!item && !!item.food && hungerDelta(item) < 0;
}

/** 危险生食：标注了 dangerousUncooked（lib 的 isSafeFood 就是这么判的，与 cooked 无关）。 */
function isDangerousRaw(food) {
  if (!food) return false;
  return food.dangerousUncooked === true;
}

/* ── 判据：唯一口径在 lib/value.js（第 9 条）────────────────────── */

/**
 * 不能吃的原因：与 lib/value.isSafeFood 完全同口径的本地兜底。
 * 必须有 food 字段；dangerousUncooked / rotten / burnt / poison / tainted 一律不安全。
 * 只在 lib 里取不到函数时才被走到 —— 兜底自己发明第三种口径，就是上一轮的病根。
 */
function localSafeFood(item) {
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked === true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/** 能吃吗：先问 lib.isEdibleFood，取不到才用本地同口径兜底。 */
function safeFood(item) {
  if (!item) return false;
  if (typeof lib.isEdibleFood === "function") return lib.isEdibleFood(item) === true;
  return localSafeFood(item);
}

/** 能喝吗：先问 lib.isDrinkItem（毒液 / 空瓶 / 有 food 字段的都不算），取不到才用兜底。 */
function localDrinkItem(item) {
  if (!item) return false;
  if (item.food) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  // 漂白剂、染发剂（fluid.poisonous）和脏水（fluid.tainted）一律不算「有水」。
  if (fluid.poisonous === true || fluid.tainted === true) return false;
  return true;
}

function drinkable(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (typeof lib.isDrinkItem === "function") return lib.isDrinkItem(item) === true;
  return localDrinkItem(item);
}

/** 候选：没穿在身上的、lib 说能吃的。能不能填饱另外再判。 */
function eatCandidate(item) {
  if (!item || !item.food) return false;
  if (item.equipped === true) return false;
  return safeFood(item);
}

/** 即食程度：熟食/罐头 0，不明 1，需要烹饪 2。 */
function readyRank(item) {
  const food = (item && item.food) || {};
  if (food.cooked === true || food.sealed === true) return READY;
  if (isDangerousRaw(food) || food.cooked === false) return RAW;
  return UNKNOWN;
}

/** 能降的饥饿量（正数）。 */
function fillPower(item) {
  const delta = hungerDelta(item);
  return delta < 0 ? -delta : 0;
}

/**
 * 挑一件正餐：先按即食档分，档内先找「刚好够压住当前饥饿」的最小份，
 * 找不到就吃能降最多的一件（最多还会吃 maxItems 件）。
 */
function pickFilling(filling, hunger) {
  if (!filling || filling.length === 0) return null;
  const sorted = filling.slice().sort((a, b) => {
    const rankDelta = readyRank(a) - readyRank(b);
    if (rankDelta !== 0) return rankDelta;
    return fillPower(a) - fillPower(b);
  });
  const bestRank = readyRank(sorted[0]);
  const group = sorted.filter((item) => readyRank(item) === bestRank);
  const want = hunger > 0 ? hunger : 0;
  for (const item of group) {
    if (fillPower(item) >= want) return item;
  }
  return group[group.length - 1];
}

function nameOf(item, fallback) {
  return String((item && (item.name || item.fullType)) || fallback || "东西");
}

export function* run(params, ctx) {
  const options = params || {};
  const mode = String(options.mode || "both").toLowerCase();
  const hungerThreshold = options.hungerThreshold === undefined ? 0.15 : Number(options.hungerThreshold);
  const thirstThreshold = options.thirstThreshold === undefined ? 0.15 : Number(options.thirstThreshold);
  const maxItems = Number(options.maxItems) || 4;

  const wantEat = mode === "both" || mode === "eat";
  const wantDrink = mode === "both" || mode === "drink";

  let attempts = 0;
  const spoken = [];

  // ---- 喝 ----
  if (wantDrink) {
    const beforeRaw = ctx.raw() || {};
    const before = vitalsOf(beforeRaw);
    if (before.thirst >= thirstThreshold) {
      const beforeIds = idSet(beforeRaw);
      // drinkable 只认 lib.isDrinkItem：漂白剂 / 染发剂 / 脏水根本进不来这支队伍。
      const fluids = carried(beforeRaw).filter(drinkable);
      for (const item of fluids) {
        if (attempts >= maxItems) break;
        attempts += 1;
        const name = nameOf(item, "液体");
        let confirmed = false;
        for (const path of DRINK_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: item.id },
            path: path,
            expectFn: DRINK_FN
          });
          if (!result || result.ok !== true) continue;
          // 生效证据：口渴下降、容器消失、或多出一个空容器。
          for (let i = 0; i < 3; i += 1) {
            const after = ctx.raw() || {};
            if (vitalsOf(after).thirst < before.thirst - 1e-6) {
              confirmed = true;
            } else if (!stillCarried(after, item.id)) {
              confirmed = true;
            } else if (freshItems(beforeIds, after).some(isEmptyLeftover)) {
              confirmed = true;
            }
            if (confirmed) break;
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
    const startRaw = ctx.raw() || {};
    const startHunger = vitalsOf(startRaw).hunger;
    if (startHunger >= hungerThreshold) {
      // 背包里有危险生食就先说明白：别指望它，得先有火。
      const blocked = carried(startRaw)
        .filter((item) => item && item.food && isDangerousRaw(item.food))
        .map((item) => nameOf(item, "生食"));
      if (blocked.length > 0) {
        yield ctx.emit("生的 " + blocked.join("、") + " 不能直接吃", "warn");
      }

      // 只加热量、不降饥饿的东西，点名说出来，然后一次都不碰。
      const junkSeen = {};
      while (attempts < maxItems) {
        const raw = ctx.raw() || {};
        const beforeIds = idSet(raw);
        const hunger = vitalsOf(raw).hunger;
        if (hunger < hungerThreshold) break;

        const foods = carried(raw).filter(eatCandidate);
        for (const item of foods) {
          if (fillsHunger(item)) continue;
          const name = nameOf(item, "食物");
          if (junkSeen[name] === true) continue;
          junkSeen[name] = true;
          const cal = caloriesOf(item);
          yield ctx.emit(
            name + " 降不了饥饿（饥饿变化 " + hungerDelta(item).toFixed(2) + "，只有 " + cal + " 卡），跳过",
            "warn"
          );
        }

        const filling = foods.filter(fillsHunger);
        if (filling.length === 0) {
          if (Object.keys(junkSeen).length > 0) {
            yield ctx.emit("背包里没有真能压饿的食物", "warn");
          }
          break;
        }

        const pick = pickFilling(filling, hunger);
        if (!pick) break;

        attempts += 1;
        const name = nameOf(pick, "食物");
        let confirmed = false;
        let evidence = "";

        for (const path of EAT_PATHS) {
          const result = yield ctx.call("interact_invoke", {
            target: { kind: "item", itemId: pick.id },
            path: path,
            expectFn: EAT_FN
          });
          if (!result || result.ok !== true) continue;
          // 生效证据：目标消失、或被替换成空容器；饥饿下降只是加分项。
          for (let i = 0; i < 3; i += 1) {
            const after = ctx.raw() || {};
            if (!stillCarried(after, pick.id)) {
              confirmed = true;
              evidence = "gone";
              break;
            }
            if (freshItems(beforeIds, after).some(isEmptyLeftover)) {
              confirmed = true;
              evidence = "empty";
              break;
            }
            if (vitalsOf(after).hunger < hunger - 1e-6) {
              confirmed = true;
              evidence = "hunger";
              break;
            }
          }
          break;
        }

        if (confirmed) {
          const nowHunger = vitalsOf(ctx.raw() || {}).hunger;
          const dropped = nowHunger < hunger - 1e-6;
          let line = "吃了 " + name;
          if (dropped) line += "，饥饿 " + hunger.toFixed(2) + "→" + nowHunger.toFixed(2);
          else if (evidence === "empty") line += "（剩个空容器，饥饿没动）";
          else if (evidence === "gone") line += "（饥饿没动）";
          yield ctx.emit(line, "gain");
          spoken.push("吃了" + name);
        } else {
          yield ctx.emit("咬了 " + name + " 但没看到生效", "warn");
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
