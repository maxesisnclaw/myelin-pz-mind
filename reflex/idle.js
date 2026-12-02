/**
 * Nothing to do. 这个反射的职责是「待着不动」：不搬东西、不开门、更不关门。
 * 它主动做的事只有四类：一口吃喝、一趟搜刮、（本版新增之外的）一觉，以及受伤之前先把布备好。
 *
 * ── 第 8 代死因铁证（本文件最重要的一条规则）───────────────────────
 * 现场：站在建筑 26 的北墙外 1 米（室外、四周都堵），连续 3 次 door_toggle open
 *       door:2141,6043,0:1，快照里这扇门随即变回 open:false，紧接着
 *       nav_goto 2141,6043 报 nav_failed。开门—被关—进不去，死循环。
 * 凶手就是原来的 nearestFreshDoor()：每帧挑一扇 distance<=6 且 open:true 的门下发
 * close，只有 mem.idleDoorsTried 去重。也就是说——**我刚推开的门，它下一帧就替我关上**。
 *
 * → 顺手关门这套杂活整体停用，降级成两条不许越过的红线：
 *     1) 账本 mem.idleDoorsOpened：记下每扇门「我最近一次看见它开着」的时刻。
 *        30 秒内被我打开过的门（objectKey 相同）一律跳过，绝不 close。
 *     2) 室外（signals.identity.outside === true）且最近的僵尸在 20 格内时，
 *        idle 一律不许发任何 door_toggle —— 这种局面下关门等于把自己锁在门外。
 *   本反射现在**不产生任何 door_toggle**：账照记，门不碰。
 *
 * ── 上一代留下的教训（继续生效）──────────────────────────────────
 * 左脚抓伤感染、健康掉到 54 的时候我正在包扎，可这个反射在没意图的间隙里反复下发
 * door_toggle，把 ISApplyBandage 一次次顶掉（recentActions 里全是 cancelled）。
 * 结论：反射不能只看 control.intent，还要看身体手上有没有活。
 *   1) state.currentActions 非空 / activeMove 在跑 —— 有人在做事，一律不插手。
 *   2) 冷却时间一律用 raw.tick（epoch 毫秒）；mem 不保证持久，所以关键状态既写 mem
 *      也留模块级兜底，容错。
 *
 * ── 第 7 代死因：全仓没有任何槽位会主动吃、喝、睡 ─────────────────
 * 现场：活了 65 分钟，食 0 水 0，疲劳从 0.50 涨到 0.97，endurance 上限被压到 0.24，
 *      最后跑不过僵尸被咬颈致死。
 * → 「生存补给」优先级（本文件主动行为的第一块）：
 *     没有真实威胁（过了 6 格闸门）、没有意图、手上没有活时，按紧急程度依次下发：
 *       一、eat_drink   —— hunger > 0.35 或 thirst > 0.4，且背包里**真的有**能降饥饿的
 *                          食物 / 能喝的液体（判据与 skills/eat_drink.js 完全一致）。
 *                          没有就一件都不派——派出去只会空转、只会顶掉别的活。
 *       二、sleep_bed   —— fatigue > 0.7，且快照容器里真的有一张床（lib.menuBedTargets）。
 *                          没有床时只有疲劳 > 0.85 才去试技能自带的兜底床 key，
 *                          而且重试间隔拉长到 60 秒。
 *     两条都有冷却（吃喝 5 秒、睡觉 20 秒），且只在本帧 bodyFree 时下发，
 *     绝不顶掉 guard 正在跑的包扎 / 找敷料 / 导航。
 *
 * ── 第 18 代死因：饿到过线但包里空空 → supplyStep 什么都不派 → 站在冰箱旁饿死 ──
 * 现场铁证：人站在 livingroom，4 格外的冰箱 obj:2156,6089,0:2:0 是满的
 *   （火腿 1560 卡、橘子酱、桃子、牛奶、巧克力奶），而背包食 0 水 0。
 *   第 7 代那条「没有就一件都不派」的规矩本意是对的（别拿空转顶掉真活），
 *   但它只堵住了「乱派」，没堵住反面：**包里的东西吃完以后，整仓再没有任何槽位
 *   会主动去把吃的找回来。** 于是饥饿一路涨过线，人守着冰箱饿死。
 * → 生存补给新增「一·补」这一块 scroungeStep()：数值真的过线、而包里的东西
 *   对这次的需求**一口都没有**时，主动跑去搜刮。放行条件（全部满足才派）：
 *     · 已经过了 step 开头的 6 格威胁闸门，且没有意图、手上没有活（和吃喝同一把闸门）；
 *     · hunger > HUNGER_TRIGGER 或 thirst > THIRST_TRIGGER —— 正常帧到此为止，
 *       一个容器都不扫；
 *     · stockOf（**继续复用 drinkableOf / fillingOf，绝不另写一套判据**）判定
 *       背包里对过线的那一半确实没有东西：饿了没干粮、渴了没液体，任意一半有就交给「一」；
 *     · control.armed === true 且 control.paused !== true —— 桥没接管时一律静音。
 *       这是现场那一条：armed=false / paused=true 是常态，不静音的话每帧都会派一个
 *       注定 intent_lost 的技能，把 recentActions 刷满、把真活顶掉；
 *     · 快照里真的有一个值得跑一趟的容器（lootNearby：distance 是有限数字且 <= 12 格、
 *       itemCount > 0、同一层、不是床），一个都没有就一件都不派，绝不空转；
 *     · 60 秒冷却，键名 supplyScavengeAt（**不复用** supplyEatAt / supplySleepAt，
 *       免得搜刮把「等会儿再吃一口」的窗口顶掉）；重发前的等待一律走现有
 *       readyToSend / recallAt / rememberAt，和三块老补给同一套口径。
 *   次序：排在「一、吃/喝」之后、「二、睡觉」之前 —— 包里但凡有一口能吃的，
 *   当然先把那一口吃掉（零成本）；而搜刮是一趟出门跑很久的活，睡一觉不会让饥饿变好，
 *   只会让它继续涨，所以饿着的人应该先去把饭找回来，而不是先躺下。
 *   只有「纯疲劳、不饿不渴」的帧才会绕过这一块，落到底下原来的睡觉分支上，行为不变。
 *
 * ── 第 18 代收尾：搜刮改成「两段式」，先近后远 ────────────────────
 * 现场铁证（就是上面那个现场，一点没变）：livingroom 里 5 个容器，
 *   冰箱 obj:2156,6089,0:2:0 距离 4 格，7 件货；
 *   其中培根（Base.Bacon，dangerousUncooked=true）和肉饼（Base.MeatPatty，同样未烹饪）
 *   不算，剩下**五件都是现在就能吃能喝的安全货**：火腿、橘子酱、桃子、牛奶 1L、巧克力奶 0.25L，
 *   合计 1.7 公斤，背包 1.41/8 公斤，装得下且远没到线。
 *   人站在屋里、身上食 0 水 0，最该做的第一件事是走 4 格把这五件搬空。
 * 可上一版直接派 skills/scavenge_run —— 那是一条走门 → 进屋 → 翻柜 → 离屋 → 再找楼的长链，
 * **任何一环被拒（门被锁、窗被堵、桥掉线），整趟就废**，而真正那一口就在 4 格外。
 * 饿急了却先去扫楼，是本末倒置。
 * → scroungeStep 变成两段，两段闸门不同、冷却共用一个键：
 *     一段（近）· supplyBoxNearby 命中 → skills/fridge_grab，参数 {}；
 *     二段（远）· 一段没命中 → skills/scavenge_run，参数 {}（和上一版一字不差）。
 *   为什么近的那一段要多一道「已确认有能吃能喝」的闸门：
 *     距离最近的容器往往只是个书架（现场 3.61 格的架子上是杂志、漫画、胶卷、录像带），
 *     走过去搬 0 件就白跑一趟；只挑**确认过里面真有火腿牛奶**的那一个，才值得为它起身。
 *     判据全部借 lib.value（isEdibleFood / isDrinkItem / isToxicFluid），一份都不重抄 ——
 *     生培根和生肉饼永远不算，牛奶和巧克力奶永远算，这条口径和 fridge_grab 完全一致。
 *   为什么两段必须共用 supplyScavengeAt 这一个冷却键：
 *     一段派出去的 fridge_grab 是「几百帧的活」，它跑起来以后 control.intent 会被占住，
 *     本函数自然让路；可它一旦因为走不到 / 装不下提前收队，下一帧若还没有冷却，
 *     就会出现「这一帧派近的、下一帧又派远的」双发，两个技能互相顶、recentActions 刷满。
 *     共用一把锁，最坏情况是 60 秒后重试一次，绝不会一帧一个。
 *   顺序钉死：bridgeReady → 冷却 → lootNearby（老闸门，原样不动）→ 一段 / 二段。
 *   桥没接管时一律静音，冷却没到时连容器都不扫 —— 每帧开销和上一版一样是零。
 *
 * ── 第 17 代死因：等到流血才想起布，那时候已经晚了 ──────────────────
 * 现场铁证：整整 4 分钟的摘要dòng一直写着「无敷料(撕不出布)」。
 *   背包里只有身份证、钥匙圈和三张伤口贴图（Wound_* 贴图，撕不动）。
 *   09:46 第一口咬下去 → 09:58 伤口从 1 处裂到 5 处 → 09:59 血 0.3%。
 *   中间没有任何一帧有过「能不能包一下」的选项：五处开放伤口同时流血，
 *   包里一张布也没有，bandage 从一开始就不可能有解。
 * 病根不在包扎链（treat_wounds / lib.dressing 早就修好了），而在**时机**：
 *   全仓所有涉及敷料的分支都只在「已经有伤」之后才启动，
 *   于是「备布」这件事永远发生在流血之后——这是结构性迟到。
 * → 本文件新增第三块主动行为 dressingPrep()：**伤还没来的时候就把布备好**。
 *   放行条件全部满足才派，一条不满足就让位：
 *     · 没有意图、手上没有活（和补给同一把闸门，绝不顶掉 guard）；
 *     · 真实威胁在 6 格之外（step 开头的闸门已经保证）；
 *     · 血量 **> 70%** —— 这一条是全部意义所在：血还满的时候才叫「提前」；
 *     · 身上**零**敷料（lib.carriedDressingCount，认得抹布；取不到时用 lib.isDressingItem 数）；
 *     · 当前**没有**需要处理的伤口 —— 一旦有伤或有血流，这件事立刻归 guard 管，
 *       它比这里更清楚该先包哪一处；
 *     · 60 秒冷却（DRESING_PREP_MS），并且只要求备到 PREP_MIN 份就闭嘴。
 *   派的是 skills/make_bandage（撕衣物 / 窗帘），备够就不再来烦。
 *
 * ── 威胁判据（与 tactics v8 对齐，绝不读 threats.nearest）────────────
 *   1) signals.threats.hostileNearest —— 只认 typeof === "number"（null 不是 0）；
 *   2) lib.flee.nearestOf(raw)        —— 同一套真实威胁判据；
 *   3) Infinity                       —— 缺数据就是「没有威胁」。
 * 刻意不读 signals.threats.nearest：那是直线距离，隔墙隔楼板的僵尸也算数。
 */

