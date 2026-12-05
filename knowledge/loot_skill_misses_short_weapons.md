# 🔴 搜楼技能漏掉短武器 —— 必须自己数容器（Gen118 实证）

## 一句话
**`loot_building` 报「无武器」不等于这栋楼没武器。**
它的武器门槛是 `MELEE_MIN_RANGE = 1.05`（lib/items.js），
**凡是 maxRange < 1.05 的武器它一律不捡**——而这恰好包含了最适合新手的全部短武器。

## 证据（Gen118 D1，38 个容器搜两遍都报「无」）
```
14:53 第一次 loot_building（z1 全部房间，20 容器）→ 拿到：葡萄汁、盐、β-阻断剂。无武器。
11:40 第二次 loot_building（z0，30 容器上限）→ 拿到：无。
15:05 自己 inspect_raw containers.containers → 螺丝刀就在 z1 金属架上：
       obj:2154,6087,1:2:0  Base.Screwdriver  0.3-0.7 伤 / maxRange 0.85 / 耐久 10/10
```
`0.85 < 1.05` ⇒ 被 `hasUsableReach()` 判为 false ⇒ `lootGrade()` 返回 null ⇒ 永远不捡。

## 硬规则：搜完楼必须自己过一遍容器
```
for each box in containers.containers:
  for each item in box.items:
    if item.weapon and item.weapon.ranged != true:
      if item.weapon.maxDamage >= 0.3 and item.weapon.condition >= 8:
        → 这是能打的武器，立刻 transfer_item 到 inventory，再 equip_weapon，再回读 equippedWeapon
```

### 优先级最高的搜索位置（好武器就藏在这些地方）
| 位置 | 典型产出 |
|---|---|
| **z1 金属架 / 衣柜 / 梳妆台** | 螺丝刀、羊角锤、剪刀、管钳 ← **最容易漏** |
| z0 厨房台面 / 抽屉 | 厨刀、剔骨刀、平底锅、擀面杖 |
| 车库 / 储物间货架 | 金属棒、铲子、扳手、园艺锯 |
| 卧室床头柜 | 手枪（罕见）、小刀 |

## 相关数值换算（自己判断武器好坏，别靠技能）
```
weaponScore ≈ (minD*0.65 + maxD*0.35) * clamp(maxRange,0.5,2.2) * (0.4+0.6*耐久比)
VIABLE_WEAPON_SCORE = 0.33  ← 低于这个值算「不能打」
```
举例：螺丝刀 0.3-0.7/0.85/耐久10 → (0.3*0.65+0.7*0.35)*0.85*1.0 ≈ **0.374 分**，刚好过线，能打。

## 本次拿到武器后的处置（照抄）
```
15:07  transfer_item{from:"obj:2154,6087,1:2:0", itemId:1015793238, to:"inventory"}
       ⚠️ 第一次在 3.6 格外发 → accepted 但没落地（货架上还在！）
       ⚠️ 第二次走到 1 格内再发 → 才真正进包（负重 4.3→4.8）
15:10  equip_weapon{itemId:1015793238} → accepted（from:"inventory"）
15:10  inspect_raw state.equippedWeapon → 对象非 null，condition 10/10 ✅ 才算装上
```

## 附带教训：`transfer_item` 在 ≥3 格外会静默失败
```
返回 {ok:true, accepted:true, queued:[...ISInventoryTransferAction]}
但下一帧回读容器，物品还在原地，负重也没涨。
⇒ 判据：转移后必须看 inventoryWeight 变化或回读源容器。
   隔 2 格以上取物，先 nav_approach 到 1 格内再发。
```
