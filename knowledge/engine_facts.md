# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 核心模型：单动作队列 + 双向抢占
引擎对身体只有一条执行权，抢占是**双向**的（Gen 79/80 黑盒轨迹实测）：
- **我的调用会抢走 reflex 的身体**：`abort(reflex) combat_stance reason="a new call took the body"`。
- **reflex guard 也会抢回我的调用**：`abort(call) ... reason="guard preempted a sustained call"`。
- 两者在同一帧互相抢 → 那一帧**位移为 0，白扔**。
- **结论**：`身体:执行中` 或 `control.lastRelease.reason !== "peeled"` 时**不要下指令**，等空闲。

## 1. 🔴 排队型动作会被抢占整队取消（Gen 80 血泪，最关键的机制）
`bandage` 一次会排入多个 `ISApplyBandage`（按伤口数量，Gen 80 是 3 个）。
当 reflex guard 在 `nearestStandingDist <= 1.5` 触发 `point_blank_escape` → `combat_stance peel_retreat`，
**队列里所有未完成的动作在同一 tick 全部 `outcome:"cancelled"`**。

实测证据（Gen 80，`state.recentActions` 的 seq 19–33）：
```
seq 19/20/21 ISApplyBandage cancelled tick 37875
seq 22/23/24 ISApplyBandage cancelled tick 37998
...
seq 31/32/33 ISApplyBandage cancelled tick 41880
```
连续 5 轮、15 个包扎动作，**一个都没完成**，角色在流血中从 64% 掉到 0%。

- **同理会中招的还有**：`transfer_item`、`wear_item`、`interact_invoke`（撕布）、开窗/翻窗 —— 任何排队动作在
  `≤1.5m` 有活僵尸时都不可靠。
- **正确姿势**：进室内 → 关门 → `nearestStanding > 1.5m`（理想 >3m）→ 再下发，然后**耐心等它真的完成**
  （读 `state.injuries[].bandaged` 确认，或等 `recentActions` 出现 `completed`）。
- **不要在户外反复重下 bandage**：每次重下都会被下一次撤离取消，除了浪费时间什么也不产生。

## 2. `nearestZombies` 与真实威胁
- Gen 79 实测：`state.nearestZombies` 会把「已倒地/已死未消失」的僵尸照样列成 standing；
  **判断真实存活威胁要看 `control.pocket.live` / `control.pocket.active`**。
- 反之 `pocket` 里 `walled:true` 的那批（隔墙）才是真正逼你走位时要注意的。
- 但**别混淆**：`nearestZombies[].targetsPlayer:true` 依然是「正在追我」的可靠信号。

## 3. 两条独立的扣血通道（Gen 75–80 实测）
| 通道 | 触发 | 速率 |
|---|---|---|
| **接触伤害** | 僵尸贴身（含 `peel_retreat` 撤退途中被 `guard_shove` 推挤） | 每次 **-0.5%~13%**，密集时每 0.7s 一跳 |
| **失血** | 流血伤口未包扎 | **每处约 -5.5%/分钟**，3 处 ≈ -16%/分钟 |

- Gen 80：血量 `state.health` 是 **0..1 的小数**（1 = 100%）。
- 撤离途中的 `damage` 事件是**接触伤害**，不是失血 → 说明「撤离本身也在掉血」，别把撤离当成安全动作。

## 4. 容器与地面扫描的盲区（Gen 80 废车场白跑一趟的原因）
- `containers` 返回里 `includeVehicles:false`、`includeFloor:false`、`radius:4`。
- **因此停在废车场的车里有什么、地上躺着的有什么，`containers` 完全看不到**；
  站在废车场中央 `count` 常常是 0，不代表这里穷，而是**扫描根本不覆盖车辆与地面**。
- 结论：想搜地面/车辆，靠的是走过去看摘要里的「高价值」提示，或直接对着具体坐标 `interact_invoke`；
  别指望 `containers` 在露天废车场给清单。

## 5. 进楼失败的两句标准文案
| 返回 | 含义 | 该怎么做 |
|---|---|---|
| 「附近未发现可通门窗」 | 5 格内没有可用门/可翻窗 | 别再绕墙，`doors.doors` 查 `barricaded/locked/climbable` 后决定放弃 |
| 「未能进入建筑」 | 找到了但打不开（锁/钉板） | 有钥匙/撬棍再回来，否则走人 |

`doors.doors` 的判定要点：`exterior:true && (open:true || locked:false || climbable:true)` 才算能进。

## 6. 原语半径（「看得见 ≠ 够得着」）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures`（水源/灯） | 8 格 |
| `beds` | 16 格 |

## 7. 实测的甩飞行为（Gen 79/80）
- 僵尸进入约 1~2m 触发 `point_blank_escape` → `combat_stance peel_retreat`，**一次漂移 12~40 格**，方向常与目标相反，
  且会出现 `peel_dir_deflected`（指定方向被墙/僵尸堵住，改走最开阔扇区）。
- 结束条件：累计位移达 `max(peelDistance*1.8, peelDistance+12)` 且 `nearestReachable > 3.0m`，然后置 `peeled`。
- 在「14~15 只站立」的区域这个循环会**自我维持**：撤离是奔跑 → 噪音大 → 引来更多 → 再撤离。
  **净位移经常为负，遇到这种街区就换边线，别磨。**

## 8. 7 个 L1 技能速查
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | `mode="prepare"` + `stockTarget`；真实流血时 `>1.8m` 才包扎 |
| `exit_building` | 下楼并安全出门 | 只走 `exterior===true` 一楼外门/可翻外窗 |
| `enter_building` | 挑最近可通门窗进屋 | 找未封板、可解锁门或可翻窗；进屋后关外门 |
| `loot_building` | 逐房搜刮 | 排序 背包>武器>敷料>医疗>饮食；`<4.5m` 有墙外僵尸即中止 |
| `travel` | 安静赶路（`run:false`） | 仅 `<=1.6m` 或 `3.5m` 内 `>=2` 只时中止 |
| `combat_engage` | 清怪与脱离 | 前置检查偏严，必要时直接 `combat_stance {stance:"clear_pocket", params:{maxEngaged:1, staminaFloor:0.25}}` |
| `rest_night` | 关门拉帘睡觉 | 需室内安全；`panic_blocks_sleep` 说明 pain 太高 |
| `care_self {action:"fill_water"}` | 灌水 | **只扫半径 3~4 格内的 `water` fixture**；站在厨房中央可能返回「无可用水槽」，需先走近水槽 |

## 9. 减少废动作
- 能用摘要决定的就不下钻；`inspect_raw` 每次只问「这一查会不会改变我下一个动作」。
- 想看事件时间线（掉血/推挤/撤离失败）→ **读一次 `control.events`**，别连续 poll `state.health`。
- 本代统计：`inspect_raw` 94 次、L1 技能 12 次、静止发呆 61% —— 这就是被拖死的形状。