/** 补给触发线。游戏里 hunger / thirst / fatigue 都是「越大越糟」。 */
const HUNGER_TRIGGER = 0.35;
const THIRST_TRIGGER = 0.4;
const FATIGUE_TRIGGER = 0.7;
/** 疲劳到这个程度、连一张已知的床都没有时，才去赌技能自带的兜底床 key。 */
const DESPERATE_FATIGUE = 0.85;
/** 补给重试间隔（毫秒）：吃/喝便宜，5 秒；睡觉代价大，20 秒；绝望兜底 60 秒。 */
const SUPPLY_RETRY_MS = 5000;
const SLEEP_RETRY_MS = 20000;
const DESPERATE_SLEEP_RETRY_MS = 60000;
/** 快照里多远以内的床才算「够得着」（格）。桥给的容器半径本来就很小。 */
const BED_RADIUS = 12;
/** 4Hz 一帧约 250ms：拿不到 tick 时用桥的 frame 折算。 */
const FRAME_MS = 250;
/** 床类家具的线索词（lib.menuBedTargets 不可用时的本地副本）。 */
const BED_HINT = /bed|bedding|床/i;

/* ── 搜刮（第 18 代死因 + 本版两段式）──────────────────────────── */

/**
 * 快照里多远以内的容器才值得为它跑一趟（格）。
 * 12 格是「走一趟还能回来」的尺度；再远就是另一次出门，不该由待机反射决定。
 * 两段共用同一个半径 —— 一段只是在这道闸门之上再要求「确认里面有能吃能喝」。
 */
