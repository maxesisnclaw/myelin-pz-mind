/**
 * 背包只有 12 公斤，而一罐胡萝卜只有 10.5 卡。
 * 搜刮时按密度排序是对的，可一旦这些「占重量不顶饿」的东西先被塞进来，
 * 后面真正高热量的大米、火腿就挤不进去了。这个技能负责把包袱卸掉。
 *
 * 规则：只扔食物，不扔手里的武器；能装水的容器只要里面有水就不扔（水比热量更难找）。
 * 注意：「丢地上」在桥里不是一个合法目标，必须扔进一个真实存在的容器，
 * 所以先找一个够得着、还有空位的箱子当临时寄存处。
 */

export const SKILL_META = {
  name: "purge_dead_weight",
  description: "Dump carried low-density food into a nearby container, leaving carrying room for dense calories.",
  params: {
    minDensity: "calories per kilogram below which carried food gets dumped (default 400)",
    keepWater: "never dump a container that currently holds drinkable fluid (default true)",
    maxDist: "how far to look for a dump container in tiles (default 5)"
  }
};

function hasRoom(box) {
  const capacity = Number(box.capacity);
  const count = Number(box.itemCount) || 0;
  if (!Number.isFinite(capacity) || capacity <= 0) return true;
  return count < capacity;
}

export function* run(params, ctx) {
  const options = params || {};
  const minDensity = options.minDensity === undefined ? 400 : Number(options.minDensity);
  const keepWater = options.keepWater !== false;
  const maxDistance = Number(options.maxDist) || 5;

  const raw = ctx.raw() || {};
  const items = lib.asList((raw.inventory || {}).items);
  const junk = items.filter((item) => {
    if (!item.food) return false;
    if (item.equipped === true) return false;
    if (lib.densityOf(item) >= minDensity) return false;
    if (keepWater && lib.fluidOf(item) > 0) return false;
    return true;
  });

  if (junk.length === 0) return ctx.done("背包里没有拖后腿的粮食");

  const boxes = lib.asList((raw.containers || {}).containers)
    .filter((box) => Number(box.distance) <= maxDistance && box.explored !== false && hasRoom(box))
    .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));

  if (boxes.length === 0) return ctx.done("附近没有能当寄存处的箱子，先背着");

  const bin = boxes[0];
  const approach = yield ctx.call("nav_approach", { x: bin.x, y: bin.y, z: bin.z, standoff: 1 });
  if (!approach || approach.ok !== true) return ctx.done("走不到寄存处，先背着");

  let freed = 0;
  let dumped = 0;
  for (const item of junk) {
    const result = yield ctx.call("transfer_item", {
      itemId: item.id,
      from: "inventory",
      to: bin.containerKey
    });
    if (result && result.ok === true) {
      dumped += 1;
      freed += lib.weightOf(item);
      yield ctx.emit("卸下 " + String(item.name), "act");
    }
  }

  if (dumped === 0) return ctx.done("腾不出手，什么都没卸下去");
  return ctx.done("卸下 " + dumped + " 样低热量食物，腾出 " + freed.toFixed(1) + " 公斤");
}
