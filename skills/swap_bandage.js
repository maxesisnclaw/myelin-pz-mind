/**
 * Coroutine skill: take off a spent or bloody bandage.
 *
 * 现场链路（一步步试出来的）：
 *  - 绷带在游戏里是「穿在身上的衣物」，对象名 Base.Bandage_LeftFoot / ..._Blood，
 *    带 clothing.bodyLocation = base:bandage，equipped = true。
 *  - bandage() 对已经包好的伤口一律回 no_wounds —— 它只负责「给未包扎的伤口上药」，
 *    不会帮你换掉旧绷带。
 *  - 换掉旧绷带的正确入口是菜单的「解除装备」：
 *    ISInventoryPaneContextMenu.onUnEquip，常见索引 [1]。
 *  - 索引会漂，所以这里逐个候选路径试，全部用 expectFn 挡着，
 *    只有真执行了 onUnEquip 才算动手，绝不误触「穿上」或「撕开衣服」。
 *
 * 什么时候该脱：绷带寿命耗尽（bandageLife <= 0.1）或已脏（bandageDirty）。
 * 注意：脱掉之前先确认伤口已经不需要覆盖 —— 还在流血就别脱。
 */

export const SKILL_META = {
  name: "swap_bandage",
  description: "Remove spent or bloody bandages from the body; refuses when a wound is still bleeding.",
  params: {
    force: "remove bandages even if bandageLife is still high (default false)",
    tries: "menu path attempts per bandage (default 4)"
  }
};

const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const UNEQUIP_PATHS = [[1], [2], [0], [3], [4]];

function injuriesOf(raw) {
  const state = (raw || {}).state || {};
  return Array.isArray(state.injuries) ? state.injuries : [];
}

function stillBleeding(raw) {
  return injuriesOf(raw).some((wound) => wound.bleeding === true && wound.bandaged !== true);
}

/** 身上所有该脱的绷带。 */
function spentBandages(raw, force) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  const out = [];
  for (const item of items) {
    if (item.equipped !== true) continue;
    const type = String(item.fullType || "");
    const isBandage = type.indexOf("Bandage") >= 0 || type.indexOf("bandage") >= 0;
    if (!isBandage) continue;
    if (force === true) {
      out.push(item);
      continue;
    }
    const bloodied = type.indexOf("Blood") >= 0;
    if (bloodied) out.push(item);
  }
  return out;
}

/** 伤口上是否还挂着寿命耗尽的绷带。 */
function exhaustedBandage(raw) {
  for (const wound of injuriesOf(raw)) {
    if (wound.bandaged !== true) continue;
    const life = Number(wound.bandageLife);
    if (Number.isFinite(life) && life <= 0.1) return wound;
  }
  return null;
}

export function* run(params, ctx) {
  const options = params || {};
  const force = options.force === true;
  const tries = Math.max(1, Math.round(Number(options.tries) || 4));

  const raw = ctx.raw() || {};

  if (stillBleeding(raw)) {
    return ctx.done("伤口还在流血，先别拆绷带");
  }

  const target = spentBandages(raw, force);
  const exhausted = exhaustedBandage(raw);
  if (target.length === 0 && !exhausted) {
    return ctx.done("身上没有需要更换的绷带");
  }

  let removed = 0;
  for (const item of target) {
    let done = false;
    for (const path of UNEQUIP_PATHS.slice(0, tries)) {
      const result = yield ctx.call("interact_invoke", {
        target: { kind: "item", itemId: item.id },
        path: path,
        expectFn: UNEQUIP_FN
      });
      if (!result || result.ok !== true) continue;

      // 回读：这个 id 还在身上并且仍 equipped 吗？
      const after = ctx.raw() || {};
      const now = lib
        .asList(((after.inventory || {}).items))
        .find((entry) => Number(entry.id) === Number(item.id));
      if (!now || now.equipped !== true) {
        done = true;
        break;
      }
    }
    if (done) {
      removed += 1;
      yield ctx.emit("拆下旧绷带", "act");
    }
  }

  if (removed === 0) {
    return ctx.done("旧绷带没能拆下来，还挂在身上");
  }
  return ctx.done("拆下 " + removed + " 条用过的绷带");
}
