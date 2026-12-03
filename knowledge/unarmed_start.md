# 空手开局怎么活：现场黑盒实测行动清单

> 本文每一条都是**现场实测**（第 49、50 两代末段黑盒轨迹 + 遥测回读 + 两代对照 + 第 52 代出生屋试钥匙 + 第 53 代 building 18 翻空 13 个容器 + 第 54 代同栋楼客厅货架上摸到杠铃 `minDamage 1.8` + 第 62 代废车场逐帧实测 + 第 62 代进屋被拽出去逐帧实测），不是推测。
> 凡是与本文冲突的旧注释、旧浮字、旧直觉，一律以本文为准。
> 武器产出这一条已经**被推翻过一次**（第 54 代反证），见 G 与 `knowledge/first_weapon.md`。
> 「废车场算不算武器产地」这一条**已经被修正过一次**（第 62 代反证），见阶段 0 止损线与 `knowledge/landmarks_day1.md` §六。
> 「进屋关上门算不算安全」这一条**已经被修正过一次**（第 62 → 63 代），见 I 节与判据对照表。

## 一句话

空手不是「弱一点」，是**没有还手手段**：被抱住时冲刺是空转，只有战斗姿态的推搡与 peel 能拉开距离；
而任何一次横穿开阔地都会把整条街的僵尸攒到身后。
所以空手阶段唯一的目标是 —— **在掩体之间做短距离移动，直到手里有一把 minDamage ≥ 0.9 的近战武器。**
而在做任何移动之前，第一步是**在出生屋里搜身、试钥匙**（第 52 代实测：这一步就能多开两间装满布料和工具的房间），
第二步是**把这栋出生屋翻到底**。

关于「民居到底出不出武器」，正确的说法只有一句：
**民居要翻到底再下判断 —— 客厅货架 / 书架 / 衣柜 / 车库会摆体育器材，杠铃的 minDamage 是 1.8。**
（第 54 代 building 18 客厅货架 `obj:2149,6092,0:2:0` 实测，当场握住 `Base.BarBell 15/15`。
第 53 代「民居最高只出 0.3」的结论**是错的**：那一代只解剖了 kitchen / laundry 的台面抽屉，
客厅货架从未被读过。详见 G 与 `knowledge/first_weapon.md`。）
`minDamage` 判据（0.9）一个字都没变，变的是「别把单件弱武器的读数当成房型上限」。

---

## 铁证（每条都在轨迹里查得到）

### A. 空手 / 均伤 0.1~0.5 时，被抱住下发的 `run:true` 冲刺是空转 —— 实测

- 现场判据：贴身约 **0.4 米**（`reflex/guard.js` 的 `GRAB_DIST = 0.9` 米以内）。这个距离上引擎不接受位移。
- 第 50 代末段：guard 反复下发 `run:true` 的 `nav_head`，最近距离在 **0.07 ~ 0.86 米之间摆动十余次**；
  8.6 秒里 6 次 `run:true`，生命 **79% → 39%**。
- 第 51 代末段（同一形状）：12.5 秒内 4 次 `run:true`（SW / SE / W），对应的最近距离是
  **0.55 / 0.06 / 1.11 / 0.37 米**；同一段时间地标「超市」距离 **70 → 71 格**，也就是**净位移≈0**；
  人掉到 58.2% 血、流血 7 处、未包扎感染 5 处。
- 结论：冲刺本质是「烧耐力换距离」。被抱住时它换不回距离，只剩代价 ——
  烧耐力、烧帧、并且把正在起作用的姿态顶掉。

### B. 同条件下 `combat_stance clear_pocket` 的推搡与 peel 真的有效 —— 实测

- 第 50 代开头 `control.combat` 回读：`stance = clear_pocket`、`phaseName = peel`、`retreatFrames = 155`。
- 就在那个相位里，最近距离从 **0.4 米一路拉到 7.86 米**（相邻两帧快照之间），人真的脱身了。
- 所以空手贴脸时的正确做法是**让引擎把 peel 跑完**，绝不要用冲刺顶掉它。
  `reflex/guard.js` 的 `grabbed_hold_peel` 就是这么写的：距离 ≤ `GRAB_DIST`、手里打不疼（含空手）、
  `control.combat.stance` 已经是 `clear_pocket` 时，本帧什么都不发（`interrupt:false` / `action:null`）。
- 硬上限保留：连续持有超过 `GLUE_HOLD_MAX = 24` 帧（4Hz → 6 秒）还没拉开，就交回「能跑就跑」。
  死等的形状第 43 代吃过一次（原地站 5 秒，伤口 1 → 7 处）。

### C. 空手绝不横穿城镇去远处高价值地标 —— 实测（两代同一种死法）

- 第 49、50 两代都是空手（钢笔均伤 0.1 / 无武器），都朝 **70 ~ 150 格外**的超市走。
- 走的过程中身后聚集的僵尸越来越多，`sectors` 僵尸数 **2 → 4 → 9**。
- 结局：在**开阔街面**被贴上咬死，**两代击杀 0**。
- 机械原因（引擎事实）：奔跑噪音传播半径极大；开阔街面没有视线阻断；步行只比普通僵尸略快，
  所以「走」也拉不开 —— 真正能切断追踪的是建筑转角、灌木树林、进屋关门。
- 结论：地标价值再高，空手也不值当。**空手阶段不要立项 70 格以上、途中没有掩体覆盖的目标。**
  （第 53 代补充：这条不是「不许去车库/工具棚」，而是「不许一条直线横穿过去」——见 G 的分段挪法。
  第 62 代补充：**「露天没容器」的场地即使在地标表上很近，也照样算「没有掩体覆盖」**——见阶段 0 止损线与
  `knowledge/landmarks_day1.md` §六。）

### D. 正确开局顺序 —— 实测

1. **先在出生屋及其紧邻街区找武器**：翻容器（抽屉 / 衣柜 / 厨房台面 / 储物柜 / **客厅货架 / 书架 / 车库**），
   屋与屋之间短距离移动，用墙体转角切视线。
2. 判据只有一条：`lib.weapon.usableForCombat(item)`，口径是 `COMBAT_RULE.minDamage = 0.9`。
   **minDamage ≥ 0.9 才算「手里有武器」。** 均伤 0.1~0.5 的东西（钢笔、开罐器、木桩、菜刀、煎锅）在判据上等于空手：
   不为它们绕路，更不用它们站桩换血 —— 第 13 / 14 代分别用 0.4 与 0.53 的东西站桩，
   66% → 0 只用 3 分钟、武器 5/5 满耐久、**零击杀**。
3. 拿到之前，每一段移动都要满足三条：**短**（≤ 12 格，出屋后一段一停）、**贴掩体 / 贴墙**、
   **随时能进一栋屋子关门**。
4. 手上的东西过 0.9 之后，才轮到第二件事（背包、水、食物、远处地标），
   也才允许「必要时主动清理落单僵尸」（见阶段 3）。

### E. 被追时用建筑切视线，比在街面跑有效 —— 实测

