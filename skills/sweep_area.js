/**
 * Coroutine skill: sweep a block around you instead of wandering.
 *
 * 现场教训：出门探路时我是一格一格手动 nav_goto，撞到空野地和没有门的实心外墙，
 * 什么都找不到，还烧掉了很多回合。真正需要的是「按固定路线扫一圈，
 * 每到一处就顺手看看有没有能拿的东西」。
 *
 * 做法：以当前所在格子为中心，走一个逐圈放大的方环（每圈 8 个航点）。
 * 每到一个点就回读快照里的容器，按「类别优先级 → 类别内价值」拿货。
 * 路被挡住（nav_goto 不 ok）就跳过这个航点，继续下一个，不整趟作废。
 *
 * ── 这一版修的六笔账 ──────────────────────────────────────────
 * 一、航点的 z 被写死成 0。角色明明在 z=1 的居民楼里，扫街时导航被带到地面层，
 *    整趟跑在另一栋建筑上，还反复撞「实心外墙」。现在 z 取起始快照 state.z 的真实楼层，
 *    每一站再顺手刷新一次（万一走过楼梯），**任何情况下都不再出现写死的 0**。
 * 二、起点用 Math.round(state.x) 取整。角色站在 x.5 那种半格位置时，
 *    round 会把它扔到格子另一侧，整张方环就整体偏一格。改用 Math.floor，
 *    保证原点一定是我脚下这一格。
 * 三、搬运回读只看一次。transfer_item 是异步落地（ISInventoryTransferAction 要几帧），
 *    立刻回读永远 false，于是每件都被记成失败、inner 循环直接 break。
 *    照 loot_matching 已修好的做法：允许等约 8 回合，还没落地就再催一次同一笔搬运
 *    （重复下达只是续租，不会多搬一件），再等 4 回合；等也等了、催也催了仍不在背包里，
 *    才算一次真 miss，连续 3 次才收手。
 * 四、选货只按每公斤热量，结果扫完整栋楼只捡回一罐豌豆。
 *    现在医疗、布料、水、工具、容器、食物各有独立权重：绷带/止痛药这类救命的东西永远排第一，
 *    然后是能撕成布条的衣物（抹布、袜子、旧 T 恤 —— 一条绷带的原料），
 *    其次是能喝的水，再是刀/武器/开罐器这类工具，再是能背的容器，
 *    食物只作为垫底（同一档内仍按价值排，重的沉底）。
 *    医疗小件与 0.5 公斤以内的布料允许跨过软性负重预算（硬线仍是真实 maxWeight），
 *    因为 18% 血量加七处流血的时候，一条绷带比三罐豆子值钱得多。
 * 五、只要有一只僵尸进了安全距离就整趟 return 收队 —— 现场周围长期有 4~8 米游荡僵尸，
 *    于是「扫街」永远在第一站就结束，一件东西都没捡回来。
 *    现在分两档：safeDist（默认 4 米）以内**只跳过当前航点**，绕开这一片继续搜下一处；
 *    只有贴到 ABORT_DIST 以内才真正收队。出发点也一样：3 米以外只是提醒一句，
 *    不再一动身就放弃整趟。
 *    **第 16 代把这一条整条重写了**（见下）。
 * 六、毒药被当成水搬回家。现场一趟报「水 3 件」，其中两件是
 *    漂白剂（Base.Bleach）和染发剂（Base.HairDyeCommon），都标着 fluid.poisonous = true。
 *    原来这份文件里的 isWater 只看「液体量 > 0」，凡是装着液体的都算水。
 *    现在**判据不再复制在这里**：类别判定与档内排序一律先问 lib/loot.js（唯一的一份），
 *    那一份的规矩是「amount > 0 且不 poisonous、不 tainted 才算水；
 *    空容器仍算水档但排在有水的后面；poisonous / tainted 的液体直接不进候选」。
 *    本地只留同规则的兜底副本，防止加载顺序把整趟扫街拖垮。
 *
 * ── 这一版修的账：布料拿不到、也不报 ──────────────────────────
 * lib/loot.js 新增了 fabric 档（抹布、袜子、旧 T 恤这些能撕成布条的衣物），
 * 可这份文件里**优先级表和标签表是本地另一份副本**：表里没有 fabric，
 * 于是 bestPick 算出 rank[fabric] === undefined、score 变成 NaN；
 * NaN 和任何分数都比不过，结果抹布照样一件不拿 —— 换了个地方犯同一个错。
 * 现在优先级 / 标签 / 阅读顺序都在调用时先问 lib.loot（唯一的一份），
 * 本地副本同步补上 fabric 档，兜底也不会再漏。
 *
 * ── 这一版修的账（第 16 代）：**身体一直在走，只是走的方向不是拉开** ────────
 * 遥测铁证（第 16 代最后 60 秒）：
 *   18:00 僵尸 20.6m → 18:07 7.9m → 18:13 3.99m → 18:14 1.87m → 18:15 0.73m 开始被咬，
 *   18:16 血 46%、三处流血（Hand_L / Hand_R / Torso_Upper）、pain 86。
 *   全程可走方向一直是 20 格无遮挡 —— 不是走不动，是没人喊停。
 *   而这一趟 sweep_area 报「走了 10 个点、看到 36 件、6 个点走不过去、
 *   3 次搬运没落地、0 件拿到」：十几个点在僵尸眼皮底下翻完了。
 * 病根在这份文件的收队线：safeDist（4 米）只是跳过航点，ABORT_DIST 只有 3 米 ——
 *   3 米是「已经贴脸」的尺度，那时候再收队，一路上的咬已经吃完了。
 * 现在改成：
 *   ① 整趟收队线提到 ABORT_DIST = 10 米（metres，与快照 distance 同单位）。
 *      只要最近僵尸进到 10 米以内，**整趟立刻 return 收队**，不是只跳过这个航点；
 *   ② 三个地方各回读一次距离（都是现成的 ctx.raw()，不多花一分钱）：
 *      · 每次 bestPick 之前 —— 翻箱之前先问「这一片还能不能伸手」；
 *      · 每次 nav_goto 之前 —— 抬脚之前先问「这条路是不是朝着它走」；
 *      · 每次 nav_approach 之前 —— 走近容器之前再问一次。
 *      搬运确认那一小段（等落地 / 催一次）之后也会回到这一层重新判，不会「翻到一半被围」；
 *   ③ 收尾如实写「僵尸进到 X 米，提前收队」，带上走了几处、拿了几件 ——
 *      观众一眼能看出这一趟是被谁叫停的，而不是「什么也没找到」；
 *   ④ safeDist 保留成**可选的高于 10 米的警戒带**（跳过那个航点，但不收队）；
 *      默认值改成与 ABORT_DIST 相同，所以默认不会再有「只在 10 米外绕一绕」的说法。
 */

