# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 核心模型：单动作队列 + 双向抢占
引擎对身体只有一条执行权，抢占是**双向**的（Gen 79/80/81 黑盒轨迹实测）：
- **我的调用会抢走 reflex 的身体**：`abort(reflex) combat_stance reason="a new skill took the body"`。
- **reflex guard 也会抢回我的调用**：`abort(call) ... reason="guard preempted a sustained call"`。
- 两者在同一帧互相抢 → 那一帧**位移为 0，白扔**。
- **结论**：`身体:执行中` 或 `control.lastRelease.reason !== "peeled"` 时**不要下指令**，等空闲。

## 0.1 🔴🔴 `peel_retreat` 的失效临界点（Gen 83 实测，全新事实，务必当真）
Gen 83 的最后一分钟，黑盒轨迹里身体几乎全程在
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

## 0.2 🔴 主动 `nav_goto` 迎向追兵 = 连续被抢占、净位移为负（Gen 83）
Gen 83 有 7~8 次 `nav_goto` 指令在 1~2 帧内被 `point_blank_escape` 打断
（`abort(call) nav_goto reason=guard preempted a sustained call`），目标点方向恰好是追兵来的方向。
- **规则**：下 `nav_goto` / `travel` 的方向**必须在 `sectors` 里是空的**（该扇区 20 格净空）。
  摘要里的 `净空[...]` 与 `尸向[...]` 就是用来选方向的，不要凭地标方位硬穿。
- 被抢占两次以上 = 这条路走不通，**换垂直方向**，别把同一方向再下一遍。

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
| 旧攻略估值（3 处 -16%/分钟） | 偏低 | 不要拿 20 分钟当余量 |

- `state.health` 与 `state.bodyHealth` 是 **0..1 小数**（1 = 100%）。
- 撤离途中的 `damage` 是**接触伤害**，不是失血 → **撤离本身也在掉血**，别把撤离当安全动作。
- **咬伤会顶掉已包的绷带**：Gen 83 已包的 `Hand_L`、`UpperArm_L` 在下一轮咬击里重新变成
  `流血/咬伤`。**被咬之后"包扎"只是止血，不是治疗** —— 唯一有效的治疗是不被咬。

## 3. `nearestZombies` 与真实威胁
- `state.nearestZombies` 会保留并不真正威胁的条目；判断实际威胁看 `control.pocket.live` / `active`
  与 `nearestZombies[].targetsPlayer`。
- `pocket.walled:true` 的那批（隔墙）才是走位时要注意的。
- **`nearestStanding` 是决定"能不能站定包扎"的唯一数**（>3m 就包）；
  **`3.5m 内站立数` 是决定"会不会被围死"的唯一数**（≥3 就立刻走）。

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
- **`nav_approach` 到容器经常 `nav_failed`**：Gen 83 两次接近 5m 外的容器（想拿背包）都失败。
  容器若是目标，**先确认 3.5m 内无站立僵尸**，或先清掉追兵再来；别在追兵贴身状态下反复 `nav_approach`。

## 6. 原语半径（「看得见 ≠ 够得着」）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures`（水源/灯） | 8 格 |
| `beds` | 16 格 |

## 7. 贴脸抢占的实测行为（Gen 79/80/81/83）
- 僵尸进入约 1~2m 触发 `point_blank_escape` → `peel_retreat`，一次漂移 12~40 格，
  方向常与目标相反，会出现 `peel_dir_deflected`。
- **关键副作用**：撤离是奔跑 → 噪音大 → 引来更多；撤离途中被推挤就会被割伤/咬伤。
- **因此 `clear_pocket` 必须在 `6~8m` 就发起**；`≤1.5m` 时"打"这个选项已经没了。
- 在「14~15 只站立」的区域 peel 循环会自我维持、净位移为负 → **换边线，或干脆钻进房子**。

## 8. 8 个 L1 技能速查
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | `mode="prepare"` + `stockTarget`；真实流血时 `>1.8m` 才包 |
| `exit_building` | 下楼并安全出门 | 只走 `exterior===true` 一楼外门/可翻外窗 |
| `enter_building` | 挑最近可通门窗进屋 | 支持直接翻关着的可翻窗进屋 |
| `loot_building` | 逐房搜刮 | 背包>武器>敷料>医疗>饮食；`<4.5m` 有墙外僵尸即中止 |
| `travel` | 安静赶路（`run:false`） | `<=1.6m` 或 `3.5m` 内 `>=2` 只即中止；**被贴上就被打断** |
| `combat_engage` | 清怪与脱离 | 前置检查偏严，必要时直接 `combat_stance clear_pocket` |
| `rest_night` | 关门拉帘睡觉 | 需室内安全；`panic_blocks_sleep` = pain 太高 |
| `care_self {action:"fill_water"}` | 灌水 | **只扫半径 3~4 格内的 `water` fixture**，站厨房中央会返回「无可用水槽」 |

## 9. 减少废动作与摘要/反射加固
- 摘要已内联时间/天数/击杀、流血告警、全量体征、最近 3 只僵尸方位与追击状态、`pocket` 计数、
  8 方向净空/尸向扇区、门窗及可进性、`lastRelease` 原因；能用摘要决定的就不下钻。
  **Gen 83 用了 255 次 `inspect_raw` / 26 分钟 —— 严重过量，标准的 5~10 倍。**
- `reflex/guard.js` 内置 4Hz 紧急止血底线（流血>0 且有干净敷料、室外 >2.5m / 室内 >1.8m、4s 冷却），
  自动触发 `emergency_bleed_bandage`。**这只是底线**（Gen 82 证明仅有 reflex 一分钟就结束）。
- 想看事件时间线（掉血/推挤/撤离失败）→ **读一次 `control.events`**，别连续 poll `state.health`。
- 换代首帧残留上一世伤情摘要的问题已由内核修复；仅在异常时再 `inspect_raw state` 核对。
