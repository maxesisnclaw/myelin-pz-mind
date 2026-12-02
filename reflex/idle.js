/**
 * Nothing to do. 这个反射的职责是「待着不动」：不搬东西、不开门、更不关门。
 * 它主动做的事只有四类：一口吃喝、一趟搜刮、一觉、受伤之前先把布备好，
 * 以及本版新增的第五类：手空着的时候，出门找一把能打的家伙。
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
 * ── 本版：find_weapon 终于有了调用方（此前是一件没人派的孤儿技能）──────
 * 现状：skills/find_weapon.js 早就写好、也提交了，可全仓没有任何一个槽位会派它
 *   （idle 只派 eat_drink / fridge_grab / scavenge_run / sleep_bed / make_bandage）。
 *   于是摘要里长期挂着「无可用武器」，而「楼里真没有」和「从来没去找过」是两件不同的事。
 * → 本文件新增第四块主动行为 weaponStep()，与 scroungeStep 同构（同一套闸门、同一个
 *   冷却推进函数、同样把容器扫描放在最后）。放行条件全部满足才派 find_weapon({})：
 *     ① 没有意图、手上没有活（hasIntent / busyDoing，**和补给同一把闸门**，绝不顶掉 guard）；
 *     ② 过了 step 开头那条 6 格威胁闸门（函数内部不再重复判威胁）；
 *     ③ bridgeReady(raw) —— armed === true 且 paused !== true。桥没接管一律静音，
 *        而且这一条排在最前：现场就是 armed=false / paused=true / humanGuard=true，
 *        派出去的每个意图都只会回 intent_lost，一帧一个把 recentActions 刷满；
 *     ④ 手里**没有**能打的家伙：用 lib/weapon.usableForCombat 判 raw.state.equippedWeapon。
 *        已经有一把能打的东西在手上，这一块整块静音 —— 绝不去换手里的家伙（换装不是这里的事）；
 *     ⑤ 快照容器里**已确认**至少一件能打的近战武器：worthWalk 那四条闸门（12 格 / 同层 /
 *        itemCount > 0 / 非床）原样复用，再逐件用 lib/weapon.usableForCombat 判；
 *        items 为空而 itemCount > 0 的容器（清单还没下放）**不算确认** —— 宁可漏，也不白跑。
 *        一个确认的都没有就返回 null，一条意图都不派；
 *     ⑥ 60 秒冷却，键名 idleWeaponAt（**不复用** supplyEatAt / supplySleepAt /
 *        supplyScavengeAt / dressingPrepAt，免得找武器把「等会儿再吃一口」或一趟搜刮顶掉）；
 *        等待逻辑仍然是 readyToSend / recallAt / rememberAt 这一套，supplyTrace 里补同名键。
 *   两条额外的让路（都只是「更紧要的事先做」，不是新判据）：
 *     · 有需要处理的伤口 → 归 guard（包扎 / 找敷料），空手带伤出门跑腿是错的；
 *     · 疲劳已过 FATIGUE_TRIGGER → 先补给 / 休息（supplyStep 自己会处理），也不出门。
 *   位置：排在 prepStep 之后、isHurt 的「让路」之前 —— 三块主动行为（补给 / 备布 / 找武器）
 *   连排，找武器排最后，因为它代价最大（要走很多格、要翻具体容器），
 *   只在前面两件都没事可做时才出门；同时它仍在 guard / tactics / motion 之后求值，
 *   一丝一毫都不抢 guard 的活。
 *   性能：容器扫描排在全部闸门之后，正常帧（手里有武器 / 桥没接管 / 冷却未到）
 *   连一个容器都不碰，开销为零。
 *   现场验收（本版第一条线）：equippedWeapon 为空、四周 5 个容器里是杂志、漫画、胶卷、
 *   录像带、七件吃喝、空冷冻柜、缝纫图纸、针、两件衬衫、线 —— 一件武器都没有，
 *   所以这一块必须完全不发声、一条意图都不派。
 *
 * ── 本版修的账：供给判据只许有一个口径（在 lib/value.js）────────────
 * 现场病因（第 34 代的同一颗雷，最后一条漏网的线）：guard 的 supplyOf、eat_drink 的
 *   第三份判据、perception 的 readGear 都已经改成问 lib.value 了，只剩本文件的
 *   stockOf 还自己在判，而且是第三套口径：
 *     · drinkableOf 只查 fluid.poisonous === true，**不认 tainted** ——
 *       一瓶脏水（tainted）照样被算成「有水」，于是 supplyStep 认为 wantDrink 为真、
 *       派 eat_drink 出去，技能上桌一清点发现真正能喝的 0 件：白跑一趟，
 *       还把「等会儿再喝一口」的窗口顶掉；最坏的结果是把脏水当水喝下去。
 *     · fillingOf 用「dangerousUncooked === true && cooked !== true」这种自造口径，
 *       与 lib.isSafeFood（dangerousUncooked 一律不安全，**与 cooked 无关**）不一致，
 *       同一件生在冰箱里的培根，两处结论可以不一样。
 *     · 本文件里还并存着两套：搜刮两段的 edibleOrDrinkable / safeFoodItem / drinkItemOf
 *       走 lib.value，供给这一段自己判 —— 于是会出现「搜刮认为能吃、供给认为不能吃」，
 *       同一个背包、同一帧、两个相反的结论。
 * → 现在只有一条路，且两个调用方共用同一对底层函数：
 *     · 能不能吃 = safeFoodItem → lib.value.isEdibleFood（生食 / 腐烂 / 烧焦 /
 *       有毒 / 污染一律不算，equipped === true 的东西仍然排除）；
 *     · 能不能喝 = drinkItemOf → lib.value.isDrinkItem，再额外挡一遍 lib.value.isToxicFluid
 *       （毒液既看 poisonous 也看 tainted；equipped === true 仍然排除）；
 *     · lib 里取不到函数时才走**同口径**的本地兜底（localEdibleFoodOf / localDrinkItemOf /
 *       localToxicFluidOf）—— 兜底少一条，就等于把同一颗雷又埋回去；
 *     · 压饿在「能吃」之上多要一条 food.hungerChange < 0：skills/eat_drink 只吃这一类，
 *       缺这一条就又会出现「本文件说有饭、技能说没有」。这不是第二套口径，
 *       是同一条安全口径上叠的一层「真能顶饿」。
 *   stockOf 的语义与调用方式**一个字都没改**：仍按 wantFood / wantDrink 只查需要的那一半，
 *   仍是有界单遍、命中就提前 break，正常帧（数值没过线）连一次遍历都不做。
 *
 * ── 本版（第 19 代）：桥闸门从「只有搜刮」扩到整个文件 ──────────────
 * 现场体检（就是这一版要修的那一帧）：control 里 armed=false、paused=true、
 *   humanGuard=true、frame=0、intent=null、humanTakeovers=0、events 只有一条 installed。
 *   也就是说这一整段时间身体根本不归我。可 idle 的四块主动行为里**只有搜刮**带着桥闸门：
 *     · scroungeStep 从第 18 代起就把 bridgeReady 摆在第一行；
 *     · 而 supplyStep 的「一、吃 / 喝」与「二、睡觉」两段，只要 !hasIntent && !busyDoing 就下发；
 *     · prepStep 的备布也一样（weaponStep 本版早就带着这道闸门）。
 *   于是桥没接管时仍然每 5 秒派一次 eat_drink、每 20 秒（绝望兜底 60 秒）派一次 sleep_bed、
 *   每 60 秒派一次 make_bandage —— 每一个都注定回 intent_lost：
 *   recentActions 被刷满，还会把 guard 正在跑的活一遍遍顶掉。
 * 病因与第 18 代搜刮那条**完全同源**：桥没接管时下发的意图只会变成 intent_lost，
 *   一次都不可能成功，只会白刷记录、白顶真活。区别只在于上一版只给搜刮装了这道闸门，
 *   吃喝 / 睡觉 / 备布三块漏在了外面 —— 同一个病因，四处不同的出口。
 * → 本版把 bridgeReady 提到 supplyStep 与 prepStep 的**最前面**各判一次（assemble 顺序如下）：
 *     ①  闸门排在最外层，早于死亡 / 睡眠判据，更早于任何背包 / 容器扫描
 *        （stockOf / bedNearby / dressedStock / lootNearby / supplyBoxNearby 一个都不碰）；
 *        桥没接管时这两个函数一次遍历都不做、一条意图都不派，每帧开销为零；
 *     ②  语义**只收紧不下放**：桥接管着的时候，这两个函数往下的每一行与上一版逐字一致；
 *     ③  触发阈值（HUNGER_TRIGGER / THIRST_TRIGGER / FATIGUE_TRIGGER / DESPERATE_FATIGUE /
 *        PREP_HEALTH_MIN / PREP_MIN）、冷却键与冷却时长（SUPPLY_RETRY_MS / SLEEP_RETRY_MS /
 *        DESPERATE_SLEEP_RETRY_MS / DRESSING_PREP_MS）、搜刮的两段式结构、
 *        门的账本与两条红线，本版一样都不动；
 *     ④  scroungeStep 内部原有的那一次 bridgeReady **保留**（幂等，不是重复逻辑），理由两条：
 *          a. 它是这道闸门的出处 —— 第 18 代就是这个函数先挨的雷，注释与判据留在一起，
 *             以后谁再往外搬闸门，都有现成的参照，不必从历史里重挖；
 *          b. 它是唯一一个可能「不经过补给线」被单独走到的分支（它挂在「包里一口都没有」
 *             这条窄路上，将来也可能被别的槽位直接调用），保留它自己的闸门，
 *             无论从哪条路进来，桥没接管时都还是一个搜刮意图都不发。
 *   判定函数仍然只有 bridgeReady 一份（armed === true && paused !== true，缺字段按未接管），
 *   本版没有新写第二套口径。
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

/* ── 搜刮（第 18 代死因 + 上一版两段式）────────────────────────── */