export const SKILL_META = {
  name: "sweep_area",
  description:
    "Walk an expanding square ring on the current floor, taking the best medical / fabric / water / tool / container / food at each stop. Bails out of the whole trip as soon as a zombie closes inside abortDist (10 m).",
  params: {
    rings: "how many square rings to walk (default 2)",
    step: "tiles per ring side (default 8)",
    maxTakes: "stop after this many pick-ups (default 8)",
    maxWeightRatio: "soft looting budget as a fraction of carrying capacity (default 0.9)",
    abortDist: "abort the whole trip as soon as the nearest zombie is closer than this, in metres (default 10)",
    safeDist: "skip the current waypoint if a zombie is closer than this, in metres (default 10; only adds a caution band when set above abortDist)",
    lootRadius: "only grab from containers within this many tiles (default 5)",
    roundsPerStop: "pick-up attempts per waypoint before moving on (default 4)",
    allowDangerous: "also take risky food (default false)"
  }
};

/** 回读确认最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 医疗/布料以外的小件，允许跨过软性预算的极限重量。 */
const TINY_ITEM = 0.25;
/** 布料档里轻到「顺手就能塞进包」的极限重量（公斤）。 */
const FABRIC_FREE_WEIGHT = 0.5;
/** 容器距离超过这个值就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/**
 * 整趟收队的僵尸距离（米，与 state.nearestZombies[].distance 同单位）。
 *
 * 第 16 代把它从 3 提到 10：3 米是「已经在咬」的尺度，在那里收队等于全程被啃着走。
 * 遥测里僵尸 20.6m → 7.9m → 3.99m → 1.87m → 0.73m，整段路上人的可走方向一直是 20 格无遮挡，
 * 所以真正缺的不是路，是「10 米就掉头」这一条线。
 */
