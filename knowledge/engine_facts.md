# 引擎机制与 L1 技能速查（Bridge 0.7.10 + L1 加固版）

## 0. 核心模型：单动作队列 + 抢占
引擎对身体只有一条执行权，任何新调用都会抢占当前持续动作：
- 排队型动作（搬运/穿戴/开窗/翻窗/包扎/交互）必须等待 `waitUntil` / `waitQuiet` 完成，避免被新调用打断。
- `accepted:true` / `queued:[...]` 只代表入队，不代表执行完；L1 技能内部已用 `waitUntil` 回读 `inventory.items` / `isOutside` / `cleanBandages` 确认结果。

## 1. 两条独立的扣血通道（Gen 75–76 实测）
| 通道 | 触发 | 速率 | 说明 |
|---|---|---|---|
| **接触伤害** | 僵尸贴身 | 每次 **-7~13%** | `bleeding:false`，抓咬瞬时掉血 |
| **失血** | 流血伤口未包扎 | **每处约 -5.5% / 分钟**（3 处约 -17%/分钟） | 无僵尸接触也会持续掉血直至流干 |

- 有干净敷料且 `nearestStandingDist > 1.8m` 时，应立即紧急包扎（`care_self` 已支持 `> 1.8m` 紧急止血）。
- 无敷料时必须先在安全处（`> 3.5m`）撕布备足敷料。

## 2. 敷料：可撕衣物（`rippable` / `rippableWorn`）
- 背包内闲置或身上穿着的 `rippable` / `rippableWorn` 衣物（长袖T恤、汗衫、短裤等）可通过 `RipClothing` 撕成干净布条。
- `care_self(mode="prepare")`（以及 `auto` 模式下 `cleanBandages < 2` 且周围 `> 3.5m` 安全时）会优先撕背包闲置衣物，不足再脱下非必要上衣/内衣撕布，并用 `waitUntil` 回读确认入包。

## 3. Bridge 0.7.10 关键行为
- **HTTP 线程池**：已扩容至 8 线程，4Hz 观测不会饿死 `/health` 与 `/ctl/release`。
- **会话计数重置**：玩家实例变化（新局/重开）或死亡释放时自动重置 `navInterrupts` 等会话计数，不再跨局累加。
- **室外 `peel_retreat` 止损**：累计直线/路径位移达到 `max(peelDistance * 1.8, peelDistance + 12)` 且 `nearestReachable > 3.0m` 时主动结束 `peeled` 交还控制权给 L2。
- **导航平滑侧偏**：`onThreat="stop"` 时，Bridge 会在 1.6–5.5m 范围内做平滑侧偏；持武器、高体力遇落单僵尸可使用 `onThreat="fight_single", maxDetours=2`。

## 4. 原语半径（决定了“看得见 ≠ 够得着”）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格** |
| `doors` | **5 格** |
| `fixtures` | 8 格 |
| `beds` | 16 格 |

## 5. 7 个 L1 技能速查（均已加固）
| 技能 | 职责 | 关键行为 |
|---|---|---|
| `care_self` | 急救/备敷料/吃喝/灌水 | 支持 `mode="prepare"` 与 `auto` 自动备 `>= 2` 敷料；真实流血时 `> 1.8m` 立即紧急包扎 |
| `exit_building` | 下楼并安全出门 | 严格只走 `exterior === true` 一楼外门/可翻外窗；5 格未扫到时巡检最多 3 间一楼外墙房间 |
| `enter_building` | 挑最近可通门窗进屋 | 检查未封木板、可开锁/可翻窗 |
| `loot_building` | 逐房搜刮高价值容器 | `waitQuiet` + 回读验证，按背包>武器>敷料>医疗>饮食排序 |
| `travel` | 安静赶路 | 仅在 `<= 1.6m` 贴脸或 `3.5m` 内 `>= 2` 只围堵时中止；持武器高体力遇落单僵尸自动 `fight_single` |
| `combat_engage` | 清怪与脱离 | `clear_pocket` / `peel_retreat`（Bridge 0.7.10 已防无限甩飞） |
| `rest_night` | 关门拉帘睡觉 | 需在室内安全处 |

## 6. 减少 `inspect_raw` 站桩
`perception/view.js` 摘要已直接提供：1 位小数坐标、身体控制态（`执行中` / `空闲` + 队列数）、具体流血/受伤部位、最多 3 件可撕衣物、最近 2 个外门窗 `objectKey` 与状态、以及前 3 件高价值可拾取物品及所在 `containerKey`/房间。常规决策优先直接读取摘要与调用 L1 技能。