- 街面 `run:true` 的代价已经在 C 里数过：`sectors` 僵尸数 2 → 4 → 9，最后被围死。
- 建筑是可靠的脱身手段：**进屋关门 / 翻窗**（`door_toggle` / `climb_window`）一次就能把追踪者留在门外，
  这是机制里唯一「一次断干净」的动作；绕转角次之；直线奔跑最差。
- 空手时尤其如此：宁可多绕一栋楼，也不要在开阔地做长距离位移。

### F. 出生屋第一件事是搜身试钥匙，而且 unlock 是异步的 —— 第 52 代实测（building 18）

这一条是本文最早的一步，比「找武器」还早：**出生时身上可能已经握着这栋楼的钥匙。**

- 出生屋（building 18，`state.roomName = livingroom`）里，`inventory.items` 里躺着
  `Base.KeyRing`（名字形如「Chantel Jarrett的钥匙圈」，`category = Container`，
  `bag{capacity:1, weightReduction:85}`）。它**不是背包**（capacity 1 是挂腰小袋），
  但它是开门的唯一凭证 —— 别丢、别塞进包里、别嫌它占行。
- 同楼两扇内门 `door:2156,6088,0:3` 与 `door:2158,6088,0:4`，快照都是 `locked:true`。
  手持这把钥匙圈发 `door_toggle{objectKey, op:"unlock"}`，**两扇都真的解锁成功**，
  回读 `doors.doors[].locked` 变成 `false`。
- **但 unlock 是异步落地的：**`door:2158,6088,0:4` 在 unlock 之后紧接着发 `op:"open"`，吃回一条 **HTTP 409 locked**。
  回读该 `objectKey` 的 `locked`，确认已是 `false`，再发一次 `open` 才成功。
  所以正确序列是：`unlock` → **等下一帧快照、回读 `locked === false`** → `open` → 再 `nav_goto` 进去。
  重复发 `unlock` 只是续租，不会让它更快落地。
- 出生屋通常**只有 livingroom 被翻过**（第 52 代那一帧 5 个容器全是 livingroom 的：书架、冰箱、冷冻柜）。
  用钥匙串把内门打开，才能进到 kitchen / bathroom / laundry —— 而那些房间才是
  **布料（床单、毛巾、可撕 T 恤 → 布条）** 和 **工具（开罐器之类）** 的真正来源。
  换句话说：不试钥匙，就等于把整栋楼一半的补给锁在门后。
- 出口这一条必须单独确认：**`doors` 里 `exterior:true` 且 `locked:false` 的那扇门才是安全出口。**
  building 18 的 **4 扇窗 `climbable` 全是 `false`**，`climb_window` 这条路根本不存在；
  唯一可用出口是 `exterior:true`、`locked:false` 的 `door:2161,6087,0:3`。
  不看这一条就往外走，只会在打不开的窗前反复试、把时间耗在门口。
- 顺带一条失衡的账：快照里 `sectors` 的 `doorState` 曾写着「可以开的门」，而 `doors` 里同一扇
  `locked:true` —— 门能不能过**只认 `doors` 快照的 `locked` / `barricaded` / `climbable`**，
  扇区那行只当「这个方向有扇门」的线索（见 `lib/doors.js` 文件头第 36 代那条）。

### G. 民居出不出武器：**翻到底再下判断**（第 53 代的错结论 + 第 54 代的现场反证）

这一节治的病是「凭半栋楼的读数宣布整类房型的天花板」。它已经**被实测推翻过一次**，
所以现在的口径必须同时写下正反两面。

**反面（第 53 代，building 18）：** `livingroom + kitchen + laundry` 的
**台面 / 抽屉 / 冰箱 / 洗衣机那一批**共 13 个容器全部搜完，出现过的武器只有四件：

| 物品 | `minDamage` | `maxDamage` | `meleeScore`（平均） | 判据 `usableForCombat` |
| --- | --- | --- | --- | --- |
| 螺丝刀 | 0.3 | 0.7 | 0.5 | false |
| 平底煮锅 | 0.2 | 0.7 | 0.45 | false |
| 面包刀 | 0.1 | 0.4 | 0.25 | false |
| 勺子 | 0.1 | 0.1 | 0.1 | false |

**正面（第 54 代，同一栋 building 18 的客厅货架）：**
`containerKey = "obj:2149,6092,0:2:0"`、`type = "shelves"`、`sprite = "furniture_shelving_01_1"` 上同时摆着：

| 物品 | `minDamage` | `maxDamage` | 备注 | `usableForCombat` |
| --- | --- | --- | --- | --- |
| **杠铃 BarBell** | **1.8** | 2.8 | `maxRange 1.35` / 双手 / 重 6 / `condition 15` | ✅ **true** |
| 网棒球棍 LaCrosseStick | 0.3 | 0.7 | 长杆，打不死 | false |
| 羽毛球拍 | 0.1 | 0.2 | | false |
| 捕手护胸 CatcherVest | — | — | 重 5，躯干护甲 | 不是武器 |
| 曲棍球护腿裤 / 软质护胫 | — | — | 腿部护甲 | 不是武器 |

杠铃当场 `equip_weapon` 成功：回读 `state.equippedWeapon.fullType = Base.BarBell`、`condition 15/15`，
摘要里的近战均伤 **2.8**。同一趟冰箱里还有**大香肠 200 卡（可生吃）**与**猪排 150 卡（`dangerousUncooked`，必须烹饪）**。

**★ 第 62 代补的一笔：0.5 这一档是「辅助」，不是「武器」。**
那一代在现场量到 **棘轮扳手 `minDamage 0.5` / `maxDamage 1.0` / 耐久 6/9**：

| 物品 | `minDamage` | `maxDamage` | 耐久 | `usableForCombat`（线 = 0.9） | 它能干什么 |
| --- | --- | --- | --- | --- | --- |
| **棘轮扳手 RatchetWrench** | **0.5** | **1.0** | 6/9 | ❌ **false（不过 0.9 线）** | 推倒踩头的辅助 |
| 木锤 WoodenMallet | 0.4 | 0.9 | 8/8 | ❌ false | 同上（**不是**「近战均伤 0.9」） |
| 煎锅 / 菜刀这一档 | 0.25~0.465 | 0.45~0.74 | — | ❌ false | 同上 |

关键后果，必须记住：**拿到 0.5 级的扳手之后，`lib.canKillHeld(raw)` 仍然是 `false`。**
于是 guard **仍然按空手处理**，仍然会走 `unarmed_exit_run`、仍然不许贴脸对拼。
`maxDamage 1.0` 只是「这一下最多能到多少」，判据只认 `minDamage`（`knowledge/first_weapon.md` 也记了同一条）。
真正过线的是 **minDamage ≥ 0.9**：消防斧、撬棍、杠铃 1.8 这一档。
0.5 级的东西**不为它绕路、不拿它站桩**，只在「已经被贴住、需要一个推倒踩头」时当辅助。

**错在哪：**「翻过这栋楼」≠「翻到底」。第 53 代只解剖了厨房与洗衣房那批容器，
**客厅货架从来没被读过**，却把它的读数写成了「这类房型的产出上限」并进了知识库。
下一次如果只翻 kitchen / laundry 就宣布「民居没有武器」，就是在重演这一笔。

