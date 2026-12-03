# 引擎机制与 L1 锁定技能速查（Route A）

## 1. 实测引擎与 Bridge 0.7.9 机制
- **真实房间列表 `state.buildingRooms[]`**：进入任意建筑后，Bridge 0.7.9 直接提供该建筑的真实房间名列表（室外为 `[]`）。`loot_building` 与 `rest_night` 只走真实房间名，彻底消除盲猜 `no_room`。
- **60Hz 平滑侧偏绕怪与主动汇报**：Bridge 0.7.9 收回导航默认自动甩怪，保留 1.6~5.5 格平滑侧偏避让与小房间 `peel_retreat` 脱锁；遇 `blocked_by_zombies` 时 `travel` 会原地停步并诚实回报坐标、威胁与安全撤离方向，交由大脑决策。
- **唯一物理护栏（`reflex/guard.js`）**：仅处理 ① UI 弹窗/意外暂停、② 入睡保护（3.5m 内无未隔墙威胁不打断）、③ 极端贴脸救命（未隔墙站立僵尸 <= 1.5m 且无活跃 `combat` 租约时触发一次 `peel_retreat { distance: 12 }`）。绝不在 2m~5m 抢方向盘。
- **量纲事实**：`state.health` 为 `0..1`，`state.bodyHealth` 为 `0..100`；感知摘要与 `signals` 已统一换算为 `0..100%`。
- **近战臂展门槛**：空手有效距离约 1.1 格，`maxRange < 1.05` 的短刀容易空挥；L1 搜刮只换 `reach >= 1.05`、耐久 > 20% 且综合分严格更高的近战武器。
- **菜单交互探针**：吃喝（`onEatItems`/`onDrinkFluid`）、取水（`onTakeWater`）、撕布（`onUnEquip`/`OnNewCraft`）均通过只读探针校验路径并等待静默帧落地，防止动画重启。

## 2. 7 个 L1 锁定肌肉技能速查

| 技能名 | 职责 | 关键参数 |
|---|---|---|
| `travel` | 安静步行赶路（室内先离楼），遇阻诚实停步回报位置/威胁/安全方向 | `{ x?, y?, z?, dir?, dist?, arrivalRadius?, maxLegs?, forceExit? }` |
| `enter_building` | 挑最近可通门/未锁窗进屋（有钥匙先解锁），进屋关外门并汇报威胁与 `buildingRooms` | `{ buildingDefId?, x?, y?, closeDoor?, pullCurtains? }` |
| `exit_building` | 从任意楼层下楼到外门，查门外 6 格僵尸数（拥挤则停门内回报，否则出门确认室外） | `{ force?, maxOutdoorZombies?, checkRadius? }` |
| `loot_building` | 按 `state.buildingRooms` 逐房搜容器：背包→强近战武器→干净绷带/医疗→水食→鞋；近怪<4.5m停手 | `{ maxContainers?, maxItems?, sweepRooms? }` |
| `combat_engage` | 严格按指定模式调 60Hz `clear_pocket` 或 `peel_retreat`，回报击杀与残余威胁 | `{ mode: "clear" \| "peel", maxEngaged?, staminaFloor?, dir?, distance? }` |
| `care_self` | 吃喝 / 室内水槽灌水 / 全量包扎与自动脱撕衣物囤布条 | `{ action: "eat_drink" \| "fill_water" \| "first_aid" \| "all", stockTarget?, hungerThreshold?, thirstThreshold?, radius? }` |
| `rest_night` | 查室内安全→关外门拉窗帘→走卧室→探床调用 `sleep`→静默等自然醒 | `{ allowDayNap?, maxSleepTicks? }` |