const SCROUNGE_RADIUS = 12;
/**
 * 搜刮的重试间隔：搜一趟是几百帧的活，60 秒一次足够。
 * 键名单独一个（supplyScavengeAt），绝不和 supplyEatAt / supplySleepAt 共用；
 * 也**只有这一个**：近（fridge_grab）与远（scavenge_run）两段共用它，
 * 免得出现「这一帧派近的、下一帧又派远的」双发。
 */
const SCROUNGE_RETRY_MS = 60000;

/* ── 备布（第 17 代死因）────────────────────────────────────────── */

/**
 * 备布的血量下限（百分比）：只在「血还满着」的时候做这件事。
 * 这一条是全部意义所在 —— 等到流血了才找布，就是第 17 代的死法。
 */
const PREP_HEALTH_MIN = 70;
/** 备到几份敷料就不再纠缠（两份足够包住一次被咬出来的几处伤）。 */
const PREP_MIN = 2;
/** 备布的重试间隔：撕衣服是慢活，60 秒一次足够，别把身体钉在这上面。 */
const DRESSING_PREP_MS = 60000;

/* ── 门的红线（第 8 代死因）──────────────────────────────────────── */

/** 门的记忆窗口：我刚打开过的门，30 秒内绝不去关。 */
const DOOR_MEMORY_MS = 30000;
/** 室外 + 这个距离（格）内有僵尸时，任何 door_toggle 都是自杀。 */
const DOOR_BLOCK_ZOMBIE = 20;

/**
 * 真实威胁距离（格）。三级取值链，与 reflex/tactics.js v8 完全一致。
 * 一只真实威胁都没有时返回 Infinity —— 缺数据绝不等于「贴脸」。
 */
function nearestThreat(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  const hostile = threats.hostileNearest;
  // 只认真正的有限数字：null / undefined / 字符串一律不算数（Number(null) === 0 是老债）。
  if (typeof hostile === "number" && Number.isFinite(hostile)) return hostile;

  const shared = lib.flee;
  if (shared && typeof shared.nearestOf === "function") {
    const nearest = shared.nearestOf(raw);
    if (typeof nearest === "number" && Number.isFinite(nearest)) return nearest;
  }

  // 刻意不读 threats.nearest：直线距离会把隔墙的僵尸算成贴身威胁。
  return Infinity;
}

