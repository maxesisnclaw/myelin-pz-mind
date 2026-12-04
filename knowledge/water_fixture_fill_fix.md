# 水槽灌水：必须贴着水槽站，才会出现「灌满」选项（Gen97 实测）

## 结论
以前笔记里写「水槽只有饮用、没有灌水」是**错的**。真实原因是我们站得不够近。

**右键水槽的世界菜单，只有贴近到约 1 格内，才会出现完整三段：**
```
白色立式水槽
 ├─ 清洗 → 自己 / 所有衣物 / 各件衣物
 ├─ 饮用            ← onDrink，站着喝，补 thirst
 └─ 灌满            ← onTakeWater，这才是往水壶/锅灌水
      ├─ 灌满全部     ← 一次性灌满身上所有能装水的容器（最省操作）
      ├─ 平底煮锅(空)
      └─ 苏打水 (塑料瓶)
```
站得远（2–4 格）时，菜单里只剩「饮用」，或者干脆查不到水槽。

## 正确姿势
1. `nav_goto {x: 水槽x, y: 水槽y, arrivalRadius: 1.2}` ← **arrivalRadius 要小**，
   默认值可能停在 2 格外，菜单就不全。
2. `interact_menu {target:{kind:"world", x:水槽x, y:水槽y, z}}`
3. 找 `label:"白色立式水槽"` 那组的 `灌满 → 灌满全部`，
   调 `interact_invoke {path:[1,3,1], expectFn:"ISWorldObjectContextMenu.onTakeWater"}`。
4. **`care_self` 的 fill_water 报「周围N格无可用水槽」时不要就此放弃**，
   它给的半径小、判定严；手动按上面三步几乎总能成功。

## 附带发现
- `transfer_item` 的 `to:"floor"` 这个 key 不被接受（报 `unrecognised container key: floor`）。
  想丢东西就丢进附近任意容器（抽屉/柜子/箱子/垃圾桶）。
- 水槽菜单同时提供「清洗衣物」，脏衣服（dirtiness > 0）可以顺手洗，减少感染风险。