const ABORT_DIST = 10;
/** safeDist 的默认值（米）：与收队线同值，默认只留「收队」这一档。 */
const DEFAULT_SAFE_DIST = ABORT_DIST;

/**
 * 兜底类别优先级（lib.loot 没就位时才用）：数字越大越先拿。
 * 食物垫底，医疗永远第一，布料紧跟医疗 —— 一块抹布就是一条绷带的原料。
 */
const TIER_RANK = { medical: 6, fabric: 5, water: 4, tool: 3, container: 2, food: 1 };
const TIER_LABEL = { medical: "医疗", fabric: "布料", water: "水", tool: "工具", container: "容器", food: "食物" };
const TIER_ORDER = ["medical", "fabric", "water", "tool", "container", "food"];

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;
const TOOL_WORDS =
  /knife|axe|machete|hammer|crowbar|screwdriver|saw|wrench|tinopener|canopener|bottleopener|scissors|shovel|spear|cleaver|club|bat\b|刀|斧|锤|撬棍|螺丝刀|锯|扳手|管钳|开罐器|剪刀|铲|撬/i;
const FABRIC_WORDS =
  /dish ?cloth|towel|sheets?\b|t ?shirt|shirt|jeans|trousers|socks?|underwear|hoodie|skirt|dresses?\b|blouse|sweater|jumper|rags?\b|抹布|衬衫|牛仔|裤|袜|毛巾|床单|内衣/i;
const FABRIC_EXCLUDE = /\brain|leather|jacket|coat|雨衣|雨披|皮革|皮衣|夹克|外套|大衣/i;
const NOT_FABRIC_WEAR =
  /\b(shoe|shoes|boot|boots|sandal|sandals|sneaker|sneakers|trainer|trainers|slipper|slippers|helmet|hat|hats|cap|beret|glasses|goggles|mask)\b|鞋|靴|帽|头盔|眼镜/i;

/** lib.loot 的唯一入口：只在调用时取，绝不在模块顶层读它的表（加载顺序会踩空）。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

/** 先拿谁：优先 lib/loot.js 的那一份，取不到用本地同一套数值。 */
function tierRank() {
  const shared = lootOf();
  const table = shared && shared.TIER_RANK;
  if (table && typeof table === "object") return table;
  return TIER_RANK;
}

/** 摘要里的类别名：优先 lib/loot.js，取不到用本地同一套。 */
function tierLabel(tier) {
  const shared = lootOf();
  const table = shared && shared.TIER_LABEL;
  const fromShared = table && typeof table === "object" ? table[tier] : "";
  if (fromShared) return String(fromShared);
  return TIER_LABEL[tier] || "";
}

/** 摘要的阅读顺序：优先 lib/loot.js，取不到用本地同一套。 */
function tierOrder() {
  const shared = lootOf();
  const list = shared && Array.isArray(shared.TIER_ORDER) ? shared.TIER_ORDER : null;
  return list && list.length > 0 ? list : TIER_ORDER;
}