/** 最近的僵尸有多远（格，直线）。一只都没列出来就是 Infinity。 */
function nearestZombieDistance(raw) {
  let best = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

function isIndoors(view) {
  const identity = (view && view.signals && view.signals.identity) || {};
  return identity.outside === false;
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

function identityOf(view) {
  return ((view && view.signals && view.signals.identity) || {});
}

function woundsOf(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return lib.asList(wounds);
}

/**
 * 有没有「已经需要处理」的伤口。
 * 一旦有这么一处，包扎就完全归 guard / treat_wounds 管，
 * 本反射连备布都不该插嘴（手里的布要留给那处伤口，撕新布只会顶掉它们）。
 */
function needsCare(wound) {
  if (!wound) return false;
  if (wound.bleeding === true) return true;
  if (wound.deepWound === true) return true;
  if (wound.cut === true) return true;
  if (wound.infected === true) return true;
  if (wound.woundInfected === true) return true;
  if (wound.fractured === true) return true;
  if (wound.scratched === true) return true;
  return false;
}

function anyWoundNeedingCare(view) {
  for (const wound of woundsOf(view)) {
    if (needsCare(wound)) return true;
  }
  return false;
}

function isHurt(view) {
  return anyWoundNeedingCare(view);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/**
 * 桥现在接管着身体吗（第 18 代）。
 * 只有 control.armed === true 且 control.paused !== true 才算接管：
 * 这种局面下派出去的每一个意图都只会回 intent_lost，一帧一个，
 * 把 recentActions 刷满、把 guard 的真活顶掉。
 * armed 缺失 / 不是 true 一律按「没接管」处理（严格口径，宁可静音）。
 * 这是搜刮分支（两段都一样）的第一道闸门，排在最前。
 */
function bridgeReady(raw) {
  const control = (raw || {}).control;
  if (!control || typeof control !== "object") return false;
  if (control.armed !== true) return false;
  if (control.paused === true) return false;
  return true;
}

/** 身体手上有没有活（走路、包扎、撕衣服都算）。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  if (status !== "" && status !== "idle") return true;
  return false;
}

function tickOf(raw) {
  const tick = Number((raw || {}).tick);
  return Number.isFinite(tick) ? tick : 0;
}

/* ── 门的账本：只记，不动手 ─────────────────────────────────────── */

/**
 * 这扇门是不是「我刚打开过」的。
 * 时钟不可信（now 或记录值不是正数）时按「刚开过」处理：宁可不关，绝不误关。
 */
function openedRecently(book, key, now) {
  const openedAt = Number(book[String(key)]);
  if (!Number.isFinite(openedAt)) return false;
  if (!(now > 0) || !(openedAt > 0)) return true;
  if (now < openedAt) return true; // 时钟倒退：当成刚开过
  return now - openedAt < DOOR_MEMORY_MS;
}

/** 室外且 20 格内有僵尸：门一律不许碰。 */
function doorToggleBlocked(view, raw) {
  const identity = identityOf(view);
  if (identity.outside !== true) return false; // 只有明确「站在室外」才算
  return nearestZombieDistance(raw) <= DOOR_BLOCK_ZOMBIE;
}

/**
 * 每帧给门记一笔账（mem.idleDoorsOpened[objectKey] = 时刻，毫秒）。
 *   - 开着的门：第一次看见它开着就记下时刻（那就是它被打开的时刻），已有记录保留原值；
 *   - 关上的门：从账上删掉，已经不在「我刚开的门」名单里；
 *   - 超过 30 秒的条目：删掉，账本不会无限长。
 * 返回值：fresh 是 30 秒内我开过的门数，frozen 是「室外 + 20 格内有僵尸」。
 * 本函数描述的正是那两条红线，也是 idle 不再关门这件事的唯一出口。
 */
function noteDoors(view, raw, mem, now) {
  const book = (mem && typeof mem === "object")
    ? (mem.idleDoorsOpened || (mem.idleDoorsOpened = {}))
    : {};
  // 顺手清掉老版本的 idleDoorsTried 黑名单，免得两份口径打架。
  if (mem && typeof mem === "object" && mem.idleDoorsTried) delete mem.idleDoorsTried;

  const seen = {};
  let fresh = 0;
  for (const entry of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!entry) continue;
    if (entry.class !== "IsoDoor") continue;
    if (entry.open !== true) continue;
    const key = String(entry.objectKey);
    seen[key] = true;
    if (!Number.isFinite(Number(book[key]))) book[key] = now;
    if (openedRecently(book, key, now)) fresh += 1;
  }

  for (const key of Object.keys(book)) {
    // 这一帧没看见它开着（已关上或已走出快照半径）→ 忘掉。
    if (seen[key] === true) continue;
    delete book[key];
  }
  for (const key of Object.keys(book)) {
    if (!openedRecently(book, key, now)) delete book[key];
  }

  return { fresh: fresh, frozen: doorToggleBlocked(view, raw) };
}

/* ── 补给冷却的观测记忆 ─────────────────────────────────────────── */

/**
 * mem 不保证持久（见文件头），所以模块级再留一份兜底：
 * 热加载丢一次最多多发一次，绝不会退化成每帧重下。
 * supplyScavengeAt 是第 18 代搜刮自己的键，绝不和吃喝 / 睡觉共用 ——
 * 共用会让搜刮把「等 5 秒再吃一口」的窗口顶掉，也会让一次搜刮把睡觉静音 60 秒。
 * 反过来，**近段与远段必须共用这一个键**：两段都是一趟出门的活，
 * 分两个键就会在 fridge_grab 提前收队后出现「下一帧立刻改派 scavenge_run」的双发。
 */
const supplyTrace = {
  supplyEatAt: null,
  supplySleepAt: null,
  supplyScavengeAt: null,
  dressingPrepAt: null
};

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算。 */
function clockOf(raw) {
  const tick = tickOf(raw);
  if (tick > 0) return tick;
  const frame = Number(((raw || {}).control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

function recallAt(mem, key) {
  if (mem && typeof mem === "object") {
    const fromMem = Number(mem[key]);
    if (Number.isFinite(fromMem)) return fromMem;
  }
  const fromModule = Number(supplyTrace[key]);
  return Number.isFinite(fromModule) ? fromModule : null;
}

function rememberAt(mem, key, now) {
  const value = Number.isFinite(now) && now > 0 ? now : null;
  supplyTrace[key] = value;
  if (mem && typeof mem === "object") mem[key] = value;
  return value;
}

/** 这一帧允许下发吗。没有可信时钟时放行（宁可按间隔多发一次，也不永久静音）。 */
function readyToSend(mem, key, now, windowMs) {
  const last = recallAt(mem, key);
  if (last === null || !(now > 0) || !(last > 0)) return true;
  if (now < last) return true; // 时钟倒退：重新起算
  return now - last >= windowMs;
}

/* ── 生存补给（第 7 代死因 + 第 18 代补上的那一半）──────────────── */

/** 这瓶东西现在能不能喝：有量、不是毒、不是握在手上。 */
function drinkableOf(item) {
  if (!item || item.equipped === true) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  if (fluid.poisonous === true) return false;
  return Number(fluid.amount) > 0;
}

/**
 * 这件东西是不是真的能压饿。
 * 判据与 skills/eat_drink.js 完全一致：只有 food.hungerChange < 0 才算正餐，
 * 腐烂 / 烧焦 / 有毒 / 污染 / 未煮的危险生食一律不算。
 */
function fillingOf(item) {
  if (!item || item.equipped === true) return false;
  const food = item.food;
  if (!food) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  if (food.dangerousUncooked === true && food.cooked !== true) return false;
  const delta = Number(food.hungerChange);
  return Number.isFinite(delta) && delta < 0;
}

/**
 * 背包里到底有没有能吃喝的东西。没有就一件都不派——空转不是努力。
 * wantEat / wantDrink 只查需要的那一半：背包为空时一秒就返回，不白扫。
 * 第 18 代的搜刮分支判「包里确实没有」用的就是这一份结论，绝不另写一套判据。
 */
function stockOf(raw, wantFood, wantDrink) {
  let food = false;
  let drink = false;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    if (wantDrink && !drink && drinkableOf(item)) drink = true;
    if (wantFood && !food && fillingOf(item)) food = true;
    if ((!wantFood || food) && (!wantDrink || drink)) break;
  }
  return { food: food, drink: drink };
}

/** 快照容器里有没有一张够得着的床。口径统一走 lib.menuBedTargets（唯一的家）。 */
function bedNearby(raw) {
  if (typeof lib.menuBedTargets === "function") {
    for (const bed of lib.asList(lib.menuBedTargets(raw))) {
      const distance = Number(bed && bed.distance);
      if (!Number.isFinite(distance) || distance <= BED_RADIUS) return true;
    }
    return false;
  }
  // lib 还没注册时的本地副本：床类家具也会被列进 containers，type / sprite / name 带 bed。
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > BED_RADIUS) continue;
    const text = String(box.type || "") + " " + String(box.sprite || "") + " " + String(box.name || "");
    if (BED_HINT.test(text)) return true;
  }
  return false;
}

/** 脚下这一层的 z；取不到时返回 null（绝不悄悄当成 0 层）。 */
function floorOf(raw) {
  const z = Number(((raw || {}).state || {}).z);
  return Number.isFinite(z) ? z : null;
}

/* ── 搜刮的两段（第 18 代 + 本版两段式）────────────────────────── */

/**
 * lib.value 的唯一入口：食物 / 饮料 / 毒液的判据都在那边。
 * 加载顺序会踩空（lib/*.js 按文件名序加载），所以每次调用时取，不在模块顶层抓。
 */
function valueLib() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/** 这件是不是「有 food 字段、且安全能吃」的固体食物（生培根、生肉饼一律不算）。 */
function safeFoodItem(item) {
  const value = valueLib();
  if (!value || typeof value.isEdibleFood !== "function") return false;
  return value.isEdibleFood(item) === true;
}

/** 这件是不是「没有 food 字段、装着能喝的液体」的饮料（牛奶算，漂白剂、染发剂不算）。 */
function drinkItemOf(item) {
  const value = valueLib();
  if (!value || typeof value.isDrinkItem !== "function") return false;
  if (value.isDrinkItem(item) !== true) return false;
  // 再挡一遍毒液：isDrinkItem 已经排掉了毒液，这里只是把口径写死在脸上，
  // 免得以后有人改了 isDrinkItem 而这条闸门悄悄放宽。
  if (typeof value.isToxicFluid === "function" && value.isToxicFluid(item) === true) return false;
  return true;
}

/**
 * 一件能吃或者能喝的东西。
 * 判据**全部借 lib.value**：isFoodItem / isEdibleFood / isDrinkItem / isToxicFluid，
 * 和 skills/fridge_grab、lib/value 是同一份口径，这里绝不另写一套。
 * 有 food 字段的走「能不能吃」，没有的走「能不能喝」—— 两条互斥，正是 lib.value 的分工。
 */
function edibleOrDrinkable(item) {
  if (!item || item.equipped === true) return false;
  const value = valueLib();
  if (!value) return false;
  const isFood = typeof value.isFoodItem === "function"
    ? value.isFoodItem(item) === true
    : Boolean(item.food);
  if (isFood) return safeFoodItem(item);
  return drinkItemOf(item);
}

/**
 * 这个容器够不够资格进「值得跑一趟」的名单：四条闸门，和 lootNearby 逐字一致。
 *   · distance 是有限数字且 <= SCROUNGE_RADIUS（12 格）—— 太远的等于没有；
 *   · itemCount > 0 —— 空柜子搜了也是白跑；
 *   · 同一层（z 两边都拿得到时才比）—— 隔一层楼的柜子直线只有 4 格也走不过去；
 *   · 不是床 —— 床归 sleep_bed，搜刮别往床上跑。
 * 两段共用这一份闸门，一段只是在这之上再多要一条「确认里面有能吃能喝」。
 */
function worthWalk(box, floor) {
  const distance = Number(box.distance);
  if (!Number.isFinite(distance) || distance > SCROUNGE_RADIUS) return false;
  if (!(Number(box.itemCount) > 0)) return false;
  const boxZ = Number(box.z);
  if (floor !== null && Number.isFinite(boxZ) && boxZ !== floor) return false;
  const text = String(box.type || "") + " " + String(box.sprite || "") + " " + String(box.name || "");
  if (BED_HINT.test(text)) return false;
  return true;
}

/**
 * 快照里有没有一个「值得为它跑一趟」的容器（第 18 代老闸门，**原样保留、不放宽**）。
 * 只回答「这附近有没有一个不空的柜子」，不回答「里面是不是吃的」——
 * 后者交给下面的 supplyBoxNearby。一个都没有就返回 false：
 * 这一帧一条都不派，绝不拿空转顶掉真活。
 *
 * 调用位置很关键：只在「数值真的过线 + 包里一口都没有 + 桥接管 + 冷却到」之后才进这里，
 * 所以正常帧（不饿不渴）根本不会走到这一圈的遍历上，每帧开销仍然是零。
 */
function lootNearby(raw) {
  const floor = floorOf(raw);
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    if (!worthWalk(box, floor)) continue;
    return true;
  }
  return false;
}

/**
 * 快照里有没有一个**已经确认**装着能吃能喝东西的近处容器（本版一段的闸门）。
 * 在 lootNearby 那四条闸门之上，再加最后一条：
 *   · items 里至少有一件 edibleOrDrinkable —— 即"现在就能吃能喝"；
 *     培根、肉饼这种 dangerousUncooked 的生食不算，火腿、橘子酱、桃子、牛奶、巧克力奶算。
 * 清单还没下放（items 为空、itemCount > 0，例如没展开的冰箱）**不算确认**：
 * 这一段的意义就是「确认了才为它起身」，没确认的交给远处那一段去试。
 *
 * 返回第一个命中的容器（给调用方一个真值），没有就是 null。
 * 现场那台冰箱 obj:2156,6089,0:2:0（距离 4 格、7 件、五件安全）在这里命中，
 * 于是派的是 skills/fridge_grab —— 走 4 格搬空它，而不是去跑那条走门进屋翻柜的长链。
 */
function supplyBoxNearby(raw) {
  const floor = floorOf(raw);
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    if (!worthWalk(box, floor)) continue;
    let confirmed = false;
    for (const item of lib.asList(box.items)) {
      if (!item) continue;
      if (!edibleOrDrinkable(item)) continue;
      confirmed = true;
      break;
    }
    if (!confirmed) continue;
    return box;
  }
  return null;
}

