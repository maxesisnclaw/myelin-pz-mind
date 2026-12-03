/**
 * 提前备布 —— 由「预防」触发，不是由「有伤口」触发。
 *
 * ── 为什么非要一个「没有伤口也去备布」的技能 ────────────────────
 * make_bandage 的第一句话是「没有敞着的伤口，不用找布」——
 * 它是**自救链路**：伤口已经在那儿了，才去追布。
 * 可上一代真正的死因是：身上一处伤口都没有的时候，全屋一处布都没有；
 * 等到被抓出第一道口子，流血 + 没布可包，一条命在几分钟里走完。
 * 现场（本世代开局）就是这个形状：厨房里剁肉刀握在手上、冰箱冷冻层有食物，
 * 背包里只有一块用剩的抹布，客厅 2149,6092 的架子上摆着 3 张窗帘布
 * （Base.Sheet，rippable = RipSheets）—— 能撕成布条的好东西，
 * 而做这件事的窗口正好是「现在没伤、也没僵尸贴脸」的这几分钟。
 *
 * 所以本技能和 make_bandage 的分工钉死：
 *   · 触发条件：**本技能从不看 injuries**。没有伤口不是退出的理由，
 *     恰恰是它该动手的理由（文件里一行伤口判据都没有，别加回来）。
 *   · 目标：params.need（默认 4）条「敷料 / 布条」躺在背包里，够数就收工。
 *   · 拿什么、什么算布：只问 lib.loot.tierOf 与 lib.isDressingItem，
 *     本文件**不另写一份词表**（第 7 代就是两份词表打架，把抹布判成空气）。
 *
 * ── 四步走（次序就是性价比）──────────────────────────────────────
 *   一、清点：背包里已经有几条敷料/布条？到 params.need 就立刻 ctx.done
 *      「已经备够」，一步都不多走。
 *   二、就地撕：背包里本来就有的可撕布料（窗帘布 / 床单 / 抹布这类），
 *      不用走路、几乎无声，先撕——撕下来就是布条。
 *      判据只看引擎字段：item.rippable 或 item.rippableWorn 是
 *      "RipSheets" / "RipClothing"（true 也认）。
 *      身上穿着的（equipped）默认不动，见下面 tearWorn 那一节。
 *   三、翻箱：params.radius（默认 8 格）内的容器里找 medical / fabric 档的货
 *      （窗帘布 Sheet、抹布、布条、绷带）。走过去 → transfer_item 到背包
 *      → **回读背包确认真的在手上**（lib.loot.carriedItem）。
 *      布条类的当场撕开；药片 / 消毒水这类「医用但不是布」的一律不拿，只记账。
 *   四、撕身上的（tearWorn = true 时才走）：先捡白给的，最后才动自己身上的防护，
 *      见下面「身上衣物」那一整节。
 *
 * ── 撕布的两条硬规矩（第 22 代用命换来的，原样照搬）─────────────
 *   一、菜单索引会漂、0 号恒为空、系统项会插在前面。所以先用
 *      「永不匹配的 expectFn」探针只读扫 [1..probeMax]，逐个比对回执里的 fn；
 *      **只有 fn 完全等于目标函数名才正式点它**。
 *      扫完都没扫到就记成「这件不能撕」，不是失败重试，更不许猜索引
 *      （猜索引的下场是把牛奶点成「装备」）。
 *   二、桥回 ok 只代表「意图被接了」。撕完必须回读背包：布条件数真的变多，
 *      或者那件布整体消失，才算撕成功；否则如实说「桥接了撕的动作，但背包没变」。
 *
 * ── 第 56 代实测一：毛巾撕不动，别为它白跑一趟（lib 侧已修）────
 * 只读探针实测 Base.BathTowel（毛巾，itemId 1724449620，equipped:false）：
 *   path[1] OnPrimaryWeapon / path[2] OnSecondWeapon /
 *   path[3] onDropItems   / path[4] onPlaceItemOnGround
 *   path[5] 之后一律 no option —— **菜单里根本没有「撕开衣服」**。
 * lib/dressing.js 的可撕白名单里原来含 towel，于是毛巾被算成布源，
 * 本技能为它白探 8 格、最后还报「8 格内没有放着绷带/布条/抹布/窗帘布的容器」
 * （而毛巾就在身上，从没被当成过布源，两句话互相打脸）。
 * 现在 lib.isTearableCloth 已经把毛巾挡掉；本文件这边一个字都没加词表，
 * 所以「谁算布」仍然只有 lib 一份答案。
 *
 * ── 第 56 代实测二 / 第 57 代照抄落地：穿在身上的衣服，撕的入口不会出现 ──
 * 本代已**当场验证整条链**，下面这一串是逐帧实测的记录，下一代不用重新探：
 *
 *   长袖 T 恤 itemId 114459988，equipped:true 时菜单 [1..8] 是
 *     [1] OpenHandcraftWindow 制作 / [2] onInspectClothing 检查 /
 *     [3] onUnEquip 解除装备   / [4] onDropItems 扔掉 /
 *     [5] onPlaceItemOnGround 放置物品 / [6] onPutItems 放入容器 /
 *     [7] 子菜单头（不可执行） / [8] no option
 *   —— 没有撕开项。此时 item 上的字段是 rippableWorn:"RipClothing"。
 *
 *   执行 [3] ISInventoryPaneContextMenu.onUnEquip 之后，**同一件 item** 的字段
 *   从 rippableWorn:"RipClothing" 变成 rippable:"RipClothing"，菜单整个重排成
 *     [1] onWearItems 穿上 / [2] OnNewCraft 撕开衣服 /
 *     [3] OpenHandcraftWindow 制作 / [4] onInspectClothing 检查
 *   对 [2] ISInventoryPaneContextMenu.OnNewCraft 下发 → 背包多出 **4 条
 *   Base.RippedSheets**（每条 weight 0.1、bandagePower 2）。
 *
 * 所以 tearWorn 走的就是这条被验证过的路，一行都不许自己发挥：
 *   (1) 用永不匹配的 expectFn 只读扫菜单 [1..8]；409 option_changed 不是失败，
 *       它就是把该项真实的 fn / label 回显出来；
 *   (2) 目标衣物 equipped === true 时，菜单里不会有 OnNewCraft ——
 *       先找 fn === "ISInventoryPaneContextMenu.onUnEquip" 的那一格并执行它；
 *   (3) 脱完**重新扫一遍菜单**（绝不复用脱之前的索引：实测 8 项变 4 项，
 *       原来 [3] 是 onUnEquip，脱完 [3] 已经变成 OpenHandcraftWindow），
 *       找 fn === "ISInventoryPaneContextMenu.OnNewCraft" 并执行；
 *   (4) 回读背包验收：认 fullType === "Base.RippedSheets"（或 medical.canBandage
 *       且名字像布条）的**新增件数**，这才是「撕出 M 条布条」里的 M；
 *   (5) 撕失败的那件用菜单里的 onWearItems 原样穿回去（探不到再退回 wear_item
 *       原语兜底），绝不为了一条布让人裸着。
 *
 * tearWorn 的分寸（默认 false，行为与旧版逐字一致）：
 *   · 只在**安全窗口**里动手：最近僵尸不超过 tearWornRange（默认 6 米，
 *     并且这个参数的下限就被钉在 6 米 —— 任务规格是「超过 6 米才动手」，
 *     谁也别把它调松）；脱之前、以及点「撕开衣服」之前各查一次；
 *   · **优先脱最不值钱的那件**：长袜 / 短袜(10) → 短裤(20) → 长袖T恤 / 衬衫(40)
 *     → 长裤 / 裙子(50) → 内裤 / 文胸(60) → 其它(80)；同档里先撕更破的那件；
 *   · **有护甲的绝不脱**（clothing.armor > 0，或名字带 kevlar / armor / 护甲 / 防弹）；
 *   · 鞋 / 靴 / 帽 / 头盔 / 手套 / 皮带 / 口罩 / 眼镜 / 雨衣 / 皮衣 / 夹克一律不脱；
 *   · 只碰引擎自己标了 rippableWorn 的（没标的连脱都别脱，脱了也是白折腾）。
 *     本代现场印证：Base.Socks_Ankle（短袜）虽然排在最前，但身上没有 rippableWorn，
 *     于是被这条挡住；真正可脱的是 T 恤(40) 与紧身裤(50)，先脱 T 恤 —— 正合规格。
 *
 * ── 安全感：全程步行，僵尸 6 米收队 ─────────────────────────────
 *   · 所有移动一律 run:false。跑起来的噪音半径极大，会持续把整条街的僵尸
 *     吸过来；为了一张窗帘布不值得。
 *   · 最近僵尸 < RETREAT_RANGE（6 米）立刻收队，并把这句如实写进收尾。
 *   · 每一步都 yield：主循环、翻箱循环、撕身上循环每一圈开头先打一帧静默浮字，
 *     同一帧绝不可能转第二圈（保险丝，别再引入「同一帧空转」的路）。
 *
 * ── 收尾的口径（一个字都不许含糊）────────────────────────────────
 *   「现有 N 条布（从容器拿了 a 件、撕了 b 件）」
 *   a = 真的搬进背包并回读确认过的容器件数；
 *   b = 真的撕成功并回读验收过的件数（包里 + 身上）；
 *   N = 现在背包里 isDressingItem 为真的件数（现成敷料 + 撕下来的布条）。
 *   走过 tearWorn 时必须原话报「脱了 N 件、撕出 M 条布条」，
 *   撕不成的要说清「已经穿回去」还是「没能穿回去」。
 *   还没撕的布料另外单独报一句，绝不并进 N 里冒充成品。
 */