**现在的规矩（三条，一条都不许绕过）：**

1. **翻到底再下判断。** 出生屋 / 民居的完整清单：客厅货架 / 书架 / 衣柜 / 床头柜 / 储物柜 /
   车库与工具架 / 洗衣房 / 厨房台面 / 冰箱冷冻室。缺一个都不算翻完。
   特别盯 `type` 为 `shelves` / `shelf` / `wardrobe` / `dresser` / `nightstand` / `locker` 的容器 ——
   **体育器材（杠铃、哑铃、棒球棍、网棒球棍、球拍、护具）摆在这里，不在厨房抽屉里。**
   `items[]` 空但 `itemCount > 0`（清单还没下放）不算翻过：走过去重读一次，
   绝不把「看不见里面」记成「里面没有」。
2. **判据仍只认单件物品的 `minDamage ≥ 0.9`（`lib.weapon.killPowerOf`）。**
   杠铃 1.8 过线；菜刀 / 剁肉刀 0.465 这一档、煎锅 0.45（那是 `maxDamage`，`minDamage` 0.25~0.45）、
   擀面杖、螺丝刀 0.3、平底煮锅 0.45、**棘轮扳手 0.5 / 木锤 0.4** 全都不过线。
   **但「某件东西不过线」推不出「这个房型出不了好武器」** —— 那两件事一点关系都没有，
   杠铃就在同一栋楼的客厅货架上。
   另外别用 `meleeScore`（平均伤害）判能否接战；也别因为 `state.equippedWeapon` 的扁平形态
   **缺 `minDamage` 字段**（`killPowerOf` 会给 0）就把手上的真家伙判成空手、换回菜刀。
3. **拿到 ≥ 0.9 之后，才值得从「躲着走」切换到「必要时可主动清理落单僵尸」。**
   条件仍是：只 1~2 只、血量 > 65%、伤口干净、身边没有第三只、退路开着；
   仍然不横穿开阔地去拉怪，被包夹就回 `clear_pocket` + 进屋关门（见阶段 3）。
   双手重武器（杠铃 6 公斤）先清负重再握，别把 `inventoryWeight` 顶到 `maxWeight` 上。

**顺带把「民居里到底值什么」钉死（第 53 代那段仍然有效）：** 那 13 个容器全部翻完之后，真正值钱的非武器是
**意大利面 3360 卡、布料、绷带**；第 54 代又在冰箱里补了香肠与猪排。
所以搜民居的期望是「补热量 + 补敷料 + **顺手可能摸到一件真武器**」，
而不是「一定没有武器，所以走个过场」。工具产地（车库 / 工具棚 / 消防局）依旧是高概率区，
但它们不再是「唯一有武器的地方」；**废车场不算这个「工具产地」名单里的同类型**
（第 62 代：露天车场快照里 0 容器 0 门，见阶段 0 止损线末尾的交叉引用）。

**异步坑（第 54 代实测）：** `transfer_item` 与 `wear_item` 都是**异步落地**的；
握武器 / 穿戴紧跟在搬运后面会撞 **HTTP 404 `item_not_found`**。
正确做法：等一拍（看到那件的 `container` 变成 `"inventory"`）再握 / 再穿，或者收到 404 就**重试一次**，
不要据此判定「拿不到 / 穿不上」。**另见 I 节：动作还可能被反射层的撤离命令 abort，
`accepted:true` 不等于落地。**

### H. 废车场/汽修不是「容器区」—— 第 62 代逐帧实测

这一条治的病是「地标表上写着工具、离得又近，所以走过去就能翻」。**错在两处：车不在 `containers[]` 里，露天也没有遮挡。**

- 走了约 **120 格**到 `junkyard-10` 中心 `(2277.8, 6130.3)`，回读 `containers.count === 0`、`doors.count === 0`，**连续多帧都是 0**。
- 桥的 `containers` 请求参数是 **`includeVehicles:false`、`includeFloor:false`、`includeCorpses:false`、`radius:4`**
  → **车辆根本不进 `containers[]`**，物资在车体的后备箱 / 引擎盖里，只有 `interact_invoke` 才列得出来。
- 又用 `grid_survey` 在半径 14~24 格割草扫了一遍（`legTiles 24` / `rowSpacing 14` / `sampleEvery 3`），
  全程 **0 门 0 容器**，白走约 **40 格**。
- 途中僵尸总量从 **59** 涨起来；`sectors` 同一时刻 **E 方向 5 只最近 4.35 米、S 方向 6 只最近 7.66 米，全部 `targetsPlayer:true`**；
  `guard` **连续两次**用 `unarmed_exit_run` 打断长动作；`endurance 1.0 → 0.99`、`fatigue 0.08 → 0.10`。
- 探针实测：`interact_invoke{target:{kind:"world",x,y,z}, path:[1], expectFn:"PROBE_NEVER_MATCH"}` 回的是
  `ISWorldObjectContextMenu.onSitOnGround`「坐在地上」→ 站位那格没有车辆物体 / 不在可交互范围。
  **探针本身是正常工作**：`path` **从 1 起数（`0` 恒为空）**，`expectFn` 用哨兵字符串只为只读不执行。

**四条动作口径（细节与 6.5 判据见 `knowledge/landmarks_day1.md` §六）：**

1. **空手不把废车场当第一站。** 它要一车一菜单地试，效率远低于进屋翻货架。
2. **最多当「有武器之后、顺路探针开后备箱」的次要目标。**
3. **露天停留预算以「最近建筑入口格数 D」为单位**，不是以格数计；`D > 15` 就不进场，进场后半径 ≤ D。
4. **判据照抄：`containers.count === 0` 且 `doors.count === 0` 持续多帧 = 这片区域快照里没有可翻的东西，立刻换地方，别割草。**

### I. 进屋关上门就是安全窗口 —— 第 62 代逐帧实测（进屋拿不到东西的根因）

这一条治的病是「明明已经进屋关门了，身体还是被拽回街上」。这不是搬不动，是**手还没落地就被推走了**。

现场的逐帧铁证（照抄黑盒）：

1. `enter_building` 回报「门在 (2133,5908)，站在 (2134,5909)，**状态确认室内**，房间 hall，
   **门已经关上**，僵尸视线被墙体截断」——人真的进屋、真的把门关上了。
2. 紧接着要 `transfer_item` 拿货架上的武器：**连续两次都回 `accepted:true`，物品始终没落地**
   （`inventory` 从 7 件变 8 件，只多了原本就在包里的辣酱罐头）——动作在落地前被 abort。
3. 随后黑盒事件是「**打断了一个正在进行的长动作 `unarmed_exit_run`**」，
   `state.isOutside` 变回 `true`、`x` 从 2134 变成 **2139.45** —— 人被拽回了室外。
4. 那一刻 `state.nearestZombies` 最近三只：
   `{distance:5.01, visible:false, targetsPlayer:false, sameBuilding:false, sameRoom:false}`、
   `{distance:5.93, visible:false, targetsPlayer:false}`、`{distance:11.59, visible:true, targetsPlayer:true}`
   —— **前两只已经在墙外失明，第三只在 11 米外。**