function eatDrinkAction(wantEat, wantDrink) {
  const mode = wantEat && wantDrink ? "both" : (wantDrink ? "drink" : "eat");
  return {
    name: "run_skill",
    params: {
      skill: "eat_drink",
      params: {
        mode: mode,
        hungerThreshold: HUNGER_TRIGGER,
        thirstThreshold: THIRST_TRIGGER,
        maxItems: 3
      }
    }
  };
}

/**
 * 一段（近）：把最近那个确认有吃喝的容器搬空（第 18 代·两段式）。
 * **参数用 {}**：最多搬几件（技能默认 6 件）、负重上限、桥是否接管、
 * 选哪个箱子全部由 skills/fridge_grab 自己判 —— 反射这一层绝不放宽任何一条安全线，
 * 也绝不替技能决定搬几件。
 */
function fridgeGrabAction() {
  return {
    name: "run_skill",
    params: { skill: "fridge_grab", params: {} }
  };
}

/**
 * 二段（远）：扫整栋楼（上一版就在派的那一条）。
 * **参数用技能自己的默认值**：威胁线（abortOnThreat）、最多几栋楼、
 * 负重比例、lootRadius 全部由 skills/scavenge_run 自己判，
 * 反射这一层绝不放宽任何一条安全线 —— 它只负责「该出门了」这一个判断。
 */
