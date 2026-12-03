/**
 * 安全反射。4Hz 跑一次，另外每个 syscall 之前再跑一次。
 * `interrupt: true` 意思是：把手上正在跑的协程停下，这件事先办。
 *
 * ═══ 本版前提更正（Bridge 0.7.6 起，第 33 代）═══════════════════════════════
 * 出生默认穿着标准衣裤、袜子和鞋。实测本世代现场：
 *   · state.shoesCondition = 24/24、state.barefoot 不是 true；
 *   · inventory 里 Base.Shoes_Random（bodyLocation base:shoes）equipped = true；
 *   · injuries 里 Foot_L / Foot_R 都没有伤。
 * 也就是说「开局必赤脚、第一件事先去找鞋」这条旧前提**已经不成立**。
 * 本文件据此把「赤脚」整条链路降级成**兜底**：
 *   ① 鞋槽有数值且 > 0 → 这一帧**一次都不走赤脚分支**：
 *      不派 find_shoes、不把 run 改成 false、不把一趟压成 20 格分段、不写 foot_worn_note；
 *   ② 赤脚分支只在鞋**磨穿**（shoesCondition ≤ 0）或**脱落**（shoesCondition === null）
 *      之后才启用 —— 下面第 21–27 条写的全是「磨穿之后怎么保命」，不是开局规则；
 *   ③ 数据缺失（shoesCondition 与 state.barefoot 都没有）一律按「有鞋」处理：
 *      缺数据不许凭空把人降成慢走（第 18 / 23 代吃过这条的反面）。
 * 判据只有一处：barefootNow()。所有赤脚相关的分岔都只读它，谁都不许自己再判第二次。
 *
 * ── 本版修的账：背包里「有水」只许有一个口径（第 34 代）────────────────
 * 现场：扫街一趟报「水 3 件」，其中两件是漂白剂（Base.Bleach）和
 * 染发剂（Base.HairDyeCommon），两件都标着 fluid.poisonous = true。lib/value.js 早就把
 * 毒液判死了（isToxicFluid），但**本文件里还留着第二套判据**：supplyOf 里一句
 * `Number(fluid.amount) > 0` 就算「有水」，毒液、脏水一概不看。后果是渴了照样派
 * eat_drink，技能上桌一清点才发现能喝的 0 件 —— 白跑一趟，最坏是把漂白剂当水喝。
 *
 * 现在本文件不再自己判「能不能吃 / 能不能喝」，口径只有一份，在 lib/value.js：
 *   · 能吃 = lib.isEdibleFood  —— 有 food 字段且安全（生肉、腐烂、发焦、有毒一律不算）；
 *   · 能喝 = lib.isDrinkItem   —— 没有 food 字段、装着实实在在能喝的液体（毒液、空瓶不算）；
 *   · equipped === true 的东西仍然排除（穿在身上的衣物不可能拿来吃喝）；
 *   · lib 里取不到函数时才退回**本地兜底**，而兜底也必须带毒液判断
 *     （localToxicFluid）—— 兜底少一条，就等于又埋了同一颗雷。
 * 顺带把 supplyOf 改成真正按需：只有饥渴数值真的过线那一帧才清点背包，
 * 平时这一帧连一次库存遍历都不做（原本是无条件调用的）。
 *
 * ── 本版修的账：血量读不到就当成 0 血（第 35 代）──────────────────────
 * 病原与 reflex/tactics.js 第 20 代是同一个病，只是换了文件、换了入口：
 * perception/view.js 里 `vitals.health = lib.roundNumber(state.bodyHealth)`，
 * 而 roundNumber(null) === 0 —— 原始数据一缺 bodyHealth，投影层给出的正是一个
 * 完美的「血 0」，而且 Number.isFinite(0) 为真，于是本文件所有 isFinite 保护
 * 全部形同虚设。后果有两条：
 *   ① lowHealth（≤ CRITICAL_HEALTH 40）立刻为真，12 格内有僵尸就每帧下发
 *      low_health_escape 全速逃离；
 *   ② 僵尸伸手可及时还会命中 ESCAPE_OVERRIDE_HEALTH（≤ 15），
 *      去抢一具正在挥砍的身体（meleeGate 的濒死例外同样被这个假 0 骗开放行）。
 * → 一、stepInner 开头那句 `Number(vitals.health)` 换成 healthStrict(view, raw)；
 *   二、healthStrict 里投影层给出的 **0** 必须由 raw 里的真 0 字段背书才采信，
 *      否则继续往 raw.state.bodyHealth → raw.state.health 回退，全取不到返回 null；
 *   三、null 的语义是「不知道」，一律按「不濒死、不逃」处理：
 *      ESCAPE_OVERRIDE_HEALTH、low_health_escape、runBlocked 里那条
 *      health ≤ PANIC_HEALTH 全部显式要求 health !== null 才可能成立 ——
 *      逃生与抢身体的例外一个字都没有放宽；
 *   四、healthDropping / noteHealth 本来就自带 isFinite 闸门，一个字都没动；
 *      没有改任何常量数值，没有改四条老硬闸门，没有新增每帧遍历
 *      （healthStrict 只是几次字段读取）。
 *
 * ── 本版修的账：血量**单位**也只剩一个口径（第 39 代）──────────────────
 * 第 35 代把「假 0」堵住了，但那条链的最后一级仍然写着一句「有数字就用」——
 * 而这两个字段的单位根本不是一回事。现场铁证：
 *   · state.bodyHealth = 100 —— 0–100 的**点数**刻度（0 就是死）；
 *   · state.health     = 1   —— 0–1 的**比例**刻度。
 * 平时 bodyHealth 在，这条链第一级就命中，看不出来。可只要 bodyHealth 整个字段
 * 缺失、只剩 state.health = 0.62，链的最后一级就把「0.62 分的血」当成「0.62 血」：
 *   · lowHealth（≤ 40）→ 真；
 *   · ESCAPE_OVERRIDE_HEALTH（≤ 15）→ 真（僵尸伸手可及时就去抢一具正在挥砍的身体）；
 *   · panicHealth（≤ 25）→ 真（连吃喝都不做）。
 * 也就是「六成血」被读成「快死了」，全套逃生 / 抢身体的例外被一个比例值误触。
 * 更糟的是这已经是**第三次同源缺陷**：reflex/tactics 第 20 代的 healthOf、
 * 本文件第 35 代的 healthStrict，两处各有一份逐字相同的取值链。
 * → 一、取值链与单位消歧**只留一份**：lib/value.js 的 `healthPointsOf(raw, view)`。
 *      规则写在那里（v > 0 且 v ≤ 1 → 乘 100；v > 1 → 原样点数；v === 0 → 仍是 0）；
 *   二、healthStrict 现在只做转交（三行），**本文件不再持有第二份链**：
 *      lib 缺一块时返回 null（「不知道」）—— 缺数据只许保守，绝不许在这里再抄一份；
 *   三、本帧行为一个数值都没变：现场 bodyHealth = 100 走第一档，结果仍是 100；
 *      阈值常量、逃生例外、抢身体例外、四条老硬闸门一个字都没动。
 *
 * ── 底线清单（每条都是现场真出过事的）──────────────────────────────
 *  1) 僵尸贴身 → 立刻跑，方向/落点/开关全部取自 lib.flee（扁平导出：lib.action）。
 *  2) 跑不动（撤离刚被驳回） → 换成脱身姿态，别拿同一个动作反复撞墙。
 *  3) 流血且真的安全（8 格外）+ 身上有敷料 → 包扎。没有敷料就别白下令。
 *  4) 流血 + 一件敷料都没有 → 必须有一条真正能拿到布的路线在走。
 *  5) 正在找敷料（确实有一条搜索在跑）而真实威胁进了 4 米 → 放弃找，先跑。
 *     搜索根本没在跑时，这一条绝不许触发——第 7 代就是被它每 4Hz 抢走身体的。
 *  6) 血量见底时，「离僵尸远点」高于一切——前提是撤离真的走得成。
 *     第 35 代：这里的「血量见底」必须是一个真数字；health 为 null（不知道）时
 *     这一条不成立 —— 缺数据不许冒充濒死，也不许冒充健康。
 *     第 39 代：这个真数字的单位是 **0–100 点数**（healthStrict 保证），
 *     绝不会是 0–1 的比例值。
 *  7) 饥渴见底且有供应 → 自己吃喝（曾经饿到 0.25、渴到 0.24 而毫无反应）。
 *     「有供应」只认 lib/value 的 isEdibleFood / isDrinkItem —— 见上面那一节。
 *  8) 敷料快失效 → 换绷带（绷带寿命掉到 0 伤口会重新敞开）。
 *  9) 包扎这类动作进行中时，绝不抢身体：state.currentActions 非空就让路。
 * 10) 伤口已经不流血了，就别再拿「处理伤口」占着身体。
 * 11) 耐力见底时不许派找布料的活：那不是救人，是让人走两步就趴下。
 * 12) 绝不顶掉一条正在跑的 nav_* 意图（除非 pinned / meleeReachable）——
 *     第 6 代就是每 4 秒把自己派的 find_dressing 和长途 nav 互相顶掉，一步没走出去。
 * 13) 物理上撕不出布时不许派人去找布：直接进冷却，别再空转。
 * 14) 赤脚兜底：脚上有伤 → **只记录、只慢走，绝不打断**。
 *     鞋子完好（默认情形）时这一条整体不生效，barefootNow() 一帧都不会让它进门。
 * 15) 手上正在搬东西 / 握武器（ISInventoryTransferAction / ISEquipWeaponAction）时，
 *     除了「濒死 + 僵尸真的够得到」，任何分支都不许 interrupt。
 * 16) **引擎自己正在挥砍时，这一帧绝不许开口**。
 * 17) 派补给动作之前必须先问「现场真的还有布可拿」：lib.clothSourceCount 与
 *     lib.carriedDressingCount 都是 0 时，一帧都不许派、不许打断。
 * 18) 缺血但**不流血**的伤口也要管：见第 20 条。
 * 19) 赤脚兜底护脚只记账、只慢走，唯一允许的动作是安静地派一次 find_shoes。
 * 20) **「光脚磨伤 → 感染掉血」这条链的闸门**：
 *     state.injuries 里任何部位只要 bandaged === false 且满足
 *     （bleeding / bleedingTime > 0 / woundInfected / infected / health ≤ 10）之一，
 *     而背包或身上真的有可撕的衣物（lib.tearCandidateCount）或现成敷料，
 *     就主动派一次 make_bandage（手上已有敷料时派 bandage），
 *     **30 秒最多一次**，并且**永远用 interrupt:false 排队** ——
 *     绝不打断正在跑的 trek / wall_follow 这类赶路技能，只安静地排在它后面。
 *     注意：这一条看的是 injuries 本身，**不看有没有鞋** —— 有鞋也会被抓伤、被咬伤。
 * 21) 赤脚兜底：不必等脚磨出伤。只当 barefootNow() 为真时生效 ——
 *     身体闲下来的那一帧派一次 find_shoes，**60 秒一次、interrupt:false、
 *     绝不顶掉正在跑的 nav**，reason 固定写 barefoot_no_shoes。
 *     鞋子完好时 find_shoes 一次都不会被排进待办（第 33 代的前提更正）。
 * 22) 赤脚兜底且**附近没有真实威胁**、血量又 > 25 时，由 guard 下发的移动才降成慢走；
 *     只要真实威胁进了 ESCAPE_RUN_RANGE（14 格），runBlocked 一律为 false ——
 *     赤脚也允许跑，磨脚远不如被咬致命（第 24 代）。
 *     第 35 代：这里的「血量 > 25」同样只认真数字，null 时这一小句不成立。
 * 23) **赤脚兜底就是硬闸门**（第 23 代）—— 出口处统一执行（barefootGate），
 *     进门第一件事仍是 barefootNow()：有鞋直接原样放行，一个字段都不改：
 *     ① 只要真的赤脚，**任何** run:true 的意图一律不下发；
 *     ② 任何 dist > 20 格的 nav_head / nav_goto / nav_approach / trek 请求，
 *        出场时被压成 ≤ 20 格的分段慢走（目标沿方位缩到 20 格，动作名不变）；
 *     ③ 最近僵尸远于 8 格、且当前没有 find_shoes 在跑时，
 *        60 秒派一次 find_shoes{maxDist:40, enterBuildings:true}，**interrupt 恒为 false**。
 *     历史教训（保留）：早期几代**确实是**开局赤脚、shoesCondition 为 null，
 *     把 Base.Socks_Heavy（base:socks）穿上之后 barefoot 仍是 true —— 袜子不填鞋槽。
 *     「有鞋」只认鞋槽衣物（bodyLocation 含 shoes / boots），实现在 lib/barefoot.socksOnly。
 *     现在这套判据只服务「鞋磨穿之后还光着脚」的局面，不再是出生默认路径。
 * 24) 贴身逃跑（僵尸极近时撤离）与流血优先这两条硬闸门**仍然最高优先**：
 *     barefootGate 见到 flee 的标记（threatGuard:false 且 bleedGuard:false）原样放行。
 * 25) **撤离令永不被「护脚」降速**：任何带 threatGuard:false 且 bleedGuard:false 的动作，
 *     pace() / slowDownAction 一律原样放行，绝不把 run 改成 false。
 *     第 13 代的死因就是这条：血 86%→66% 的 8 分钟里每一次撤离都被降成慢走，
 *     僵尸以同样速度恒定吊在 4–6 米外反复打断动作，最后 4 只一起贴身致死。
 * 26) **「靠近」不再是打断理由** —— 出口处统一执行（guardInterrupts）：
 *     ① zombie_closing 只有在最近真实威胁 **< 2.5 格**、且**最近两帧距离差为负（真的在逼近）**
 *        时才允许 interrupt:true；**2.5–8 格之间一律 interrupt:false**；
 *     ② **救命动作豁免**：当前 intent 的 kind 含 bandage，或 state.currentActions 里有
 *        包扎 / 撕布类动作时，除「贴身 1.5 格且 targetsPlayer 为真」外绝不允许打断；
 *     ③ **打断冷却**：同一条 reason 打断过一次就记 raw.tick，3000ms 内不再重复打断；
 *     ④ zombie_at_arm / critical_melee_escape / 贴身濒死撤离 / 流血优先这四条老硬闸门
 *        **一个字都没动**，仍然最高优先，连冷却都不受约束。
 * 27) 僵尸伸手可及（lib.meleeContact）或被贴身（pinned）时，**任何**移动都必须保留
 *     run:true（这一条与赤脚无关，纯保命）。
 * 28) **抹布本身就是敷料**（第 32 代）—— 见 itemIsDressing：名字兜底认
 *     抹布 / 洗碗布 / 擦碗布 / 破布（DishCloth / DishTowel）；用光的不算。
 * 29) **搜刮让位给撤离** —— lootYieldStep：最近真实威胁 ≤ 10 格、且最近两帧距离差为负、
 *     而且身体跑的确实是搜刮 / 找鞋 / 找敷料类技能时，一律 interrupt:true，
 *     换成一条真正拉开距离的 nav_goto；包扎 / 撕布 / 赶路各走自己的闸门，绝不误伤。
 * 30) 第 33 代起：**赤脚不再是一条「待办」，而是一条「故障恢复」**。
 *     鞋在脚上（shoesCondition > 0）时，找鞋这件事在 guard 里等于不存在。
 * 31) **供给判据只有一份**（第 34 代）：能不能吃 / 能不能喝一律问 lib/value，
 *     本文件不许再写 `fluid.amount > 0` 这种「液体 = 水」的默认值。
 * 32) **血量判据也只有一份**（第 35 代 / 第 39 代）：凡是拿 health 做比较的地方一律走
 *     healthStrict(view, raw)，null 表示「不知道」，只许按「不濒死、不逃」处理，
 *     绝不许把任何逃生 / 抢身体的例外放宽一格。
 *     第 39 代起这份判据的**实现**也搬到 lib/value.healthPointsOf —— 取值链与单位消歧
 *     全仓只有一份（0–100 点数口径），本文件只转交，不再持有第二份链。
 *
 * ── 鞋子完好时（默认情形）guard 做什么、不做什么 ────────────────────
 *   做：跑药、包扎、吃喝、搜刮、撤离、近战保护、落地保护、搜刮让位，一条都不少。
 *   不做：不派 find_shoes；不把 run 改 false；不把一趟压成 20 格；
 *         不写 foot_worn_note；不从「赤脚」推出任何 reason。
 *
 * ── 兜底：鞋磨穿（≤ 0）/ 脱落（null）之后才允许什么 ─────────────────
 *   允许：慢走（run:false）≤ 20 格一段的分段赶路；进屋 / 翻箱 / 撕布 / 包扎；
 *         60 秒一次的 find_shoes（interrupt:false，只排队绝不顶人）；
 *         **真实威胁 14 格内时全力跑**，包括每次撤离；
 *         僵尸贴到身上的撤离与血 ≤ 25 时的逃命（逃跑硬闸门优先）。
 *   禁止：14 格内没有任何真威胁时还带 run:true；一次下发超过 20 格的移动；
 *         4Hz 连派找鞋；为了找鞋顶掉正在跑的 nav / trek / 挥砍；
 *         僵尸已经在 10 米内并且还在逼近时，继续一个一个点地翻箱子。
 *
 * ── 血债记录 ────────────────────────────────────────────────
 * 第 3 代：贴身 8 分钟被啃死。每帧下的逃跑令都不同（6 / 16 / 4 格，方向算法三套），
 *         4Hz 互相取消，位移永远被打断。→ 逃跑参数统一到 lib.flee。
 * 第 4 代：桥的导航护栏在 2.8 格内有站立僵尸时直接 nav_failed blocked_by_zombies，
 *         navGuard.interrupts 累计 108 次，18.56 格一步没走，人从 0.49m 被咬到 0。
 *         → 撤离必须 nav_goto + threatGuard:false / bleedGuard:false。
 * 第 6 代：把 nav_arrived 误判成撞墙（reason 里含 "nav"），刚跑到安全处就切脱身姿态站桩。
 *         → 判据统一交给 lib.navFailure。
 * 第 8 代：Jared Huey 双伤流血、零敷料，guard 只在有敷料时才下令，人一直流到差点死。
 *         → 新增「零敷料 → 主动去找」。
 * 第 10 代：撤离死锁 —— 先问「撤离还走成吗」（lib.escapeStalled）。
 * 第 11 代：粘性窗口把自己锁死 —— 窗口只认 bleeding 布尔、且不看耐力。
 * 第 12 / 13 代：流血时的「沉默」和「空转」一起治；物理上不可能成功时直接进冷却。
 * 第 14 代：赤脚跑步把脚磨烂了 → 赤脚 + 脚伤时所有移动一律慢走。
 * 第 15 / 16 代：恒真规则把身体抢成废人；斧头挥到一半被自己人拉走。
 * 第 17 代：身边的人被「自救」追着跑了 75 格 → 零布源时闭嘴。
 * 第 18 代：清点判据挂错地方（lib.dressing.xxx 是 undefined）→ 全改扁平取用。
 * 第 19 代：赤脚护脚闸门把人钉在街上 → 删除「走 40 格站定歇 5 秒」。
 * 第 21 代：整条处理链的门只认 bleeding，**不流血的感染伤口永远进不来**。
 * 第 22 代：找鞋的触发条件写成了「赤脚 + 脚上已经有伤」——太晚；16 格半径在荒地里是 0 双。
 * 第 23 代：赤脚只是一个**软**约束（只把 run 改 false），长腿照旧一次发下去；
 *         而且找鞋要求 bodyFree —— 长途 nav 一在飞，找鞋就永远排不上队；
 *         更糟的是「有鞋」的口径没把袜子踢出去。
 * 第 24 代：**护脚把逃生也一起护没了**。血 86%→66% 的 8 分钟里，每一次 flee 都被降成慢走；
 *         僵尸以同样速度吊在 5–6 米外反复打断动作，最后 4 只一起贴身致死。
 *         → 真实威胁 ≤ 14 格时 runBlocked 一律 false；撤离动作 pace() 原样放行。
 * 第 26 代：**一只僵尸在 4–7 米外「跟着」就把所有自救动作掐死**（bandage 连掐三次）。
 *         → 「靠近」要门槛：必须 < 2.5 格且两帧距离差为负；救命动作带豁免；打断冷却 3 秒。
 * 第 16 代（补记）：**身体一直在走，只是走的方向不是拉开** —— 全程在跑 sweep_area。
 *         → 新增 loot_yield_to_escape：真实威胁 ≤ 10 格且在逼近 → 当场掉头。
 * 第 32 代：**「没绷带」这句话说错了 —— 背包里三块抹布本来就当得了绷带**。
 *         → itemIsDressing 名字兜底补上抹布 / 洗碗布 / 擦碗布 / 破布。
 * 第 33 代：**Bridge 0.7.6 起出生自带衣裤鞋袜**，
 *         实测 shoesCondition = 24/24、鞋 equipped、两脚无伤。
 *         旧代码把「赤脚」判得比谁都积极：字段读不到就按赤脚走，
 *         于是鞋明明在脚上，也照旧被降速、被压 20 格、被排一条 find_shoes 待办。
 *         → ① 赤脚判据收敛到唯一一处 barefootNow()：鞋槽有值且 > 0 就是有鞋，
 *              赤脚分支整帧不跑（连脚伤扫描都不做）；
 *           ② 缺数据一律按「有鞋」处理，绝不凭空降速；
 *           ③ find_shoes 与 lib/barefoot 保留，但只服务「鞋磨穿 / 脱落」这一种局面；
 *           ④ 第 3–32 代的每一条保命硬闸门、出血链、搜刮让位一个字都没动。
 * 第 34 代：**「水 3 件」里两件是漂白剂和染发剂**。
 *         毒液判据早在 lib/value.js 修好了，可本文件的 supplyOf 还留着第二套：
 *         `fluid.amount > 0` 就算有水 → 渴了派 eat_drink → 技能上桌发现 0 件能喝。
 *         → ① 能吃 / 能喝一律问 lib.isEdibleFood / lib.isDrinkItem，本文件不再自判；
 *           ② 本地兜底保留，但必须带毒液判断（localToxicFluid）；
 *           ③ equipped === true 的仍排除；
 *           ④ supplyOf 改成按需调用：饥渴数值没过线的帧一次库存遍历都不做。
 * 第 35 代：**血量读不到就被当成 0 血** —— 这是 tactics 第 20 代那条
 *         `Number(null) === 0` 的同一个病，只是换了文件、换了入口：
 *         stepInner 开头一句 `Number(vitals.health)`，而投影层的 vitals.health
 *         是 lib.roundNumber(state.bodyHealth) 算出来的，roundNumber(null) === 0；
 *         原始数据一缺 bodyHealth，就得到一个漂亮的假 0，Number.isFinite(0) 还是真，
 *         本文件所有 isFinite 保护集体失效。于是 lowHealth(≤ 40) 立刻为真、
 *         12 格内有僵尸就每帧 low_health_escape 全速逃离；僵尸伸手可及时还会命中
 *         ESCAPE_OVERRIDE_HEALTH(≤ 15)，去抢一具正在挥砍的身体。
 *         → ① stepInner 改走 healthStrict(view, raw)；
 *           ② healthStrict 里投影层的 0 必须由 raw 背书，否则按
 *              raw.state.bodyHealth → raw.state.health 继续回退，全取不到返回 null；
 *           ③ null = 不知道 → 一律不濒死、不逃：ESCAPE_OVERRIDE_HEALTH、
 *              low_health_escape、runBlocked 的 health ≤ PANIC_HEALTH 全部显式
 *              要求 health !== null，逃生例外一格都没放宽；
 *           ④ healthDropping / noteHealth 自带 isFinite 闸门，一个字没动；
 *              常量数值、四条老硬闸门、meleeGate / pinned / 止血 / 补给 / 赤脚兜底
 *              的语义全部原样。
 * 第 39 代（本次）：**血量的单位被搞混了 —— 0–1 的比例值被当成了 0–100 的点数**。
 *         现场铁证：state.bodyHealth = 100（点数刻度）、state.health = 1（比例刻度）。
 *         第 35 代与 tactics 第 20 代都把链的最后一级写成「有数字就用」，
 *         于是 bodyHealth 一整个字段缺失、只剩 state.health = 0.62 时，
 *         「六成血」被读成「0.62 血」：lowHealth(≤ 40) 真、panicHealth(≤ 25) 真、
 *         ESCAPE_OVERRIDE_HEALTH(≤ 15) 也真 —— 全套逃生 / 抢身体的例外集体误触。
 *         这是第三次同源缺陷（tactics 第 20 代、本文件第 35 代、本次），
 *         病根就是「同一份链抄了两份，谁都没写单位」。
 *         → ① 取值链与单位消歧合并到 lib/value.healthPointsOf(raw, view)，全仓一份：
 *              v > 0 且 v ≤ 1 → 乘 100；v > 1 → 原样点数；v === 0 → 仍是 0；
 *              全取不到 → null；
 *           ② 本文件 healthStrict 改成三行转交，**不再持有第二份链**；
 *              lib 缺一块时返回 null（不知道），绝不在这里再抄一份；
 *           ③ 本帧行为零变化：现场 bodyHealth = 100 走第一档，结果仍是 100；
 *           ④ 阈值常量、四条老硬闸门、逃生 / 抢身体 / 近战让路 / 止血 / 补给 /
 *              赤脚兜底一个字都没动。
 */

