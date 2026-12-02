/**
 * skills/scavenge_run.js —— 空手开局的第一条完整链路：找楼 → 找门 → 进屋 → 翻柜子 → 出屋 → 再找楼。
 *
 * ── 为什么单独写这一条 ─────────────────────────────────────────
 * 新角色身上只有身份证和钥匙圈：空手、没吃没喝、负重上限 8 公斤。
 * 这种局面下真正缺的不是「更好的逃跑参数」，而是「进一栋楼把东西搜出来」这条链路：
 * 街上零散搜刮每两站就被游荡僵尸顶掉航点，一趟永远搜不完，
 * 于是一整局没拿到过水、食物、绷带，也就没有武器。
 *
 * 所以这个技能把整条链路写成一个协程：
 *   1) 就近挑一个没被封住的入口 —— 门优先（开着的、近的排前面），其次能翻的窗；
 *   2) 门口一步都没有的时候**主动去找楼**（见下节），而不是原地收工；
 *   3) 走到门口、开门、走进 insideSquare，再用 isOutside 验收「真的进屋了」；
 *   4) 屋里把 lootRadius 内的容器逐个打开，按 近战武器 > 食物 > 饮料 > 绷带/纱布/可撕衣物 拿，
 *      空容器直接记下跳过，装不下就换下一件，一直拿到接近负重上限或没有目标；
 *   5) 拿到第一把能打的近战武器就顺手握上（空着手把整栋楼搜完等于白搜）；
 *   6) 这栋楼翻空了就**出屋**，然后接着找下一栋（最多 maxBuildings 栋，见下节）。
 *
 * ── 这一版修的账：把「意图被拒」当成「容器是空的」 ───────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored = true、7 件货
 * （火腿 1560 卡、橘子酱、桃子、牛奶 amount = 1、巧克力奶 0.25），lootRadius 传 7，
 * 技能却报「搜了 1 栋楼（1 栋是空的），被堵在屋里出不去，人在 (2153, 6090)」。
 * 同一时刻 control.armed = false、paused = true、frame = 0、intent = null，
 * 连续两次 nav_approach 都回 intent_lost。
 * 根因：**所有 syscall 失败被压成了同一件事**。
 *   · 走不到冰箱 → 立刻把容器写进 badBoxes 永久跳过 → 整栋楼没有候选 → 判成「空楼」；
 *   · 离屋的每一个动作同样被拒 → 收尾写「被堵在屋里出不去」。
 * 可桥根本没接管，身体一步都没动过，这些结论一条都不成立。
 * 现在的规矩（把「意图被拒」和「真的够不到」彻底分开）：
 *   · 意图被拒（intent_lost / armed = false / paused = true）单独计数：
 *     **不进 badBoxes、不算空楼、不算门窗不通、不算走不动**，只记一笔；
 *   · 累计 LOST_LIMIT 次就收工，收尾直说「桥没接管，身体动不了」，
 *     并带上 control 的实况（armed / paused / 最后一次拒绝的原文）；
 *   · 收尾报告一律把「意图丢失 N 次」如实写出来，不许藏。
 *
 * ── 这一版修的账：能喝的牛奶被判成危险食物 ─────────────────────
 * gradeOf 原来「energyOf > 0 就直接按 isSafeFood 定生死」，而牛奶 / 巧克力奶没有
 * food 字段，isSafeFood 恒为 false，于是一瓶能喝的奶永远拿不到。
 * 现在：有 food 字段才按食物判（lib/value 的 isFoodItem / isEdibleFood），
 * 纯液体（fluid.amount > 0 且非毒液）直接判饮料（isDrinkItem）。
 *
 * ── 这一版修的账：在已经搜空的屋子里原地收工 ────────────────────
 * 现场铁证：人站在一间 hall 里（屋子里唯一那个柜子 itemCount = 0），连跑两趟都是
 * 「本来就在屋里，翻了 1 轮，没有值得拿的东西」，人一步没动，而门外还有整条街没搜。
 * 根因是 loot 循环一遇到 pick === null 就 break 到收尾、直接 ctx.done ——
 * 「在屋内」和「继续侦察」被压成同一件事，于是「屋里没东西」就等于「这趟收工」。
 * 现在的规矩（三件分开的事）：
 *   · **离屋**（leaveBuilding）：优先翻 barricaded !== true 的窗，最近的先试；
 *     翻窗一共只给两次机会，两次都翻不出去就改用门：走 open === true 的门，
 *     落点取门的外侧格（有 insideSquare 就取它的反方向、再往外挪一格），
 *     门关着就先 door_toggle(open) 再走；每一步之后都用 isOutside 回读验收，
 *     不是「桥说 ok」就算到了室外。
 *   · 门窗都不在视野里时（门的快照半径只有 5 格，大厅中间就是瞎的），
 *     在屋里朝最开阔的方向挪一段换视野，最多三轮；连挪都挪不动就认栽。
 *   · **再找楼**：只有确认已经在室外之后，才把这一趟剩下的预算交给 huntEntrance，
 *     再走最多 maxLegs 段。进屋 → 翻空 → 出屋 → 继续找楼的循环允许重复，
 *     但总进屋次数封顶 maxBuildings（默认 3 栋），绝不无限绕圈。
 *   · **失败兜底**：翻窗两次不行改用门，门也出不去就如实 ctx.done 说
 *     「被堵在屋里出不去」并给出脚下的坐标 —— 不许死循环，也不许假装搜完了。
 *     （前提是桥真的在接管；桥没接管走的是上面那条「身体动不了」。）
 *   · 收尾必须写清「搜了几栋楼、其中几栋是空的、最后走了几段」，
 *     不能只说一句「没有值得拿的东西」。
 *
 * ── 这一版修的账：拿身体去撞锁着的门 ─────────────────────────────
 * 现场铁证：building 16 南侧四扇门 locked:true、barricaded:false。
 * 上一版把它们当候选，一扇一扇走过去 nav_approach + door_toggle(unlock) + door_toggle(open)，
 * recentActions 里 seq27/28/30/32 连续四条 ISLockDoor outcome 全是 cancelled ——
 * 没有匹配的钥匙，游戏连动作都不肯做完。四扇门、四趟步法、四条废动作，全白跑。
 * 而这一代唯一成功进去的 building 18，那扇门是 locked:false。
 * 现在的规矩（判据在 lib/doors.js，全仓唯一一份）：
 *   · locked === true 的门**默认直接跳过**：不走过去、不下发 unlock；
 *   · 只有背包里真有钥匙类物品、且能和这扇门对上才允许试一次；
 *   · 当前快照里所有门都锁着没钥匙 / 都被钉死时，绝不在这栋楼前反复试，
 *     立刻接着走下一段路，并把那一侧的方位记成「此路不通」少往那边凑；
 *   · 收尾必须分清「门窗全被钉死」「门锁着没钥匙」「够不到」——
 *     第一种等撬棍，第二种换楼，第三种才值得绕一小步再试。
 *
 * ── 为什么要「走一段再回读」────────────────────────────────────
 * 现场：Larry 空手站在 (2170,6101) 室外，doors 快照里唯一的一扇门 (2174,6096)
 * 和那扇窗 (2173,6085) 都是 barricaded=true，技能试了 1 个候选就报「都没能进去」，
 * 一步都没往外走 —— 街区里明明还有别的楼。
 * 根因是视野：**doors 快照半径只有 5 格**，站在空地上就等于瞎的，
 * maxDist 传 14 也好 40 也好，快照里根本没有那么远的门。
 * 所以「视野」只能靠移动换来：
 *   · 每段 8~10 格，方向按 sectors 挑：净空大的优先，有墙/门/窗迹象的再加一笔，
 *     这条道上的僵尸和「已经走过的方位」都扣分，正对面（刚走过来的方向）额外扣分，
 *     保证一段一段地换地方而不是在两条路上来回摆；
 *   · 落点先 nav_goto，被墙吃掉就退化成 nav_head（只给方位、不挑落点），
 *     位移一律回读，量不到就是这一段没走成，把这个方位记成走不通；
 *   · 每段结束都回读 doors，扫到能进的门或能翻的窗就进屋；
 *   · 连续 4~5 段都扫不到（或两段都推不动）才放弃，并在收尾里如实写走了几段、多少格。
 *
 * ── 两条硬规矩 ───────────────────────────────────────────────
 * 一、**每一步都回读快照**：raw 每秒刷 4 次，容器会空、门会关、僵尸会动。
 *    循环里没有任何「拿开局那一帧记下来的坐标」。
 * 二、**有僵尸就撤**：只要有一只 targetsPlayer 或 meleeReachable，立刻中止并返回「有僵尸，撤」。
 *    这比 lib.threats 的同房间判据更严（那边只算真能碰到的），是故意的：
 *    5% 血量、空手、身上两处还在流血的时候，赌一只「已经朝我来」的僵尸不值得。
 *    想让它硬着头皮搜，把 abortOnThreat 传 false。
 *
 * ── 导航护栏必须显式关掉 ──────────────────────────────────────
 * 桥自己的 navGuard 在 2.8 格内有站着僵尸时**根本不允许起步**（lib.flee 记过这条血债）。
 * 找楼、离屋这一步附近本来就常有人，所以所有移动意图都带 threatGuard:false / bleedGuard:false，
 * 「什么时候该停」的裁决权留给本技能的 threatOf。
 *
 * ── 搬运回读 ─────────────────────────────────────────────────
 * transfer_item 只是「意图被接受」，ISInventoryTransferAction 要几帧才落地，
 * 立刻回读永远是 false。这条账在 loot_matching / sweep_area 里已经记过两次，
 * 这里照同一份判据：等 8 回合，还没落地就再催一次同一笔（重复下达等于续租，不会多搬一件），
 * 再等 4 回合；等也等了、催也催了还不在背包里，才算一次 miss，连续 3 次才收手。
 *
 * ── 毒药不算饮料 ─────────────────────────────────────────────
 * 现场：扫街一趟报「水 3 件」，其中两件是漂白剂（Base.Bleach）和
 * 染发剂（Base.HairDyeCommon），都标着 fluid.poisonous = true、amount = 1。
 * 根因是「液体量 > 0 就算饮料」这个判据在好几个文件里各抄了一份。
 * 现在这里的 gradeOf 也不再自己下判断：有毒 / 被污染的液体一律不判成饮料，
 * 也不是食物（lib/value.js 的 energyOf 已经不给毒液算热量），
 * 只有「消毒酒精」这类名字对上医疗词的才按医疗搬。
 */

