/**
 * 背包只有 12 公斤，而一罐胡萝卜只有 10.5 卡。
 * 搜刮时按密度排序是对的，可一旦这些「占重量不顶饿」的东西先被塞进来，
 * 后面真正高热量的大米、火腿就挤不进去了。这个技能负责把包袱卸掉。
 *
 * 规则：只扔食物，不扔手里的武器；能装水的容器只要里面有水就不扔（水比热量更难找）。
 */

export const SKILL_META = {
  name: "purge_dead_weight",
  description: "Drop carried food whose calories per kilogram is below a floor, leaving room for dense calories.",
  params: {
    minDensity: "calories per kilogram below which carried food gets dropped (default 400)",
    keepWater: "never drop a container that currently holds drinkable fluid (default true)"
  }
};

export function* run(params, ctx) {
  const options = params || {};
  const minDensity = options.minDensity === undefined ? 400 : Number(options.minDensity);
  const keepWater = options.keepWater !== false;

  const raw = ctx.raw() || {};
  const items = lib.asList((raw.inventory || {}).items);

  const dropped = [];
  let freed = 0;

  for (const item of items) {
    if (!item.food) continue;
    if (item.equipped === true) continue;
    if (lib.densityOf(item) >= minDensity) continue;
    if (keepWater && lib.fluidOf(item) > 0) continue;

    const result = yield ctx.call("transfer_item", {
      itemId: item.id,
      from: "inventory",
      to: "floor"
    });
    if (result && result.ok === true) {
      dropped.push(String(item.name));
      freed += lib.weightOf(item);
      yield ctx.emit("放下 " + String(item.name), "act");
    }
  }

  if (dropped.length === 0) return ctx.done("背包里没有拖后腿的粮食");
  return ctx.done("扔下 " + dropped.length + " 样低热量食物，腾出 " + freed.toFixed(1) + " 公斤");
}