/** 一只有多远才算可以停下来包扎 / 找敷料。 */
const TREAT_RANGE = 8;
/** 找敷料时，真实威胁进到这个距离就当场作废、先跑。 */
const ABORT_RANGE = 4;
/** 血量低于这个值、附近还有僵尸时，不包扎，先跑——前提是撤离真的走得成。 */
const CRITICAL_HEALTH = 40;
/** 血量低于这个值、附近还有僵尸时，连吃喝都不做。 */
const PANIC_HEALTH = 25;
/** 撤离被驳回多久之内算「刚刚撞过墙」，这时改换姿态而不是重复同一个动作。 */
const REJECT_WINDOW_MS = 2500;

/**
 * 饥渴过了这条线才考虑吃喝（第 7 条）。
 * 同一根线也决定「这一帧要不要清点背包」：没过线就一次遍历都不做。
 */
const VITALS_TRIGGER = 0.6;

/**
 * 逃生线（第 24 代）：真实威胁进到这个距离内，即便赤脚也不许被降成慢走。
 * 14 格是「已经在被追」的尺度：僵尸以人同速吊在 5–6 米外时，唯一能拉开距离的手段就是跑。
 * 磨脚远不如被咬致命。鞋子完好时这个数字根本用不上 —— 只有兜底分支会读它。
 */
const ESCAPE_RUN_RANGE = 14;

/**
 * 搜刮让位线（第 16 代）：真实威胁进到这个距离、而且真的在逼近时，
 * 手上任何「翻箱子 / 找鞋 / 找敷料」的活都必须当场放下，先拉开距离。
 *
 * 为什么是 10 而不是原来的 3 / 4：
 *   第 16 代的遥测里，僵尸从 20.6m 一路吊到 0.73m 用了 15 分钟，中间每一个瞬间
 *   离「贴脸」都还很远 —— 3 米、4 米这两条线永远踩不到，于是身体一直在一格一格地翻箱子，
 *   直到开始被咬。10 米是「这一带真的有人朝我来」还能掉头的最后一段距离。
 */
const LOOT_YIELD_RANGE = 10;

/**
 * 打断的四道闸门（第 26 代）。
 *   · ZOMBIE_CLOSING_RANGE = 2.5 —— 只有真威胁进到这个距离、**并且还在逼近**，才叫贴身；
 *   · ZOMBIE_NEAR_RANGE    = 8   —— 2.5–8 格之间只记账（zombie_near_no_interrupt），绝不打断；
 *   · POINT_BLANK_RANGE    = 1.5 —— 救命动作唯一的例外：贴身 1.5 格且 targetsPlayer 为真；
 *   · INTERRUPT_COOLDOWN_MS = 3000 —— 同一条 reason 打断过一次，3 秒内不再重复打断。
 */
const ZOMBIE_CLOSING_RANGE = 2.5;
const ZOMBIE_NEAR_RANGE = 8;
const POINT_BLANK_RANGE = 1.5;
const INTERRUPT_COOLDOWN_MS = 3000;

/** 上一次下发补给动作之后，这么久之内不重复下发（身体忙时才算数）。 */
const RETRY_MIN_MS = 12000;
/** 流血且零敷料持续这么久、身体又被别人占着，才值得把它抢过来（15 秒卡死保护）。 */
const SEARCH_ESCALATE_MS = 15000;

/** 粘性处理窗口：一旦判定撤离走不通，这么久之内不许任何撤离令把处理令顶掉。 */
const STICKY_TREAT_MS = 18000;
/** 窗口内重新下发处理令的最小间隔。 */
const TREAT_RETRY_MS = 12000;
/** 只有血量掉到这个值以下、并且僵尸真的够得到，才允许抢回身体逃跑。 */
const ESCAPE_OVERRIDE_HEALTH = 15;

/**
 * 搬东西 / 握武器这类「落地型」动作的保护时长。
 * 期间除了濒死贴身，任何分支都不许 interrupt；但挂过这么久还没完，
 * 就说明这条动作自己卡死了，不能再为它把整个 guard 静音。
 */
const LANDING_GRACE_MS = 12000;

/** 近战保护的四个数字。 */
const MELEE_GRACE_MS = 12000;
const MELEE_ESCAPE_HEALTH = 15;
const SURROUND_RANGE = 2.5;
const SURROUND_MIN = 2;
/** 只回看最近两条历史记录：更早的跟此刻手上的活无关。 */
const MELEE_RECENT_WINDOW = 2;
/** 4Hz 一帧约 250ms：拿不到毫秒时钟时，用桥的 frame 折算一个。 */
const FRAME_MS = 250;

/** 血量观测窗口：这么久之内血量有下降，才算伤口真的还在掉血。 */
const HEALTH_DROP_WINDOW_MS = 10000;
/** 血量下降多少才算「在掉血」。血量是 0–100 点数刻度，0.05 点已经是可见变化。 */
const HEALTH_DROP_EPS = 0.05;
/** 血量样本保留多久（比观测窗口略长，够 prune 就行）。 */
const HEALTH_HISTORY_MS = 12000;
/** 样本条数上限：4Hz × 12 秒 ≈ 48，留一倍余量。 */
const MAX_HEALTH_SAMPLES = 96;

/** 耐力下限：低于这个值不许派「找布料 / 撕衣服」这类要走路的活。 */
const MIN_ENDURANCE = 0.15;

/** 窗口内连续几次补给派发之后还没止血，就换一条完全不同的路。 */
const SEARCH_FAIL_LIMIT = 2;
/** 派发这条路走不通之后的冷却。 */
const SEARCH_COOLDOWN_MS = 45000;
/** 现场明明还有布、只是这一轮没奏效时的短冷却。 */
const MATERIAL_RETRY_COOLDOWN_MS = 12000;
/** 主动进屋搜刮的最小间隔：最后的补给路线，绝不能被 4Hz 重启。 */
const LOOT_RETRY_MS = 25000;
/** 判定「身边有没有可翻的容器」用的半径（格）。 */
const CONTAINER_RADIUS = 8;
/** 数「现场还能不能弄到布」时容器只算这个半径以内的（格）。 */
const CLOTH_SOURCE_RADIUS = 12;

/**
 * 感染 / 局部见底伤口（第 21 代）的两个数字。
 *   · PUTROID_LOW_HEALTH = 10 —— 部位局部 health 掉到这里就当作「必须包」；
 *   · PUTROID_RETRY_MS = 30000 —— 30 秒最多派一次，绝不 4Hz 重派；
 *   · 一律 interrupt:false 排队 —— 赶路（trek / wall_follow）比撕布重要。
 */
const PUTROID_LOW_HEALTH = 10;
const PUTROID_RETRY_MS = 30000;

/**
 * 找鞋（**兜底专用**，第 33 代重新定位）的三个数字。
 * 这套参数只在「鞋磨穿（shoesCondition ≤ 0）或脱落（null）」之后才会被读到；
 * 鞋在脚上（本世代默认）时 find_shoes 一次都不会被排进待办。
 * 历史依据（磨穿之后的现场）：这栋楼三处容器（货架、垃圾桶）翻遍只有一双厚袜，没有鞋；
 * 穿上 Base.Socks_Heavy（base:socks）之后 barefoot 仍是 true —— 袜子不填鞋槽。
 *   · SHOE_SEARCH_RADIUS = 40 —— 传给 find_shoes 的容器搜索半径（格）；
 *   · SHOE_RETRY_MS = 60000 —— 60 秒最多派一次，绝不 4Hz 重派；
 *   · SHOE_QUIET_RANGE = 8 —— 真实威胁进 8 米内就先跑，不谈找鞋。
 * 派发条件只剩两条：最近僵尸 > 8 格、且当前没有 find_shoes 在跑。
 * 刻意**不再要求 bodyFree** —— 长途 nav 一在飞，找鞋就永远排不上队（第 11 / 22 代的死因）。
 */
