# 引擎机制与 L1 锁定技能速查（Route A，第 73 代后校准）

## 1. 实测引擎与 Bridge 机制
- **真实房间列表 `state.buildingRooms[]`**：进任意建筑后由 Bridge 提供（室外为 `[]`）。`loot_building`/`rest_night` 只走真实房间名。
- **60Hz 平滑侧偏绕怪**：Bridge 0.7.9 保留 1.6~5.5 格平滑侧偏避让与小房间 `peel_retreat` 脱锁；
  遇 `blocked_by_zombies` 时 `travel` 原地停步并诚实回报。
- **唯一物理护栏（`reflex/guard.js`）**：
  1. UI 弹窗/意外暂停；
  2. 入睡保护（3.5m 内无未隔墙威胁不打断）；
  3. **极端贴脸救命：未隔墙站立僵尸 <= 1.5m 且无活跃 combat 租约时，发一次 `peel_retreat { distance: 12 }`（`point_blank_escape`）**。
     它会**抢占**正在进行的 `nav_goto`/`travel`（`guard preempted a sustained call`）。
- **量纲**：`state.health` 为 0..1；`bodyHealth` 为 0..100；摘要已换算成 0~100%。
- **近战臂展**：空手约 1.1 格。

## 2. 阈值表（第 73 代全部复核，直接照用）

| 机制 | 实测数值 | 结论 |
|---|---|---|
| `nav_head` / `nav_goto` 中断 | 前方 **2.8 格内 ≥1 只** 或 **4.5 格内 ≥2 只** 立即 abort | 尸群街道里导航基本不可用 |
| `travel` 每腿起点检查 | **最近站立 ≤ 3.0m 直接返回** | 城区里每次调用秒返回，`maxLegs` 形同虚设 |
| `doors` 探测半径 | **5 格** | 站街心喊 `enter_building` 必失败 |
| `containers` 扫描半径 | **4 格，且只列「可交互容器对象」** | **摘要里的「容器N[weapon:..]」可含地面物品/窗内物品；`count=0` ≠ 脚下没货** |
| `care_self` 急救中止 | 最近站立僵尸 **≤ 2.5m** | 包扎/撕布前先拉开 > 2.5m（稳一点 > 4m） |
| `peel_retreat` | 固定 **12 格 / 0.8 秒 / 几乎零体力** | 唯一可靠位移，**但不免疫撕咬** |
| `peel_retreat` 方向 | 未指定时护栏选「最空扇区」 | **城区里最空扇区指向城外 → 连 peel 3 次就被扔出城区** |
| 贴脸时的 `nav_goto` | < 1.5m 有站立僵尸 → 被护栏抢占，**一格都不动** | 贴脸别下小距离导航，要么进屋要么早不在 |
| 咬伤 | 包扎后 `bitten` 可 true→false，流血停止 | 咬伤不判死，但肢体 health 归零后持续掉血 |
| `climb_window` 返回 ok | **不代表已进屋** | 必须验 `state.isOutside === false` |
| 空手 `clear` | 击杀 **+0**，只有推挤 | 空手绝不主动清怪 |
| **被 7 只合围** | **12 秒内 0→9 处咬伤，96%→32% 血** | **合围即判死，没有翻盘，只能提前不在** |
| 查一次 `inspect_raw` | ≈ **2~4 秒真实时间**（僵尸 1.5~2 m/s） | **危险时查状态等于自残** |

## 3. 7 个 L1 锁定肌肉技能速查

| 技能名 | 职责 | 关键参数 |
|---|---|---|
| `travel` | 安静步行赶路（室内先离楼），遇阻诚实停步 | `{ x?, y?, z?, dir?, dist?, arrivalRadius?, maxLegs?, forceExit? }` |
| `enter_building` | 挑最近可通门/未锁窗进屋（有钥匙先解锁），进屋关外门 | `{ buildingDefId?, x?, y?, closeDoor?, pullCurtains? }` |
| `exit_building` | 从任意楼层下楼到外门，查门外 6 格僵尸数 | `{ force?, maxOutdoorZombies?, checkRadius? }` |
| `loot_building` | 按 `state.buildingRooms` 逐房搜容器：背包→近战武器→绷带→水食→鞋；近怪<4.5m 停手 | `{ maxContainers?, maxItems?, sweepRooms? }` |
| `combat_engage` | 严格按指定模式调 60Hz `clear_pocket` 或 `peel_retreat` | `{ mode: "clear"\|"peel", maxEngaged?, staminaFloor?, dir?, distance? }` |
| `care_self` | 吃喝 / 室内水槽灌水 / 全量包扎与撕衣囤布条 | `{ action: "eat_drink"\|"fill_water"\|"first_aid"\|"all", stockTarget?, hungerThreshold?, thirstThreshold?, radius?, maxItems? }` |
| `rest_night` | 查室内安全→关外门拉窗帘→走卧室→探床 `sleep`→静默等自然醒 | `{ allowDayNap?, maxSleepTicks? }` |

## 4. 取得「摘要里看得见但 containers 报 0」的物品
1. `nav_approach { x, y }` 走到那格旁边；
2. `transfer_item { itemId, from: "floor", to: "inventory" }` 直接拿地面物品；
3. 若是容器，`transfer_item { from: "obj:<x>,<y>,<z>:<n>:<m>" }`（containerKey 从摘要/`containers` 抄）；
4. 都不行才 `interact_invoke { target: { kind: "world", x, y, z }, path: [slot] }` 逐槽探。
**判据：只要摘要把某物列成 `weapon:`，它就是可拿的，`containers.count=0` 不构成否定证据。**
