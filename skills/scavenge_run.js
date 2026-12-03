/**
 * skills/scavenge_run.js —— 空手开局的第一条完整链路：找楼 → 找门 → 进屋 → 翻柜子 → 楼里走遍 → 出屋 → 再找楼。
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
 *   4) 屋里把 lootRadius 内的容器逐个打开，按 背包 > 近战武器 > 食物 > 饮料 > 绷带/纱布/可撕衣物 拿，
 *      调味的 0 卡边角料排最末（见「这一版修的账」）；空容器直接记下跳过，
 *      装不下就换下一件，一直拿到接近负重上限或没有目标；
 *   5) 手里空着就把捡到的近战武器顺手握上（空着手把整栋楼搜完等于白搜）；
 *      手里已经有家伙时，只有 lib.weapon.meleeScore 严格更高的候选才换，
 *      否则原样留在包里，并打一行浮字说清「手里 X 更强，不换 Y」；
 *      背包另走一路：穿上（wear_item），身上已背着包时只在严格更大的情况下才换（见下）；
 *   6) 眼前这一片翻空了，**不立刻收工也不立刻报空楼**：在楼里按门 / 窗路标一个一个点走过去，
 *      每到一个新区域重新读快照再翻（见下节）；真的走满预算点还没东西，才认「这栋楼是空的」；
 *   7) 这栋楼走遍了就**出屋**，然后接着找下一栋（最多 maxBuildings 栋，见下节）。
 *
 * ══ 这一版修的账：0 卡调味品和第 26 条碎布条，各占掉一次搬运和一份负重 ══
 * 现场铁证：一趟 scavenge_run(maxBuildings:3) 报「拿走 8 件（武器 3、食物 5）」。
 * 回读背包，食物是沙丁鱼罐头、爆米花、樱桃、胡椒粉、盐 ——
 * 后三件合计 125 卡，其中盐和胡椒粉是 **0 卡**，而真正的腊肠（330 卡）压根没地方放。
 * 同一趟里背包还躺着 25 条碎布条（2.5 公斤，占负重上限 12 的 21%），
 * 是「手撕窗帘布」和「技能每格一轮都往包里塞」两条路叠出来的。
 *
 * 两处根因是同一个形状：**判档只问「这是哪一类」，不问「我是不是已经够了」**。
 *   · 食物档只要有 food 字段且能吃就算食物 —— 0 卡的盐、胡椒粉、醋、香料全都算，
 *     于是它们和 330 卡的腊肠平分 maxTakes 的配额；
 *   · 布料走的是 medical 档，而 medical 档的判据是「能包扎」，不问身上有几条，
 *     于是同一箱碎布条翻几轮就搬几轮。
 *
 * 现在的规矩（两笔账各一个可读常数，判据都写在 wantsSkip 一处）：
 *   ① 食物档只在 calories > FOOD_CALORIE_FLOOR（= 0）时才算食物；
 *      calories <= 0 的调味品单独归「调味品」档（GRADE_RANK 垫底），
 *      身上一件正经食物都没有时才拿，否则当场跳过 —— 既不占 maxTakes，也不占负重；
 *   ② 碎布条（canBandage 的布条，不含正经绷带 / 纱布）：
 *      身上已经有 CARRIED_CLOTH_CAP（= 6）条，就不再从容器里拿；
 *      一条都没有时 0 < 6，照拿 —— 那正是最缺布的时候。
 *
 * 两处判据都放在**用它的时候**（collectTargets 的逐件循环），不放进 gradeOf：
 * gradeOf 的结果是按「容器 + 名字」记忆的，一旦把「身上有几条布」写进去，
 * 记忆里就会冻住一个过时的答案（第一件进包之后，剩下的碎布条还会被当成「缺布」）。
 * 现场读数（身上有几条布条、有没有正经食物）每轮由 carriedSuppliesOf 现算一次，
 * 有 INVENTORY_SCAN_CAP 的硬上界，不进逐件循环。
 *
 * 武器档没有跟着改，而且按设计本来就该这样：
 * 现场三件武器（煎锅 0.4 / 黄油刀 0.25 / 钢笔 0.1）都不如手里的厨房刀（0.465），
 * 但「捡回来」和「换手」是两件事 —— 捡是照捡的（备用、能卖、能当工具），
 * 只是不许把更好的换下来（那条判据早就钉在 swapWeaponIfBetter 里）。
 *
 * ══ 上一版修的账：把「快照半径」当成「这栋楼有多少东西」══════════════
 * 现场铁证：在学校附属的平房里 run 一趟，翻了 3 件就收工，还报「1 栋楼是空的」；
 * 紧接着 sweep_area 走了 16 个点也一无所获，可真正的主楼在 20 格外
 * —— 那里躺着大书包和食堂的食物。
 *
 * 根因不是「翻柜子」写错了，而是**「这栋楼有没有东西」这个判断本身没有依据**：
 * lootPhase 只看 containers 快照里 lootRadius（默认 6 格）以内的本子，
 * 而 containers 快照的半径本来就只有几格、也**不带房间名**。
 * 站在一间厢房里，客厅、食堂、走廊一个都看不见 ——
 * 于是「这一片没柜子」被当成了「这栋楼是空的」，收工和报告全建在这个误判上。
 *
 * 现在的规矩（判据只有一条：**快照半径不能当作建筑内容量的依据**）：
 *
 *   一、lootPhase 判「翻空了」仍然只看眼前，但那只说明「**这一片**翻空了」，
 *       不再直接变成「这栋楼是空的」—— 它把控制权交回来，由调用方决定要不要往里走。
 *
 *   二、新增楼内逐点探索 explorePhase：一件都没搬成时**不立刻离屋**，
 *       而是在楼里按路标一个点一个点走过去，每到一个新区域让下一轮重新读快照再翻：
 *         · 路标优先用门（lib/doors.doorWays）：**门就是房间的边界**，
 *           走到每一扇「还能过」的门跟前，就等于走到了它两侧房间的门口，
 *           再读一次快照就有新视野（同一份 entryVerdict 判词，一个字都没绕开）；
 *           被钉死 / 锁着又没对得上钥匙的门**不去够它**，只记成「这个方向看过了」；
 *         · 一扇新门都没有时，才朝屋里最开阔的方向走一段（仍是 walkLeg，落地才重新判）；
 *         · 一栋楼最多走 exploreLegs 个点（默认 4，硬上界 8），每个点占一个回合，
 *           所以「一栋楼有多少房间」不会变成单个 resume 的工作量。
 *
 *   三、「这栋楼是空的」这句话从此有了门槛：**真的在楼里走满了预算点、
 *       或者走到再没有一扇新门可去，而且一件都没拿到**，才记一栋空楼。
 *       一处都没能往里走、或者没走满预算就收工的，单独记成「只翻了个角」，绝不冒充空楼。
 *       「拿到 0 件」也不再等于空楼 —— 装不下（full）、意图被拒（lostHere）照样各归各的。
 *
 *   四、报告里「翻了几个柜子」改成**实际翻过的容器数**（拿到过东西的 + 亲眼看到是空的），
 *       不再拿「估计出来的空柜子数」当战绩 —— 那个数以前还会把没进屋的算法也算进来。
 *
 *   五、顺手补掉一个同一性质的老坑：lootPhase 里的扫描索引是「一栋楼一份」，
 *       以前**楼梯上下换了楼层也不换表**。used 涨满之后，新楼层的容器一本都登不进来，
 *       于是上层永远是「空的」。现在按楼层（zone）判，换了楼层就换一份新索引
 *       （档位记忆表照样共用，判过的货不用重判）。
 *
 * ══ 更早那一版修的账：五个档位里没有「背包」，最硬的瓶颈从来没进过候选池 ══
 * 现场铁证：一趟跑完报「搜了 2 栋楼、看过 185 件、拿了 8 件（武器 3、食物 3、饮料 2）」，
 * 背包一件都没拿 —— gradeOf 的判定链里没有任何一条命中「category=Container 且 item.bag 存在」，
 * 背包在判档那一步就是 null，候选池里压根没出现过它。
 * 而负重上限只有 12（空手开局）、6.18 就已经过半：没有背包是眼下最大的瓶颈，
 * 可它连被跳过的资格都没有 —— 它从来没被看见。
 *
 * 两头都要交代，缺一头就会翻车：
 *   · 背包是**穿在身上的容器**，不是手里的家伙 —— 所以它单独一档，
 *     穿上只许 wear_item，`equip_weapon` 那条分支一个字都不许沾（手要留给武器）；
 *   · 但「category=Container 且有 bag 字段」不等于背包：钥匙圈也是
 *     category=Container + bag{capacity:1, weightReduction:85} ——
 *     减重 85% 比所有背包都好看，可它只是挂腰带上的小袋
 *     （grab_bag 那一趟就是被它撞出 not_equippable 的）。
 *     所以判据按**容量**，不按字段 —— 唯一一份在 lib.loot.isBackpack：
 *     容量读不到不算、<= 2 是挂件、< 5 是小挎包（与 grab_bag 的 minCapacity 同一条线）、
 *     canBeEquipped 明确 false 不算。
 *
 * 次序：GRADE_RANK 新增 bag 档，排在 weapon 之上（5 > 4）。
 * 理由不是「背包更值钱」，而是它换的是**负重上限本身**：
 * 一个背包能把后面所有东西都装回来，一把更趁手的刀不能。
 *
 * 捡到之后（swapBagIfBetter，与 swapWeaponIfBetter 并列）：
 *   · 身上没背着包 → 立刻 wear_item 穿上，回读验收，并把 maxWeight 变没变如实说出来
 *     （没变就明说「负重上限没变」，绝不编）；
 *   · 已经背着一只 → 只有判「严格更强」才换；打平、更小、或者读不到背上那只的容量
 *     （不知道就别猜）一律留着原来那只，并打一行浮字说清是谁更大。
 * 「谁更大」比的是**容量**，而且比的是背包栏里那件（它带着 bag.capacity）——
 * state.backBag 的形态不保证，只用来判「有没有背 / 叫什么」。
 * 两条分支「换不换」的四结局是同一份规则（lib.weapon.compareUpgrade）；
 * 武器那条的判据一个字都没改，仍是「meleeScore 严格更高才换」。
 *
 * 顺带修掉的一个小坑：这一趟已经拿过的货色不再拿第二次。
 * 背包穿上之后就变成 equipped，若同一趟里又被挑出来一次，
 * 会白走一趟、还会对一件穿在身上的东西再发一次搬运。
 * 记住「这一趟拿过的 fullType / 名字」即可 —— 键的粒度和 lib.loot.candKeyOf 同一个。
 *
 * 还有一个连带的好处：背包把 maxWeight 抬起来之后，run 每一轮都回读一次上限，
 * 同一趟里新腾出来的负重立刻能用（预算跟着重算），不必等下一趟。
 *
 * ══ 更早那一版修的账：用「更差的武器」把好武器换下来 ══════════════
 * 现场铁证：人手里握着擀面杖（maxDamage 0.5 / minDamage 0.2 / maxRange 1.1，
 * 平均伤害 0.5），技能却把架子上「开罐器 (老式)」（maxDamage 0.4 / minDamage 0.3，
 * 平均约 0.4）当成武器握上了 —— 一换，能打的换成了打不疼的。
 *
 * 根因只有一行：`if (pick.grade === "weapon" && !armed(after))`。
 * gradeOf 只问「这件东西有没有武器数据」，从来不问「比手里那件强不强」；
 * 而 armed() 走的是 lib.weapon.usableForCombat，门槛是 minDamage ≥ 0.9，
 * 擀面杖（0.2）根本过不了 —— 于是「没武装」永远成立，
 * 每捡到一件能算武器的破烂都要重新握一次，握着的东西于是越换越烂。
 *
 * 现在的规矩（equipNow 之前必须先过这一关）：
 *   · 两侧分数都只由 **lib.weapon.meleeScore 同一个函数**给出：容器里的物品把伤害放在
 *     item.weapon 子对象里，state.equippedWeapon 是扁平字段，lib.weapon.statsOf 两种形状都认，
 *     所以同一行调用对「候选」和「手头那件」都成立；本文件不抄任何伤害公式；
 *   · 候选分数**严格高于**手头那件才切（差值在 1e-6 以内当相等，不折腾）；
 *   · 手头根本没武器（equippedWeapon 为空）时照常握 —— 空手开局那一把必须先握上；
 *   · 打平或更低就跳过，并打一行浮字说明「手里 X 更强（a 比 b），不换 Y」，两侧分数一起报出来。
 *
 * ── 紧随其后补的第二个坑：两侧的尺子不是一把 ─────────────────────
 * 上面改完立刻回读现场：state.equippedWeapon 是扁平形态，
 * **只有 maxDamage: 0.5、根本没有 minDamage 字段**（快照没带全），
 * 而容器里的候选带着完整的 weapon{maxDamage: 0.4, minDamage: 0.3}。
 * 这时 meleeScore 对两边算的就是两把不同的尺子：手头 (0.5 + 0) / 2 = 0.25，
 * 候选 (0.4 + 0.3) / 2 = 0.35 —— 比较结果反而是「开罐器更强」，降级照样复发。
 * 所以比分数之前先对齐口径：用「这一侧到底有没有 minDamage 这个数」判一次
 * （判据在 lib.weapon.hasMinDamage，只判字段在不在，不碰任何伤害公式），一有一没有就不比 ——
 * 宁可留着手里那件，也不凭缺失的数据换手，并打一行浮字说明原因。
 * 捡还是照旧捡（开罐器当工具、当备用都是正经东西），只是**不许再往上换**。
 *
 * ══ 更早那一版修的账：第二条热路径 —— 每一回合从头重建整张扫描表 ══════
 * 现场：同一世代里上一版刚把 pickBest 改成 scanBest 增量协程 + grade memo，
 * 结果在 kitchen（14 个容器）里又被 '#next: execution exceeded 5 ms' 打断。说明
 * 「逐件打分」确实被切成几段了，但 5ms 预算仍然被另一段吃光。审完全部循环之后，
 * 真正超预算的不是 gradeOf，而是下面这一整串「读起来像个下标、其实是整屋重算」的地方：
 *
 *   ① lootPhase 每回合都从 raw 重建 `boxes` 数组：
 *      `lib.asList(raw.containers.containers)` —— 14 个容器 × 每个容器 items 数组，
 *      一次 map 就要遍历整屋的东西，**一回合两次**（拿完一件之后不 return，直接进下一回合）。
 *      容器越多，这一次重建就越贵，而它跟「拿了几件」毫无关系。
 *   ② scanBest 每回合都从 index 0 重扫到第一个可行容器为止：扫表没有游标，
 *      第 8 回合照样先走一遍前 7 个已经拉黑 / 空掉的容器。
 *   ③ scanBest 每个回合都要把「每个容器的 items」重新取一遍再逐件判档，
 *      grade memo 只省了 gradeOf，**没有省「遍历 + 判空 + weightOf」这些每次都要做的活**。
 *   ④ 关键的一笔：pickEntries → entryVerdict → keyMatches → keysOf → featuresOf。
 *      每扇 locked 的门都是几次标签正则 + 对每把钥匙重新拆词。
 *      现场的厨房有 4 扇门，进屋/离屋两条路各调一次 pickEntries，
 *      huntEntrance 每段路又调一次 —— 一个 resume 里能撞上好几遍，一次就是好几百微秒。
 *   ⑤ deadDirsOf / pickScoutDir 每段路都遍历 sectors 再排序（8 条，有界但重复）。
 *   ⑥ mergeRejected 每个 rejected 都调 lib.asList，每次都是新数组。
 *
 * 所以那一版不是「把常数调小」，而是**把上面这几段从热路径里彻底搬走**：
 *
 *   一、**扫描表住在内存里，不再每回合重建**。`newLootIndex()` 一次性分配
 *       INDEX_BOX_CAP 个槽位、每个槽位 INDEX_ITEM_CAP 格，全部是定长数组 ——
 *       索引的分配量只跟「一开始有几个容器」有关，**跟回合数、跟屋里摆了多少东西无关**。
 *       之后每回合只是 memcpy 式地刷新字段，不再 map、不再过滤、不再重建。
 *   二、**每个容器带游标**（rec.missed / rec.reachRound / rec.candKey）：
 *       翻到底的容器不再参与后续回合（memo 记住「这箱没货」，
 *       而不是每回合把它重新验一遍空），第二回合开始真的只看新的箱子。
 *   三、**判档结果按「容器 + 名字」记忆**：同一箱里同一件货不再重跑正则；
 *       同名容器共享一个记忆（厨房 14 个罐头架其实是同一种货），
 *       见 lib/loot.js 的 fillBoxKey / candKeyOf / sharedCands。
 *   四、**每回合最多只交回 TARGETS_PER_RESUME 个候选**，够挑最佳就行：
 *       一回合的「遍历 + 判档」有硬上界，不再随容器总数线性增长。
 *   五、**桥那边的大数组一律不许进逐件循环**：keyMatches / qualityOf 都在 lib 里
 *       按 IdSet 存成 Set，桥怎么膨胀，一次判定都还是常数级。
 *   六、**收尾的复习改成协程**：resyncLoot（同步扫描表与快照）和 takeTargets（挑这一轮的目标）
 *       都是按容器数跑的，所以它们自己也每 SCAN_BOXES_PER_RESUME 个容器让出一次。
 *
 * 单次 resume 的工作量硬上界（逐项，这就是「怎么证明它不会再被打断」）：
 *   · resyncLoot 修表：≤ INDEX_BOX_CAP 个容器 + 每个容器 ≤ INDEX_ITEM_CAP 次登记，
 *     每 SCAN_BOXES_PER_RESUME 个容器让出一次 → 每个 resume ≤ 8 个容器；
 *   · takeTargets / collectTargets 挑目标：≤ INDEX_BOX_CAP 个容器 × INDEX_ITEM_CAP 件，
 *     每 SCAN_ITEMS_PER_RESUME 件让出一次，且凑够 TARGETS_PER_RESUME 个候选就提前结束；
 *   · threatOf：≤ ZOMBIE_CAP 只僵尸，仅供本技能用（lib.threats.scan 是不带上限、自带 ttl 的另一份）；
 *   · deadDirsOf / pickScoutDir：sectors 只有 8 条，排序 8 条，且每 DIRS_PER_RESUME 条让出一次；
 *   · huntEntrance / explorePhase / leaveBuilding / lootPhase 的 while：每个都带回合硬上限
 *     （attempt ≤ MAX_LEGS_CAP、exploreLegs ≤ EXPLORE_LEGS_CAP、pass < EXIT_PASSES、
 *      rounds ≤ MAX_LOOT_ROUNDS、一栋楼的 pass < MAX_PHASE_ROUNDS），
 *     而且循环体里每一步都 yield 过（ctx.call / waitUntil / emit），所以 B 类无界危险也没了；
 *   · waysOf：读一帧 doors 快照（≤ DOOR_WAY_CAP 条），一次熵几十微秒；
 *   · visibleBoxesOf：读一帧 containers 快照（≤ INDEX_BOX_CAP 条），一次几微秒；
 *   · carriedSuppliesOf：读一帧背包（≤ INVENTORY_SCAN_CAP 件），**每轮一次**，不进逐件循环；
 *   · mergeRejected：读进来的一律 isArray 判断，**不再复制成新数组**，每条只记一笔。
 * 判据一个都没改：拿什么、什么算饮料、门窗能不能过，全跟上一版逐字一致。
 *
 * ── 更早那一版修的账：一次 next() 里干了太多活 ─────────────────
 * 现场：人在出生屋 laundry（第 0 层，10 个容器、负重 8.91/12），
 * 跑 scavenge_run(maxBuildings:2, maxLegs:4, lootRadius:6, maxTakes:10, maxWeightRatio:0.85)，
 * 没多久就被 '#next: execution exceeded 5 ms' 打断 —— 技能被自己的重活干掉了。
 * 根因：**pickBest 是「一口气算完整间屋子」的写法**（每个回合都把全部容器 × 全部物品扫一遍，
 * 每件都重跑 gradeOf 的几组正则，整个双重循环里一次 yield 都没有）。
 * 现在的规矩：扫描是协程、判过的东西不重判、扫描与参数都有硬上界。
 *
 * ── 另一条同类账：循环里的「continue」也要算工作量 ────────────────
 * leaveBuilding 的窗 / 门候选表里，判词不过的分支是 mergeVerdict + continue，中间没有 yield。
 * 它是有界的（EXIT_CANDIDATES / EXIT_DOOR_LIMIT / EXIT_PASSES 三道闸），
 * 所以留着不动 —— 但**任何新增的「逐候选重算」都必须像 collectTargets 一样先算清上界**，
 * 没上界的循环一律不许写进这个文件。
 *
 * ── 更早那一版修的账：进出两段用了两把尺子 ─────────────────────
 * 判据早就搬到 lib/doors.js（全仓唯一一份）：锁着又没对得上钥匙的门直接跳过、
 * 能翻的窗优先于锁门、失败要分清是哪一种。
 * 可**只有「进屋」那一段搬了过去**，出屋那一段还留着自己写的 exitWindows / exitDoors。
 * 现在的规矩（一次都不许绕开）：
 *   · 挑门窗只有一个入口：lib/doors.pickEntries（收尾用 lib/doors.failureText 翻译）；
 *   · 走到跟前再核一次 lib/doors.entryVerdict —— 走动这几帧里门可能刚被关上、刚被钉死；
 *   · **判 locked 的门一步都不走、一条 unlock 都不发**；unlock 只在判词是 key
 *     （身上真有钥匙、且对得上这扇门）时才允许发一次；
 *   · 窗一律 climb_window(objectKey)，门一律 door_toggle；
 *   · 出不去时的收尾原样带上是哪一种：门锁着没钥匙 3 扇 / 门窗全被钉死 1 处。
 *
 * ── 上一版修的账：把「意图被拒」当成「容器是空的」 ───────────────
 * 现场铁证：冰箱 obj:2156,6089,0:2:0 距离 4 格、explored = true、7 件货，
 * lootRadius 传 7，技能却报「搜了 1 栋楼（1 栋是空的），被堵在屋里出不去」。
 * 同一时刻 control.armed = false、paused = true、intent = null，连续两次 nav_approach 回 intent_lost。
 * 根因：**所有 syscall 失败被压成了同一件事**（走不到冰箱 → 写进 badBoxes 永久跳过 → 判成空楼）。
 * 现在的规矩：意图被拒单独计数，**不进 badBoxes、不算空楼、不算门窗不通、不算走不动**，
 * 累计 LOST_LIMIT 次就收工，收尾直说「身体动不了」，并把「意图丢失 N 次」如实写出来。
 *
 * ── 这一版修的账：armed = false 被当成「桥没接管」，白烧一整趟 ──────
 * lib/bridge.js 的文件头记过这笔账：现场 armed = false、intent = null、paused = false，
 * 而 transfer_item 回 ok:true，四件食物**真的**进了背包。
 * 现在本文件对「桥到底还接不接指令」一个字都不自己抄，全部走 lib.bridge 的唯一出口
 * （bridgeDown / isBridgeRefusal / refusalText / armedHint）。armed = false 只打一行提示。
 *
 * ── 这一版修的账：能喝的牛奶被判成危险食物 ────────────────────
 * gradeOf 原来「energyOf > 0 就直接按 isSafeFood 定生死」，而牛奶 / 巧克力奶没有
 * food 字段，isSafeFood 恒为 false，于是一瓶能喝的奶永远拿不到。
 * 现在：有 food 字段才按食物判，纯液体（fluid.amount > 0 且非毒液）直接判饮料。
 *
 * ── 这一版修的账：在已经搜空的屋子里原地收工 ────────────────────
 * 根因是 loot 循环一遇到 pick === null 就 break 到收尾 ——「在屋内」和「继续侦察」被压成同一件事。
 * 现在的规矩：楼里走遍（explorePhase）→ 离屋（leaveBuilding）→ 确认 isOutside →
 * 再找楼（huntEntrance），总进屋次数封顶 maxBuildings；失败兜底如实 ctx.done，
 * 不许死循环，也不许假装搜完了。
 *
 * ── 为什么要「走一段再回读」────────────────────────────────────
 * doors 快照半径只有 5 格，站在空地上就等于瞎的。所以每段走 8~10 格、
 * 方向按 sectors 挑、每段结束回读 doors，连续几段都扫不到才放弃。
 * 楼里也一样：容器快照只有几格，所以要按门（房间边界）一个点一个点走过去，落地再读。
 *
 * ── 两条硬规矩 ───────────────────────────────────────────────
 * 一、**每一步都回读快照**：raw 每秒刷 4 次，容器会空、门会关、僵尸会动。
 *    循环里没有任何「拿开局那一帧记下来的坐标」。
 * 二、**有僵尸就撤**：只要有一只 targetsPlayer 或 meleeReachable，立刻中止并返回「有僵尸，撤」。
 *
 * ── 导航护栏必须显式关掉 ──────────────────────────────────────
 * 桥自己的 navGuard 在 2.8 格内有站着僵尸时**根本不允许起步**，
 * 所以所有移动意图都带 threatGuard:false / bleedGuard:false，
 * 「什么时候该停」的裁决权留给本技能的 threatOf。
 *
 * ── 搬运回读 ─────────────────────────────────────────────────
 * transfer_item 只是「意图被接受」，要几帧才落地。等 CONFIRM_ROUNDS，还没落地就再催一次同一笔，
 * 再等 RETRY_ROUNDS；等也等了、催也催了还不在背包里，才算一次 miss，连续 MISS_LIMIT 次才收手。
 *
 * ── 毒药不算饮料 ─────────────────────────────────────────────
 * 有毒 / 被污染的液体一律不判成饮料，也不是食物（lib/value.js 的 energyOf 已经不给毒液算热量），
 * 只有「消毒酒精」这类名字对上医疗词的才按医疗搬。
 */

