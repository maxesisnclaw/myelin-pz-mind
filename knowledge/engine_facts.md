# 引擎机制与 L1 技能速查（Route A · 第 75 代后校准）

## 0. ★ 核心模型：单动作队列 + 抢占 = 四代全灭的原因

引擎对身体的执行权是**互斥**的，只有一条。任何"新调用"都会夺取身体：

```
[74 代] abort(reflex) combat_stance  reason = a new call took the body
[74 代] abort(call)   nav_goto        reason = guard preempted a sustained call
[75 代] transfer_item 返回 queued → 下一条指令一到 → 搬运消失
        wear_item → {ok:false, error:"item_not_found"}   ← 东西从来没进过包
```

**推论（全部四代的死因都能由此推出）：**
1. 排队型动作（搬运/穿戴/开窗/翻窗/包扎/交互）**必须给完整时间窗**，期间零调用。
2. `accepted:true` / `queued:[...]` 只代表"进了队列"，**不代表会执行完**。
3. 状态必须**回读**确认。`inventoryWeight` 不动 = 没拿到。
4. 抢占的默认行为是 `peel_retreat` → 选"最空扇区" → **在城里永远朝城外**。
   所以"下一条指令"不仅取消前一条，还可能把身体往错的方向推一大步。

## 1. 第 75 代新测定的阈值

| 机制 | 实测 | 结论 |
|---|---|---|
| 单次贴身伤害 | **-7~13% health** | 被碰到约 10 次即死 |
| health 0% | 从 100% 一路掉到 0，**全程 `bleeding:false`** | 掉血纯粹来自接触伤害，不来自伤口 |
| 摘要感知半径 | 远大于原语 4 格（15:34 摘要报 5 件武器，原地 `containers` 返回 **空数组**） | 摘要是指针不是承诺 |
| `containers` 半径 | **4 格**，且只报容器对象 | 必须身体走进 4 格才能拿到 `containerKey` |
| `doors` 半径 | **5 格** | 站远一点就是 `count:0`，不代表没门 |
| `enter_building` 失败信息 | "附近未发现可通门窗（可先靠近建筑外墙再尝试）" | 它的意思就是字面意思：先贴墙 |
| `care_self fill_water` | `灌水(周围3格无可用水槽)`，即便 `fixtures` 报 1.18m 处有水槽 | **技能的水源探测与 fixtures 口径不同，别指望它** |
| `care_self eat_drink` | `饮食(吃=无,喝=无)`，即便背包有已烹饪肉饼 | **同上，直接 `transfer`/交互更可靠** |
| `nav_failed` 的真实效果 | 想走 W 实际北移 32 格；想走 NW 实际东北 48 格；想走 S 实际北移 20 格 | **失败 ≠ 没动，是被甩了** |
| `peel_retreat` 累计 | 6 小时内多轮 peel，把身体从 (2153,6090) 推到 (2378,5984)，**离家 250 格** | 连续 peel = 被逐出城 |
| `door_toggle open` 已开着的门 | `{ok:true, accepted:false, note:"already in the requested state"}` | accepted:false 是常态，看 open 字段 |
| `door_toggle unlock` 无钥匙 | `{ok:true, accepted:true, queued:[ISLockDoor]}` 但游戏内不开 | **假成功，必须回读 `locked`** |
| `open:true` 且 `locked:true` 的怪门 | `open` 回 "already in the requested state"，`unlock` 返回 accepted 但回读 doors 已空 | 这种门别碰，浪费时间 |

## 2. 已验证可用的建筑入口（实测清单）

| 坐标 | objectKey / 容器 | 状态 | 备注 |
|---|---|---|---|
| **(2336,5963)** | `door:2336,5963,0:3` | **`open:true, locked:false, exterior:true`** | building 94 / `6473963119050753`；第 75 代成功 open 过 |
| **(2262,6015~6018)** | `door:2262,60xx,0:1` ×4 | **全部 `open:true, locked:false`** | building 61 / `6473958824083496`；`insideSquare`=(2261,6015~6018) |
| (2153,6090) 四周 | 出生屋，有钥匙 | 6 个可通门窗 | 唯一能睡能锁的家 |
| (2101,6025) 柜台 | `obj:2097,6023,0:2:0` | 含**平底煎锅** | 见攻略第 3 节 |

## 3. 7 个 L1 技能速查（含实测坑）
| 技能 | 职责 | 已知坑 |
|---|---|---|
| `travel` | 安静步行赶路 | 每腿起点最近站立 ≤3.0m 直接返回 |
| `enter_building` | 挑最近可通门/可翻窗进屋并关门 | **依赖摘要"可通门窗 N"，常是过期信息 → 走到就失败。先贴墙（≤3格）再查 `doors` 拿 objectKey 手动开门更可靠** |
| `exit_building` | 下楼到外门，查门外 6 格僵尸数再出门 | 有效，第 75 代成功用它在 0 僵尸状态下出门 |
| `loot_building` | 逐房搜容器 | 近怪 <4.5m 停手；**26 容器连搜两代都没出武器，正常** |
| `combat_engage` | `clear_pocket` / `peel_retreat` | 空手 clear 击杀 +0，别用 |
| `care_self` | 吃喝/灌水/包扎/撕衣 | **fill_water 与 eat_drink 探测常失败，别把命押在它上面**；近怪 ≤2.5m 中止 |
| `rest_night` | 关门拉帘走卧室睡床 | 需要真在室内 |

## 4. 判据速记
- **能进这栋楼吗？** `barricaded:false` 且（门 `locked:false` | 窗 `climbable:true` | 门 `haveKey:true`）。三者皆无 → 放弃或砸窗。
- **东西拿到了吗？** 回读 `inventory.items` / `inventoryWeight` / `equippedWeapon`。不看 `accepted`。
- **现在危险吗？** 3.5m 内站立 ≥1 或最近 <5m → 只做两件事：移动或进屋。**禁止查状态、禁止探菜单、禁止搬运。**
- **该不该停？** 摘要 `容器N[weapon/food...]` 或 `可通门窗>=1` → 方向对，但**距离要自己数，且必须走进原语半径**。
