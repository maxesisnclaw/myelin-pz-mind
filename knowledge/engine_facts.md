# 引擎与软仓架构约束（已从源码实测核实）

## 1. 信任 60Hz Cerebellum，绝不在 4Hz 反射里手写微操走位
- `combat_stance { stance: "peel_retreat" }` 是 60Hz 原生脱离状态机：自动扫 24 个撤离角、避死胡同、贴脸自动推开、室内自动找出口并顺手关门。
- `combat_stance { stance: "clear_pocket" }` 是 60Hz 原生风筝与踩头收割机。
- `reflex/guard.js` 只做最薄的硬兜底（UI 弹窗/暂停、睡眠保护、紧急流血、2.2m 内或被围时交权给 Cerebellum），**保持在 150 行以内**。

## 2. 已实测的 Bridge 机制真相
- **背包**：不改变 `state.maxWeight`，而是给塞进 `inv:<bagId>` 的物品按 `weightReduction`（通常 60–80%）减重。
- **敷料**：Bridge `bandage` 只认 `item.medical.canBandage === true && !/Dirty/i.test(fullType)`。抹布（`DishCloth`）和脏布条都会被拒收。
- **食物**：只吃 `food.hungerChange < 0` 且非腐烂/焦黑/生肉危险的食物。
- **地标与物资**：地标坐标和房间容器类型跨世代固定，但每世容器里的具体物品随机刷新。废车场默认 0 容器（桥不扫车厢），空手勿去。
- **lib 命名空间**：沙盒同时暴露扁平 `lib.fn` 与命名空间 `lib.<module>.fn`。

## 3. 演进纪律（避免软仓退化）
- 遇到 bug **先读并修现有 8 个核心技能和 6 个 lib**，不要动不动新建重复技能；若某技能或库被取代，立刻用 `delete_module` 删掉。
- `knowledge/*.md` 保持精炼，直接覆写更新，不要把逐帧日志往里无限追加。