**病因：** 撤离分支只问「最近距离是不是落在 1.7~5 米」，从来不问「我在不在屋里、这几米中间有没有墙」。
而**门一关视线就断**，这是这个世界里唯一能让空手角色重新拿到安全窗口的机制
（手册口径：绕转角 / 穿灌木 / 进屋关门拉窗帘才切得断追踪）。把它堵掉，
等于让角色永远在街上被追、永远翻不了一个柜子、永远拿不到第一把武器。

**第 63 代改完后的口径（写死）：**

- 判据只有一份，住在 `lib.threats`：`indoorSafe(raw)` / `indoorVerdict(raw)` / `walledOff(raw)`。
  「隔墙」的逐条口径是 `visible` / `sameBuilding` / `sameRoom` / `meleeReachable` / 楼层不同，
  贴身线一律回 `lib/reach`（`armReach()` / `ARM_REACH`），**不在反射里另写一份肉眼判断**。
- **室内 + 每一只威胁都隔墙 → 反射不发任何外出位移**（`reason` 里是 `indoor_walled_off_hold`），
  方向盘交给技能：翻柜子、搬货架上的武器、撕布包扎，全在这个窗口里做完。
- **贴身那一档一秒都没放宽**：只要有一只 `visible:true` 且距离 ≤ 1.7 米、
  或者 `sameRoom:true` / `meleeReachable:true`，就照旧走推搡 / 贴脸打 / 撤离，逐字不变。
- 因此下一代的正确动作是：**进屋关门之后不要自己再发 `nav_*` 位移**，
  把 `transfer_item` / 翻容器 / 包扎连着做完；判断「安不安全」只调 `lib.threats`，
  不要自己拿 `distance` 和 `isOutside` 拍一个阈值。

---

## 出生屋先搜身与试钥匙（行动清单）

> 顺序钉死：**搜身拿钥匙 → 开所有内门 → 确认 exterior 出口 → 翻到底（含客厅货架 / 衣柜 / 车库） → 才允许往屋外推进。**
> 前一格没做完，不许做后一格。

1. **落地第一眼查 `inventory.items`，找 `Base.KeyRing` / 名字含「钥匙圈 / 钥匙 / 门卡」的东西。**
   判法用 `lib.doors.isKeyItem(item)`，别自己写正则。找到就记住它的 `id`：这就是这栋楼的通行证。
   （`lib.doors.keysOf(raw)` 一次就把背包里的钥匙全列出来。）
2. **别把钥匙圈当背包、也别塞进包。**`lib.loot.isBackpack` 对 `capacity ≤ 2` 的挂件一律返回 `false`；
   `lib.loot.stowCandidates` 的第 ③ 条硬排除也是钥匙 / 身份证。丢在包里 = 门口判据读不到它。
3. **列出这栋楼所有 `locked:true` 的 `door`（不是 window），逐扇 `unlock` 一次。**
   用 `nav_approach` 站到门跟前再发 `door_toggle{objectKey, op:"unlock"}`；一扇一次，不重复下发（重发只是续租）。
4. **`unlock` 之后必须回读 `doors.doors[].objectKey` 对应的 `locked` 字段。**
   回读是 `false` 才发 `door_toggle{objectKey, op:"open"}`；还是 `true`（或先吃到 **409 locked**）
   就等下一帧快照再试，**绝不靠「解锁了应该就开了」猜**。解锁到开门之间至少要隔一次快照回读。
5. **开一扇门 = 进一个房间 = 刷新一次 `containers`。** 内门后面是 kitchen / bathroom / laundry，
   这些房间的收益按 `lib.loot.TIER_ORDER` 排：医疗 > **布料（床单 / 毛巾 / 可撕 T 恤 → 布条）** > 水 > 工具 > 食物。
   空手阶段最值钱的是「能撕成布条的东西」和「`minDamage ≥ 0.9` 的家伙」—— 后者直接结束空手状态。
6. **在屋里把所有容器翻到底再谈出屋**：客厅货架 / 书架 / 衣柜 / 床头柜 / 储物柜 / 车库工具架
   一个都别跳（第 54 代就是在客厅货架上拿到杠铃 1.8 的，见 G）。
   **翻的时候不要发 `nav_*` 长位移**：门关着，反射本来就不该把你拽出去（见 I 节），
   但技能自己发位移同样会 abort 正在跑的 `transfer_item`。
7. **出屋之前，必须在 `doors` 里点出一扇 `exterior:true` 且 `locked:false` 的门。**
   找不到就先用钥匙开 exterior 门；全楼门窗都不通（窗 `climbable:false`）就**不要往外走**，
   改在屋里做 `secure_room` / 搜剩下的容器，等手里有武器再说。building 18 的实例：4 扇窗全 `false`，
   唯一出口是 `exterior:true, locked:false` 的 `door:2161,6087,0:3`。
8. **确认出口之后才轮到阶段 0 的「找武器 / 换隔壁」**，而且仍然是一段 ≤ 12 格、贴墙、能随时退回这栋楼。

### 门的四种状态，一眼看懂该怎么办

| `doors` 快照里的样子 | 该做什么 |
| --- | --- |
| `door` + `locked:false` + `open:false` | 直接 `open` 再 `nav_goto` 进去（或者 `nav_goto` 让导航器自己开） |
| `door` + `locked:true` + 手里有钥匙圈 | `unlock` → **回读 `locked`** → 确认 `false` → `open` |
| `door` + `locked:true` + 手里没钥匙 | 这扇此路不通，别 `nav_approach` 白跑（第 16 代四扇门四条 cancelled 的账） |
| `window` + `climbable:false` | 窗户不存在，`climb_window` 一定失败，别再试第二次 |
| `exterior:true` + `locked:false` | **这就是安全出口**，出屋路线以它为准 |

---

## 行动清单（下一代直接照着做）

### 阶段 -1：出生屋里（还没动腿）

0. 按上面「出生屋先搜身与试钥匙」八步做完：搜身拿钥匙 → 开内门（回读 `locked` 再 `open`）→
   **把所有容器翻到底**（客厅货架 / 书架 / 衣柜 / 车库工具架一个别跳）→ 点出 `exterior:true` 且 `locked:false` 的出口。
   **做完之前不许出屋。** 这一步不花耐力、不引僵尸，是整局最便宜的一段收益，也是最容易漏掉真武器的一段。

### 阶段 0：第一分钟（空手，还没有武器）

1. **不要出街区。** 目标写成「最近 1~2 栋能翻的屋子」，不是任何地标。
2. 就地翻容器：`find_weapon`（视野 12 格内找能用的近战武器）→ `arm_up`（走过去、搬进包、握在手里）。
   这两个技能都已经把 `armed = false` 当提示而不是停止条件，可以放心连跑。
   注意 `find_weapon` 内部那条 `maxDamage ≥ 0.5` 的门槛比 `0.9` 松 —— 它只负责「有没有东西」，
   **判「能不能打」还是要自己回读 `lib.weapon.killPowerOf(state.equippedWeapon)` / `usableForCombat`。**
   第 62 代补的实例：**棘轮扳手 `minDamage 0.5` / `maxDamage 1.0` / 耐久 6/9 会通过 `find_weapon` 的门槛，
   但 `usableForCombat` 仍是 `false`** —— 拿到它之后 guard 照旧按空手处理、照旧会 `unarmed_exit_run`。