const SHOE_SEARCH_RADIUS = 40;
const SHOE_RETRY_MS = 60000;
const SHOE_QUIET_RANGE = 8;

/**
 * 赤脚兜底一趟最多走这么远（格）：超过就分段（第 23 代硬闸门）。
 * nav_head.dist、nav_goto / nav_approach 的落点、trek 的 targetX/targetY
 * 在出口处一律缩到 20 格以内，慢走，走完再发下一段。
 */
const BAREFOOT_LEG_CAP = 20;

/** 单帧位移超过这个值才算「真的走了一格」，噪声不算（只用来记账）。 */
const BAREFOOT_MOVE_STEP_MIN = 0.5;
/** 单帧位移上限：防止坐标跳变 / 传送把里程一次刷爆。 */
const BAREFOOT_MAX_STEP = 8;

/**
 * 能直接当敷料用的名字特征（引擎 medical.canBandage 之外的口子，与 lib 的清点同口径）。
 * 第 32 代：抹布（DishCloth）/ 洗碗布（DishTowel）本来就是能直接包伤口的布，
 * 和绷带、纱布、碎布条并列 —— 少这一档，背包里三块抹布就等于零敷料。
 */
const CLOTH_DRESSING_HINT =
  /bandage|bandaid|band-aid|adhesive|gauze|dish_?cloth|dish_?towel|hand_?towel|wash_?cloth|(^|[._\s])rag(s)?([._\s]|$)|绷带|创可贴|纱布|布条|碎布|抹布|洗碗布|擦碗布|破布/i;

/** 脚部伤口的部位名：Foot_L / Foot_R，也兼容 foot / Foot 之类写法。 */
const FOOT_PART_HINT = /^foot(_|$)/i;
/** 这几个标记任意一个为真，就是「脚上有伤」。 */
const FOOT_WOUND_FLAGS = ["scratched", "cut", "bitten", "deepWounded", "woundInfected", "infected"];

/** nav_* 意图的识别：kind / stance / 锚点任一像导航，就算身体正在走路。 */
const NAV_INTENT_HINT = /nav|goto|head|approach|enter|room|walk|move|flee|escape|travel|patrol/i;

/** 「战斗意图」的识别：身体正在打的仗，不许为「去找布」让路。 */
const COMBAT_INTENT_HINT = /combat|melee|attack|stance|fight|swing|defend|peel|aim/i;

/** 「补给类技能」的名字特征。dressing_search_abort 只有在真的跑着这类技能时才有意义。 */
const SUPPLY_SKILL_HINT =
  /find_dressing|make_bandage|house_raid|swap_bandage|treat_wounds|loot_matching|enter_and_loot|scavenge/i;

/**
 * 「赶路类技能」的名字特征（第 21 代）。
 * 这些技能正在跑的时候，感染闸门只许排队（interrupt:false），绝不许打断。
 */
const TRAVEL_SKILL_HINT = /trek|wall_follow|march|scavenge_run|sweep_area|grid_survey|entrance_hunt/i;

/**
 * 「找鞋技能」的名字特征（第 23 代）。
 * 已经在找鞋时绝不再派第二次 —— 60 秒的间隔不能被自己打破。
 * 第 33 代：这套特征只在赤脚兜底分支里被查询，鞋子完好时一次都不会命中。
 */
const SHOE_SKILL_HINT = /find_shoes|findshoes|shoe_hunt|shoes_hunt|find_footwear/i;

/**
 * 「搜刮 / 找鞋 / 找敷料类技能」的名字特征（第 16 代）。
 * 只认这些**可以不慌不忙做**的活：翻箱子、扫街、找鞋、找敷料。
 * 刻意不含 bandage / make_bandage / treat ——
 * 包扎与撕布是救命动作，第 26 代给过它们豁免，这一条绝不能把它们也一起掐掉。
 */
const LOOT_YIELD_SKILL_HINT =
  /sweep_area|find_shoes|findshoes|shoe_hunt|shoes_hunt|find_footwear|house_raid|enter_and_loot|loot_matching|scavenge_run|grid_survey|find_dressing/i;

/**
 * 「救命动作」的名字特征（第 26 代）。
 * intent.kind 含 bandage、或 state.currentActions 里有包扎 / 撕布类动作，
 * 这一帧就进入 treat_priority_hold：除贴身 1.5 格且 targetsPlayer 外绝不许打断。
 */
const TREAT_ACTION_HINT = /bandage|RipClothing|ISRip|rip_?cloth|make_bandage|tear_?cloth|treat|dressing/i;

/**
 * 「因为僵尸靠近才想跑」的理由（第 26 代）：只有这两条受距离 / 逼近两道闸门约束。
 * 第 16 代的 loot_yield_to_escape 自己在下发前就已判过「≤ 10 格且两帧距离差为负」，
 * 所以不在这一组里 —— 它只吃打断冷却。
 */
const ZOMBIE_PROXIMITY_REASON = /zombie_closing|dressing_search_abort/i;

/**
 * 四条老硬闸门（第 26 代一个字都没动）：
 *   zombie_at_arm（贴身）/ critical_melee_escape（濒死贴身撤离）/
 *   low_health_escape（血见底撤离）/ bleeding_* 与 treat_hold_bandage_direct（流血优先）。
 * 命中它们的 interrupt 原样放行，连打断冷却都不受约束。
 */
const HARD_GATE_REASON =
  /critical_melee_escape|zombie_at_arm|low_health_escape|bleeding_|treat_hold_bandage_direct/i;

/**
 * 「落地型」动作：搬一件东西进背包、把武器握到手上。
 * 这两件事被顶掉一次就等于白干一次，桥那边只看到 accepted:true，背包永远是空的。
 */
const LANDING_ACTION_HINT = /ISInventoryTransferAction|ISEquipWeaponAction|InventoryTransfer|EquipWeapon/i;

/** 「正在挥砍」的动作名特征：只认引擎真的在执行的攻击动作。 */
const MELEE_ACTION_HINT = /zombie_at_arm|ISMeleeAction|ISAttackAction|ISMeleeAttack/i;
/** 已经结束的 outcome：这些不是「正在做」，不该再为它让路。 */
const SETTLED_MELEE_OUTCOME =
  /done|complet|cancel|abort|fail|interrupt|reject|releas|preempt|supersed|replac/i;

/**
 * 跨帧记忆。mem 不保证持久（见 idle.js 的教训），所以模块级留一份兜底，
 * 两边都写、先读 mem：热加载丢掉记忆最多是多搜一趟，不会变成每帧重启技能。
 */
const fallbackMemory = {
  dressingBleedSince: null,
  dressingSearchAt: null,
  dressingAttempts: null,
  treatHoldUntil: null,
  treatHoldCount: 0,
  treatRetryAt: null,
  treatDispatchCount: 0,
  searchFail: 0,
  searchCooldownUntil: null,
  lootAt: null,
  healthPrev: null,
  barefootTravel: 0,
  shoeSearchAt: null,
  bodyActionSince: null,
  dressingIdleAt: null,
  dressingIdleCloth: null,
  dressingIdleDressing: null,
  putridBandageAt: null,
  intrAt: null,
  lootYieldAt: null
};

/**
 * 血量样本。粘性窗口要不要成立，靠它判断「还在不在掉血」。
 */
const healthSamples = [];

/**
 * 上一帧的格子坐标，只用来算赤脚走了多少格（只为记账，绝不据此停脚）。
 * 第 33 代：只有在赤脚兜底分支里才更新它 —— 有鞋时这段记账整段不跑。
 */
const footTrace = { x: null, y: null, z: null };

/**
 * 「这一刀在飞多久了」的观测记忆。
 */
const meleeTrace = { sig: null, at: 0 };

/**
 * 最近两帧的「真实威胁距离」（第 26 代）。
 * 同一帧（同一个 raw.tick）被多次调用时只覆盖最新样本、不重复入栈 ——
 * guard 在每个 syscall 之前都会跑一次，同一份快照会被读好几遍。
 */
const threatTrace = { tick: null, last: null, prev: null };

/**
 * 打断冷却账本（第 26 代）：规范化后的 reason → 上一次真的打断时的 raw.tick。
 * mem 里只能存数字，所以理由字符串单独存一份（热加载丢了就退回模块级这份）。
 */
const interruptAt = Object.create(null);
const interruptLast = { key: "", at: 0 };

/** 拿不到任何时钟时的兜底：赤脚找鞋在这一段里最多只派一次。 */
let shoeBlindSent = false;
/** 同上：感染闸门在没有时钟时也最多只派一次，绝不 4Hz 连派（第 21 代）。 */
let putridBlindSent = false;

/** 进冷却的原因，只用来写 reason（mem 只存数字）。 */
let cooldownReason = "";

/** 鞋子完好时的固定返回值：同一个对象，省得每帧白造。 */
const SHOD_FEET = { barefoot: false, feetWound: false };

/**
 * 最近一次「因为现场没有布而什么都没做」的账。
 */
let dressingIdle = {
  gate: "dressing_self_rescue",
  at: 0,
  clothSource: 0,
  carriedDressing: 0,
  carriedCloth: 0,
  boxes: 0,
  radius: CLOTH_SOURCE_RADIUS,
  reason: ""
};

/**
 * 列表兜底：lib 是扁平命名空间，lib.asList 由 lib/geo.js 直接导出。
 */
function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function recall(mem, key) {
  if (mem && typeof mem === "object") {
    const fromMem = Number(mem[key]);
    if (Number.isFinite(fromMem)) return fromMem;
  }
  const fromModule = Number(fallbackMemory[key]);
  return Number.isFinite(fromModule) ? fromModule : null;
}

function remember(mem, key, value) {
  const next = Number.isFinite(Number(value)) ? Number(value) : null;
  fallbackMemory[key] = next;
  if (mem && typeof mem === "object") mem[key] = next;
  return next;
}

/* ── 撤离（扁平取用 lib/flee 的导出）──────────────────────────── */

/**
 * 撤离动作。唯一来源是扁平导出的 lib.action（lib/flee.js）。
 * 返回 null 表示「这一帧根本不该逃」（场上没有真威胁，或身体已经跑在同一条撤离线上）。
 */
function fleeAction(raw) {
  if (typeof lib.action === "function") {
    const value = lib.action(raw);
    return value && typeof value === "object" ? value : null;
  }
  if (typeof lib.plan === "function") {
    const planValue = lib.plan(raw);
    if (planValue && typeof planValue === "object" && planValue.goal) {
      const state = (raw || {}).state || {};
      return fleeNavTo({
        x: Number(planValue.goal.x),
        y: Number(planValue.goal.y),
        z: Number.isFinite(Number(state.z)) ? Number(state.z) : 0,
        run: planValue.run !== false
      });
    }
  }
  // 注册延迟时的兜底：方向别走「背向即最优」的死角，步长别只挪半步，护栏要关。
  if (typeof lib.awayFrom !== "function" || typeof lib.unitVector !== "function") return null;
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);
  const hostile = zombies.filter((zombie) => {
    if (!zombie) return false;
    if (zombie.targetsPlayer === true) return true;
    if (zombie.meleeReachable === true) return true;
    return zombie.sameBuilding === true && zombie.sameRoom === true;
  });
  const dir = lib.awayFrom(
    { x: Number(state.x) || 0, y: Number(state.y) || 0 },
    hostile.length > 0 ? hostile : zombies,
    "N"
  );
  const unit = lib.unitVector(dir);
  return fleeNavTo({
    x: Math.round((Number(state.x) || 0) + unit.x * 20),
    y: Math.round((Number(state.y) || 0) + unit.y * 20),
    z: Number(state.z) || 0,
    run: true
  });
}

/** 一条撤离用的 nav_goto：关掉会在最该跑的时候把人钉住的导航护栏。 */
function fleeNavTo(goal) {
  return {
    name: "nav_goto",
    params: {
      x: goal.x,
      y: goal.y,
      z: goal.z,
      run: goal.run !== false,
      allowHop: true,
      allowWindow: true,
      threatGuard: false,
      bleedGuard: false,
      arrivalRadius: 1.2,
      timeoutMs: 8000
    }
  };
}

/**
 * 一条撤离结果。action 为 null（闸门关闭 / 同线续租）时不发动作，也绝不抢身体。
 */
function fleeResult(raw, rejected, reason) {
  if (rejected) return { interrupt: true, reason: reason, action: peelAction() };
  const action = fleeAction(raw);
  if (!action) return { interrupt: false, action: null, reason: reason + "_leg_in_flight" };
  return { interrupt: true, reason: reason, action: action };
}

/**
 * 这一条动作是不是一条撤离（第 24 代）。
 * 唯一的标记就是那两个被关掉的导航护栏：threatGuard:false 且 bleedGuard:false。
 * 只要见到它，就说明「这一条是拿来逃命的」，护脚的慢走约束一律让路。
 */
function isFleeAction(action) {
  if (!action || typeof action !== "object") return false;
  const params = action.params;
  if (!params || typeof params !== "object") return false;
  return params.threatGuard === false && params.bleedGuard === false;
}

/** 把结果里的动作过一遍 pace（赤脚慢走），其余字段原样保留。 */
function paced(result, pace) {
  if (!result || !result.action) return result;
  return Object.assign({}, result, { action: pace(result.action) });
}

/**
 * 真实威胁距离：只认感知层投影与本地 hostile 判据，隔墙的不参与。
 * **不许**调 lib.nearestOf —— 扁平命名空间里这个名字归 lib/geo.js。
 */
function nearestHostile(view, raw) {
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number") return threats.hostileNearest;
  let best = Infinity;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < best) best = distance;
  }
  return best;
}

/* ── 第 26 代：距离趋势 / 救命动作 / 打断冷却 ─────────────────── */

/**
 * 记一帧真实威胁距离，并回答「是不是真的在逼近」。
 * 判据只有一条：最近两帧的距离差为负（距离差 = 本帧 − 上帧）。
 *   · 同一个 raw.tick 里的重复调用只覆盖最新样本，不算新的一帧；
 *   · 一个样本都没有（首帧 / 场上没威胁）时返回 false —— 缺数据不许当「在逼近」用。
 */
function noteThreat(raw, nearest) {
  const tickRaw = Number((raw || {}).tick);
  const tick = Number.isFinite(tickRaw) && tickRaw > 0 ? tickRaw : 0;
  const value = Number.isFinite(nearest) && nearest > 0 ? nearest : null;

  if (tick > 0 && threatTrace.tick === tick) {
    threatTrace.last = value;
    return threatClosing();
  }
  threatTrace.prev = threatTrace.last;
  threatTrace.last = value;
  threatTrace.tick = tick > 0 ? tick : null;
  return threatClosing();
}

/** 最近两帧的距离差是不是负的（真的在变小）。 */
function threatClosing() {
  const last = threatTrace.last;
  const prev = threatTrace.prev;
  if (typeof last !== "number" || typeof prev !== "number") return false;
  if (!(last > 0) || !(prev > 0)) return false;
  return last - prev < 0;
}

/**
 * 贴身 1.5 格、而且真的冲着人来（targetsPlayer）—— 救命动作唯一的例外情形。
 * meleeReachable 也算：引擎说伸手就够得到，那就是贴脸。
 */
function pointBlankTargeting(raw) {
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (!zombie) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = strictNumber(zombie.distance);
    if (distance === null || distance > POINT_BLANK_RANGE) continue;
    if (zombie.targetsPlayer === true) return true;
  }
  return false;
}

/** 身体此刻手上 / 意图里关于「救命动作」的文字（只扫一层，够用且便宜）。 */
function treatActionText(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  let text = "";
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const inner = (params.params && typeof params.params === "object") ? params.params : {};
    text += " " + String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "")
      + " " + String(inner.skill || "") + " " + String(inner.name || "");
  }
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    text += " " + actionLabel(entry);
  }
  return text;
}

/**
 * 现在是不是正在做救命动作（第 26 代）：
 *   · 当前 intent 的 kind 含 bandage；
 *   · 或 state.currentActions 里有包扎 / 撕布类动作。
 * 命中就进 treat_priority_hold：除了贴身 1.5 格且 targetsPlayer，任何分支都不许打断。
 */
function treatInProgress(raw) {
  return TREAT_ACTION_HINT.test(treatActionText(raw));
}

/** 冷却账本用的稳定键：去掉括号里的明细，只留理由本名。 */
function reasonKey(reason) {
  const text = String(reason || "");
  const cut = text.indexOf("(");
  return (cut >= 0 ? text.slice(0, cut) : text).trim();
}