/**
 * 快照里多远以内的容器才值得为它跑一趟（格）。
 * 12 格是「走一趟还能回来」的尺度；再远就是另一次出门，不该由待机反射决定。
 * 两段共用同一个半径 —— 一段只是在这道闸门之上再要求「确认里面有能吃能喝」。
 * 本版找武器那一段用的也是同一个半径（worthWalk 是唯一的闸门实现）。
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

/* ── 找武器（本版新增）──────────────────────────────────────────── */

/**
 * 找武器的重试间隔：一趟要走好几格、还要翻具体的容器，60 秒一次足够。
 * 键名单独一个（idleWeaponAt），**刻意不复用** supplyEatAt / supplySleepAt /
 * supplyScavengeAt / dressingPrepAt —— 共用一个键会让找武器把「等会儿再吃一口」
 * 或一趟搜刮的窗口顶掉，也会让一次搜刮把找武器静音一分钟。
 */
const WEAPON_RETRY_MS = 60000;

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
 * 桥现在接管着身体吗（第 18 代，本版扩到整个文件）。
 * 只有 control.armed === true 且 control.paused !== true 才算接管：
 * 这种局面下派出去的每一个意图都只会回 intent_lost，一帧一个，
 * 把 recentActions 刷满、把 guard 的真活顶掉。
 * armed 缺失 / 不是 true 一律按「没接管」处理（严格口径，宁可静音）。
 *
 * 本版起它是**整个文件**唯一的桥闸门，四个主动行为各自在函数最前面判一次：
 *   · supplyStep（吃喝 / 搜刮 / 睡觉）—— 本版提到第一行；
 *   · prepStep（备布）              —— 本版提到第一行；
 *   · scroungeStep（搜刮两段）      —— 第 18 代就在这里，保留（幂等，见函数内注释）；
 *   · weaponStep（找武器）          —— 本来就有。
 * 判定口径只有这一份，任何地方都不许新写第二套。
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
 * supplyScavengeAt 是搜刮自己的键（近段与远段**共用**这一个，见 scroungeStep），
 * 绝不和吃喝 / 睡觉共用 —— 共用会让搜刮把「等 5 秒再吃一口」的窗口顶掉，
 * 也会让一次搜刮把睡觉静音 60 秒。
 * idleWeaponAt 是本版找武器自己的键，四个老键一个都不借：找武器与补给、备布各算各的账。
 */