export const SKILL_META = {
  name: "scavenge_run",
  description:
    "Find a building, get inside, empty the containers within a few tiles by priority: " +
    "melee weapon > food > drink > bandage / gauze / tearable clothing — then walk back outside " +
    "(climb the nearest unbarricaded window, or step out through an open door and verify isOutside) " +
    "and go find the next building instead of finishing on the spot. The enter → empty → leave → " +
    "scout loop repeats but the number of buildings entered is capped by maxBuildings. When the " +
    "5-tile door snapshot has no usable door or climbable window, scout first: walk 8-10 tiles in " +
    "the most open direction, re-read the doors after every leg, and only give up after maxLegs " +
    "legs. Two failed window climbs fall back to a door; if the door is blocked too the run stops " +
    "and says the body is trapped inside, with coordinates. A rejected intent (intent_lost, " +
    "control.armed = false or paused) is never treated as an unreachable container, an empty " +
    "building or a blocked door: those are counted separately and the run ends saying the bridge " +
    "is not driving the body, with the live control state. The final report always states how " +
    "many buildings were searched, how many were empty, how many legs were walked and how many " +
    "intents got lost. Aborts at once if any zombie targets the player or is within melee reach. " +
    "Poisonous or tainted fluids (bleach, hair dye) are never taken as drink, while milk or " +
    "chocolate milk (fluid only, no food field) is a proper drink.",
  params: {
    maxDist: "how far to accept a door or window, in tiles (default 14). The door snapshot itself only reaches 5 tiles, so scouting is what really expands the view.",
    maxLegs: "how many 8-10 tile scouting legs to walk per hunt when nothing usable is nearby before giving up (default 5)",
    maxBuildings: "hard cap on how many buildings may be entered in one run (default 3), so the enter → empty → leave → scout loop cannot circle forever",
    lootRadius: "only take from containers within this many tiles inside (default 6, floor 4)",
    maxTakes: "stop after this many pick-ups across the whole run (default 8)",
    maxWeightRatio: "stop looting at this fraction of carrying capacity (default 0.85)",
    abortOnThreat: "abort as soon as a zombie targets the player or is in melee reach (default true)"
  }
};

/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/** 进屋后等「状态真的翻成室内」最多几个回合。 */
const ENTER_ROUNDS = 8;
/** 回读确认搬运落地最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
const CONFIRM_ROUNDS = 8;
/** 催一次之后再等几个回合。 */
const RETRY_ROUNDS = 4;
/** 连续这么多件都确认不到才算「手不听使唤」。 */
const MISS_LIMIT = 3;
/** 允许跨过软性负重预算的极限重量（创可贴、药片、绷带一类）。 */
const TINY_ITEM = 0.25;
/** 找门找窗的默认半径（格）。 */
const DEFAULT_MAX_DIST = 14;
/** 屋里翻柜子的默认半径（格）。 */
const DEFAULT_LOOT_RADIUS = 6;
/** 最多试几个门 / 窗，试不通就换地方。 */
const MAX_CANDIDATES = 4;
/** 一趟最多进几栋楼（防止「进屋 → 翻空 → 出屋 → 再找楼」无限绕圈）。 */
const DEFAULT_MAX_BUILDINGS = 3;

/** 找楼时每一段走多少格：8 格是导航还敢接的尺度，10 格是一段能换来的最大便宜。 */
const LEG_MIN = 8;
const LEG_MAX = 10;
/** 默认走几段还没扫到入口就收工。 */
const DEFAULT_MAX_LEGS = 5;
/** 扇区净空低于这个值就当场撞墙，不值得往那边走。 */
const SCOUT_MIN_CLEAR = 3;
/** 扇区里这个距离内有实心墙，就算「那边有楼」。 */
const STRUCTURE_RANGE = 16;
/** 有建筑迹象的方位加多少分。 */
const STRUCTURE_BONUS = 8;
/** 净空计分上限（格）：20 格以上视同一样宽敞。 */
const OPEN_CAP = 20;
/** 这条道上一只僵尸扣多少分。 */
const SCOUT_ZOMBIE_COST = 5;
/** 这条道上的僵尸近于这个距离（格），再扣一笔。 */
const SCOUT_ZOMBIE_NEAR = 8;
const SCOUT_ZOMBIE_PENALTY = 6;
/** 这个方位已经走过一次，扣多少分（保证一段一段换地方，不在两条路上来回摆）。 */
const VISIT_PENALTY = 7;
/** 正对面（刚走过来的方向）额外扣分。 */
const BACKTRACK_PENALTY = 3;
/** 那一侧刚刚证明「入口全不通」，扣多少分（别在进不去的楼前反复凑）。 */
const DEAD_DIR_PENALTY = 6;
/** 一段至少挪这么远才算走成了；量不到就是被墙 / 矮栏吃掉。 */
const MIN_LEG_PROGRESS = 1.5;
/** 量位移前先让几帧，等桥把身体真的挪起来。 */
const SETTLE_ROUNDS = 6;
/** 连续这么多段都推不动，就认「这一带走不出去」。 */
const STALL_LEGS = 2;
/** nav_goto 落点走法的租约与容差。 */
const GOTO_TIMEOUT_MS = 20000;
const GOTO_ARRIVAL = 2;

/** 离屋时找门窗的半径（格）：门的快照本来只有 5 格，放宽一点不亏。 */
const EXIT_RADIUS = 8;
/** 离屋时等「真的到室外了」最多几回合。 */
const EXIT_ROUNDS = 6;
/** 翻窗一共只给两次机会，两次都翻不出去就改用门。 */
const EXIT_CLIMB_LIMIT = 2;
/** 离屋时门最多试几扇。 */
const EXIT_DOOR_LIMIT = 3;
/** 离屋走门的落点租约。 */
const EXIT_GOTO_MS = 12000;
/** 门内那一格推不出来时，朝门外硬走多远（格）。 */
const EXIT_HEAD_DIST = 3;
/** 门窗一个都不在视野里时，在屋里换几轮位置找出口。 */
const EXIT_PASSES = 3;
/** 在屋里换视野时挪几格。 */
const EXIT_ROOM_LEG = 5;

/**
 * 意图被拒累计到这个次数就认「桥没接管」，收工并如实报出去。
 * 现场那一次是连续两次 nav_approach 都回 intent_lost（armed=false、paused=true），
 * 再试第三次也不会好，所以不拖到天荒地老。
 */
const LOST_LIMIT = 3;

/**
 * 只有「桥没接管」才会出现的字样：intent_lost、没武装、租约失效、桥自己暂停。
 * 注意这里**故意**不写 cancelled / rejected —— 那是动作被顶掉的通用原因，
 * 真正的「够不到」也会给这些词，混进来就会把够不到洗成意图丢失。
 */
const LOST_WORDS =
  /intent[_ ]?lost|intent[_ ]?rejected|no[_ ]?intent|not[_ ]?armed|disarm|no[_ ]?lease|lease[_ ]?(expired|gone|invalid|lost)|bridge[_ ]?(paused|down|halted|off|disarmed|not[_ ]?ready)|paused|没接管|桥没/i;

/** 拿东西的次序：武器 > 食物 > 饮料 > 医疗（数字越大越先拿）。 */
const GRADE_RANK = { weapon: 4, food: 3, water: 2, medical: 1 };
const GRADE_LABEL = { weapon: "武器", food: "食物", water: "饮料", medical: "医疗" };
const GRADE_ORDER = ["weapon", "food", "water", "medical"];

/** 八个方位字母，用来校验 sectors 里拿到的东西。 */
const DIR_SET = { N: true, NE: true, E: true, SE: true, S: true, SW: true, W: true, NW: true };
const DIR_TEXT = {
  N: "北",
  NE: "东北",
  E: "东",
  SE: "东南",
  S: "南",
  SW: "西南",
  W: "西",
  NW: "西北"
};

const MEDICAL_WORDS =
  /bandage|rag|disinfect|antiseptic|alcohol|pills|painkiller|antibiotic|suture|stitch|splint|tourniquet|vitamin|firstaid|medkit|needle|绷带|布条|碎布|创可贴|消毒|药|酒精|缝|止痛|抗生素|夹板/i;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 人在哪一格；取不到就写 0，绝不拼出 NaN。 */
function posOf(raw) {
  const state = (raw || {}).state || {};
  return { x: num(state.x, 0), y: num(state.y, 0) };
}

