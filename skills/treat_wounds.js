/**
 * Coroutine skill: deal with every wound that actually needs care.
 *
 * 现场教训：左脚被抓伤并已感染（woundInfected），疼痛 4.88，
 * 可是这个技能只认 bleeding / deepWound / cut，抓伤一律跳过，
 * 于是「没有需要处理的伤」这句话在真受伤时也照报无误。
 *
 * ── 第 32 代：两只脚都感染了，技能却报「身上没有绷带」──────────────
 * 现场：state.injuries 里 Foot_L / Foot_R 都是 scratched + woundInfected，
 *      bandaged:false、局部 health 0，血量 60% 往下磨；
 *      背包里躺着三块 Base.DishCloth（抹布，category 是 Item、
 *      **既没有 clothing 也没有 medical 字段**），usesLeft 1 / 1 / 0.1。
 * 两处要害：
 *   一、needsCare 只认 infected 布尔，**woundInfected 根本没看** ——
 *      双脚感染在这条判据里等于「不需要处理的伤」，技能直接 done；
 *   二、dressingCount 自己另抄了一份名字正则（只认 bandage / bandaid / adhesive /
 *      绷带 / 创可贴 / 纱布），抹布一个都不认 → 报「身上没有绷带」→
 *      跑去翻容器找「绷带或可撕布料」，而那块布其实就在包里。
 * 现在：伤口判定与敷料清点全部交给 lib.dressing 的唯一口径（lib.isDressingItem 认抹布），
 * 不再在本文件里抄第二份正则；没有现成敷料时才去附近容器找，且同样用同一把尺子。
 *
 * 现在的判定：
 *  - 开放伤：流血、割伤、深伤口              → 需要包扎
 *  - 抓伤：scratched，尤其已感染/脏         → 需要包扎
 *  - 感染：infected / woundInfected 任一为真 → 需要包扎（第 32 代）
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

/**
 * 能直接当敷料用的名字特征 —— 只在 lib.isDressingItem 缺失时兜底。
 * 必须和 lib/dressing.js 同口径：抹布 / 洗碗布（DishCloth / DishTowel）本来就是敷料。
 */
const DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|ripped_?sheets?|dish_?cloth|dish_?towel|hand_?towel|wash_?cloth|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布|抹布|洗碗布|擦碗布|破布/i;

function needsCare(wound, emergency) {
  if (!wound) return false;
  if (wound.bleeding === true) return true;
  if (wound.deepWound === true) return true;
  if (wound.cut === true) return true;
  // 第 32 代：引擎把感染写在 woundInfected 上；旧代码只看 infected，
  // 于是「双脚 woundInfected、bandaged:false」被整段跳过。
  if (wound.infected === true) return true;
  if (wound.woundInfected === true) return true;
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
  if (wound.infected || wound.woundInfected) bits.push("已感染");
  if (wound.fractured) bits.push("骨折");
  return bits.length === 0 ? "伤口" : bits.join("、");
}

/**
 * 这件东西能不能直接拿来包伤口。唯一口径在 lib.isDressingItem（认得抹布）；
 * 取不到时才用本地同规则副本，绝不再抄一份只认「绷带」的正则。
 */
function isDressing(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  const drainable = item.drainable;
  if (drainable && typeof drainable === "object") {
    const left = Number(drainable.usesLeft);
    if (Number.isFinite(left) && left <= 0) return false;
  }
  return DRESSING_HINT.test(String(item.fullType || "") + " " + String(item.name || ""));
}

/** 背包里有没有能当绷带用的东西（含抹布）。 */
function dressingCount(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  let count = 0;
  for (const item of items) {
    if (isDressing(item)) count += 1;
  }
  return count;
}

/** 背包里第一件现成敷料（优先手上没穿着的），用来在浮字里说清「用的是什么」。 */
function firstDressingName(raw) {
  const items = lib.asList(((raw || {}).inventory || {}).items);
  for (const item of items) {
    if (item && item.equipped === true) continue;
    if (isDressing(item)) return String(item.name || item.fullType || "敷料");
  }
  for (const item of items) {
    if (isDressing(item)) return String(item.name || item.fullType || "敷料");
  }
  return "";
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

  const rawNow = ctx.raw() || {};
  const stocked = dressingCount(rawNow);
  if (stocked > 0) {
    // 第 32 代：抹布也算敷料 —— 手里有就说清是哪一块，别再报「身上没有绷带」。
    const which = firstDressingName(rawNow);
    yield ctx.emit("手上有 " + (which === "" ? stocked + " 件敷料" : which) + "，直接包", "act");
  } else {
    yield ctx.emit("身上没有可用的敷料", "warn");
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
    return ctx.done("有敷料但没包上（伤口还敞着）：" + summary);
  }

  // 包扎失败：先在背包里再确认一遍（抹布就在包里时不该跑去翻箱子），
  // 真的没有才去附近容器找绷带 / 抹布 / 可撕布料。
  const raw = ctx.raw() || {};
  if (dressingCount(raw) > 0) {
    const retry = yield ctx.call("bandage", { emergency: true });
    if (retry && retry.ok === true) {
      yield ctx.emit("包扎完成", "gain");
      return ctx.done("用手上的敷料处理了 " + needy.length + " 处伤口");
    }
    const reason = (retry && retry.error) ? String(retry.error) : ((result && result.error) ? String(result.error) : "包扎被拒");
    return ctx.done("有敷料但包扎没成（" + reason + "）：" + summary);
  }

  const boxes = lib.asList((raw.containers || {}).containers)
    .filter((box) => Number(box.distance) <= maxDistance)
    .sort((a, b) => (Number(a.distance) || 0) - (Number(b.distance) || 0));

  for (const box of boxes) {
    // 判据与 lib 的敷料清点同一把尺子：绷带、纱布、抹布都能包；
    // 引擎显式标了 rippable 的衣物（撕下来也能用）仍然算候选。
    const candidates = lib.asList(box.items).filter((item) => isDressing(item) || item.rippable === true);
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

  const reason = result && result.error ? String(result.error) : "没有可用敷料";
  return ctx.done("包扎没成（" + reason + "），附近也没找到敷料，伤口还敞着：" + summary);
}
