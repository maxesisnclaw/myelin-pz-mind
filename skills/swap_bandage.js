/**
 * Coroutine skill: take off a spent or bloody bandage, then re-wrap only if the wound still needs covering.
 *
 * ── 现场链路（一步步试出来的）─────────────────────────────
 *  - 绷带在游戏里是「穿在身上的衣物」：对象名 Base.Bandage_LeftFoot / ..._Blood，
 *    带 clothing.bodyLocation = base:bandage，equipped = true。
 *    **普通绷带的名字里没有 "Blood" 这三个字**，旧版只挑带 Blood 的那条，于是
 *    现场脚上挂着的两条（1983576300 普通 + 1055229921 Blood）永远只认一条，
 *    另加一条普通绷带被彻底忽略，报「旧绷带没能拆下来」。
 *  - bandage() 对已经包好的伤口一律回 no_wounds —— 它只负责给「未包扎」的伤口上药，
 *    不会帮你换掉旧绷带；反过来，脱完之后如果伤口又敞着、还在流血，就该把它叫回来重新包。
 *  - 换掉旧绷带的正确入口是菜单的「解除装备」：ISInventoryPaneContextMenu.onUnEquip，
 *    菜单索引从 1 起算（0 号恒为空），常见是 [1]。索引会漂，所以逐个候选路径试，
 *    全部用 expectFn 挡着，只有真执行了 onUnEquip 才算动手，绝不误触「穿上」或「撕开衣服」。
 *
 * ── 修过的三次账 ─────────────────────────────────────────
 * 一、认错了对象（本次修）：只要 equipped === true 且 bodyLocation 是 base:bandage 就是绷带，
 *    不再看 fullType 里有没有 "Blood"。
 * 二、把「桥说 accepted」当成「已经脱下来了」（本次修）：ISUnequipAction 是异步的，
 *    要几帧才落地。旧版点完立刻回读一帧，永远看到 equipped 仍为 true，于是判失败、
 *    跳到下一个 path 继续乱点，把同一条绷带重复点一遍。现在照 loot_matching 的规矩：
 *    点了之后用 lib.waitUntil 等约 8 个回合（只打浮字，零身体意图），
 *    确认 equipped 真的变 false 才算成功；没落地就**重催同一笔 onUnEquip**
 *    （重复下达等于续租，不会多点一份），再等 4 个回合；所有 path 都熬过这一套才放弃。
 * 三、空包（本次修）：脱完之后先回读伤口，只有 bandaged 仍为 false 且还在流血 / 感染
 *    才调 bandage 重新包上；伤已痊愈（不流血、不感染）就干脆不包，别做无用的动作。
 *
 * ── 什么时候该脱 ─────────────────────────────────────────
 * 自身伤口记录里 bandageLife <= 0.1（寿命耗尽）或 bandageDirty === true（脏了）。
 * 掩护规则：那条绷带对应的伤口**如果还在流血，就先别拆**（别把正在流血的伤口晾出来），
 * 但这条限制只管它自己那一处伤口，不会连坐 —— 手上在流血不该妨碍脱掉脚上那条没用的旧绷带。
 * 找不到伤口记录的绷带（伤已经不在 injuries 里了）一律算旧绷带，脱。
 */

export const SKILL_META = {
  name: "swap_bandage",
  description: "Remove spent or dirty bandages (async-confirmed), then re-wrap only wounds that still bleed or are infected.",
  params: {
    force: "remove every worn bandage regardless of bandageLife / bandageDirty (default false)",
    tries: "how many menu paths to try per bandage (default all)"
  }
};

const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
/** 菜单索引从 1 起算；[1] 是现场实证过的「解除装备」。其余是索引漂移时的备选。 */
const UNEQUIP_PATHS = [[1], [2], [0], [3], [4]];

/** 一次 ISUnequipAction 落地要几帧，回读允许等这么多回合（每回合只 emit 一行空浮字）。 */
const CONFIRM_ROUNDS = 8;
/** 重催同一笔之后的再等待。 */
const RETRY_ROUNDS = 4;
/** 重新包扎后的回读等待。 */
const BANDAGE_ROUNDS = 6;

/** 绷带部位词 → injuries 里的 part 名。 */
const PART_NAMES = {
  foot: "Foot",
  shin: "Shin",
  thigh: "Thigh",
  hand: "Hand",
  forearm: "ForeArm",
  upperarm: "UpperArm",
  neck: "Neck",
  head: "Head",
  torso: "Torso_Upper",
  torso_upper: "Torso_Upper",
  torso_lower: "Torso_Lower"
};

function woundsOf(raw) {
  const state = (raw || {}).state || {};
  return lib.asList(state.injuries);
}

function itemsOf(raw) {
  return lib.asList(((raw || {}).inventory || {}).items);
}

function errorOf(result, previous, fallback) {
  if (result && result.error) return String(result.error);
  return previous || fallback;
}