/** 脚下这一层的 z，绝不写死 0。 */
function floorOf(raw, fallback) {
  const z = Number(((raw || {}).state || {}).z);
  if (Number.isFinite(z)) return z;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 取一个可能不存在的坐标：不是数字就返回 null，绝不悄悄变成 0。 */
function squareOf(value) {
  if (!value || typeof value !== "object") return null;
  const x = Number(value.x);
  const y = Number(value.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

/** 方位字母 → 中文；优先用 lib.flee 里唯一的一份。 */
function dirText(dir) {
  const shared = lib.flee;
  if (shared && typeof shared.dirText === "function") return shared.dirText(dir);
  return DIR_TEXT[String(dir || "N").toUpperCase()] || "北";
}

/** lib.loot 的唯一入口：只在调用时取，绝不在模块顶层读它的表（加载顺序会踩空）。 */
function lootOf() {
  const shared = lib.loot;
  return shared && typeof shared === "object" ? shared : null;
}

function weaponOf() {
  const shared = lib.weapon;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.value 的唯一入口：食物 / 饮料 / 毒液的判据都在那边（加载顺序会踩空，调用时取）。 */
function valueOf() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/** lib.doors 的唯一入口：只在调用时取（加载顺序会踩空）。 */
function doorsOf() {
  const shared = lib.doors;
  return shared && typeof shared === "object" ? shared : null;
}

/** 「这把钥匙对得上这扇门吗」；取不到 lib.doors 时一律当对不上（默认跳过）。 */
function keyMatches(raw, row) {
  const shared = doorsOf();
  if (shared && typeof shared.keyMatches === "function") return shared.keyMatches(raw, row);
  return false;
}

/** 这一行是门还是窗；认不出来返回空串。 */
function kindOf(row) {
  const shared = doorsOf();
  if (shared && typeof shared.kindOf === "function") return shared.kindOf(row);
  if (!row) return "";
  const kind = String(row.type || "");
  const klass = String(row.class || "");
  if (kind === "window" || klass === "IsoWindow") return "window";
  if (kind === "door" || klass === "IsoDoor") return "door";
  return "";
}

/** 失败种类的短标签；取不到 lib.doors 时用同一套中文。 */
function failLabel(reason) {
  const shared = doorsOf();
  const table = shared && shared.FAIL_LABEL;
  if (table && typeof table === "object" && typeof table[String(reason)] === "string") {
    return table[String(reason)];
  }
  const local = {
    barricade: "门窗全被钉死",
    locked: "门锁着没钥匙",
    unreachable: "够不到",
    blocked: "打不开",
    far: "离得太远",
    other: "认不出入口"
  };
  return local[String(reason)] || "进不去";
}

/** 「门锁着没钥匙 4 扇，门窗全被钉死 2 处」这种一句话；一条都没命中返回空串。 */
function failureText(votes) {
  const shared = doorsOf();
  if (shared && typeof shared.countReasons === "function" && typeof shared.failureText === "function") {
    return String(shared.failureText(shared.countReasons(votes)) || "");
  }
  const counts = {};
  const order = ["barricade", "locked", "unreachable", "blocked", "far", "other"];
  for (const key of Object.keys(votes || {})) {
    const reason = String(votes[key] || "other");
    counts[reason] = num(counts[reason], 0) + 1;
  }
  const parts = [];
  for (const reason of order) {
    if (num(counts[reason], 0) > 0) parts.push(failLabel(reason) + " " + num(counts[reason], 0));
  }
  return parts.join("，");
}

/** 这个失败原因说明「这一侧是死路」吗（被钉死、锁着没钥匙、打不开）。 */
function isDeadReason(reason) {
  const text = String(reason || "");
  return text === "barricade" || text === "locked" || text === "blocked";
}

/**
 * 记一条入口的失败原因。同一扇门在不同段落里可能给出不同的判词
 * （先「离得太远」，走近了才是「门锁着没钥匙」），所以实质判词不许被 far 盖掉。
 */
function mergeVerdict(votes, objectKey, reason) {
  const key = String(objectKey === null || objectKey === undefined ? "" : objectKey);
  if (key === "") return votes;
  const next = String(reason || "other");
  const have = votes[key];
  if (have === undefined || have === "far" || next !== "far") votes[key] = next;
  return votes;
}

/** 把 lib/doors.pickEntries 交回来的 rejected 全并进账本。 */
function mergeRejected(votes, rejected) {
  for (const one of lib.asList(rejected)) {
    if (!one) continue;
    mergeVerdict(votes, one.objectKey, one.reason);
  }
  return votes;
}

/**
 * 桥现在接管着身体吗？armed !== true，或者 paused === true，
 * 这时候下发的任何意图都只会被驳回 —— 那不是「够不到」。
 * 拿不到 control 段就不猜（返回 false），别把未知当成故障。
 */
function bridgeDown(raw) {
  const control = (raw || {}).control;
  if (!control || typeof control !== "object") return false;
  if (control.armed === false) return true;
  if (control.paused === true) return true;
  return false;
}

/**
 * 把一次 syscall 的结果压成一句能放进报告的原文。
 * 桥的 error 可能是字符串，也可能是 { reason, code, message } 这种对象，
 * 这里只挖一层已知字段，认不出来就算了 —— 报告里宁可少一句，也不能出 undefined。
 */
function resultText(result) {
  if (!result) return "";
  const parts = [];
  const push = (value, depth) => {
    if (value === undefined || value === null) return;
    if (typeof value === "string") {
      if (value !== "") parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (typeof value === "object" && depth < 2) {
      for (const key of ["reason", "code", "message", "text", "kind", "error"]) {
        push(value[key], depth + 1);
      }
    }
  };
  push(result.error, 0);
  push(result.reason, 0);
  push(result.message, 0);
  const text = parts.join(" ");
  return text.length > 80 ? text.slice(0, 80) : text;
}

/**
 * 这一次拒绝是「意图被拒（桥没接管）」还是「真的够不到」？
 * 判据两条，命中任一条就是意图被拒：
 *   一、桥自己说了 intent_lost / 没武装 / 租约失效 / 暂停；
 *   二、control 段明摆着 armed = false 或 paused = true —— 身体根本不归桥开。
 * 这条判据全技能只有一份：以前各处的失败都压成同一句，于是「桥没接管」
 * 被写成了「容器是空的」「楼是空的」「被堵在屋里」。
 */
function isIntentLost(result, raw) {
  if (!result || result.ok === true) return false;
  if (LOST_WORDS.test(resultText(result))) return true;
  return bridgeDown(raw);
}

/** 记一次意图被拒；返回累计次数。 */
function recordLost(lost, code) {
  if (!lost || typeof lost !== "object") return 0;
  lost.count = Math.max(0, num(lost.count, 0)) + 1;
  const text = String(code || "");
  lost.code = text.length > 60 ? text.slice(0, 60) : text;
  return lost.count;
}

/**
 * 收队那句话（桥没接管版）：说清身体不归桥开、丢了几次意图，
 * 并把 control 的实况（armed / paused / 最后一次拒绝的原文）一起交出来 ——
 * 前台看到这句就知道该去把桥武装起来，而不是「这一带没东西」。
 */
function lostText(lost, raw) {
  const control = (raw || {}).control || {};
  const armed = control.armed === true ? "true" : control.armed === false ? "false" : "未知";
  const flags = ["armed=" + armed];
  if (control.paused === true) flags.push("paused=true");
  if (control.installed === false) flags.push("桥未安装");
  const count = Math.max(0, Math.round(num(lost && lost.count, 0)));
  const last = lost && lost.code ? "，最后一次：" + String(lost.code) : "";
  return "桥没接管，身体动不了（意图丢失 " + count + " 次，" + flags.join("、") + last + "）";
}

/**
 * 有毒 / 被污染的液体（漂白剂、染发剂、脏水）：既不是饮料，也不是热量。
 * 唯一定义在 lib/value.js 的 isToxicFluid；这里在调用时取，取不到用同规则的副本。
 */
function isToxicFluid(item) {
  const value = valueOf();
  if (value && typeof value.isToxicFluid === "function") return value.isToxicFluid(item);
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/** 这件东西有没有 food 字段（有才是「食物」，牛奶只有 fluid 字段）。 */
function isFoodItem(item) {
  const value = valueOf();
  if (value && typeof value.isFoodItem === "function") return value.isFoodItem(item);
  return Boolean(item && item.food);
}

/** 有 food 字段、且安全能吃（生肉 / 腐烂 / 发焦 / 有毒一律不算）。 */
function isEdibleFood(item) {
  const value = valueOf();
  if (value && typeof value.isEdibleFood === "function") return value.isEdibleFood(item);
  if (!isFoodItem(item)) return false;
  return lib.isSafeFood(item);
}

/** 纯液体饮料：没有 food 字段、装着能喝的液体（牛奶、巧克力奶、干净水）。 */
function isDrinkItem(item) {
  const value = valueOf();
  if (value && typeof value.isDrinkItem === "function") return value.isDrinkItem(item);
  if (!item || item.food) return false;
  return lib.fluidOf(item) > 0 && !isToxicFluid(item);
}

/** 这件东西能不能撕成布条（口罩、眼镜不算，撕不出有用的东西）。 */
function isTearable(item) {
  if (String((item && item.category) || "") !== "Clothing") return false;
  const location = String(((item.clothing || {}).bodyLocation) || "");
  if (/mask|eyes|glasses|eyewear/i.test(location)) return false;
  return true;
}

/**
 * 这一件属于哪一档；null 表示不值得专门搬一次。
 * 次序按本技能的要求：武器 > 食物 > 饮料 > 医疗（含可撕衣物），
 * 所以没有直接用 lib.loot 的默认表（那份是 医疗 > 布料 > 水 > 工具 > 食物）。
 *
 * 食物 / 饮料这一步是重点，判据全在 lib/value.js，这里不许自己发明：
 *   · **有 food 字段才算食物**：生肉（dangerousUncooked）、腐烂、有毒的一律不要；
 *   · **纯液体直接判饮料**：牛奶、巧克力奶只有 fluid 字段、没有 food 字段，
 *     拿 isSafeFood 去判它们结论恒为 false，一瓶能喝的奶就被饿着扔掉了；
 *   · 毒液（poisonous / tainted）既不是饮料也不是热量，只有名字对上医疗词的才按医疗搬。
 */
function gradeOf(item) {
  if (!item) return null;
  const weapon = weaponOf();
  const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 0;
  if (score > 0) return "weapon";

  // 有 food 字段：走「能不能吃」，安全才拿，不安全就整件跳过（生肉、腐烂、下毒）。
  if (isFoodItem(item)) return isEdibleFood(item) ? "food" : null;

  const toxic = isToxicFluid(item) && lib.fluidOf(item) > 0;

  // 医疗先行于普通饮料：消毒酒精这类「液体但是医用」的按医疗搬。
  const shared = lootOf();
  if (shared && typeof shared.isMedical === "function" && shared.isMedical(item)) return "medical";
  const text = String(item.fullType || "") + " " + String(item.name || "");
  if (MEDICAL_WORDS.test(text)) return "medical";

  // 纯液体（牛奶、巧克力奶、干净水）：毒液不算。
  if (!toxic && isDrinkItem(item)) return "water";

  // 到这一步才轮到空容器：能装水，照旧可能被拿。
  if (!toxic && lib.holdsFluid(item)) return "water";

  if (isTearable(item)) return "medical";
  return null;
}

/** 同一档内部的排序分：永远小于 1e6，保证跨档时优先级说了算。 */
function subScore(grade, item) {
  const weight = Math.max(0.01, lib.weightOf(item));
  if (grade === "weapon") {
    const weapon = weaponOf();
    const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 1;
    return score * 1000 + 1 / weight;
  }
  if (grade === "food") return Math.min(999999, lib.densityOf(item));
  if (grade === "water") {
    // 真装着能喝的液体（含牛奶）永远排在空容器前面；毒液根本进不了这一档。
    const litres = isToxicFluid(item) ? 0 : lib.fluidOf(item);
    if (litres > 0) return 3000 + litres * 400 + 100 / weight;
    return 300 + 100 / weight;
  }
  const canBandage = item.medical && item.medical.canBandage === true;
  return (canBandage ? 4000 : 0) + 200 / weight; // 同一档里先拿能直接包伤口的、轻的
}

/** 现在装不装得下：硬线是真实 maxWeight，软线是预算；够轻的小件允许跨过软线。 */
function fits(entry, carried, budget, maxWeight) {
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return entry.weight <= TINY_ITEM;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  const shared = lootOf();
  if (shared && typeof shared.carriedItem === "function") return shared.carriedItem(raw, id);
  for (const item of lib.asList(((raw || {}).inventory || {}).items)) {
    if (Number(item.id) === Number(id)) return true;
  }
  return false;
}

/** 人现在是不是在室内（进屋这一步唯一可靠的验收判据）。 */
function insideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside === false) return true;
  if (state.buildingId !== undefined && state.buildingId !== null) return true;
  return Boolean(state.roomName);
}

/**
 * 真的站在室外了吗（离屋这一步唯一可靠的验收判据）。
 * 不看「桥说 ok」，也不看「我走到门那一格了」，只看 state.isOutside。
 */
function outsideOf(raw) {
  const state = (raw || {}).state || {};
  if (state.isOutside !== true) return false;
  return !insideOf(raw);
}

/** 手里已经握着能打的东西了吗。 */
function armed(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return false;
  const weapon = weaponOf();
  if (weapon && typeof weapon.usableForCombat === "function") return weapon.usableForCombat(held);
  return true;
}

/**
 * 真正必须撤的那种僵尸：已经锁定我，或者伸手就够得到。
 * 返回最近的一只（distance 取不到就是 Infinity），一只都没有返回 null。
 */
function threatOf(raw) {
  const zombies = lib.asList(((raw || {}).state || {}).nearestZombies);
  let hit = null;
  for (const zombie of zombies) {
    if (!zombie) continue;
    const urgent = zombie.targetsPlayer === true || zombie.meleeReachable === true;
    if (!urgent) continue;
    const distance = Number(zombie.distance);
    const safe = Number.isFinite(distance) ? distance : Infinity;
    if (hit === null || safe < hit.distance) {
      hit = { distance: safe, melee: zombie.meleeReachable === true, id: zombie.id };
    }
  }
  return hit;
}

/** 收队那句话：以「有僵尸，撤」开头，后面补上离多远、手上有几件。 */
function threatText(threat, taken, takes) {
  const how = threat.melee ? "已经够得着我" : "盯上我了";
  const where = Number.isFinite(threat.distance) ? threat.distance.toFixed(1) + " 米，" : "";
  const got = taken > 0 ? "，身上 " + taken + " 件（" + takenText(takes) + "）" : "";
  return "有僵尸，撤（" + where + how + "）" + got;
}

/** 「武器 1、食物 2」这种摘要；一件都没拿时返回空串。 */
function takenText(takes) {
  const parts = [];
  for (const grade of GRADE_ORDER) {
    const count = num(takes && takes[grade], 0);
    if (count > 0) parts.push(GRADE_LABEL[grade] + " " + count);
  }
  return parts.join("、");
}

/**
 * 当前快照里的候选入口 + 每个被筛掉的原因。
 * 筛选全部交给 lib/doors：被钉死的、锁着又没对应钥匙的、别的楼层的、太远的在筛选阶段就出局 ——
 * 交回来的 list 里每一个都值得走一趟，rejected 里的每一条都算一次失败原因，收尾照这个说话。
 * 返回 { list, rejected, total }；取不到 lib.doors 时用保守的本地版本（照样跳过 locked）。
 */
function entrances(raw, maxDist, floor) {
  const shared = doorsOf();
  if (shared && typeof shared.pickEntries === "function") {
    const picked = shared.pickEntries(raw, { maxDist: maxDist, z: floor, limit: MAX_CANDIDATES });
    const counts = (picked && picked.counts) || {};
    return {
      list: lib.asList(picked && picked.list),
      rejected: lib.asList(picked && picked.rejected),
      total: num(counts.total, 0)
    };
  }

  const doors = [];
  const windows = [];
  const rejected = [];
  const here = Number(floor);
  let total = 0;
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    total += 1;
    const kind = kindOf(row);
    if (kind === "") {
      rejected.push({ objectKey: row.objectKey, reason: "other" });
      continue;
    }
    if (row.barricaded === true) {
      rejected.push({ objectKey: row.objectKey, reason: "barricade" });
      continue;
    }
    const distance = Number(row.distance);
    if (Number.isFinite(distance) && distance > maxDist) {
      rejected.push({ objectKey: row.objectKey, reason: "far" });
      continue;
    }
    if (Number.isFinite(Number(row.z)) && Number.isFinite(here) && Number(row.z) !== here) {
      rejected.push({ objectKey: row.objectKey, reason: "far" });
      continue;
    }
    const near = Number.isFinite(distance) ? distance : Infinity;
    if (kind === "window") {
      if (row.climbable === false) {
        rejected.push({ objectKey: row.objectKey, reason: "blocked" });
        continue;
      }
      windows.push({ row: row, distance: near, shut: row.open === true ? 0 : 1 });
      continue;
    }
    if (row.locked === true && keyMatches(raw, row) !== true) {
      // 锁着又没有对得上的钥匙：一步都不走，直接记成「门锁着没钥匙」。
      rejected.push({ objectKey: row.objectKey, reason: "locked" });
      continue;
    }
    doors.push({ row: row, distance: near, shut: row.open === true ? 0 : 1 });
  }
  const order = (left, right) => left.shut - right.shut || left.distance - right.distance;
  doors.sort(order);
  windows.sort(order);
  const list = [];
  for (const one of doors) list.push(one.row);
  for (const one of windows) list.push(one.row);
  return { list: list.slice(0, MAX_CANDIDATES), rejected: rejected, total: total };
}

/**
 * 走一个入口：门就开门再走进 insideSquare；窗就翻过去。
 * 返回 { ok:true, row }，或 { ok:false, reason }，reason 就是 lib/doors 的分类
 * （barricade / locked / unreachable / blocked），收尾报告照这个分类说话。
 *
 * 第三种失败单独标出来：{ ok:false, reason:"bridge", lost:true, code } ——
 * 这是「意图被拒（桥没接管）」，不是「这扇门不行」。调用方拿它单独计数，
 * 绝不许把它并进「门窗不通」的账本里：桥没接管的时候身体一步都没动过，
 * 说这扇门进不去是无中生有。
 *
 * 锁着的门在这里再核一次钥匙：走到门口的这几帧里门可能刚被人关上锁上，
 * 而且只有真的对得上才下发 unlock —— 没对上就直接返回 locked，一步都不多走。
 */
function* enter(ctx, row) {
  const z = num(row.z, 0);
  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) {
    if (isIntentLost(approach, ctx.raw() || {})) {
      return { ok: false, reason: "bridge", lost: true, code: resultText(approach) };
    }
    return { ok: false, reason: "unreachable" };
  }

  // 走动这几帧里门的状态可能变了，一律以最新快照为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  const kind = kindOf(live) || kindOf(row);
  if (live.barricaded === true) return { ok: false, reason: "barricade" };

  if (kind === "window") {
    if (live.climbable === false) return { ok: false, reason: "blocked" };
    let climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    if (!climb || climb.ok !== true) {
      if (isIntentLost(climb, ctx.raw() || {})) {
        return { ok: false, reason: "bridge", lost: true, code: resultText(climb) };
      }
      // 关着 / 卡住的窗：先打开再翻一次。
      yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      climb = yield ctx.call("climb_window", { objectKey: live.objectKey });
    }
    if (!climb || climb.ok !== true) {
      if (isIntentLost(climb, ctx.raw() || {})) {
        return { ok: false, reason: "bridge", lost: true, code: resultText(climb) };
      }
      return { ok: false, reason: "blocked" };
    }
  } else {
    if (live.locked === true) {
      if (keyMatches(ctx.raw() || {}, live) !== true) return { ok: false, reason: "locked" };
      const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
      if (!unlocked || unlocked.ok !== true) {
        if (isIntentLost(unlocked, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(unlocked) };
        }
        return { ok: false, reason: "locked" };
      }
      const after = doorRow(ctx.raw() || {}, live.objectKey);
      if (after && after.locked === true) return { ok: false, reason: "locked" };
    }
    if (live.open !== true) {
      const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
      if (!opened || opened.ok !== true) {
        if (isIntentLost(opened, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(opened) };
        }
        return { ok: false, reason: "blocked" };
      }
    }
    const square = live.insideSquare || row.insideSquare;
    if (square) {
      // 两道导航护栏都关掉：身上两处流血时 bleedGuard 会让人一步都迈不进去，
      // 2.8 格内有站着僵尸时 threatGuard 直接驳回起步。
      // 真正的危险由 threatOf 每回合判，不需要导航再拦一次。
      const walked = yield ctx.call("nav_goto", {
        x: Number(square.x),
        y: Number(square.y),
        z: Number.isFinite(Number(square.z)) ? Number(square.z) : z,
        run: false,
        arrivalRadius: 1,
        threatGuard: false,
        bleedGuard: false
      });
      if (!walked || walked.ok !== true) {
        if (isIntentLost(walked, ctx.raw() || {})) {
          return { ok: false, reason: "bridge", lost: true, code: resultText(walked) };
        }
        return { ok: false, reason: "unreachable" };
      }
    }
  }

  // 验收：状态真的翻成室内才算进屋了。门开了却没迈进去，算「够不到」。
  const inNow = yield* lib.waitUntil(ctx, () => insideOf(ctx.raw() || {}), ENTER_ROUNDS);
  if (inNow) return { ok: true, row: live };
  return { ok: false, reason: "unreachable" };
}

/** 快照里这一扇门 / 窗的当前状态；找不到就返回 null（门可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/**
 * 量位移：桥可能只回执「意图被接受」，所以量到没动时先让几帧再量一次
 * —— lib.waitUntil 只打浮字、不碰身体，不会顶掉正在跑的移动。
 */
function* settle(ctx, before) {
  let moved = lib.distanceBetween(before, posOf(ctx.raw()));
  if (moved >= MIN_LEG_PROGRESS) return moved;
  const waiter = lib.waitUntil;
  if (typeof waiter === "function") {
    yield* waiter(
      ctx,
      () => lib.distanceBetween(before, posOf(ctx.raw())) >= MIN_LEG_PROGRESS,
      SETTLE_ROUNDS
    );
    return lib.distanceBetween(before, posOf(ctx.raw()));
  }
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    yield ctx.emit("", "act");
  }
  return lib.distanceBetween(before, posOf(ctx.raw()));
}

/**
 * 这一帧里入口全不通时，哪几侧是「刚证明的此路不通」：
 * 扇区里记着门 / 窗距离（或者墙就在近处）的方位，说明楼就在那一侧。
 * 那栋楼刚被判定进不去，下一段就别再往那边凑 —— 但只扣分、不硬禁，
 * 免得四面八方都有楼时把自己锁死在原地。
 */
function deadDirsOf(raw) {
  const out = {};
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (DIR_SET[dir] !== true) continue;
    const doorDist = Number(entry.doorDist);
    const windowDist = Number(entry.windowDist);
    const wall = Number(entry.firstWallDist);
    const building =
      Number.isFinite(doorDist) ||
      Number.isFinite(windowDist) ||
      (Number.isFinite(wall) && wall <= STRUCTURE_RANGE);
    if (building) out[dir] = true;
  }
  return out;
}

