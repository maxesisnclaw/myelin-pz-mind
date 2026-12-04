# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 🔴🔴🔴 头号陷阱：`pocket` 与摘要「威胁」行在大建筑内部会系统性漏报（Gen 84 用命换来）
Gen 84 的死因不是判断失误，是**读错了数**。逐帧证据（D1 12:44–12:52，学校门厅）：

| 时间 | 摘要怎么说 | 原始 `state.nearestZombies` 实际 |
|---|---|---|
| 12:44 | `威胁:1站立(最近21.5m,3.5m内0只) pocket:0站/0活` | `id7498 dist 2.39 sameRoom:true targetsPlayer:true` |
| 12:49 | `3站立(最近2.4m, 3.5m内1只)` | 已经在咬了 |
| 12:51 | 0.5m / 0.8m / 1.1m 三只 | 4 处咬伤，血 100%→69% |

- **`control.pocket` 只统计某类"激活"僵尸**：同房间、`targetsPlayer:true`、2.4 米的追兵可以是 `pocket.live = 0`。
- **摘要里的「最近 X m」不是全量最近距离**，而是某个子集的首项。它可能显示 21m，真凶在 2m。
- **`室内安全` / `pocket:0站/0活` 这两个字在大型建筑里等于没有信息**，绝对不许当成"安全"。
- **唯一可信的判定**：
  ```
  inspect_raw state.nearestZombies   → 看有没有 sameRoom:true && targetsPlayer:true
  ```
  同房间 + targetsPlayer = **无论摘要写什么，立刻按"贴身"处理**。
- **推论（实战动作）**：在大建筑里每走 2~3 个房间，或在任何"忽然被 peel"之后，**下钻一次 `nearestZombies`**。
  Gen 84 整代 105 次 inspect_raw，几乎全在查道具；**真正该查的那一次查晚了**。

## 0.1 🔴🔴 `peel_retreat` 的失效临界点（Gen 83 实测）
Gen 83 最后一分钟，黑盒轨迹里身体几乎全程在
`combat_stance peel_retreat {dir:E/SE, distance:12}`，而坐标：
`(2048.6,6017.6) → (2051.9,6017.2)` —— **193 秒位移不到 1 格**，期间 `3.5m 内站立僵尸` 从 4 涨到 10，
`health` 从 76% 掉到 3%，`Neck` 由割伤变成**咬伤**（15:59），随后 `ForeArm_R`、`Torso_Upper`、`UpperArm_R` 接连被咬。

- **结论（硬机制）**：`peel_retreat` / `point_blank_escape` 只在贴身 **1~2 只**时有效。
  **一旦 `3.5m 内站立 ≥3~4 只`，它退化成原地抖动**：每帧都"在执行"，实际零位移，
  僵尸把身体推来推去并不断咬。**这个状态下任何方向、任何姿态都救不了。**
- **它还会自我加强**：peel 是奔跑 → 噪音大 → 更多僵尸加入 pocket（4 → 10 只）。
- **所以决策必须提前到"被围之前"**。分界线看 `3.5m 内站立数`：
  | 数量 | 状态 | 动作 |
  |---|---|---|
  | 0–1 且最近 >6m | 安全 | 继续生产动作 |
  | 1–2，最近 5–8m | 可打 | `clear_pocket {maxEngaged:1}`，一轮带走 |
  | ≥3 或最近 <3m | 濒死 | 立刻离开最空扇区（walk），**恋战 = 死** |
  | ≥4 且 3.5m 内 | 死亡区 | 只剩 5 格内的门/窗可救；没有就结束 |
- **反例（Gen 83 中段做对的）**：右侧空地干净时发起 `clear_pocket`，扳手一轮清 3 只、0 伤、耐久 -3。
  **战斗要在你选的时间地点打，绝不在它选的时候打。**

## 0.1b `clear_pocket` 自己的上限：3 只（Gen 84 实测）
Gen 84 在门厅下 `clear_pocket {maxEngaged:1}`，`control.combat` 直接返回
`fuseReason: "too_many:3"`、`phase: peel`、`damageEvents:17`、`newBleedEvents:4`。
**`fuseReason` 出现 `too_many:N` 就是引擎在说"这个姿态已经降级成逃跑，别指望它打"。**
看到 `fuseReason` 非空 → 立刻放弃清怪，改走位/进门。

## 0.2 🔴 主动 `nav_goto` 迎向追兵 = 连续被抢占、净位移为负（Gen 83/84）
Gen 83 有 7~8 次 `nav_goto` 在 1~2 帧内被 `point_blank_escape` 打断
（`abort(call) nav_goto reason=guard preempted a sustained call`），目标点方向恰好是追兵来的方向。
Gen 84 更极端：12:36–12:52 连续 **6 次** `nav_goto` 去门口都被 peel 抢断，坐标在 (2076,6175)~(2076,6181) 之间来回抖，
**16 分钟零净位移**，最后被咬死。

