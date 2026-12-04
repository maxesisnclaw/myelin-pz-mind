# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 核心模型：单动作队列 + 双向抢占
引擎对身体只有一条执行权，抢占是**双向**的（Gen 79/80/81 黑盒轨迹实测）：
- **我的调用会抢走 reflex 的身体**：`abort(reflex) combat_stance reason="a new skill took the body"`。
- **reflex guard 也会抢回我的调用**：`abort(call) ... reason="guard preempted a sustained call"`。
- 两者在同一帧互相抢 → 那一帧**位移为 0，白扔**。
- **结论**：`身体:执行中` 或 `control.lastRelease.reason !== "peeled"` 时**不要下指令**，等空闲。

## 0.5 🔴 reflex 的生存上限（Gen 82 实测，非常重要）
- **Gen 82**：整代 **L1 技能 0 次、原语 0 次、inspect_raw 0 次、累计移动 0 格**，
  存活约 **60 秒**、击杀 **9 只**，然后阵亡。
- 读法：**身体交给 reflex 也能打架**（贴身自保 + 近战反击是真的有效），
  但 reflex **不会**带你离开尸群、不会进屋关门、不会换武器、不会包扎 —— 所以它只能把死亡推迟一分钟。
- 由此得到两条机制结论：
  1. **reflex 是安全底线，不是决策者**；它保命的时间尺度是「秒」，而生存需要「分钟级」的主动操作。
  2. **出生点可能直接落在尸群正中**（Gen 82 开局即被围攻，移动 0 格说明根本没脱身）。
     所以开局第一件事就是判断 `pocket.live` 与 `nearestStanding`，并**立刻**换成进楼或安静走开。

## 1. 🔴 排队型动作会被抢占整队取消（Gen 80 血泪）
`bandage` 一次会排入多个 `ISApplyBandage`（按伤口数量，Gen 80 是 3 个）。
当 reflex guard 在 `nearestStandingDist <= 1.5` 触发 `point_blank_escape` → `combat_stance peel_retreat`，
**队列里所有未完成的动作在同一 tick 全部 `outcome:"cancelled"`**。

实测证据（Gen 80，`state.recentActions` 的 seq 19–33）：
```
seq 19/20/21 ISApplyBandage cancelled tick 37875
seq 22/23/24 ISApplyBandage cancelled tick 37998
... 连续 5 轮、15 个包扎动作，一个都没完成
```
- **同理会中招的还有**：`transfer_item`、`wear_item`、`interact_invoke`（撕布）、开窗/翻窗。
- **正确姿势**：确认 `nearestStanding > 3m`（Gen 81 校准值）→ 下发 `bandage` → **等它真完成**
  （读 `injuries[].bandaged` 或等 `recentActions` 出现 `completed`）。**期间不要下任何移动指令。**

## 2. 失血速率实测（Gen 81 单处脖子割伤，务必当真）
| 伤口 | 实测速率 | 备注 |
|---|---|---|
| 单处脖子割伤（`Neck, cut, bleeding`） | **约 -12%/分钟** | 86% → 0% 仅 7 分钟 |
| 头部/躯干等要害 | 同上量级 | `bleedingTime` 涨得越快，掉血越快 |
| 旧攻略估值（3 处 -16%/分钟） | 偏低 | 不要把 20 分钟当余量，**只按 7 分钟规划** |

- `state.health` 与 `state.bodyHealth` 是 **0..1 的小数**（1 = 100%）。
- 撤离途中出现的 `damage` 事件是**接触伤害**，不是失血 → 撤离本身也在掉血，别把撤离当安全动作。

## 3. `nearestZombies` 与真实威胁
- `state.nearestZombies` 会保留一部分并不真正威胁的条目；判断实际威胁看
  `control.pocket.live` / `control.pocket.active`，以及 `nearestZombies[].targetsPlayer`。
- `pocket.walled:true` 的那批（隔墙）才是走位时要注意的。
- **`nearestStandingDist` 是现在唯一用来决定"能不能站定包扎"的数**（>3m 就包）。

## 4. 容器与地面扫描的盲区
- `containers` 返回 `includeVehicles:false`、`includeFloor:false`、`radius:4`。
- 因此停在废车场的车里、地上躺着的东西，`containers` 完全看不到；
  Gen 81 走到 `junkyard-10 (2278,6130)` 附近实测 **count=0、doors 也是 0**，整片是空旷场地。
- 结论：想搜地面/车辆得走过去看摘要「高价值」，或对具体坐标 `interact_invoke`；但**不要为它专门跑一趟**。