/**
 * 挑一个「值得走一段」的方位。口径：
 *   净空大的加分（撞不到墙）、扇区里有实心墙 / 门 / 窗的再加一笔（那边有楼）、
 *   这条道上的僵尸扣分、已经走过的方位扣分、正对面（刚走过来的方向）额外扣分、
 *   刚证明入口全不通的那一侧也扣分（别在进不去的楼前反复凑）。
 * 没有任何可用扇区时退到 lib.flee 的方位判断；仍然没有就返回 null（这一带走不出去）。
 * 离屋时「在店里换一片视野」也复用它（传空的 memory）。
 */
function pickScoutDir(raw, memory) {
  const visited = (memory && memory.visited) || {};
  const badDirs = (memory && memory.badDirs) || {};
  const deadDirs = (memory && memory.deadDirs) || {};
  const lastDir = (memory && memory.lastDir) || null;
  const rows = [];
  for (const entry of lib.asList(((raw || {}).sectors || {}).sectors)) {
    if (!entry) continue;
    const dir = String(entry.dir || "").toUpperCase();
    if (DIR_SET[dir] !== true) continue;
    if (badDirs[dir] === true) continue;
    const clear = Number(entry.clearDist);
    if (!Number.isFinite(clear) || clear < SCOUT_MIN_CLEAR) continue;
    const zombies = Math.max(0, Number(entry.zombies) || 0);
    const wall = Number(entry.firstWallDist);
    const structure =
      (Number.isFinite(wall) && wall <= STRUCTURE_RANGE) ||
      Number.isFinite(Number(entry.doorDist)) ||
      Number.isFinite(Number(entry.windowDist));
    const nearest = Number(entry.nearestZombie);
    let score = Math.min(clear, OPEN_CAP) * 0.6 - SCOUT_ZOMBIE_COST * zombies;
    if (structure) score += STRUCTURE_BONUS;
    if (Number.isFinite(nearest) && nearest < SCOUT_ZOMBIE_NEAR) score -= SCOUT_ZOMBIE_PENALTY;
    score -= VISIT_PENALTY * num(visited[dir], 0);
    if (deadDirs[dir] === true) score -= DEAD_DIR_PENALTY;
    if (lastDir && typeof lib.compassTurn === "function" && dir === lib.compassTurn(lastDir, 4)) {
      score -= BACKTRACK_PENALTY;
    }
    rows.push({ dir: dir, score: score, clear: clear });
  }
  if (rows.length === 0) {
    const shared = lib.flee;
    const guess =
      shared && typeof shared.direction === "function" ? String(shared.direction(raw) || "") : "";
    const dir = guess.toUpperCase();
    if (DIR_SET[dir] === true && badDirs[dir] !== true) return dir;
    return null;
  }
  rows.sort((left, right) => right.score - left.score || right.clear - left.clear);
  return rows[0].dir;
}