export const SKILL_META = {
  name: "stock_dressings",
  description:
    "Preventive cloth stocking that never looks at injuries: count the dressings and strips already in the pack "
    + "(lib.loot.tierOf / lib.isDressingItem, no local word list) and stop at once saying 'already stocked' when "
    + "params.need (default 4) is met; otherwise tear rippable cloth already carried (item.rippable / rippableWorn "
    + "of RipSheets or RipClothing), then loot medical / fabric goods (sheets, dish cloths, rags, bandages) from "
    + "containers within params.radius (default 8 tiles) by walking up with run:false, transferring into the "
    + "inventory and re-reading the pack to prove each item landed. With params.tearWorn true it then also strips "
    + "the cheapest worn garment (socks, then shorts, then a shirt, then trousers, then underwear; never anything "
    + "with clothing.armor > 0, never shoes / boots / hats / gloves / belts / rain gear / leather): probe the menu "
    + "read-only for onUnEquip, click it, re-read equipped === false, RE-PROBE the changed menu for OnNewCraft, "
    + "click only that, and count the new Base.RippedSheets as the yield; if a tear fails it wears the garment back "
    + "through the onWearItems menu entry. A tear only happens when the nearest zombie is beyond params.tearWornRange "
    + "(default 6 metres, never settable looser) and only counts when re-reading shows more strips. It closes with "
    + "'currently N strips (took a items from containers, tore b items)' plus 'stripped N garments, tore out M strips'.",
  params: {
    need: "how many dressings / strips to keep in the pack (default 4); when already met it stops immediately",
    radius: "container search radius in tiles (default 8)",
    probeMax: "how many menu slots to probe read-only per item (floor 8, default 8)",
    confirmRounds: "rounds to wait for a transfer or a tear to land before re-reading (default 8)",
    tearWorn: "also strip clothes you are wearing (default false): probe onUnEquip, take it off, re-probe the new "
      + "menu, click OnNewCraft, count the new Base.RippedSheets, and wear it back through onWearItems if the tear "
      + "fails; cheapest garment first, never anything with armour",
    tearWornRange: "metres of clearance required before taking a worn garment off (default 6, hard floor 6)"
  }
};

/* ══ 协程的 5ms 硬预算（第 58 代，崩在 execution exceeded 5 ms 之后画下的红线）══
 *
 * 协程里**每两个 yield 之间**就是一个同步片，软层只给它 5 毫秒；超了就从 #next
 * 里抛出来，整条技能在半路当场死掉（本代实测：室内厨房、附近 10 个容器、
 * 僵尸 5.6 米，params {tearWorn:true, tearWornRange:6} 跑到一半崩）。
 *
 * 所以规矩只有一条，写在这里给后面每一代看：
 *   **任何圈数会随「容器数」或「物品数」增长的循环，都必须自带 yield 心跳。**
 * 心跳就是一声空浮字 ctx.emit("", "act")：只打一个字、不碰身体、不花钱，
 * 但它把 5ms 预算切成一段一段，让超时永远有出口。
 *
 * 本文件的具体用法：
 *   · 扫容器：每 HEARTBEAT_BOXES 个容器让出一帧；
 *   · 扫物品 / 背包候选 / 收尾的小账：每 HEARTBEAT_ITEMS 件让出一帧；
 *   · 排序（量级同样会随容器涨）单独占一片：先心跳，再排序；
 *   · 等待异步落地（settle）一拍一次 yield，并且每一拍只取一次快照。
 * 纯单遍计数（dressingCount / stripCount / looseFabricCount）本身是线性一趟、
 * 谓词很轻，且只在**已经 yield 过**的那一拍里各调一次，不会堆进长循环；
 * 谁要在这类计数里加正则或 lib 调用，先给它配心跳再动。
 * 谁往这里加遍历，谁负责加心跳 —— 「一段不 yield 的长循环」已经把我们弄崩第三次了。
 */
const HEARTBEAT_BOXES = 4;
const HEARTBEAT_ITEMS = 8;

/** 「撕开衣服」「解除装备」「穿上」的菜单函数名稳定，索引每次都漂 —— 只认这三个名字。 */
const TEAR_FN = "ISInventoryPaneContextMenu.OnNewCraft";
const UNEQUIP_FN = "ISInventoryPaneContextMenu.onUnEquip";
const WEAR_FN = "ISInventoryPaneContextMenu.onWearItems";
/** 探针用的永不匹配值（桥会在执行前拒绝并回显真实 fn / label，只读、无副作用）。 */
const PROBE_FALLBACK = "PROBE_NEVER_MATCH";
/** 现场实测索引会漂到 5 以后（皮带 path[5] 是子菜单头），所以至少扫满 8 格。 */
const PROBE_FLOOR = 8;

/** 步数封顶：探针 + 走路 + 搬运 + 回读等待，绝不无限。 */
const MAX_STEPS = 320;
/** 每遍循环（就地撕 / 翻箱 / 撕身上）的轮数上限，撞上限宁可停下报账。 */
const MAX_ROUNDS = 20;
/** 撕身上衣物的轮数上限：一两件就到头，绝不把衣柜扒空。 */
const MAX_WORN_ROUNDS = 4;
/** 一趟最多列几件候选（池子只是「先试哪几件」，不是清单）。 */
const POOL_CAP = 12;

/** 收队线（米）：最近僵尸进到这个距离就不走动、不撕布，先撤。 */
const RETREAT_RANGE = 6;
/**
 * 脱衣服的收队线（米）默认值。
 * 第 57 代：任务规格钉死「每件撕之前都要检查最近僵尸距离，超过 6 米才动手」，
 * 所以这里与走动线同为 6 米，并且 params 的下限也卡在 6 —— 只允许更保守。
 */
const WORN_RETREAT_RANGE = 6;

/** 目标条数的默认值与上下限。 */
const DEFAULT_NEED = 4;
const NEED_MIN = 1;
const NEED_MAX = 40;
/** 翻箱半径的默认值。 */
const DEFAULT_RADIUS = 8;
const RADIUS_MAX = 40;
/** 异步动作落地的轮数。 */
const DEFAULT_CONFIRM = 8;

/** 引擎的两种「可撕」写法。 */
const RIP_SHEETS = "RipSheets";
const RIP_CLOTHING = "RipClothing";

/** 布条类物品的名字特征（lib 取不到时的本地兜底，与 lib 同口径）。 */
const RAG_HINT =
  /ripped_?sheets|(^|[._\s])rags?([._\s]|$)|bandage|布条|碎布|绷带/i;

/* ── 第 57 代：撕出来的布条，唯一验收口径 ─────────────────────── */

/**
 * 本代实测：撕成之后背包里多出来的是 fullType === "Base.RippedSheets"
 * （长袖 T 恤 1 件 → 4 条，每条 weight 0.1、bandagePower 2）。
 * 所以「撕出 M 条布条」里的 M 只认这一档，不拿 dressingCount 的差不冒充
 * （那个差值会把同时捡到的现成绷带也算成撕出来的）。
 */
const STRIP_FULL_TYPE = "Base.RippedSheets";
const STRIP_HINT = /ripped_?sheets?|布条/i;

/* ── 第 56 / 57 代：身上这件值不值得脱下来撕 ──────────────────── */

/** 有护甲的一律不脱（clothing.armor > 0 或名字里明写）。 */
const WORN_ARMORED = /kevlar|armor|护甲|防弹/i;
/** 这些槽位 / 名字的衣服永远不脱（脱了就是拿命换一条布）。 */
const WORN_NEVER =
  /shoes?|boots?|sneaker|trainer|sandal|slipper|helmet|\bhat\b|\bcap\b|beret|glove|mitten|\bbelt\b|garter|sweatband|\bmask\b|glasses|goggles|apron|\brain\b|leather|jacket|coat|backpack|\bbag\b|鞋|靴|帽|头盔|手套|皮带|腰带|口罩|眼镜|雨衣|皮革|夹克|外套|大衣|背包/i;