3. 这栋没东西就换隔壁：`entrance_hunt` / `house_raid` / `break_in` 进屋，`wall_follow` 沿墙走
   —— 贴墙本身就是切视线。**进新楼第一件事又是搜身试钥匙 + 翻到底**（阶段 -1），别跳过。
4. 每隔一段时间主动核对一次 `lib.weapon.usableForCombat(state.equippedWeapon)`：
   还是 `false` 就继续在掩体之间找，**不许「边走边看」**。

**阶段 0 的止损线（第 54 代改写，第 62 代补排序）：**

4b. **每翻完一栋楼，记一次这栋「翻到底之后」的最高 `lib.weapon.killPowerOf`（不是 `meleeScore`）。**
   · 有 ≥ 0.9 的（比如客厅货架上的杠铃 1.8）→ **这就是真武器，立刻握上**（先等搬运落地再 `equip_weapon`，
     否则 404 `item_not_found`），然后按阶段 3 行事。
   · 连续 2~3 栋**每栋都翻到底**（含客厅货架 / 书架 / 衣柜 / 车库）之后最高仍 < 0.9 →
     才把权重从「同一类民居」挪到消防局 / 车库 / 工具棚 / 废车场。
     换过去的路按阶段 1 的规矩走：**每段 ≤ 12 格、贴建筑与转角、随时能进屋关门，绝不是一条直线横穿。**
   · **不许**用「上一代民居翻空只有 0.3」当理由跳过客厅货架：那次的 0.3 是**漏翻**的结果，
     不是房型上限（见 G）。
   · **0.5 级（棘轮扳手 / 木锤 / 煎锅）不算拿到了武器。** 它只让 `maxDamage` 好看一点，
     `minDamage` 不过 0.9 线就是空手，仍然要为过线武器继续找。

   ⚠️ **改目标类型时必须按「动作类型」排序，不是按公里数排序**（第 62 代实测，见 H 与
   `knowledge/landmarks_day1.md` §六）：**废车场属于「要开菜单才有东西」的类型**（`containers.count === 0`、
   `doors.count === 0` 恒成立，物资锁在车体右键菜单里），与「进屋翻容器」**不是同一类动作**，
   它的成本是逐车探针 + 露天零遮挡 + 走位噪音，所以**它不该排在民居之前**，也不该排在消防局 / 车库之前。
   止损线的正确落地顺序：**消防局 → 车库 / 工具棚 / 汽修屋内货架 → 另一类民居房型 → 废车场（有武器后顺路探针）。**

### 阶段 1：空手移动的硬规矩

5. 任何一段位移 **≤ 12 格**，下一段之前回读 `sectors`：同一方向的 `zombies` 只要在涨
   （连续两段都在涨），立刻停止推进，改为横切进建筑。
6. 空手赶路一律 `run:false`（`trek` 保持默认静默步行，**不要开 `sprintWhenChased`**）。
   耐力留给「真的要断视线」的那一脚。
7. 目标只允许落在「一段之内能进到建筑 / 转角后面」的范围里。
   70 格以上的高价值地标（超市、警局、消防局、枪店）在拿到武器之前**一律不立项**。
   （例外只有 G 那一种：民居翻到底、连续 2~3 栋仍无武器时，**改目标类型**去 120~200 格外的消防局 /
   车库 / 工具棚，再之后才是废车场 —— 但仍按本阶段分段挪，不按「直线最快」走。）

### 阶段 2：被贴上（≤ 0.9 米）

8. 手里打不疼（含空手）：**不要下发 `run:true` 冲刺**（见 A）。
   这一帧唯一正确的动作是让 `clear_pocket` 跑起来 —— 推搡 → peel（见 B）。
9. 不要在这时候 abort 正在跑的 `combat_stance`。回读 `control.combat.phaseName`：
   是 `peel` 就等它；还没起来就按限流重新租一次 `clear_pocket`
   （`GLUE_HOLD_FRAMES = 4` 帧一次，别每帧重发）。
10. 6 秒（24 帧）还没拉开 = peel 在这块地上没用，这时才退回「能跑就跑」，
    而且优先朝**有门 / 有窗的方向**，不是朝空地。
11. 脱身之后第一件事是**切断视线**（进屋关门 / 翻窗 / 绕转角），不是继续赶路。
    距离拉到 5 米以上不代表甩掉了。**进了屋就把门关上** —— 那一下就是 I 节那个安全窗口。

### 阶段 3：拿到武器之后

12. minDamage ≥ 0.9 才允许接战（1~2 只、血量 > 65、伤口干净、退路开着）。
    这不是「能打就上」，是「能打死才接」。拿到杠铃 1.8 之后也一样 ——
    从「一律躲着走」变成「必要时可主动清理落单的一两只」，**不是**变成见谁打谁。
13. 有了武器再谈补给：先背包（`lib.loot.isBackpack`，容量 ≥ 5），再水与食物。
14. 远处地标立项的前提四条同时成立：手里有武器 + 有包 + 肚子不空 + 一段之内能进建筑。
    废车场另有第五条（第 62 代）：**最近的建筑入口 D ≤ 15 格，且只沿场地边缘探、不进中心。**

---

## 禁止清单（每一条都对应上面一条实测）

- ❌ 被抱着的时候发 `run:true`（A：净位移 ≈ 0，生命一路掉）。
- ❌ 在 peel 相位打断 `combat_stance`（B：亲手掐掉那只把 0.4 米拉到 7.86 米的手）。
- ❌ 空手朝 70 格以上的地标走（C：`sectors` 2 → 4 → 9，开阔地被咬死）。
- ❌ 用均伤 0.1~0.5 的东西站桩换血（D：3 分钟 66% → 0，零击杀）。
- ❌ 在开阔街面奔跑拉怪（C / E：噪音半径极大，越跑越多）。
- ❌ 把「墙外 0.8 米的直线距离」当贴身威胁（`lib.threats` 口径：只认 `targetsPlayer` /
  `meleeReachable` / 同屋）。慌了会朝墙里跑。
- ❌ **在屋里、门已经关上、墙外僵尸全 `visible:false` 的时候还发任何「撤离 / 走远」的位移**
  （I：第 62 代就是这么把 x 从 2134 推到 2139.45、`isOutside` 变回 true 的，
  手上正在跑的 `transfer_item` 连着两次 `accepted:true` 都没落地）。
  判据只调 `lib.threats.indoorSafe(raw)`，别自己拿 `distance` + `isOutside` 拍阈值。
- ❌ 把 `accepted:true` 当成「东西已经进包」（I：动作可能还没落地就被 abort；回读 `inventory` 确认）。
- ❌ **把 `minDamage 0.5` 的棘轮扳手 / `0.4` 的木锤当成「有武器了」**
  （G：`maxDamage 1.0 / 0.9` 只是上限，判据线是 `minDamage ≥ 0.9`；拿到它们 guard 仍按空手处理）。