/** 身上还穿着这条绷带吗。找不到这一件 = 已经不在身上 = 算脱下来了。 */
function stillEquipped(raw, itemId) {
  const found = itemsOf(raw).find((entry) => Number(entry.id) === Number(itemId));
  return Boolean(found && found.equipped === true);
}

/**
 * 这条物品是不是「穿在身上的绷带」。
 * 判据只看 bodyLocation（base:bandage）+ equipped，不看 fullType 里有没有 Blood ——
 * 普通绷带 Base.Bandage_LeftFoot 没有 Blood 字样，旧版正是在这里把它漏掉的。
 */
function isWornBandage(item) {
  if (!item || item.equipped !== true) return false;
  const clothing = item.clothing || {};
  const location = String(clothing.bodyLocation || "").toLowerCase();
  if (location.indexOf("bandage") >= 0) return true;
  // bodyLocation 缺失时，退回 fullType 里带 bandage 的衣物（宁可多认，脱错了也只是一条布）。
  if (location === "") {
    const type = String(item.fullType || "").toLowerCase();
    return type.indexOf("bandage") >= 0;
  }
  return false;
}

/**
 * 从 fullType 里反推它包的是哪个部位：
 * Bandage_LeftFoot → Foot_L，Bandage_RightForeArm → ForeArm_R，
 * Bandage_Neck → Neck，Bandage_Torso_Upper → Torso_Upper。
 * 认不出来就返回 ""（不去猜，交给「找不到伤口就算旧绷带」兜底）。
 */
function bandagePart(item) {
  const type = String((item && item.fullType) || "").toLowerCase();
  const at = type.indexOf("bandage");
  if (at < 0) return "";
  let tail = type.slice(at + "bandage".length);
  if (tail.charAt(0) === "_") tail = tail.slice(1);
  tail = tail.replace(/_blood$/, "");

  let side = "";
  const left = tail.indexOf("left");
  const right = tail.indexOf("right");
  if (left >= 0) {
    side = "L";
    tail = tail.slice(0, left) + tail.slice(left + "left".length);
  } else if (right >= 0) {
    side = "R";
    tail = tail.slice(0, right) + tail.slice(right + "right".length);
  } else if (/_[lr]$/.test(tail)) {
    side = tail.charAt(tail.length - 1).toUpperCase();
    tail = tail.slice(0, tail.length - 2);
  }
  tail = tail.replace(/^_+/, "").replace(/_+$/, "");
  if (tail === "") return "";

  const mapped = PART_NAMES[tail];
  if (!mapped) return "";
  return side === "" ? mapped : mapped + "_" + side;
}

/** 这条绷带该不该脱：寿命耗尽或已经脏了。 */
function spentWound(wound) {
  if (!wound) return false;
  if (wound.bandaged !== true) return false;
  const life = Number(wound.bandageLife);
  if (Number.isFinite(life) && life <= 0.1) return true;
  return wound.bandageDirty === true;
}

function woundFor(raw, part) {
  if (!part) return null;
  return woundsOf(raw).find((wound) => String(wound.part) === part) || null;
}

/**
 * 挑出这次要脱的绷带。
 * 返回 { worn, targets: [{ item, part }], blocked: [part] }：
 *   targets 真有活可干；blocked 是「本身该脱，但那一处伤口还在流血，先按住」的部位。
 */
function planRemoval(raw, force) {
  const worn = itemsOf(raw).filter(isWornBandage);
  const targets = [];
  const blocked = [];

  for (const item of worn) {
    const part = bandagePart(item);
    const wound = woundFor(raw, part);

    if (force === true) {
      targets.push({ item: item, part: part });
      continue;
    }

    // 找不到伤口记录：这处伤已经不归 injuries 管了，绷带就是纯残留，脱。
    if (!wound) {
      targets.push({ item: item, part: part });
      continue;
    }

    // 伤口还包着这条绷带，且还在流血：别把正在流血的伤口晾出来。
    if (wound.bleeding === true) {
      if (part) blocked.push(part);
      continue;
    }

    if (spentWound(wound)) targets.push({ item: item, part: part });
  }

  return { worn: worn, targets: targets, blocked: blocked };
}

/**
 * 脱完之后哪些伤口真的需要重新包：bandaged 仍为 false，且还在流血或感染。
 * 已经痊愈（不流血、不感染）的就不动 —— 旧版在这里会空包一次，白费一条绷带和几个回合。
 */
function needsRebandage(raw, parts) {
  const out = [];
  for (const wound of woundsOf(raw)) {
    if (wound.bandaged === true) continue;
    if (parts.length > 0 && parts.indexOf(String(wound.part)) < 0) continue;
    const bleeding = wound.bleeding === true;
    const infected = wound.infected === true || wound.woundInfected === true;
    if (!bleeding && !infected) continue;
    out.push(wound);
  }
  return out;
}

