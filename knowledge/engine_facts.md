# 引擎机制与 L1 锁定技能速查（Route A，第 1 世实测校准）

## 1. 实测引擎与 Bridge 0.7.9 机制
- **真实房间列表 `state.buildingRooms[]`**：进入任意建筑后由 Bridge 直接提供（室外为 `[]`）。`loot_building` 与 `rest_night` 只走真实房间名。
- **60Hz 平滑侧偏绕怪与主动汇报**：Bridge 0.7.9 收回导航默认自动甩怪，保留 1.6~5.5 格平滑侧偏避让与小房间 `peel_retreat` 脱锁；遇 `blocked_by_zombies` 时 `travel` 原地停步并诚实回报。
- **唯一物理护栏（`reflex/guard.js`）**：
  - ① UI 弹窗/意外暂停；
  - ② 入睡保护（3.5m 内无未隔墙威胁不打断）；
  - ③ **极端贴脸救命：未隔墙站立僵尸 <= 1.5m 且无活跃 combat 租约时，发一次 `peel_retreat { distance: 12 }`**。
- **量纲**：`state.health` 为 `0..1`；`state.bodyHealth` 为 `0..100`；摘要已换算成 0..100%。
- **近战臂展**：空手有效距离约 1.1 格（`meleeReach: 1.1`），`maxRange < 1.05` 的短刀容易空挥。

## 2. 第 1 世实测出来的关键阈值（下一世直接照用）
| 机制 | 实测数值 | 结论 |
|---|---|---|
| `nav_head` / `nav_goto` 中断 | 前方 **2.8 格内 >=1 只** 或 **4.5 格内 >=2 只** 站立即 abort | 尸群街道里导航基本不可用 |
| `doors` 探测半径 | **5 格** | 站街心喊 `enter_building` 必失败 |
| `enter_building` 前提 | `lib.entryCandidates()` 非空（来自 `doors.doors`） | 先贴墙再进 |
| `care_self` 急救中止 | 最近站立僵尸 **<= 2.5m** 直接返回"僵尸贴近中止急救" | 包扎前必须先拉开 > 2.5m（稳一点 > 4m） |
| 撕布补敷料 | 同一 `<= 2.5m` 检查 | 补敷料也要清空 |
| `peel_retreat` | 固定 **12 格 / 0.8 秒 / 几乎零体力** | 唯一可靠位移，但**不免疫撕咬** |
| 咬伤 | 包扎后 `bitten` 可 **true → false**，流血停止 | 咬伤不等于立即判死，但肢体 health 归零后会持续掉血 |
| `climb_window` 返回 ok | **不代表已进屋** | 必须用 `state.isOutside === false` 验证 |

## 3. 7 个 L1 锁定肌肉技能速查

| 技能名 | 职责 | 关键参数 |
|---|---|---|
| `travel` | 安静步行赶路（室内先离楼），遇阻诚实停步回报 | `{ x?, y?, z?, dir?, dist?, arrivalRadius?, maxLegs?, forceExit? }` |
| `enter_building` | 挑最近可通门/未锁窗进屋（有钥匙先解锁），进屋关外门 | `{ buildingDefId?, x?, y?, closeDoor?, pullCurtains? }` |
| `exit_building` | 从任意楼层下楼到外门，查门外 6 格僵尸数 | `{ force?, maxOutdoorZombies?, checkRadius? }` |
| `loot_building` | 按 `state.buildingRooms` 逐房搜容器：背包→强近战武器→干净绷带/医疗→水食→鞋；近怪<4.5m 停手 | `{ maxContainers?, maxItems?, sweepRooms? }` |
| `combat_engage` | 严格按指定模式调 60Hz `clear_pocket` 或 `peel_retreat` | `{ mode: "clear"\|"peel", maxEngaged?, staminaFloor?, dir?, distance? }` |
| `care_self` | 吃喝 / 室内水槽灌水 / 全量包扎与脱撕衣物囤布条 | `{ action: "eat_drink"\|"fill_water"\|"first_aid"\|"all", stockTarget?, hungerThreshold?, thirstThreshold?, radius? }` |
| `rest_night` | 查室内安全→关外门拉窗帘→走卧室→探床 `sleep`→静默等自然醒 | `{ allowDayNap?, maxSleepTicks? }` |

## 4. 空手 combat 的实测结论
- `combat_engage mode=clear` 空手打 1 只：**击杀 +0**，`bareHanded: true`，只有 `shoves` 推挤。**空手不要主动 clear。**
- `peel_retreat` 期间 `damageEvents` 可为 0（推挤有效），但一旦被围到 0.3m 内，会连续挨咬（本世最后 1 秒咬伤从 1 处变 3 处）。
