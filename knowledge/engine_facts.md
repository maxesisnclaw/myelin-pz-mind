# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 核心模型：单动作队列 + 双向抢占
引擎对身体只有一条执行权，抢占是**双向**的（Gen 79 黑盒轨迹实测）：
- **我的调用会抢走 reflex 的身体**：`abort(reflex) combat_stance reason="a new call took the body"`。
- **reflex guard 也会立刻抢回我的调用**：`abort(call) nav_head reason="guard preempted a sustained call"`。
- 两者在同一帧互相抢 → 那一帧**位移为 0，白扔**。
- **结论**：`身体:执行中` 或 `control.lastRelease.reason !== "peeled"` 时**不要下指令**，等空闲。
- 排队型动作（搬运/穿戴/开窗/翻窗/包扎/交互）必须等 `waitUntil` / `waitQuiet` 完成；`accepted:true` 只代表入队。

## 1. 🔑 `nearestZombies` 会把「已倒地/已死未消失」的僵尸照样列成 standing
- Gen 79 实测：`state.nearestZombies` 报 2 只 standing 在 9.4m，但 `control.pocket` 里同 id 是 `live:false`。
- **判断真实威胁要看 `control.pocket.live` / `control.pocket.active`**，不是 `nearestZombies.length`。
- 反过来也一样：`pocket` 里大量 `walled:true` 的（在墙外）才是真正逼你走位的那批。

## 2. 两条独立的扣血通道（Gen 75–76 实测）
| 通道 | 触发 | 速率 |
|---|---|---|
| **接触伤害** | 僵尸贴身 | 每次 **-7~13%**（`bleeding:false` 的抓咬也照掉） |
| **失血** | 流血伤口未包扎 | **每处约 -5.5% / 分钟**（3 处 ≈ -17%/分钟） |

- 有干净敷料且 `nearestStandingDist > 1.8m` → 立即 `bandage`（`care_self` 已内置）。
- 无敷料 → 必须先到 `> 3.5m` 撕布；**而 3.5m 空隙在高密度居民区里几乎不存在**，所以敷料要在安全屋提前备。

## 3. 敷料：可撕衣物（`rippable` / `rippableWorn`）
- 背包内闲置或身上穿的 `rippable` / `rippableWorn` 衣物（T恤、长裤、汗衫）可撕成干净布条。
- `care_self {mode:"prepare", stockTarget:N}` 会优先撕背包闲置衣物，不足再脱非必要上衣；`auto` 模式下 `cleanBandages<2` 且 `>3.5m` 时也会自动备到 2 条。

## 4. 原语半径（「看得见 ≠ 够得着」）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures` | 8 格 |
| `beds` | 16 格 |

## 5. 实测的甩飞行为（Gen 79，8 次连续观测）
- 僵尸进入约 1~2m 就触发 `point_blank_escape` → `combat_stance peel_retreat`，**一次漂移 20~40 格，方向常与目标相反**。
- 累计位移达到 `max(peelDistance*1.8, peelDistance+12)` 且 `nearestReachable > 3.0m` 时结束并置 `peeled`。
- 在「14~15 只站立」的住宅带里，这个循环会自我维持：撤离是奔跑 → 奔跑噪音大 → 引来更多 → 再撤离。
- **净位移经常为负**：90 分钟里最好的一段也只推进了 15~20 格。**遇到这种街区就换边线，别磨。**

## 6. 7 个 L1 技能速查（均已加固）
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | 支持 `mode="prepare"` + `stockTarget`；真实流血时 `>1.8m` 紧急包扎 |
| `exit_building` | 下楼并安全出门 | 只走 `exterior===true` 一楼外门/可翻外窗 |
| `enter_building` | 挑最近可通门窗进屋 | 找未封板、可解锁门或可翻窗；进屋后关外门 |
| `loot_building` | 逐房搜刮 | `waitQuiet` + 回读验证；排序 背包>武器>敷料>医疗>饮食；`<4.5m` 有墙外僵尸即中止 |
| `travel` | 安静赶路（`run:false`） | 仅 `<=1.6m` 或 `3.5m` 内 `>=2` 只时中止；大段容易被甩，建议配合小段手动导航 |
| `combat_engage` | 清怪与脱离 | 前置检查偏严，必要时直接 `combat_stance {stance:"clear_pocket", params:{maxEngaged:1, staminaFloor:0.25}}` |
| `rest_night` | 关门拉帘睡觉 | 需室内安全；`panic_blocks_sleep` 说明 pain 太高 |

## 7. 减少 `inspect_raw` 站桩
摘要已直接给出：坐标、控制态（`执行中`/`空闲` + 队列数）、具体流血/受伤部位、可撕衣物、外门窗 `objectKey`、
高价值可拾取物品 + `containerKey`。Gen 79 用了 **65 次** `inspect_raw`、静止占比 **41%** ——
**能用摘要决定的就不要下钻**，`inspect_raw` 每次只问「这一查会不会改变我下一个动作」。