/** 上一次真的打断用的是哪条 reason（mem 优先，模块级兜底）。 */
function lastInterruptKey(mem) {
  if (mem && typeof mem === "object" && typeof mem.intrReason === "string" && mem.intrReason !== "") {
    return mem.intrReason;
  }
  return interruptLast.key;
}

/** 记一笔：这条 reason 在这一刻真的打断过。 */
function noteInterrupt(mem, clock, key) {
  if (!(clock > 0)) return;
  interruptAt[key] = clock;
  interruptLast.key = key;
  interruptLast.at = clock;
  remember(mem, "intrAt", clock);
  if (mem && typeof mem === "object") mem.intrReason = key;
}

/** 同一条 reason 是不是还在 3000ms 的打断冷却里。拿不到时钟就不冷却。 */
function interruptCooling(mem, clock, key) {
  if (!(clock > 0)) return false;
  let at = Number(interruptAt[key]);
  if (!Number.isFinite(at) || !(at > 0)) {
    const stored = recall(mem, "intrAt");
    if (stored !== null && stored > 0 && lastInterruptKey(mem) === key) at = stored;
  }
  if (!Number.isFinite(at) || !(at > 0)) return false;
  if (clock < at) return true;
  return clock - at < INTERRUPT_COOLDOWN_MS;
}

/**
 * 打断的统一仲裁（第 26 代）。所有出口的结果都过这里。
 *
 * 顺序就是优先级，一行都不许调换：
 *   0) interrupt 不是 true → 不动；
 *   1) 四条老硬闸门 → 原样放行（连冷却都不吃）；
 *   2) 救命动作正在进行 → 除贴身 1.5 格且 targetsPlayer，一律 treat_priority_hold；
 *   3) 「僵尸靠近型」的理由 → 必须 < 2.5 格、且最近两帧距离差为负，否则 zombie_near_no_interrupt；
 *   4) 同一条 reason 3000ms 内不重复打断；
 *   5) 放行，并记下这一刻。
 *
 * 第 16 代的 loot_yield_to_escape 不在第 3 组：它在下发前就已经判过
 * 「≤ 10 格、且两帧距离差为负」，所以这里只按第 4 条吃打断冷却。
 */
function guardInterrupts(result, ctx) {
  if (!result || typeof result !== "object") return result;
  if (result.interrupt !== true) return result;
  const key = reasonKey(result.reason);

  // 1) 四条老硬闸门：贴身 / 濒死贴身撤离 / 血见底撤离 / 流血优先。
  if (HARD_GATE_REASON.test(key)) return result;

  // 2) 救命动作豁免：包扎、撕布、找敷料正在进行时，只有贴脸才算真危险。
  if (ctx && ctx.treatHold === true && ctx.pointBlank !== true) {
    return { interrupt: false, action: null, reason: "treat_priority_hold" };
  }

  // 3) 靠近不是理由：必须够近（< 2.5 格）而且真的在逼近（两帧距离差为负）。
  if (ZOMBIE_PROXIMITY_REASON.test(key)) {
    const close = ctx && Number.isFinite(ctx.nearest) && ctx.nearest < ZOMBIE_CLOSING_RANGE;
    if (!close || !ctx || ctx.closing !== true) {
      return { interrupt: false, action: null, reason: "zombie_near_no_interrupt" };
    }
  }

  // 4) 打断冷却：同一句话 3 秒内只打断一次，别把身体抽成风箱。
  if (ctx && interruptCooling(ctx.mem, ctx.clock, key)) {
    return { interrupt: false, action: null, reason: "interrupt_cooldown(" + key + ")" };
  }

  if (ctx) noteInterrupt(ctx.mem, ctx.clock, key);
  return result;
}

/**
 * 僵尸是不是真的伸手就够得到。只认引擎的 meleeReachable。
 */
function meleeNow(raw) {
  if (typeof lib.meleeContact === "function") return lib.meleeContact(raw) === true;
  for (const zombie of listOf(((raw || {}).state || {}).nearestZombies)) {
    if (zombie && zombie.meleeReachable === true) return true;
  }
  return false;
}

/**
 * 身体现在是不是正在跑一条 nav_* 意图。
 */
function navIntentRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (NAV_INTENT_HINT.test(kind) || NAV_INTENT_HINT.test(stance)) return true;
  const anchor = intent.anchor || {};
  if (anchor.dir !== undefined && anchor.dir !== null) return true;
  if (Number.isFinite(Number(anchor.x)) && Number.isFinite(Number(anchor.y))) return true;
  return false;
}

/**
 * 身体此刻是不是正跑着一条战斗意图（combat_stance / 挥砍姿态 / 瞄准）。
 */
function combatIntentRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (!intent || typeof intent !== "object") return false;
  const kind = String(intent.kind || "");
  const stance = String(intent.stance || "");
  if (COMBAT_INTENT_HINT.test(kind) || COMBAT_INTENT_HINT.test(stance)) return true;
  const params = intent.params;
  if (params && typeof params === "object") {
    if (COMBAT_INTENT_HINT.test(String(params.stance || ""))) return true;
    if (COMBAT_INTENT_HINT.test(String(params.skill || ""))) return true;
  }
  return false;
}

/**
 * 一条动作记录（字符串或对象）里的文字。
 * 只扫一层、最多 24 个键，4Hz 也不会吃掉 5ms 预算。
 */
function actionLabel(entry) {
  if (entry === null || entry === undefined) return "";
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object") return "";
  let text = "";
  const keys = Object.keys(entry);
  const limit = keys.length < 24 ? keys.length : 24;
  for (let index = 0; index < limit; index += 1) {
    const key = keys[index];
    const value = entry[key];
    if (typeof value === "string") {
      text += " " + value;
    } else if (typeof value === "number" && /name|type|kind|action/i.test(key)) {
      text += " " + String(value);
    }
  }
  return text;
}

/**
 * 身体此刻跑的到底是不是补给类技能（find_dressing / make_bandage / house_raid …）。
 */
function supplySkillRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const text = String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "");
    if (SUPPLY_SKILL_HINT.test(text)) return true;
  }
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    if (SUPPLY_SKILL_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 身体此刻跑的到底是不是赶路技能（trek / wall_follow / march …）。
 */
function travelSkillRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const text = String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "");
    if (TRAVEL_SKILL_HINT.test(text)) return true;
  }
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    if (TRAVEL_SKILL_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/* ── 搜刮让位给撤离（第 16 代）────────────────────────────────── */

/**
 * 身体此刻手上 / 意图里关于「搜刮类技能」的文字（intent 两层 + currentActions）。
 * 与 treatActionText 同一个扫法，只扫一层，4Hz 也便宜。
 */
function lootActionText(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  let text = "";
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const inner = (params.params && typeof params.params === "object") ? params.params : {};
    text += " " + String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "")
      + " " + String(inner.skill || "") + " " + String(inner.name || "");
  }
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    text += " " + actionLabel(entry);
  }
  return text;
}

/**
 * 身体正在跑的搜刮 / 找鞋 / 找敷料类技能名字；没有就返回 null。
 * 返回名字是为了写进 reason，日志里一眼能看出「这一帧打断的是哪一趟活」。
 */
function lootSkillRunning(raw) {
  const hit = LOOT_YIELD_SKILL_HINT.exec(lootActionText(raw));
  if (!hit) return null;
  return String(hit[0] || "loot_skill").toLowerCase();
}

/**
 * 搜刮让位时用的撤离动作：优先 lib.flee 那一份（三处下发同一个意图＝续租）；
 * 它说「这一帧不该逃」时（同线续租）就自己沿背离方向算一条落点 ——
 * 这一帧绝不能留在原地继续翻箱子，也绝不能下发空动作把人按在原地。
 * 两种结果都带 threatGuard:false / bleedGuard:false / run:true。
 */
function yieldFleeAction(raw) {
  const fromFlee = fleeAction(raw);
  if (fromFlee) return fromFlee;

  const state = (raw || {}).state || {};
  const here = { x: Number(state.x) || 0, y: Number(state.y) || 0 };
  const zombies = listOf(state.nearestZombies);
  const dir = typeof lib.awayFrom === "function" ? lib.awayFrom(here, zombies, "N") : "N";
  const unit = typeof lib.unitVector === "function" ? lib.unitVector(dir) : { x: 1, y: 0 };
  const ux = Number(unit && unit.x);
  const uy = Number(unit && unit.y);
  return fleeNavTo({
    x: Math.round(here.x + (Number.isFinite(ux) ? ux : 1) * 20),
    y: Math.round(here.y + (Number.isFinite(uy) ? uy : 0) * 20),
    z: Number.isFinite(Number(state.z)) ? Number(state.z) : 0,
    run: true
  });
}

/**
 * 搜刮让位给撤离（第 16 代）。返回 null 表示这一帧不归它管。
 *
 * 三个条件同时成立才动手：
 *   ① 最近真实威胁 ≤ LOOT_YIELD_RANGE（10 格）；
 *   ② 最近两帧距离差为负 —— 真的在逼近，不是站在那儿没动；
 *   ③ 身体此刻跑的确实是搜刮 / 找鞋 / 找敷料类技能（LOOT_YIELD_SKILL_HINT）。
 *
 * 命中就 interrupt:true，换成一条拉开距离的 nav_goto
 * （threatGuard:false、bleedGuard:false、run:true —— 第 4 / 24 代定下的撤离口径）。
 */
function lootYieldStep(raw, mem, clock, nearest, closing) {
  if (!(Number.isFinite(nearest) && nearest <= LOOT_YIELD_RANGE)) return null;
  if (closing !== true) return null;
  const skill = lootSkillRunning(raw);
  if (skill === null) return null;

  remember(mem, "lootYieldAt", clock);
  return {
    interrupt: true,
    action: yieldFleeAction(raw),
    reason: "loot_yield_to_escape(" + skill
      + ",dist=" + (Math.round(nearest * 10) / 10) + ")"
  };
}

/**
 * 现在是不是已经有人在找鞋了（第 23 代）。
 * 只看「正在跑」的意图与动作，不看历史记录 —— 一趟跑完的 find_shoes 不该封口 60 秒。
 */