function scroungeAction() {
  return {
    name: "run_skill",
    params: { skill: "scavenge_run", params: {} }
  };
}

function sleepAction() {
  return {
    name: "run_skill",
    params: {
      skill: "sleep_bed",
      // minThreat 用技能自己的默认安全线（6 格），绝不在这里放宽：
      // 睡觉期间零身体意图，身边有僵尸时睡着就是送死。
      params: { minThreat: 6, rounds: 12 }
    }
  };
}

/**
 * 搜刮补给（第 18 代），本版改成两段式。返回 { action, reason } 或 null。
 *
 * 一句话：**包里一口都没有的时候，先去最近那个确认有吃喝的柜子把它搬空，
 * 够不着 / 没有这样的柜子，才升级成扫整栋楼。**
 * 现场是站在 livingroom、4 格外一台满冰箱（五件安全吃喝、1.7 公斤装得下），
 * 而背包食 0 水 0 —— 第 7 代的「没有就一件都不派」堵住了乱派，却没堵住反面：
 * 包里的东西吃完以后，整仓再没有任何槽位会去搜刮，于是守着冰箱饿死。
 *
 * 为什么先近后远（这一段是本版的核心）：
 *   · 近的那一趟只有两步：nav_approach → transfer_item，冰箱就在 4 格外，
 *     最坏情况也就是走不过去，损失几秒；
 *   · 远的那一趟（scavenge_run）是走门 → 进屋 → 翻柜 → 离屋 → 再找楼的长链，
 *     任何一环被拒（门锁了、窗堵了、桥掉线）整趟就废，几百帧白耗；
 *   · 饿急了先去扫楼，等于放着脚边的饭不吃去跑马拉松，本末倒置。
 *   所以只要近处**确认**有能吃能喝，就一定先派近的；不给「顺手扫个楼」留任何机会。
 *
 * 放行顺序钉死（一步都不许提前）：
 *   · bridgeReady —— 桥没接管一律静音，否则每帧一个注定 intent_lost 的技能；
 *   · 60 秒冷却（supplyScavengeAt，两段共用）—— 冷却没到时连容器都不扫；
 *   · lootNearby —— 老闸门原样不动，一个值得跑一趟的容器都没有就一件都不派；
 *   · supplyBoxNearby 命中 → fridge_grab；否则 → scavenge_run。
 * 「数值过线」和「包里确实没有」这两条由调用方 supplyStep 判完再进来，
 * 这里的每条判断都只读快照、不碰身体，绝不会顶掉 guard 的活。
 */