function nearestZombie(raw) {
  const state = (raw || {}).state || {};
  const list = Array.isArray(state.nearestZombies) ? state.nearestZombies : [];
  let nearest = Infinity;
  for (const zombie of list) {
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 距离写成整数米，方便观众看：4.37 → "4.4"。 */
function metres(distance) {
  if (!Number.isFinite(distance)) return "附近";
  return (Math.round(distance * 10) / 10).toFixed(1);
}

function liveWeight(raw, fallback) {
  const weight = Number(((raw || {}).state || {}).inventoryWeight);
  return Number.isFinite(weight) ? weight : fallback;
}

function carriedIds(raw) {
  const ids = {};
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    ids[Number(item.id)] = true;
  }
  return ids;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 真实楼层：取快照里的 state.z，取不到才退回起始快照的楼层。绝不写死。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(fallback) ? fallback : 0;
}

/**
 * 有毒 / 被污染的液体（漂白剂、染发剂、脏水）。
 * 唯一定义在 lib/value.js 的 isToxicFluid；这里同样只在调用时取，取不到用同规则的副本。
 */
function isToxicFluid(item) {
  const value = lib.value;
  if (value && typeof value.isToxicFluid === "function") return value.isToxicFluid(item);
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

function isMedical(item) {
  if (!item) return false;
  const medical = item.medical;
  if (medical && typeof medical === "object") return true;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return MEDICAL_WORDS.test(text);
}

/** water 档：真装着能喝的水，或者空着但能装水。毒液永远不算水。 */
function isWater(item) {
  if (!item) return false;
  const shared = lootOf();
  if (shared && typeof shared.isWater === "function") return shared.isWater(item);
  if (isToxicFluid(item)) return false;
  if (lib.fluidOf(item) > 0) return true;
  return lib.holdsFluid(item);
}

function isTool(item) {
  if (!item) return false;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (TOOL_WORDS.test(text)) return true;
  const weapon = item.weapon;
  if (weapon && Number(weapon.maxDamage) >= 0.5) return true;
  return false;
}

function isCarrier(item) {
  const bag = item && item.bag;
  if (!bag) return false;
  return Number(bag.capacity) > 0 || Number(bag.weightReduction) > 0;
}

/** 匹配用文本：下划线当空格、驼峰拆开，Base.Socks_Long 也能按词对齐。 */
function fabricText(item) {
  const raw = String((item && item.fullType) || "") + " " + String((item && item.name) || "");
  return raw.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2");
}

/** 布料档：能撕成碎布条的衣物；防水外套、皮衣、鞋帽、工具都不算，身上穿着的不算。 */
function isFabric(item) {
  if (!item) return false;
  const shared = lootOf();
  if (shared && typeof shared.isFabric === "function") return shared.isFabric(item);
  if (item.equipped === true) return false;
  const text = fabricText(item);
  if (FABRIC_EXCLUDE.test(text)) return false;
  if (NOT_FABRIC_WEAR.test(text)) return false;
  if (isTool(item)) return false;
  const clothing = String(item.category || "") === "Clothing";
  const tagged = String(item.fullType || "").indexOf("Base.") === 0 && FABRIC_WORDS.test(text);
  return clothing || tagged;
}

/**
 * 类别判定；返回 null 表示这件东西不值得专门搬一次。
 * 先问 lib.loot.tierOf（唯一的一份）：它把毒液判成 null、把抹布这类算成布料档。
 */
function tierOf(item) {
  if (!item) return null;
  const shared = lootOf();
  if (shared && typeof shared.tierOf === "function") return shared.tierOf(item);
  // 兜底：和 lib/loot.js 完全同一套规矩。
  if (isMedical(item)) return "medical";
  if (isToxicFluid(item) && lib.fluidOf(item) > 0) return null;
  if (isFabric(item)) return "fabric";
  if (isWater(item)) return "water";
  if (isTool(item)) {
    const weapon = item.weapon;
    // 坏到 condition 0 的武器不值得占负重。
    if (weapon && Number.isFinite(Number(weapon.condition)) && Number(weapon.condition) <= 0) return null;
    return "tool";
  }
  if (isCarrier(item)) return "container";
  if (lib.energyOf(item) > 0) return "food";
  return null;
}

/** 同一类别内部的排序分：永远小于 1e6，保证跨类别时优先级说了算。 */
function subScore(tier, item) {
  const shared = lootOf();
  if (shared && typeof shared.subScore === "function") return shared.subScore(tier, item);
  const weight = Math.max(0.01, lib.weightOf(item));
  if (tier === "medical") {
    const pad = item.medical && item.medical.canBandage === true ? 4000 : 0;
    return pad + 200 / weight; // 同一档里先拿轻的、能直接包伤口的
  }
  if (tier === "fabric") {
    return 100 / weight; // 布料：同档先拿轻的
  }
  if (tier === "water") {
    // 真装着水的永远排在空容器前面；毒液早就进不了这一档。
    const litres = isToxicFluid(item) ? 0 : lib.fluidOf(item);
    if (litres > 0) return 3000 + litres * 400 + 100 / weight;
    return 300 + 100 / weight;
  }
  if (tier === "tool") {
    const weapon = item.weapon || {};
    return (Number(weapon.maxDamage) || 0) * 1000 + 300 / weight;
  }
  if (tier === "container") {
    const bag = item.bag || {};
    return (Number(bag.capacity) || 0) * 300 + (Number(bag.weightReduction) || 0) * 2;
  }
  return Math.min(999999, lib.densityOf(item));
}

/**
 * 现在装不装得下。硬线是真实 maxWeight，软线是预算。
 * 医疗品、轻布料（<= 0.5 公斤）以及极轻的小件允许跨过软线，只要没顶到硬线。
 */
function fitsNow(entry, carried, budget, maxWeight) {
  const shared = lootOf();
  if (shared && typeof shared.fitsNow === "function") return shared.fitsNow(entry, carried, budget, maxWeight);
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  if (entry.tier === "medical") return true;
  if (entry.tier === "fabric" && entry.weight <= FABRIC_FREE_WEIGHT + 1e-6) return true;
  return entry.weight <= TINY_ITEM;
}

/**
 * 站位后最值得拿的一件：先看类别优先级，再看类别内的价值。
 * stats 顺带记下「看到多少件、其中多少件装不下」，收尾时如实报告。
 */
function bestPick(raw, radius, held, carried, budget, maxWeight, allowDangerous, stats) {
  const rank = tierRank();
  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    for (const item of lib.asList(box.items)) {
      if (held[Number(item.id)] === true) continue;
      const tier = tierOf(item);
      if (tier === null) continue;
      if (tier === "food" && !allowDangerous && !lib.isSafeFood(item)) continue;
      if (stats) stats.seen += 1;
      const entry = {
        box: box,
        item: item,
        tier: tier,
        weight: lib.weightOf(item),
        distance: Number.isFinite(distance) ? distance : 0,
        score: (Number(rank[tier]) || 0) * 1e6 + subScore(tier, item)
      };
      if (!fitsNow(entry, carried, budget, maxWeight)) {
        if (stats) stats.unfit += 1;
        continue;
      }
      if (best === null || entry.score > best.score) best = entry;
    }
  }
  return best;
}

/** 一圈 8 个航点：从东北角起顺时针。 */
function ringWaypoints(cx, cy, radius) {
  return [
    { x: cx + radius, y: cy - radius },
    { x: cx + radius, y: cy },
    { x: cx + radius, y: cy + radius },
    { x: cx, y: cy + radius },
    { x: cx - radius, y: cy + radius },
    { x: cx - radius, y: cy },
    { x: cx - radius, y: cy - radius },
    { x: cx, y: cy - radius }
  ];
}

/**
 * 收队的收尾句（第 16 代）：如实写「僵尸进到 X 米，提前收队」，带上走了几处、拿了几件。
 * 观众一眼能看出这一趟是被谁叫停的，而不是「什么也没找到」。
 */
function escapeSummary(near, stops, taken, where) {
  const head = where ? where + "，" : "";
  return head + "僵尸进到 " + metres(near) + " 米，提前收队，走了 " + stops
    + " 处，拿走 " + taken + " 件";
}

export function* run(params, ctx) {
  const options = params || {};
  const rings = Math.max(1, Math.round(Number(options.rings) || 2));
  const step = Math.max(3, Math.round(Number(options.step) || 8));
  const maxTakes = Number(options.maxTakes) || 8;
  const ratio = lib.clamp(Number(options.maxWeightRatio) || 0.9, 0.1, 1);
  const abortSetting = Number(options.abortDist);
  const abortDist = Number.isFinite(abortSetting) && abortSetting > 0 ? abortSetting : ABORT_DIST;
  const safeSetting = Number(options.safeDist);
  // safeDist 现在只是「比收队线更高的一档警戒带」：默认与收队线同值，等于不额外绕点。
  const safeDist = Number.isFinite(safeSetting) && safeSetting > 0 ? safeSetting : abortDist;
  const lootRadius = Number(options.lootRadius) || 5;
  const roundsPerStop = Math.max(1, Math.round(Number(options.roundsPerStop) || 4));
  const allowDangerous = options.allowDangerous === true;

  const first = ctx.raw() || {};
  const startNear = nearestZombie(first);
  // 第 16 代：出发线就是整趟收队线（默认 10 米）。一出门就有人在 10 米内，这趟不扫。
  if (startNear < abortDist) {
    return ctx.done("出发前身边 " + metres(startNear) + " 米就有僵尸，放弃这趟扫街");
  }

  const start = first.state || {};
  // 脚下这一格：floor 而不是 round，站在 x.5 时也不会被扔到隔壁格。
  const originX = Math.floor(Number(start.x) || 0);
  const originY = Math.floor(Number(start.y) || 0);
  const startZ = floorOf(first, 0);

  const view = ctx.view() || {};
  const vitals = (view.signals && view.signals.vitals) || {};
  const maxWeight = Number(start.maxWeight) || Number(vitals.maxWeight) || 11;
  const budget = maxWeight * ratio;
  let carried = liveWeight(first, Number(vitals.inventoryWeight) || 0);

  const stats = { seen: 0, unfit: 0 };
  const tierTakes = {};
  const badBoxes = {};
  let taken = 0;
  let stops = 0;
  let blocked = 0;
  let skipped = 0;
  let misses = 0;
  let approachMisses = 0;
  let pulled = 0;
  let lastError = "";

  yield ctx.emit(
    "扫街：脚下 (" + originX + "," + originY + ") 第 " + startZ + " 层，负重 " +
      carried.toFixed(1) + "/" + maxWeight + "，僵尸进 " + abortDist + " 米就收队",
    "act"
  );
  if (carried >= budget) {
    yield ctx.emit("已经超重，这趟只看不拿", "warn");
  }
  if (Number.isFinite(startNear) && startNear < safeDist) {
    yield ctx.emit("附近 " + metres(startNear) + " 米有东西，边扫边看着", "warn");
  }

  for (let ring = 1; ring <= rings; ring += 1) {
    for (const point of ringWaypoints(originX, originY, step * ring)) {
      if (taken >= maxTakes) break;

      // ── 抬脚之前先回读一次距离（第 16 代）──────────────────────
      const before = ctx.raw() || {};
      const nearBefore = nearestZombie(before);
      if (nearBefore < abortDist) {
        yield ctx.emit("僵尸进到 " + metres(nearBefore) + " 米了，收队", "warn");
        return ctx.done(escapeSummary(nearBefore, stops, taken, "这个点不去了"));
      }
      // safeDist 只在被调到收队线以上时才有意义：那是「绕一绕，但先不收队」的警戒带。
      if (nearBefore < safeDist) {
        skipped += 1;
        yield ctx.emit("这一片有东西（" + metres(nearBefore) + " 米），跳过这个点", "warn");
        continue;
      }

      // 楼层每一站都取真实值：起始快照的 state.z 兜底，绝不写死 0。
      const floor = floorOf(before, startZ);

      const move = yield ctx.call("nav_goto", {
        x: point.x,
        y: point.y,
        z: floor,
        run: false,
        threatGuard: true,
        arrivalRadius: 1
      });
      if (!move || move.ok !== true) {
        blocked += 1;
        continue;
      }
      stops += 1;

      // 每到一站就清一次手边的货，直到没得拿、预算满或确认失败。
      for (let round = 0; round < roundsPerStop; round += 1) {
        if (taken >= maxTakes) break;

        // ── 每次 bestPick 之前先回读一次距离（第 16 代）────────────
        // 不是只跳过这个航点：10 米内整趟收队回家。
        const raw = ctx.raw() || {};
        const nearNow = nearestZombie(raw);
        if (nearNow < abortDist) {
          yield ctx.emit("僵尸进到 " + metres(nearNow) + " 米了，收队", "warn");
          return ctx.done(escapeSummary(nearNow, stops, taken, "箱子不翻了"));
        }
        if (nearNow < safeDist) {
          // 站得比警戒带还近（只有把 safeDist 调高过 10 米才会走到这里）：这一站不伸手。
          skipped += 1;
          yield ctx.emit("有人靠过来（" + metres(nearNow) + " 米），这一站先不翻了", "warn");
          break;
        }

        const held = carriedIds(raw);
        const pick = bestPick(raw, lootRadius, held, carried, budget, maxWeight, allowDangerous, stats);
        if (pick === null) break;

        const itemId = pick.item.id;
        const name = String(pick.item.name || pick.item.fullType || "东西");
        const label = tierLabel(pick.tier);
        const key = String(pick.box.containerKey);

        // 太远就先走过去；同一个容器扑空过一次就不再试。
        if (badBoxes[key] !== true && pick.distance > REACH) {
          // ── 走近容器之前再回读一次距离（第 16 代）──────────────
          const approachNear = nearestZombie(ctx.raw() || {});
          if (approachNear < abortDist) {
            yield ctx.emit("僵尸进到 " + metres(approachNear) + " 米了，收队", "warn");
            return ctx.done(escapeSummary(approachNear, stops, taken, "还没走到箱子"));
          }
          const boxZ = Number.isFinite(Number(pick.box.z)) ? Number(pick.box.z) : floorOf(raw, startZ);
          const approach = yield ctx.call("nav_approach", {
            x: Number(pick.box.x),
            y: Number(pick.box.y),
            z: boxZ
          });
          if (!approach || approach.ok !== true) {
            badBoxes[key] = true;
            approachMisses += 1;
            if (approachMisses >= MISS_LIMIT) {
              yield ctx.emit("路被挡住了", "warn");
              break;
            }
            continue;
          }
        }

        const request = { itemId: itemId, from: pick.box.containerKey, to: "inventory" };
        const result = yield ctx.call("transfer_item", request);
        if (!result || result.ok !== true) {
          lastError = result && result.error ? String(result.error) : "桥没接受搬运";
          misses += 1;
          if (misses >= MISS_LIMIT) {
            yield ctx.emit("手不听使唤，先停下", "warn");
            break;
          }
          continue;
        }
        pulled += 1;

        // 桥说 ok 只是意图被接受。搬运动作异步落地，回读允许等；
        // waitUntil 每回合只 emit 一行空浮字，不会顶掉正在跑的搬运。
        let landed = yield* lib.waitUntil(
          ctx,
          () => carriedItem(ctx.raw() || {}, itemId),
          CONFIRM_ROUNDS
        );

        if (!landed) {
          // 还没验到：再催一次同一笔搬运（重复下达等于续租，不会多搬一件）。
          const again = yield ctx.call("transfer_item", request);
          if (!again || again.ok !== true) {
            lastError = again && again.error ? String(again.error) : lastError || "重试也被拒";
          }
          landed = yield* lib.waitUntil(
            ctx,
            () => carriedItem(ctx.raw() || {}, itemId),
            RETRY_ROUNDS
          );
        }

        const after = ctx.raw() || {};
        if (landed && carriedItem(after, itemId)) {
          carried = liveWeight(after, carried + pick.weight);
          taken += 1;
          misses = 0;
          tierTakes[pick.tier] = (tierTakes[pick.tier] || 0) + 1;
          yield ctx.emit("+1 " + name + (label ? "（" + label + "）" : ""), "gain");
          continue;
        }

        // 等也等了、催也催了，还是不在包里 —— 这一件才算真 miss。
        carried = liveWeight(after, carried);
        misses += 1;
        lastError = lastError || "搬运没落地";
        if (misses >= MISS_LIMIT) {
          yield ctx.emit("手不听使唤，先停下", "warn");
          break;
        }
      }
    }
    if (taken >= maxTakes) break;
  }

  const blockedNote = blocked > 0 ? "，" + blocked + " 个点走不过去" : "";
  const skipNote = skipped > 0 ? "，" + skipped + " 处有僵尸靠近跳过" : "";

  if (taken === 0) {
    if (stats.seen > 0 && stats.unfit >= stats.seen) {
      return ctx.done(
        "走了 " + stops + " 个点，看到 " + stats.seen + " 件但都装不下（负重 " +
          carried.toFixed(1) + "/" + maxWeight + "）" + skipNote + blockedNote
      );
    }
    const note = lastError ? "（" + lastError + "）" : "";
    if (stats.seen > 0) {
      return ctx.done(
        "走了 " + stops + " 个点，看到 " + stats.seen + " 件，" + stats.unfit +
          " 件装不下，" + pulled + " 次搬运没落地" + note + skipNote + blockedNote
      );
    }
    return ctx.done("走了 " + stops + " 个点，没找到能拿的东西" + skipNote + blockedNote);
  }

  const parts = [];
  for (const tier of tierOrder()) {
    if ((tierTakes[tier] || 0) > 0) parts.push(tierLabel(tier) + " " + tierTakes[tier]);
  }
  const detail = parts.length > 0 ? "（" + parts.join("、") + "）" : "";
  return ctx.done(
    "扫了 " + stops + " 处，拿走 " + taken + " 件" + detail +
      "，负重 " + carried.toFixed(1) + "/" + maxWeight + skipNote + blockedNote
  );
}