/**
 * 走一段：先 nav_goto 一个 8~10 格外的落点（两道导航护栏显式关掉），
 * 落点被墙 / 矮栏吃掉就退化成 nav_head —— 方位不挑落点，被挡住的永远是「那一格」。
 * 返回这一段的真实位移（回读得到才算数）。
 * 位移量不到、而两条意图本身都被驳回时，返回 { lost:true, code } ——
 * 「桥没接管」不是「这一侧走不动」，不许写进 badDirs。
 */
function* walkLeg(ctx, dir, fallbackRaw) {
  const raw = ctx.raw() || fallbackRaw || {};
  const before = posOf(raw);
  const floor = floorOf(raw, 0);
  const stamina = lib.clamp(num((raw.state || {}).endurance, 1), 0, 1);
  const span = Math.round(lib.clamp(LEG_MIN + (LEG_MAX - LEG_MIN) * stamina, LEG_MIN, LEG_MAX));
  const unit = lib.unitVector(dir);
  const target = {
    x: Math.round(before.x + unit.x * span),
    y: Math.round(before.y + unit.y * span)
  };

  const walked = yield ctx.call("nav_goto", {
    x: target.x,
    y: target.y,
    z: floor,
    run: false,
    allowHop: true,
    allowWindow: false,
    threatGuard: false,
    bleedGuard: false,
    arrivalRadius: GOTO_ARRIVAL,
    timeoutMs: GOTO_TIMEOUT_MS
  });
  let moved = yield* settle(ctx, before);
  if (moved >= MIN_LEG_PROGRESS) return { moved: moved, via: "goto" };
  if (isIntentLost(walked, ctx.raw() || {})) {
    return { moved: 0, via: "none", lost: true, code: resultText(walked) };
  }

  const headed = yield ctx.call("nav_head", { dir: dir, dist: span });
  moved = yield* settle(ctx, before);
  if (moved >= MIN_LEG_PROGRESS) return { moved: moved, via: "head" };
  if (isIntentLost(headed, ctx.raw() || {})) {
    return { moved: 0, via: "none", lost: true, code: resultText(headed) };
  }
  return { moved: moved, via: "none" };
}

/**
 * 找入口：先在当前 doors 快照里试候选；一个都没有 / 全试不通，就朝开阔方向走一段，
 * 每段结束回读一次 doors，直到扫到能进的门或能翻的窗，或者走满 maxLegs 段。
 * 当前快照里所有门都锁着没钥匙 / 都被钉死时，这栋楼就是此路不通：
 * 一条腿都不多试，把那一侧的方位记成死路，立刻接着走下一段。
 * 返回 { used, inside, legs, walked, verdicts }、{ aborted, text }
 * 或 { bridgeOut, text } —— 最后一种是「桥没接管」，既不算空楼也不算门窗不通。
 */
