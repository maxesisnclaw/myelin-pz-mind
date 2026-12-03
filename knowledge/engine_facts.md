# 引擎机制与 L1 技能速查（Route A · 第 74 代后校准）

## 1. 第 74 代新确认的硬事实

### 1.1 ★ peel 与自己的 syscall 会互相取消（最致命）
```
-5.8s begin(reflex) combat_stance {"stance":"peel_retreat","params":{"dir":"W","distance":12}}
-5.7s abort(reflex) combat_stance   reason = a new call took the body      ← 我方发了 nav_goto
-5.6s abort(call)   nav_goto         reason = guard preempted a sustained call ← guard 再发 peel
...
位置全程 (2176,6064) 冻结 12.4 秒，净位移 0 格；同期 3.5m 内僵尸 0→9 只，咬伤 0→5 处
```
**结论：guard 发出 peel 后必须静默 ≥2 秒，不发任何 syscall。** 否则 cancel 循环让你站着死。

### 1.2 peel 的方向依赖几何
`dir:"W"` 正对墙时，一次 `distance:12` 的 peel **只挪了 1~2 格**（-11.6s 实例，2178,6064 → 2176,6064）。
→ peel 不能当保命符；安全只能来自「不在 <3m 的露天」。

### 1.3 解锁是「假成功」
`door_toggle {op:"unlock"}` 无钥匙时返回 `{ok:true, accepted:true, queued:[{type:"ISLockDoor",...}]}`，
**游戏内并不会真的开**。必须回读 `doors` 确认 `locked:false`，否则 `open` 永远返回 `HTTP 409: locked`。
`lib/doors.js::entryCandidates` 只放行 `haveKey===true || canUnlock===true` 的锁门，
而 raw `doors` 里通常不含这两个字段 → **`enter_building` 对无钥匙的锁门是静默放弃**。

### 1.4 上锁的窗 = 死路
| 想做的事 | 结果 |
|---|---|
| `climb_window` 上锁窗 | `window_locked`（bridge 永不砸玻璃） |
| `door_toggle {op:"open"}` 窗 | `HTTP 409: locked`（window is locked; unlock it first） |
| `door_toggle {op:"unlock"}` 窗 | `unsupported`：only doors can be locked or unlocked |

→ 只有右键菜单「砸窗」能破窗。探法：`interact_invoke {target:{kind:"world",x,y,z}, path:[slot], expectFn:"PROBE_NEVER_MATCH"}`，
`slot` 取 0..5，读回 `data.fn` / `data.label`（`lib/menu.js::probeWorldPath` 就是这么探的）。
空菜单返回 `option_changed :: no option at path index N`。**别站在窗格上探，站相邻格。**

### 1.5 `containers` 只报容器对象，永不报地面物品
`containers` 返回体固定带 `includeFloor:false, includeVehicles:false, includeCorpses:false`。
→ 「`containers.count=0`」**不能**用来否定「脚下有武器」。摘要里的 `容器N[...]` 才是权威清单。

## 2. 阈值表（全量，两代实测）

| 机制 | 实测数值 | 结论 |
|---|---|---|
| 僵尸步行速度 | **8.5m → 1.2m 用时 5.2s ≈ 1.4 m/s** | 与我方步行同速，**露天甩不掉** |
| `nav_head`/`nav_goto` 中断 | 前方 2.8 格内 ≥1 只 或 4.5 格内 ≥2 只 立即 abort | 尸群街区里导航近乎不可用 |
| `travel` 每腿起点 | 最近站立 ≤3.0m 直接返回 | 城区里易秒返回 |
| `doors` 探测半径 | **5 格** | 站街心喊 `enter_building` 必失败 |
| `containers` 半径 | **4 格**，仅容器对象 | 见 1.5 |
| `care_self` 急救中止 | 最近站立僵尸 ≤2.5m | 包扎前先拉开 >4m |
| `peel_retreat` | 12 格 / 0.8 秒 / 零体力；无方向时选「最空扇区」 | 城区最空扇区 = 城外 → 连 peel 会把人甩出城；撞墙则只挪 1~2 格 |
| 贴脸小距离 `nav_goto` | <1.5m 有站立僵尸 → 被 `point_blank_escape` 抢占，一格不动 | 贴脸要么进屋要么早不在 |
| 被 7~9 只合围 | 12 秒内 0→5~9 处咬伤，满血被打穿 | 合围即判死 |
| 空手 `clear` | 击杀 +0，只有推挤 | 空手绝不主动清怪 |
| `climb_window` 返回 ok | 不代表已进屋 | 必须验 `state.isOutside === false` |
| 查一次 `inspect_raw` | ≈2~4 秒真实时间 ≈ 僵尸前进 3~6 米 | **危险时查状态等于自残** |

## 3. 7 个 L1 技能速查
| 技能 | 职责 | 关键参数 |
|---|---|---|
| `travel` | 安静步行赶路（先离楼），遇阻诚实停步 | `{x?,y?,z?,dir?,dist?,arrivalRadius?,maxLegs?,forceExit?}` |
| `enter_building` | 挑最近可通门/可翻窗进屋并关门 | `{buildingDefId?,x?,y?,closeDoor?,pullCurtains?}` |
| `exit_building` | 下楼到外门，查门外 6 格僵尸数再出门 | `{force?,maxOutdoorZombies?,checkRadius?}` |
| `loot_building` | 逐房搜容器：背包→近战武器→绷带→水食→鞋；近怪<4.5m 停手 | `{maxContainers?,maxItems?,sweepRooms?}` |
| `combat_engage` | 按模式调 60Hz `clear_pocket` 或 `peel_retreat` | `{mode:"clear"\|"peel",maxEngaged?,staminaFloor?,dir?,distance?}` |
| `care_self` | 吃喝 / 灌水 / 包扎 + 撕衣囤布条 | `{action:"eat_drink"\|"fill_water"\|"first_aid"\|"all",stockTarget?,...}` |
| `rest_night` | 查室内安全→关门拉帘→走卧室→睡床 | `{allowDayNap?,maxSleepTicks?}` |

## 4. 判据速记
- **能进这栋楼吗？** 看 `doors`：`barricaded:false` 且（门 `locked:false` | 窗 `climbable:true` | 门 `haveKey:true`）。三者皆无 → 只能砸窗，否则放弃。
- **该不该停下搜刮？** 看摘要 `可通门窗>=1` 或 `容器N[food/weapon...]` → 是，立刻。
- **现在危险吗？** `3.5m 内站立 >=1` 或 `最近 <5m` → 危险，禁止查状态、禁止探菜单，只做移动/进屋。