/** 槽位层面的同一道硬挡（名字可能不带这些词）。 */
const WORN_NEVER_SLOT = /shoes?|boots?|\bhead\b|hat|glove|belt|mask|glasses|backpack|\bbag\b/i;

/** 优先级标签（数字越小越先脱）：长袜 / 短袜 → 短裤 → 衬衫 → 裤子 → 内裤。 */
const WORN_TIER_UNDERWEAR = /underwear|panties|\bbra\b|文胸|内裤|四角裤/i;
const WORN_TIER_SOCKS = /socks?|stocking|pantyhose|长袜|短袜|厚袜|袜子/i;
const WORN_TIER_SHORTS = /shorts|短裤/i;
const WORN_TIER_SHIRT =
  /t_?shirt|shirt|blouse|camisole|tank_?top|sweater|jumper|cardigan|sweatshirt|hoodie|恤|衬衫|毛衣|背心/i;
const WORN_TIER_PANTS = /pants|trousers|jeans|skirt|dress|robe|裤|牛仔|裙子|连衣裙/i;

/* ── 小工具 ──────────────────────────────────────────────────── */

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function numOf(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  const alt = Number(fallback);
  return Number.isFinite(alt) ? alt : 0;
}

function clampInt(value, fallback, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  const rounded = Math.round(number);
  if (rounded < low) return low;
  if (rounded > high) return high;
  return rounded;
}

function clampNum(value, fallback, low, high) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  if (number < low) return low;
  return number > high ? high : number;
}

function weightOf(item) {
  if (typeof lib.weightOf === "function") return Math.max(0, numOf(lib.weightOf(item), 0));
  return Math.max(0, numOf(item && item.weight, 0));
}

function nameOf(item) {
  return String((item && (item.name || item.fullType)) || "布");
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

function slotOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return "";
  return String(clothing.bodyLocation || "");
}

function tileText(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "未知";
  return String(Math.round(number * 10) / 10);
}

/**
 * 这一拍（这个逻辑步骤）的**唯一**快照。
 * 第 58 代规矩：进来时取一次，把值当参数往下传；绝不在嵌套循环里反复调 ctx.raw() ——
 * 每次取快照都要走一遍整包数据，叠在长循环里就是 5ms 预算的隐形缺口。
 */
function snapshotOf(ctx) {
  return ctx.raw() || {};
}

/* ── 判据：什么算布、什么能撕（一律问 lib，本文件不另抄词表）──── */

/** 这件东西能不能**现在**拿来包伤口（引擎承认的绷带 / 布条）。 */
function isDressing(item) {
  if (!item) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return RAG_HINT.test(textOf(item));
}

/**
 * 这件东西算不算「撕出来的布条」—— 第 57 代唯一验收口径。
 * 一、fullType 就是 Base.RippedSheets（本代实测的形态，最优先）；
 * 二、引擎说 medical.canBandage 且名字 / 全名像布条（形态漂移时的兜底）；
 * 穿在身上的不算（那是贴图 / 衣物，不是手上能用的布条）。
 */
function isStripItem(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (String(item.fullType || "") === STRIP_FULL_TYPE) return true;
  const medical = item.medical;
  if (medical && medical.canBandage === true && STRIP_HINT.test(textOf(item))) return true;
  return false;
}

/** lib.loot 的类别档位（medical / fabric / …）；取不到就返回空串。 */
function lootTier(item) {
  if (!item) return "";
  const loot = lib.loot;
  if (loot && typeof loot.tierOf === "function") {
    const tier = loot.tierOf(item);
    if (tier === null || tier === undefined || tier === "") return "";
    return String(tier);
  }
  return "";
}

/**
 * 这件布的引擎可撕标记：返回 "RipSheets" / "RipClothing" / 空串。
 * 引擎写 rippable（物品档）或 rippableWorn（穿戴档），两种都认，true 也认。
 * 第 56 / 57 代实测提醒：穿着的时候写的是 **rippableWorn**，脱下来才变成 rippable。
 */
function rippableToken(item) {
  if (!item) return "";
  if (item.rippable === true) return RIP_CLOTHING;
  if (item.rippableWorn === true) return RIP_CLOTHING;
  const direct = String(item.rippable === undefined ? "" : item.rippable);
  if (direct === RIP_SHEETS || direct === RIP_CLOTHING) return direct;
  const worn = String(item.rippableWorn === undefined ? "" : item.rippableWorn);
  if (worn === RIP_SHEETS || worn === RIP_CLOTHING) return worn;
  return "";
}

/** 这件衣服有没有护甲（有就绝不脱）。 */
function isArmoredCloth(item) {
  if (!item) return false;
  const clothing = item.clothing;
  if (clothing && typeof clothing === "object") {
    const armor = Number(clothing.armor);
    if (Number.isFinite(armor) && armor > 0) return true;
  }
  return WORN_ARMORED.test(textOf(item));
}

/** 这件穿在身上的东西永远不脱（鞋 / 帽 / 手套 / 皮带 / 雨衣 / 皮革…）。 */
function neverTakeOff(item) {
  if (!item) return true;
  const text = textOf(item);
  if (WORN_NEVER.test(text)) return true;
  const slot = slotOf(item).toLowerCase();
  if (slot !== "" && WORN_NEVER_SLOT.test(slot)) return true;
  return false;
}

/** 这件衣服的「值钱程度」档（越小越先脱）；认不出来给 80（排在所有认得的后面）。 */
function wornTier(item) {
  if (!item) return 80;
  const text = textOf(item);
  const slot = slotOf(item).toLowerCase();
  if (WORN_TIER_UNDERWEAR.test(text) || slot.indexOf("underwear") >= 0) return 60;
  if (WORN_TIER_SOCKS.test(text)) return 10;
  if (WORN_TIER_SHORTS.test(text)) return 20;
  if (WORN_TIER_SHIRT.test(text)) return 40;
  if (WORN_TIER_PANTS.test(text)) return 50;
  return 80;
}

/** 耐久读数：读不到按「还很好」（999），这样「同档先撕更破的」不会乱猜。 */
function conditionOf(item) {
  const clothing = item && item.clothing;
  if (!clothing || typeof clothing !== "object") return 999;
  const value = Number(clothing.condition);
  return Number.isFinite(value) ? value : 999;
}

/* ── 快照读取：背包 / 容器 / 僵尸（全部只吃传进来的快照，不自己取）──── */

function carriedList(raw) {
  return listOf(((raw || {}).inventory || {}).items);
}

function boxList(raw) {
  return listOf(((raw || {}).containers || {}).containers);
}

/** 背包里现成的敷料 / 布条件数 —— 收尾那个 N，唯一口径。 */
function dressingCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isDressing(item)) count += 1;
  }
  return count;
}

/** 背包里撕出来的布条件数 —— 「撕出 M 条」那个 M，唯一口径。 */
function stripCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (isStripItem(item)) count += 1;
  }
  return count;
}

/** 背包里还没撕的布料件数（不并进 N，单独报）。 */
function looseFabricCount(raw) {
  let count = 0;
  for (const item of carriedList(raw)) {
    if (item && item.equipped === true) continue;
    if (isDressing(item)) continue;
    if (lootTier(item) === "fabric") count += 1;
  }
  return count;
}

function itemById(raw, itemId) {
  const wanted = Number(itemId);
  if (!Number.isFinite(wanted) || wanted <= 0) return null;
  for (const item of carriedList(raw)) {
    if (Number(item && item.id) === wanted) return item;
  }
  return null;
}

function hasItemId(raw, itemId) {
  return itemById(raw, itemId) !== null;
}

/** 这件东西还在的话，equipped 是什么；已经不在了返回 null。 */
function equipFlagOf(raw, itemId) {
  const item = itemById(raw, itemId);
  if (!item) return null;
  return item.equipped === true;
}

function typeCount(items, fullType) {
  const wanted = String(fullType || "");
  if (wanted === "") return 0;
  let count = 0;
  for (const item of listOf(items)) {
    if (String((item && item.fullType) || "") === wanted) count += 1;
  }
  return count;
}

/** 配重的唯一小账：还剩多少公斤空位；读不到就是 null（不知道，别当满）。 */
function capacityLeft(raw) {
  const state = (raw || {}).state || {};
  const used = Number(state.inventoryWeight);
  const max = Number(state.maxWeight);
  if (!Number.isFinite(used) || !Number.isFinite(max) || max <= 0) return null;
  return max - used;
}