function* huntEntrance(ctx, options) {
  const abortOnThreat = options.abortOnThreat;
  const maxDist = options.maxDist;
  const maxLegs = options.maxLegs;
  const takes = options.takes;
  const lost = options.lost || { count: 0, code: "" };
  const visited = {};
  const badDirs = {};
  const deadDirs = {};
  const verdicts = {};
  let legs = 0;
  let walked = 0;
  let lastDir = null;
  let stalls = 0;

  const giveUp = () => {
    return { bridgeOut: true, text: lostText(lost, ctx.raw() || {}), legs: legs, walked: walked, verdicts: verdicts };
  };

  for (let attempt = 0; attempt <= maxLegs; attempt += 1) {
    const raw = ctx.raw() || {};
    if (abortOnThreat) {
      const threat = threatOf(raw);
      if (threat) {
        return { aborted: true, text: threatText(threat, 0, takes), legs: legs, walked: walked };
      }
    }
    if (insideOf(raw)) return { used: null, inside: true, legs: legs, walked: walked, verdicts: verdicts };

    const found = entrances(raw, maxDist, floorOf(raw, 0));
    const frameVotes = {};
    mergeRejected(frameVotes, found.rejected);
    mergeRejected(verdicts, found.rejected);

    for (const row of found.list) {
      if (abortOnThreat) {
        const near = threatOf(ctx.raw() || {});
        if (near) {
          return { aborted: true, text: threatText(near, 0, takes), legs: legs, walked: walked };
        }
      }
      const result = yield* enter(ctx, row);
      if (result && result.ok === true) {
        return { used: result.row || row, legs: legs, walked: walked, verdicts: verdicts };
      }
      // 意图被拒（桥没接管）：这不是「这扇门不行」，不进账本、不算这栋楼的门窗不通。
      if (result && result.lost === true) {
        recordLost(lost, result.code);
        yield ctx.emit("指令被拒（桥没接管），这不算门的问题", "warn");
        if (lost.count >= LOST_LIMIT) return giveUp();
        continue;
      }
      const reason = String((result && result.reason) || "other");
      mergeVerdict(frameVotes, row.objectKey, reason);
      mergeVerdict(verdicts, row.objectKey, reason);
      const what = kindOf(row) === "window" ? "这扇窗" : "这扇门";
      yield ctx.emit(what + failLabel(reason) + "，换下一个", "warn");
    }

    // 这一带入口全不通（全被钉死 / 全锁着没钥匙 / 够不到）：不在这栋楼前反复试，立刻走下一段。
    if (found.list.length === 0 && found.total > 0) {
      const why = failureText(frameVotes);
      if (why !== "") yield ctx.emit("这一带门窗都不通（" + why + "），换下一段路", "warn");
      let dead = false;
      for (const key of Object.keys(frameVotes)) {
        if (isDeadReason(frameVotes[key])) dead = true;
      }
      if (dead) {
        const sides = deadDirsOf(raw);
        for (const dir of Object.keys(sides)) deadDirs[dir] = true;
      }
    }

    // 走满 maxLegs 段就收工，别把整局耗在找门上。
    if (attempt >= maxLegs) break;

    const dir = pickScoutDir(raw, {
      visited: visited,
      badDirs: badDirs,
      deadDirs: deadDirs,
      lastDir: lastDir
    });
    if (dir === null) break; // 整圈都走不通

    const leg = yield* walkLeg(ctx, dir, raw);
    if (leg && leg.lost === true) {
      // 桥没接管：位移量不到不是被墙吃掉，记一笔就走人，别把这个方位记成走不通。
      recordLost(lost, leg.code);
      yield ctx.emit("指令被拒（桥没接管），这段路不算走不动", "warn");
      if (lost.count >= LOST_LIMIT) return giveUp();
      break;
    }
    legs += 1;
    visited[dir] = num(visited[dir], 0) + 1;
    lastDir = dir;
    if (leg.moved >= MIN_LEG_PROGRESS) {
      walked += leg.moved;
      stalls = 0;
      yield ctx.emit("附近没门，往" + dirText(dir) + "走了 " + Math.round(leg.moved) + " 格找楼", "act");
    } else {
      stalls += 1;
      badDirs[dir] = true;
      yield ctx.emit("往" + dirText(dir) + "走不动，换个方向", "warn");
      if (stalls >= STALL_LEGS) break;
    }
  }

  return { used: null, inside: false, legs: legs, walked: walked, verdicts: verdicts };
}

/**
 * 离屋时能翻的窗：没被钉死、没说翻不过去、同一层、在半径内，最近的排前面。
 * （这一版的现场就是被「只剩一个空柜子」困在屋里，所以这一步和进屋一样重要。）
 */
function exitWindows(raw, radius) {
  const floor = floorOf(raw, 0);
  const out = [];
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (kindOf(row) !== "window") continue;
    if (row.barricaded === true) continue;
    if (row.climbable === false) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    const distance = Number(row.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    if (near > radius) continue;
    out.push({ row: row, distance: near });
  }
  out.sort((left, right) => left.distance - right.distance);
  return out;
}

/** 离屋时能走的门：没被钉死、同一层、在半径内；开着的排前面，然后按距离。 */
function exitDoors(raw, radius) {
  const floor = floorOf(raw, 0);
  const out = [];
  for (const row of lib.asList(((raw || {}).doors || {}).doors)) {
    if (!row) continue;
    if (kindOf(row) !== "door") continue;
    if (row.barricaded === true) continue;
    const rowZ = Number(row.z);
    if (Number.isFinite(rowZ) && rowZ !== floor) continue;
    const distance = Number(row.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    if (near > radius) continue;
    out.push({ row: row, distance: near, shut: row.open === true ? 0 : 1 });
  }
  out.sort((left, right) => left.shut - right.shut || left.distance - right.distance);
  return out;
}

/**
 * 门外那一格（可能不止一个）：门坐标朝外挪一格、两格。
 * 「朝外」的方向 = 从 insideSquare 指向门（有 insideSquare 就用它，
 * 没有就用「我脚下 → 门」这条线，反正我是从屋里往门口走）。
 * 门框挤住时再补两个正对轴线的落脚点，别只剩一格斜的能站。
 */
function outsideSpots(row, from, count) {
  const out = [];
  const doorX = Number(row && row.x);
  const doorY = Number(row && row.y);
  if (!Number.isFinite(doorX) || !Number.isFinite(doorY)) return out;
  const span = Math.max(1, Math.round(num(count, 2)));
  const inside = squareOf(row && row.insideSquare);
  const origin = inside || { x: num(from && from.x, doorX), y: num(from && from.y, doorY) };

  let ux = doorX - origin.x;
  let uy = doorY - origin.y;
  const length = Math.hypot(ux, uy);
  if (length > 0.001) {
    ux /= length;
    uy /= length;
  } else {
    ux = 0;
    uy = 1;
  }

  const push = (x, y) => {
    const rx = Math.round(Number(x));
    const ry = Math.round(Number(y));
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return;
    if (rx === Math.round(doorX) && ry === Math.round(doorY)) return;
    for (const spot of out) {
      if (spot.x === rx && spot.y === ry) return;
    }
    out.push({ x: rx, y: ry });
  };

  for (let step = 1; step <= span; step += 1) push(doorX + ux * step, doorY + uy * step);
  const signX = ux < 0 ? -1 : 1;
  const signY = uy < 0 ? -1 : 1;
  if (Math.abs(ux) >= Math.abs(uy)) {
    push(doorX + signX, doorY);
    push(doorX + signX * 2, doorY);
  } else {
    push(doorX, doorY + signY);
    push(doorX, doorY + signY * 2);
  }
  return out;
}

/**
 * 离屋：把「在屋内」和「继续侦察」拆开的那一半 —— 屋子翻空了必须真的走出去，
 * 否则下一趟又是站在原地报「没有值得拿的东西」。
 *
 * 顺序（每一级都回读验收，不信「桥说 ok」）：
 *   ① 翻窗：climbable !== false 且 barricaded !== true 的窗，最近的先试；
 *      翻窗一共只给 EXIT_CLIMB_LIMIT 次机会（关着的窗第二次先 door_toggle(open) 再翻），
 *      两次都不成就是「这扇窗翻不出去」，改用门 —— 不在同一扇窗上无限重试。
 *   ② 走门：open === true 的门排前面；关着就先 door_toggle(open) 再开；
 *      落点取 outsideSpots（门的外侧格，insideSquare 的反方向），走不过去就朝门外 nav_head 一段。
 *   ③ 门窗都不在视野里（门的快照半径只有 5 格，大厅中间就是瞎的）：
 *      在屋里朝最开阔的方向挪 EXIT_ROOM_LEG 格换一片视野，最多 EXIT_PASSES 轮。
 * 返回 { ok, how, notes }；ok === false 表示门窗全试过、人还在屋里。
 * how === "bridge" 表示中途被「意图被拒」挡下了：这不是「被堵在屋里」，
 * 身体根本没动过，收尾要说「桥没接管」，不许诬告这栋楼。
 */
function* leaveBuilding(ctx, options) {
  const opts = options || {};
  const radius = Math.max(EXIT_RADIUS, num(opts.radius, EXIT_RADIUS));
  const lost = opts.lost && typeof opts.lost === "object" ? opts.lost : { count: 0, code: "" };
  const notes = [];
  let climbed = 0;

  /** 这一次拒绝是「桥没接管」吗；是就记一笔，累计到上限就返回 true（该收工了）。 */
  const stuck = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    return lost.count >= LOST_LIMIT;
  };

  for (let pass = 0; pass < EXIT_PASSES; pass += 1) {
    if (outsideOf(ctx.raw() || {})) return { ok: true, how: "outside", notes: notes };

    // ① 窗 —— 最近的先试，两次翻不出去就交给门。
    for (const one of exitWindows(ctx.raw() || {}, radius)) {
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(ctx.raw() || {}, 0);
      const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
      if (!approach || approach.ok !== true) {
        if (stuck(approach)) {
          yield ctx.emit("指令被拒（桥没接管）", "warn");
          return { ok: false, how: "bridge", notes: notes };
        }
        notes.push("窗够不到");
        continue;
      }
      let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("翻窗出来了", "act");
          return { ok: true, how: "window", notes: notes };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥没接管）", "warn");
        return { ok: false, how: "bridge", notes: notes };
      }
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      // 关着 / 卡住的窗：推开再翻一次 —— 这是同一扇窗的第二次，也是最后一次。
      const pushed = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      if (pushed && pushed.ok !== true && stuck(pushed)) {
        yield ctx.emit("指令被拒（桥没接管）", "warn");
        return { ok: false, how: "bridge", notes: notes };
      }
      climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("推开窗翻出来了", "act");
          return { ok: true, how: "window", notes: notes };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥没接管）", "warn");
        return { ok: false, how: "bridge", notes: notes };
      }
      notes.push("这扇窗翻不出去");
      yield ctx.emit("这扇窗翻不出去", "warn");
    }

    // ② 门 —— 窗全不行（或者压根没有窗）才轮到它。
    let tried = 0;
    for (const one of exitDoors(ctx.raw() || {}, radius)) {
      if (tried >= EXIT_DOOR_LIMIT) break;
      if (outsideOf(ctx.raw() || {})) return { ok: true, how: "door", notes: notes };
      tried += 1;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(ctx.raw() || {}, 0);

      let live = doorRow(ctx.raw() || {}, row.objectKey) || row;
      if (live.open !== true) {
        const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
        if (opened && opened.ok !== true && stuck(opened)) {
          yield ctx.emit("指令被拒（桥没接管）", "warn");
          return { ok: false, how: "bridge", notes: notes };
        }
        live = doorRow(ctx.raw() || {}, live.objectKey) || live;
        if (live.open !== true) {
          notes.push("门打不开");
          continue;
        }
      }

      let out = false;
      const spots = outsideSpots(live, posOf(ctx.raw() || {}), 2);
      for (const spot of spots) {
        const walked = yield ctx.call("nav_goto", {
          x: spot.x,
          y: spot.y,
          z: z,
          run: false,
          allowHop: true,
          allowWindow: true,
          threatGuard: false,
          bleedGuard: false,
          arrivalRadius: 1.2,
          timeoutMs: EXIT_GOTO_MS
        });
        out = yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS);
        if (out) break;
        if (stuck(walked)) {
          yield ctx.emit("指令被拒（桥没接管）", "warn");
          return { ok: false, how: "bridge", notes: notes };
        }
      }
      if (!out) {
        // 落点被吃掉：朝门外硬走一段。方位不挑落点，被挡住的永远是那一格。
        const insideSquare = squareOf(live.insideSquare) || posOf(ctx.raw() || {});
        const dir = lib.bearingBetween(insideSquare, { x: Number(live.x), y: Number(live.y) });
        const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_HEAD_DIST });
        out = yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS);
        if (!out && stuck(headed)) {
          yield ctx.emit("指令被拒（桥没接管）", "warn");
          return { ok: false, how: "bridge", notes: notes };
        }
      }
      if (out) {
        yield ctx.emit("从门出来了", "act");
        return { ok: true, how: "door", notes: notes };
      }
      notes.push("这扇门出不去");
    }

    // ③ 门窗都不在视野里：在屋里换一片地方再找一次。
    if (pass + 1 >= EXIT_PASSES) break;
    const dir = pickScoutDir(ctx.raw() || {}, {});
    if (dir === null) break;
    const before = posOf(ctx.raw() || {});
    const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_ROOM_LEG });
    const moved = yield* settle(ctx, before);
    if (moved < MIN_LEG_PROGRESS) {
      // 连挪都挪不动：可能是被墙夹住，也可能桥没接管 —— 后者不许记成「出不去」。
      if (stuck(headed)) {
        yield ctx.emit("指令被拒（桥没接管）", "warn");
        return { ok: false, how: "bridge", notes: notes };
      }
      break;
    }
    if (outsideOf(ctx.raw() || {})) return { ok: true, how: "walk", notes: notes };
    yield ctx.emit("屋里换个位置找出口", "act");
  }

  return { ok: false, how: "none", notes: notes };
}

