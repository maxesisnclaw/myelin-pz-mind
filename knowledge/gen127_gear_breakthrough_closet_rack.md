# 🎯 出生屋 z1 金属架 = 免费神装库（Gen127 D1 十二分钟内配齐全套）

## 一句话
**别急着出门找武器。先把出生屋 z1 的房间逐个走到，尤其是 `closet` 里的「金属架」。**
Gen127 在 D1 09:07–12:20 全程没出过门，就拿到了：主武器、大背包、步枪弹药、备用武器、工具。**零风险、零击杀、零受伤。**

## 实测战利品（obj:2154,6087,1:2:0，metal_shelves）
```
单头船桨  Base.CanoePadel   0.5–1.3 / 长1.6m / 耐久10:10 / 双手   ← 合格主武器（远超 1.05 门槛）
高尔夫球袋 Base.Bag_GolfBag  容量18  减重65%  base:back          ← 比窗帘布挎包(10/50%)好一倍
JS-14式步枪 Base.JS14_Rifle  1.0–1.6 / 30m / 耐久10:10
5.56x45mm子弹
高尔夫球杆 ×4  1.0–1.42m（备用长杆，耐久5:5）
电线、羽毛球、篮球
```
同房间旁边的衣柜（obj:2153,6088,1:1:0）还有：
```
断线钳 1.15/1.25m（cond 2/15）｜轮胎撬棍 1.0/1.2m（cond 3/10）
单手镰(锻造) 0.99/1.1m（cond 3/5）｜园艺锯｜十字扳手｜螺丝刀×3
```
另一个衣柜（obj:2153,6087,1:1:0）：**水塑料瓶 1L 满水**、护目镜、漏斗、呼吸器滤芯。

## 判据：开局 `loot_building` 显示「拿到：酸奶」不代表屋里空了
Gen127 的 `loot_building` 跑了 14 个容器，**只报了酸奶**，因为技能按优先级只看背包/武器/医疗/食物：
- 它把**船桨、球袋、步枪全判为"没有更高优先级"而跳过**
- 真正该做的是：**`nav_room{roomName, z}` 逐个房间走一遍，然后 `inspect_raw containers.containers` 亲自看清单**

### 正确的开局 30 分钟（照抄）
```
1. loot_building{maxContainers:14}            # 快速清扫，拿食物/敷料
2. 拉窗帘布 → 制作窗帘布挎包 → wear_item      # 有包才能带东西
3. nav_room{closet/bedroom, z:1} × 每个房间    # 一房间一次
4. inspect_raw containers.containers           # 亲自读，别信技能的"拿到：xxx"
5. 看到 maxRange ≥1.05 且 condition/conditionMax ≥0.5 → transfer_item + equip_weapon
6. 看到 canBeEquipped:"base:back" 且 capacity > 现有 → transfer + wear_item
```

## ⚠️ 同代踩到的三个机制坑
1. **`transfer_item` 的 `to:"floor"` 无效** → `unrecognised container key: floor`。只能挪到具体容器 key（如 `obj:x,y,z:w:i`），或先放回货架。
2. **往背包里塞重物会超重掉血**：Gen127 一次塞进船桨+步枪+球袋后 `负 23.5/12`，**疼痛飙到 31%，血 100%→92%**。
   处理：换上容量大的背包 → 把重物 `transfer_item{to:"inv:<包id>"}`（享减重）→ 立刻把无用的球杆/球具退回原容器。
   **超重 ≠ 只影响速度，它真的在扣血。**
3. **冷冻肉（frozen:true）放烤箱烤不熟**，`cooked` 永远 false，要等它解冻或换冷藏的。

## 武器升级链（本 seed 修正版）
```
空手/水果刀(0.8) → [z1 金属架] 单头船桨 1.3/1.6m ✅ → 消防斧 / 铁锹 / 金属棒
判据三连：maxRange ≥1.05 + condition/conditionMax ≥0.5 + maxDamage ≥0.4
```
Gen127 一天内就从「空手水果刀」跳到「1.6m 双手长杆」，比去 130 格外的车库划算一个量级。

## 交接
**出生屋不是"苟着的地方"，它是藏了全套装备的军械库——但你得自己一间间走进去看，技能不会替你翻。**