- ❌ 不看 `doors.doors[].locked` 就发 `open`（F：unlock 异步落地，紧跟着的 open 会吃 409 locked）。
- ❌ 在 `climbable:false` 的楼上指望翻窗（F：building 18 四扇窗全 false，唯一出口是那扇 exterior 门）。
- ❌ 只把 livingroom 的台面抽屉翻完就出屋（F + G：kitchen / bathroom / laundry 与 **客厅货架 / 衣柜 / 车库**
  都还没翻，第 54 代的杠铃就在客厅货架上）。
- ❌ 把钥匙圈当背包、或把钥匙塞进包里（F：`capacity ≤ 2` 是挂腰小袋；门口判据要靠它）。
- ❌ **再说「民居最高 minDamage 0.3，所以别在民居耗」**（G：第 54 代同一栋 building 18 的客厅货架
  `obj:2149,6092,0:2:0` 上就是杠铃 1.8，已成功握上 `Base.BarBell 15/15`。这条结论已被推翻，不许复活）。
- ❌ **因为菜刀 0.465 / 煎锅 0.45 不过线，就推断「民居出不了好武器」**（G：判据是单件物品的 `minDamage`，
  不是房型上限；那只是厨房物件的天花板）。
- ❌ **把螺丝刀 / 平底煮锅的 `meleeScore`（0.5 / 0.45）当成「有武器」**（`usableForCombat` 只认
  `minDamage`，它们仍是 `false`；为它们绕路就是重演 D 条站桩）。
- ❌ **因为 `state.equippedWeapon` 缺 `minDamage` 字段就把手上的真武器判成 0、换回菜刀**（G：扁平形态常常
  只带 `maxDamage`，此时 `killPowerOf` 给 0，要拿容器里的 `weapon.minDamage` 或握上那一刻的读数交叉核对）。
- ❌ **`transfer_item` 之后不等落地就发 `equip_weapon` / `wear_item`**（G：404 `item_not_found`；
  等一拍或收到 404 重试一次）。
- ❌ **换目标类型时一条直线横穿 120~200 格**（G + C：那正是两代尸检的死法，必须分段、贴建筑、能随时关门）。
- ❌ **空手把废车场 / 汽修当第一站，或「走过去就能翻」**（H：`containers.count === 0`、`doors.count === 0`
  恒成立；物资在车体菜单里，要 `interact_invoke` 才列得出来）。
- ❌ **在 `containers.count === 0` 且 `doors.count === 0` 的场地上开 `grid_survey` 割草**
  （H：第 62 代割草约 40 格，仍是 0 门 0 容器，只换来更多僵尸。立刻换地方）。
- ❌ **在露天场地按「走了几格」做停留预算**（H：预算单位是「最近建筑入口格数 D」，`D > 15` 不进场）。
- ❌ **把 `interact_invoke` 探针的 `path` 从 0 起数**（H：`path` **从 1 起**，`0` 恒为空；
  只读探针靠 `expectFn` 写哨兵、永不执行菜单项）。

---

## 认这两条死法签名（认出来就立刻改行为）

- **签名 1 · 冲刺空转**：动作账本里连着 3 条以上 `run:true` 的 `nav_head`，
  同一时间 `control.pocket.nearestStanding` 在 0.1~0.9 米之间摆动，地标距离几乎不动。
  → 立刻停冲刺，改走阶段 2 的 peel 路线。
- **签名 2 · 攒怪**：`sectors` 某一方向 `zombies` 连续递增（2 → 4 → …），
  而 `clearDist` 还是 20 格「看起来很空」。
  → 这就是开阔地被追的形状，立刻横切进建筑，别继续朝目标走。
- **签名 3 · 门口打转**：`recentActions` 里同一扇门的 `open` 反复出现在 `locked` 之后，
  或者对 `climbable:false` 的窗连发两次 `climb_window`。
  → 停手，回读 `locked` / `climbable` / `exterior`，按上面那张四态表重新决定，别再撞第二次。
- **签名 4 · 漏翻就下结论**（第 54 代改写）：一栋楼的搜刮结果里最高只有 0.1 / 0.2 / 0.3 / 0.45
  这一档（菜刀、煎锅、擀面杖、螺丝刀、平底煮锅），于是判断「这栋没有武器」。
  → 先回读 `containers[].type`：**只要还有 `shelves` / `shelf` / `wardrobe` / `dresser` / `locker`
  没被解剖、或还有 `itemCount > 0` 但 `items[]` 为空的容器，就还没翻完。**
  别把「我翻过的那些容器」当成「这栋楼的全部」—— 第 53 代就是这么写错了一条结论。
- **签名 5 · 手上有真家伙却在换回菜刀**（第 54 代新增）：`state.equippedWeapon` 没有 `minDamage` 字段、
  `killPowerOf` 回报 0，于是判「等于空手」。
  → 这不是空手，是**读数缺字段**。回读那件的 `maxDamage` 与容器里的 `weapon` 对象，
  或者 `condition/conditionMax` 确认它还在手上；不许为了「拿个有 minDamage 的」把好武器换掉。
- **签名 6 · 露天割草**（第 62 代新增）：在废车场 / 停车场这类露天场地里做 `grid_survey` 或长距离走位，
  回读 `containers.count === 0` 且 `doors.count === 0`，同时 `sectors` 某方向 `zombies` 在涨、
  僵尸总量上百（第 62 代：59 起涨，E 方向 5 只 4.35 米 / S 方向 6 只 7.66 米全 `targetsPlayer`，
  `guard` 连发两次 `unarmed_exit_run`，`endurance 1.0 → 0.99`）。
  → 立刻停：这片场地**快照里没有可翻的东西**。换地方（找有 `containers[]` 的屋檐），不要再来一排。
- **签名 7 · 进屋就被拽出去**（第 62 → 63 代新增）：`enter_building` 回报「状态确认室内、门已经关上」，
  紧接着 `transfer_item` / 交互连着回 `accepted:true` 但 `inventory` 件数不变，
  黑盒里出现「打断了一个正在进行的长动作 `unarmed_exit_run`」，`state.isOutside` 变回 `true`、
  `x` 从 2134 跳到 2139.45，而 `nearestZombies` 的最近两只都是 `visible:false`。
  → 这不是「搬不动」，是**反射把人推回街上**。第 63 代起判据在 `lib.threats.indoorSafe`：
  室内且每只威胁都隔墙时反射不再发任何外出位移（`reason` = `indoor_walled_off_hold`）。
  如果你看到这一签名仍然出现，先回读 `state.nearestZombies` 有没有一只 `visible:true` 且贴着
  （≤ 1.7 米）或 `sameRoom:true` —— 那是有意保留的贴身档，不是 bug。

---

## 判据对照表（别自己另写阈值）