function scroungeStep(raw, mem, now) {
  if (!bridgeReady(raw)) return null;

  // 冷却先看：冷却期间连容器都不扫，每帧开销为零（也是两段共用的那把锁）。
  if (!readyToSend(mem, "supplyScavengeAt", now, SCROUNGE_RETRY_MS)) return null;

  // 老闸门原样保留：附近没有值得跑一趟的容器，这一帧一条都不派。
  if (!lootNearby(raw)) return null;

  // 锁在这一刻就上，和接下来派近还是派远无关 ——
  // 两个分支共用同一个键，所以不可能出现「这一帧派近、下一帧又派远」的双发。
  rememberAt(mem, "supplyScavengeAt", now);

  // 一段：近处那个确认有吃喝的容器还在 → 走两步把它搬空。
  const near = supplyBoxNearby(raw);
  if (near) {
    return { action: fridgeGrabAction(), reason: "supply_scrounge_near" };
  }

  // 二段：没有确认过的近处容器 → 才回到上一版那条扫楼长链。
  return { action: scroungeAction(), reason: "supply_scavenge" };
}

/**
 * 生存补给。返回 { action, reason } 或 null（这一帧不派）。
 *
 * 顺序按紧急程度：
 *   一、   吃/喝  —— 包里真有东西，零成本，先吃掉；
 *   一·补、搜刮  —— 包里的东西对这次的需求一口都没有：先就近搬空一个确认有吃喝的容器，
 *                    没有这样的容器才扫整栋楼（两段，见 scroungeStep）；
 *   二、   睡觉  —— 疲劳过线、且有床（或疲劳绝望到要赌技能兜底床）。
 *
 * 为什么搜刮排在睡觉前面：睡一觉不会让饥饿变好，只会让它继续涨；
 * 饿着的人应该先出门把饭找回来，再躺下。只有「纯疲劳、不饿不渴」的帧
 * 才会绕过搜刮直接落到睡觉分支上，老行为一点没变。
 *
 * 三块都只在本帧 bodyFree 时下发，所以绝不顶掉 guard 正在跑的包扎、找敷料、导航——
 * 伤口处理归 guard，idle 只在 guard 完全没动作时才补这一口饭、这一口水、这一觉。
 *
 * 性能：4Hz × 5ms 预算。背包与容器只在「数值真的过线」时才扫，
 * 一切正常的那一帧只读三个数字就直接返回 null。
 */
function supplyStep(view, raw, mem) {
  if (hasIntent(raw) || busyDoing(raw)) return null;

  const identity = identityOf(view);
  if (identity.dead === true || identity.asleep === true) return null;

  const vitals = vitalsOf(view);
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  const fatigue = Number(vitals.fatigue);

  const hungry = Number.isFinite(hunger) && hunger > HUNGER_TRIGGER;
  const thirsty = Number.isFinite(thirst) && thirst > THIRST_TRIGGER;
  const tired = Number.isFinite(fatigue) && fatigue > FATIGUE_TRIGGER;
  if (!hungry && !thirsty && !tired) return null;

  const now = clockOf(raw);

  // 一、吃 / 喝：先看背包里真有东西才派。
  if (hungry || thirsty) {
    const stock = stockOf(raw, hungry, thirsty);
    const wantEat = hungry && stock.food;
    const wantDrink = thirsty && stock.drink;

    if ((wantEat || wantDrink) && readyToSend(mem, "supplyEatAt", now, SUPPLY_RETRY_MS)) {
      rememberAt(mem, "supplyEatAt", now);
      return {
        action: eatDrinkAction(wantEat, wantDrink),
        reason: wantEat && wantDrink ? "supply_eat_drink" : (wantDrink ? "supply_drink" : "supply_eat")
      };
    }

    // 一·补、搜刮（第 18 代，本版两段式）：包里的东西对「这次过线的那一半」一口都没有时，
    //     主动去找吃的 —— 先就近搬空一个确认有吃喝的容器，拿不到再扫整栋楼。
    //     上面的 stockOf 结论直接复用到这里的判据上（饿了没干粮、渴了没液体），绝不另写一套。
    //     注意：包里**有**东西、只是吃喝那条的冷却还没到时，这里一律不动 —— 让位给「等会儿再吃」。
    if (!wantEat && !wantDrink) {
      const scrounge = scroungeStep(raw, mem, now);
      if (scrounge) return scrounge;
    }
  }

  // 二、睡觉：快照里没有床就别派 sleep_bed——它会拿着技能自带的兜底 key
  //     一遍遍撞 object_not_found，和 door_toggle 一样把身体钉在原地。
  //     只有疲劳 > 0.85 时才赌这一把，且 60 秒只赌一次。
  if (!tired) return null;

  const bed = bedNearby(raw);
  const desperate = fatigue > DESPERATE_FATIGUE;
  if (!bed && !desperate) return null;

  const window = bed ? SLEEP_RETRY_MS : DESPERATE_SLEEP_RETRY_MS;
  if (!readyToSend(mem, "supplySleepAt", now, window)) return null;
  rememberAt(mem, "supplySleepAt", now);
  return {
    action: sleepAction(),
    reason: bed ? "supply_sleep" : "supply_sleep_fallback_bed"
  };
}

/* ── 备布（第 17 代死因）────────────────────────────────────────── */

/**
 * 背包里有几份能直接包伤口的布。
 * 口径一律走 lib.carriedDressingCount（认得抹布 / 洗碗布 / 破布），
 * 取不到时退回 lib.isDressingItem 逐件数；两者都取不到就返回 0（宁可不备，不乱撕）。
 */
function dressedStock(raw) {
  const shared = lib.carriedDressingCount;
  if (typeof shared === "function") {
    const count = Number(shared(raw));
    return Number.isFinite(count) ? count : 0;
  }
  if (typeof lib.isDressingItem !== "function") return 0;
  let count = 0;
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (!item) continue;
    if (lib.isDressingItem(item) === true) count += 1;
  }
  return count;
}