/** 最近的僵尸（米）；一只都没有是 Infinity。 */
function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
  }
  return nearest;
}

/** 收队线：最近僵尸进 6 米就不走动、不撕布。 */
function threatNear(raw) {
  return nearestZombie(raw) < RETREAT_RANGE;
}

/** 脱衣服 / 点撕之前的收队线（默认 6 米，只允许更保守）。 */
function wornThreatNear(raw, range) {
  const line = clampNum(range, WORN_RETREAT_RANGE, WORN_RETREAT_RANGE, 40);
  return nearestZombie(raw) < line;
}

/* ── 候选去重键：永远返回非空串，不留「记不上」的缝 ───────────── */

function itemKeyOf(item) {
  if (!item) return "anon";
  const id = Number(item.id);
  if (Number.isFinite(id) && id > 0) return "id:" + id;
  const text = String(item.fullType || "") + "|" + String(item.name || "");
  return text === "|" ? "anon" : "ft:" + text;
}

function boxKeyOf(box, item) {
  const where =
    String((box && box.containerKey) || "") !== ""
      ? String(box.containerKey)
      : numOf(box && box.x, 0) + "," + numOf(box && box.y, 0) + "," + numOf(box && box.z, 0);
  return where + "|" + itemKeyOf(item);
}

/* ── 步数预算 / 静默等待 ──────────────────────────────────────── */

function makeBudget() {
  const state = { used: 0 };
  return {
    take: function () {
      if (state.used >= MAX_STEPS) return false;
      state.used += 1;
      return true;
    },
    left: function () {
      return MAX_STEPS - state.used;
    }
  };
}

/**
 * 静默推进若干回合，直到 condition(rawNow) 为真。
 * 只打空浮字、绝不碰身体（搬运 / 撕布 / 脱衣这类异步动作进行中，
 * 任何下发身体的意图都会把它顶掉）。
 *
 * 第 58 代重写（崩溃现场就在这一条路上）：**完全本地的生成器**，
 * 不再委托 lib.waitUntil —— 也不指望别的模块替我们让帧。
 * 每一拍：先 yield 一声空浮字把 5ms 预算切段，再取**这一拍唯一一次**快照，
 * 把它当参数交给 condition（condition 自己不再调 ctx.raw()）。
 * 开头那一次预检是为了保住旧语义：条件本来就成了就一帧都不白等。
 */
function* settle(ctx, rounds, condition) {
  const total = Math.max(1, Math.round(numOf(rounds, 1)));
  const check = typeof condition === "function" ? condition : null;
  if (check && check(snapshotOf(ctx)) === true) return true;
  for (let index = 0; index < total; index += 1) {
    yield ctx.emit("", "act");
    if (check && check(snapshotOf(ctx)) === true) return true;
  }
  return false;
}

/* ── 菜单：探针只读扫描 + 只点 fn 完全匹配的那一项 ────────────── */

function probeToken() {
  if (typeof lib.menuProbeMismatch === "string" && lib.menuProbeMismatch !== "") {
    return lib.menuProbeMismatch;
  }
  return PROBE_FALLBACK;
}

function itemTarget(itemId) {
  if (typeof lib.menuItemTarget === "function") return lib.menuItemTarget(itemId);
  return { kind: "item", itemId: itemId };
}

/** 回显字段可能落在这些地方（不同桥版本嵌套不同），逐个摸一遍。 */
const FN_PATHS = ["fn", "functionName", "option.fn", "option.function", "entry.fn", "current.fn", "path.fn"];
const LABEL_PATHS = ["label", "text", "option.label", "option.text", "entry.label", "current.label", "path.label"];
/** 回执文本里兜底抠函数名：只要带 ISInventoryPaneContextMenu. 前缀的就一定是菜单项。 */
const FN_IN_TEXT = /[A-Za-z0-9_]*ISInventoryPaneContextMenu\.[A-Za-z0-9_]+/;

function digText(node, path) {
  let cursor = node;
  const parts = String(path).split(".");
  for (const key of parts) {
    if (!cursor || typeof cursor !== "object") return "";
    cursor = cursor[key];
  }
  return typeof cursor === "string" ? cursor : "";
}

function firstText(node, paths) {
  for (const path of paths) {
    const value = digText(node, path);
    if (value !== "") return value;
  }
  return "";
}

/**
 * 把一次 interact_invoke 的回执压成可判断的形状。
 *
 * 第 57 代替换：lib.menuReadProbe 优先（它已经处理了 submenu header / no option 两种文本），
 * 但它没覆盖「fn 藏在 data.option.fn」这一类嵌套，也不认「invalid path」这种空档写法；
 * 所以这里在 lib 的结果之上补三层兜底：深层取 fn/label、从错误文本里正则抠函数名、
 * 把 invalid / out of range 也当「这一格没有项」。
 * **409 option_changed 不是失败**：只要它把真实 fn 回显出来，这里就算一次成功的「读」。
 */
function readProbe(result) {
  const data = (result && result.data) || {};
  const raw = [
    String((result && result.error) || ""),
    String(data.message || ""),
    String(data.fn || ""),
    String(data.label || "")
  ].join(" ");
  const hay = raw.toLowerCase();

  let fn = "";
  let label = "";
  let empty = false;
  let submenu = false;
  let resolved = false;

  if (typeof lib.menuReadProbe === "function") {
    const info = lib.menuReadProbe(result);
    if (info && typeof info === "object") {
      fn = String(info.fn || "");
      label = String(info.label || "");
      empty = info.empty === true;
      submenu = info.submenu === true;
      resolved = info.resolved === true;
    }
  }

  if (fn === "") fn = firstText(data, FN_PATHS);
  if (label === "") label = firstText(data, LABEL_PATHS);
  if (fn === "") {
    const hit = FN_IN_TEXT.exec(raw);
    if (hit) fn = String(hit[0]);
  }

  if (hay.indexOf("no option at path") >= 0) empty = true;
  if (hay.indexOf("invalid path") >= 0 || hay.indexOf("out of range") >= 0) empty = true;
  if (hay.indexOf("submenu header") >= 0) submenu = true;

  if (!empty && !submenu && fn !== "") resolved = true;
  else if (!empty && !submenu && resolved && fn === "") resolved = true; // lib 说读到了但没给 fn，仍然算「有项」

  return {
    fn: fn,
    label: label,
    empty: empty,
    submenu: submenu,
    resolved: resolved
  };
}

/**
 * 两个函数名是不是同一个入口。
 * 完整相等算；回显只给短名（去掉 ISInventoryPaneContextMenu. 前缀）时，
 * 尾段在 "." 边界上完全一致也算 —— 别因为少个前缀就判「这项不存在」。
 */
function sameFn(left, right) {
  const a = String(left || "").toLowerCase();
  const b = String(right || "").toLowerCase();
  if (a === "" || b === "") return false;
  if (a === b) return true;
  const long = a.length >= b.length ? a : b;
  const short = a.length >= b.length ? b : a;
  const tail = long.slice(long.length - short.length - 1);
  return tail === "." + short;
}

function describeCallError(result) {
  if (!result) return "桥没有回执";
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || "").trim();
  return text !== "" ? text : "桥拒了这一项";
}

/**
 * 只读扫描 [1..probeMax]，返回函数名**等于** wanted 的那一项的真实索引。
 *
 * 每格都是探针（永不匹配的 expectFn），桥在执行前就拒绝并回显真实 fn / label，
 * 所以这一步绝不会有副作用；桥回的 409 option_changed **不是失败，是回显**。
 * 每一圈都是一次 yield，不可能在一帧里转完。
 *
 * wanted 是参数：同一套探针既找 OnNewCraft（撕）、也找 onUnEquip（脱）、
 * 也找 onWearItems（穿回去）。索引每次都漂，所以永远现探现点，绝不缓存。
 * **同一件东西「穿着」和「脱下来」是两棵不同的菜单树**，换状态必须重探。
 */
function* findMenuIndex(ctx, target, budget, options, wanted) {
  const want = String(wanted || TEAR_FN);
  const limit = Math.max(PROBE_FLOOR, Math.round(numOf(options && options.probeMax, PROBE_FLOOR)));
  for (let index = 1; index <= limit; index += 1) {
    if (!budget.take()) return null;
    const probe = yield ctx.call("interact_invoke", {
      target: target,
      path: [index],
      expectFn: probeToken()
    });
    const info = readProbe(probe);
    if (!info || info.empty) continue;
    if (info.submenu) continue;
    if (!info.resolved) continue;
    if (!sameFn(info.fn, want)) continue;
    return { index: index, fn: info.fn, label: info.label };
  }
  return null;
}

