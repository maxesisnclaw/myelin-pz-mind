# 出发前先看「这栋楼你能不能进」——Gen110 实证：锁门 + 不可翻窗 = 只能隔空摸

## 一、Gen110 D1 的教训（10:52 出发，11:24 到家，零伤零追杀）

按 `east_kitchen_2211_6049_verified_route.md` 记录的路线走到了 **(2210,6048)** 那栋楼，
结果**四扇门窗全部进不去**：
```
window:2211,6049,0:2  open:false locked:true  climbable:false   ← 旧文档说「可翻」，实际不可翻
window:2214,6047,0:2  open:false locked:true  climbable:false   ← 旧文档说「实测走的就是这扇」，实际锁+不可翻
door:2211,6053,0:4    open:false locked:true                    ← unlock 返回 ok，locked 仍然是 true
door:2212,6053,0:3    open:false locked:true
```
**这栋楼的门窗状态会随世代变化，旧的 objectKey 记录不能当成「现在能进」。**

## 二、但「进不去」不等于「拿不到」——隔空摸是最后一招

站在门槛外侧（`净空` 里有 1 格距离即可）：
```
call_syscall transfer_item {itemId:<货架上的东西>, from:"obj:2211,6052,0:2:0", to:"inventory"}
```
Gen110 就是这么**在门外把货架上的木棒（0.4–0.8 / 长 1.3 / 耐久 5/5）拿到手的**。
- 前提：容器坐标离你 ≤ 约 4–5 格（欧氏距离，不查墙）
- 判据：`accepted:true` 之后**必须回读 `inventory.items` 确认东西真的在背包里**

## 三、出发前必须查的三件事（省掉白跑一趟）

```
1. 目标楼的 doors.doors 里，有没有任意一项满足：
      type=window 且 (climbable:true 或 open:true)   ← 能翻
      type=door   且 (open:true 或 locked:false)      ← 能开
2. 目标容器在 containers.containers 里的实际物品（战利品会世代变化，
   旧文档的「螺丝刀/2L瓶/枫糖浆」这次一件都不在）
3. 3.5m 内僵尸 == 0
```
**三条都能当场读到，不需要走到那儿才知道。**

## 四、实测时间账（可以照抄的节奏）

| 项 | Gen110 D1 实测 |
|---|---|
| 出发 | 10:52（屋内 → 室外安静步行） |
| 单程距离 | 出生屋 (2157,6088) → (2210,6048)，约 55–60 格 |
| 到达 | 11:05（**13 分钟**，全程 3.5m 内 0 只） |
| 门外取货 + 确认 | 约 15 分钟（含 unlock 失败、回读核实） |
| 返程 | 11:10 → 11:24（**14 分钟**） |
| **往返总计** | **约 32 分钟**，血 100%、零伤、零 peel |

⚠️ 这与 `east_side_is_not_safe_correction.md` 里「被纠缠 40–80 分钟」的 D2 实测不矛盾 ——
**上午 09:00–11:30 的东侧民宅带是空的，下午才变热闹。上午出门比下午出门安全一个量级。**

## 五、与其它文档的关系
- 路线本身（(2211,6049) 方向）仍然有效，**但每次去都要重新读 doors.doors**。
- 到达后的入口判据见 `container_reach_and_locked_doors.md`。
- 时间段差异见 `east_side_is_not_safe_correction.md`。