export const SKILL_META = {
  name: "scavenge_run",
  description:
    "Find a building, get inside, empty the containers around you by priority: wearable backpack > " +
    "melee weapon > food > drink > bandage / gauze / tearable clothing — then, instead of calling the " +
    "building empty when only the few tiles of the container snapshot are clear, walk the building room by " +
    "room and loot again at every new spot. The container snapshot has a radius of a handful of tiles and " +
    "carries no room names, so a single frame can never answer 'does this building have anything': the " +
    "room boundaries come from doors and windows instead (lib/doors.doorWays), and each exploration point " +
    "is the next passable door / window in the building, or a short walk towards the open side when no new " +
    "door is in view. One point per pass, at most exploreLegs points per building (hard cap 8), so the " +
    "number of rooms never becomes the work of a single resume. Barricaded doors and doors that are locked " +
    "without a matching carried key are never walked to and never unlocked. A building is only reported " +
    "empty after the walk budget has actually been spent inside it (or after there is no new door left to " +
    "walk to) with nothing picked up; a building that could not be walked through, or where the budget was " +
    "not spent, is reported separately as 'only one corner looked at' and never masquerades as empty. " +
    "The final report counts the containers actually flipped through (ones something was taken from plus " +
    "ones seen truly empty), not an estimate of empty furniture. " +
    "After the building has been walked through it leaves — climbs the nearest usable window, or steps out " +
    "through a door and verifies isOutside — and goes to find the next building, capped by maxBuildings. " +
    "A backpack outranks every weapon because it raises the carry limit itself: something counts as " +
    "a backpack only through lib.loot.isBackpack, which judges by bag capacity, so a key ring shackle " +
    "(capacity 1, weightReduction 85) or a capacity-4 pouch never qualifies. A backpack is a container " +
    "worn on the body, never a held weapon: it is put on with wear_item (equip_weapon is only ever used " +
    "for weapons), confirmed by re-reading the equipped flag or state.backBag, and the line says whether " +
    "state.maxWeight actually moved. When a bag is already worn the new one is worn only if the shared " +
    "rule (lib.weapon.compareUpgrade) says it is strictly better, compared on the capacity of the bag " +
    "actually worn (read from the equipped inventory item, which carries bag.capacity); equal, smaller " +
    "or unreadable ones stay in the pack with one line saying which is bigger. Every door or window, on " +
    "the way in and on the way out, is chosen by lib/doors (pickEntries / entryVerdict): windows are " +
    "climbed with climb_window, doors are opened with door_toggle, and the final report spells out " +
    "whether the way was blocked by 'locked without a key' or by 'everything boarded up'. When the 5-tile " +
    "door snapshot has no usable entry, it scouts first: walk 8-10 tiles in the most open direction, " +
    "re-read the doors after every leg, and only give up after maxLegs legs. Whether the bridge still " +
    "takes orders is decided only by lib/bridge. Container scanning is incremental in every stage: the " +
    "loot index lives in memory (size-fixed, allocated once per phase, never rebuilt per round), and it is " +
    "re-allocated when the floor changes (stairs) so a lower floor's containers never block the upper one, " +
    "each container keeps its own cursor so a floor that has been emptied is not re-walked, grading is " +
    "memoised by container + item name, and the resync / target collection loops yield every few " +
    "containers, so a single resume stays far below the 5 ms sandbox budget no matter how much furniture " +
    "stands around. Two things are no longer picked up just because they fit a category: food only counts " +
    "as food when it actually carries calories (food.calories > FOOD_CALORIE_FLOOR), so zero-calorie " +
    "condiments such as salt, pepper, vinegar or spices get their own lowest rank and are only taken when " +
    "no caloric edible is carried at all — they never spend a pick-up out of maxTakes nor any carrying " +
    "weight; and cloth strips that can bandage (RippedSheets) stop being taken once CARRIED_CLOTH_CAP of " +
    "them are already carried, while proper bandages and gauze are never capped, and a strip is always " +
    "taken when none is carried yet. Both judgements live where they are used (wantsSkip inside the " +
    "per-item loop, fed by one carriedSuppliesOf reading per round) and never inside the memoised grading, " +
    "because 'how many strips do I carry' is not a property of the item and would freeze a stale answer. " +
    "A melee weapon found in a container is only equipped when " +
    "lib.weapon.meleeScore(candidate) is strictly greater than meleeScore(state.equippedWeapon) — with " +
    "nothing in hand it is gripped as usual, otherwise the weaker find stays in the pack and one line " +
    "spells out which one in hand is stronger, so a can opener never replaces a rolling pin. Both sides " +
    "must also expose the same damage fields before the two scores are compared at all: the flat " +
    "equippedWeapon snapshot sometimes omits minDamage, and comparing a candidate that has it against a " +
    "held weapon that does not would flip the comparison around, so a half-specified pair is left " +
    "untouched instead of guessed. maxLegs / maxBuildings / maxTakes / lootRadius / exploreLegs are all " +
    "clamped to hard caps. Aborts at once if any zombie targets the player or is within melee reach. " +
    "Poisonous or tainted fluids (bleach, hair dye) are never taken as drink, while milk (fluid only, " +
    "no food field) is a proper drink.",
  params: {
    maxDist: "how far to accept a door or window, in tiles (default 14). The door snapshot itself only reaches 5 tiles, so scouting is what really expands the view.",
    maxLegs: "how many 8-10 tile scouting legs to walk per hunt when nothing usable is nearby before giving up (default 5, hard cap 12)",
    maxBuildings: "hard cap on how many buildings may be entered in one run (default 3, hard cap 6), so the enter → empty → leave → scout loop cannot circle forever",
    exploreLegs: "how many places to walk to inside one building before calling it empty (default 4, hard cap 8): each point is the next passable door / window in the building, or a short walk towards the open side when no new door is in view",
    lootRadius: "only take from containers within this many tiles inside (default 6, floor 4, hard cap 12)",
    maxTakes: "stop after this many pick-ups across the whole run (default 8, hard cap 60); zero-calorie condiments and surplus cloth strips never spend one of these",
    maxWeightRatio: "stop looting at this fraction of carrying capacity (default 0.85)",
    abortOnThreat: "abort as soon as a zombie targets the player or is in melee reach (default true)"
  }
};

/** 容器超过这个距离就先去 nav_approach，别隔着半间屋子伸手。 */
const REACH = 1.6;
/** 进屋后等「状态真的翻成室内」最多几个回合。 */
const ENTER_ROUNDS = 8;
/** 回读确认搬运 / 穿戴落地最多等几个回合（每回合只让出一个 emit，不碰身体）。 */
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
/**
 * 换武器 / 换背包时的分数容差：两侧分数差在这个范围内就当相等，不折腾。
 * 浮点数比较必须留这一格，否则「同一个分数」会被算成「略高」而白白换一次手。
 * （lib.weapon.compareUpgrade 内部用的是同一个 1e-6，这里只给加载顺序没就位时的兜底用。）
 */
const SCORE_EPS = 1e-6;

/* ── 这一版新增：两处「已经够了就别占配额」的现场读数 ────────────── */

/**
 * 食物档的热量门槛：**calories > 0 才算一份正经食物**。
 *
 * 现场这笔账：一趟报「拿走 8 件（武器 3、食物 5）」，回读背包发现食物里有盐和胡椒粉 ——
 * 两件都是 0 卡，却和有 330 卡的腊肠平分 maxTakes 的配额，还实打实占了 0.05 / 0.1 公斤。
 * 门槛就钉在「有没有热量」这条线上（0 卡 = 调味品，不是饭）。
 * 将来若要抬门槛（比如 25 卡以下都当垃圾），只改这一行 —— 判据不许散到别处。
 */
const FOOD_CALORIE_FLOOR = 0;

/**
 * 身上最多背几条「能包扎的布条」（碎布条）就不再从容器里拿新的。
 *
 * 现场这笔账：背包里同时躺着 25 条碎布条（2.5 公斤，占负重上限 12 的 21%），
 * 是「手撕窗帘布」和「技能每格一轮都往包里塞」两条路叠出来的。
 * 6 条是「够包两轮伤口还留富余」的量；正经绷带 / 纱布不设这个上限（那是敷料，不是布条）。
 * 身上一条都没有时 0 < 6，照拿 —— 那正是最缺布的时候。
 */
const CARRIED_CLOTH_CAP = 6;

/**
 * 数一遍背包用的硬上界：背包再满，这一轮也不许把「数布条」变成热路径
 * （carriedSuppliesOf 每轮只调一次，且只看前这么多件）。
 */
const INVENTORY_SCAN_CAP = 96;

/* ── 楼内逐点探索：一栋楼走几个点、每点怎么算到了 ────────────────── */