- **规则**：下 `nav_goto` / `travel` 的方向**必须在 `sectors` 里是空的**（该扇区 20 格净空）。
- **被同一目标点抢断 2 次 = 这条路已经被堵死**（僵尸就在路上），
  **不要再下第三次**：改成 ①`clear_pocket` 主动清掉路障，或 ②换一个完全不同的方向/出入口。
- Gen 84 的致命错误正在这里：**门在 1 米外，但僵尸在门和我之间**。这不是"再试一次"能解决的。

## 0.5 🔴 reflex 的生存上限（Gen 82 实测）
- **Gen 82**：整代 **L1 技能 0 次、原语 0 次、inspect_raw 0 次、累计移动 0 格**，
  存活约 **60 秒**、击杀 **9 只**，然后阵亡。
- 读法：**身体交给 reflex 也能打架**（贴身自保 + 近战反击是真的有效），
  但 reflex **不会**带你离开尸群、不会进屋关门、不会换武器、不会包扎 —— 它只把死亡推迟一分钟。
- 两条机制结论：
  1. **reflex 是安全底线，不是决策者**；它保命的时间尺度是「秒」，生存需要「分钟级」主动操作。
  2. **出生点可能直接落在尸群正中**，所以开局第一件事是判断 `pocket.live` 与 `nearestStanding`。

## 1. 🔴 排队型动作会被抢占整队取消（Gen 80 血泪）
`bandage` 一次排入多个 `ISApplyBandage`（按伤口数量）。当 guard 在 `nearestStandingDist <= 1.5`
触发 `point_blank_escape` → `combat_stance peel_retreat`，**队列里所有未完成动作同一 tick 全部 `cancelled`**。

实测（Gen 80，`state.recentActions` seq 19–33）：
```
seq 19/20/21 ISApplyBandage cancelled tick 37875
seq 22/23/24 ISApplyBandage cancelled tick 37998
... 连续 5 轮、15 个包扎动作，一个都没完成
```
- **同理会中招的还有**：`transfer_item`、`wear_item`、`interact_invoke`（撕布）、开窗/翻窗。
- **正确姿势**：确认 `nearestStanding > 3m` → 下发 `bandage` → **等它真完成**（读 `injuries[].bandaged`），
  **期间不要下任何移动指令**。
- **Gen 83 正面验证**：受伤后站定连下 3 次 bandage，3 处伤口全部包上（敷料 6 → 3），流血归零。

## 2. 失血与咬伤速率实测
| 伤口 | 实测速率 | 证据 |
|---|---|---|
| 单处脖子割伤 | **约 -12%/分钟** | Gen 81：86% → 0% 仅 7 分钟 |
| **6 处咬伤叠加** | **约 -18%/分钟** | Gen 83：75% → 3% 仅 **4 分钟** |
| **4 处咬伤（含脖子+躯干）** | **约 -15%/分钟** | Gen 84：99% → 69% 仅 2 分钟 |

- `state.health` 与 `state.bodyHealth` 是 **0..1 小数**（1 = 100%）。
- 撤离途中的 `damage` 是**接触伤害**，不是失血 → **撤离本身也在掉血**，别把撤离当安全动作。
- **咬伤会顶掉已包的绷带**：Gen 83 已包的 `Hand_L`、`UpperArm_L` 在下一轮咬击里重新变成
  `流血/咬伤`。**被咬之后"包扎"只是止血，不是治疗** —— 唯一有效的治疗是不被咬。

## 3. `nearestZombies` 与真实威胁
- `state.nearestZombies` **不是按距离全量排序的可靠清单**，摘要里的"最近 X m"更不可靠（见 §0）。
- 判断实际威胁**只认两件事**：
  1. `sameRoom:true && targetsPlayer:true` → 真的在追你，按最近距离算。
  2. `control.pocket.live / active` 上升 → 已经在打你。
- **`3.5m 内站立数` 是决定"会不会被围死"的唯一数**（≥3 就立刻走）。

## 4. 容器与地面扫描的盲区
- `containers` 返回 `includeVehicles:false`、`includeFloor:false`、`radius:4`。
- 废车场车里的东西、地上躺着的东西完全看不到；Gen 81 实测整片是空旷场地（count=0、doors 也是 0）。
- 结论：**不要为它专门跑一趟**。

## 5. 进楼：两句话 + 一个更短的解法
| 返回 | 含义 |
|---|---|
| 「附近未发现可通门窗」 | 5 格内没有可用门/可翻窗 → 别绕墙，放弃 |
| 「未能进入建筑」 | 找到了但打不开（锁/钉板） |

- **L1 已修复**：`enter_building` 对关着的可翻窗（`climbable:true, open:false`）会直接
  `climb_window {objectKey}`（Bridge 自动走过去、开窗并翻入，等最多 36 帧），可以直接用。