| 这件事 | 判据 | 家在哪 |
| --- | --- | --- |
| 手里算不算「有武器」 | `COMBAT_RULE.minDamage = 0.9`（只认 minDamage） | `lib/weapon.js` |
| 这一下能砍多疼 | `lib.weapon.killPowerOf(item)` = minDamage（**不是** `meleeScore`） | `lib/weapon.js` |
| 0.5 级的扳手 / 木锤 / 煎锅算不算武器 | **不算**：`minDamage 0.5 / 0.4` 不过 0.9 线，`usableForCombat` false，guard 仍按空手处理、仍会 `unarmed_exit_run`；只能当推倒踩头的辅助 | `lib/weapon.js` + 本文 G |
| 真正过线的武器长什么样 | `minDamage ≥ 0.9`：消防斧 / 撬棍 / 杠铃 1.8 这一档 | `lib/weapon.js` + `knowledge/first_weapon.md` |
| 某个房型出不出武器 | **翻到底**（含 `shelves` / `wardrobe` / `locker` / 车库）之后再判，不许用单件弱武器反推 | 本文 G + `knowledge/first_weapon.md` |
| 该不该换目标房型 | 连续 2~3 栋**翻到底**的最高 `killPowerOf` < 0.9 → 按「消防局 → 车库/工具棚 → 另一类民居 → 废车场」加权 | 本文 G + H |
| 屋里关门算不算安全 | `lib.threats.indoorSafe(raw)` / `indoorVerdict(raw)`：`isOutside === false` 且**每一只**威胁都隔墙（`visible:false`、`sameBuilding:false`、别的楼层；没有同屋 / 够得到 / 贴窗的） | `lib/threats.js`（贴线取自 `lib/reach.js`） |
| 隔墙判据里的贴身线 | `lib.armReach()` / `lib.ARM_REACH` = 1.7 米（`visible:true` 且距离 ≤ 它就不算隔墙） | `lib/reach.js` |
| 这片场地有没有可翻的东西 | `containers.count === 0` **且** `doors.count === 0` 持续多帧 = 没有，立刻换地方 | 本文 H + `knowledge/landmarks_day1.md` §六 |
| 车里有没有东西 | `containers` 的 `includeVehicles` 恒为 `false`，只能用 `interact_invoke` 探菜单（`path` 从 **1** 起） | 本文 H |
| 露天场地能待多久 | 以「最近 `exterior:true + locked:false` 入口格数 D」为单位；`D > 15` 不进场 | 本文 H |
| 被抱住（冲刺无效区） | `GRAB_DIST = 0.9` 米 | `reflex/guard.js` |
| peel 持有上限 | `GLUE_HOLD_MAX = 24` 帧 ≈ 6 秒 | `reflex/guard.js` |
| 谁是真威胁 | `targetsPlayer` / `meleeReachable` / 同屋 | `lib/threats.js` |
| 捡的时候什么叫能用 | `lib.loot.tierOf === "tool"` + `lib.weapon.statsOf` | `skills/find_weapon.js` |
| 耐力见底 | `MIN_ENDURANCE = 0.15` + 8 秒休息窗口 | `lib/stamina.js` |
| 这件东西是不是钥匙 | `lib.doors.isKeyItem(item)` / `lib.doors.keysOf(raw)` | `lib/doors.js` |
| 这扇门能不能过 | `doors.doors[]` 的 `locked` / `barricaded` / `climbable`（不认 `sectors`） | `lib/doors.js` |
| 门锁着能不能试 | `lib.doors.keyMatches(raw, row)`（**有已知偏差，见下**） | `lib/doors.js` |
| 钥匙圈算不算背包 | `lib.loot.isBackpack`：`capacity ≤ 2` 是挂腰小袋，不是背包 | `lib/loot.js` |
| 先拿哪一类 | `lib.loot.TIER_ORDER`：医疗 > 布料 > 水 > 工具 > 食物 > 容器 | `lib/loot.js` |

---

## 把清单套到当前这一帧（示例，同样不是推测）

现况：空手、生命 88.5%、流血 1 处（前臂）已包、`endurance` 1、最近僵尸 2.11 米、室外、
身边 0 扇门窗、0 个容器，最近地标废车场 / 汽修在西北 21 米，277 格外有超市。

1. **不立项超市。** 277 格且空手 = 阶段 C 的死法。
2. **也不立项那个 21 米外的废车场 / 汽修**（第 62 代修正，见 H）：它近，但它是露天场地，
   `containers.count === 0`、`doors.count === 0`，物资锁在车体菜单里 —— 走过去不产生任何可翻的东西，
   只会在零遮挡的空地上把僵尸攒起来。**空手的第一站必须是「有 `containers[]` 的屋檐」。**
3. 所以这一帧的做法是：朝**能有 `containers[]` 的最近建筑**走，一段 ≤ 12 格、贴墙贴车体转角，
   每段回读一次 `sectors`；进门先搜身试钥匙 + 翻到底（阶段 -1）。
4. 身边 0 扇门窗可关，所以这一段的视线切断只能靠转角与建筑外沿 ——
   被贴近时先让 `clear_pocket` 把 peel 跑完（阶段 2），拉开之后才继续挪。
5. `endurance` 读数是 1：按「见底」办（不冲刺、优先找落脚点），别赌那个边界（见下）。

第二个现况（第 52 代开局，同一套逻辑的屋内版本）：`roomName = livingroom`、building 18，
出生屋里 5 个容器全是 livingroom 的、4 扇窗 `climbable:false`、
`door:2156,6088,0:3` 是 `locked:true` 的内门、`door:2152,6094,0:3` 是 `exterior:true + locked:false` 的出口。

1. 手上已经有 `Base.KeyRing`（`id` 51178084）—— **先 `unlock` 那扇内门，回读 `locked:false` 再 `open`**。
2. 开进去以后按布料 / 工具优先翻（`TIER_ORDER`），床单毛巾 T 恤 = 布条，开罐器 = 工具档。
3. 出屋之前把出口钉在 `door:2152,6094,0:3`；**别去试那几扇 `climbable:false` 的窗。**
4. 搜完再谈「隔壁那栋」和 94 米外的教堂 / 153 格外的超市 —— 空手一律不立项（见 C）。

第三个现况（第 53 代那栋楼的厨房 / 洗衣房翻完之后）：最高武器是螺丝刀 `minDamage 0.3`，
另有意面 3360 卡、布料、绷带；手里还是空的。

1. 这一帧只代表 **kitchen + laundry 这批容器**，不代表整栋楼 —— 先回读 `containers[].type`，
   把 `shelves` / `shelf` / `wardrobe` / `locker` 以及 `itemCount > 0` 但 `items[]` 为空的容器翻完（G 条）。
   第 54 代就是在客厅货架上摸到杠铃 `minDamage 1.8` 的。
2. 全屋真的都翻到底、最高还 < 0.9，才按 G 的止损线把权重挪到消防局 / 车库 / 工具棚；
   **废车场排在最后**（第 62 代：它是「要开菜单才有东西」的类型，见 H），且要等手里有武器才顺路去。
   这些目标往往 120~200 格外，所以先按里程碑拆段：每段 ≤ 12 格、终点必须是一栋能进去关门的屋子
   （`exterior:true + locked:false`）。
