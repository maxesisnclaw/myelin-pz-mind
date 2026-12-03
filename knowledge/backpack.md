# 背包机制：现场实测定论 —— 容量 + 重量折扣，**不是**负重上限

> 本文是**现场实测**，不是推测。凡是和本文冲突的旧注释、旧浮字，一律以本文为准。

## 实测序列（同一角色、同一趟，一次做完）

| 步骤 | 动作 | 回读结果 |
| --- | --- | --- |
| 0 | 穿之前 | `state.maxWeight` = **12**，`state.inventoryWeight` = 12.27 |
| 1 | `wear_item { itemId: 167710070 }`（书包） | `state.backBag`：`capacity 15 / effectiveCapacity 15 / weightReduction 70` |
| 2 | 穿之后 | `state.maxWeight` **还是 12**，一个字都没变 |
| 3 | `transfer_item { from:"inventory", to:"inv:167710070" }` ×5 | 2 本书 + 衬衫 + 鸡块 + 罐头 + 黄油刀 进了背包容器 |
| 4 | 塞完回读 | `state.inventoryWeight` 12.27 → **9.61**（轻了 2.66） |

## 结论（三条，别再推翻）

1. **背包不改 `state.maxWeight`。** 穿上书包前后都是 12，没有「12 → 15」这回事。
   任何写着「背包把负重上限抬起来了」的注释 / 浮字 / 报告都是错的。
2. **背包给的是两样东西**：
   - `bag.capacity` = 能塞进去的额度（书包 15）；
   - `bag.weightReduction` = 重量折扣（70 表示装进去的货**只按 30% 计重**）。
3. **唯一生效方式是「把货塞进背包容器」。** 容器 key 形如 `inv:<背包 itemId>`；
   快照里已经直接给出这个串（`bag.key`，例如钥匙圈的 `inv:358824759`）。
   塞进去的重量打 `weightReduction` 的折 → `inventoryWeight` 掉下来 → 同样的软/硬负重线能装下更多东西。

## 操作要点

- **穿**：`wear_item { itemId }`，回读 `inventory.items[].equipped === true` 或 `state.backBag` 验收。
- **塞**：`transfer_item { itemId, from: "inventory", to: "inv:<背包itemId>" }`。
  `to` 必须是容器 key，**不能**写 `"inventory"`（那是往外拿的方向）。
- **拿**：`from: "inv:<背包itemId>"`，`to: "inventory"`。
- **异步**：`transfer_item` 回 `ok` 只代表「意图被接受」，要等 1~2 帧才落地。
  立刻紧接着发 `wear_item` / 下一笔搬运会撞 **`item_not_found`**。
  判落地的唯一硬标准：那件的 `container` 从 `"inventory"` 变成 `"inv:<id>"`。
- **`inventory.items` 是扁平的**：塞进包的东西**仍然在这个数组里**，只是 `container` 不同
  （现场钥匙就在 `inv:358824759` 里，照样占一行）。所以「在身上」≠「`container === "inventory"`」。
- **优先塞什么**：最重的非装备品 —— 书 / 纸张、罐头、备用衣物、锅碗、多余工具。
  省下的公斤数 = 单件重量 × `weightReduction`%。
- **绝不塞**：
  - 手里握着的武器（`state.equippedWeapon` 对应那件）—— 手要留着打人；
  - 身上穿着的（`equipped === true`）、收藏的（`favorite`）；
  - 包自己；
  - 钥匙圈 / 钥匙 / 身份证 —— 门口的门窗判据要能读到它们；
  - 救命的东西（绷带、装着能喝的水的瓶子）：要用的时候还得再掏一次。

## 易错点（都是真踩过的坑）

- **别把背包当「抬上限」的装备去规划预算**：穿上包之后 `maxWeight × ratio` 的软预算一分都不会变大。
  真正的收益是「同样的行李更轻」，于是同一条软线能装更多件。
- **别把 `capacity` 当公斤上限**：15 是「能塞多少额度」，不是新的 `maxWeight`。
- **钥匙圈 / 钱包 `capacity` 1~2、`weightReduction` 85** 看着最香，但**背不上**（`not_equippable`）。
  「什么算背包」的唯一判据是 `lib.loot.isBackpack`（容量 ≥ 5、有 back/shoulder 挂点）。
- **塞之前和塞之后都要回读**：别拿「桥说 ok」当战绩，也别拿估算的重量差当战报。

## 生效位置

- 判据与容器 key：`lib/loot.js` 的 `isBackpack` / `bagInfoOf` / `bagKeyOf`。
- 穿 + 主动塞货 + 回读报数：`skills/scavenge_run.js` 的 `swapBagIfBetter` / `stowInto`。