/* ── 撕布：动手前留底，动手后回读验收 ─────────────────────────── */

/**
 * 撕一件**不在身上**的布，并回读验收。
 * 返回 { ok, gained, noOption, skippedThreat, reason }。
 *   · noOption === true 表示「菜单里根本没扫到 OnNewCraft」——
 *     调用方必须记成「这件不能撕」，不是失败重试。
 *   · skippedThreat === true 表示动手前发现僵尸进了 6 米，这件主动放弃。
 *   · 验收口径（第 57 代）：背包里 Base.RippedSheets 件数变多，或者那件布整体消失。
 *     gained 是**真实新增的布条条数**（可能因为形态漂移回读到 0，这时不虚报 1）。
 *
 * 第 58 代：rawIn 是调用方这一圈已经取好的快照（一步一次，别再自己重复取）；
 * 动手前那一次「最后看一眼僵尸」是紧随探针之后的独立步骤，才另取一次快照。
 */
function* tearOne(ctx, item, options, budget, rawIn) {
  const itemId = Number(item && item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, gained: 0, reason: "这件布没有可用 id，撕不了" };
  }
  const head = rawIn && typeof rawIn === "object" ? rawIn : snapshotOf(ctx);
  const before = {
    id: itemId,
    strips: stripCount(head)
  };
  const target = itemTarget(itemId);

  const found = yield* findMenuIndex(ctx, target, budget, options, TEAR_FN);
  if (!found) {
    return {
      ok: false,
      gained: 0,
      noOption: true,
      reason: "菜单 [1.." + Math.max(PROBE_FLOOR, Math.round(numOf(options && options.probeMax, PROBE_FLOOR)))
        + "] 里没有「撕开衣服」，这件不能撕"
    };
  }

  // 动手前最后看一眼：僵尸进 6 米就这件不撕（每件撕之前都必须过这一关）。
  const beforeTear = snapshotOf(ctx);
  if (threatNear(beforeTear)) {
    return {
      ok: false,
      gained: 0,
      skippedThreat: true,
      reason: "最近僵尸 " + tileText(nearestZombie(beforeTear)) + " 米（不到 " + RETREAT_RANGE + " 米），这件先不撕"
    };
  }

  if (!budget.take()) return { ok: false, gained: 0, reason: "步数用完了" };
  const result = yield ctx.call("interact_invoke", {
    target: target,
    path: [found.index],
    expectFn: found.fn
  });
  if (!result || result.ok !== true) {
    return { ok: false, gained: 0, reason: "点「撕开衣服」被桥拒了：" + describeCallError(result) };
  }

  let outcome = { ok: false, gained: 0 };
  const rounds = Math.max(12, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
  yield* settle(ctx, rounds, function (rawNow) {
    const gained = Math.max(0, stripCount(rawNow) - before.strips);
    const gone = !hasItemId(rawNow, before.id);
    if (gained > 0 || gone) {
      outcome = { ok: true, gained: gained };
      return true;
    }
    return false;
  });
  if (outcome.ok === true) return { ok: true, gained: outcome.gained, reason: "" };
  return {
    ok: false,
    gained: 0,
    reason: "桥接了撕的动作，但回读背包没多出布条、那块布也还在"
  };
}

/* ── 第 57 代：撕身上穿着的那件（先脱 → 重探菜单 → 撕）──────────── */

/**
 * 把脱下来的衣服穿回去 —— 优先走菜单里的 onWearItems（本代实测脱完 [1] 就是它），
 * 探不到再退回 wear_item 原语兜底。撕失败绝不为了一条布丢了防护。
 *
 * 返回 { ok, state, text }：
 *   state = "worn"   已经穿在身上（本来就没脱 / 刚穿回去 / 原本就是它）；
 *   state = "gone"   整件被撕没了，不用穿；
 *   state = "failed" 没能穿回去 —— 收尾必须如实说「身上少一件防护」。
 */