function shoeSkillRunning(raw) {
  const control = (raw || {}).control || {};
  const intent = control.intent;
  if (intent && typeof intent === "object") {
    const params = intent.params || {};
    const inner = (params.params && typeof params.params === "object") ? params.params : {};
    const text = String(intent.kind || "") + " " + String(intent.stance || "")
      + " " + String(params.skill || "") + " " + String(params.name || "")
      + " " + String(inner.skill || "") + " " + String(inner.name || "");
    if (SHOE_SKILL_HINT.test(text)) return true;
  }
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    if (SHOE_SKILL_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 手上是不是正有一条「搬东西 / 握武器」在落地。
 */
function bodyActionInFlight(raw) {
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    if (LANDING_ACTION_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 这一帧要不要为「正在落地的那件东西」让路。
 * 带 LANDING_GRACE_MS 卡死保护，否则一次卡死的搬动就能让人永远不敢逃。
 */
function bodyActionLanding(mem, clock, raw) {
  if (!bodyActionInFlight(raw)) {
    remember(mem, "bodyActionSince", null);
    return false;
  }
  const since = recall(mem, "bodyActionSince");
  if (since === null || !(since > 0) || !(clock > 0)) {
    // 没有可信时钟：记不了时长，就先当它还在落地（宁可让一次路，也不要顶掉它）。
    if (clock > 0) remember(mem, "bodyActionSince", clock);
    return true;
  }
  if (clock < since) {
    remember(mem, "bodyActionSince", clock);
    return true;
  }
  if (clock - since > LANDING_GRACE_MS) return false;
  return true;
}

/* ── 近战保护 ─────────────────────────────────────────────────── */

/** 只认「真的是个数字」的字段：Number(null) === 0 的老债不许再犯一次。 */
function strictNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** 毫秒时钟：优先 raw.tick，取不到时用桥的 frame 折算（4Hz ≈ 250ms 一帧）。 */
function meleeClockOf(raw) {
  const tick = Number((raw || {}).tick);
  if (Number.isFinite(tick) && tick > 0) return tick;
  const frame = Number(((raw || {}).control || {}).frame);
  if (Number.isFinite(frame) && frame > 0) return frame * FRAME_MS;
  return 0;
}

/** 当前动作列表里有没有一条挥砍。 */
function meleeCurrent(raw) {
  const state = (raw || {}).state || {};
  for (const entry of listOf(state.currentActions)) {
    if (!entry) continue;
    if (MELEE_ACTION_HINT.test(actionLabel(entry))) return true;
  }
  return false;
}

/**
 * 最近两条历史记录里，有没有一条挥砍还没结束。
 * 没有 outcome 字段的记录（或字符串记录）一律当作还在跑 —— 宁可多让一帧，也别把刀拉走。
 */
function meleeRecent(raw) {
  const state = (raw || {}).state || {};
  const recent = listOf(state.recentActions);
  const from = recent.length > MELEE_RECENT_WINDOW ? recent.length - MELEE_RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (!MELEE_ACTION_HINT.test(actionLabel(entry))) continue;
    if (typeof entry !== "object") return true;
    const outcome = String(entry.outcome || entry.status || "").toLowerCase();
    if (outcome === "" || !SETTLED_MELEE_OUTCOME.test(outcome)) return true;
  }
  return false;
}

function meleeInFlight(raw) {
  return meleeCurrent(raw) || meleeRecent(raw);
}

/** 这一刀的指纹：同一条记录只要没换过，就不该无限期静音。 */
function meleeSignature(raw) {
  const state = (raw || {}).state || {};
  let text = "";
  for (const entry of listOf(state.currentActions)) {
    if (!entry) continue;
    text += "|c:" + actionLabel(entry);
  }
  const recent = listOf(state.recentActions);
  const from = recent.length > MELEE_RECENT_WINDOW ? recent.length - MELEE_RECENT_WINDOW : 0;
  for (let index = from; index < recent.length; index += 1) {
    const entry = recent[index];
    if (!entry) continue;
    if (typeof entry === "object") {
      text += "|r:" + String(entry.seq || "") + ":" + String(entry.outcome || entry.status || "")
        + ":" + actionLabel(entry);
    } else {
      text += "|r:" + String(entry);
    }
  }
  return text;
}

/** 2.5 格内被几只真实威胁围着。只认 hostile 标记，隔墙的不算。 */
function surroundedCount(raw) {
  const state = (raw || {}).state || {};
  let count = 0;
  for (const zombie of listOf(state.nearestZombies)) {
    if (!zombie) continue;
    const hostile = zombie.targetsPlayer === true
      || zombie.meleeReachable === true
      || (zombie.sameBuilding === true && zombie.sameRoom === true);
    if (!hostile) continue;
    const distance = strictNumber(zombie.distance);
    if (distance !== null && distance <= SURROUND_RANGE) count += 1;
  }
  return count;
}

/**
 * 血量：**唯一实现在 lib/value.healthPointsOf（第 39 代）**，本文件只转交。
 *
 * ── 为什么这里不能自己写 ────────────────────────────────────
 * 这条链的历史是一部同源缺陷史：
 *   · reflex/tactics 第 20 代：`Number(vitals.health) || 0` 把缺数据读成 0 血；
 *   · 本文件第 35 代：投影层 roundNumber(null) === 0 造出的假 0，只能回头核 raw；
 *   · **第 39 代**：两处链的最后一级都直接 `state.health`，可它的单位是 0–1 比例，
 *     而 state.bodyHealth 是 0–100 点数（现场铁证：bodyHealth = 100、health = 1）。
 *     bodyHealth 一整个字段缺失、只剩 state.health = 0.62 时，
 *     「六成血」被读成「0.62 血」，lowHealth / panicHealth / ESCAPE_OVERRIDE_HEALTH
 *     三条线同时误触 —— 逃生与抢身体的例外被一个比例值骗开。
 * 三次都是同一句话：**同一份取值链抄了两份，谁都没写单位**。
 * 所以第 39 代把链和单位消歧一起搬进 lib（v > 0 且 v ≤ 1 → 乘 100；
 * v > 1 → 原样点数；v === 0 → 仍是 0），这里只剩转交：
 *   · 返回值的单位永远是 **0–100 点数**；
 *   · 返回 null 的语义永远是「不知道」，绝不是「0 血」
 *     （所有用到它的地方都显式写了 health !== null，缺数据只许保守、不许冒充濒死）。
 *
 * lib 缺一块时返回 null —— 缺数据宁可说「不知道」，也绝不在这里再抄第二份链。
 */
function healthStrict(view, raw) {
  if (typeof lib.healthPointsOf === "function") return lib.healthPointsOf(raw, view);
  return null;
}

/**
 * 这一帧要不要为「正在挥的那一刀」闭嘴。
 * 唯一例外：血量 ≤ 15 且 2.5 格内被 ≥ 2 只僵尸围住。
 * 第 35 代：health 为 null（不知道）时这个例外视为不满足 —— 缺数据照旧让这一刀落地。
 */
function meleeGate(view, raw) {
  if (!meleeInFlight(raw)) {
    meleeTrace.sig = null;
    meleeTrace.at = 0;
    return false;
  }

  const sig = meleeSignature(raw);
  const clock = meleeClockOf(raw);

  if (meleeTrace.sig !== sig || !(clock > 0) || !(meleeTrace.at > 0) || clock < meleeTrace.at) {
    meleeTrace.sig = sig;
    meleeTrace.at = clock > 0 ? clock : 0;
  }

  // 唯一例外：濒死 + 被围住。此时逃跑比这一刀重要。
  const health = healthStrict(view, raw);
  if (health !== null && health <= MELEE_ESCAPE_HEALTH && surroundedCount(raw) >= SURROUND_MIN) {
    return false;
  }

  if (clock > 0 && meleeTrace.at > 0 && clock - meleeTrace.at > MELEE_GRACE_MS) return false;
  return true;
}

/**
 * 撤离到底还走不走得成。优先扁平导出的 lib.escapeStalled。
 */
function stalledNow(raw) {
  if (typeof lib.escapeStalled === "function") {
    const value = lib.escapeStalled(raw);
    if (value && typeof value === "object") return value;
  }
  const control = (raw || {}).control || {};
  const meter = control.navGuard || {};
  const total = Number(meter.interrupts);
  const release = control.lastRelease || {};
  const reason = String(release.reason || "").toLowerCase();
  const hot = reason !== "" && !/arriv|reach|ok|done|complet/.test(reason)
    && /nav|block|fail|stuck|unreach|timeout|interrupt|preempt|reject/.test(reason);
  const chronic = Number.isFinite(total) && total >= 60;
  return {
    stalled: chronic || hot,
    gain: 0,
    worst: 0,
    chronic: chronic,
    hot: hot,
    interrupts: Number.isFinite(total) ? total : null
  };
}

function pinnedNow(view, raw) {
  if (view && view.signals && typeof view.signals.pinned === "boolean") return view.signals.pinned;
  if (typeof lib.pinned === "function") return lib.pinned(raw) === true;
  const state = (raw || {}).state || {};
  const zombies = listOf(state.nearestZombies);
  for (const zombie of zombies) {
    if (!zombie) continue;
    if (zombie.meleeReachable === true) return true;
    const distance = Number(zombie.distance);
    if (Number.isFinite(distance) && distance < 1.5
      && (zombie.targetsPlayer === true || (zombie.sameBuilding === true && zombie.sameRoom === true))) {
      return true;
    }
  }
  return false;
}

/** 这条 release 理由是不是真的「没走到」：到达、抵达、完成都不算（本地兜底副本）。 */
function looksLikeFailure(reason) {
  const text = String(reason || "").toLowerCase();
  if (text === "") return false;
  if (/arriv|reach|ok|done|complet/.test(text)) return false;
  return /fail|block|unreach|stuck|no_path|nopath|timeout|interrupt/.test(text);
}

/**
 * 上一次撤离是被导航层驳回的吗？（nav_failed / blocked_by_zombies / interrupted …）
 * nav_arrived 是成功，绝不能再被当成撞墙。
 */
function recentlyRejected(raw) {
  if (typeof lib.navFailure === "function") return lib.navFailure(raw, REJECT_WINDOW_MS) === true;
  const control = (raw || {}).control || {};
  const release = control.lastRelease || {};
  if (!looksLikeFailure(release.reason)) return false;
  const atMs = Number(release.atMs);
  const now = Number((raw || {}).tick);
  if (!Number.isFinite(atMs) || !Number.isFinite(now)) return true;
  return now - atMs <= REJECT_WINDOW_MS;
}

/** 跑不动时换脱身姿态：贴着僵尸硬挤是挤不出去的。 */
function peelAction() {
  return { name: "combat_stance", params: { stance: "peel_retreat" } };
}

function bleedingWounds(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return wounds.filter((wound) => wound.bleeding && !wound.bandaged);
}

function hasIntent(raw) {
  const control = (raw && raw.control) || {};
  return Boolean(control.intent);
}

/** 身体是不是正忙着手上的活。 */
function busyDoing(raw) {
  const state = (raw || {}).state || {};
  const actions = state.currentActions;
  if (Array.isArray(actions) && actions.length > 0) return true;
  const move = state.activeMove || {};
  const status = String(move.status || "");
  return status !== "" && status !== "idle";
}

function vitalsOf(view) {
  return ((view && view.signals && view.signals.vitals) || {});
}

/**
 * 耐力。感知层投影优先，取不到就退回原始 state.endurance。
 * 拿不到数值时返回 null —— 缺数据不能当成「没体力」。
 */
function enduranceOf(view, raw) {
  const fromView = Number(vitalsOf(view).endurance);
  if (Number.isFinite(fromView)) return fromView;
  const fromState = Number(((raw || {}).state || {}).endurance);
  return Number.isFinite(fromState) ? fromState : null;
}

/* ── 赤脚兜底：唯一判据（第 33 代收敛到这一处）────────────────── */

/**
 * 现在是不是真的赤脚。**全文件唯一口径**，所有赤脚分岔都只读它。
 *
 * 判据顺序（只读引擎字段，不猜）：
 *   1) state.shoesCondition 是有限数字 → 它说了算：> 0 就是穿着鞋，≤ 0 才是磨穿；
 *   2) state.shoesCondition === null → 引擎明说鞋槽是空的（脱落 / 没穿过）；
 *   3) 都没有时看 state.barefoot 布尔；
 *   4) 连这个都没有（字段整个缺失）→ **按「有鞋」处理**。
 *
 * 第 33 代的前提更正（Bridge 0.7.6 起出生自带衣裤鞋袜，实测 shoesCondition = 24/24）：
 * 「赤脚」不再是开局常态，所以缺数据时绝不能凭空把人降成慢走、更不能凭空派一趟找鞋。
 * 第 4 条就是这条：宁可少护一次脚，也不许拿一个读不到的字段去换掉跑步权。
 */
function barefootNow(raw) {
  const state = (raw || {}).state || {};
  const condition = state.shoesCondition;
  if (typeof condition === "number" && Number.isFinite(condition)) return condition <= 0;
  if (condition === null) return true;
  if (typeof state.barefoot === "boolean") return state.barefoot === true;
  return false;
}

/** 脚上那些部位有没有伤（只扫 injuries，最多几项，够便宜）。 */
function footWoundScan(state) {
  for (const injury of listOf((state || {}).injuries)) {
    if (!injury) continue;
    if (!FOOT_PART_HINT.test(String(injury.part || ""))) continue;
    for (const flag of FOOT_WOUND_FLAGS) {
      if (injury[flag] === true) return true;
    }
  }
  return false;
}

/**
 * 赤脚兜底分支要用的两件事：是不是赤脚、脚上有没有伤。
 * **鞋子完好时直接返回同一个常量对象** —— 连 injuries 都不扫（第 33 代：默认情形一分钱不花）。
 * 判据与 barefootNow() 完全一致，只是把「脚伤」一并算好，供 reason 记账用。
 */
function feetNow(view, raw) {
  const state = (raw || {}).state || {};
  const condition = state.shoesCondition;

  if (typeof condition === "number" && Number.isFinite(condition)) {
    if (condition > 0) return SHOD_FEET;
    return { barefoot: true, feetWound: footWoundScan(state) };
  }
  if (condition === null) {
    return { barefoot: true, feetWound: footWoundScan(state) };
  }

  // 字段整个缺失：先信感知层的口径，再信引擎布尔，最后按「有鞋」处理。
  const vitals = vitalsOf(view);
  if (typeof vitals.barefoot === "boolean") {
    if (vitals.barefoot !== true) return SHOD_FEET;
    return { barefoot: true, feetWound: footWoundScan(state) };
  }
  if (state.barefoot === true) return { barefoot: true, feetWound: footWoundScan(state) };
  return SHOD_FEET;
}

/**
 * 赤脚走过的格数（累计）。count 为 false 时只更新坐标、不加里程：逃跑那几步不算磨脚。
 * 换楼层（z 变了）不算走路。这个数字**只用来记账**（写进 foot_worn_note），
 * 绝不再拿来触发任何「停下来歇」的动作。
 * 第 33 代：只在赤脚兜底分支里被调用 —— 有鞋时这段记账整段不跑。
 */
function footTravelNow(mem, raw, count) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  const z = Number(state.z);
  let travel = recall(mem, "barefootTravel");
  if (travel === null) travel = 0;

  const prevX = footTrace.x;
  const prevY = footTrace.y;
  const prevZ = footTrace.z;
  footTrace.x = Number.isFinite(x) ? x : null;
  footTrace.y = Number.isFinite(y) ? y : null;
  footTrace.z = Number.isFinite(z) ? z : null;

  if (!count) return travel;
  if (prevX === null || prevY === null || !Number.isFinite(x) || !Number.isFinite(y)) return travel;
  if (prevZ !== null && Number.isFinite(z) && prevZ !== z) return travel;

  const dx = x - prevX;
  const dy = y - prevY;
  const step = Math.sqrt(dx * dx + dy * dy);
  if (!(step > BAREFOOT_MOVE_STEP_MIN)) return travel;

  travel += Math.min(step, BAREFOOT_MAX_STEP);
  remember(mem, "barefootTravel", travel);
  return travel;
}

/* ── 赤脚兜底：只记账 + 安静派 find_shoes ─────────────────────────── */

/**
 * 一行账：赤脚时，reason 里留一句现在到哪一步了。
 * 只写账，绝不据此停脚：站着歇 5 秒一点都不治磨伤，却让人永远走不到下一栋楼。
 * 第 33 代：只在赤脚兜底分支里写；有鞋时摘要与 reason 里一个字都不会出现。
 */
function footNoteText(mem, clock) {
  const travelRaw = recall(mem, "barefootTravel");
  const travel = Number.isFinite(travelRaw) ? Math.round(travelRaw * 10) / 10 : 0;
  const until = recall(mem, "shoeSearchAt");
  let shoe = "never";
  if (until !== null) {
    if (clock > 0 && until > 0) {
      const left = Math.round((until - clock) / 1000);
      shoe = left > 0 ? "next_in_" + left + "s" : "ready";
    } else {
      shoe = "sent";
    }
  }
  return "foot_worn_note(travel=" + travel + ",shoeSearch=" + shoe + ")";
}

/**
 * 找鞋：技能自己走向半径内装着鞋的容器；一个都没有时会按 sectors 进屋找（最多 2 栋）。
 * 半径 40 格是磨穿之后的现场结论：荒地里 16 格永远看不到房子，
 * 而这栋楼三个容器里只有一双厚袜 —— 袜子不算鞋，得继续往外找。
 */
function shoeSearchAction(radius) {
  return {
    name: "run_skill",
    params: {
      skill: "find_shoes",
      params: {
        maxDist: radius,
        tries: 3,
        enterBuildings: true,
        maxBuildings: 2
      }
    }
  };
}

/**
 * 60 秒只许派一次。量不出时间时宁可放行（不许永久静音），
 * 但同一段无时钟期间只用 shoeBlindSent 挡一次，绝不 4Hz 连派。
 */
function shoeSearchReady(mem, clock) {
  const until = recall(mem, "shoeSearchAt");
  if (clock > 0) shoeBlindSent = false;
  if (until === null) return true;
  if (!(clock > 0)) return shoeBlindSent !== true;
  return clock >= until;
}

/**
 * 赤脚兜底的唯一下发点。返回 null 表示「这一帧不派鞋，也绝不打断任何东西」。
 *
 * 第 33 代的前提更正：这不是一条常态待办，而是**故障恢复** ——
 * 第一句就是 barefootNow()：鞋在脚上（shoesCondition > 0）时当场 return null，
 * find_shoes 一次都不会进待办，也不会有任何赤脚 reason 冒出来。
 *
 * 真的赤脚（磨穿 / 脱落）时，触发条件只剩两条 ——
 *   · 最近僵尸远于 8 格（进了 8 格先跑，不谈鞋）；
 *   · 当前没有 find_shoes 在跑（否则 60 秒的间隔会被自己的技能打破）。
 * 刻意**不再要求 bodyFree、也不再要求耐力够**：长途 nav 一在飞，找鞋就永远排不上队。
 * 永远 interrupt:false —— 正在跑的 nav / trek 一步都不许被顶掉。
 */
function shoeSearchStep(mem, clock, nearest, raw, feetWound) {
  if (!barefootNow(raw)) return null;
  if (shoeSkillRunning(raw)) return null;
  if (!(nearest > SHOE_QUIET_RANGE)) return null;
  if (!shoeSearchReady(mem, clock)) return null;
  remember(mem, "shoeSearchAt", clock > 0 ? clock + SHOE_RETRY_MS : null);
  if (!(clock > 0)) shoeBlindSent = true;
  return {
    interrupt: false,
    action: shoeSearchAction(SHOE_SEARCH_RADIUS),
    reason: "barefoot_no_shoes(" + footNoteText(mem, clock)
      + (feetWound === true ? ",feet_wounded" : "") + ")"
  };
}

/**
 * 把一条移动动作降成慢走：nav_* 与 run_skill 的 run 强制为 false。
 * 只改参数、不改动作名——第 4/6 代的原地打转就是「换了一道令」造成的。
 *
 * 第 24 代：**撤离动作永远不进这里**。带 threatGuard:false 且 bleedGuard:false 的
 * 动作是拿来逃命的，把它降成慢走等于让人在原地被吊着啃（第 13 代的死法）。
 * 这里做第二道保险（pace 是第一道）：谁绕过 pace 直接调它，也伤不到撤离令。
 */
function slowDownAction(action) {
  if (!action || typeof action !== "object") return action;
  if (isFleeAction(action)) return action;
  const name = String(action.name || "");
  const isNav = /^nav_/.test(name);
  const isSkill = name === "run_skill";
  if (!isNav && !isSkill) return action;
  const params = action.params;
  if (!params || typeof params !== "object") return action;

  const inner = params.params;
  const innerRuns = inner && typeof inner === "object" && inner.run === true;
  if (params.run !== true && !innerRuns) return action;

  const next = Object.assign({}, params, { run: false });
  if (innerRuns) next.params = Object.assign({}, inner, { run: false });
  return { name: name, params: next };
}

/* ── 赤脚兜底硬闸门（第 23 代，第 33 代降级为兜底）────────────── */

/**
 * 把落点沿方位缩到 cap 格以内；本来就在 cap 之内、或坐标不可信时返回 null。
 */
function clampTarget(here, targetX, targetY, cap) {
  if (!Number.isFinite(targetX) || !Number.isFinite(targetY)) return null;
  const dx = targetX - here.x;
  const dy = targetY - here.y;
  const distance = Math.sqrt(dx * dx + dy * dy);
  if (!(distance > cap)) return null;
  const ratio = cap / distance;
  return {
    x: Math.round(here.x + dx * ratio),
    y: Math.round(here.y + dy * ratio)
  };
}

/**
 * 赤脚兜底的「分段慢走」：把一条移动动作压进 20 格、并且不带 run:true。
 *   · nav_head        → dist 封顶 20；
 *   · nav_goto / nav_approach → 落点沿方位缩到 20 格以内（动作名不变）；
 *   · run_skill(trek / march / wall_follow) → targetX/targetY 缩到 20 格以内、run:false；
 *   · 其余 run_skill → 内层 run:false。
 * 没动过的动作原样返回（同一个引用），省得每帧白造对象。
 *
 * keepRun：僵尸伸手可及 / 已经贴身时，赤脚也不许抹 run ——
 * 脚磨伤是慢死，牙齿是快死。此时仍然分段（≤ 20 格），但 run 一个字都不改。
 */
function capTravelLeg(action, raw, keepRun) {
  if (!action || typeof action !== "object") return action;
  const name = String(action.name || "");
  if (name !== "nav_head" && name !== "nav_goto" && name !== "nav_approach" && name !== "run_skill") {
    return action;
  }
  const params = action.params;
  if (!params || typeof params !== "object") return action;

  const state = (raw || {}).state || {};
  const here = { x: Number(state.x), y: Number(state.y) };
  const hasHere = Number.isFinite(here.x) && Number.isFinite(here.y);

  let next = params;
  let changed = false;
  if (!keepRun && params.run === true) {
    next = Object.assign({}, next, { run: false });
    changed = true;
  }

  if (name === "nav_head") {
    const dist = Number(params.dist);
    if (Number.isFinite(dist) && dist > BAREFOOT_LEG_CAP) {
      next = Object.assign({}, next, { dist: BAREFOOT_LEG_CAP });
      changed = true;
    }
  } else if (hasHere && (name === "nav_goto" || name === "nav_approach")) {
    const shortened = clampTarget(here, Number(params.x), Number(params.y), BAREFOOT_LEG_CAP);
    if (shortened !== null) {
      next = Object.assign({}, next, { x: shortened.x, y: shortened.y });
      changed = true;
    }
  } else if (name === "run_skill") {
    const inner = params.params;
    if (inner && typeof inner === "object") {
      let wrapped = inner;
      let innerChanged = false;
      if (!keepRun && inner.run === true) {
        wrapped = Object.assign({}, wrapped, { run: false });
        innerChanged = true;
      }
      const skill = String(inner.skill || params.skill || "");
      if (hasHere && TRAVEL_SKILL_HINT.test(skill)) {
        const goalX = inner.targetX !== undefined ? inner.targetX : inner.x;
        const goalY = inner.targetY !== undefined ? inner.targetY : inner.y;
        const shortened = clampTarget(here, Number(goalX), Number(goalY), BAREFOOT_LEG_CAP);
        if (shortened !== null) {
          wrapped = Object.assign({}, wrapped, {
            targetX: shortened.x,
            targetY: shortened.y
          });
          if (!keepRun) wrapped = Object.assign({}, wrapped, { run: false });
          innerChanged = true;
        }
      }
      if (innerChanged) {
        next = Object.assign({}, next, { params: wrapped });
        changed = true;
      }
    }
  }

  return changed ? { name: name, params: next } : action;
}

/**
 * 赤脚兜底硬闸门的出口检查（第 23 代，第 33 代降级为兜底）。guard 下发的**每一个**
 * 动作都要过这里，但第一句就足以让默认情形零成本：
 *   · **有鞋（shoesCondition > 0）→ 原样放行，一个字段都不改**（本世代的默认路径）；
 *   · flee（threatGuard:false 且 bleedGuard:false 的撤离）→ 原样放行：
 *     贴身逃跑是最高优先的硬闸门，第 23 / 24 代一个字都没动它；
 *   · 僵尸伸手可及 / 贴身（keepRun）→ 只压 20 格分段，**绝不抹 run**；
 *   · 其余（真的赤脚）→ 禁掉 run:true，并把 nav_head / nav_goto / nav_approach / trek 压进 20 格。
 * 只改参数（落点 / 步长 / run），不改动作名 —— 第 4/6 代的原地打转就是换令换出来的。
 */
function barefootGate(action, raw, keepRun) {
  if (!action || typeof action !== "object") return action;
  if (!barefootNow(raw)) return action;
  const params = action.params;
  if (params && typeof params === "object"
    && params.threatGuard === false && params.bleedGuard === false) return action;
  return capTravelLeg(action, raw, keepRun === true);
}

/**
 * 伤口到底还在不在掉血。只认两件事：
 *   · 存在 bleedingTime > 0 的伤口（还在流）；
 *   · 最近 HEALTH_DROP_WINDOW_MS 内 bodyHealth 有下降（还在失血）。
 */
function woundLosingBlood(view, raw) {
  const wounds = (view && view.signals && view.signals.wounds);
  if (Array.isArray(wounds) && wounds.length > 0) {
    for (const wound of wounds) {
      const time = Number(wound && wound.bleedingTime);
      if (Number.isFinite(time) && time > 0) return true;
    }
    return false;
  }
  const injuries = listOf(((raw || {}).state || {}).injuries);
  for (const wound of injuries) {
    const time = Number(wound && wound.bleedingTime);
    if (Number.isFinite(time) && time > 0) return true;
  }
  return false;
}

/**
 * 最近 10 秒内血量有没有真的下降（回升、持平都不算）。
 * 第 35 代：这个闸门本来就在，health 为 null 时 Number.isFinite 直接把它关掉，一个字没动。
 * 第 39 代：进来的 health 单位已经是 0–100 点数（healthStrict 保证），
 * HEALTH_DROP_EPS 仍然是 0.05 点 —— 常量一个数值都没改。
 */
function healthDropping(mem, clock, health) {
  if (!Number.isFinite(health)) return false;
  let peak = -Infinity;
  for (const sample of healthSamples) {
    if (clock > 0 && sample.at > 0 && clock - sample.at > HEALTH_DROP_WINDOW_MS) continue;
    if (sample.value > peak) peak = sample.value;
  }
  if (Number.isFinite(peak) && peak - health >= HEALTH_DROP_EPS) return true;
  // 没有 tick 的时候退化成「和上一帧比」。
  const previous = recall(mem, "healthPrev");
  if (previous !== null && previous - health >= HEALTH_DROP_EPS) return true;
  return false;
}

/**
 * 记一帧血量，供下一帧判断「还在不在掉血」。
 * 第 35 代：同样自带 isFinite 闸门 —— null（不知道）不进样本，不会污染历史。
 */
function noteHealth(mem, clock, health) {
  if (!Number.isFinite(health)) return;
  if (clock > 0) {
    healthSamples.push({ at: clock, value: health });
    while (healthSamples.length > 0 && clock - healthSamples[0].at > HEALTH_HISTORY_MS) {
      healthSamples.shift();
    }
    if (healthSamples.length > MAX_HEALTH_SAMPLES) {
      healthSamples.splice(0, healthSamples.length - MAX_HEALTH_SAMPLES);
    }
  }
  remember(mem, "healthPrev", health);
}

/* ── 供给判据（第 34 代：唯一口径在 lib/value.js）────────────────── */

/**
 * 毒液的本地兜底判据。**语义必须与 lib/value.isToxicFluid 一模一样** ——
 * 兜底少一条，就等于把同一颗雷又埋回去（漂白剂 / 染发剂 fluid.poisonous = true）。
 * 只在 lib 里取不到函数时才会被走到。
 */
function localToxicFluid(item) {
  const fluid = item && item.fluid;
  if (!fluid) return false;
  return fluid.poisonous === true || fluid.tainted === true;
}

/**
 * 能吃的本地兜底：与 lib/value.isEdibleFood 同口径 ——
 * 必须有 food 字段；生肉（dangerousUncooked）、腐烂、烧焦、有毒、污染一律不算。
 * 注意 dangerousUncooked 这一档与 cooked 无关：lib 就是这么判的，兜底不许自己发明第三种。
 */
function localEdibleFood(item) {
  const food = item && item.food;
  if (!food) return false;
  if (food.dangerousUncooked === true) return false;
  if (food.rotten === true || food.burnt === true) return false;
  if (food.poison === true || food.tainted === true) return false;
  return true;
}

/** 能喝的本地兜底：与 lib.isDrinkItem 同口径 —— 没 food 字段、有量、且不是毒液。 */
function localDrinkItem(item) {
  if (!item) return false;
  if (item.food) return false;
  const fluid = item.fluid;
  if (!fluid) return false;
  if (!(Number(fluid.amount) > 0)) return false;
  // 这一行就是「水 3 件里两瓶是漂白剂」的病根：兜底也必须查毒液。
  return !localToxicFluid(item);
}

/**
 * 这件东西现在能不能吃。唯一口径是 lib/value.isEdibleFood（第 34 代）。
 * equipped === true 的东西一律排除：穿在身上的衣物不可能拿来吃。
 */
function itemEdibleNow(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (typeof lib.isEdibleFood === "function") return lib.isEdibleFood(item) === true;
  return localEdibleFood(item);
}

/**
 * 这件东西现在能不能喝。唯一口径是 lib/value.isDrinkItem（第 34 代）：
 * 牛奶这类没有 food 字段的液体走这条；毒液、空瓶都不算。
 * equipped === true 的东西一律排除。
 */
function itemDrinkNow(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (typeof lib.isDrinkItem === "function") return lib.isDrinkItem(item) === true;
  return localDrinkItem(item);
}

/**
 * 背包里到底有没有「真能吃的 / 真能喝的 / 真能当敷料的」。
 *
 * **按需调用**：只有饥渴数值真的过了 VITALS_TRIGGER 那一帧才值得清点一次
 * （见 stepInner 第 7 条）。平时这一帧连一次库存遍历都不做 —— 4Hz 的预算很紧。
 *
 * 判据本身不在这个函数里：能吃 / 能喝一律问 lib/value，本文件不再自攒一份。
 * 第 34 代的现场就是两套口径并存：lib 判毒液，这里判 amount > 0，于是漂白剂算成了水。
 */
function supplyOf(raw) {
  const items = listOf(((raw || {}).inventory || {}).items);
  let food = false;
  let drink = false;
  let dressing = false;
  for (const item of items) {
    if (!item) continue;
    if (item.equipped === true) continue;
    if (!food && itemEdibleNow(item)) food = true;
    if (!drink && itemDrinkNow(item)) drink = true;
    if (!dressing && itemIsDressing(item)) dressing = true;
    // 三样都齐了就不必再往下扫：一趟背包最多也就二三十件。
    if (food && drink && dressing) break;
  }
  return { food: food, drink: drink, dressing: dressing };
}

/* ── 敷料清点（唯一闸门；改成扁平取用）────────────────────────── */

/**
 * 这件东西已经用光了吗（drainable.usesLeft ≤ 0）。
 * 第 32 代：一块用光的抹布包不住伤口，别拿它骗自己「手里有敷料」。
 * 字段缺失 / 不是数字时按「没用过」处理 —— 缺数据不许把救命的东西判没。
 */
function dressingUsedUp(item) {
  const drainable = item && item.drainable;
  if (!drainable || typeof drainable !== "object") return false;
  const left = drainable.usesLeft;
  if (left === undefined || left === null || left === "") return false;
  const value = Number(left);
  if (!Number.isFinite(value)) return false;
  return value <= 0;
}

/**
 * 这件东西能不能直接包伤口（绷带 / 创可贴 / 纱布 / 碎布条 / **抹布**）。
 * 第 32 代：抹布 / 洗碗布（DishCloth / DishTowel）本来就能直接包，不需要先撕。
 */
function itemIsDressing(item) {
  if (!item) return false;
  if (item.equipped === true) return false;
  if (typeof lib.isDressingItem === "function") return lib.isDressingItem(item) === true;
  if (dressingUsedUp(item)) return false;
  const medical = item.medical;
  if (medical && medical.canBandage === true) return true;
  return CLOTH_DRESSING_HINT.test(String(item.fullType || "") + " " + String(item.name || ""));
}

/**
 * 这件东西能不能撕成布条。
 * 第 21 代：引擎显式标记是权威，但**有穿戴槽位的衣物同样是候选** ——
 * 袜带 / 防汗带 / 皮带 / 四角裤都没有 rippable 字段，却都能撕。
 * 撕没撕成由 skills/make_bandage.js 回读背包验收，这里只负责「值不值得派人去撕」。
 */
function itemIsRippable(item) {
  if (!item) return false;
  if (typeof lib.isTearCandidate === "function") return lib.isTearCandidate(item) === true;
  if (typeof lib.isRippableCloth === "function") return lib.isRippableCloth(item) === true;
  if (item.rippable === true) return true;
  if (String(item.rippable || "") === "RipClothing") return true;
  if (item.rippableWorn === true) return true;
  if (String(item.rippableWorn || "") === "RipClothing") return true;
  const clothing = item.clothing;
  if (!clothing || typeof clothing !== "object") return false;
  const slot = String(clothing.bodyLocation || "");
  if (slot === "" || /bandage/i.test(slot)) return false;
  return /^clothing$/i.test(String(item.category || ""));
}

/** 本地兜底：背包里几件现成敷料。 */
function localDressingCount(raw) {
  let count = 0;
  for (const item of listOf(((raw || {}).inventory || {}).items)) {
    if (itemIsDressing(item)) count += 1;
  }
  return count;
}

/** 本地兜底：背包里几件可撕成布条的衣物。 */
function localCarriedClothCount(raw) {
  let count = 0;
  for (const item of listOf(((raw || {}).inventory || {}).items)) {
    if (itemIsRippable(item)) count += 1;
  }
  return count;
}

/** 本地兜底：半径内装着布或敷料的容器有几个、里面各有多少件。 */
function localContainerCloth(raw, radius) {
  let cloth = 0;
  let dressing = 0;
  let boxes = 0;
  for (const box of listOf(((raw || {}).containers || {}).containers)) {
    if (!box) continue;
    const distance = Number(box.distance);
    if (Number.isFinite(distance) && distance > radius) continue;
    let hit = false;
    for (const item of listOf(box.items)) {
      if (itemIsDressing(item)) {
        dressing += 1;
        hit = true;
        continue;
      }
      if (itemIsRippable(item)) {
        cloth += 1;
        hit = true;
      }
    }
    if (hit) boxes += 1;
  }
  return { cloth: cloth, dressing: dressing, boxes: boxes };
}

/**
 * 现场布源全貌。四个数字就是「该不该派活」的全部依据。
 * 两道独立复核：扁平取用 + 本地再数一遍背包，本地有布就绝不许报零布源。
 */
function dressingCounts(raw) {
  const radius = CLOTH_SOURCE_RADIUS;
  const options = { radius: radius };

  let carriedDressing = null;
  let carriedCloth = null;
  let containerCloth = 0;
  let containerDressing = 0;
  let boxes = 0;

  if (typeof lib.carriedDressingCount === "function") {
    const value = Number(lib.carriedDressingCount(raw));
    if (Number.isFinite(value)) carriedDressing = Math.max(0, Math.round(value));
  }
  if (typeof lib.carriedClothCount === "function") {
    const value = Number(lib.carriedClothCount(raw));
    if (Number.isFinite(value)) carriedCloth = Math.max(0, Math.round(value));
  }
  if (typeof lib.containerSources === "function") {
    const info = lib.containerSources(raw, options);
    if (info && typeof info === "object") {
      const cloth = Number(info.cloth);
      const dressing = Number(info.dressing);
      const boxCount = Number(info.boxes);
      if (Number.isFinite(cloth)) containerCloth = Math.max(0, Math.round(cloth));
      if (Number.isFinite(dressing)) containerDressing = Math.max(0, Math.round(dressing));
      if (Number.isFinite(boxCount)) boxes = Math.max(0, Math.round(boxCount));
    }
  } else {
    const local = localContainerCloth(raw, radius);
    containerCloth = local.cloth;
    containerDressing = local.dressing;
    boxes = local.boxes;
  }
  if (carriedDressing === null) carriedDressing = localDressingCount(raw);
  if (carriedCloth === null) carriedCloth = localCarriedClothCount(raw);

  let clothSource = -1;
  if (typeof lib.clothSourceCount === "function") {
    const value = Number(lib.clothSourceCount(raw, options));
    if (Number.isFinite(value)) clothSource = Math.max(0, Math.round(value));
  }
  if (clothSource < 0) clothSource = carriedCloth + containerCloth + containerDressing;

  // 第二道复核：权威口径说 0，本地也要同意才许报零。
  if (carriedCloth === 0 && clothSource === 0) {
    const localCloth = localCarriedClothCount(raw);
    if (localCloth > 0) {
      carriedCloth = localCloth;
      clothSource = carriedCloth + containerCloth + containerDressing;
    }
    const localDressing = localDressingCount(raw);
    if (localDressing > 0) {
      carriedDressing = Math.max(carriedDressing, localDressing);
      clothSource = Math.max(clothSource, carriedCloth + containerCloth + containerDressing);
    }
  }

  return {
    clothSource: clothSource,
    carriedDressing: carriedDressing,
    carriedCloth: carriedCloth,
    containerCloth: containerCloth,
    containerDressing: containerDressing,
    boxes: boxes,
    radius: radius
  };
}

/** 现场还有没有值得派活的东西：布源（含附近容器）或者手里现成的敷料。 */
function hasRescueMaterial(counts) {
  if (!counts) return false;
  return counts.carriedDressing > 0 || counts.clothSource > 0;
}

/**
 * 「这一帧什么都没做」的账。静默是允许的，无声无息不允许。
 */
function noteDressingIdle(mem, clock, counts, why) {
  const reason = String(why || "no_cloth_source");
  dressingIdle = {
    gate: "dressing_self_rescue",
    at: Number.isFinite(clock) ? clock : 0,
    clothSource: counts ? counts.clothSource : 0,
    carriedDressing: counts ? counts.carriedDressing : 0,
    carriedCloth: counts ? counts.carriedCloth : 0,
    boxes: counts ? counts.boxes : 0,
    radius: counts ? counts.radius : CLOTH_SOURCE_RADIUS,
    reason: reason
  };
  remember(mem, "dressingIdleAt", dressingIdle.at);
  remember(mem, "dressingIdleCloth", dressingIdle.clothSource);
  remember(mem, "dressingIdleDressing", dressingIdle.carriedDressing);
  if (mem && typeof mem === "object") mem.dressingIdleReason = reason;
  if (reason !== "") cooldownReason = reason;
  return "bleeding_no_cloth_source(clothSource=" + dressingIdle.clothSource
    + ",carriedDressing=" + dressingIdle.carriedDressing
    + ",radius=" + dressingIdle.radius + ")";
}

/** 给静默返回附上那份明细（只做旁观日志，不改变动作语义）。 */
function idleResult(reason) {
  return {
    interrupt: false,
    action: null,
    reason: reason,
    log: {
      gate: dressingIdle.gate,
      at: dressingIdle.at,
      clothSource: dressingIdle.clothSource,
      carriedDressing: dressingIdle.carriedDressing,
      carriedCloth: dressingIdle.carriedCloth,
      boxes: dressingIdle.boxes,
      radius: dressingIdle.radius
    }
  };
}

/** 已经包上、但快要失效的绷带。 */
function fadingBandage(raw) {
  const state = (raw || {}).state || {};
  const wounds = listOf(state.injuries);
  for (const wound of wounds) {
    if (wound.bandaged !== true) continue;
    const life = Number(wound.bandageLife);
    if (!Number.isFinite(life)) continue;
    if (life <= 0.9) return wound;
  }
  return null;
}

/** 直接包：手上已经有现成敷料时的第一个动作，别绕。 */
function bandageAction() {
  return { name: "bandage", params: { emergency: true } };
}

/** 找敷料：先包里找、再翻附近容器、最后兜一圈。 */
function searchDressingAction() {
  return {
    name: "run_skill",
    params: {
      skill: "find_dressing",
      params: { maxDist: 6, maxSweep: 8, preferCloth: true }
    }
  };
}

/**
 * 撕衣服做布条：唯一不依赖容器的补给路线。
 * 第 21 代：技能自己会遍历背包挑候选、先脱再撕、撕完回读，所以这里只需要派它。
 */
function makeBandageAction() {
  return {
    name: "run_skill",
    params: {
      skill: "make_bandage",
      params: { maxDist: 6, maxTakes: 4, tries: 5 }
    }
  };
}

/** 进屋搜刮：真正能走到有布的地方的路线（门 / 窗 → 室内容器 → 医疗优先）。 */
function houseRaidAction() {
  return {
    name: "run_skill",
    params: {
      skill: "house_raid",
      params: { maxDist: 24 }
    }
  };
}

/**
 * 流血且没有现成敷料时，这一帧该派哪条补给路线。
 * 判据是**现场有没有布、布在哪里**，不是「上次派过什么」。
 */
function nextTreatAction(raw, counts, attempts) {
  const info = counts || dressingCounts(raw);
  if (info.carriedDressing > 0) return bandageAction();
  if (!hasRescueMaterial(info)) return null;
  const round = Number.isFinite(Number(attempts)) ? Number(attempts) : 0;
  const rotate = round > 0 && round % 3 === 2;
  // 身上就有能撕的衣服：直接撕，别绕去翻箱子。
  if (info.carriedCloth > 0) return makeBandageAction();
  // 布在附近容器里：翻箱；每三轮换一次进屋搜刮。
  if (info.boxes > 0) return rotate ? houseRaidAction() : searchDressingAction();
  // 12 格内确实有布，却既不在身上也不在任何附近容器里：只剩「走过去找」这一条。
  return searchDressingAction();
}

/** 粘性处理窗口还有效吗。 */
function treatHoldActive(mem, clock) {
  const until = recall(mem, "treatHoldUntil");
  if (until === null) return false;
  if (!(clock > 0)) return true;
  return clock < until;
}

/** 开一个粘性窗口：从这一刻起 STICKY_TREAT_MS 之内不撤离。 */
function grantTreatHold(mem, clock) {
  const until = clock > 0 ? clock + STICKY_TREAT_MS : null;
  remember(mem, "treatHoldUntil", until);
  const count = recall(mem, "treatHoldCount");
  remember(mem, "treatHoldCount", (Number.isFinite(count) ? count : 0) + 1);
  remember(mem, "treatRetryAt", null);
  remember(mem, "treatDispatchCount", 0);
  return until;
}

function clearTreatHold(mem) {
  remember(mem, "treatHoldUntil", null);
  remember(mem, "treatHoldCount", 0);
  remember(mem, "treatRetryAt", null);
  remember(mem, "treatDispatchCount", 0);
}

/** 限流状态：这一帧是不是还在「不许重派」的窗口里。 */
function coolingNow(mem, clock, key) {
  const at = recall(mem, key);
  if (at === null) return false;
  if (!(clock > 0)) return true;
  return clock < at;
}

/**
 * 进冷却：这么久之内这条线只许返回 { interrupt:false, action:null }。
 */
function startCooldown(mem, clock, why, durationMs) {
  const asked = Number(durationMs);
  const span = Number.isFinite(asked) && asked > 0 ? asked : SEARCH_COOLDOWN_MS;
  remember(mem, "searchCooldownUntil", clock > 0 ? clock + span : null);
  remember(mem, "searchFail", 0);
  remember(mem, "treatDispatchCount", 0);
  remember(mem, "treatRetryAt", null);
  cooldownReason = String(why || "");
  return true;
}

/** 把这条线的记忆清干净（伤口处理好了 / 敷料到手了）。 */
function clearSearchMemory(mem) {
  remember(mem, "dressingBleedSince", null);
  remember(mem, "dressingAttempts", null);
  remember(mem, "searchFail", 0);
  remember(mem, "searchCooldownUntil", null);
  remember(mem, "treatDispatchCount", 0);
  cooldownReason = "";
}

/**
 * 「流着血、身上又一件敷料都没有」这个状态已经持续多久（毫秒）。
 */
function dressingBleedFor(mem, now) {
  const since = recall(mem, "dressingBleedSince");
  if (since === null) {
    remember(mem, "dressingBleedSince", now);
    return 0;
  }
  if (!(now > 0) || !(since > 0)) return 0;
  return Math.max(0, now - since);
}

/**
 * 派一次补给动作，并记账。
 * 返回对象的 action 为 null 表示「这一帧什么都不许派」：调用方必须闭嘴。
 */
function treatDispatch(mem, clock, counts, bodyFree, losingByHealth) {
  const info = counts || dressingCounts({});

  // 一、闸门：现场真的没有布可拿。不派、不打断，只记账。
  if (!hasRescueMaterial(info)) {
    const why = noteDressingIdle(mem, clock, info, "no_cloth_source");
    return { interrupt: false, action: null, reason: why, silent: true };
  }

  // 二、手里已有现成敷料：直接包，别绕（也不用动搜索账本）。
  if (info.carriedDressing > 0) {
    remember(mem, "dressingSearchAt", clock);
    remember(mem, "treatRetryAt", clock);
    return { interrupt: false, action: bandageAction(), reason: "bleeding_bandage_direct" };
  }

  const attempts = recall(mem, "dressingAttempts");
  const round = Number.isFinite(attempts) ? attempts : 0;
  const action = nextTreatAction(null, info, round);
  if (action === null) {
    startCooldown(mem, clock, "no_cloth_source", SEARCH_COOLDOWN_MS);
    return {
      interrupt: false,
      action: null,
      reason: noteDressingIdle(mem, clock, info, "no_route"),
      silent: true
    };
  }

  remember(mem, "dressingSearchAt", clock);
  remember(mem, "dressingAttempts", round + 1);

  const dispatchedRaw = recall(mem, "treatDispatchCount");
  const dispatched = (Number.isFinite(dispatchedRaw) ? dispatchedRaw : 0) + 1;
  remember(mem, "treatDispatchCount", dispatched);

  const fails = recall(mem, "searchFail");
  const next = (Number.isFinite(fails) ? fails : 0) + 1;
  remember(mem, "searchFail", next);

  if (dispatched >= SEARCH_FAIL_LIMIT && losingByHealth) {
    startCooldown(mem, clock, "health_still_dropping", MATERIAL_RETRY_COOLDOWN_MS);
  } else if (next >= SEARCH_FAIL_LIMIT && losingByHealth) {
    startCooldown(mem, clock, "health_still_dropping", MATERIAL_RETRY_COOLDOWN_MS);
  }

  return {
    interrupt: !bodyFree,
    reason: info.carriedCloth > 0 ? "bleeding_tear_cloth" : "bleeding_search_dressing",
    action: action
  };
}

/**
 * 最近一次敷料派发是不是还在有效期内（条件 (b)）。
 */
function dressingSearchFresh(searchAt, clock) {
  if (searchAt === null || !(searchAt > 0)) return false;
  if (!(clock > 0)) return false;
  const age = clock - searchAt;
  if (!(age >= 0)) return false;
  return age <= SEARCH_ESCALATE_MS;
}

/* ── 感染 / 局部见底伤口（第 21 代）──────────────────────────── */

/**
 * 这处伤口算不算「敞着而且危险」：
 *   bandaged !== true，且满足 bleeding / bleedingTime > 0 / woundInfected / infected /
 *   局部 health ≤ PUTROID_LOW_HEALTH 之一。
 * 注意：这一条**与有没有鞋无关** —— 穿着鞋也一样会被咬伤、抓伤（本世代默认有鞋）。
 * 局部 health 是**部位自己的 0–100 刻度**，与身上那张总表是两回事，不经过 healthStrict。
 */
function isPutridWound(wound) {
  if (!wound) return false;
  if (wound.bandaged === true) return false;
  if (wound.bleeding === true) return true;
  const bleedTime = Number(wound.bleedingTime);
  if (Number.isFinite(bleedTime) && bleedTime > 0) return true;
  if (wound.woundInfected === true || wound.infected === true) return true;
  const health = strictNumber(wound.health);
  if (health !== null && health <= PUTROID_LOW_HEALTH) return true;
  return false;
}

/** 现在有哪些部位敞着而且危险（只读 state.injuries，读不到就给空数组）。 */
function putridParts(raw) {
  const parts = [];
  for (const wound of listOf(((raw || {}).state || {}).injuries)) {
    if (!isPutridWound(wound)) continue;
    const part = String(wound.part || "");
    if (part === "") continue;
    if (parts.indexOf(part) >= 0) continue;
    parts.push(part);
  }
  return parts;
}

/**
 * 30 秒一次的限流。量不出时钟时宁可放行一次，但同一段无时钟期间只用
 * putridBlindSent 挡一次，绝不 4Hz 连派。
 */
function putridReady(mem, clock) {
  const until = recall(mem, "putridBandageAt");
  if (clock > 0) putridBlindSent = false;
  if (until === null) return true;
  if (!(clock > 0)) return putridBlindSent !== true;
  return clock >= until;
}

/**
 * 感染 / 局部见底伤口的闸门（第 21 代）。
 * 返回 null 表示这一帧不派；否则返回 { interrupt:false, action, reason }。
 *
 * 五条同时成立才派：有那种敞着的危险伤口；没有补给技能已经在跑；
 * 手上真有布（现成敷料 → bandage，可撕衣物 → make_bandage）；距上次 ≥ 30 秒；
 * 永远 interrupt:false：正在跑的 trek / wall_follow 一步都不许被顶掉。
 */
function putridGate(mem, clock, raw, counts) {
  const parts = putridParts(raw);
  if (parts.length === 0) return null;
  if (supplySkillRunning(raw)) return null;
  const info = counts || dressingCounts(raw);
  const hasDressing = info.carriedDressing > 0;
  const hasCloth = info.carriedCloth > 0 || info.containerCloth > 0 || info.containerDressing > 0;
  if (!hasDressing && !hasCloth) return null;
  if (!putridReady(mem, clock)) return null;

  remember(mem, "putridBandageAt", clock > 0 ? clock + PUTROID_RETRY_MS : null);
  if (!(clock > 0)) putridBlindSent = true;

  const action = hasDressing ? bandageAction() : makeBandageAction();
  const head = hasDressing ? "putrid_wound_bandage" : "putrid_wound_make_bandage";
  const queued = travelSkillRunning(raw) ? "_queued_behind_travel" : "";
  return {
    interrupt: false,
    action: action,
    reason: head + queued + "(" + parts.join("、") + ")"
  };
}

/**
 * 主体：所有判据都在这里。出口处再套一层赤脚兜底闸门（见文件末尾的 step）。
 */
function stepInner(view, raw, mem) {
  const nearest = nearestHostile(view, raw);
  const pinned = pinnedNow(view, raw);
  const melee = meleeNow(raw);
  // 僵尸伸手可及 / 已经贴身时，任何移动都不许被降速 —— 牙齿比磨脚快得多。
  const contact = melee || pinned;
  const bleeding = bleedingWounds(view);
  const vitals = vitalsOf(view);
  // 第 35 代：血量只认 healthStrict。投影层的 vitals.health 是
  // lib.roundNumber(state.bodyHealth) 算出来的，原始字段一缺就变成一个假 0
  // （roundNumber(null) === 0），Number.isFinite(0) 还是真 —— 旧写法就是这个入口。
  // healthStrict 取不到任何真数字时返回 null，含义是「不知道」，不是「0 血」。
  // 第 39 代：它的实现已搬到 lib/value.healthPointsOf，返回值的单位永远是 0–100 点数
  // —— 0–1 的比例值（state.health = 0.62）会先乘 100，绝不会被当成「0.62 血」。
  const health = healthStrict(view, raw);
  const rejected = recentlyRejected(raw);
  const rawTick = Number((raw || {}).tick);
  const clock = Number.isFinite(rawTick) ? rawTick : 0;
  const busy = busyDoing(raw);
  const intent = hasIntent(raw);
  const bodyFree = !intent && !busy;

  // ── 第 26 代的三份判据：距离趋势 / 救命动作 / 贴脸冲着人来 ────────
  const closing = noteThreat(raw, nearest);
  const treatHold = treatInProgress(raw);
  const pointBlank = treatHold ? pointBlankTargeting(raw) : false;

  const endurance = enduranceOf(view, raw);
  const exhausted = endurance !== null && endurance < MIN_ENDURANCE;

  // 这一帧的敷料家底只清点一次，后面所有分岔都读同一份数字。
  const counts = dressingCounts(raw);
  const dressed = counts.carriedDressing > 0;
  const rescueMaterial = hasRescueMaterial(counts);

  // 先把「还在不在掉血」判出来，再记本帧样本（自己不能算进自己的历史）。
  // 两个函数本来就自带 Number.isFinite 闸门：health 为 null（不知道）时一律不成立，
  // 也不会污染样本历史（第 35 代：一个字都没动它们）。
  const losingByHealth = healthDropping(mem, clock, health);
  noteHealth(mem, clock, health);

  // 伤口是真的还在掉血吗？bleeding 标记不算数。
  const losingBlood = woundLosingBlood(view, raw) || losingByHealth;
  const treatWorthy = bleeding.length > 0 && losingBlood;

  // ── 赤脚兜底（第 33 代：默认情形整段不跑）─────────────────────────
  // 鞋在脚上（shoesCondition > 0）时 feetNow() 直接返回常量，连 injuries 都不扫；
  // 里程记账也不再更新 —— 有鞋的人不需要「磨脚里程」这笔账。
  const feet = feetNow(view, raw);
  const barefoot = feet.barefoot === true;
  if (barefoot) {
    const inDanger = pinned || melee || nearest < 2.5;
    footTravelNow(mem, raw, !inDanger);
  }

  // 第 22 条：赤脚兜底且附近没有真实威胁、血还够（> 25）时，移动才降成慢走。
  // 第 24 代：真实威胁进了 ESCAPE_RUN_RANGE（14 格）时 runBlocked 一律 false。
  // 鞋子完好时 barefoot 为 false，runBlocked 恒为 false —— 本世代默认就是全速。
  // 第 35 代：health 为 null（不知道）时这一小句**不成立** —— 缺数据不是「不濒死」，
  // 也不是「濒死」，它只是不许成为任何逃生例外的依据（这里从紧：不放行全速跑）。
  const threatClose = Number.isFinite(nearest) && nearest <= ESCAPE_RUN_RANGE;
  const panicHealth = health !== null && health <= PANIC_HEALTH;
  const runBlocked = barefoot && !threatClose && !panicHealth;
  // 第 25 条：撤离动作永不降速；僵尸伸手可及 / 贴身时任何移动都保留 run:true。
  const pace = (action) => ((runBlocked && !contact && !isFleeAction(action))
    ? slowDownAction(action)
    : action);
  /** 有账必留：赤脚下任何静默返回都带上这一行，但绝不据此打断谁。 */
  const footNote = () => (barefoot ? footNoteText(mem, clock) : "");
  /** 赤脚兜底就说一次「去找鞋」：60 秒一次、interrupt:false；有鞋时恒为 null。 */
  const shoeNow = () => (barefoot
    ? shoeSearchStep(mem, clock, nearest, raw, feet.feetWound)
    : null);
  /**
   * 唯一的出口（第 26 代）。所有返回都必须过这里：
   *   ① 先 pace()（赤脚慢走 + 撤离放行 + 贴身不降速）；
   *   ② 再 guardInterrupts() 过三道新闸门（距离趋势 / 救命动作 / 打断冷却）。
   * 四条老硬闸门在 guardInterrupts 里第一顺位原样放行。
   */
  const finish = (result) => guardInterrupts(paced(result, pace), {
    mem: mem,
    clock: clock,
    nearest: nearest,
    closing: closing,
    treatHold: treatHold,
    pointBlank: pointBlank
  });

  // 0) 唯一允许「抢回身体去逃跑」的情形：僵尸真的够得到，且血已经掉到要命的程度。
  //    第 35 代：health === null（不知道）时这个例外**不成立** ——
  //    缺数据绝不放行去抢一具正在挥砍的身体。
  //    第 39 代：这个 health 的单位是 0–100 点数，比例值早已换算过，门槛一个字没动。
  if (melee && health !== null && health <= ESCAPE_OVERRIDE_HEALTH) {
    clearTreatHold(mem);
    return finish(fleeResult(raw, rejected, "critical_melee_escape"));
  }

  // 0.1) 近战保护：引擎自己已经挥下去的那一刀，这一帧谁也不许喊逃。
  if (meleeGate(view, raw)) {
    return { interrupt: false, action: null, reason: "melee_action_in_flight" };
  }

  // ── 0.15) 搜刮让位给撤离（第 16 代）────────────────────────────
  // 最近真实威胁 ≤ 10 格、且最近两帧距离差为负（真的在逼近），
  // 只要身体跑的是搜刮 / 找鞋 / 找敷料类技能，就当场 interrupt:true，
  // 换成一条拉开距离的 nav_goto。排在近战保护之后、落地保护 / 赤脚兜底 / nav 让路之前。
  const lootYield = lootYieldStep(raw, mem, clock, nearest, closing);
  if (lootYield) return finish(lootYield);

  // 0.2) 手上正有一条「搬东西 / 握武器」在落地：除了濒死贴身逃生，任何分支都不许 interrupt。
  if (bodyActionLanding(mem, clock, raw)) {
    return { interrupt: false, action: null, reason: "body_action_landing" };
  }

  // ── 0.4) 赤脚兜底闸门（第 33 代：有鞋时这一整段直接跳过）──────────
  // 只在真的赤脚（鞋磨穿 / 脱落）、出血不急着处理、僵尸又远于 8 格时，
  // 60 秒派一次找鞋，永远 interrupt:false。
  if (barefoot && !treatWorthy && nearest > SHOE_QUIET_RANGE) {
    const shoeFront = shoeSearchStep(mem, clock, nearest, raw, feet.feetWound);
    if (shoeFront) return shoeFront;
  }

  // 0.5) 身体正在跑一条 nav_* 意图：除了 pinned / meleeReachable，任何分支都不许顶掉它。
  if (navIntentRunning(raw) && !pinned && !melee) {
    return { interrupt: false, action: null, reason: "nav_in_flight" };
  }

  // 撤离还走不走得成？走不成的撤离令不是逃跑，是原地打转。
  const stalled = stalledNow(raw);
  // 第 35 代：lowHealth 只认真数字。health 为 null（不知道）时一律按「不濒死、不逃」
  // 处理 —— 这条链的出口就是 low_health_escape（硬闸门，冷却都不吃），
  // 一个缺数据的假 0 曾经让它每帧全速逃离。
  // 第 39 代：这里的 health 已经是 0–100 点数，0.62 这种比例值不会再冒充濒死。
  const lowHealth = health !== null && health <= CRITICAL_HEALTH;
  const cooling = coolingNow(mem, clock, "searchCooldownUntil");

  // 撤离死锁：血量见底 + 伤口真的在掉血 + 撤离连续失败 → 放弃撤离，先处理伤口。
  if (!cooling && !treatHoldActive(mem, clock) && lowHealth && treatWorthy && stalled.stalled) {
    grantTreatHold(mem, clock);
  }

  // ── 粘性处理窗口 ──────────────────────────────────────────
  if (treatHoldActive(mem, clock)) {
    if (!treatWorthy) {
      clearTreatHold(mem);
    } else if (!rescueMaterial) {
      // 现场根本没有布可拿：这条窗口救不了任何人，却会挡住逃跑。
      clearTreatHold(mem);
      const idleNote = noteDressingIdle(mem, clock, counts, "treat_hold_no_cloth_source");
      const shoeStep = shoeNow();
      if (shoeStep) return shoeStep;
      return idleResult(idleNote);
    } else if (dressed && !busy) {
      remember(mem, "treatRetryAt", clock);
      return finish({
        interrupt: false,
        reason: "treat_hold_bandage_direct",
        action: bandageAction()
      });
    } else {
      if (cooling) {
        return { interrupt: false, action: null, reason: "treat_hold_cooling" };
      }
      if (!bodyFree) {
        return { interrupt: false, action: null, reason: "treat_hold_waiting" };
      }
      if (exhausted) {
        return { interrupt: false, action: null, reason: "treat_hold_exhausted" };
      }
      const retryAt = recall(mem, "treatRetryAt");
      if (retryAt !== null && clock > 0 && clock - retryAt < TREAT_RETRY_MS) {
        return { interrupt: false, action: null, reason: "treat_hold_cooldown" };
      }
      remember(mem, "treatRetryAt", clock);
      const dispatchedNow = treatDispatch(mem, clock, counts, bodyFree, losingByHealth);
      if (!dispatchedNow.action) {
        return idleResult(dispatchedNow.reason);
      }
      return finish(dispatchedNow);
    }
  }

  // 1) 贴身就是最高优先级。（硬闸门，一个字都没动。）
  if (pinned) {
    return finish(fleeResult(raw, rejected, "zombie_at_arm"));
  }

  // 1.1) 「靠近」不是打断理由：只有真实威胁 < 2.5 格、且最近两帧距离差为负时，
  //      zombie_closing 才允许 interrupt:true；其余一律由 guardInterrupts 降成
  //      zombie_near_no_interrupt。
  if (Number.isFinite(nearest) && nearest < ZOMBIE_CLOSING_RANGE && closing === true) {
    return finish(fleeResult(raw, rejected, "zombie_closing"));
  }

  // 2) 血见底时，跑比什么都重要 —— 前提是这条撤离令真的能落地。（硬闸门，未动。）
  //    第 35 代：这条闸门的入口只有 lowHealth，它已经显式要求 health !== null，
  //    所以「血量未知」这一帧绝不会伪造出一条 low_health_escape。
  //    第 39 代：lowHealth 用的是 0–100 点数，闸门本身一个字没动。
  if (lowHealth && nearest < 12) {
    return finish(fleeResult(raw, rejected, "low_health_escape"));
  }

  const searchAt = recall(mem, "dressingSearchAt");

  // 3) 正在找敷料、真实威胁却进了 4 米：这条搜索当场作废，先跑。
  const searchLive = dressingSearchFresh(searchAt, clock);
  if (bleeding.length > 0 && searchLive && supplySkillRunning(raw) && nearest <= ABORT_RANGE) {
    return finish(fleeResult(raw, false, "dressing_search_abort"));
  }

  // 4) 流血 + 一件现成敷料都没有 → 必须有一条真正能拿到布的路线在走。
  if (bleeding.length > 0 && !dressed) {
    dressingBleedFor(mem, clock);

    if (!rescueMaterial) {
      // 现场撕不出布。这一段不让整帧彻底静音 —— 真的赤脚时仍然要去找鞋
      // （找鞋本身就在减少新的伤口，而且它 interrupt:false，不会顶掉任何人）。
      const idleNote = noteDressingIdle(mem, clock, counts, "no_cloth_source");
      const shoeStep = shoeNow();
      if (shoeStep) return shoeStep;
      return idleResult(idleNote);
    }

    if (cooling) {
      return { interrupt: false, action: null, reason: "dressing_search_cooling" };
    }
    const lootCooling = coolingNow(mem, clock, "lootAt");
    const sinceDispatch = searchAt !== null && clock > 0 ? clock - searchAt : Infinity;
    const ready = bodyFree || sinceDispatch >= RETRY_MIN_MS;
    if (!busy && !lootCooling && ready) {
      if (exhausted) {
        return { interrupt: false, action: null, reason: "exhausted_hold_for_endurance" };
      }
      if (!bodyFree && combatIntentRunning(raw)) {
        return { interrupt: false, action: null, reason: "bleeding_search_wait_combat" };
      }
      const dispatchedNow = treatDispatch(mem, clock, counts, bodyFree, losingByHealth);
      if (!dispatchedNow.action) {
        return idleResult(dispatchedNow.reason);
      }
      return finish(dispatchedNow);
    }
  } else {
    // 敷料到手、或伤口已经包上不再流血：把这几条记忆清干净。
    clearSearchMemory(mem);
  }

  // 5) 流血 + 真的安全 + 身上有敷料 → 包扎。没有敷料就别下空令。
  if (bleeding.length > 0 && dressed && !busy && nearest > TREAT_RANGE) {
    return finish({
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: bandageAction()
    });
  }

  // 6) 敷料快失效：立刻换。伤口敞着比饿着更危险。
  const fading = fadingBandage(raw);
  if (fading && dressed && !busy && nearest > TREAT_RANGE) {
    return finish({
      interrupt: false,
      reason: "bandage_failing_rewrap",
      action: bandageAction()
    });
  }

  // ── 6.3) 赤脚兜底 ⇒ 去找鞋（第 33 代：有鞋时 shoeNow() 恒为 null）──────
  const shoeStep = shoeNow();
  if (shoeStep) return shoeStep;

  // ── 6.4) 感染 / 局部见底的伤口（第 21 代，第 20 条）──────────────
  // 第 32 代：抹布算现成敷料，所以这一档在「背包里只有抹布」时也会真的派 bandage。
  const putrid = putridGate(mem, clock, raw, counts);
  if (putrid) return finish(putrid);

  // 7) 饥渴兜底。
  const hunger = Number(vitals.hunger);
  const thirst = Number(vitals.thirst);
  // 第 35 代：安静档同样只认真数字的 health —— null（不知道）时 panicHealth 为 false，
  // 也就是「不知道血量」不许冒充「已经慌到不能吃喝」。
  const quiet = bodyFree && nearest > 6 && !panicHealth;
  if (!quiet) {
    const note = footNote();
    return note === ""
      ? { interrupt: false, action: null }
      : { interrupt: false, action: null, reason: note };
  }

  // 供给清点是懒的（第 34 代）：饥渴都没过线，这一帧一次库存遍历都不做。
  const thirstHigh = Number.isFinite(thirst) && thirst >= VITALS_TRIGGER;
  const hungerHigh = Number.isFinite(hunger) && hunger >= VITALS_TRIGGER;
  const supply = (thirstHigh || hungerHigh) ? supplyOf(raw) : null;
  // 能不能喝只看 lib.isDrinkItem：毒液（漂白剂 / 染发剂）与空瓶都不算「有水」。
  const parched = thirstHigh && supply !== null && supply.drink === true;
  const starving = hungerHigh && supply !== null && supply.food === true;

  if (parched || starving) {
    return finish({
      interrupt: false,
      reason: starving ? "starving_fix_vitals" : "parched_fix_vitals",
      action: {
        name: "run_skill",
        params: {
          skill: "eat_drink",
          params: { hungerThreshold: 0.5, thirstThreshold: 0.5, maxItems: 3 }
        }
      }
    });
  }

  // 什么都没派：真的赤脚时留一行账，方便观众与日志对上号；有鞋时安静。
  const note = footNote();
  if (note !== "") return { interrupt: false, action: null, reason: note };
  return { interrupt: false, action: null };
}

/**
 * 对外的 step：先跑主体，再补一行「僵尸就在旁边但没打断」的账，
 * 最后把动作过一遍赤脚兜底硬闸门（第 33 代：有鞋时一步就返回同一个引用）。
 * interrupt / reason / log 一个字都不改。
 */
export function step(view, raw, mem) {
  const result = stepInner(view, raw, mem);
  if (!result) return result;

  let out = result;
  if (!out.reason) {
    const nearest = nearestHostile(view, raw);
    if (Number.isFinite(nearest) && nearest <= ZOMBIE_NEAR_RANGE) {
      out = Object.assign({}, out, { reason: "zombie_near_no_interrupt" });
    }
  }
  if (!out.action) return out;

  // 僵尸伸手可及 / 已经贴身：赤脚下也不许把 run 抹掉。
  const keepRun = meleeNow(raw) || pinnedNow(view, raw);
  const gated = barefootGate(out.action, raw, keepRun);
  if (gated === out.action) return out;
  return Object.assign({}, out, { action: gated });
}

export const CONSTANTS = {
  TREAT_RANGE: TREAT_RANGE,
  ABORT_RANGE: ABORT_RANGE,
  CRITICAL_HEALTH: CRITICAL_HEALTH,
  PANIC_HEALTH: PANIC_HEALTH,
  VITALS_TRIGGER: VITALS_TRIGGER,
  REJECT_WINDOW_MS: REJECT_WINDOW_MS,
  RETRY_MIN_MS: RETRY_MIN_MS,
  SEARCH_ESCALATE_MS: SEARCH_ESCALATE_MS,
  STICKY_TREAT_MS: STICKY_TREAT_MS,
  TREAT_RETRY_MS: TREAT_RETRY_MS,
  ESCAPE_OVERRIDE_HEALTH: ESCAPE_OVERRIDE_HEALTH,
  ESCAPE_RUN_RANGE: ESCAPE_RUN_RANGE,
  LOOT_YIELD_RANGE: LOOT_YIELD_RANGE,
  ZOMBIE_CLOSING_RANGE: ZOMBIE_CLOSING_RANGE,
  ZOMBIE_NEAR_RANGE: ZOMBIE_NEAR_RANGE,
  POINT_BLANK_RANGE: POINT_BLANK_RANGE,
  INTERRUPT_COOLDOWN_MS: INTERRUPT_COOLDOWN_MS,
  LANDING_GRACE_MS: LANDING_GRACE_MS,
  MELEE_GRACE_MS: MELEE_GRACE_MS,
  MELEE_ESCAPE_HEALTH: MELEE_ESCAPE_HEALTH,
  SURROUND_RANGE: SURROUND_RANGE,
  SURROUND_MIN: SURROUND_MIN,
  MELEE_RECENT_WINDOW: MELEE_RECENT_WINDOW,
  HEALTH_DROP_WINDOW_MS: HEALTH_DROP_WINDOW_MS,
  HEALTH_DROP_EPS: HEALTH_DROP_EPS,
  MIN_ENDURANCE: MIN_ENDURANCE,
  SEARCH_FAIL_LIMIT: SEARCH_FAIL_LIMIT,
  SEARCH_COOLDOWN_MS: SEARCH_COOLDOWN_MS,
  MATERIAL_RETRY_COOLDOWN_MS: MATERIAL_RETRY_COOLDOWN_MS,
  LOOT_RETRY_MS: LOOT_RETRY_MS,
  CONTAINER_RADIUS: CONTAINER_RADIUS,
  CLOTH_SOURCE_RADIUS: CLOTH_SOURCE_RADIUS,
  PUTROID_LOW_HEALTH: PUTROID_LOW_HEALTH,
  PUTROID_RETRY_MS: PUTROID_RETRY_MS,
  SHOE_SEARCH_RADIUS: SHOE_SEARCH_RADIUS,
  SHOE_RETRY_MS: SHOE_RETRY_MS,
  SHOE_QUIET_RANGE: SHOE_QUIET_RANGE,
  BAREFOOT_LEG_CAP: BAREFOOT_LEG_CAP,
  BAREFOOT_RUN_MIN_HEALTH: PANIC_HEALTH
};