- **门 `lock:false` 但进不去时**：先 `door_toggle {objectKey}` 开门，再 `nav_goto` 走门内格子（`arrivalRadius:0.4`）。
- **🔴 出去时一定要关门**：Gen 84 学校门厅就是"进去关、出去开着"，结果僵尸源源不断从同一扇门涌进来。
  `door_toggle {op:"close"}` 是离开任何建筑的最后一个动作。
- **`nav_approach` 到容器经常 `nav_failed`**：Gen 83 两次、Gen 84 多次接近容器都失败，还会把人甩到室外。
  容器若是目标，**先确认 3.5m 内无站立僵尸**，别在追兵贴身状态下反复 `nav_approach`。

## 6. 原语半径（「看得见 ≠ 够得着」）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures`（水源/灯） | 8 格 |
| `beds` | 16 格 |

## 7. 贴脸抢占的实测行为（Gen 79/80/81/83/84）
- 僵尸进入约 1~2m 触发 `point_blank_escape` → `peel_retreat`，一次漂移 12~40 格，
  方向常与目标相反，会出现 `peel_dir_deflected`。
- **关键副作用**：撤离是奔跑 → 噪音大 → 引来更多；撤离途中被推挤就会被割伤/咬伤。
- **因此 `clear_pocket` 必须在 `6~8m` 就发起**；`≤1.5m` 时"打"这个选项已经没了。
- **Gen 84 教训（大建筑内）**：在长走廊/门厅里 peel 会把人推回屋内更深处，
  越 peel 越远离出口。**室内被 peel 两次就必须换策略（清怪 / 换出口），不能靠 peel 走出去。**

## 8. 8 个 L1 技能速查
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | `mode="prepare"` + `stockTarget`；真实流血时 `>1.8m` 才包 |
| `exit_building` | 下楼并安全出门 | 只走 `exterior===true` 一楼外门/可翻外窗；**大建筑里常报"未发现可通门窗"** |
| `enter_building` | 挑最近可通门窗进屋 | 支持直接翻关着的可翻窗进屋 |
| `loot_building` | 逐房搜刮 | 背包>武器>敷料>医疗>饮食；`<4.5m` 有墙外僵尸即中止；**大建筑里 nav 失败率高** |
| `travel` | 安静赶路（`run:false`） | `<=1.6m` 或 `3.5m` 内 `>=2` 只即中止；**被贴上就被打断** |
| `combat_engage` | 清怪与脱离 | 前置检查偏严，必要时直接 `combat_stance clear_pocket` |
| `rest_night` | 关门拉帘睡觉 | 需室内安全；`panic_blocks_sleep` = pain 太高 |
| `care_self {action:"fill_water"}` | 灌水 | **只扫半径 3~4 格内的 `water` fixture**，站厨房中央会返回「无可用水槽」 |

## 9. 减少废动作与摘要/反射加固（第三轮 L1 定向加固）
- 摘要已内联时间/天数/击杀、流血告警、全量体征（`pain > 0` 时追加 `痛X%`）、高价值容器物品 `#itemId`（可直接用于 `transfer_item`）、室内最近床位 `床[objectKey(Xm,bedType)]`、`ISApplyBandage` 排队时的 `[包扎中,勿打断]` 提醒、进行中动作列表 `动作[type1,type2]`（`state.currentActions` 去重前 3 个动作类型名，免查 `inspect_raw("state.currentActions")`）、最近 3 只僵尸方位与追击状态、`pocket` 计数、8 方向净空/尸向扇区、门窗及可进性、`lastRelease` 原因；能用摘要决定的就不下钻。
- `lib/threats.js` 与 `perception/view.js` 已修复大建筑漏报：室内同栋建筑（`sameBuilding:true`）且 `<=4.5m` 或 `targetsPlayer:true` 的僵尸不再被隔墙过滤；其余同栋隔墙僵尸单独统计 `sameBuildingWalled` 与 `nearestSameBuildingWalledDist`，`sameBuildingWalled > 0` 时 `isIndoorSafe === false`，摘要明确显示 `同栋隔墙N只(最近Xm)` 而非「室内安全」。但 `control.pocket` 仍由引擎决定，大建筑内出现同栋隔墙告警时仍须保持警惕。
- `reflex/guard.js` 紧急止血底线已加固：仅在身体无任何活跃意图（`!intent`）时才可触发 `emergency_bleed_bandage`，且返回 `interrupt: false`（绝不打断正在撤离或移动的 `nav_head`/`nav_goto`/`combat_stance`）；安全距离为室外 `>5.5m` 且 `chasingWithin(7) === 0`、室内 `>2.5m`；冷却时间 `32` ticks（8 秒）。**这只是底线**（Gen 82 证明仅有 reflex 一分钟就结束）。
- 想看事件时间线（掉血/推挤/撤离失败）→ **读一次 `control.events`**，别连续 poll `state.health`。
- 换代首帧残留上一世伤情摘要的问题已由内核修复；仅在异常时再 `inspect_raw state` 核对。