function* wearBack(ctx, itemId, options, budget) {
  const flag = equipFlagOf(snapshotOf(ctx), itemId);
  if (flag === null) return { ok: true, state: "gone", text: "那件已经撕没了，不用穿回" };
  if (flag === true) return { ok: true, state: "worn", text: "还穿在身上" };

  const target = itemTarget(itemId);

  // 一、菜单里的「穿上」（本代实测：脱完菜单 [1] 就是 onWearItems）。
  const wearEntry = yield* findMenuIndex(ctx, target, budget, options, WEAR_FN);
  if (wearEntry && budget.take()) {
    const result = yield ctx.call("interact_invoke", {
      target: target,
      path: [wearEntry.index],
      expectFn: wearEntry.fn
    });
    if (result && result.ok === true) {
      const rounds = Math.max(6, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
      const done = yield* settle(ctx, rounds, function (rawNow) {
        return equipFlagOf(rawNow, itemId) === true;
      });
      if (done === true) return { ok: true, state: "worn", text: "已经穿回去（onWearItems）" };
    }
  }

  // 二、兜底：wear_item 原语。
  if (!budget.take()) return { ok: false, state: "failed", text: "没能穿回去（步数用完了）" };
  const second = yield ctx.call("wear_item", { itemId: Number(itemId) });
  if (!second || second.ok !== true) {
    return { ok: false, state: "failed", text: "没能穿回去（" + describeCallError(second) + "）" };
  }
  const rounds = Math.max(6, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
  const done = yield* settle(ctx, rounds, function (rawNow) {
    return equipFlagOf(rawNow, itemId) === true;
  });
  if (done === true) return { ok: true, state: "worn", text: "已经穿回去（wear_item 兜底）" };
  return { ok: false, state: "failed", text: "没能穿回去（回读 equipped 还是 false）" };
}

/**
 * 撕身上穿着的那一件。顺序钉死（本代当场验证过的证据链，照抄即可）：
 *   一、目标 equipped === true 时才脱：菜单里不会有 OnNewCraft，
 *      先探 fn === ISInventoryPaneContextMenu.onUnEquip 并执行它 → 回读 equipped === false；
 *   二、**重新探菜单** —— 脱完菜单整个重排（实测 8 项变 4 项），旧 path 一律作废；
 *   三、找 fn === ISInventoryPaneContextMenu.OnNewCraft → 点它
 *      → 回读背包多出 Base.RippedSheets（实测 1 件长袖 T 恤 = 4 条）；
 *   四、任何一步没成就尽力穿回去（onWearItems），并把「已穿回 / 没能穿回」如实带回去。
 *
 * 返回 { ok, gained, removed, noOption, skippedThreat, wornBack, reason }
 *   removed     —— 这一趟真的把这件从身上脱下来了吗（收尾「脱了 N 件」里的 N）；
 *   gained      —— 真的回读到的布条新增条数；
 *   wornBack    —— "none"（没脱 / 撕成功不用穿）| "worn" | "gone" | "failed"。
 *
 * 第 58 代：每一步只取一次快照（head → 脱后 → 撕前），不再在同一步里反复调 ctx.raw()。
 */
function* tearWornOne(ctx, item, options, budget) {
  const itemId = Number(item && item.id);
  const name = nameOf(item);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return {
      ok: false, gained: 0, removed: false, wornBack: "none",
      reason: "这件衣服没有可用 id，脱不了也撕不了"
    };
  }
  const target = itemTarget(itemId);
  const range = options && options.tearWornRange;
  let removed = false;

  // 一、还穿着就先脱 —— 只有 fn 完全等于 onUnEquip 才点它。
  const head = snapshotOf(ctx);
  const wornNow = equipFlagOf(head, itemId);
  if (wornNow === null) {
    return {
      ok: false, gained: 0, removed: false, wornBack: "none",
      reason: "这件已经不在背包里了"
    };
  }
  if (wornNow === true) {
    if (wornThreatNear(head, range)) {
      return {
        ok: false, gained: 0, removed: false, wornBack: "none", skippedThreat: true,
        reason: "最近僵尸 " + tileText(nearestZombie(head)) + " 米（不到 "
          + tileText(clampNum(range, WORN_RETREAT_RANGE, WORN_RETREAT_RANGE, 40)) + " 米），不脱"
      };
    }
    const offEntry = yield* findMenuIndex(ctx, target, budget, options, UNEQUIP_FN);
    if (!offEntry) {
      return {
        ok: false, gained: 0, removed: false, noOption: true, wornBack: "none",
        reason: "菜单 [1.." + Math.max(PROBE_FLOOR, Math.round(numOf(options && options.probeMax, PROBE_FLOOR)))
          + "] 里没有「解除装备」，这件不脱也不撕"
      };
    }
    if (!budget.take()) {
      return { ok: false, gained: 0, removed: false, wornBack: "none", reason: "步数用完了" };
    }
    const offResult = yield ctx.call("interact_invoke", {
      target: target,
      path: [offEntry.index],
      expectFn: offEntry.fn
    });
    if (!offResult || offResult.ok !== true) {
      return {
        ok: false, gained: 0, removed: false, wornBack: "none",
        reason: "点「解除装备」被桥拒了：" + describeCallError(offResult)
      };
    }
    const offRounds = Math.max(10, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
    const offDone = yield* settle(ctx, offRounds, function (rawNow) {
      return equipFlagOf(rawNow, itemId) === false;
    });
    if (offDone !== true) {
      return {
        ok: false, gained: 0, removed: false, wornBack: "none",
        reason: "桥接了脱衣服的动作，但回读 equipped 还是 true"
      };
    }
    removed = true;
  }

  // 二、脱完（或本来就脱着）之后：重新取基线、**重新探菜单**，绝不复用旧索引。
  const beforeStrips = stripCount(snapshotOf(ctx));
  const tearEntry = yield* findMenuIndex(ctx, target, budget, options, TEAR_FN);
  if (!tearEntry) {
    const back = yield* wearBack(ctx, itemId, options, budget);
    return {
      ok: false, gained: 0, removed: removed, noOption: true, wornBack: back.state,
      reason: "脱下 " + name + " 之后菜单里仍没有「撕开衣服」，这件不能撕（" + back.text + "）"
    };
  }

  // 动手前最后确认一次僵尸距离：每件撕之前都必须过 6 米这一关。
  const beforeTear = snapshotOf(ctx);
  if (wornThreatNear(beforeTear, range)) {
    const back = yield* wearBack(ctx, itemId, options, budget);
    return {
      ok: false, gained: 0, removed: removed, skippedThreat: true, wornBack: back.state,
      reason: "最近僵尸 " + tileText(nearestZombie(beforeTear)) + " 米，这件不撕了（" + back.text + "）"
    };
  }

  if (!budget.take()) { /* 步数见底也必须把衣服穿回去 */
    const back = yield* wearBack(ctx, itemId, options, budget);
    return {
      ok: false, gained: 0, removed: removed, wornBack: back.state,
      reason: "步数用完了（" + back.text + "）"
    };
  }
  const tearResult = yield ctx.call("interact_invoke", {
    target: target,
    path: [tearEntry.index],
    expectFn: tearEntry.fn
  });
  if (!tearResult || tearResult.ok !== true) {
    const back = yield* wearBack(ctx, itemId, options, budget);
    return {
      ok: false, gained: 0, removed: removed, wornBack: back.state,
      reason: "点「撕开衣服」被桥拒了：" + describeCallError(tearResult) + "（" + back.text + "）"
    };
  }

  // 三、回读验收：背包里 Base.RippedSheets 变多，或整件衣服消失。
  let outcome = { ok: false, gained: 0 };
  const rounds = Math.max(12, Math.round(numOf(options && options.confirmRounds, DEFAULT_CONFIRM)));
  yield* settle(ctx, rounds, function (rawNow) {
    const gained = Math.max(0, stripCount(rawNow) - beforeStrips);
    const gone = !hasItemId(rawNow, itemId);
    if (gained > 0 || gone) {
      outcome = { ok: true, gained: gained };
      return true;
    }
    return false;
  });
  if (outcome.ok === true) {
    return { ok: true, gained: outcome.gained, removed: removed, wornBack: "none", reason: "" };
  }

  const back = yield* wearBack(ctx, itemId, options, budget);
  return {
    ok: false, gained: 0, removed: removed, wornBack: back.state,
    reason: "桥接了撕的动作，但回读背包没多出布条、衣服也还在（" + back.text + "）"
  };
}

/**
 * 下一步该脱哪件：只挑引擎标了可撕、没护甲、不是鞋帽手套的那件，最不值钱的优先。
 *
 * 第 58 代：生成器。圈数随背包件数增长，所以每 HEARTBEAT_ITEMS 件让出一帧。
 */
function* nextWornCandidate(ctx, raw, tried) {
  let pick = null;
  let seen = 0;
  for (const item of carriedList(raw)) {
    seen += 1;
    if (seen % HEARTBEAT_ITEMS === 0) yield ctx.emit("", "act");
    if (!item) continue;
    if (item.equipped !== true) continue;
    if (isArmoredCloth(item)) continue;
    if (neverTakeOff(item)) continue;
    if (rippableToken(item) === "") continue;
    const key = itemKeyOf(item);
    if (tried && tried.has(key)) continue;
    const rank = wornTier(item);
    const condition = conditionOf(item);
    if (pick === null) {
      pick = { item: item, key: key, rank: rank, condition: condition };
      continue;
    }
    if (rank < pick.rank) {
      pick = { item: item, key: key, rank: rank, condition: condition };
      continue;
    }
    // 同档：先撕更破的那一件（耐久低的更不值钱）。
    if (rank === pick.rank && condition < pick.condition) {
      pick = { item: item, key: key, rank: rank, condition: condition };
    }
  }
  return pick;
}

/* ── 背包里本来就有的可撕布料（就地撕，不用走路）──────────────── */

/**
 * 下一件该撕的：非穿着、带引擎可撕标记、且不是现成敷料（现成敷料直接用，不撕）。
 * 已经试过的键一律跳过。
 * 注意：脱下来没撕成的那件会在这里被重新捡到（字段已变成 rippable），下一趟先撕它。
 *
 * 第 58 代：生成器。圈数随背包件数增长，所以每 HEARTBEAT_ITEMS 件让出一帧
 * （命中「物品档」立即 break 的那条快路保留，不必等心跳）。
 */
function* nextTearCandidate(ctx, raw, tried) {
  let pick = null;
  let seen = 0;
  for (const item of carriedList(raw)) {
    seen += 1;
    if (seen % HEARTBEAT_ITEMS === 0) yield ctx.emit("", "act");
    if (!item) continue;
    if (item.equipped === true) continue;
    if (isDressing(item)) continue;
    if (rippableToken(item) === "") continue;
    const key = itemKeyOf(item);
    if (tried && tried.has(key)) continue;
    // 先撕「物品档」的布（rippable），穿戴档的排后面。
    const rank = String(item.rippable || "") !== "" ? 0 : 1;
    if (pick === null || rank < pick.rank) pick = { item: item, key: key, rank: rank };
    if (rank === 0) break;
  }
  return pick;
}

/* ── 容器货物：一律问 lib.loot.tierOf，本文件不另抄词表 ───────── */

/**
 * 半径内值得为它走一趟的布：能直接包伤口的敷料（排最前），以及布料档。
 * 药片 / 消毒水这类「医用但不是布」的不拿，只计个数，收尾如实说跳过几件。
 *
 * 第 58 代：生成器（崩溃现场就在这条路上）。10 个容器 × 每个最多 6 件，
 * 再叠上 lootTier 与正则，一个人闷头扫完就是 5ms 没了。所以：
 *   · 每 HEARTBEAT_BOXES 个容器让出一帧；
 *   · 容器里的物品每 HEARTBEAT_ITEMS 件也让出一帧（容器可能塞了十几件）；
 *   · 排序量级同样随容器涨，单独占一片：先心跳，再 sort。
 */
function* clothPool(ctx, raw, radius) {
  const rows = [];
  const skipped = { medicalNotCloth: 0 };
  let boxSeen = 0;
  for (const box of boxList(raw)) {
    boxSeen += 1;
    if (boxSeen % HEARTBEAT_BOXES === 0) yield ctx.emit("", "act");
    if (!box) continue;
    if (box.explored === false) continue;
    const distance = numOf(box.distance, Infinity);
    if (distance > radius) continue;
    let itemSeen = 0;
    for (const item of listOf(box.items)) {
      itemSeen += 1;
      if (itemSeen % HEARTBEAT_ITEMS === 0) yield ctx.emit("", "act");
      if (!item) continue;
      if (item.equipped === true) continue;
      const base = {
        box: box,
        item: item,
        weight: weightOf(item),
        distance: distance,
        key: boxKeyOf(box, item)
      };
      if (isDressing(item)) {
        rows.push(Object.assign({ kind: "dressing" }, base));
        continue;
      }
      const tier = lootTier(item);
      if (tier === "fabric") {
        rows.push(Object.assign({ kind: "fabric" }, base));
        continue;
      }
      if (tier === "medical") skipped.medicalNotCloth += 1;
    }
  }
  // 排序不跟扫描挤同一片预算。
  if (rows.length > 1) yield ctx.emit("", "act");
  rows.sort(function (left, right) {
    if (left.kind !== right.kind) return left.kind === "dressing" ? -1 : 1;
    return left.distance - right.distance;
  });
  return { rows: rows.slice(0, POOL_CAP), skipped: skipped };
}

/**
 * 收尾前的小账：身上还穿着几件「可撕、没护甲、不是鞋帽手套」的，几件被挡下。
 * 第 58 代：圈数随背包件数增长 → 每 HEARTBEAT_ITEMS 件让出一帧。
 */
function* tallyWorn(ctx, raw) {
  let wornRippable = 0;
  let wornArmored = 0;
  let seen = 0;
  for (const item of carriedList(raw)) {
    seen += 1;
    if (seen % HEARTBEAT_ITEMS === 0) yield ctx.emit("", "act");
    if (!item) continue;
    if (item.equipped !== true) continue;
    if (rippableToken(item) === "") continue;
    if (isArmoredCloth(item) || neverTakeOff(item)) {
      wornArmored += 1;
      continue;
    }
    wornRippable += 1;
  }
  return { wornRippable: wornRippable, wornArmored: wornArmored };
}

/** 搬运回读：这件东西是不是真的躺在背包里了（异步落地，必须回读）。 */
function landedInPack(raw, plan) {
  const loot = lib.loot;
  if (loot && typeof loot.carriedItem === "function" && Number(plan.id) > 0) {
    if (loot.carriedItem(raw, plan.id) === true) return true;
  }
  if (hasItemId(raw, plan.id)) return true;
  return typeCount(carriedList(raw), plan.fullType) > plan.before;
}

/**
 * 走到容器旁边。全程步行（run: false）—— 跑起来的噪音半径极大，
 * 为了一张窗帘布把整条街的僵尸招来是笔亏本生意。
 * 万一桥不认 run 这个参数，去掉再走一次（不传就是默认步行，同样不会奔跑）。
 */
function* approachBox(ctx, entry, budget) {
  const box = (entry && entry.box) || {};
  const spot = { x: Number(box.x), y: Number(box.y), z: Number(box.z) };
  if (!budget.take()) return { ok: false, reason: "步数用完了" };

  let result = yield ctx.call("nav_approach", {
    x: spot.x,
    y: spot.y,
    z: spot.z,
    run: false
  });
  if (result && result.ok === true) return { ok: true };

  const text = describeCallError(result).toLowerCase();
  if (/run|param|unknown|unsupported|invalid|不支持|未知|多余/.test(text)) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    result = yield ctx.call("nav_approach", { x: spot.x, y: spot.y, z: spot.z });
    if (result && result.ok === true) return { ok: true };
  }
  return { ok: false, reason: "走不到那个容器旁边（" + describeCallError(result) + "）" };
}

/** 从容器里取一件布进背包：先走过去，再搬，搬完回读确认真的在手上。 */
function* takeFromBox(ctx, entry, options, budget) {
  const itemId = Number(entry.item && entry.item.id);
  if (!Number.isFinite(itemId) || itemId <= 0) {
    return { ok: false, reason: "这个容器里那件布没有可用 id" };
  }
  const path = yield* approachBox(ctx, entry, budget);
  if (!path.ok) return path;

  // 一步一次快照：拿这件东西之前同型几件，用来到手后验收。
  const plan = {
    id: itemId,
    fullType: String((entry.item && entry.item.fullType) || ""),
    before: 0
  };
  plan.before = typeCount(carriedList(snapshotOf(ctx)), plan.fullType);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!budget.take()) return { ok: false, reason: "步数用完了" };
    yield ctx.call("transfer_item", {
      itemId: itemId,
      from: entry.box.containerKey,
      to: "inventory"
    });
    const landed = yield* settle(ctx, options.confirmRounds, function (rawNow) {
      return landedInPack(rawNow, plan);
    });
    if (landed === true) return { ok: true };
  }
  return { ok: false, reason: "催了两次也没进背包" };
}