/**
 * 当前这一帧里最值得拿的一件。容器按「空 / 够不到 / 跨楼层」逐个筛掉。
 * stats 顺带记下空容器数、看到多少件、多少件装不下，收尾时如实报告。
 */
function pickBest(raw, options) {
  const radius = options.radius;
  const carried = options.carried;
  const budget = options.budget;
  const maxWeight = options.maxWeight;
  const bad = options.badBoxes;
  const floor = options.floor;
  const stats = options.stats;

  let best = null;
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    const key = String(box.containerKey);
    if (bad[key] === true) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    if (box.explored === false) continue;
    if (Number.isFinite(Number(box.z)) && Number.isFinite(floor) && Number(box.z) !== floor) continue;

    const items = lib.asList(box.items);
    // 空容器：已经翻干净了，记下就不再试。
    if (items.length === 0) {
      bad[key] = true;
      stats.empty += 1;
      continue;
    }

    for (const item of items) {
      const grade = gradeOf(item);
      if (grade === null) continue;
      stats.seen += 1;
      const entry = {
        box: box,
        item: item,
        grade: grade,
        weight: lib.weightOf(item),
        distance: Number.isFinite(distance) ? distance : 0
      };
      if (!fits(entry, carried, budget, maxWeight)) {
        stats.unfit += 1;
        continue;
      }
      entry.score = num(GRADE_RANK[grade], 0) * 1e6 + subScore(grade, item);
      if (best === null || entry.score > best.score) best = entry;
    }
  }
  return best;
}

/** 握上这把武器：每次重新下发、重新回读，握不上就明说。 */
function* equipNow(ctx, itemId, name) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const result = yield ctx.call("equip_weapon", { itemId: itemId });
    const after = ctx.raw() || {};
    const held = (after.state || {}).equippedWeapon;
    if (held && (held.id === undefined || held.id === null
      ? String(held.name || "") === String(name)
      : Number(held.id) === Number(itemId))) {
      yield ctx.emit("握紧 " + name, "act");
      return true;
    }
    if (!result || result.ok !== true) continue;
  }
  return false;
}

/**
 * 屋里翻柜子这一段（一栋楼一轮）。只负责「把这一栋能拿的拿完」，不负责收工：
 * 翻空是常态，翻空了由调用方离屋、接着找下一栋。
 *
 * 这里的账只有一条最要紧：**nav_approach 被拒 ≠ 这个容器是空的 / 够不到**。
 * 现场就是桥没接管（armed = false、paused = true），两次 nav_approach 都回 intent_lost，
 * 冰箱被写进 badBoxes 永久跳过，整栋楼没候选 → 判成「空楼」。
 * 现在意图被拒单独计数（lostHere），容器一个都不拉黑；
 * 累计到 LOST_LIMIT 就带着 bridgeOut 交回调用方，由它说「桥没接管，身体动不了」。
 *
 * 返回 { taken, carried, rounds, stats, aborted, threat, full, leftEarly, bridgeOut, lostHere }。
 */
function* lootPhase(ctx, cfg) {
  const abortOnThreat = cfg.abortOnThreat;
  const maxTakes = cfg.maxTakes;
  const maxWeight = cfg.maxWeight;
  const budget = cfg.budget;
  const takes = cfg.takes;
  const badBoxes = cfg.badBoxes || {};
  const lost = cfg.lost && typeof cfg.lost === "object" ? cfg.lost : { count: 0, code: "" };
  const already = Math.max(0, Math.round(num(cfg.taken, 0)));
  const stats = { seen: 0, unfit: 0, empty: 0 };

  let carried = num(cfg.carried, 0);
  let taken = 0;
  let misses = 0;
  let rounds = 0;
  let full = false;
  let leftEarly = false;
  let aborted = false;
  let threat = null;
  let bridgeOut = false;
  let lostHere = 0;
  const maxRounds = Math.max(4, (maxTakes - already) * 2 + 4);

  /** 记一次意图被拒；返回 true 表示该收工了（桥不会自己好起来）。 */
  const refused = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    lostHere += 1;
    return lost.count >= LOST_LIMIT;
  };

  while (rounds < maxRounds && already + taken < maxTakes) {
    rounds += 1;
    const raw = ctx.raw() || {};
    const state = raw.state || {};

    // 每一回合都重新看威胁：门可能被撞开，僵尸可能刚锁定我。
    if (abortOnThreat) {
      const near = threatOf(raw);
      if (near) {
        aborted = true;
        threat = near;
        break;
      }
    }

    // 掉出楼外了（被赶出去 / 走错楼层）：这一栋就到此为止，别在街上空手翻。
    if (!insideOf(raw)) {
      leftEarly = true;
      break;
    }

    carried = num(state.inventoryWeight, carried);
    if (carried >= maxWeight - 1e-6) {
      full = true;
      break; // 顶到硬线，装不下了
    }

    const pick = pickBest(raw, {
      radius: cfg.lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      badBoxes: badBoxes,
      floor: num(state.z, 0),
      stats: stats
    });
    if (pick === null) break; // 屋内已无候选：交给调用方去离屋，不是收工

    const itemId = pick.item.id;
    const name = String(pick.item.name || pick.item.fullType || "东西");
    const label = GRADE_LABEL[pick.grade] || "";
    const boxKey = String(pick.box.containerKey);

    // 太远就先走过去。走不过去有两种完全不同的原因，必须分开记：
    //   够不到 → 这个容器记下跳过（真的白跑一趟）；
    //   意图被拒（桥没接管）→ 一个容器都不拉黑，单独计数。
    if (pick.distance > REACH) {
      const boxZ = Number.isFinite(Number(pick.box.z)) ? Number(pick.box.z) : num(state.z, 0);
      const approach = yield ctx.call("nav_approach", {
        x: Number(pick.box.x),
        y: Number(pick.box.y),
        z: boxZ
      });
      if (!approach || approach.ok !== true) {
        if (isIntentLost(approach, ctx.raw() || {})) {
          yield ctx.emit("指令被拒（桥没接管），这不算够不到", "warn");
          if (refused(approach)) {
            bridgeOut = true;
            break;
          }
          continue;
        }
        badBoxes[boxKey] = true;
        continue;
      }
    }

    const request = { itemId: itemId, from: pick.box.containerKey, to: "inventory" };
    const result = yield ctx.call("transfer_item", request);
    if (!result || result.ok !== true) {
      if (isIntentLost(result, ctx.raw() || {})) {
        if (refused(result)) {
          bridgeOut = true;
          break;
        }
        continue;
      }
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    // 桥说 ok 只是「意图被接受」，搬运是异步落地的：允许等，还没落地就催一次同一笔。
    let landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), CONFIRM_ROUNDS);
    if (!landed) {
      yield ctx.call("transfer_item", request);
      landed = yield* lib.waitUntil(ctx, () => carriedItem(ctx.raw() || {}, itemId), RETRY_ROUNDS);
    }

    const after = ctx.raw() || {};
    if (!landed || !carriedItem(after, itemId)) {
      // 桥没接管时「搬不动」也是它的事，不是这件东西搬不走。
      if (bridgeDown(after)) {
        recordLost(lost, "搬运动作没落地（桥没接管）");
        lostHere += 1;
        if (lost.count >= LOST_LIMIT) {
          bridgeOut = true;
          break;
        }
        continue;
      }
      misses += 1;
      if (misses >= MISS_LIMIT) {
        yield ctx.emit("手不听使唤，先停下", "warn");
        break;
      }
      continue;
    }

    misses = 0;
    carried = num((after.state || {}).inventoryWeight, carried + pick.weight);
    taken += 1;
    takes[pick.grade] = num(takes[pick.grade], 0) + 1;
    yield ctx.emit("+1 " + name + (label ? "（" + label + "）" : ""), "gain");

    // 拿到能打的近战武器就顺手握上 —— 空着手把整栋楼搜完等于白搜。
    if (pick.grade === "weapon" && !armed(after)) {
      const got = yield* equipNow(ctx, itemId, name);
      if (!got) yield ctx.emit("握不住 " + name, "warn");
    }
  }

  return {
    taken: taken,
    carried: carried,
    rounds: rounds,
    stats: stats,
    aborted: aborted,
    threat: threat,
    full: full,
    leftEarly: leftEarly,
    bridgeOut: bridgeOut,
    lostHere: lostHere
  };
}

