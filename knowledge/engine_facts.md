# 引擎机制与 L1 技能速查（Route A · 第 76 代后校准）

## 0. 核心模型：单动作队列 + 抢占
```
[74] abort(call) nav_goto reason = guard preempted a sustained call
[74] abort(peel)            reason = a new call took the body
[76] abort(peel)            reason = a new call took the body   ← 我亲手取消了一场正在成功的逃脱
[76] recentActions: 8 次 ISInventoryTransferAction → 6 cancelled / 2 completed
```
引擎对身体只有一条执行权。任何新调用都夺取身体。
- 排队型动作（搬运/穿戴/开窗/翻窗/包扎/交互）**必须给完整时间窗，期间零调用**。
- `accepted:true` / `queued:[...]` 只代表排队，不代表执行完。**必须回读状态。**

## 1. ★ 两条独立的扣血通道（旧版只写了第一条）

| 通道 | 触发 | 速率 | 外观 |
|---|---|---|---|
| **接触伤害** | 僵尸贴身 | 每次 **-7~13%** | `bleeding:false`，抓一下就掉 |
| **失血** | `流血N` 未包扎 | **每处约 -5.5%/分钟**（3 处合计 -17%/分钟） | `3.5m内0只` 也照样掉 |

第 76 代实测（3 处咬伤，全程无僵尸接触）：
```
12:26 86% → 12:27 77% → 12:28 60% → 12:29 35% → 12:30 18% → 12:31 1%
```
**5~6 分钟流干，`pain` 直接顶 100。**
→ 有敷料时立刻 `bandage`；无敷料时第 76 代证明了：**站着等死。**
→ 这就是"开局先撕衣服"的理由。

## 2. 敷料：可撕衣物清单（第 76 代背包实测）
`rippable` / `rippableWorn` 字段标在物品上，不是所有衣服都有：
- **可撕**：长运动短裤 `rippable`、长袖T恤 `rippableWorn`、汗衫 `rippableWorn`
- 撕法是 `interact_invoke` 的菜单项 **"RipClothing"**（装备中的衣服走 `rippableWorn`）。
- **五代以来 `干净敷料` 恒为 0 —— 一次都没撕过。这是最便宜的救命动作。**

## 3. ★ 导航失控的精确触发器（第 76 代定位）
```
(2153,6090) 出发 → (2118,6051)：最近僵尸 >10m，55 格位移**精确无误**
(2118,6051) 一只到 1.9m
此后每一次 nav 都是 40~80 格失控跳跃，方向与指令无关：
  E dist25 → 实到西 47 格 ； E dist14 → 实到北 78 格 ； E dist8 → 实到东 51 格
```
`control.navGuard = {threat:true, interrupts:99, detourActive:false, detours:0}`，
`navigator.blockedEdges: [{kind:"hop_low"}]` —— 卡在**翻矮栅栏**。
`reflex/guard.js` 只在 `nearestStandingDist <= 1.5` 才介入 `point_blank_escape`
→ 所以 5m~1.5m 这段的失控来自**导航层自身的威胁规避**，不是 guard。
→ **规则：任何僵尸进 10m，停发一切 nav_*。只允许 `peel_retreat` 或进屋。**

## 3b. 安全半径（实测）
| 离家距离 | 表现 |
|---|---|
| 0~55 格 | 位移精确，血满，可控 |
| 60~80 格 | 开始被粘，方向失控 |
| 80 格以上 | 被甩向 200+ 格，回不来 |

## 4. 已验证的建筑出入口
| 坐标 | objectKey | 状态 | 备注 |
|---|---|---|---|
| **(2152,6086)** | `window:2152,6086,0:2` | **`climbable:true, locked:false, exterior:true`** | ★ 出生屋最可靠出口，第 76 代用它成功出门 |
| (2156,6086) | `window:2156,6086,0:3` | `locked:true, climbable:false` | 别试 |
| (2152,6094) | `door:2152,6094,0:3` | `locked:true`，有钥匙可开 | 备用 |
| (2336,5963) | `door:2336,5963,0:3` | `open:true, locked:false, exterior:true` | building 94，已成功开过 |
| (2262,6015~6018) | `door:2262,60xx,0:1` ×4 | 全部 `open:true, locked:false` | building 61，四扇连排 |

**`exit_building` 的坑（第 76 代实测）**：它挑的是**最近的**门，出生屋最近的是
`door:2158,6088,0:4`（`exterior:false` 的**内门**），出门后仍在 `hall` 里。
→ **出生屋出门：不要用 `exit_building`，直接 `nav_approach` 到 `window:2152,6086,0:2` 再 `climb_window`。**

## 5. 原语半径（决定了"看得见 ≠ 够得着"）
| 原语 | 半径 |
|---|---|
| `containers` | **4 格**（第 75 代摘要报 5 件武器，原地查返回空数组） |
| `doors` | **5 格** |
| `fixtures` | 8 格 |
| `beds` | 16 格 |
| 摘要 `容器N[...]` / `可通门窗N` | **远大于以上任何一个**，是指针不是承诺 |

## 6. 7 个 L1 技能速查
| 技能 | 职责 | 已知坑 |
|---|---|---|
| `travel` | 安静步行 | 有僵尸时同样会失控；只有无敌情时才精确 |
| `enter_building` | 挑最近可通门窗进屋 | 依赖过期的"可通门窗 N"摘要 |
| `exit_building` | 下楼出外门 + 查门外 6 格 | **会挑 interior 门，出生屋用不了** |
| `loot_building` | 逐房搜容器 | 有 `waitQuiet` + 回读验证，**可靠**；搜不出武器是常态 |
| `combat_engage` | clear_pocket / peel_retreat | 空手 clear 击杀 +0 |
| `care_self` | 吃喝/灌水/包扎/撕衣 | `fill_water`/`eat_drink` 探测常失败，别把命押在它上面 |
| `rest_night` | 关门拉帘睡床 | 需真在室内 |

## 7. 判据速记
- **东西拿到了吗？** 回读 `inventory.items` / `inventoryWeight` / `equippedWeapon`。不看 `accepted`。
- **能进这栋楼吗？** `barricaded:false` 且（`locked:false` | `climbable:true` | `haveKey:true`）。
- **现在危险吗？** 僵尸 ≤10m → 只做两件事：进屋 或 `peel_retreat`。**禁发 nav_*。**
- **有伤口吗？** `流血>0 且 干净敷料=0` → **最高优先级是找布撕，不是找武器。**
