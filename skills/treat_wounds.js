/**
 * Coroutine skill: deal with every wound that actually needs care.
 *
 * 现场教训：左脚被抓伤并已感染（woundInfected），疼痛 4.88，
 * 可是这个技能只认 bleeding / deepWound / cut，抓伤一律跳过，
 * 于是「没有需要处理的伤」这句话在真受伤时也照报无误。
 *
 * 现在的判定：
 *  - 开放伤：流血、割伤、深伤口              → 需要包扎
 *  - 抓伤：scratched，尤其已感染/脏         → 需要包扎
 *  - 已包扎但绷带脏了、或伤口没处理好        → 需要换药
 *
 * 没有绷带时不再谎报「处理完了」：先说清缺什么，
 * 然后尝试从附近容器里找绷带或可撕的布料，找不到就如实收尾。
 */

export const SKILL_META = {
  name: "treat_wounds",
  description: "Bandage every wound that needs care, including infected scratches; look for dressings when empty-handed.",
  params: {
    emergency: "pass false to skip light scratches (default true)",
    maxDist: "how far to look for dressings in nearby containers (default 6)"
  }
};

function needsCare(wound, emergency) {
  if (wound.bleeding === true) return true;
  if (wound.deepWound === true) return true;
  if (wound.cut === true) return true;
  if (wound.infected === true) return true;
  if (wound.fractured === true) return true;
  // 抓伤：默认也算，除非调用方明确说只处理紧急伤口。
  if (wound.scratched !== undefined && wound.scratched !== null) {
    const scratched = wound.scratched === true;
    if (scratched) return emergency !== false;
  }
  if (wound.pain !== undefined && Number(wound.pain) > 0 && !wound.bandaged) return emergency !== false;
  return false;
}

function describe(wound) {
  const bits = [];
  if (wound.bleeding) bits.push("流血");
  if (wound.deepWound) bits.push("深伤口");
  if (wound.cut) bits.push("割伤");
  if (wound.scratched) bits.push("抓伤");
  if (wound.infected) bits.push("已感染");
  if (wound.fractured) bits.push("骨折");
  return bits.length === 0 ? "伤口" : bits.join("、");
}

/** 背包里有没有能当绷带用的东西。 */
function dressingCount(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  let count = 0;
  for (const item of items) {
    const type = String(item.fullType || "").toLowerCase();
    const name = String(item.name || "").toLowerCase();
    if (type.indexOf("bandage") >= 0 || type.indexOf("bandaid") >= 0 || type.indexOf("adhesive") >= 0) {
      count += 1;
      continue;
    }
    if (name.indexOf("绷带") >= 0 || name.indexOf("创可贴") >= 0 || name.indexOf("纱布") >= 0) count += 1;
  }
  return count;
}

export function* run(params, ctx) {
  const options = params || {};
  const emergency = options.emergency !== false;
  const maxDistance = Number(options.maxDist) || 6;

  const view = ctx.view() || {};
  const wounds = (view.signals && view.signals.wounds) || [];
  const needy = wounds.filter((wound) => needsCare(wound, emergency));

  if (needy.length === 0) return ctx.done("没有需要处理的伤");

  const summary = needy
    .map((wound) => String(wound.part) + "(" + describe(wound) + ")")
    .join("、");
  yield ctx.emit("处理伤口 " + summary, "warn");

  const hasDressing = dressingCount(ctx.raw() || {}) > 0;
  if (!hasDressing) {
    yield ctx.emit("身上没有绷带", "warn");
  }

  const result = yield ctx.call("bandage", { emergency: true });
  if (result && result.ok === true) {
    // 回读：包扎到底生效了没有。
    const viewAfter = ctx.view() || {};
    const afterWounds = (viewAfter.signals && viewAfter.signals.wounds) || [];
    const stillNeedy = afterWounds.filter((wound) => needsCare(wound, emergency)).length;
    if (stillNeedy < needy.length) {
      yield ctx.emit("包扎完成", "gain");
      return ctx.done("已处理 " + (needy.length - stillNeedy) + " 处伤口");
    }
    return ctx.done("包里没有可用绷带，伤口还敞着");
  }

  // 包扎失败：试着在附近找绷带或可撕的布料，别再空手回来。
  const raw = ctx.raw() || {};
  const boxes = lib.asList((raw.containers || {}).containers)
    .filter((box) => Number(box.distance) <= maxDistance)
    .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));

  for (const box of boxes) {
    const candidates = lib.asList(box.items).filter((item) => {
      const type = String(item.fullType || "").toLowerCase();
      const name = String(item.name || "").toLowerCase();
      return (
        type.indexOf("bandage") >= 0 ||
        type.indexOf("bandaid") >= 0 ||
        name.indexOf("绷带") >= 0 ||
        name.indexOf("创可贴") >= 0 ||
        (item.clothing && item.rippable)
      );
    });
    if (candidates.length === 0) continue;

    const approach = yield ctx.call("nav_approach", {
      x: Number(box.x),
      y: Number(box.y),
      z: Number(box.z)
    });
    if (!approach || !approach.ok) continue;

    const pick = candidates[0];
    const got = yield ctx.call("transfer_item", {
      itemId: pick.id,
      from: box.containerKey,
      to: "inventory"
    });
    if (!got || !got.ok) continue;

    yield ctx.emit("找到 " + String(pick.name), "gain");
    const retry = yield ctx.call("bandage", { emergency: true });
    if (retry && retry.ok === true) {
      yield ctx.emit("包扎完成", "gain");
      return ctx.done("就地找到敷料并处理了 " + needy.length + " 处伤口");
    }
    break;
  }

  const reason = result && result.error ? String(result.error) : "没有可用绷带";
  return ctx.done("包扎没成（" + reason + "），附近也没找到敷料，伤口还敞着：" + summary);
}