export function* run(params, ctx) {
  const options = params || {};
  const maxDist = num(options.maxDist, DEFAULT_MAX_DIST);
  const maxLegs = Math.max(1, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS)));
  const maxBuildings = Math.max(1, Math.round(num(options.maxBuildings, DEFAULT_MAX_BUILDINGS)));
  const lootRadius = Math.max(4, num(options.lootRadius, DEFAULT_LOOT_RADIUS));
  const maxTakes = Math.max(1, Math.round(num(options.maxTakes, 8)));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.85), 0.1, 1);
  const abortOnThreat = options.abortOnThreat !== false;

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const maxWeight = num(startState.maxWeight, 8);
  const budget = Math.max(0.5, maxWeight * ratio);
  let carried = num(startState.inventoryWeight, 0);

  const takes = { weapon: 0, food: 0, water: 0, medical: 0 };
  const badBoxes = {};
  /** 整个技能共用一份「意图被拒」的账：丢了第几次、最后一次的原文。 */
  const lost = { count: 0, code: "" };
  let taken = 0;
  let buildings = 0;
  let emptyBuildings = 0;
  let emptyBoxes = 0;
  let seen = 0;
  let unfit = 0;
  let roundsTotal = 0;
  let legsLast = 0;
  let walkedLast = 0;
  let huntFailed = false;
  let huntVerdicts = {};

  // 出发前就看一眼：已经贴上来了就不进楼。
  const gate = abortOnThreat ? threatOf(first) : null;
  if (gate) {
    yield ctx.emit("有僵尸，撤", "warn");
    return ctx.done(threatText(gate, 0, takes));
  }

  while (buildings < maxBuildings) {
    if (!insideOf(ctx.raw() || {})) {
      // 不在屋里：先找楼。只有确认在室外才会走到这里（离屋那一步负责验收）。
      const hunt = yield* huntEntrance(ctx, {
        abortOnThreat: abortOnThreat,
        maxDist: maxDist,
        maxLegs: maxLegs,
        takes: takes,
        lost: lost
      });
      legsLast = num(hunt.legs, 0);
      walkedLast = num(hunt.walked, 0);
      if (hunt.aborted) {
        yield ctx.emit("有僵尸，撤", "warn");
        return ctx.done(hunt.text);
      }
      // 桥没接管：这既不是「附近没楼」也不是「门窗不通」，如实说身体动不了。
      if (hunt.bridgeOut) {
        yield ctx.emit("桥没接管，身体动不了", "warn");
        return ctx.done(hunt.text || lostText(lost, ctx.raw()));
      }
      if (!hunt.used && hunt.inside !== true) {
        huntVerdicts = (hunt && hunt.verdicts) || {};
        huntFailed = true;
        break;
      }
      buildings += 1;
      carried = num(((ctx.raw() || {}).state || {}).inventoryWeight, carried);
      if (hunt.used) {
        const byWindow = kindOf(hunt.used) === "window";
        yield ctx.emit(byWindow ? "翻窗进屋，开始翻柜子" : "从门进屋，开始翻柜子", "act");
      } else {
        yield ctx.emit("已经在屋里，直接翻柜子", "act");
      }
    } else {
      // 本来就在屋里：这也算进了第 buildings + 1 栋楼。
      buildings += 1;
      if (buildings === 1) yield ctx.emit("已经在屋里，直接翻柜子", "act");
    }

    const loot = yield* lootPhase(ctx, {
      abortOnThreat: abortOnThreat,
      lootRadius: lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      maxTakes: maxTakes,
      taken: taken,
      takes: takes,
      badBoxes: badBoxes,
      lost: lost
    });

    taken += loot.taken;
    carried = loot.carried;
    roundsTotal += loot.rounds;
    emptyBoxes += num(loot.stats && loot.stats.empty, 0);
    seen += num(loot.stats && loot.stats.seen, 0);
    unfit += num(loot.stats && loot.stats.unfit, 0);

    if (loot.aborted) {
      yield ctx.emit("有僵尸，撤", "warn");
      return ctx.done(threatText(loot.threat, taken, takes));
    }

    // 桥没接管：这一栋既不是空的，也不该在这里编故事，直接如实收工。
    if (loot.bridgeOut) {
      yield ctx.emit("桥没接管，身体动不了", "warn");
      return ctx.done(lostText(lost, ctx.raw()));
    }

    // 这栋楼一件没拿到、又不是因为背不动、也没有被「意图被拒」搅过：才记成「空楼」。
    if (loot.taken === 0 && loot.full !== true && num(loot.lostHere, 0) === 0) emptyBuildings += 1;

    // 拿够了 / 背不动了 / 进屋次数到顶：到此为止。
    if (taken >= maxTakes) break;
    if (carried >= maxWeight - 1e-6) break;
    if (buildings >= maxBuildings) break;

    // 屋里已经翻空 —— 先离屋，再决定要不要接着找下一栋。这一步不许跳过。
    if (!insideOf(ctx.raw() || {})) {
      legsLast = 0;
      walkedLast = 0;
      continue;
    }
    const exit = yield* leaveBuilding(ctx, { radius: Math.max(maxDist, EXIT_RADIUS), lost: lost });
    if (!exit.ok) {
      // 桥没接管时「出不去」是假的：身体根本没动过，别诬告这栋楼。
      if (exit.how === "bridge") {
        yield ctx.emit("桥没接管，身体动不了", "warn");
        return ctx.done(lostText(lost, ctx.raw()));
      }
      const here = posOf(ctx.raw() || {});
      const detail = takenText(takes);
      const got = detail !== "" ? "，拿走 " + taken + " 件（" + detail + "）" : "";
      const lostNote = lost.count > 0 ? "，意图丢失 " + lost.count + " 次" : "";
      return ctx.done(
        "搜了 " + buildings + " 栋楼（" + emptyBuildings + " 栋是空的）" + got + lostNote +
          "，被堵在屋里出不去，人在 (" + Math.round(here.x) + ", " + Math.round(here.y) + ")"
      );
    }
    yield ctx.emit("出屋了，接着找下一栋", "act");
    legsLast = 0;
    walkedLast = 0;
  }

  const detail = takenText(takes);
  const took = detail !== "" ? "拿走 " + taken + " 件（" + detail + "）" : "没拿到东西";

  // 第一次找楼就没进成屋：如实报走了几段、卡在哪一种入口上。
  if (huntFailed && buildings === 0) {
    const why = failureText(huntVerdicts);
    const where = legsLast > 0
      ? "走了 " + legsLast + " 段（约 " + Math.round(walkedLast) + " 格）"
      : "附近 " + Math.round(maxDist) + " 格内";
    const lostNote = lost.count > 0 ? "（意图丢失 " + lost.count + " 次）" : "";
    return ctx.done(where + "没能进屋" + (why !== "" ? "：" + why : "，没扫到能进的门窗") + lostNote);
  }

  const searched = buildings > 0
    ? "搜了 " + buildings + " 栋楼（其中 " + emptyBuildings + " 栋是空的）"
    : "一栋楼都没进";
  const parts = [searched];
  if (roundsTotal > 0) parts.push("翻了 " + roundsTotal + " 轮");
  parts.push(took);
  if (emptyBoxes > 0) parts.push(emptyBoxes + " 个柜子是空的");
  if (seen > 0 && unfit >= seen) parts.push("看到 " + seen + " 件但都装不下");
  if (armed(ctx.raw() || {})) parts.push("手上有家伙");
  if (legsLast > 0) {
    const span = walkedLast > 0 ? "（约 " + Math.round(walkedLast) + " 格）" : "";
    parts.push(
      huntFailed
        ? "最后走了 " + legsLast + " 段" + span + "没能再进下一栋"
        : "最后走了 " + legsLast + " 段" + span + "找下一栋"
    );
  }
  if (huntFailed) {
    const why = failureText(huntVerdicts);
    if (why !== "") parts.push(why);
  }
  // 意图丢失的次数一律如实写出来，一次都不许藏 —— 这是「桥没接管」的体温计。
  if (lost.count > 0) parts.push("意图丢失 " + lost.count + " 次");
  if (taken >= maxTakes) parts.push("拿够了");
  else if (carried >= maxWeight - 1e-6) parts.push("背不动了");
  else if (buildings >= maxBuildings) parts.push("进屋次数到顶");
  parts.push("负重 " + carried.toFixed(1) + "/" + maxWeight);

  return ctx.done(parts.join("，"));
}