/**
 * 一栋楼里默认走几个探索点。
 * 4 个点的量级：学校那种一间正房 + 两三个偏屋，够把每间都踏一脚；
 * 而每个点只占一个回合，不会把「这栋楼有多大」变成单个 resume 的工作量。
 */
const DEFAULT_EXPLORE_LEGS = 4;
/** 探索点数的硬上界：谁传个 99 进来，楼里也只走 8 个点。 */
const EXPLORE_LEGS_CAP = 8;
/** 一次最多看几扇门当路标（doors 快照本来只有几十条，这只是防御性上界）。 */
const EXPLORE_WAY_CAP = 16;
/** 走到门跟前等身体落位最多几个回合。 */
const MOVE_ROUNDS = 10;
/** 离门多近算「到了」（格）。 */
const DOOR_ARRIVE = 2;
/**
 * 门口的「这块区域已经在看眼里了」阈值（格）。
 * 门就在脚边的时候走过去什么新东西也看不到（approach 停在门这一侧），
 * 所以近于这个距离的门不算「一个新区域」，不去白占一个探索点。
 */
const ZONE_SEEN_NEAR = 3;
/** 楼内探索连续这么多处走不动，就认「这栋楼走遍了」。 */
const EXPLORE_STALL_LIMIT = 2;

/* ── 增量账本：一次 resume 里最多干多少活（全部是硬上界）───────────── */

/**
 * 一次 resume 里最多给几件东西打分，到这个数就让出一次 emit。
 * 5ms 的预算装得下的量级：一件东西的 gradeOf 是好几次小正则匹配，6 件是几十微秒。
 * **这是热身值，不是主要防线** —— 真正的防线是下面那张常驻扫描表和每容器游标。
 */
const SCAN_ITEMS_PER_RESUME = 6;
/** 一次 resume 里最多修几本容器的账（同步扫描表与快照）。 */
const SCAN_BOXES_PER_RESUME = 8;
/** 扫描表的固定容量：容器再多，也只登记前这么多本（多出来的不搜，但也不会拖慢谁）。 */
const INDEX_BOX_CAP = 192;
/** 每本容器最多登记多少件货（避免一次性把箱子 items 全部抄进来）。 */
const INDEX_ITEM_CAP = 48;
/** 一回合最多交回几个候选：够挑出「最佳」就行，剩下的下一回合再看。 */
const TARGETS_PER_RESUME = 8;
/**
 * 一本容器连续这么多轮都挑不出能拿的东西，就记成「翻到底了」不再参与后续回合。
 * 上一版没有这个游标：每回合都要把整屋重新验一遍空，屋子越大越慢。
 */
const INDEX_MISS_CAP = 1;
/** grade 记忆表最多存多少条，超过就整表清空重来（硬上界，别让记忆表自己长成负担）。 */
const GRADE_MEMO_CAP = 300;
/** 参数硬上界：谁传个超大数进来，都不许把循环拖成无底洞。 */
const MAX_LEGS_CAP = 12;
const MAX_BUILDINGS_CAP = 6;
const MAX_TAKES_CAP = 60;
const MAX_LOOT_RADIUS_CAP = 12;
/** 一栋楼里翻柜子的回合上限（硬上界，和解法里的 maxTakes 一起夹）。 */
const MAX_LOOT_ROUNDS = 140;
/** 一个地点最多换几轮「同步扫描表」：防止快照一直变导致拿不到答案。 */
const MAX_INDEX_ROUNDS = 200;
/**
 * 一栋楼最多进几次「翻柜子 / 走一个探索点」。
 * 探索点也走这个回合，所以从 24 抬到 40：拿满 8 件 + 走满 8 个点也装得下。
 */
const MAX_PHASE_ROUNDS = 40;
/** 本技能自己看僵尸的上限（lib.threats.scan 是不带上限、自带 ttl 的另一份，别混）。 */
const ZOMBIE_CAP = 24;
/** sectors 只有 8 条方位，但仍然给一条防御性硬上界。 */
const SECTOR_CAP = 8;
/** 一次 resume 里最多处理几条方位（排序本身也只有 8 条）。 */
const DIRS_PER_RESUME = 4;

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
/** 离屋时一次挑几个候选（翻窗优先，所以窗被挤掉就白等了，给宽一点）。 */
const EXIT_CANDIDATES = 8;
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
 * 意图被拒累计到这个次数就认「桥真的不接指令」，收工并如实报出去。
 * 判据是 lib.bridge.isBridgeRefusal —— armed = false 不算，所以这里只统计「桥亲口说的」那几次。
 */
const LOST_LIMIT = 3;

/** armed = false 时唯一的那行提示：说清它只是提示，然后照常干活。 */
const ARMED_ONLY_HINT = "armed=false 只作提示，一次性操作照样会被接受，先照常搜";

/**
 * 拿东西的次序：背包 > 武器 > 食物 > 饮料 > 医疗 > 调味品（数字越大越先拿）。
 * 背包排第一不是因为它「更贵」，而是它换的是负重上限本身：
 * 一个背包能把后面所有东西都装回来，一把更趁手的刀不能。
 * 调味品垫底（0 卡、只有味道）：它不是饭，只在身上一份带热量的食物都没有时才拿。
 * 判「什么才算背包」的唯一出口是 lib.loot.isBackpack（按容量，不按有没有 bag 字段）。
 */
const GRADE_RANK = { bag: 5, weapon: 4, food: 3, water: 2, medical: 1, condiment: 0 };
const GRADE_LABEL = {
  bag: "背包",
  weapon: "武器",
  food: "食物",
  water: "饮料",
  medical: "医疗",
  condiment: "调味品"
};
const GRADE_ORDER = ["bag", "weapon", "food", "water", "medical", "condiment"];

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

/**
 * 正经敷料（绷带 / 纱布 / 敷布）：这类东西**永远不设条数上限** ——
 * 它们的止血能力比碎布条强，多带两条不亏。判据只用来把「布条」和「敷料」分开。
 */
const DRESSING_WORDS = /bandage|gauze|dressing|绷带|纱布|敷料/i;

function num(value, fallback) {
  const number = Number(value);
  if (Number.isFinite(number)) return number;
  return Number.isFinite(Number(fallback)) ? Number(fallback) : 0;
}