3. 路上只要连续两段同一方向 `sectors.zombies` 在涨，就当签名 2 处理：横切进建筑，别硬推。
4. 意面与布料先吃先用（空手阶段热量与敷料就是装备）。

第四个现况（第 62 代，站在露天车场外沿，空手）：
`containers.count === 0`、`doors.count === 0` 已经持续多帧，`sectors` 里 **S 方向 2 只最近 10.9 米**、
其余方向 `zombies: 0`，`clearDist` 在 W / SW / NW 都是 9 格 `low_fence`。

1. **这一帧就是终点，不是起点。** 判据（H / §6.5）：0 容器 + 0 门持续多帧 = 没有可翻的东西。
   **不发 `grid_survey`、不发第二排 `nav_head`**，立刻换地方。
2. 换去哪：优先「最近的有 `containers[]` 的建筑」。`SW` / `W` / `NW` 的 9 格处是 `low_fence`，
   可以跨过去找屋檐；`S` 那 1 只 10.9 米的僵尸是**唯一有账的威胁**，所以要**避开正南方向走**。
3. 走法：`run:false` 步行、一段 ≤ 12 格、贴着车体与建筑外沿转，目标是先拿回「一扇 `exterior:true` +
   `locked:false` 的门」，进门后再谈补给。
4. 等手里有 ≥ 0.9 的武器，才允许顺路回来用 `interact_invoke` 逐车探后备箱（`path` 从 1 起），
   而且那时也仍然按「最近入口格数 D ≤ 15」定停留预算。

第五个现况（第 62 代，已经进屋、门也关上了，空手，站在 `hall`）：
`state.isOutside === false`、`x/y = 2134/5909`、门在 (2133,5908)，
`nearestZombies` 最近三只是 5.01 米 `visible:false`、5.93 米 `visible:false`、11.59 米 `visible:true`。

1. **这一帧是安全窗口，不是撤离信号。** `lib.threats.indoorSafe(raw)` 为真（三只里没有一只同屋、
   没有一只够得到、最近的两只都 `visible:false`）→ 反射不发任何外出位移（见 I 节）。
2. 该做的是**连着把屋里的事做完**：`transfer_item` 拿货架上的武器 → 回读 `inventory` 确认落地 →
   `equip_weapon`；需要包扎就当场包；技能自己也不要发 `nav_*` 长位移（那同样会 abort 搬运）。
3. 回读武器时只认 `minDamage`：0.5 的扳手不算到手，继续翻剩下的容器（G 条）。
4. 什么时候再出门：等墙外僵尸散了、或者必须换楼时，先 `door_toggle` 开门再 `nav_goto`，
   别在屋里朝任何方向发长位移 —— 那会被门框吃掉，也可能把身体重新带到街上。

---

## 留给下一代核对的开口

- `state.endurance` 在桥上基本是百分制（满值约 100），而 `lib.flee` 的归一化只在「读数 > 1」时除以 100。
  **读数恰好等于 1 时会被当成满值**，而 1 恰好是最危险的值。行动上：看到 `endurance ≤ 1` 就按见底办。
- 空手 peel 的有效性只在 **0.4 米起点**上验证过（0.4 → 7.86 米）。
  0.4~0.9 米这一段的成功率还没数过：下次被 0.8 米左右的僵尸贴住时，
  回读 `control.combat.retreatFrames` 有没有涨，把结果补进本文。
- **`lib/doors.keyMatches` 与实测有偏差，必须交给下一代收口。**
  它只认两种证据：门快照里的显式 `keyId` / `keys` 字段，或者门快照里带楼名 / 名牌与钥匙名字的特征词重合。
  而 building 18 的门快照这两个字段一个都没有，钥匙圈名字里也不含楼名 ——
  也就是说 `entryVerdict` 会把这两扇**实测拿钥匙圈能开的门**判成 `locked`（`keyMissing: true`）。
  第 52 代的实际做法是：这一步不听 `entryVerdict`，直接按本文七步试钥匙；
  但在**没有实测过的楼里仍旧保守**——第 16 代四扇 `locked` 门换来四条 `cancelled`，
  乱试锁是真的会白跑。下一代要做的是把「同楼同把钥匙实测成功」这件事记成可复用的证据，
  让 `keyMatches` 有一条基于实测的名字对应关系，而不是靠猜。
- 409 locked 的出现条件还没系统数过：已知一次（unlock 后立刻 open）。下一次遇到，
  记下 unlock 与 open 之间隔了几帧，好把「至少要隔一次快照」这条写得更准。
- **`state.equippedWeapon` 的扁平形态常常没有 `minDamage` 字段**（第 54 代的剁肉刀就是 `maxDamage 0.74`、
  整份对象里没有 `minDamage`），此时 `lib.weapon.killPowerOf` 会给 0、`usableForCombat` 会给 false。
  这是**判据的假阴性**，不是空手。下一代要想清楚：握上那一刻从哪个字段拿 minDamage 才可靠
  （容器里的 `weapon.minDamage`？还是换手时留一份读数？），别让守卫/战术因为缺字段判错。
- **民居武器产出这条已经从「个案」升级成「错结论 + 反证」：** 现在唯一的准确说法是
  「翻到底才判」，样本量仍然很小（第 53 代半栋楼 0.3 / 第 54 代同一栋客厅货架 1.8 / 第 62 代扳手 0.5）。
  下一代要把「每栋楼**翻到底**之后的最高 `killPowerOf`」当成常规遥测记下来
  （楼 id、房间列表、容器数、有没有 `shelves` / `wardrobe` / `locker`、最高 minDamage），
  凑到 5~10 栋才有资格谈「哪类房型出什么武器」。详见 `knowledge/first_weapon.md`。
- **`interact_invoke` 车辆菜单还没被真正打开过。** 第 62 代只验证了「探针能读菜单、读到的是地面项」，
  还没验证「站在车旁 `path:[1]` 是不是后备箱」。下一代要补：站到车体贴身之后，
  `path:[1..4]` 各读一次菜单文字，把「第几条是后备箱 / 引擎盖 / 车门」记成可照抄的表
  （不同车型可能顺序不同）。在补上之前，**废车场一律按 H(b) 的「有武器后顺路」处理**。
- **露天场地的停留预算（D 单位）目前只有 1 个样本**（第 62 代：`D` 未点出、`sectors` W/SW/NW 9 格 `low_fence`）。
  下一代要把「进场前先点出最近 `exterior:true + locked:false` 的门并记 D」当成固定第一步，凑几组 D 值。
- **室内安全窗口目前只有 1 个完整样本**（第 62 代：进屋关门后被 `unarmed_exit_run` 拽回街上，
  `x` 2134 → 2139.45）。第 63 代改完之后要回读两件事：
  ① 进屋关门后 `reason` 里是否出现 `indoor_walled_off_hold`（= 反射真的闭嘴了）；
  ② `transfer_item` 之后 `inventory` 件数有没有真的涨（= 动作跑完了）。
  另外要留意「窗玻璃被打破 / 门被撞开之后 `visible` 会不会重新变 true」——
  如果会，`lib.threats` 那套判据天然就跟着放行撤离，不用改代码，但要在实测里确认一次。
