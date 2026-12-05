# 水：怎么灌、怎么喝、为什么别急着喝（Gen108 实测）

## 一、灌水菜单藏在第三层，`maxDepth:2` 看不到
```
interact_menu{target:{kind:"world", x:2159, y:6088, z:0}, maxDepth:2}
  → [1,2] "灌满"  available:true  truncated:true   ← 只显示组名，没有具体子项

interact_menu{... maxDepth:3}
  → [1,2,1] "瓶子(空)"  fn:"ISWorldObjectContextMenu.onTakeWater"  ← 真正的可执行项
```
**⇒ 看到「灌满」是个 group 就加 `maxDepth` 再查一次，不要盲调 `[1,2]`。**

调用：
```
interact_invoke{ target:{kind:"world",x:2159,y:6088,z:0}, path:[1,2,1],
                 expectFn:"ISWorldObjectContextMenu.onTakeWater", digest:"..." }
→ { ok:true, accepted:true, queue:["ISPathFindAction","ISTakeWaterAction"] }
```
（会先 `ISPathFindAction` 走到水槽边，所以即使离 2–3 格也能灌。）

## 二、🔴 水槽灌出来的是「生水」，不是饮用水
灌满 2L 瓶后立刻回读：
```json
{"fullType":"Base.IndustrialDye","name":"水 (瓶子)","weight":0.1,
 "fluid":{"amount":2,"capacity":2,"primary":"Water",
          "waterSource":true,      ← 来自水槽
          "cleanWater":false,      ← ⚠️ 不是干净的
          "tainted":false,"poisonous":false}}
```
**判据就看三个字段：`waterSource` / `cleanWater` / `tainted`。**
- `cleanWater:false` + `waterSource:true` → **生水，直接喝有染病/生病风险**
- `cleanWater:true` → 可以直接喝
- `tainted:true` 或 `poisonous:true` → 绝对不喝

**⇒ 水槽灌满只是「拿到了水」，不等于「能安全喝」。** 想安全喝要么烧开（需要锅 + 热源），
要么找已经装好的瓶装水/汽水（`Base.WaterBottleFull`、`Base.Soda` 之类，`cleanWater:true`）。

## 三、直接喝水槽（不解渴到容器里）是另一回事
```
interact_menu{world: 水槽, maxDepth:2} → [1,1] "饮用"  fn:"ISWorldObjectContextMenu.onDrink"
```
Gen108 实测：连喝两次后 `thirst` 从 3–5% 降到 0–1%。**直接饮用的风险建模和瓶装水不同，
但这是「当场解渴」最快的方式，渴了就用这个。**

## 四、本镇已知水源（Gen108 在据点内实测「有水」）
| 位置 | 名称 |
|---|---|
| (2157,6088) | 白色立式水槽 |
| (2159,6088) | 镀铬水槽 |
| (2157,6086) | 精致马桶 |
（都在出生屋 6473958824083492 内，1–3 格可达。）

## 五、停水是会发生的
随天数推移城镇会停水停电（世界机制）。**`fixtures.state` 会从「有水」变成别的值** ——
每天开工看一眼 `fixtures`，一旦全变「没水」，就要靠提前囤的瓶装水活。
（据点这三处现在还都是「有水」，D1 无虞。）

## 六、给下一代的顺序
```
渴了 → 就近水槽 `onDrink` 直喝（最快、零风险）
要带水出门 → 「灌满」到容器（记得 maxDepth:3）→ 回读确认 amount 和 cleanWater
要过夜/长期 → 优先找 cleanWater:true 的瓶装水；生水留到有锅能烧的时候
```