function prepAction() {
  return {
    name: "run_skill",
    params: {
      skill: "make_bandage",
      // 备够 PREP_MIN 份就停；技能自己会挑可撕的衣物 / 窗帘。
      params: { count: PREP_MIN }
    }
  };
}

/**
 * 备布（第 17 代）。返回 { action, reason } 或 null。
 *
 * 一句话：**伤还没来的时候就把布备好。**
 * 第 17 代的现场是背包里只有身份证、钥匙圈和三张伤口贴图，
 * 咬第一口之后五处伤口同时流血，bandage 从一开始就没有解。
 *
 * 放行条件全部满足才派，一条不满足就让位：
 *   · 没有意图、手上没有活（绝不顶掉 guard）；
 *   · 血量 > PREP_HEALTH_MIN —— 只在血还满着的时候做，这才叫「提前」；
 *   · 当前没有任何需要处理的伤口 —— 有伤就归 guard，它更清楚先包哪一处；
 *   · 身上零敷料（认得抹布的那种「零」）；
 *   · 60 秒冷却。
 */
function prepStep(view, raw, mem) {
  if (hasIntent(raw) || busyDoing(raw)) return null;

  const identity = identityOf(view);
  if (identity.dead === true || identity.asleep === true) return null;

  const vitals = vitalsOf(view);
  const health = Number(vitals.health);
  if (!Number.isFinite(health) || health < PREP_HEALTH_MIN) return null;

  // 已经有伤在身：这件事整体归 guard / treat_wounds，本反射不插嘴。
  if (anyWoundNeedingCare(view)) return null;

  if (dressedStock(raw) >= PREP_MIN) return null;

  const now = clockOf(raw);
  if (!readyToSend(mem, "dressingPrepAt", now, DRESSING_PREP_MS)) return null;
  rememberAt(mem, "dressingPrepAt", now);
  return { action: prepAction(), reason: "prep_dressings" };
}

export function step(view, raw, mem) {
  const nearest = nearestThreat(view, raw);

  if (nearest < 6) {
    return { action: null, reason: "stay_still_under_threat" };
  }

  // 生存补给排在最前面（威胁闸门之后）：饿、渴、累是三件会真的把人弄死的事。
  // 这里已经过了 6 格威胁闸门，函数内部还要求没有意图、手上没有活；
  // 包里没东西时它还会（在自己那一套闸门之后）派一趟搜刮：先就近搬空一个
  // 确认有吃喝的容器，没有这样的容器才扫整栋楼 —— 见第 18 代那一段。
  const supply = supplyStep(view, raw, mem);
  if (supply) return supply;

  // 备布（第 17 代）：血还满、身上没伤、包里零敷料时，先把布备够。
  // 排在补给之后、isHurt 之前 —— 所有条件都在函数内部，一条不满足就返回 null，
  // 于是有伤的那一帧一定落到下面的 isHurt 分支，不会和 guard 抢活。
  const prep = prepStep(view, raw, mem);
  if (prep) return prep;

  if (isHurt(view)) {
    return { action: null, reason: "hurt_no_chores" };
  }

  const vitals = vitalsOf(view);
  const fatigue = Number(vitals.fatigue);
  if (Number.isFinite(fatigue) && fatigue >= 0.75) {
    return { action: null, reason: "rest_indoors" };
  }

  // 手上还有活，或者上层已经下了意图：一律让路，绝不重复下发。
  if (hasIntent(raw)) return { action: null, reason: "yield_to_intent" };
  if (busyDoing(raw)) return { action: null, reason: "yield_to_action" };

  // 门：只记账，绝不动手。
  // 第 8 代就是在这里死的——「顺手把刚推开的门带上」把 nav_goto 的路堵回去，
  // 同一个门外被反复开关，进楼失败 3 次。所以：
  //   · 30 秒内我打开过的门（objectKey 相同）绝不 close（账本 mem.idleDoorsOpened）；
  //   · 室外且 20 格内有僵尸时，任何 door_toggle 都不许发（关门 = 把自己锁在门外）；
  //   · 于是这个反射现在不产生任何 door_toggle，剩下的职责只有待着不动。
  const now = clockOf(raw);
  const doors = noteDoors(view, raw, mem, now);

  if (doors.frozen) {
    return { action: null, reason: "hold_position_door_frozen" };
  }
  if (doors.fresh > 0) {
    return { action: null, reason: "stay_still_doors_mine" };
  }
  if (!isIndoors(view)) {
    return { action: null, reason: "hold_position" };
  }
  return { action: null, reason: "tidy_indoors" };
}

export const CONSTANTS = {
  HUNGER_TRIGGER: HUNGER_TRIGGER,
  THIRST_TRIGGER: THIRST_TRIGGER,
  FATIGUE_TRIGGER: FATIGUE_TRIGGER,
  DESPERATE_FATIGUE: DESPERATE_FATIGUE,
  SUPPLY_RETRY_MS: SUPPLY_RETRY_MS,
  SLEEP_RETRY_MS: SLEEP_RETRY_MS,
  DESPERATE_SLEEP_RETRY_MS: DESPERATE_SLEEP_RETRY_MS,
  BED_RADIUS: BED_RADIUS,
  SCROUNGE_RADIUS: SCROUNGE_RADIUS,
  SCROUNGE_RETRY_MS: SCROUNGE_RETRY_MS,
  PREP_HEALTH_MIN: PREP_HEALTH_MIN,
  PREP_MIN: PREP_MIN,
  DRESSING_PREP_MS: DRESSING_PREP_MS,
  DOOR_MEMORY_MS: DOOR_MEMORY_MS,
  DOOR_BLOCK_ZOMBIE: DOOR_BLOCK_ZOMBIE
};