const supplyTrace = {
  supplyEatAt: null,
  supplySleepAt: null,
  supplyScavengeAt: null,
  dressingPrepAt: null,
  idleWeaponAt: null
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

/* ── 吃喝判据：唯一口径在 lib/value.js（本版）────────────────────── */

/**
 * lib.value 的唯一入口：食物 / 饮料 / 毒液的判据都在那边。
 * 加载顺序会踩空（lib/*.js 按文件名序加载），所以每次调用时取，不在模块顶层抓。
 */
function valueLib() {
  const shared = lib.value;
  return shared && typeof shared === "object" ? shared : null;
}

/**
 * 毒液的本地兜底判据。**语义必须与 lib/value.isToxicFluid 一模一样**：
 * poisonous 与 tainted 都要看 —— 兜底少一条，就等于把同一颗雷又埋回去
 * （本版修的就是「只认 poisonous、把脏水算成有水」这条债）。
 * 只在 lib 里取不到函数时才会被走到。
 */
function localToxicFluidOf(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/**
 * 能吃的本地兜底：与 lib/value.isEdibleFood（= isFoodItem + isSafeFood）同口径 ——
 * 必须有 food 字段；生食（dangerousUncooked）、腐烂、烧焦、有毒、污染一律不算。
 * 注意 dangerousUncooked 这一档**与 cooked 无关**：lib 就是这么判的，
 * 兜底不许自己发明「生但煮熟了就算安全」这第三种口径。
 */
function localEdibleFoodOf(item) {
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked === true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/** 能喝的本地兜底：与 lib/value.isDrinkItem 同口径 —— 没 food 字段、有量、且不是毒液。 */
function localDrinkItemOf(item) {
  if (!item) return false;
  if (item.food) return false; // 有 food 字段的走「能不能吃」，别两头都判
  const fluid = item.fluid;
  if (!fluid) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  return !localToxicFluidOf(item);
}

/**
 * 这件东西现在能不能吃。唯一口径是 lib/value.isEdibleFood；
 * lib 里取不到函数时才用**同口径**的本地兜底（localEdibleFoodOf）。
 * equipped 的判断留给调用方（搜刮两段自己先挡一遍，见 edibleOrDrinkable）。
 */
function safeFoodItem(item) {
  if (!item) return false;
  const value = valueLib();
  if (value && typeof value.isEdibleFood === "function") return value.isEdibleFood(item) === true;
  return localEdibleFoodOf(item);
}

/**
 * 这件东西现在能不能喝。唯一口径是 lib/value.isDrinkItem；
 * 取到之后再额外挡一遍 isToxicFluid —— isDrinkItem 本来就排掉了毒液，
 * 这里只是把口径写死在脸上，免得以后有人改了 isDrinkItem 而这条闸门悄悄放宽。
 * lib 里取不到函数时用同口径的本地兜底（localDrinkItemOf，含 tainted）。
 */
function drinkItemOf(item) {
  if (!item) return false;
  const value = valueLib();
  if (!value || typeof value.isDrinkItem !== "function") return localDrinkItemOf(item);
  if (value.isDrinkItem(item) !== true) return false;
  if (typeof value.isToxicFluid === "function" && value.isToxicFluid(item) === true) return false;
  return true;
}

/**
 * 这瓶东西现在能不能喝：口径就在 drinkItemOf（lib.value），本函数只剩「不喝手上的」。
 * 以前这里自己判 fluid.poisonous / amount > 0 —— 于是 tainted 的脏水被算成「有水」，
 * supplyStep 派 eat_drink 出去，技能上桌才发现能喝的 0 件。见文件头那一条。
 */
function drinkableOf(item) {
  if (!item || item.equipped === true) return false;
  return drinkItemOf(item);
}

/**
 * 这件东西是不是真的能压饿。
 * 「能不能吃」问 lib.value.isEdibleFood（生食 / 腐烂 / 烧焦 / 有毒 / 污染一律不算），
 * 再叠一条 food.hungerChange < 0：skills/eat_drink 只吃这一类
 * （热量 ≠ 能填饱，豌豆罐头 280 卡但 hungerChange = 0 照样不吃）。
 * 缺这一条，本文件就会说「有饭」而技能说「没有」，白跑一趟。
 */
function fillingOf(item) {
  if (!item || item.equipped === true) return false;
  if (!safeFoodItem(item)) return false;
  const delta = Number((item.food || {}).hungerChange);
  return Number.isFinite(delta) && delta < 0;
}

/**
 * 背包里到底有没有能吃喝的东西。没有就一件都不派——空转不是努力。
 * wantEat / wantDrink 只查需要的那一半：背包为空时一秒就返回，不白扫。
 * 第 18 代的搜刮分支判「包里确实没有」用的就是这一份结论，绝不另写一套判据。
 *
 * 判据本身不在这个函数里：能不能吃问 fillingOf（lib.isEdibleFood + hungerChange < 0），
 * 能不能喝问 drinkableOf（lib.isDrinkItem + 非毒液）。
 * 有界单遍 + 命中即 break：正常帧（数值没过线）根本不会调到这里。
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

/* ── 搜刮的两段（第 18 代 + 上一版两段式）────────────────────────── */

/**
 * 一件能吃或者能喝的东西（搜刮两段用的那一份）。
 * 判据**全部借上面那一对底层函数**：safeFoodItem（lib.isEdibleFood）与
 * drinkItemOf（lib.isDrinkItem + isToxicFluid），与供给那一段、skills/fridge_grab、
 * lib/value 是同一份口径，这里绝不另写一套。
 * 有 food 字段的走「能不能吃」，没有的走「能不能喝」—— 两条互斥，正是 lib.value 的分工。
 * 刻意**不**在这里要求 hungerChange < 0：那是「这一口顶不顶饿」，归 fillingOf；
 * 搜刮要回答的是「值不值得为它起身」，两件事，用的还是同一条安全口径。
 */
function edibleOrDrinkable(item) {
  if (!item || item.equipped === true) return false;
  const value = valueLib();
  const isFood = value && typeof value.isFoodItem === "function"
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
 * 三个调用方（lootNearby / supplyBoxNearby / weaponBoxNearby）共用这一份闸门，
 * 各自只是在这之上再多要一条自己的确认条件。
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
 * 快照里有没有一个**已经确认**装着能吃能喝东西的近处容器（一段的闸门）。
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
 * 搜刮补给（第 18 代），两段式。返回 { action, reason } 或 null。
 *
 * 一句话：**包里一口都没有的时候，先去最近那个确认有吃喝的柜子把它搬空，
 * 够不着 / 没有这样的柜子，才升级成扫整栋楼。**
 * 现场是站在 livingroom、4 格外一台满冰箱（五件安全吃喝、1.7 公斤装得下），
 * 而背包食 0 水 0 —— 第 7 代的「没有就一件都不派」堵住了乱派，却没堵住反面：
 * 包里的东西吃完以后，整仓再没有任何槽位会去搜刮，于是守着冰箱饿死。
 *
 * 为什么先近后远（上一版的核心）：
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
  // 第一行这道桥闸门是第 18 代就在的（这条病因的出处）。本版把同一道闸门
  // 提到了 supplyStep / prepStep 的最外层，所以走到这里时它通常已经判过一次；
  // **保留不动**，因为它是幂等的，而且这是一份「无论谁调进来都静音」的自保：
  //   ① 它和这条病因的历史注释住在一起，以后谁再往外搬闸门，有现成的参照；
  //   ② 它是唯一可能不经过补给线被单独走到的分支（挂在「包里一口都没有」这条窄路上），
  //      保留之后从任何入口进来，桥没接管时都还是一个搜刮意图都不发。
  // 代价是一次字段读，零开销；删掉它反而会让这道闸门只存在于调用方那里。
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

  // 二段：没有确认过的近处容器 → 才回到那条扫楼长链。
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
  // ── 桥闸门（本版：提到最外层，排在最前、排在任何背包 / 容器扫描之前）──────
  // 病因与第 18 代搜刮那条完全同源：桥没接管时下发的意图只会变成 intent_lost。
  // 现场体检：armed=false / paused=true / humanGuard=true / frame=0 / intent=null /
  //   events 只有一条 installed —— 这一整段时间身体不归我。可上一版这里没有这道闸门，
  //   于是「一、吃/喝」每 5 秒派一次 eat_drink、「二、睡觉」每 20 秒（绝望兜底 60 秒）
  //   派一次 sleep_bed，每一次都注定 intent_lost：recentActions 被刷满，
  //   还会把 guard 正在跑的活顶掉。
  // 排在 stockOf / bedNearby / scroungeStep 之前：桥没接管时这一个函数一次遍历都不做，
  // 每帧开销为零。语义只收紧不下放 —— 桥接管着的时候，下面每一行与上一版逐字一致。
  if (!bridgeReady(raw)) return null;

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

    // 一·补、搜刮（第 18 代，两段式）：包里的东西对「这次过线的那一半」一口都没有时，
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
 *   · 桥接管着身体（本版提到最前，见函数内注释）；
 *   · 没有意图、手上没有活（绝不顶掉 guard）；
 *   · 血量 > PREP_HEALTH_MIN —— 只在血还满着的时候做，这才叫「提前」；
 *   · 当前没有任何需要处理的伤口 —— 有伤就归 guard，它更清楚先包哪一处；
 *   · 身上零敷料（认得抹布的那种「零」）；
 *   · 60 秒冷却。
 */
function prepStep(view, raw, mem) {
  // ── 桥闸门（本版：提到最外层，排在任何背包扫描之前）──────────────────
  // 与 supplyStep 那次判据是同一条、同一个病因：桥没接管时下发的意图只会变成 intent_lost。
  // 上一版这里只要求 !hasIntent && !busyDoing，于是 armed=false / paused=true 的现场
  // 每 60 秒照样派一次 make_bandage，注定 intent_lost，白刷 recentActions 并顶掉 guard 的活。
  // 放在 dressedStock 之前：桥没接管时连背包都不数一遍，开销为零。
  // 语义只收紧不下放 —— 桥接管着的时候，下面每一行与上一版逐字一致。
  if (!bridgeReady(raw)) return null;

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

/* ── 找武器（本版：find_weapon 的调用方）────────────────────────── */

/**
 * lib.weapon 的唯一入口（加载顺序会踩空，所以每次调用时取，不在模块顶层抓）。
 */
function weaponLib() {
  const shared = lib.weapon;
  return shared && typeof shared === "object" ? shared : null;
}

/**
 * 这件东西现在能不能拿来打。口径**唯一来自 lib/weapon.usableForCombat**：
 * 枪、磨到两成以下的废铁、伤害不够的木棍、没有伤害数据的杂物，全都不算。
 *
 * 取不到 usableForCombat 时按同一份口径自己算一遍（statsOf + COMBAT_RULE），
 * 阈值绝不在本文件里另写一遍 —— weapon.js 的文件头记过这笔账：
 * 开罐器 0.1 伤害，一处说「有武器」、另一处说「空手」，人站在原地被咬。
 * 连 statsOf 都取不到时返回 false：宁可漏掉一件武器，也不凭猜判「能打」。
 */
function combatUsable(item) {
  if (!item || typeof item !== "object") return false;
  const weapon = weaponLib();
  if (!weapon) return false;

  if (typeof weapon.usableForCombat === "function") {
    return weapon.usableForCombat(item) === true;
  }

  // 兜底：usableForCombat 缺席时，用 statsOf + COMBAT_RULE 自己拼同一份判据。
  if (typeof weapon.statsOf !== "function") return false;
  const stats = weapon.statsOf(item);
  if (!stats) return false;
  if (stats.ranged === true) return false;
  if (stats.isWeapon !== true) return false;

  const rule = (weapon.COMBAT_RULE && typeof weapon.COMBAT_RULE === "object") ? weapon.COMBAT_RULE : {};
  const minDamage = Number.isFinite(Number(rule.minDamage)) ? Number(rule.minDamage) : 0.9;
  const minRatio = Number.isFinite(Number(rule.minConditionRatio)) ? Number(rule.minConditionRatio) : 0.2;

  if (typeof weapon.conditionRatio === "function") {
    if (weapon.conditionRatio(item) < minRatio) return false;
  } else if (Number(stats.conditionMax) > 0) {
    if (Number(stats.condition) / Number(stats.conditionMax) < minRatio) return false;
  } else if (stats.hasCondition === true && !(Number(stats.condition) > 0)) {
    return false;
  }

  const power = typeof weapon.killPowerOf === "function"
    ? Number(weapon.killPowerOf(item))
    : Number(stats.minDamage);
  return Number.isFinite(power) && power >= minDamage;
}

/**
 * 手里（state.equippedWeapon）是不是已经有一把能打的东西（④）。
 * 有 → 返回躲；没有 / 空手 / 拿着一根木棍 → null。
 * 这是「绝不去换手里的家伙」那条红线的唯一判据：只要手上能打，这一块整块静音。
 */
function heldCombatWeapon(raw) {
  const equipped = ((raw || {}).state || {}).equippedWeapon;
  if (!equipped || typeof equipped !== "object") return null;
  return combatUsable(equipped) ? equipped : null;
}

/**
 * 快照容器里有没有一个**已经确认**装着能打的近战武器（⑤）。
 *
 * 闸门顺序：
 *   一、worthWalk —— 12 格 / 同层 / itemCount > 0 / 非床，和 lootNearby、supplyBoxNearby
 *       用的是同一份实现，绝不在这里放宽；
 *   二、items 必须真的下放过（items.length > 0）。items 为空而 itemCount > 0
 *       就是「清单还没下放」，**不算确认** —— 派这一趟是为了「确认了才为它起身」，
 *       宁可漏掉一个没展开的柜子，也不去白走一趟；
 *   三、逐件用 combatUsable 判：至少一件能打的近战武器才算命中。
 *
 * 命中就返回那个容器（给调用方一个真值），一件都没有就返回 null。
 * 现场那 5 个容器（两架杂志漫画胶卷录像带、一台七件吃喝的冰箱、一个空冷冻柜、
 * 一架缝纫图纸针线衬衫）在这里全部落空 —— 所以本版在当前视野下一条意图都不派。
 */
function weaponBoxNearby(raw) {
  const floor = floorOf(raw);
  for (const box of lib.asList(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    if (!worthWalk(box, floor)) continue;
    const items = lib.asList(box.items);
    if (items.length === 0) continue; // 清单没下放 = 未确认，不算
    let confirmed = false;
    for (const item of items) {
      if (!item) continue;
      if (!combatUsable(item)) continue;
      confirmed = true;
      break;
    }
    if (!confirmed) continue;
    return box;
  }
  return null;
}

/**
 * 派 skills/find_weapon。**参数用 {}**：搜索半径、搬哪一件、装不下怎么办
 * 全部由技能自己判（它自己也在 12 格里扫、自己用 lib/loot 的负重硬线），
 * 反射这一层绝不放宽任何一条安全线，也绝不替技能挑武器。
 */
function findWeaponAction() {
  return {
    name: "run_skill",
    params: { skill: "find_weapon", params: {} }
  };
}

/**
 * 找武器（本版）：给 skills/find_weapon.js 一个「该出手时才出手」的调用方。
 *
 * 一句话：**手空着、附近真的有一把能打的家伙、而且眼下没有更紧要的事（不饿不累不伤、
 * 桥接管着身体、刚出门不超过一分钟）时，才出门把它搬回来；其余时间一声不吭。**
 * 这条技能此前是一件没人派的孤儿技能，摘要里长期挂着「无可用武器」，
 * 于是「楼里真没有」和「从来没去找过」永远分不清。
 *
 * 闸门顺序（全部满足才派，一条不满足就让位；顺序是按「最便宜的先判」排的，
 * 因为四条都是 AND，先后不改变结论，只影响每帧开销）：
 *   ① hasIntent / busyDoing —— 和补给同一把闸门，绝不顶掉 guard 正在跑的活；
 *   ② 死亡 / 睡着 —— 身体闸门，和 supplyStep / prepStep 一个口径；
 *   ③ bridgeReady —— armed === true 且 paused !== true；桥没接管时一个意图都不发
 *      （现场常态就是 armed=false / paused=true / humanGuard=true，派出去只会 intent_lost）；
 *   ④ 手里已经有一把能打的（heldCombatWeapon）→ 整块静音，绝不去换手里的家伙；
 *   ⑤ 疲劳已过 FATIGUE_TRIGGER → 先补给 / 休息，不出门跑腿；
 *   ⑥ 60 秒冷却（idleWeaponAt）—— 冷却没到时连一个容器都不碰；
 *   ⑦ 有需要处理的伤口 → 归 guard（包扎 / 找敷料），本反射不插嘴；
 *   ⑧ weaponBoxNearby —— 容器扫描排在最末，正常帧根本走不到这里。
 * 最后才 rememberAt 上锁、派 find_weapon({})。
 *
 * 威胁不在这里判：step 开头的 6 格闸门已经保证调用到这里时身边是干净的（②那条）。
 */
function weaponStep(view, raw, mem) {
  if (hasIntent(raw) || busyDoing(raw)) return null;

  const identity = identityOf(view);
  if (identity.dead === true || identity.asleep === true) return null;

  // 桥没接管：一个意图都不发（排在最前的实质闸门，现场就是卡在这一条）。
  if (!bridgeReady(raw)) return null;

  // 手里已经有一把能打的东西：整块静音，绝不去换手里的家伙。
  if (heldCombatWeapon(raw) !== null) return null;

  // 累到补给线就先让给休息 / 补给，空手又累还出门跑腿是三重的错。
  const vitals = vitalsOf(view);
  const fatigue = Number(vitals.fatigue);
  if (Number.isFinite(fatigue) && fatigue > FATIGUE_TRIGGER) return null;

  const now = clockOf(raw);
  // 冷却没到：连一个容器都不扫，每帧开销为零。
  if (!readyToSend(mem, "idleWeaponAt", now, WEAPON_RETRY_MS)) return null;

  // 有伤要处理：这件事整体归 guard，本反射不插嘴（空手带伤出门找武器是错的）。
  if (anyWoundNeedingCare(view)) return null;

  // 容器扫描排在所有闸门之后：一个已确认有能打武器的容器都没有就一件都不派。
  const box = weaponBoxNearby(raw);
  if (box === null) return null;

  rememberAt(mem, "idleWeaponAt", now);
  return { action: findWeaponAction(), reason: "idle_find_weapon" };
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
  // 本版起它自己的第一行就是桥闸门：桥没接管时这一整块（吃喝 / 搜刮 / 睡觉）静音。
  const supply = supplyStep(view, raw, mem);
  if (supply) return supply;

  // 备布（第 17 代）：血还满、身上没伤、包里零敷料时，先把布备够。
  // 排在补给之后 —— 所有条件都在函数内部，一条不满足就返回 null，
  // 于是有伤的那一帧一定落到下面的 isHurt 分支，不会和 guard 抢活。
  // 本版起它自己的第一行也是桥闸门：桥没接管时一件意图都不发、背包都不数。
  const prep = prepStep(view, raw, mem);
  if (prep) return prep;

  // 找武器（本版）：前三块主动行为连排，它排最后 —— 代价最大（要走好几格、要翻具体容器），
  // 只在补给与备布都无事可做时出门。所有闸门（含威胁之外的身体闸门与「附近真有一把能打的」）
  // 都在函数内部，正常帧一次容器扫描都不做。
  const weapon = weaponStep(view, raw, mem);
  if (weapon) return weapon;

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
  WEAPON_RETRY_MS: WEAPON_RETRY_MS,
  DOOR_MEMORY_MS: DOOR_MEMORY_MS,
  DOOR_BLOCK_ZOMBIE: DOOR_BLOCK_ZOMBIE
};
