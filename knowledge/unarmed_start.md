# 空手开局怎么活：现场黑盒实测行动清单

> 本文每一条都是**现场实测**（第 49、50 两代末段黑盒轨迹 + 遥测回读 + 两代对照 + 第 52 代出生屋试钥匙），不是推测。
> 凡是与本文冲突的旧注释、旧浮字、旧直觉，一律以本文为准。

## 一句话

空手不是「弱一点」，是**没有还手手段**：被抱住时冲刺是空转，只有战斗姿态的推搡与 peel 能拉开距离；
而任何一次横穿开阔地都会把整条街的僵尸攒到身后。
所以空手阶段唯一的目标是 —— **在掩体之间做短距离移动，直到手里有一把 minDamage ≥ 0.9 的近战武器。**
而在做任何移动之前，第一步是**在出生屋里搜身、试钥匙**（第 52 代实测：这一步就能多开两间装满布料和工具的房间）。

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

### D. 正确开局顺序 —— 实测

1. **先在出生屋及其紧邻街区找武器**：翻容器（抽屉 / 衣柜 / 厨房台面 / 储物柜 / 车库），
   屋与屋之间短距离移动，用墙体转角切视线。
2. 判据只有一条：`lib.weapon.usableForCombat(item)`，口径是 `COMBAT_RULE.minDamage = 0.9`。
   **minDamage ≥ 0.9 才算「手里有武器」。** 均伤 0.1~0.5 的东西（钢笔、开罐器、木桩）在判据上等于空手：
   不为它们绕路，更不用它们站桩换血 —— 第 13 / 14 代分别用 0.4 与 0.53 的东西站桩，
   66% → 0 只用 3 分钟、武器 5/5 满耐久、**零击杀**。
3. 拿到之前，每一段移动都要满足三条：**短**（≤ 12 格，出屋后一段一停）、**贴掩体 / 贴墙**、
   **随时能进一栋屋子关门**。
4. 手上的东西过 0.9 之后，才轮到第二件事（背包、水、食物、远处地标）。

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
- **但 unlock 是异步落地的：**`door:2158,6088,0:4` 在 unlock 之后紧接着发 `op:"open"`，
  吃回一条 **HTTP 409 locked**。回读该 `objectKey` 的 `locked`，确认已是 `false`，再发一次 `open` 才成功。
  所以正确序列是：`unlock` → **等下一帧快照、回读 `locked === false`** → `open` → 再 `nav_goto` 进去。
  重复发 `unlock` 只是续租，不会让它更快落地。
- 出生屋通常**只有 livingroom 被翻过**（这一帧 5 个容器全是 livingroom 的：书架、冰箱、冷冻柜）。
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

---

## 出生屋先搜身与试钥匙（行动清单）

> 顺序钉死：**搜身拿钥匙 → 开所有内门 → 确认 exterior 出口 → 才允许往屋外推进。**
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
   空手阶段最值钱的是「能撕成布条的东西」和「minDamage ≥ 0.9 的工具」—— 后者直接结束空手状态。
6. **出屋之前，必须在 `doors` 里点出一扇 `exterior:true` 且 `locked:false` 的门。**
   找不到就先用钥匙开 exterior 门；全楼门窗都不通（窗 `climbable:false`）就**不要往外走**，
   改在屋里做 `secure_room` / 搜剩下的容器，等手里有武器再说。building 18 的实例：4 扇窗全 `false`，
   唯一出口是 `exterior:true, locked:false` 的 `door:2161,6087,0:3`。
7. **确认出口之后才轮到阶段 0 的「找武器 / 换隔壁」**，而且仍然是一段 ≤ 12 格、贴墙、能随时退回这栋楼。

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

0. 按上面「出生屋先搜身与试钥匙」七步做完：搜身拿钥匙 → 开内门（回读 `locked` 再 `open`）→
   翻新解锁的房间（布料 / 工具优先）→ 点出 `exterior:true` 且 `locked:false` 的出口。
   **做完之前不许出屋。** 这一步不花耐力、不引僵尸，是整局最便宜的一段收益。

### 阶段 0：第一分钟（空手，还没有武器）

1. **不要出街区。** 目标写成「最近 1~2 栋能翻的屋子」，不是任何地标。
2. 就地翻容器：`find_weapon`（视野 12 格内找能用的近战武器，只认 `lib.loot.tierOf === "tool"` +
   `lib.weapon.statsOf`）→ `arm_up`（走过去、搬进包、握在手里）。
   这两个技能都已经把 `armed = false` 当提示而不是停止条件，可以放心连跑。
3. 这栋没东西就换隔壁：`entrance_hunt` / `house_raid` / `break_in` 进屋，`wall_follow` 沿墙走
   —— 贴墙本身就是切视线。**进新楼第一件事又是搜身试钥匙**（阶段 -1），别跳过。
4. 每隔一段时间主动核对一次 `lib.weapon.usableForCombat(state.equippedWeapon)`：
   还是 `false` 就继续在掩体之间找，**不许「边走边看」**。

### 阶段 1：空手移动的硬规矩

5. 任何一段位移 **≤ 12 格**，下一段之前回读 `sectors`：同一方向的 `zombies` 只要在涨
   （连续两段都在涨），立刻停止推进，改为横切进建筑。
6. 空手赶路一律 `run:false`（`trek` 保持默认静默步行，**不要开 `sprintWhenChased`**）。
   耐力留给「真的要断视线」的那一脚。