## 5. 进楼：两句话 + 一个更短的解法
| 返回 | 含义 |
|---|---|
| 「附近未发现可通门窗」 | 5 格内没有可用门/可翻窗 → 别绕墙，放弃 |
| 「未能进入建筑」 | 找到了但打不开（锁/钉板） |

- **L1 已修复**：`enter_building` 对关着的可翻窗（`climbable:true, open:false`）不再冗余撞墙或预先开窗，而是直接调用 `climb_window {objectKey}`（Bridge 会自动走到窗边、开窗并翻入）并等待最多 36 帧，现在可以直接用 `enter_building` 翻窗进屋。
- **门 `lock:false` 但进不去时（Gen 82 笔记）**：先 `door_toggle {objectKey}` 把门打开，
  再 `nav_goto` 走到门内格子（`arrivalRadius:0.4`），比反复 `enter_building` 可靠。

## 6. 原语半径（「看得见 ≠ 够得着」）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures`（水源/灯） | 8 格 |
| `beds` | 16 格 |

## 7. 贴脸抢占的实测行为（Gen 79/80/81）
- 僵尸进入约 1~2m（Gen 81 有 1.0/1.1/1.2m 三次）触发 `point_blank_escape` → `peel_retreat`，
  一次漂移 12~40 格，方向常与目标相反，会出现 `peel_dir_deflected`。
- **关键副作用（Gen 81）**：撤离是奔跑 → 噪音大 → 引来更多；而且**撤离途中被推挤就会被割伤**。
  Gen 81 唯一的伤口（脖子）就是 `health 100%` 在 `最近 1m` 那一帧之后变成 `86%` 的。
- **因此 `clear_pocket` 必须在 `6~8m` 就发起**，让僵尸走到你面前；`≤1.5m` 时"打"这个选项已经没了。
- 在「14~15 只站立」的区域 peel 循环会自我维持，**净位移经常为负 → 换边线，或干脆钻进房子**。

## 8. 8 个 L1 技能速查
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | `mode="prepare"` + `stockTarget`；真实流血时 `>1.8m` 才包 |
| `exit_building` | 下楼并安全出门 | 只走 `exterior===true` 一楼外门/可翻外窗 |
| `enter_building` | 挑最近可通门窗进屋 | 已支持直接通过关着的可翻窗（`climb_window`）进屋 |
| `loot_building` | 逐房搜刮 | 排序 背包>武器>敷料>医疗>饮食；`<4.5m` 有墙外僵尸即中止 |
| `travel` | 安静赶路（`run:false`） | 仅 `<=1.6m` 或 `3.5m` 内 `>=2` 只时中止；**被贴上就会被打断** |
| `combat_engage` | 清怪与脱离 | 前置检查偏严，必要时直接 `combat_stance {stance:"clear_pocket", params:{maxEngaged:1, staminaFloor:0.3}}` |
| `rest_night` | 关门拉帘睡觉 | 需室内安全；`panic_blocks_sleep` 说明 pain 太高 |
| `care_self {action:"fill_water"}` | 灌水 | **只扫半径 3~4 格内的 `water` fixture**，站厨房中央会返回「无可用水槽」 |

## 9. 减少废动作与摘要/反射加固（Gen 81 = 11 分钟 96 次 inspect_raw、室外 72%、发呆 56%）
- 摘要 `summaryText` 现已直接内联精确时间/天数/击杀数、流血告警、全量核心体征（血/体/疲/饥/渴/负重）、最近 3 只僵尸方位与追击状态、`pocket` 计数、8 方向净空/尸向扇区、最多 4 个门窗及可进性标签、`lastRelease` 原因；能用摘要决定的就不下钻，`inspect_raw` 每次只问「这一查会不会改变我下一个动作」。
- `reflex/guard.js` 现已内置 4Hz 安全距离自动紧急止血底线（流血>0 且有干净敷料、无战斗租约、无正在进行的 `ISApplyBandage`、室外 >2.5m / 室内 >1.8m、4s 冷却），自动触发 `emergency_bleed_bandage`。**但这只是底线**：Gen 82 证明仅有 reflex 时不换武器、不进屋、不包扎，一分钟就结束。
- 想看事件时间线（掉血/推挤/撤离失败）→ **读一次 `control.events`**，别连续 poll `state.health`。
- 换代首帧残留上一世伤情摘要的问题已由内核修复，无需每世开局先 `inspect_raw state` 核对；仅在异常时再查。