/** 只认「真的读到了数字」的情况；读不到就是「不知道」，绝不悄悄当成 0。 */
function finiteOf(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 人到今天为止唯一合格的一份「别复制数组」的列表取值。 */
function rowsOf(value) {
  return Array.isArray(value) ? value : [];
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

/** 一个格子作为「这个区域已经看过了」的键。 */
function zoneKeyOf(x, y) {
  return Math.round(num(x, 0)) + "," + Math.round(num(y, 0));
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

/**
 * 门窗判据（lib/doors.js）的唯一入口。
 * 优先命名空间 lib.doors，取不到就退回扁平的 lib 本身 ——
 * 导出都在同一个 lib 对象上，两条路给的是同一套函数，技能里不许再各抄一份判据。
 */
function doorsOf() {
  const shared = lib.doors;
  if (shared && typeof shared === "object" && typeof shared.pickEntries === "function") return shared;
  return lib;
}

/**
 * 桥判据（lib/bridge.js）的唯一入口。
 * 「桥到底还接不接指令」只此一份：armed = false 不算硬停，只认 paused 与 intent_lost。
 */
function bridgeOf() {
  const shared = lib.bridge;
  return shared && typeof shared === "object" ? shared : null;
}

function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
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

/**
 * 这一扇门 / 窗值不值得走过去试 —— 判据只在 lib/doors.entryVerdict 这一处。
 * ok:false 的 reason 就是收尾要说的那种失败（barricade / locked / unreachable / blocked / far / other）。
 */
function verdictOf(raw, row, options) {
  const shared = doorsOf();
  if (shared && typeof shared.entryVerdict === "function") {
    const verdict = shared.entryVerdict(raw, row, options);
    if (verdict && typeof verdict === "object") return verdict;
  }
  return { ok: false, reason: "other" };
}

/** 失败种类的短标签；取不到 lib.doors 时用同一套中文。 */
function failLabel(reason) {
  const shared = doorsOf();
  const table = shared && shared.FAIL_LABEL;
  if (table && typeof table === "object" && typeof table[String(reason)] === "string") {
    return String(table[String(reason)]);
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

/**
 * 把 lib/doors.pickEntries 交回来的 rejected 全并进账本。
 * 唯一一段「逐条记账」的循环：它跑在 pickEntries 之后，所以上界就是 doors 快照的条数 ——
 * 以前每条都要过一次 lib.asList（每次都复制成新数组），现在直接判数组，一条一笔。
 */
function mergeRejected(votes, rejected) {
  if (!Array.isArray(rejected)) return votes;
  for (let index = 0; index < rejected.length; index += 1) {
    const one = rejected[index];
    if (!one) continue;
    mergeVerdict(votes, one.objectKey, one.reason);
  }
  return votes;
}

/**
 * 桥现在还能接指令吗（别再发任何意图）。
 * 判据只在 lib.bridge.bridgeDown：**只有 control.paused === true 算**。
 */
function bridgeDown(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.bridgeDown === "function") return shared.bridgeDown(raw) === true;
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/** 把一次 syscall 的结果压成一句能放进报告的原文（唯一实现在 lib.bridge.resultText）。 */
function resultText(result) {
  const shared = bridgeOf();
  if (shared && typeof shared.resultText === "function") return String(shared.resultText(result) || "");
  if (!result || !result.error) return "";
  return String(result.error);
}

/**
 * 这一次拒绝是「桥根本不接指令」还是「真的够不到」？
 * 判据只在 lib.bridge.isBridgeRefusal：只认 error 原文有 intent_lost / intent rejected，
 * 或者 control.paused === true。armed = false 不再有任何分量。
 */
function isIntentLost(result, raw) {
  if (!result || result.ok === true) return false;
  const shared = bridgeOf();
  if (shared && typeof shared.isBridgeRefusal === "function") return shared.isBridgeRefusal(result, raw) === true;
  return bridgeDown(raw);
}

/** armed=false 的人话提示；armed 为真时返回空串（唯一实现在 lib.bridge）。 */
function armedHint(raw) {
  const shared = bridgeOf();
  if (shared && typeof shared.armedHint === "function") return String(shared.armedHint(raw) || "");
  return "";
}

/** 收队那句话：只说实况，不编。唯一实现在 lib.bridge.refusalText。 */
function refusalText(raw, result) {
  const shared = bridgeOf();
  if (shared && typeof shared.refusalText === "function") return String(shared.refusalText(raw, result) || "");
  return "桥没接管，身体动不了";
}

/** 记一次意图被拒；返回累计次数。 */
function recordLost(lost, code) {
  if (!lost || typeof lost !== "object") return 0;
  lost.count = Math.max(0, num(lost.count, 0)) + 1;
  const text = String(code || "");
  lost.code = text.length > 60 ? text.slice(0, 60) : text;
  return lost.count;
}

/** 收队那句话（桥真的不接指令版）：把丢了几次意图放前面，后面接 lib.bridge.refusalText。 */
function lostText(lost, raw) {
  const count = Math.max(0, Math.round(num(lost && lost.count, 0)));
  const code = lost && lost.code ? String(lost.code) : "";
  const base = refusalText(raw, code !== "" ? { error: code } : {});
  if (count <= 0) return base;
  return "意图丢失 " + count + " 次；" + base;
}

/**
 * 有毒 / 被污染的液体（漂白剂、染发剂、脏水）：既不是饮料，也不是热量。
 * 唯一定义在 lib/value.js 的 isToxicFluid。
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

/** 这件食物有多少卡；没有 food 字段、或者读不到就是 0。 */
function caloriesOf(item) {
  const food = item && item.food;
  if (!food) return 0;
  return num(food.calories, 0);
}

/** 这是一份「有热量的、能直接吃的」食物吗（0 卡的调味品不算 —— 那不是饭）。 */
function hasCalories(item) {
  if (!isFoodItem(item)) return false;
  if (!isEdibleFood(item)) return false;
  return caloriesOf(item) > FOOD_CALORIE_FLOOR;
}

/**
 * 一条「能包扎的布条」吗（碎布条 Base.RippedSheets 这一类）。
 *
 * 判据只两条：
 *   · medical.canBandage === true —— 它真能当绷带用；
 *   · 名字 / fullType 不是正经敷料（bandage / gauze / 绷带 / 纱布）——
 *     正经绷带的止血能力更强，多带两条不亏，所以**永远不设条数上限**。
 * 现场那 25 条碎布条全是 Base.RippedSheets，正好落在这里。
 */
function isClothStrip(item) {
  const medical = item && item.medical;
  if (!medical || medical.canBandage !== true) return false;
  const text = String(item.fullType || "") + " " + String(item.name || "");
  return !DRESSING_WORDS.test(text);
}

/**
 * 身上现在有多少条「能包扎的布条」、有没有一份带热量的食物 —— **每轮算一次**，不是每件算一次。
 *
 * 这是 wantsSkip 唯一需要的两个现场读数：
 *   cloth  身上一共几条布条（不分口袋 / 背包：inventory.items 里装进包的也在里面）；
 *   food   身上有没有一份 calories > 0 且能直接吃的食物（0 卡的调味品不算）。
 *
 * 硬上界 INVENTORY_SCAN_CAP 件：背包再满，这一轮也就是几十次字段读取，
 * 而且它跑在逐件循环外面 —— 不进热路径。
 */
function carriedSuppliesOf(raw) {
  const supply = { cloth: 0, food: 0 };
  const items = ((raw || {}).inventory || {}).items;
  if (!Array.isArray(items)) return supply;
  const stop = Math.min(items.length, INVENTORY_SCAN_CAP);
  for (let index = 0; index < stop; index += 1) {
    const item = items[index];
    if (!item) continue;
    if (isClothStrip(item)) supply.cloth += 1;
    if (hasCalories(item)) supply.food += 1;
  }
  return supply;
}

/**
 * 这件东西「已经够了，别再占一次搬运 / 一份负重」吗？两笔现场账，各一个可读常数：
 *
 * ① 0 卡调味品（salt / pepper / vinegar / 香料，grade = "condiment"）：
 *    现场：一趟拿回盐、胡椒粉、樱桃（5 卡），前两件是 0 卡，
 *    真正有 330 卡的腊肠反倒没地方放 —— 调味品和饭平分 maxTakes 的配额。
 *    所以：身上已经有正经食物（calories > 0 且能吃）时，0 卡的一律当场跳过，
 *    既不占 maxTakes 的配额、也不占负重；身上一份食物都没有时照拿（那才是它有用的时候）。
 *
 * ② 碎布条（canBandage 的布条，不含正经绷带 / 纱布）：
 *    现场：背包里躺着 25 条碎布条（2.5 公斤 = 负重上限 12 的 21%），
 *    是「手撕窗帘布」和「技能每格一轮都往包里塞」两条路叠出来的。
 *    所以：身上已经有 CARRIED_CLOTH_CAP（6）条，就不再从容器里拿新的；
 *    一条都没有时 0 < 6，照拿 —— 那正是最缺布的时候。
 *
 * 为什么放在这里、而不是放进 gradeOf：gradeOf 的结果是按「容器 + 名字」记忆的，
 * 把「身上有几条布 / 有没有饭」写进记忆，就等于把第一件进包那一刻的答案冻住，
 * 之后剩下的碎布条永远被当成「缺布」。判档只回答「这是什么」，配额只在这里判。
 */
function wantsSkip(grade, item, supply) {
  if (grade === "condiment") return num(supply && supply.food, 0) > 0;
  if (grade === "medical") {
    return isClothStrip(item) && num(supply && supply.cloth, 0) >= CARRIED_CLOTH_CAP;
  }
  return false;
}

/**
 * 这一件属于哪一档；null 表示不值得专门搬一次。
 * 次序按本技能的要求：背包 > 武器 > 食物 > 饮料 > 医疗（含可撕衣物）> 调味品。
 *
 * 背包先行，判据只走 lib.loot.isBackpack（按容量，不按有没有 bag 字段）：
 * 钥匙圈也是 category=Container + bag{capacity:1, weightReduction:85}，
 * 这一条要是写成「有 bag 就算背包」，人会把挂腰小袋当宝贝捡回来、还穿不上。
 *
 * 食物只认**有热量**的那种（calories > FOOD_CALORIE_FLOOR）：
 * 0 卡的盐 / 胡椒粉 / 醋 / 香料不是饭，单独塞进垫底的 condiment 档，
 * 要不要拿由 wantsSkip 按「身上有没有饭」现判 —— 判档只回答「这是什么」。
 *
 * 注意：这个函数是全仓最贵的几个小函数之一（好几组正则），
 * 所以它只在 memoGrade 里被调用，同一件东西（按容器 + 名字）一趟只算一次。
 */
function gradeOf(item) {
  if (!item) return null;

  // 背包：穿在身上的容器，一次就能把负重上限抬上去（见文件头最上面那条账）。
  const loot = lootOf();
  if (loot && typeof loot.isBackpack === "function" && loot.isBackpack(item)) return "bag";

  const weapon = weaponOf();
  const score = weapon && typeof weapon.meleeScore === "function" ? weapon.meleeScore(item) : 0;
  if (score > 0) return "weapon";

  // 有 food 字段：先判「能不能吃」，再判「有没有热量」。
  if (isFoodItem(item)) {
    // 生肉 / 腐烂 / 发焦 / 下毒：整件跳过，热量再高也不拿。
    if (!isEdibleFood(item)) return null;
    // 有热量的才算一份正经食物（沙丁鱼罐头 150、腊肠 330、肉酱罐头 540…）。
    if (caloriesOf(item) > FOOD_CALORIE_FLOOR) return "food";
    // 0 卡的调味品（盐、胡椒粉、醋、香料）：垫底一档，身上有饭时当场跳过。
    return "condiment";
  }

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

/**
 * 打过分的记忆表：{ map: {key → 档位或 ""}, size: n }。
 * 空串代表「判过、不值得拿」—— 和「没算过」必须分得开，否则同一件垃圾会被反复算。
 * 键是「容器 + 名字」（见 lib/loot.candKeyOf）：厨房里 14 个罐头架摆的都是同几种罐头，
 * 按容器记忆等于每种货只拆一次正则，而不是每本架子各拆一次。
 * 整趟共用一份，所以第二栋楼里的同一件货不用再跑一遍正则。
 *
 * 背包也一样记在这个键上：isBackpack 只看容量 / canBeEquipped / category，
 * 全是「这是什么东西」的属性，同一型号的包在哪栋楼都得判出同一个答案。
 * 「身上有几条布 / 有没有饭」这类现场读数**不进这个表**（见 wantsSkip 那一段）。
 */
function newGradeMemo() {
  return { map: {}, size: 0 };
}

/** 取这一件的档位（null = 不值得拿）；没算过就算一次并记下来。 */
function memoGrade(memo, item) {
  const store = memo && typeof memo === "object" && memo.map ? memo : newGradeMemo();
  const shared = lootOf();
  const key = shared && typeof shared.candKeyOf === "function"
    ? String(shared.candKeyOf(item, ""))
    : String(item && item.id);
  const hit = store.map[key];
  if (hit !== undefined) return hit === "" ? null : hit;
  const grade = gradeOf(item);
  // 记忆表自己也有硬上界：存满了就整表清空，绝不让它无限长大。
  if (store.size >= GRADE_MEMO_CAP) {
    store.map = {};
    store.size = 0;
  }
  store.map[key] = grade === null ? "" : grade;
  store.size += 1;
  return grade;
}

/** 同一档内部的排序分：永远小于 1e6，保证跨档时优先级说了算。 */
function subScore(grade, item) {
  const weight = Math.max(0.01, lib.weightOf(item));
  if (grade === "bag") {
    // 容量大的先拿（减重只在容量打平时起作用，且被夹在 100 以内）—— 唯一实现见 lib.loot.bagInfoOf。
    const info = bagInfoOf(item);
    return info === null ? 0 : num(info.score, 0);
  }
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
  if (grade === "condiment") {
    // 调味品之间只有先后、没有价值：0 卡的东西一律先拿轻的。
    return 1 / weight;
  }
  const canBandage = item.medical && item.medical.canBandage === true;
  return (canBandage ? 4000 : 0) + 200 / weight;
}

/**
 * 现在装不装得下：硬线是真实 maxWeight，软线是预算；够轻的小件允许跨过软线。
 *
 * 背包是唯一一条无条件放行的：它换来的正是**负重上限本身**，
 * 「已经背不动了所以不敢拿包」是最讽刺的一种死法。
 * 上限回读在 run 里做（每次穿上之后重算预算），这里只负责别把包拦在门口。
 */
function fits(entry, carried, budget, maxWeight) {
  if (entry.grade === "bag") return true;
  const after = carried + entry.weight;
  if (after > maxWeight + 1e-6) return false;
  if (after <= budget + 1e-6) return true;
  return entry.weight <= TINY_ITEM;
}

/** 这件东西是不是真的躺在背包里了（搬运可能还在路上，也可能被取消）。 */
function carriedItem(raw, id) {
  const shared = lootOf();
  if (shared && typeof shared.carriedItem === "function") return shared.carriedItem(raw, id);
  const items = (raw || {}).inventory ? (raw.inventory || {}).items : null;
  if (!Array.isArray(items)) return false;
  for (let index = 0; index < items.length; index += 1) {
    if (Number(items[index].id) === Number(id)) return true;
  }
  return false;
}

/** 这件东西现在挂没挂上「穿在身上」的标记（回读 inventory.items[].equipped）。 */
function itemEquipped(raw, itemId) {
  const items = (raw || {}).inventory ? (raw.inventory || {}).items : null;
  if (!Array.isArray(items)) return false;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (item && Number(item.id) === Number(itemId) && item.equipped === true) return true;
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
 * 一件东西的近战评分 —— **只走 lib.weapon.meleeScore 这一份实现**，
 * 绝不在本文件里再抄一遍「平均伤害 × 耐久折扣」的公式（那正是判据开始漂的起点）。
 *
 * 为什么同一个调用对两侧都成立：容器里的物品把伤害 / 射程放在 item.weapon 子对象里，
 * 而 state.equippedWeapon 是扁平字段（name / maxDamage / minDamage / condition…），
 * lib.weapon.statsOf 用 fieldOf(nested, flat, key) 两种形状都认。
 * 取不到 lib.weapon（加载顺序踩空）时统一返回 0：宁可当空手，也不凭猜测换武器。
 */
function meleeScoreOf(item) {
  if (!item) return 0;
  const weapon = weaponOf();
  if (!weapon || typeof weapon.meleeScore !== "function") return 0;
  return num(weapon.meleeScore(item), 0);
}

/**
 * 这一侧到底有没有 minDamage 这个数（只判字段在不在，不碰任何伤害公式）。
 *
 * 为什么必须判：现场回读 state.equippedWeapon 是扁平形态、**只有 maxDamage 没有 minDamage**，
 * 而容器里的候选带着完整的 weapon{maxDamage, minDamage}。这时 meleeScore 对两边
 * 算的是两把不同的尺子（手头 (0.5+0)/2 = 0.25、候选 (0.4+0.3)/2 = 0.35），
 * 一比就会把开罐器判成「更强」。所以两侧口径不一致时干脆不比。
 * 判据的唯一实现在 lib.weapon.hasMinDamage，这里只在加载顺序没就位时用同一条规则兜底。
 */
function hasMinDamage(item) {
  const weapon = weaponOf();
  if (weapon && typeof weapon.hasMinDamage === "function") return weapon.hasMinDamage(item) === true;
  if (!item || typeof item !== "object") return false;
  const nested = item.weapon && typeof item.weapon === "object" ? item.weapon : null;
  if (nested && nested.minDamage !== undefined && nested.minDamage !== null) return true;
  return item.minDamage !== undefined && item.minDamage !== null;
}

/** 手里现在那把武器：{ raw, name, score, detailed }；空手返回 null。 */
function heldWeaponOf(raw) {
  const weapon = weaponOf();
  if (weapon && typeof weapon.heldNameOf === "function") return weapon.heldNameOf(raw);
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return null;
  return {
    raw: held,
    name: String(held.name || held.fullType || "手里的家伙"),
    score: meleeScoreOf(held),
    detailed: hasMinDamage(held)
  };
}

/**
 * 背上已经背着的那只包（state.backBag 的原样对象）；没背返回 null。
 * 取不到 lib.weapon.wornBagOf 时按同一条规则本地兜底。
 * 形态不保证（可能是字符串、也可能是个只有名字的对象），所以这边只把它当
 * 「有没有背 / 叫什么」用；要比容量得看 wornBagItemOf（背包栏里那件带着 bag 字段）。
 */
function wornBagOf(raw) {
  const weapon = weaponOf();
  if (weapon && typeof weapon.wornBagOf === "function") return weapon.wornBagOf(raw);
  const bag = ((raw || {}).state || {}).backBag;
  if (bag === undefined || bag === null) return null;
  return bag;
}

/** 背上那只包叫什么；空着返回 null（用来验收「换上的是另一只」）。 */
function bagLabelOf(raw) {
  const bag = wornBagOf(raw);
  if (bag === null) return null;
  if (typeof bag !== "object") return String(bag);
  const label = String(bag.name || bag.fullType || "");
  return label !== "" ? label : "背上的那只包";
}

/**
 * 身上真正「穿着」的背包 —— 取 inventory.items 里 equipped === true 且过得了
 * lib.loot.isBackpack 的那件（有多件就取容量最大的）。没有返回 null。
 *
 * 为什么不直接用 state.backBag：那边的形态不保证（本世代实测可能只带个名字），
 * 而背包栏里那件带着完整的 bag{capacity, weightReduction} —— 只有它才是能比较的尺子。
 * 「背上到底有没有包」仍以 state.backBag 为准（两个都看，取先有的那个）。
 */
function wornBagItemOf(raw) {
  const items = (raw || {}).inventory ? (raw.inventory || {}).items : null;
  if (!Array.isArray(items)) return null;
  let best = null;
  let bestScore = -1;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item || item.equipped !== true) continue;
    const info = bagInfoOf(item);
    if (info === null) continue;
    if (num(info.score, 0) > bestScore) {
      best = item;
      bestScore = num(info.score, 0);
    }
  }
  return best;
}

/**
 * 这件东西的背包数值 { capacity, reduction, weight, score, name }；不是背包返回 null。
 * 唯一实现在 lib.loot.bagInfoOf（容量为主，减重只在容量打平时起作用）。
 */
function bagInfoOf(item) {
  if (!item) return null;
  const loot = lootOf();
  if (!loot || typeof loot.bagInfoOf !== "function") return null;
  const info = loot.bagInfoOf(item);
  return info && typeof info === "object" ? info : null;
}

/** 背包分数（只用于「换不换」的比较）；不是背包返回 0。 */
function bagScoreOf(item) {
  const info = bagInfoOf(item);
  return info === null ? 0 : num(info.score, 0);
}

/** 背包容量（给浮字说人话用）；读不到返回 0。 */
function bagCapacityOf(item) {
  const info = bagInfoOf(item);
  return info === null ? 0 : num(info.capacity, 0);
}

/** 背包两侧的容量都可读，所以「数据齐全度」恒为 true（比较口径天然一致）。 */
function bagDetailed(item) {
  return bagInfoOf(item) !== null;
}

/**
 * 「这件新的值不值得换上」的四结局 —— 规则只有一份（lib.weapon.compareUpgrade）：
 *   手头没有 / 读不到分数 → 该换上；两侧数据齐全度不一致 → 不凭猜换；
 *   严格更强（差 > 1e-6）→ 换；打平或更差 → 留着。
 * 这里只负责在加载顺序没就位时用同一条规则算一遍，绝不另立第二把尺子。
 * scoreOf / detailedOf 由调用方给：武器两侧是 meleeScore / hasMinDamage，
 * 背包两侧是 bagInfoOf 的分数 / 「这真是背包吗」。
 */
function upgradeOf(item, heldRaw, scoreOf, detailedOf) {
  const weapon = weaponOf();
  if (weapon && typeof weapon.compareUpgrade === "function") {
    return weapon.compareUpgrade(item, heldRaw, { scoreOf: scoreOf, detailedOf: detailedOf });
  }
  const gain = num(scoreOf(item), 0);
  if (!heldRaw) return { kind: "nothing", gain: gain, held: null };
  const have = num(scoreOf(heldRaw), 0);
  if (!(have > 0)) return { kind: "nothing", gain: gain, have: have, held: heldRaw };
  if (detailedOf(heldRaw) !== detailedOf(item)) {
    return { kind: "unclear", gain: gain, have: have, held: heldRaw };
  }
  if (gain > have + SCORE_EPS) return { kind: "better", gain: gain, have: have, held: heldRaw };
  return { kind: "keep", gain: gain, have: have, held: heldRaw };
}

/**
 * 真正必须撤的那种僵尸：已经锁定我，或者伸手就够得到。
 * 返回最近的一只（distance 取不到就是 Infinity），一只都没有返回 null。
 *
 * 循环只走到第一只「够急」的就记下最近的那只，全长带 ZOMBIE_CAP 硬上界 ——
 * 本技能在 lootPhase / huntEntrance / explorePhase 的每一回合都会叫它，
 * 不能是「僵尸列表有多长就多贵」。
 */
function threatOf(raw) {
  const zombies = ((raw || {}).state || {}).nearestZombies;
  if (!Array.isArray(zombies)) return null;
  const stop = Math.min(zombies.length, ZOMBIE_CAP);
  let hit = null;
  for (let index = 0; index < stop; index += 1) {
    const zombie = zombies[index];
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

/** 「背包 1、武器 1、食物 2」这种摘要；一件都没拿时返回空串。 */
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
 * 筛选全部交给 lib/doors.pickEntries：被钉死的、锁着又没对应钥匙的、别的楼层的、太远的
 * 在筛选阶段就出局 —— 交回来的 list 里每一个都值得走一趟。
 *
 * 这是本技能里最贵的一次同步调用（每扇 locked 门都要核一次钥匙），
 * 所以它的结果由一个每地点一份的索引把「每段路都重问一遍」挡住了（见 newLootIndex 的 pick）。
 */
function entrances(raw, maxDist, floor) {
  const shared = doorsOf();
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw, { maxDist: maxDist, z: floor, limit: MAX_CANDIDATES })
    : null;
  const counts = (picked && picked.counts) || {};
  return {
    list: rowsOf(picked && picked.list),
    rejected: rowsOf(picked && picked.rejected),
    total: num(counts.total, 0)
  };
}

/**
 * 同层的门 / 窗路标 —— 楼内逐点探索唯一的方向依据。
 *
 * 为什么是门：containers 快照既没有房间名、半径又只有几格，
 * 站在厢房里看不见正房；而**门就是房间的边界**，走到一扇门跟前，
 * 就等于走到了它两侧房间的门口，再读一次快照就有新视野。
 *
 * 判据全部来自 lib/doors.doorWays（内部仍是 entryVerdict 那一份，一个字都不另立）：
 * 能过的在前、按距离排；被钉死 / 锁着没对得上钥匙的 passable 为 false，调用方不去够它。
 * 取不到 doorWays（加载顺序踩空）时退回 pickEntries 的 list —— 那里面全是能过的门。
 */
function waysOf(raw, maxDist, floor) {
  const shared = doorsOf();
  if (shared && typeof shared.doorWays === "function") {
    const rows = shared.doorWays(raw, { maxDist: maxDist, z: floor, limit: EXPLORE_WAY_CAP });
    return rowsOf(rows);
  }
  const picked = entrances(raw, maxDist, floor);
  const out = [];
  for (const row of picked.list) {
    const kind = kindOf(row);
    out.push({
      objectKey: row.objectKey,
      kind: kind,
      x: Number(row.x),
      y: Number(row.y),
      z: Number(row.z),
      distance: Number(row.distance),
      passable: true,
      reason: kind === "" ? "other" : kind,
      keyed: false
    });
  }
  return out;
}

/**
 * 快照里这一眼能看见几本容器（半径内、同层）。
 * 同步、有硬上界（≤ INDEX_BOX_CAP 条），只用来给「这一片到底有没有柜子」一个读数 ——
 * **绝不用它判断整栋楼的内容量**（那正是上一版修的误判）。
 */
function visibleBoxesOf(raw, radius, floor) {
  const list = (raw || {}).containers ? (raw.containers || {}).containers : null;
  if (!Array.isArray(list)) return 0;
  const stop = Math.min(list.length, INDEX_BOX_CAP);
  let count = 0;
  for (let index = 0; index < stop; index += 1) {
    const box = list[index];
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    const z = Number(box.z);
    if (Number.isFinite(z) && z !== floor) continue;
    count += 1;
  }
  return count;
}

/** 快照里这一扇门 / 窗的当前状态；找不到就返回 null（门可能已经不在视野里）。 */
function doorRow(raw, objectKey) {
  const rows = (raw || {}).doors ? (raw.doors || {}).doors : null;
  if (!Array.isArray(rows)) return null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row && String(row.objectKey) === String(objectKey)) return row;
  }
  return null;
}

/**
 * 走一个入口：门就开门再走进 insideSquare；窗就翻过去。
 * 返回 { ok:true, row }，或 { ok:false, reason }，reason 就是 lib/doors 的分类。
 * 第三种失败单独标出来：{ ok:false, reason:"bridge", lost:true, code } ——
 * 这是「桥根本不接指令」，不是「这扇门不行」。调用方拿它单独计数，绝不许并进「门窗不通」的账本。
 */
function* enter(ctx, row) {
  const raw0 = ctx.raw() || {};
  const z = Number.isFinite(Number(row.z)) ? Number(row.z) : floorOf(raw0, 0);
  const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
  if (!approach || approach.ok !== true) {
    if (isIntentLost(approach, ctx.raw() || {})) {
      return { ok: false, reason: "bridge", lost: true, code: resultText(approach) };
    }
    return { ok: false, reason: "unreachable" };
  }

  // 走动这几帧里门的状态可能变了，一律以最新快照 + 同一份判据为准。
  const live = doorRow(ctx.raw() || {}, row.objectKey) || row;
  const verdict = verdictOf(ctx.raw() || {}, live, { z: z });
  if (verdict.ok !== true) return { ok: false, reason: String(verdict.reason || "other") };

  const kind = kindOf(live) || kindOf(row);
  if (kind === "window") {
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
    // 只有判词是 key —— 身上真握着对得上的钥匙 —— 才允许发这一次 unlock。
    if (live.locked === true && verdict.reason === "key") {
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
      // 两道导航护栏都关掉：真正的危险由 threatOf 每回合判，不需要导航再拦一次。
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
 * sectors 只有 8 条，但每 4 条仍然让出一次 —— 这不是为了省时间，是为了不在任何循环里留「一次跑几百条」的口子。
 */
function* deadDirsOf(ctx, raw) {
  const out = {};
  const rows = (raw || {}).sectors ? (raw.sectors || {}).sectors : null;
  const list = Array.isArray(rows) ? rows : [];
  const stop = Math.min(list.length, SECTOR_CAP);
  let work = 0;
  for (let index = 0; index < stop; index += 1) {
    const entry = list[index];
    if (entry) {
      const dir = String(entry.dir || "").toUpperCase();
      if (DIR_SET[dir] === true) {
        const doorDist = Number(entry.doorDist);
        const windowDist = Number(entry.windowDist);
        const wall = Number(entry.firstWallDist);
        const building =
          Number.isFinite(doorDist) ||
          Number.isFinite(windowDist) ||
          (Number.isFinite(wall) && wall <= STRUCTURE_RANGE);
        if (building) out[dir] = true;
      }
    }
    work += 1;
    if (work >= DIRS_PER_RESUME) {
      work = 0;
      yield ctx.emit("", "act");
    }
  }
  return out;
}

/**
 * 挑一个「值得走一段」的方位（协程版）。口径：
 *   净空大的加分（撞不到墙）、扇区里有实心墙 / 门 / 窗的再加一笔（那边有楼）、
 *   这条道上的僵尸扣分、已经走过的方位扣分、正对面（刚走过来的方向）额外扣分、
 *   刚证明入口全不通的那一侧也扣分。
 * 离屋时「在店里换一片视野」也复用它（传空的 memory）；楼内探索也复用它（传本楼的方位账）。
 * 8 条方位、每 4 条让出一次；排序只在最后对 ≤ 8 行的表做一次。
 */
function* pickScoutDir(ctx, raw, memory) {
  const visited = (memory && memory.visited) || {};
  const badDirs = (memory && memory.badDirs) || {};
  const deadDirs = (memory && memory.deadDirs) || {};
  const lastDir = (memory && memory.lastDir) || null;
  const rows = [];
  const list = (raw || {}).sectors ? (raw.sectors || {}).sectors : null;
  const sectors = Array.isArray(list) ? list : [];
  const stop = Math.min(sectors.length, SECTOR_CAP);
  let work = 0;
  for (let index = 0; index < stop; index += 1) {
    const entry = sectors[index];
    if (entry) {
      const dir = String(entry.dir || "").toUpperCase();
      if (DIR_SET[dir] === true && badDirs[dir] !== true) {
        const clear = Number(entry.clearDist);
        if (Number.isFinite(clear) && clear >= SCOUT_MIN_CLEAR) {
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
      }
    }
    work += 1;
    if (work >= DIRS_PER_RESUME) {
      work = 0;
      yield ctx.emit("", "act");
    }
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
 * 落点被墙 / 矮栏吃掉就退化成 nav_head。返回这一段的真实位移（回读得到才算数）。
 * 位移量不到、而两条意图本身都是「桥根本不接指令」时，返回 { lost:true, code } ——
 * 那不是「这一侧走不动」，不许写进 badDirs。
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
 *
 * 上界：attempt ≤ MAX_LEGS_CAP + 1 段，每段里最多走 MAX_CANDIDATES 个候选，
 * 而每一次 enter / walkLeg 都是 yield 落地的（ctx.call），所以不存在「一段 resume 里走完整趟」。
 */
function* huntEntrance(ctx, options) {
  const abortOnThreat = options.abortOnThreat;
  const maxDist = options.maxDist;
  const maxLegs = Math.max(1, Math.min(MAX_LEGS_CAP, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS))));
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

  for (let attempt = 0; attempt <= maxLegs && attempt <= MAX_LEGS_CAP; attempt += 1) {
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
      // 桥根本不接指令：这不是「这扇门不行」，不进账本、不算这栋楼的门窗不通。
      if (result && result.lost === true) {
        recordLost(lost, result.code);
        yield ctx.emit("指令被拒，这不算门的问题", "warn");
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
        const sides = yield* deadDirsOf(ctx, raw);
        for (const dir of Object.keys(sides)) deadDirs[dir] = true;
      }
    }

    // 走满 maxLegs 段就收工，别把整局耗在找门上。
    if (attempt >= maxLegs) break;

    const dir = yield* pickScoutDir(ctx, raw, {
      visited: visited,
      badDirs: badDirs,
      deadDirs: deadDirs,
      lastDir: lastDir
    });
    if (dir === null) break; // 整圈都走不通

    const leg = yield* walkLeg(ctx, dir, raw);
    if (leg && leg.lost === true) {
      // 桥根本不接指令：位移量不到不是被墙吃掉，记一笔就走人，别把这个方位记成走不通。
      recordLost(lost, leg.code);
      yield ctx.emit("指令被拒，这段路不算走不动", "warn");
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
 * 离屋的候选：跟进屋用同一份判据（lib/doors.pickEntries）。
 * 被钉死的、锁着又没有对得上钥匙的、别的楼层的、太远的，在筛选阶段就出局；
 * 每一条出局的原因都并进 verdicts —— 收尾才能用 failureText 如实说清是哪种进不去。
 * 翻窗排在门前（安静、不惊动屋里），门里又是开着的、近的先走。
 */
function exitEntries(raw, radius, verdicts) {
  const shared = doorsOf();
  const floor = floorOf(raw, 0);
  const picked = shared && typeof shared.pickEntries === "function"
    ? shared.pickEntries(raw, { maxDist: radius, z: floor, limit: EXIT_CANDIDATES })
    : null;
  mergeRejected(verdicts, picked && picked.rejected);

  const windows = [];
  const doors = [];
  const list = rowsOf(picked && picked.list);
  for (let index = 0; index < list.length; index += 1) {
    const row = list[index];
    if (!row) continue;
    const distance = Number(row.distance);
    const near = Number.isFinite(distance) ? distance : Infinity;
    const kind = kindOf(row);
    if (kind === "window") windows.push({ row: row, distance: near });
    else if (kind === "door") doors.push({ row: row, distance: near, shut: row.open === true ? 0 : 1 });
  }
  windows.sort((left, right) => left.distance - right.distance);
  doors.sort((left, right) => left.shut - right.shut || left.distance - right.distance);
  return { windows: windows, doors: doors };
}

/**
 * 门外那一格（可能不止一个）：门坐标朝外挪一格、两格。
 * 「朝外」的方向 = 从 insideSquare 指向门（没有 insideSquare 就用「我脚下 → 门」这条线）。
 * 输出最多 4 格，所以调用方的那一层循环天然有上界。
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
 * 离屋：屋子翻空了必须真的走出去。
 *
 * 顺序（每一级都回读验收，不信「桥说 ok」）：
 *   ① 翻窗：候选来自 lib/doors.pickEntries，最近的先试；一共只给 EXIT_CLIMB_LIMIT 次机会。
 *   ② 走门：同样来自 pickEntries —— 锁着又没对得上钥匙的门根本不在候选里；
 *      落点取 outsideSpots（最多 4 格），走不过去就朝门外 nav_head 一段。
 *   ③ 门窗都不在视野里：在屋里朝最开阔的方向挪 EXIT_ROOM_LEG 格换一片视野，最多 EXIT_PASSES 轮。
 *
 * 返回 { ok, how, notes, verdicts }。how === "bridge" 表示中途被「桥根本不接指令」挡下了。
 * 每一轮 pass 只做「重新取一次候选 + 试一个出口」，候选表本身有硬上界
 * （EXIT_CANDIDATES / EXIT_CLIMB_LIMIT / EXIT_DOOR_LIMIT / EXIT_PASSES）。
 */
function* leaveBuilding(ctx, options) {
  const opts = options || {};
  const radius = Math.max(EXIT_RADIUS, num(opts.radius, EXIT_RADIUS));
  const lost = opts.lost && typeof opts.lost === "object" ? opts.lost : { count: 0, code: "" };
  const notes = [];
  const verdicts = {};
  let climbed = 0;

  /** 这一次拒绝是「桥根本不接指令」吗；是就记一笔，累计到上限就返回 true（该收工了）。 */
  const stuck = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    return lost.count >= LOST_LIMIT;
  };

  for (let pass = 0; pass < EXIT_PASSES; pass += 1) {
    const rawNow = ctx.raw() || {};
    if (outsideOf(rawNow)) return { ok: true, how: "outside", notes: notes, verdicts: verdicts };
    const hereFloor = floorOf(rawNow, 0);
    const cand = exitEntries(rawNow, radius, verdicts);

    // ① 窗 —— 最近的先试，两次翻不出去就交给门。
    for (const one of cand.windows) {
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : hereFloor;
      const verdict = verdictOf(ctx.raw() || {}, row, { z: hereFloor });
      if (verdict.ok !== true) {
        mergeVerdict(verdicts, row.objectKey, verdict.reason);
        continue;
      }
      const approach = yield ctx.call("nav_approach", { x: Number(row.x), y: Number(row.y), z: z });
      if (!approach || approach.ok !== true) {
        if (stuck(approach)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        notes.push("窗够不到");
        continue;
      }
      let climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("翻窗出来了", "act");
          return { ok: true, how: "window", notes: notes, verdicts: verdicts };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      if (climbed >= EXIT_CLIMB_LIMIT) break;
      // 关着 / 卡住的窗：推开再翻一次 —— 这是同一扇窗的第二次，也是最后一次。
      const pushed = yield ctx.call("door_toggle", { objectKey: row.objectKey, op: "open" });
      if (pushed && pushed.ok !== true && stuck(pushed)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      climb = yield ctx.call("climb_window", { objectKey: row.objectKey });
      climbed += 1;
      if (climb && climb.ok === true) {
        if (yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS)) {
          yield ctx.emit("推开窗翻出来了", "act");
          return { ok: true, how: "window", notes: notes, verdicts: verdicts };
        }
      } else if (stuck(climb)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      mergeVerdict(verdicts, row.objectKey, "blocked");
      notes.push("这扇窗翻不出去");
      yield ctx.emit("这扇窗翻不出去", "warn");
    }

    // ② 门 —— 窗全不行（或者压根没有窗）才轮到它。
    let tried = 0;
    for (const one of cand.doors) {
      if (tried >= EXIT_DOOR_LIMIT) break;
      if (outsideOf(ctx.raw() || {})) return { ok: true, how: "door", notes: notes, verdicts: verdicts };
      tried += 1;
      const row = one.row;
      const z = Number.isFinite(Number(row.z)) ? Number(row.z) : hereFloor;

      let live = doorRow(ctx.raw() || {}, row.objectKey) || row;
      // 判据同一份：锁着又没对得上钥匙的门一步都不走，unlock 只在判词是 key 时才发。
      const verdict = verdictOf(ctx.raw() || {}, live, { z: hereFloor });
      if (verdict.ok !== true) {
        const reason = String(verdict.reason || "other");
        mergeVerdict(verdicts, live.objectKey, reason);
        notes.push("这扇门" + failLabel(reason));
        yield ctx.emit("这扇门" + failLabel(reason) + "，换下一个", "warn");
        continue;
      }
      if (live.locked === true && verdict.reason === "key") {
        const unlocked = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "unlock" });
        if (unlocked && unlocked.ok !== true && stuck(unlocked)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        live = doorRow(ctx.raw() || {}, live.objectKey) || live;
        if (live.locked === true) {
          mergeVerdict(verdicts, live.objectKey, "locked");
          notes.push("这扇门" + failLabel("locked"));
          continue;
        }
      }
      if (live.open !== true) {
        const opened = yield ctx.call("door_toggle", { objectKey: live.objectKey, op: "open" });
        if (opened && opened.ok !== true && stuck(opened)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
        live = doorRow(ctx.raw() || {}, live.objectKey) || live;
        if (live.open !== true) {
          mergeVerdict(verdicts, live.objectKey, "blocked");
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
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
      }
      if (!out) {
        // 落点被吃掉：朝门外硬走一段。方位不挑落点，被挡住的永远是那一格。
        const insideSquare = squareOf(live.insideSquare) || posOf(ctx.raw() || {});
        const dir = lib.bearingBetween(insideSquare, { x: Number(live.x), y: Number(live.y) });
        const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_HEAD_DIST });
        out = yield* lib.waitUntil(ctx, () => outsideOf(ctx.raw() || {}), EXIT_ROUNDS);
        if (!out && stuck(headed)) {
          yield ctx.emit("指令被拒（桥不接指令）", "warn");
          return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
        }
      }
      if (out) {
        yield ctx.emit("从门出来了", "act");
        return { ok: true, how: "door", notes: notes, verdicts: verdicts };
      }
      mergeVerdict(verdicts, live.objectKey, "unreachable");
      notes.push("这扇门出不去");
    }

    // ③ 门窗都不在视野里：在屋里换一片地方再找一次。
    if (pass + 1 >= EXIT_PASSES) break;
    const dir = yield* pickScoutDir(ctx, ctx.raw() || {}, {});
    if (dir === null) break;
    const before = posOf(ctx.raw() || {});
    const headed = yield ctx.call("nav_head", { dir: dir, dist: EXIT_ROOM_LEG });
    const moved = yield* settle(ctx, before);
    if (moved < MIN_LEG_PROGRESS) {
      // 连挪都挪不动：可能是被墙夹住，也可能桥根本不接指令 —— 后者不许记成「出不去」。
      if (stuck(headed)) {
        yield ctx.emit("指令被拒（桥不接指令）", "warn");
        return { ok: false, how: "bridge", notes: notes, verdicts: verdicts };
      }
      break;
    }
    if (outsideOf(ctx.raw() || {})) return { ok: true, how: "walk", notes: notes, verdicts: verdicts };
    yield ctx.emit("屋里换个位置找出口", "act");
  }

  return { ok: false, how: "none", notes: notes, verdicts: verdicts };
}

/**
 * ══ 楼内逐点探索：一栋楼走几个点，「这栋楼是不是空的」唯一的地面依据 ══
 *
 * ── 为什么非要有这一段 ───────────────────────────────────────────
 * 现场：在学校附属的平房里 run 一趟翻了 3 件就报「1 栋楼是空的」，
 * 而真正的主楼在 20 格外还躺着大书包和食堂食物。
 * 根因：containers 快照半径只有几格、也不带房间名，于是「这一片没柜子」被当成了「这栋楼没东西」。
 *
 * ── 现在一个「探索点」是什么 ────────────────────────────────────
 * ① 走到下一扇**还没走进去过、而且能过**的门 / 窗跟前（路标来自 lib/doors.doorWays）：
 *    门就是房间边界，到了门口再读快照就换了一片视野。
 *    被钉死 / 锁着没对得上钥匙的门**不去够它**（只记成这个方向看过了）——
 *    判据一个字都没绕开，那是 lib/doors 的活。
 *    已经在脚边（≤ ZONE_SEEN_NEAR 格）的门不算新区域：approach 停在门这一侧，
 *    走过去看不到任何新东西，白占一个点。
 * ② 一扇新门都没有时，才朝屋里最开阔的方向走一段（walkLeg，8~10 格，落地才重新判）。
 *
 * 每调用一次最多走一个点，然后返回；调用方（run）重新读快照、重新翻柜子。
 * 所以「一栋楼有多少房间」= 若干个回合，永远不会变成单个 resume 的工作量。
 *
 * 返回：
 *   { ok:true,  via:"door"|"window"|"leg" }  走到了一个新区域（预算减一）
 *   { ok:false, reason:"budget" }            这栋楼的探索点已经走满
 *   { ok:false, reason:"nogate" }            视野里没有新门，也走不出去
 *   { ok:false, reason:"stalled" }           这一处推不动
 *   { ok:false, reason:"unreachable" }       这扇门够不到
 *   { ok:false, reason:"outside" }           走一段走出来了（人已经在楼外）
 *   { ok:false, lost:true, code }            桥根本不接指令（调用方单独计数，不算楼的事）
 */
function* explorePhase(ctx, cfg) {
  const options = cfg || {};
  const visited = options.visited && typeof options.visited === "object" ? options.visited : {};
  const dirVisited = options.dirVisited && typeof options.dirVisited === "object" ? options.dirVisited : {};
  const legsLeft = Math.max(0, Math.round(num(options.legsLeft, DEFAULT_EXPLORE_LEGS)));
  if (legsLeft <= 0) return { ok: false, reason: "budget", moved: 0 };

  const raw = ctx.raw() || {};
  const floor = floorOf(raw, 0);
  const radius = Math.max(EXIT_RADIUS, num(options.maxDist, EXIT_RADIUS));
  const ways = waysOf(raw, radius, floor);

  // ① 挑第一个「还没走进去过、而且能过」的门 / 窗。
  let target = null;
  let blocked = 0;
  let nearby = 0;
  for (let index = 0; index < ways.length; index += 1) {
    const way = ways[index];
    if (!way) continue;
    const key = zoneKeyOf(way.x, way.y);
    if (visited[key] === true) continue;
    if (way.passable !== true) {
      // 走不通的门：只记成这个方向看过了，绝不去够它（判据说走过去也没用）。
      visited[key] = true;
      blocked += 1;
      continue;
    }
    if (Number(way.distance) <= ZONE_SEEN_NEAR) {
      // 就在脚边：它属于「我现在正看着的这一片」，走过去看不到新东西。
      nearby += 1;
      continue;
    }
    target = way;
    break;
  }

  if (target !== null) {
    visited[zoneKeyOf(target.x, target.y)] = true;
    const kind = String(target.kind || "");
    const what = kind === "window" ? "窗" : "门";
    const z = Number.isFinite(Number(target.z)) ? Number(target.z) : floor;
    const approach = yield ctx.call("nav_approach", {
      x: Number(target.x),
      y: Number(target.y),
      z: z
    });
    if (!approach || approach.ok !== true) {
      if (isIntentLost(approach, ctx.raw() || {})) {
        return { ok: false, lost: true, code: resultText(approach), moved: 0 };
      }
      yield ctx.emit("那扇" + what + "够不到，换一处看", "warn");
      return { ok: false, reason: "unreachable", moved: 0 };
    }
    // 「到了」用「离那扇门多近」判，不用位移量判：
    // 门就在一两格外的情形下位移量为 0，量位移会把「已经站在门口」误判成「走不动」。
    const arrived = yield* lib.waitUntil(
      ctx,
      () => {
        const here = posOf(ctx.raw() || {});
        return lib.distanceBetween(here, { x: Number(target.x), y: Number(target.y) }) <= DOOR_ARRIVE;
      },
      MOVE_ROUNDS
    );
    if (!arrived) {
      yield ctx.emit("走不到那扇" + what + "跟前，换一处看", "warn");
      return { ok: false, reason: "stalled", moved: 0 };
    }
    yield ctx.emit("走到" + what + "这边，重新看一遍屋里", "act");
    return { ok: true, moved: 0, via: kind === "window" ? "window" : "door" };
  }

  if (blocked > 0) {
    yield ctx.emit(blocked + " 扇门走不通，换个方向往屋里挪", "act");
  } else if (nearby > 0) {
    yield ctx.emit("门都在眼前这一片，往屋里深处挪一段", "act");
  }

  // ② 视野里没有一扇能走的新门：朝最开阔的方向走一段，换个区域再读快照。
  //    走的仍是 walkLeg（落地才重新判），所以不会「一口气走完整栋楼」。
  const dir = yield* pickScoutDir(ctx, raw, { visited: dirVisited });
  if (dir === null) return { ok: false, reason: "nogate", moved: 0 };
  const leg = yield* walkLeg(ctx, dir, raw);
  if (leg && leg.lost === true) return { ok: false, lost: true, code: leg.code, moved: 0 };
  if (!leg || leg.moved < MIN_LEG_PROGRESS) return { ok: false, reason: "stalled", moved: leg ? leg.moved : 0 };
  if (!insideOf(ctx.raw() || {})) return { ok: false, reason: "outside", moved: leg.moved };
  dirVisited[dir] = num(dirVisited[dir], 0) + 1;
  yield ctx.emit("往" + dirText(dir) + "走了 " + Math.round(leg.moved) + " 格，换个区域看看", "act");
  return { ok: true, moved: leg.moved, via: "leg" };
}

/* ══ 常驻扫描表：一次分配，之后只刷新字段 ══════════════════════════
 *
 * ── 为什么还要再一层「扫描表」────────────────────────────────
 * 上一版把「逐件打分」切成协程之后，仍然被 5ms 打断。原因不在 gradeOf，而在**每回合的固定开销**：
 *   · lootPhase 每回合都 `lib.asList(raw.containers.containers)` 重建整张表
 *     （14 个容器 × 每个容器的 items 一次 map）；
 *   · scanBest 每回合都从 index 0 重新扫到第一个可行容器；
 *   · 每本容器每回合都要把它的 items 重新取出来逐件判档，一本都不落下。
 * 三者都跟「屋里摆了多少东西」成正比，于是容器一多就复发。
 *
 * 现在这张表是**每个地点分配一次**的定长数组：
 *   · 分配量只跟「进来时容器数」有关（≤ INDEX_BOX_CAP），跟回合数无关；
 *   · 每本容器带自己的游标（missed / reachRound / candKey / keyKnown），
 *     翻到底的箱子从此退出后续回合，第二回合开始真的只看新的箱子；
 *   · 名字键（candKey）让同名容器共享判档结果 —— 厨房 14 个罐头架其实是同几种货；
 *   · 判档结果再走一趟共用的 grade memo，跨楼层、跨楼栋都认。
 * 三者的组合才是「单次 resume 有硬上界」的证明：每回合的活是
 * 「≤ INDEX_BOX_CAP 个下标的字段读取 + ≤ TARGETS_PER_RESUME 本新容器的逐件判档」，
 * 后面那一项每 SCAN_ITEMS_PER_RESUME 件就让出一次。
 *
 * 第 44 代补的一刀：**这张表跟着楼层走**（见 lootPhase 的 zone 判定）。
 * 以前它是「一栋楼一份」，楼梯上下换了层也不换表，used 涨满之后新层一本也登不进来；
 * 现在换了楼层就换一份新表（档位记忆表照样共用），上层不会永远是空的。
 */

/** 一本容器的槽位：{ key, candKey, x, y, z, row, items[...], itemCount, distance, pending, keyKnown, missed, reachRound }。 */
function newBoxSlot() {
  return {
    key: "",
    candKey: "",
    x: 0,
    y: 0,
    z: null,
    row: null,
    items: new Array(INDEX_ITEM_CAP),
    itemCount: 0,
    distance: Number.POSITIVE_INFINITY,
    pending: false,
    keyKnown: false,
    missed: 0,
    reachRound: 0,
    dead: false
  };
}

/**
 * 一个地点一份的扫描索引。
 *   · boxes：INDEX_BOX_CAP 个定长槽位，一次分配；
 *   · used：登记过几本；
 *   · byKey：容器 key → 槽位下标；
 *   · grades：本地点共用的档位记忆表；
 *   · takes.perContainer：这一趟里「已经拿到东西的容器」，拿到过就不再回头（14 个容器时这是最狠的一刀）；
 *   · pick：本题（进屋/离屋）的入口候选缓存，doors 快照换了才重问 pickEntries。
 */
function newLootIndex(grades) {
  const boxes = new Array(INDEX_BOX_CAP);
  for (let index = 0; index < INDEX_BOX_CAP; index += 1) boxes[index] = newBoxSlot();
  return {
    boxes: boxes,
    used: 0,
    stamp: 0,
    byKey: {},
    grades: grades || newGradeMemo(),
    takes: { perContainer: {} },
    pick: { stamp: "", used: false, merged: false, maxDist: 0, list: [], rejected: [], total: 0 }
  };
}

/** 把快照里的一本容器抄进槽位（不重建数组：原地刷新，游标保留）。 */
function fillBox(rec, box, at) {
  rec.key = String(box.containerKey);
  rec.x = num(box.x, 0);
  rec.y = num(box.y, 0);
  rec.z = finiteOf(box.z);
  rec.row = { containerKey: rec.key, x: rec.x, y: rec.y, z: rec.z };
  rec.pending = box.itemsPending === true;
  const distance = Number(box.distance);
  rec.distance = Number.isFinite(distance) ? distance : Number.POSITIVE_INFINITY;
  if (!rec.keyKnown) rec.candKey = "";
  const items = box.items;
  if (!Array.isArray(items)) {
    rec.itemCount = 0;
  } else {
    const stop = Math.min(items.length, INDEX_ITEM_CAP);
    for (let index = 0; index < stop; index += 1) rec.items[index] = items[index];
    rec.itemCount = stop;
  }
  rec.dead = box.explored === false;
  return rec;
}

/** 登记一本新容器；槽位用尽时返回 -1（多出来的箱子这一趟不搜，但也不会拖慢谁）。 */
function registerBox(idx, box) {
  if (idx.used >= INDEX_BOX_CAP) return -1;
  const slot = idx.used;
  const rec = idx.boxes[slot];
  fillBox(rec, box, slot);
  rec.keyKnown = false;
  rec.candKey = "";
  rec.missed = 0;
  rec.reachRound = 0;
  idx.byKey[rec.key] = slot;
  idx.used += 1;
  return slot;
}

/**
 * 同步扫描表和当前快照（协程）：新增容器登记、老容器刷新距离 / 在途 / 楼层。
 * 每 SCAN_BOXES_PER_RESUME 本让出一次，所以「容器再多」也不会挤在一个 resume 里。
 * 这个函数**只读快照、不碰身体**，和另一处 pickEntries 的刷新共用同一个下标表。
 */
function* syncBoxes(ctx, idx, radius, floor) {
  const raw = ctx.raw() || {};
  const list = (raw.containers || {}).containers;
  const boxes = Array.isArray(list) ? list : [];
  const stop = Math.min(boxes.length, INDEX_BOX_CAP);
  let work = 0;
  for (let index = 0; index < stop; index += 1) {
    const box = boxes[index];
    if (!box) continue;
    const key = String(box.containerKey);
    let slot = idx.byKey[key];
    if (slot === undefined || slot === null) {
      slot = registerBox(idx, box);
      work += 1;
      if (work >= SCAN_BOXES_PER_RESUME) {
        work = 0;
        yield ctx.emit("", "act");
      }
      continue;
    }
    const rec = idx.boxes[slot];
    fillBox(rec, box, slot);
    // 剩下三件事没做（接着往下走），所以下一本也要算一次工。
    work += 1;
    if (work >= SCAN_BOXES_PER_RESUME) {
      work = 0;
      yield ctx.emit("", "act");
    }
  }
  return work;
}

/**
 * 刷新一本题目的入口候选（协程）。
 * pickEntries 是同步的、而且每扇 locked 门都要核一次钥匙，所以它**一个题最多问一次**：
 * doors 快照的指纹变了才重问，中间几段路直接用缓存。
 * 返回 { list, rejected, total }（就是 entrances 的返回值，指纹没变时是缓存）。
 */
function* refreshEntrances(ctx, idx, maxDist, floor) {
  const raw = ctx.raw() || {};
  const doors = (raw.doors || {}).doors;
  const rows = Array.isArray(doors) ? doors : [];
  // 指纹里只需要「哪几扇门、什么状态」—— 这本身是 doors 快照的条数，几十条量级。
  let stamp = String(rows.length) + "|" + String(maxDist) + "|" + String(floor);
  const stop = Math.min(rows.length, Math.max(8, MAX_CANDIDATES * 4));
  for (let index = 0; index < stop; index += 1) {
    const row = rows[index];
    if (!row) continue;
    stamp += ";" + String(row.objectKey) + ":" + (row.open === true ? "o" : "c")
      + (row.locked === true ? "l" : "") + (row.barricaded === true ? "b" : "")
      + (row.climbable === false ? "x" : "");
    if (index % DIRS_PER_RESUME === DIRS_PER_RESUME - 1) yield ctx.emit("", "act");
  }
  const store = idx.pick;
  if (store.used === true && store.stamp === stamp) {
    return { list: store.list, rejected: store.rejected, total: store.total };
  }
  const found = entrances(raw, maxDist, floor);
  store.stamp = stamp;
  store.used = true;
  store.maxDist = maxDist;
  store.list = found.list;
  store.rejected = found.rejected;
  store.total = found.total;
  store.merged = false;
  return found;
}

/**
 * 挑「这一轮该去够的几件」—— **协程**，这是屋里那一段真正干活的入口。
 *
 * 推进方式：
 *   · 只从还没收工的容器里挑（badBoxes / 已拿过的容器 / 在途的 / 已翻到底的一律跳过）；
 *   · 每看过容器时登记一次游标：这本挑不出东西就记一格 miss，到 INDEX_MISS_CAP 就永久退出；
 *   · 名字键相同的容器只算一次（同名罐头架共享判档结果），second 那本直接跳过；
 *   · 每 SCAN_ITEMS_PER_RESUME 件让出一次；凑够 TARGETS_PER_RESUME 个候选就提前收手。
 * 返回 { out, allReached, viewed }：
 *   out       这一轮挑出来的候选，已经按分数排好（降序）；
 *   allReached 视野内**每一本都翻到底了**（这是「这一片没东西」的判据，
 *              不是「这栋楼没东西」的判据 —— 后者要楼里走遍才算，见 explorePhase）；
 *   viewed    这一轮看了几本（0 表示视野里一本容器都没有）。
 *
 * 「已经够了的东西」在这一层就跳过（见 wantsSkip）：0 卡调味品和多余的碎布条
 * 不进候选池，所以既不占 maxTakes 的配额，也不占负重 —— 而且不算「这本箱子有货」，
 * 那一本照样会被记成翻到底（allReached 不会被它们拖住）。
 */
function* collectTargets(ctx, idx, cfg) {
  const radius = num(cfg.radius, 0);
  const floor = finiteOf(cfg.floor);
  const carried = num(cfg.carried, 0);
  const budget = Number.isFinite(Number(cfg.budget)) ? Number(cfg.budget) : carried;
  const maxWeight = Number.isFinite(Number(cfg.maxWeight)) ? Number(cfg.maxWeight) : carried;
  const bad = cfg.badBoxes || {};
  const seenBoxes = cfg.seenBoxes || null;
  const stats = cfg.stats || { seen: 0, unfit: 0, empty: 0 };
  const memo = idx.grades;
  const perContainer = idx.takes && idx.takes.perContainer ? idx.takes.perContainer : {};
  const round = num(cfg.round, 0);
  const spurnedKeys = cfg.spurnedKeys && typeof cfg.spurnedKeys === "object" ? cfg.spurnedKeys : null;
  // 现场读数（身上有几条布条、有没有带热量的食物）：每轮算一次，不进逐件循环。
  const supply = carriedSuppliesOf(ctx.raw() || {});

  const out = [];
  const excluded = {};
  let viewed = 0;
  let allReached = true;
  let work = 0;
  let broke = false;

  const total = idx.used < INDEX_BOX_CAP ? idx.used : INDEX_BOX_CAP;
  for (let index = 0; index < total; index += 1) {
    const rec = idx.boxes[index];
    if (!rec || rec.key === "" || rec.dead) continue;
    rec.reachRound = 0; // 新一轮：先按「这一轮还没翻到底」记账
    if (!(rec.distance <= radius)) continue;
    if (floor !== null && rec.z !== null && rec.z !== floor) continue;

    // ── 从这里开始，这本容器算「在本轮视野内」：它要么翻到底，要么没翻到底（allReached 就得是 false）。
    viewed += 1;
    const key = rec.key;
    if (bad[key] === true) {
      allReached = false;
      continue;
    }
    if (rec.pending === true) {
      allReached = false;
      continue;
    }
    // 这一趟已经从这本拿到过东西：它的使命完成了，不再回头（14 个容器时这一条省掉绝大多数重复）。
    if (perContainer[key] === true) {
      allReached = false;
      continue;
    }
    if (!rec.keyKnown) {
      rec.keyKnown = true;
      const shared = lootOf();
      if (shared && typeof shared.fillBoxKey === "function") shared.fillBoxKey(rec, ctx.raw() || {});
    }
    const candKey = String(rec.candKey || "");
    // 同名容器（厨房里的第 8 本罐头架）这一轮不必再判一次：货是一样的。
    if (candKey !== "" && excluded[candKey] === true) {
      allReached = false;
      continue;
    }

    let entry = null;
    for (let pick = 0; pick < rec.itemCount; pick += 1) {
      const item = rec.items[pick];
      if (!item) continue;
      work += 1;
      // 「本 resume 已处理的件数」计数器：这个数就是 5ms 事件里要的那个读数。
      stats.work = num(stats.work, 0) + 1;
      const grade = memoGrade(memo, item);
      if (grade !== null && wantsSkip(grade, item, supply)) {
        // 已经够了：0 卡调味品（身上有饭时）/ 第 7 条之后的碎布条。
        // 不占 maxTakes、不占负重，也不进候选池；按「种」记一笔，报告里能看见它真的被拦下了。
        const label = String(item.fullType || item.name || "");
        if (spurnedKeys && label !== "" && spurnedKeys[label] !== true) {
          spurnedKeys[label] = true;
          stats.spurned = num(stats.spurned, 0) + 1;
        }
      } else if (grade !== null) {
        stats.seen += 1;
        const one = {
          box: rec.row,
          item: item,
          grade: grade,
          weight: lib.weightOf(item),
          distance: rec.distance
        };
        if (!fits(one, carried, budget, maxWeight)) {
          stats.unfit += 1;
        } else {
          one.score = num(GRADE_RANK[grade], 0) * 1e6 + subScore(grade, item);
          if (entry === null || one.score > entry.score) entry = one;
        }
      }
      if (work >= SCAN_ITEMS_PER_RESUME) {
        work = 0;
        yield ctx.emit("", "act");
      }
    }

    if (entry === null) {
      // 这本挑不出东西：记一格 miss，记满就永久退出（不再每回合重新验一遍空）。
      rec.missed = num(rec.missed, 0) + 1;
      if (rec.missed >= INDEX_MISS_CAP) {
        rec.reachRound = round;
        rec.dead = false;
        if (candKey !== "") excluded[candKey] = true;
        const emptyNow = rec.itemCount === 0;
        if (emptyNow && bad[key] !== true) {
          bad[key] = true;
          stats.empty += 1;
          // 亲眼看到是空的：这一本算「真的翻过」（报告只认这个数，不认估出来的空柜子）。
          if (seenBoxes) seenBoxes[key] = true;
        }
      } else {
        allReached = false;
      }
      stats.calls = num(stats.calls, 0) + 1;
      continue;
    }

    rec.missed = 0;
    allReached = false;
    out.push(entry);
    if (out.length >= TARGETS_PER_RESUME) {
      broke = true;
      break;
    }
  }

  if (broke) allReached = false; // 后面还有没看的容器
  out.sort((left, right) => right.score - left.score);
  return { out: out, allReached: viewed > 0 && allReached, viewed: viewed };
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
 * 捡到武器之后的两条路（唯一决定「换不换手」的地方）：
 *   · 手里空着 → 照常握上（空手开局那一把必须先握上）；
 *   · 手里有家伙 → 只有候选的 lib.weapon.meleeScore **严格高于**手头那件才换，
 *     否则留在包里，并打一行浮字说清「手里 X 更强，不换 Y」，两侧分数一起报出来。
 *
 * 一笔现场的账：握着擀面杖（均伤 0.5）却被换成了开罐器 (老式)（约 0.4）——
 * 根因是旧代码只看 armed()（= usableForCombat，minDamage ≥ 0.9），擀面杖永远过不了，
 * 于是「没武装」恒真，每捡到一件带武器数据的破烂都重握一次，越换越烂。
 *
 * 第二笔账（同一现场回读后发现）：两侧的数据齐全度还可能不一样，
 * state.equippedWeapon 可能没有 minDamage 而候选有 —— 那样 meleeScore 就是两把尺子，
 * 一比就把开罐器判成更强。所以比分数之前先对齐口径，不齐就不换（见 lib.weapon.hasMinDamage）。
 *
 * 分数一律走 meleeScoreOf（= lib.weapon.meleeScore），「换不换」的四结局走
 * upgradeOf（= lib.weapon.compareUpgrade），本文件不抄任何伤害公式，也不另立比较规则。
 * 判据本身一个字没动：仍是「严格更高才换、打平或更差留着、数据不齐不猜」。
 *
 * 注意「捡」和「换手」是两件事：更差的武器照样捡回包里（备用、能卖、能当工具），
 * 只有换手这一步被上面这条判据挡住 —— 现场那三件（煎锅 / 黄油刀 / 钢笔）就是这样。
 */
function* swapWeaponIfBetter(ctx, item, itemId, name, after) {
  const held = heldWeaponOf(after);
  const gain = meleeScoreOf(item);

  // 手里空着：照常握上，这一条永远有效。
  if (held === null) {
    const got = yield* equipNow(ctx, itemId, name);
    if (!got) yield ctx.emit("握不住 " + name, "warn");
    return;
  }

  const cmp = upgradeOf(item, held.raw, meleeScoreOf, hasMinDamage);

  // 两侧口径不一致（一侧有 minDamage、另一侧没有）：分数不可比，保守不换。
  if (cmp.kind === "unclear") {
    yield ctx.emit("手里 " + held.name + " 的伤害数据不全，不凭猜换成 " + name, "act");
    return;
  }

  if (cmp.kind === "better") {
    const have = num(cmp.have, held.score);
    yield ctx.emit("换上 " + name + "（" + gain.toFixed(2) + " > " + have.toFixed(2) + "）", "act");
    const got = yield* equipNow(ctx, itemId, name);
    if (!got) yield ctx.emit("握不住 " + name, "warn");
    return;
  }

  // 候选不比手里的强（打平也算，手头那件分数读不出来也算）：不换，一句话说清谁更强。
  const have = num(cmp.have, held.score);
  yield ctx.emit(
    "手里 " + held.name + " 更强（" + have.toFixed(2) + " > " + gain.toFixed(2) + "），不换 " + name,
    "act"
  );
}

/* ══ 背包：穿在身上的容器 ══════════════════════════════════════════
 *
 * 和武器那条分支并列，但走的是**完全不同的原语**：
 *   武器 → equip_weapon（占手，所以只换更强的）；
 *   背包 → wear_item（穿在身上，换的是负重上限本身）。
 * 把背包塞进 equip_weapon 那条分支会同时错两次：手里那把刀会被顶掉，而包根本没上身。
 */

/**
 * 把背包穿上：wear_item + 回读验收（equipped 标记 / 背上那只换了名字才算数）。
 * 与 equipNow 同一个形状：先发一次、让几帧；没上身再催一次同一笔
 * （同一个意图重复下达等于续租，不是新动作）。
 * confirm 由调用方给 —— 它知道「换之前背上那只叫什么」，所以能分清「穿上了新的」和「还是原来那只」。
 */
function* wearBagNow(ctx, itemId, confirm) {
  let last = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    last = yield ctx.call("wear_item", { itemId: itemId });
    const rounds = attempt === 0 ? CONFIRM_ROUNDS : RETRY_ROUNDS;
    if (yield* lib.waitUntil(ctx, confirm, rounds)) return { ok: true, result: last };
  }
  return { ok: false, result: last };
}

/**
 * 穿上（或换不上）之后那两行浮字 —— 单独成一个协程，因为它要 yield emit。
 * 容量 + 负重上限到底动没动，一个字都不许编：没变就明说「负重上限没变」。
 */
function* announceBag(ctx, name, item, beforeMax, put) {
  const raw = ctx.raw() || {};
  if (!put || put.ok !== true) {
    if (isIntentLost(put && put.result, raw)) {
      yield ctx.emit("指令被拒，背包先留在包里", "warn");
      return;
    }
    yield ctx.emit("背不上 " + name + "（wear_item 没上身），先留在包里", "warn");
    return;
  }
  const maxAfter = num((raw.state || {}).maxWeight, beforeMax);
  const gain = maxAfter > beforeMax + 0.05
    ? "，负重上限 " + beforeMax.toFixed(1) + " → " + maxAfter.toFixed(1)
    : "，负重上限没变（还是 " + maxAfter.toFixed(1) + "）";
  const capacity = bagCapacityOf(item);
  const shape = capacity > 0 ? "（容量 " + Math.round(capacity) + "）" : "";
  yield ctx.emit("背上 " + name + shape + gain, "gain");
}

/**
 * 捡到背包之后怎么处理 —— 只此一处，绝不许走 equip_weapon：
 *   · 身上没背着包 → 立刻穿上，回读验收，并把 maxWeight 变没变如实说出来；
 *   · 已经背着一只 → 只有 upgradeOf 判「严格更强」才换。
 *     打平 / 更小 / 读不到背上那只的容量（不知道就别猜）一律留着原来那只，
 *     并打一行浮字说清是谁更大 —— 「已背着更大的包就不再换」就是这一条。
 * 换不换的规则不在本文件里另写一份：它和武器那条共用 upgradeOf。
 * 「谁更大」比的是**容量**（lib.loot.bagInfoOf 的口径），不是减重百分比：
 * 钥匙圈那种减重 85 的挂件就是被这一条挡在门外的（它连 isBackpack 都过不了）。
 */
function* swapBagIfBetter(ctx, item, itemId, name, after) {
  const wornItem = wornBagItemOf(after);
  const backLabel = bagLabelOf(after);
  const beforeName = wornItem !== null
    ? String(wornItem.name || wornItem.fullType || "背上的包")
    : backLabel;
  const maxBefore = num(((after || {}).state || {}).maxWeight, 0);

  // 验收：这件东西被标成穿在身上，或者背上那只换了名字（换包的情形）。
  const confirm = () => {
    const raw = ctx.raw() || {};
    if (itemEquipped(raw, itemId)) return true;
    if (beforeName === null) return false;
    const nowBag = bagLabelOf(raw);
    return nowBag !== null && nowBag !== beforeName;
  };

  // ① 身上什么都没背着：这件就是眼下唯一的包，没有「更差的」要比，直接穿。
  if (beforeName === null) {
    const put = yield* wearBagNow(ctx, itemId, confirm);
    yield* announceBag(ctx, name, item, maxBefore, put);
    return;
  }

  // ② 已经背着一只：只有「严格更强」才换，规则走 upgradeOf（= lib.weapon.compareUpgrade）。
  //    可比的那一侧优先取背包栏里那件（它带着 bag.capacity），取不到才退回 state.backBag 的原样对象。
  const heldSide = wornItem !== null ? wornItem : wornBagOf(after);
  const cmp = upgradeOf(item, heldSide, bagScoreOf, bagDetailed);
  const haveCap = bagCapacityOf(heldSide);
  const gainCap = bagCapacityOf(item);

  if (haveCap <= 0 || cmp.kind === "unclear") {
    // 读不到背上那只的容量：不知道就别换（宁可留着已经背着的）。
    yield ctx.emit("背上已经背着 " + beforeName + "，容量读不到，不凭猜换成 " + name, "act");
    return;
  }
  if (cmp.kind !== "better") {
    yield ctx.emit(
      "背上 " + beforeName + " 更大（容量 " + Math.round(haveCap) + " ≥ " + Math.round(gainCap) + "），不换 " + name,
      "act"
    );
    return;
  }

  const put = yield* wearBagNow(ctx, itemId, confirm);
  if (put.ok) {
    const maxAfter = num((((ctx.raw() || {}).state) || {}).maxWeight, maxBefore);
    const gain = maxAfter > maxBefore + 0.05
      ? "，负重上限 " + maxBefore.toFixed(1) + " → " + maxAfter.toFixed(1)
      : "，负重上限没变（还是 " + maxAfter.toFixed(1) + "）";
    yield ctx.emit(
      "换上 " + name + "（容量 " + Math.round(gainCap) + " > " + Math.round(haveCap) + "）" + gain,
      "gain"
    );
    return;
  }
  if (isIntentLost(put.result, ctx.raw() || {})) {
    yield ctx.emit("指令被拒，背包先留在包里", "warn");
    return;
  }
  yield ctx.emit("换不上 " + name + "，继续背 " + beforeName, "warn");
}

/**
 * 屋里翻柜子这一段（一个地点一轮）。只负责「把眼前这一片能拿的拿完」，不负责收工，
 * 也不负责判断「这栋楼是不是空的」—— 那是 explorePhase + run 的活。
 *
 * 每一回合的活是「同步扫描表 → 挑这一轮的候选 → 走过去 → 搬一件」，
 * 四步各自都是增量协程；回合数另有 maxRounds 硬上界。
 * 它交回的 allReached 只说明「**视野内**每一本都翻到底了」，调用方拿它决定要不要往楼里走，
 * 绝不许把它直接当成「这栋楼是空的」（那正是上一版修的误判）。
 *
 * 另外三条：
 *   · 换了楼层（zone 变了）就换一份新扫描表 —— 不然上一层一本也登不进来，永远是空的；
 *   · seenBoxes 记「实际翻过的容器」（拿到过东西的 + 亲眼看到空的），报告只认这个数；
 *   · spurnedKeys 记「已经够了、当场跳过」的货色（按 fullType 去重，跨回合跨地点共用），
 *     所以「0 卡调味品 / 多余布条」被拦下几次，报告里能如实说一个数。
 */
function* lootPhase(ctx, cfg) {
  const abortOnThreat = cfg.abortOnThreat;
  let idx = cfg.idx || newLootIndex(cfg.grades);
  let zone = String(cfg.zone === undefined || cfg.zone === null ? "" : cfg.zone);
  const maxTakes = MAX_TAKES_CAP;
  const stopTakes = Math.max(1, Math.min(MAX_TAKES_CAP, Math.round(num(cfg.maxTakes, 8))));
  const maxWeight = num(cfg.maxWeight, 8);
  const budget = Number.isFinite(Number(cfg.budget)) ? Number(cfg.budget) : maxWeight;
  const takes = cfg.takes || {};
  const badBoxes = cfg.badBoxes || {};
  const seenBoxes = cfg.seenBoxes || null;
  const lost = cfg.lost && typeof cfg.lost === "object" ? cfg.lost : { count: 0, code: "" };
  const already = Math.max(0, Math.round(num(cfg.taken, 0)));
  const stats = { seen: 0, unfit: 0, empty: 0, work: 0, calls: 0, rounds: 0, spurned: 0 };
  /**
   * 这一趟已经拿过的货色（fullType / 名字，和 lib.loot.candKeyOf 同一个粒度）。
   * 背包穿上之后就变成 equipped，若同一趟里又被挑出来一次，会白走一趟、
   * 还会对一件穿在身上的东西再发一次搬运 —— 所以拿过就记下，同名的这一趟不再碰。
   */
  const selected = {};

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
  let noGrowth = 0;
  let lastCarried = carried;
  const maxRounds = Math.min(MAX_LOOT_ROUNDS, Math.max(4, (stopTakes - already) * 2 + 4));

  /** 记一次意图被拒；返回 true 表示该收工了（桥不会自己好起来）。 */
  const refused = (result) => {
    if (!isIntentLost(result, ctx.raw() || {})) return false;
    recordLost(lost, resultText(result));
    lostHere += 1;
    return lost.count >= LOST_LIMIT;
  };

  while (rounds < maxRounds && already + taken < stopTakes) {
    rounds += 1;
    stats.rounds = rounds;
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

    const floorNow = finiteOf(num(state.z, 0));

    // 换了楼层（楼梯上下）：这不是同一片屋子了 —— 扫描索引换一份新的。
    // 不换的话，上一层的容器账会一直拖在身上（used 涨满之后新楼层一本也登不进来，上层就永远是空的）。
    const zoneKey = String(floorNow);
    if (zone === "") zone = zoneKey;
    else if (zoneKey !== zone) {
      idx = newLootIndex(idx.grades || cfg.grades);
      zone = zoneKey;
    }

    // ① 同步扫描表（协程，每 SCAN_BOXES_PER_RESUME 本让出一次）。
    yield* syncBoxes(ctx, idx, cfg.lootRadius, floorNow);

    // ② 挑这一轮的候选（协程，每 SCAN_ITEMS_PER_RESUME 件让出一次）。
    const round = yield* collectTargets(ctx, idx, {
      radius: cfg.lootRadius,
      carried: carried,
      budget: budget,
      maxWeight: maxWeight,
      badBoxes: badBoxes,
      seenBoxes: seenBoxes,
      floor: floorNow,
      stats: stats,
      round: rounds,
      spurnedKeys: cfg.spurnedKeys
    });

    if (round.out.length === 0) {
      // 视野内每一本都翻到底了 → **这一片**没东西了，交给调用方去楼里走（或离屋）。
      if (round.allReached) break;
      // 这一轮没收获、负重也没涨：连着两轮都是这样就是死循环（能挑的都挑过了），必须收。
      if (Math.abs(carried - lastCarried) < 1e-6) noGrowth += 1;
      else noGrowth = 0;
      lastCarried = carried;
      if (noGrowth >= 2) break;
      continue;
    }

    // ③④ 逐个候选：走过去、搬一件；搬成一件就是这个 resume 的硬边界（下一个 resume 再做下一件）。
    let tookOne = false;
    for (let pickIndex = 0; pickIndex < round.out.length; pickIndex += 1) {
      const pick = round.out[pickIndex];
      const itemId = pick.item.id;
      const name = String(pick.item.name || pick.item.fullType || "东西");
      const label = GRADE_LABEL[pick.grade] || "";
      const boxKey = String(pick.box.containerKey);
      const takeKey = String(pick.item.fullType || pick.item.name || itemId);

      // 这一趟已经拿过的货色不再拿第二次（背包穿上之后它就变成 equipped 了）。
      if (selected[takeKey] === true) continue;

      // 太远就先走过去。走不过去有两种完全不同的原因，必须分开记：
      //   真的够不到 → 这个容器记下跳过（真的白跑一趟）；
      //   桥根本不接指令 → 一个容器都不拉黑，单独计数。
      if (pick.distance > REACH) {
        const boxZ = Number.isFinite(Number(pick.box.z)) ? Number(pick.box.z) : num(state.z, 0);
        const approach = yield ctx.call("nav_approach", {
          x: Number(pick.box.x),
          y: Number(pick.box.y),
          z: boxZ
        });
        if (!approach || approach.ok !== true) {
          if (isIntentLost(approach, ctx.raw() || {})) {
            yield ctx.emit("指令被拒，这不算够不到", "warn");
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
          bridgeOut = false;
          tookOne = false;
          misses = MISS_LIMIT; // 让外层也停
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
        // 只有游戏暂停才算「搬运被桥耽误」；armed 与否不影响一次性搬运是否落地。
        if (bridgeDown(after)) {
          recordLost(lost, "搬运动作没落地（游戏暂停）");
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
      tookOne = true;
      carried = num((after.state || {}).inventoryWeight, carried + pick.weight);
      taken += 1;
      takes[pick.grade] = num(takes[pick.grade], 0) + 1;
      selected[takeKey] = true;
      // 这本容器已经给了东西：这一趟不再回头（下一件去别的箱子找），并记成「真的翻过」。
      if (idx.takes && idx.takes.perContainer) idx.takes.perContainer[boxKey] = true;
      if (seenBoxes) seenBoxes[boxKey] = true;
      yield ctx.emit("+1 " + name + (label ? "（" + label + "）" : ""), "gain");

      // 捡到背包：穿上（wear_item），身上已背着包时只在严格更大的情况下才换。
      // 背包是穿在身上的容器，不是手里的家伙 —— 这里绝不许走 equip_weapon 那条分支。
      if (pick.grade === "bag") {
        yield* swapBagIfBetter(ctx, pick.item, itemId, name, after);
      }

      // 捡到能打的近战武器：**先比分数再决定要不要换手**，绝不许把更好的换下来。
      // 判据只认 lib.weapon.meleeScore（候选和 state.equippedWeapon 走同一个函数），
      // 手头空着才无条件握上；打平、更差、或两侧数据不齐就留在包里，并说清为什么。
      if (pick.grade === "weapon") {
        yield* swapWeaponIfBetter(ctx, pick.item, itemId, name, after);
      }
      break; // 搬成一件就交回控制权，下一回合再来
    }

    if (bridgeOut) break;
    if (misses >= MISS_LIMIT) break;
    if (!tookOne) {
      // 这一轮一件都没搬成（够不到 / 被拒）：靠 noGrowth 兜住死循环。
      if (Math.abs(carried - lastCarried) < 1e-6) noGrowth += 1;
      else noGrowth = 0;
      lastCarried = carried;
      if (noGrowth >= 3) break;
      continue;
    }
    noGrowth = 0;
    lastCarried = carried;
    if (already + taken >= stopTakes) break;
  }

  // 收尾报告里要能看到「这一轮到底干了多少活」—— 超预算时的第一手读数。
  stats.calls = num(stats.calls, 0);
  stats.rounds = rounds;

  return {
    taken: taken,
    carried: carried,
    rounds: rounds,
    stats: stats,
    idx: idx,
    aborted: aborted,
    threat: threat,
    full: full,
    leftEarly: leftEarly,
    bridgeOut: bridgeOut,
    lostHere: lostHere,
    spurned: num(stats.spurned, 0),
    maxTakes: maxTakes
  };
}

export function* run(params, ctx) {
  const options = params || {};
  // 参数一律夹在硬上界里：谁传个 999 进来，都不许把循环拖成无底洞。
  const maxDist = Math.max(4, num(options.maxDist, DEFAULT_MAX_DIST));
  const maxLegs = Math.max(1, Math.min(MAX_LEGS_CAP, Math.round(num(options.maxLegs, DEFAULT_MAX_LEGS))));
  const maxBuildings = Math.max(1, Math.min(MAX_BUILDINGS_CAP, Math.round(num(options.maxBuildings, DEFAULT_MAX_BUILDINGS))));
  const lootRadius = Math.max(4, Math.min(MAX_LOOT_RADIUS_CAP, num(options.lootRadius, DEFAULT_LOOT_RADIUS)));
  const maxTakes = Math.max(1, Math.min(MAX_TAKES_CAP, Math.round(num(options.maxTakes, 8))));
  const exploreLegs = Math.max(1, Math.min(EXPLORE_LEGS_CAP, Math.round(num(options.exploreLegs, DEFAULT_EXPLORE_LEGS))));
  const ratio = lib.clamp(num(options.maxWeightRatio, 0.85), 0.1, 1);
  const abortOnThreat = options.abortOnThreat !== false;

  const first = ctx.raw() || {};
  const startState = first.state || {};
  const startMaxWeight = num(startState.maxWeight, 8);
  // 背包会把负重上限抬上去，所以这两个数不是常量：每一轮都回读，抬了就当场重算预算。
  let maxWeight = startMaxWeight;
  let budget = Math.max(0.5, maxWeight * ratio);
  let carried = num(startState.inventoryWeight, 0);

  const takes = { bag: 0, weapon: 0, food: 0, water: 0, medical: 0, condiment: 0 };
  const badBoxes = {};
  /** 实际翻过的容器：拿到过东西的 + 亲眼看到是空的。报告里的「翻过几个柜子」只认这个。 */
  const seenBoxes = {};
  /**
   * 「已经够了、当场跳过」的货色（按 fullType 去重，全趟共用一份）。
   * 0 卡调味品和多余碎布条被拦下几次，报告里要能如实说一个数 —— 它们是这一版修的那两笔账。
   */
  const spurnedKeys = {};
  /** 全趟共用的档位记忆表：同一件东西（按容器 + 名字）一趟只跑一遍 gradeOf 的正则。 */
  const grades = newGradeMemo();
  /** 当前这个地点的扫描索引：进屋就换一份新的，换楼层也换一份 —— 表不会跨楼累积。 */
  let index = newLootIndex(grades);
  /** 整个技能共用一份「意图被拒」的账：丢了第几次、最后一次的原文。 */
  const lost = { count: 0, code: "" };
  let taken = 0;
  let spurnedCount = 0;
  let buildings = 0;
  let emptyBuildings = 0;
  let shallowBuildings = 0;
  let emptyBoxes = 0;
  let seen = 0;
  let unfit = 0;
  let roundsTotal = 0;
  let workTotal = 0;
  let zonesTotal = 0;
  let legsLast = 0;
  let walkedLast = 0;
  let huntFailed = false;
  let huntVerdicts = {};
  let phaseRounds = 0;

  /**
   * 「搜了几栋楼」那句话 —— 空楼与「只翻了个角」必须分开说：
   * 只有真的在楼里走满了预算点（或再没有一扇新门可去）却什么都没拿到，才算空。
   */
  const buildingText = (count) => {
    const tags = [];
    if (emptyBuildings > 0) tags.push(emptyBuildings + " 栋走遍了确实空");
    if (shallowBuildings > 0) tags.push(shallowBuildings + " 栋只翻了个角");
    return "搜了 " + count + " 栋楼" + (tags.length > 0 ? "（" + tags.join("，") + "）" : "");
  };

  /** 报告里「实际翻过几个柜子」那一句。 */
  const flippedText = () => {
    const flipped = Object.keys(seenBoxes).length;
    if (flipped <= 0) return "";
    return "翻过 " + flipped + " 个柜子" + (emptyBoxes > 0 ? "（其中 " + emptyBoxes + " 个是空的）" : "");
  };

  // 出发前先看桥：只有游戏暂停（control.paused）才算硬停。
  // armed = false 只说明 cerebellum 没抓着方向盘 —— 一次性意图照样被接受。
  if (bridgeDown(first)) {
    yield ctx.emit("身体动不了，先如实收队", "warn");
    return ctx.done(refusalText(first, null));
  }
  if (armedHint(first) !== "") yield ctx.emit(ARMED_ONLY_HINT, "warn");

  // 出发前就看一眼：已经贴上来了就不进楼。
  const gate = abortOnThreat ? threatOf(first) : null;
  if (gate) {
    yield ctx.emit("有僵尸，撤", "warn");
    return ctx.done(threatText(gate, 0, takes));
  }

  while (buildings < maxBuildings) {
    // 这一栋楼的「已经走进去过的区域」和「已经走过的方位」——换楼就清空。
    const visitedZones = {};
    const dirTallies = {};

    if (!insideOf(ctx.raw() || {})) {
      // 不在屋里：先找楼。只有确认在室外才会走到这里（离屋那一步负责验收）。
      const hunt = yield* huntEntrance(ctx, {
        abortOnThreat: abortOnThreat,
        maxDist: maxDist,
        maxLegs: maxLegs,
        takes: takes,
        lost: lost,
        index: index
      });
      legsLast = num(hunt.legs, 0);
      walkedLast = num(hunt.walked, 0);
      if (hunt.aborted) {
        yield ctx.emit("有僵尸，撤", "warn");
        return ctx.done(hunt.text);
      }
      // 桥根本不接指令：这既不是「附近没楼」也不是「门窗不通」，如实说身体动不了。
      if (hunt.bridgeOut) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(hunt.text || lostText(lost, ctx.raw()));
      }
      if (!hunt.used && hunt.inside !== true) {
        huntVerdicts = (hunt && hunt.verdicts) || {};
        huntFailed = true;
        break;
      }
      buildings += 1;
      carried = num(((ctx.raw() || {}).state || {}).inventoryWeight, carried);
      // 换了地点：扫描索引与入口缓存全部重来（表不跨楼累积，也是单次 resume 上界的一部分）。
      index = newLootIndex(grades);
      if (hunt.used) {
        const byWindow = kindOf(hunt.used) === "window";
        yield ctx.emit(byWindow ? "翻窗进屋，开始翻柜子" : "从门进屋，开始翻柜子", "act");
      } else {
        yield ctx.emit("已经在屋里，从眼前这片开始翻", "act");
      }
    } else {
      // 本来就在屋里：这也算进了第 buildings + 1 栋楼。
      buildings += 1;
      index = newLootIndex(grades);
      if (buildings === 1) yield ctx.emit("已经在屋里，从眼前这片开始翻", "act");
    }

    // ── 这一栋楼的账：从进门那一刻起算，「这栋空不空」只认下面这几个数 ──
    const takenAtStart = taken;
    const lostAtStart = num(lost.count, 0);
    let newZones = 0;          // 楼里真正走进去过的新区域（探索点）
    let fullHere = false;      // 因为背不动而收手（不是楼里没东西）
    let leftTheBuilding = false;
    let exploreExhausted = false; // 楼里的路走遍了（预算用完 / 再没有新门可去）
    let exploreStalls = 0;

    phaseRounds = 0;
    for (let pass = 0; pass < MAX_PHASE_ROUNDS; pass += 1) {
      phaseRounds += 1;
      const zoneNow = String(floorOf(ctx.raw() || {}, 0));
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
        seenBoxes: seenBoxes,
        lost: lost,
        grades: grades,
        idx: index,
        zone: zoneNow,
        spurnedKeys: spurnedKeys
      });
      // lootPhase 可能在楼梯上换了楼层、换了一份新扫描表：把它交回来接着用。
      index = loot.idx || index;

      taken += loot.taken;
      carried = loot.carried;
      roundsTotal += loot.rounds;
      workTotal += num(loot.stats && loot.stats.work, 0);
      emptyBoxes += num(loot.stats && loot.stats.empty, 0);
      seen += num(loot.stats && loot.stats.seen, 0);
      unfit += num(loot.stats && loot.stats.unfit, 0);
      spurnedCount += num(loot.spurned, 0);
      if (loot.full === true) fullHere = true;

      // 背包穿上之后负重上限会变：当场回读，后面的软预算 / 硬线 / 收工判据全按新的算，
      // 同一趟里新腾出来的负重立刻能用（不必等到下一趟）。
      const nowMax = num((((ctx.raw() || {}).state) || {}).maxWeight, maxWeight);
      if (nowMax > maxWeight + 0.05) {
        maxWeight = nowMax;
        budget = Math.max(0.5, maxWeight * ratio);
      }

      if (loot.aborted) {
        yield ctx.emit("有僵尸，撤", "warn");
        return ctx.done(threatText(loot.threat, taken, takes));
      }

      // 桥根本不接指令：这一栋既不是空的，也不该在这里编故事，直接如实收工。
      if (loot.bridgeOut) {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(lostText(lost, ctx.raw()));
      }

      // 搬成东西了：接着在这片屋里翻（同一个区域，不用走）。
      if (loot.taken > 0) continue;

      // 一件都没搬成 = **这一片**翻空了。人还在楼里吗？
      if (!insideOf(ctx.raw() || {})) {
        leftTheBuilding = true;
        break;
      }

      /* ══ 楼内逐点探索：绝不把「这一片没柜子」当成「这栋楼是空的」══════
       * 这一步是上一版的核心：containers 快照只有几格、也不带房间名，
       * 所以「楼里还有没有东西」只能靠在楼里实际走一遍来回答。
       * 每调用一次 explorePhase 最多走一个点（到下一扇能过的门跟前，或朝开阔处走一段），
       * 然后回到这里重新读快照、重新翻柜子。 */
      const walk = yield* explorePhase(ctx, {
        visited: visitedZones,
        dirVisited: dirTallies,
        legsLeft: exploreLegs - newZones,
        maxDist: Math.max(maxDist, EXIT_RADIUS)
      });

      if (walk && walk.lost === true) {
        // 桥根本不接指令：这不算「楼里没东西」，也不算「走不动」，单独计数。
        recordLost(lost, walk.code);
        yield ctx.emit("指令被拒，这不算楼里没东西", "warn");
        if (lost.count >= LOST_LIMIT) return ctx.done(lostText(lost, ctx.raw()));
        exploreStalls += 1;
        if (exploreStalls >= EXPLORE_STALL_LIMIT) {
          exploreExhausted = true;
          break;
        }
        continue;
      }

      if (walk && walk.ok === true) {
        newZones += 1;
        zonesTotal += 1;
        exploreStalls = 0;
        continue; // 到了新区域：下一轮重新读快照再翻
      }

      const why = String((walk && walk.reason) || "stalled");
      if (why === "budget" || why === "nogate") {
        exploreExhausted = true;
        break;
      }
      if (why === "outside") {
        // 走一段走到了楼外：这一栋到此为止（leaveBuilding 会看到已经在外头）。
        leftTheBuilding = true;
        break;
      }
      // unreachable / stalled：这一处走不进去，换下一处；连续两处推不动就认走遍了。
      exploreStalls += 1;
      if (exploreStalls >= EXPLORE_STALL_LIMIT) {
        exploreExhausted = true;
        break;
      }
    }

    // ── 这栋楼算不算空：「走遍了还没东西」才算，绝不拿快照半径当判据 ──
    const tookHere = taken - takenAtStart;
    const lostHere = num(lost.count, 0) - lostAtStart;
    if (tookHere === 0 && fullHere !== true && lostHere === 0 && !leftTheBuilding && phaseRounds > 0) {
      const walkedBudget = newZones >= exploreLegs;
      const nothingLeftToSee = newZones > 0 && exploreExhausted;
      if (walkedBudget || nothingLeftToSee) emptyBuildings += 1;
      else shallowBuildings += 1;
    }

    // 拿够了 / 背不动了 / 进屋次数到顶：到此为止。
    if (taken >= maxTakes) break;
    if (carried >= maxWeight - 1e-6) break;
    if (buildings >= maxBuildings) break;

    // 这一栋走遍了 —— 先离屋，再决定要不要接着找下一栋。这一步不许跳过。
    if (!insideOf(ctx.raw() || {})) {
      legsLast = 0;
      walkedLast = 0;
      continue;
    }
    const exit = yield* leaveBuilding(ctx, { radius: Math.max(maxDist, EXIT_RADIUS), lost: lost });
    if (!exit.ok) {
      // 桥根本不接指令时「出不去」是假的：身体根本没动过，别诬告这栋楼。
      if (exit.how === "bridge") {
        yield ctx.emit("指令被拒，身体动不了", "warn");
        return ctx.done(lostText(lost, ctx.raw()));
      }
      const here = posOf(ctx.raw() || {});
      const detail = takenText(takes);
      const got = detail !== "" ? "，拿走 " + taken + " 件（" + detail + "）" : "";
      const flipped = flippedText() !== "" ? "，" + flippedText() : "";
      const lostNote = lost.count > 0 ? "，意图丢失 " + lost.count + " 次" : "";
      // 到底是哪一种进不去，原样交给观众：门锁着没钥匙该换楼，门窗全被钉死等撬棍。
      const why = failureText(exit.verdicts || {});
      const tail = why !== "" ? "被堵在屋里出不去（" + why + "）" : "被堵在屋里出不去";
      return ctx.done(
        buildingText(buildings) + got + flipped + lostNote + "，" + tail +
          "，人在 (" + Math.round(here.x) + ", " + Math.round(here.y) + ")"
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

  const searched = buildings > 0 ? buildingText(buildings) : "一栋楼都没进";
  const parts = [searched];
  if (zonesTotal > 0) parts.push("楼里走了 " + zonesTotal + " 个点");
  if (roundsTotal > 0) parts.push("翻了 " + roundsTotal + " 轮");
  parts.push(took);
  const flipped = flippedText();
  if (flipped !== "") parts.push(flipped);
  if (seen > 0 && unfit >= seen) parts.push("看到 " + seen + " 件但都装不下");
  // 被这两条判据拦下的货色：0 卡调味品、多余的碎布条 —— 它们不再占配额，报告里要有这个读数。
  if (spurnedCount > 0) parts.push("没拿 " + spurnedCount + " 种已经够了的（0 卡调味品 / 多余布条）");
  if (armed(ctx.raw() || {})) parts.push("手上有家伙");
  // 背上有没有包、负重上限动没动，如实写出来 —— 这是这一趟最该看的那两个数。
  const bagNow = bagLabelOf(ctx.raw() || {});
  const wornNow = wornBagItemOf(ctx.raw() || {});
  if (bagNow !== null) parts.push("背着 " + bagNow);
  else if (wornNow !== null) parts.push("背着 " + String(wornNow.name || wornNow.fullType || "背包"));
  if (maxWeight > startMaxWeight + 0.05) {
    parts.push("负重上限 " + startMaxWeight.toFixed(1) + " → " + maxWeight.toFixed(1));
  }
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
  // 意图丢失的次数一律如实写出来，一次都不许藏 —— 这是「桥到底接不接指令」的体温计。
  if (lost.count > 0) parts.push("意图丢失 " + lost.count + " 次");
  if (taken >= maxTakes) parts.push("拿够了");
  else if (carried >= maxWeight - 1e-6) parts.push("背不动了");
  else if (buildings >= maxBuildings) parts.push("进屋次数到顶");
  if (workTotal > 0) parts.push("看过 " + workTotal + " 件");
  parts.push("负重 " + carried.toFixed(1) + "/" + maxWeight);

  return ctx.done(parts.join("，"));
}