7. 目标只允许落在「一段之内能进到建筑 / 转角后面」的范围里。
   70 格以上的高价值地标（超市、警局、消防局、枪店）在拿到武器之前**一律不立项**。

### 阶段 2：被贴上（≤ 0.9 米）

8. 手里打不疼（含空手）：**不要下发 `run:true` 冲刺**（见 A）。
   这一帧唯一正确的动作是让 `clear_pocket` 跑起来 —— 推搡 → peel（见 B）。
9. 不要在这时候 abort 正在跑的 `combat_stance`。回读 `control.combat.phaseName`：
   是 `peel` 就等它；还没起来就按限流重新租一次 `clear_pocket`
   （`GLUE_HOLD_FRAMES = 4` 帧一次，别每帧重发）。
10. 6 秒（24 帧）还没拉开 = peel 在这块地上没用，这时才退回「能跑就跑」，
    而且优先朝**有门 / 有窗的方向**，不是朝空地。
11. 脱身之后第一件事是**切断视线**（进屋关门 / 翻窗 / 绕转角），不是继续赶路。
    距离拉到 5 米以上不代表甩掉了。

### 阶段 3：拿到武器之后

12. 只有 minDamage ≥ 0.9，才允许接战（1~2 只、血量 > 65、伤口干净）。
    这不是「能打就上」，是「能打死才接」。
13. 有了武器再谈补给：先背包（`lib.loot.isBackpack`，容量 ≥ 5），再水与食物。
14. 远处地标立项的前提四条同时成立：手里有武器 + 有包 + 肚子不空 + 一段之内能进建筑。

---

## 禁止清单（每一条都对应上面一条实测）

- ❌ 被抱着的时候发 `run:true`（A：净位移 ≈ 0，生命一路掉）。
- ❌ 在 peel 相位打断 `combat_stance`（B：亲手掐掉那只把 0.4 米拉到 7.86 米的手）。
- ❌ 空手朝 70 格以上的地标走（C：`sectors` 2 → 4 → 9，开阔地被咬死）。
- ❌ 用均伤 0.1~0.5 的东西站桩换血（D：3 分钟 66% → 0，零击杀）。
- ❌ 在开阔街面奔跑拉怪（C / E：噪音半径极大，越跑越多）。
- ❌ 把「墙外 0.8 米的直线距离」当贴身威胁（`lib.threats` 口径：只认 `targetsPlayer` /
  `meleeReachable` / 同屋）。慌了会朝墙里跑。
- ❌ 不看 `doors.doors[].locked` 就发 `open`（F：unlock 异步落地，紧跟着的 open 会吃 409 locked）。
- ❌ 在 `climbable:false` 的楼上指望翻窗（F：building 18 四扇窗全 false，唯一出口是那扇 exterior 门）。
- ❌ 把 livingroom 翻完就出屋（F：kitchen / bathroom / laundry 还在锁着的门后面）。
- ❌ 把钥匙圈当背包、或把钥匙塞进包里（F：`capacity ≤ 2` 是挂腰小袋；门口判据要靠它）。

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

---

## 判据对照表（别自己另写阈值）

| 这件事 | 判据 | 家在哪 |
| --- | --- | --- |
| 手里算不算「有武器」 | `COMBAT_RULE.minDamage = 0.9`（只认 minDamage） | `lib/weapon.js` |
| 被抱住（冲刺无效区） | `GRAB_DIST = 0.9` 米 | `reflex/guard.js` |
| peel 持有上限 | `GLUE_HOLD_MAX = 24` 帧 ≈ 6 秒 | `reflex/guard.js` |
| 谁是真威胁 | `targetsPlayer` / `meleeReachable` / 同屋 | `lib.threats.js` |
| 捡的时候什么叫能用 | `lib.loot.tierOf === "tool"` + `statsOf` | `skills/find_weapon.js` |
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
2. 先朝 21 米外的废车场 / 汽修走，**一段 ≤ 12 格、贴车体与转角**，每段回读一次 `sectors`。
3. 身边 0 扇门窗可关，所以这一段的视线切断只能靠转角与车体 ——
   被贴近时先让 `clear_pocket` 把 peel 跑完（阶段 2），拉开之后才继续挪。
4. `endurance` 读数是 1：按「见底」办（不冲刺、优先找落脚点），别赌那个边界（见下）。

另一个现况（第 52 代开局，同一套逻辑的屋内版本）：`roomName = livingroom`、building 18，
出生屋里 5 个容器全是 livingroom 的、4 扇窗 `climbable:false`、
`door:2156,6088,0:3` 是 `locked:true` 的内门、`door:2152,6094,0:3` 是 `exterior:true + locked:false` 的出口。

1. 手上已经有 `Base.KeyRing`（`id` 51178084）—— **先 `unlock` 那扇内门，回读 `locked:false` 再 `open`**。
2. 开进去以后按布料 / 工具优先翻（`TIER_ORDER`），床单毛巾 T 恤 = 布条，开罐器 = 工具档。
3. 出屋之前把出口钉在 `door:2152,6094,0:3`；**别去试那几扇 `climbable:false` 的窗。**
4. 搜完再谈「隔壁那栋」和 94 米外的教堂 / 153 格外的超市 —— 空手一律不立项（见 C）。

---

## 留给下一代核对的开口

- `state.endurance` 在桥上基本是百分制（满值约 100），而 `lib/flee` 的归一化只在「读数 > 1」时除以 100。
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