function partsText(parts) {
  const list = Array.isArray(parts) ? parts.filter((part) => String(part || "") !== "") : [];
  return list.length === 0 ? "那处伤" : list.join("、");
}

export function* run(params, ctx) {
  const options = params || {};
  const force = options.force === true;
  const tries = Math.max(
    1,
    Math.min(UNEQUIP_PATHS.length, Math.round(Number(options.tries) || UNEQUIP_PATHS.length))
  );

  const plan = planRemoval(ctx.raw() || {}, force);

  if (plan.targets.length === 0) {
    if (plan.blocked.length > 0) {
      return ctx.done("伤口还在流血，绷带先别拆（" + partsText(plan.blocked) + "）");
    }
    return ctx.done("身上没有需要更换的绷带");
  }

  const removedParts = [];
  let removed = 0;
  let lastError = "";

  for (const entry of plan.targets) {
    const item = entry.item;
    const request = {
      target: { kind: "item", itemId: item.id },
      expectFn: UNEQUIP_FN
    };
    let landed = false;

    for (const path of UNEQUIP_PATHS.slice(0, tries)) {
      const result = yield ctx.call("interact_invoke", Object.assign({ path: path }, request));
      if (!result || result.ok !== true) {
        // 这条 path 要么没有「解除装备」，要么桥没接受 —— 换下一条，不算浪费一次尝试。
        lastError = errorOf(result, lastError, "菜单这一项点了没反应");
        continue;
      }

      // 桥说 accepted 只是「意图被接受」。ISUnequipAction 要几帧才落地，
      // 所以回读要等：waitUntil 每回合只打一行空浮字，零身体意图，不会顶掉正在跑的脱衣动作。
      landed = yield* lib.waitUntil(
        ctx,
        () => !stillEquipped(ctx.raw() || {}, item.id),
        CONFIRM_ROUNDS
      );

      if (!landed) {
        // 还没验到：对**同一条 path** 再下一次。「同一个意图重复下达等于续租」，
        // 不会多点一份，只会把已经在路上的那次推完。
        const again = yield ctx.call("interact_invoke", Object.assign({ path: path }, request));
        if (!again || again.ok !== true) lastError = errorOf(again, lastError, "重试被拒");
        landed = yield* lib.waitUntil(
          ctx,
          () => !stillEquipped(ctx.raw() || {}, item.id),
          RETRY_ROUNDS
        );
      }

      if (landed) break;
      lastError = lastError || "点了解除装备，绷带却一直没脱下来";
    }

    if (landed) {
      removed += 1;
      if (entry.part) removedParts.push(entry.part);
      yield ctx.emit("拆下旧绷带" + (entry.part ? "（" + entry.part + "）" : ""), "act");
    }
  }

  if (removed === 0) {
    const note = lastError ? "（" + lastError + "）" : "";
    return ctx.done("旧绷带没能拆下来，还挂在身上" + note);
  }

  // ── 重新包：只在伤口还敞着且还在流血 / 感染时才动手，痊愈了就不空包 ──
  const afterRaw = ctx.raw() || {};
  const uncovered = needsRebandage(afterRaw, removedParts);
  if (uncovered.length === 0) {
    return ctx.done("拆下 " + removed + " 条用过的绷带，伤已不需要覆盖，没有再包");
  }

  const uncoveredParts = uncovered.map((wound) => String(wound.part));
  yield ctx.emit("伤口还敞着：" + partsText(uncoveredParts) + "，重新包扎", "warn");

  const before = uncovered.length;
  const bandageResult = yield ctx.call("bandage", { emergency: true });
  let covered = false;
  if (bandageResult && bandageResult.ok === true) {
    covered = yield* lib.waitUntil(
      ctx,
      () => needsRebandage(ctx.raw() || {}, removedParts).length < before,
      BANDAGE_ROUNDS
    );
    if (!covered) {
      // 包扎同样是动作，落地慢：再催一次同一个 bandage 意图。
      const retry = yield ctx.call("bandage", { emergency: true });
      if (!retry || retry.ok !== true) {
        lastError = errorOf(retry, lastError, "包扎被拒");
      }
      covered = yield* lib.waitUntil(
        ctx,
        () => needsRebandage(ctx.raw() || {}, removedParts).length < before,
        BANDAGE_ROUNDS
      );
    }
  } else {
    lastError = errorOf(bandageResult, lastError, "包扎没被接受");
  }

  if (covered) {
    yield ctx.emit("重新包好了", "gain");
    return ctx.done("换掉 " + removed + " 条旧绷带，并为 " + partsText(uncoveredParts) + " 重新包扎");
  }

  const note = lastError ? "（" + lastError + "）" : "";
  return ctx.done(
    "拆下 " + removed + " 条旧绷带，但 " + partsText(uncoveredParts) + " 还没包上" + note
  );
}