/* ── 主协程 ──────────────────────────────────────────────────── */

export function* run(params, ctx) {
  const asked = params || {};
  const options = {
    need: clampInt(asked.need, DEFAULT_NEED, NEED_MIN, NEED_MAX),
    radius: clampNum(asked.radius, DEFAULT_RADIUS, 1, RADIUS_MAX),
    probeMax: Math.max(PROBE_FLOOR, Math.round(numOf(asked.probeMax, PROBE_FLOOR))),
    confirmRounds: Math.max(2, Math.round(numOf(asked.confirmRounds, DEFAULT_CONFIRM))),
    // tearWorn 默认 false，行为与旧版逐字一致（绝不擅自动身上的衣服）。
    tearWorn: asked.tearWorn === true,
    // 脱衣服的收队线：默认 6 米，下限硬卡 6 米（规格就是「超过 6 米才动手」，只许更保守）。
    tearWornRange: clampNum(asked.tearWornRange, WORN_RETREAT_RANGE, WORN_RETREAT_RANGE, 40)
  };

  const budget = makeBudget();
  const notes = [];
  const triedTear = new Set();
  const triedWorn = new Set();
  let tornCount = 0;
  let tornStrips = 0;
  let wornRemoved = 0;
  let wornTorn = 0;
  let wornStrips = 0;
  let wornWoreBack = 0;
  let wornFailedBack = 0;
  let boxTaken = 0;
  let boxDressings = 0;
  let boxFabric = 0;
  let boxFails = 0;
  let skippedMedical = 0;
  let retreatNote = "";
  let wornGuardNote = "";
  let fullNote = "";

  /** 还差几条 —— 只吃传进来的快照（快照一步取一次，见文件顶部的 5ms 规矩）。 */
  const needLeftOf = function (raw) {
    return Math.max(0, options.need - dressingCount(raw));
  };

  // 一、清点：够了就一步都不走 —— 这是本技能唯一的提前收工理由。
  //     注意：这里**不看 injuries**，没伤口从来不是退出的理由。
  let rawNow = snapshotOf(ctx);
  const startStock = dressingCount(rawNow);
  if (startStock >= options.need) {
    return ctx.done(
      "已经备够：背包里有 " + startStock + " 条布（目标是 " + options.need + " 条），不用再找"
    );
  }
  yield ctx.emit(
    "先备布：现有 " + startStock + " 条，目标 " + options.need + " 条（跟伤口无关）"
      + (options.tearWorn ? "，允许撕身上的衣服" : ""),
    "act"
  );

  // 二、就地撕：背包里本来就有的可撕布料，不用走路、几乎无声。
  let roundsA = 0;
  while (needLeftOf(rawNow) > 0) {
    // 保险丝：每圈开头先让出一帧，同一帧绝不转第二圈。
    yield ctx.emit("", "act");
    rawNow = snapshotOf(ctx); // 这一圈唯一的快照
    roundsA += 1;
    if (roundsA > MAX_ROUNDS) {
      notes.push("就地撕布轮数撞到上限 " + MAX_ROUNDS + "，先收工");
      break;
    }
    if (budget.left() <= 0) break;

    if (threatNear(rawNow)) {
      const metres = tileText(nearestZombie(rawNow));
      retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），收队";
      yield ctx.emit("僵尸 " + metres + " 米，先不撕布", "warn");
      break;
    }

    const pick = yield* nextTearCandidate(ctx, rawNow, triedTear);
    if (!pick) break;
    triedTear.add(pick.key);

    const torn = yield* tearOne(ctx, pick.item, options, budget, rawNow);
    rawNow = snapshotOf(ctx);
    if (torn.ok === true) {
      tornCount += 1;
      tornStrips += torn.gained;
      yield ctx.emit("撕成布条 " + nameOf(pick.item) + (torn.gained > 0 ? "（" + torn.gained + " 条）" : ""), "gain");
      continue;
    }
    if (torn.skippedThreat === true) {
      retreatNote = torn.reason;
      yield ctx.emit("僵尸太近，先不撕布", "warn");
      break;
    }
    notes.push("包里的 " + nameOf(pick.item) + "：" + torn.reason);
    yield ctx.emit("撕不开 " + nameOf(pick.item), "warn");
  }

  // 三、翻箱：半径内找医疗 / 布料档的货，走过去 → 搬进包 → 回读确认 → 能撕就撕。
  if (needLeftOf(rawNow) > 0 && budget.left() > 0) {
    rawNow = snapshotOf(ctx); // 翻箱这一步单独取一次快照
    const poolInfo = yield* clothPool(ctx, rawNow, options.radius);
    const pool = poolInfo.rows;
    skippedMedical += poolInfo.skipped.medicalNotCloth;
    if (pool.length === 0) {
      notes.push(
        tileText(options.radius) + " 格内没有放着绷带 / 布条 / 抹布 / 窗帘布的容器"
      );
    }

    const boxTried = new Set();
    let roundsB = 0;
    for (const entry of pool) {
      // 保险丝：每圈开头先让出一帧。
      yield ctx.emit("", "act");
      rawNow = snapshotOf(ctx); // 这一圈唯一的快照
      roundsB += 1;
      if (roundsB > MAX_ROUNDS) {
        notes.push("翻箱轮数撞到上限 " + MAX_ROUNDS + "，先收工");
        break;
      }
      if (budget.left() <= 0) break;
      if (needLeftOf(rawNow) <= 0) break;
      if (boxTried.has(entry.key)) continue;
      boxTried.add(entry.key);

      const name = nameOf(entry.item);
      if (threatNear(rawNow)) {
        const metres = tileText(nearestZombie(rawNow));
        retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），翻箱收队";
        yield ctx.emit("僵尸 " + metres + " 米，先不翻箱", "warn");
        break;
      }
      const left = capacityLeft(rawNow);
      if (left !== null && left < entry.weight - 1e-6) {
        fullNote = "背包只剩 " + tileText(left) + " 公斤空位，塞不下 " + name;
        notes.push(fullNote);
        continue;
      }

      const taken = yield* takeFromBox(ctx, entry, options, budget);
      rawNow = snapshotOf(ctx);
      if (!taken || taken.ok !== true) {
        boxFails += 1;
        notes.push("没拿进包 " + name + "（" + String((taken && taken.reason) || "未知") + "）");
        yield ctx.emit("没拿进包 " + name, "warn");
        continue;
      }
      boxTaken += 1;
      if (entry.kind === "dressing") boxDressings += 1;
      else boxFabric += 1;
      yield ctx.emit("从容器拿到 " + name, "gain");

      // 布条类的当场撕开；现成敷料直接用，不撕。
      if (needLeftOf(rawNow) <= 0) continue;
      const inHand = itemById(rawNow, entry.item && entry.item.id);
      if (!inHand) {
        notes.push("拿到手的 " + name + " 又不见了");
        continue;
      }
      if (isDressing(inHand)) continue;
      if (rippableToken(inHand) === "") {
        notes.push(name + " 拿在手上，但引擎没标可撕（没有 rippable / rippableWorn）");
        continue;
      }
      if (threatNear(rawNow)) {
        const metres = tileText(nearestZombie(rawNow));
        retreatNote = "最近僵尸 " + metres + " 米（不到 " + RETREAT_RANGE + " 米），收队";
        yield ctx.emit("僵尸 " + metres + " 米，先不撕 " + name, "warn");
        break;
      }
      const torn = yield* tearOne(ctx, inHand, options, budget, rawNow);
      rawNow = snapshotOf(ctx);
      if (torn.ok === true) {
        tornCount += 1;
        tornStrips += torn.gained;
        yield ctx.emit("撕成布条 " + name + (torn.gained > 0 ? "（" + torn.gained + " 条）" : ""), "gain");
        continue;
      }
      if (torn.skippedThreat === true) {
        retreatNote = torn.reason;
        break;
      }
      notes.push(name + "：" + torn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
    }
  }

  // 四、撕身上的（默认关）：先捡白给的，最后才动自己身上的防护。
  //     只有 tearWorn = true 才走这一程；false 时这一段一步都不执行，行为与旧版一致。
  let roundsW = 0;
  if (options.tearWorn) {
    while (needLeftOf(rawNow) > 0 && budget.left() > 0) {
      // 保险丝：每圈开头先让出一帧。
      yield ctx.emit("", "act");
      rawNow = snapshotOf(ctx); // 这一圈唯一的快照
      roundsW += 1;
      if (roundsW > MAX_WORN_ROUNDS) {
        notes.push("撕身上衣物轮数撞到上限 " + MAX_WORN_ROUNDS + "，先收工");
        break;
      }

      if (wornThreatNear(rawNow, options.tearWornRange)) {
        const metres = tileText(nearestZombie(rawNow));
        wornGuardNote = "最近僵尸 " + metres + " 米（不到 " + tileText(options.tearWornRange) + " 米），一件衣服都没脱";
        yield ctx.emit("僵尸 " + metres + " 米，不脱衣服", "warn");
        break;
      }

      const pick = yield* nextWornCandidate(ctx, rawNow, triedWorn);
      if (!pick) break;
      triedWorn.add(pick.key);

      const name = nameOf(pick.item);
      yield ctx.emit("脱下 " + name + " 准备撕", "act");
      const worn = yield* tearWornOne(ctx, pick.item, options, budget);
      rawNow = snapshotOf(ctx);
      if (worn.removed === true) wornRemoved += 1;

      if (worn.skippedThreat === true) {
        wornGuardNote = worn.reason;
        yield ctx.emit("僵尸太近，不脱衣服", "warn");
        break;
      }
      if (worn.ok === true) {
        wornTorn += 1;
        wornStrips += worn.gained;
        tornCount += 1;
        tornStrips += worn.gained;
        yield ctx.emit(
          "撕成布条 " + name + (worn.gained > 0 ? "（" + worn.gained + " 条）" : ""),
          "gain"
        );
        continue;
      }
      if (worn.wornBack === "worn") wornWoreBack += 1;
      else if (worn.wornBack === "failed") wornFailedBack += 1;
      notes.push("身上的 " + name + "：" + worn.reason);
      yield ctx.emit("撕不开 " + name, "warn");
    }
  }

  // 五、收尾：口径一个字都不许含糊。身上那点小账也带心跳，别在最后一帧数完。
  const endRaw = snapshotOf(ctx);
  const total = dressingCount(endRaw);
  const strips = stripCount(endRaw);
  const loose = looseFabricCount(endRaw);
  const wornTally = yield* tallyWorn(ctx, endRaw);
  const wornRippable = wornTally.wornRippable;
  const wornArmored = wornTally.wornArmored;

  const bits = [];
  bits.push(
    "现有 " + total + " 条布（从容器拿了 " + boxTaken + " 件、撕了 " + tornCount + " 件）"
  );
  bits.push(total >= options.need ? "已经备够 " + options.need + " 条的目标" : "还差 " + (options.need - total) + " 条");
  if (boxTaken > 0) bits.push("容器那 " + boxTaken + " 件里，现成敷料 " + boxDressings + "、布料 " + boxFabric);
  if (tornStrips > 0) bits.push("背包里 Base.RippedSheets 一共 " + strips + " 条，其中这趟撕出 " + tornStrips + " 条");
  // 走过 tearWorn 就必须原话交代脱了几件、撕出几条 —— 这是这一趟的主账。
  if (options.tearWorn) {
    bits.push("脱了 " + wornRemoved + " 件、撕出 " + wornStrips + " 条布条");
    if (wornTorn > 0 && wornStrips === 0) {
      bits.push("那 " + wornTorn + " 件撕完回读没数出新布条（形态可能不是 Base.RippedSheets）");
    }
    if (wornWoreBack > 0) bits.push("撕不成的 " + wornWoreBack + " 件已经穿回去");
    if (wornFailedBack > 0) bits.push("另有 " + wornFailedBack + " 件没能穿回去，身上少一件防护");
  } else if (wornRemoved > 0) {
    bits.push("脱了 " + wornRemoved + " 件、撕出 " + wornStrips + " 条布条");
  }
  if (loose > 0) bits.push("另有 " + loose + " 件布料还没撕（引擎没标可撕或撕菜单没探到）");
  if (wornRippable > 0) {
    bits.push(options.tearWorn
      ? "身上还穿着 " + wornRippable + " 件可撕衣物没动（这趟够数了或没探到撕开项）"
      : "身上还穿着 " + wornRippable + " 件可撕衣物，得先脱才能撕，本趟没动（tearWorn=false）");
  }
  if (wornArmored > 0) bits.push("身上另有 " + wornArmored + " 件可撕但带护甲 / 是鞋帽手套的，一律没脱");
  if (skippedMedical > 0) bits.push("容器里另有 " + skippedMedical + " 件医用物资不是布（药片 / 消毒水），没占负重");
  if (boxFails > 0) bits.push("搬运失败 " + boxFails + " 次");
  if (fullNote !== "") bits.push(fullNote);
  if (retreatNote !== "") bits.push("全程步行（run:false），" + retreatNote);
  if (wornGuardNote !== "") bits.push(wornGuardNote);
  if (notes.length > 0) bits.push("过程：" + notes.join("；"));
  if (budget.left() <= 0) bits.push("步数用完了，先停在这里");

  return ctx.done(bits.join("；"));
}
