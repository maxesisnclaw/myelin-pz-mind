# 抹布不等于绷带（第 55 代实测反证）

> 一句话：**名字里带「布」的东西，不等于 `bandage` 原语会用的东西。**
> 判断「手上到底有没有能用的敷料」必须分两档，混在一起就会在流血时骗自己。

## 一、铁证（第 55 代，逐字记录）

现场背包里有两块 `Base.DishCloth`（抹布，`drainable.usesLeft` 分别是 `0.3` 和 `0.7`），
遥测每一帧都写着「有敷料 2 件」。同一时刻调用：

```
call_syscall bandage{emergency:true}
→ {"ok":true,"data":{"ok":true,"queued":[],"untreatedForLackOfBandages":["Torso_Upper"],"emergency":true}}
```

`queued` 是空的、报的是 `untreatedForLackOfBandages` —— 也就是说**引擎的 `bandage` 原语
根本没有用那两块抹布，一帧都没有包上**。之后 7 处流血一路流到死。

同一件事在第 9 代已经预演过一次：同一件 `Base.DishCloth` 被判成「撕不出布」，
现在反过来被判成「现成的敷料」—— 两次都是同一个错误：**拿名字猜引擎会不会用**。

## 二、结论一：敷料必须分「绷带类」与「布候选」两档

### 引擎承认的绷带类（`bandage` 原语会真的用掉它）

- `item.medical && item.medical.canBandage === true` —— 引擎自己写下的权威字段，最优先；
- 名字 / 全名命中绷带档：`bandage`、`ripped_sheets`（`Base.RippedSheets`）、`sterilized`、
  `gauze`、绷带、创可贴、纱布、布条。

### 名字像布、但 `bandage` 原语不接受（**只算布候选**）

- `Base.DishCloth`（抹布）、`Base.DishTowel`（擦碗布）、`Base.HandTowel` / `Base.WashCloth`（毛巾、洗碗布）；
- `Base.Rag` / 破布 / 碎布（引擎是否接受**未验证**，一律按未接受处理，见第五节）；
- 误列入就会重演第 55 代：`carriedDressingCount = 2` → 双保险都被关掉 → 流血至死。

### 可执行判据清单（顺序照抄，别自己重排）

对背包里每一件东西，按下面顺序判，第一条命中即停：

1. **穿在身上 / 贴图**：`equipped === true`，或 `clothing.bodyLocation` 含 `bandage`
   （`Base.Bandage_LeftHand` 这类缠在手上的贴图）→ **不是敷料，也不是布**；
2. **用光了**：`drainable.usesLeft` 是数字且 `<= 0` → 不算（空抹布包不住伤口）；
   `usesLeft` 缺失 / 不是数字 → 按「没用过」处理（缺数据不许把救命的东西判没）；
3. **引擎权威**：`item.medical.canBandage === true` → **绷带类**；
4. **名字看起来像布**：全名 / 名字命中抹布、擦碗布、洗碗布、毛巾、浴巾、`rag`、破布、碎布
   → **布候选**（`clothCandidateCount`），**不进** `carriedDressingCount`；
5. **名字命中绷带档**（bandage / ripped_sheets / sterilized / gauze / 绷带 / 创可贴 / 纱布 / 布条）
   → **绷带类**；
6. **名字带 `dirty` / 脏**：单独算「脏绷带」，不当作「能直接用的干净敷料」
   （脏绷带包上去要冒感染风险，别把它算成止血的把握）。

报告口径由此变成两个数字，**永远不许合成一个**：

- `carriedDressingCount` —— 只数第 3、5 条认下来的绷带类（干净、能用）；
- `clothCandidateCount` —— 单独报抹布 / 毛巾 / 破布这一档；
- 另外单独报「脏绷带几件」。

一句话模板：**「手里有 N 件真绷带」** 或 **「手里没有真绷带，只有 M 块抹布类布料，得先撕」**。
绝不许在没有真绷带的时候说「有敷料」。

## 三、结论二：因为 `bandage` 原语不可靠，正确止血路线是「先撕再包」

**操作顺序（不要跳步，每一步都要回读验收）**

1. `bandage {emergency:true}` 先试一次 —— 有真绷带就当场解决，不折腾衣服；
2. 回执里 `queued` 为空、`untreatedForLackOfBandages` 非空 → 说明**手上没有引擎认的敷料**，
   进第 3 步（**别重试同一发**，重试一百次结果一样）；
3. 找可撕的布：窗帘（`Base.Sheet` / 拆窗帘）、床单、毯子、T 恤、长裤、抹布类布料；
4. 撕成 `Base.RippedSheets` —— 走「撕开衣服」菜单：
   - 只读探针扫 `[1..8]`，比对回执里的真实 `fn`；
   - **只有 `fn === "ISInventoryPaneContextMenu.OnNewCraft"` 才正式点它**；
   - 穿在身上的先用探针找 `onUnEquip` 脱下来，**再重新探一次菜单**找撕开项（见第七节）；
5. **回读 `inventory.items`**：`RippedSheets`（或布条类）件数真的变多、或那件布整体消失，才算撕下来了。
   桥回 `ok` 只是「意图被接了」，不等于撕成功；
6. 再 `bandage {emergency:true}`，然后**回读 `state.injuries` 里该部位 `bandaged === true`** 才算包上。

**如实说话**：如果 bag（背包快照）里只有抹布、没有任何 `Bandage` / `RippedSheets`，
就要说「手里没有真绷带，只有抹布，得先撕成布条」—— 不许因为名字像布就以为有。

对应代码：`skills/make_bandage.js`、`skills/stop_bleeding.js` 走的就是这条「撕衣服菜单 → 回读布条变多 → 再包」的链。

## 四、这个改动会不会让 `reflex/guard.js` 的 `bleeding_safe_to_treat` 误判

结论：**不会新增误判，只会消掉一个已经杀死过一次人的误判。**

- 旧行为（错）：抹布算敷料 → `hasCleanDressing` 为真 → guard 每帧直接下
  `bandage{emergency:true}` → 引擎回 `untreatedForLackOfBandages` → 一帧都没包上，
  同时把「去找布」的整条路关上 → 第 55 代 7 处流血致死。
- 新行为（对）：`hasCleanDressing` 先问 `lib.carriedDressingCount`（扁平命名空间，
  **不是** `lib.dressing.xxx`），只有真绷带才算真 → guard 下 `bandage` 的那一发
  才会真的落地；只有抹布时不进这个分支，交给上层技能（`make_bandage` / `stop_bleeding`）
  去撕布。guard 的定位本来就是「瞬时兜底」，它只做「有真绷带就包上」这一步，
  不该承担「把抹布变成绷带」的活。
- 反向风险（必须同时记住）：**只有抹布时 guard 不再自动包扎**，所以上层必须有人接手撕布。
  如果当时没有技能在跑，这一帧 guard 会返回 `action: null`（什么都不做），
  不会反复下发注定失败的 `bandage` —— 这正是我们要的：宁可安静，也不许刷假动作。
- 口径唯一：guard 里那段本地兜底正则**已把 `DishCloth` / `DishTowel` / `Rag` 去掉**，
  只留 `Bandage|RippedSheets|Sterilized`（并排除 `Dirty`）。两处口径不许再分岔。

## 五、还没验证的事（下一世代现场验证，别当成结论）

1. ~~**抹布能不能被撕开**~~ → **第 56 代部分回答**：抹布类里的**毛巾 `Base.BathTowel` 明确撕不动**
   （菜单里根本没有「撕开衣服」，见第六节）。`Base.DishCloth` 本身仍**未实测**，
   按「名字像布、但要先探菜单」处理，不凭名字断定；
2. **`Base.Rag` 是否被引擎接受**：未验证，现在按「布候选」处理（保守）；
3. **脏绷带 `Base.BandageDirty`** 引擎是否照收：未验证，现在不计入「干净敷料」；
4. ~~`medical.canBandage` 在 `RippedSheets` 上是否真的为 `true`~~ → **第 57 代仍未直接读到这个字段**，
   但已实测拿到布条的 device 侧读数：每条 `weight 0.1`、**`bandagePower 2`**。
   `skills/stock_dressings.js` 的验收因此改成「`fullType === "Base.RippedSheets"` 的新增件数」，
   **不再依赖 `medical.canBandage`**，两条判据并列兜底；
5. **`lib/loot.js` 的 `isFabric` 仍把 `towel` 当布料档**（所以翻箱时毛巾会被列成「布料」搬回来，
   然后撕不开）。第 56 代只按任务要求收窄了 `isTearableCloth`，这一处**尚未收紧**，
   下一世代应该一并处理（否则「拿到手却撕不开」还会复现一次）；
6. **毛巾到底能不能当敷料**：`Base.BathTowel` 没有 `medical` 字段（快照里只有 `drainable.usesLeft`），
   按第 55 代口径它**不是**敷料，也未实测过 `bandage` 会不会用它 —— 别拿它当绷带；
7. **袜子到底能不能撕**：第 57 代现场看到 `Base.Socks_Ankle` / `Base.Socks_Long` 身上穿着且
   `bodyLocation: "base:socks"`，但**都没有 `rippableWorn` 字段**。按「没引擎标记就不脱」的口径，
   袜子不会被拿去撕 —— 但「袜子本来就不能撕」还是「只是这个快照没写」仍未分清。
   下一次背包里有袜子时，用只读探针探一遍它的菜单就能定案。

验证方式永远是同一条：**下一发 `bandage` 的 `queued` / `untreatedForLackOfBandages` 回执 +
回读 `state.injuries.bandaged`**。回执是不会撒谎的。

---

## 六、第 56 代实测一：**毛巾 `Base.BathTowel` 撕不动**

现场（本代当场，只读菜单探针，无副作用）：

```
itemId 1724449620
fullType Base.BathTowel   name 毛巾   category Item   weight 0.3
drainable { usesLeft: 1 }   equipped false
```

`path[1..4]` 回显：

| path | fn | 标签 |
| --- | --- | --- |
| 1 | `OnPrimaryWeapon` | 装备右手 |
| 2 | `OnSecondWeapon` | 装备左手 |
| 3 | `onDropItems` | 扔掉 |
| 4 | `onPlaceItemOnGround` | 放置物品 |

`path[5]` 及之后一律回 `no option at path` —— **没有更多项，菜单里根本没有「撕开衣服」**。

### 这条事实带来的连锁后果（本次修的就是它）

`lib/dressing.js` 的 `CLOTH_ALLOW_TYPE` / `TEARABLE_TYPE_HINT` 里含 `towel`，
于是 `isTearableCloth(毛巾) === true`，毛巾被算成「可撕的布源」：

- `skills/stock_dressings.js` 会为它白跑一趟（探 [1..8] 全空、记账「这件不能撕」）；
- 收尾还在说「8 格内没有放着绷带 / 布条 / 抹布 / 窗帘布的容器」，
  而**毛巾就在身上，却从来没被当成过布源**，两边说法互相打脸。

### 修法（已落地）

- `towel` / `毛巾` / `浴巾` 从 `TEARABLE_TYPE_HINT` / `TEARABLE_NAME_HINT` 里移出，
  并在 `isTearableCloth` 里加一道 `TOWEL_NOT_TEARABLE` 硬挡；
- 毛巾**仍保留**在布候选 / 名字识别里（`isClothCandidate` / `clothLikeItem`）——
  它确实是布，只是这块布撕不动；
- 唯一能翻案的是引擎自己的字段：`rippable` / `rippableWorn` 写着 `RipClothing` / `RipSheets`
  时，照样算可撕（`engineRippable` 在毛巾判据之前）。

> 教训一句话：**「名字像布」只能决定「要不要去探一下菜单」，
> 不能决定「菜单里一定有撕开衣服」。**

---

## 七、第 56 / 57 代实测二：**穿在身上的衣服，撕的入口不出现，必须先脱**

长袖 T 恤 `itemId 114459988`，`equipped: true` 时 `path[1..8]`：

| path | fn | 标签 |
| --- | --- | --- |
| 1 | `OpenHandcraftWindow` | 制作 |
| 2 | `onInspectClothing` | 检查 |
| 3 | `onUnEquip` | 解除装备 |
| 4 | `onDropItems` | 扔掉 |
| 5 | `onPlaceItemOnGround` | 放置物品 |
| 6 | `onPutItems` | 放入容器 |
| 7 | — | 子菜单头（不可执行） |
| 8 | — | `no option at path` |

→ **没有「撕开衣服」**。此时 item 上的字段是 `rippableWorn: "RipClothing"`。

执行 `ISInventoryPaneContextMenu.onUnEquip`（当时的 path `[3]`）之后，**同一件 item** 的字段
从 `rippableWorn: "RipClothing"` 变成 `rippable: "RipClothing"`，菜单整个重排：

| path | fn | 标签 |
| --- | --- | --- |
| 1 | `onWearItems` | 穿上 |
| 2 | `OnNewCraft` | 撕开衣服 |
| 3 | `OpenHandcraftWindow` | 制作 |
| 4 | `onInspectClothing` | 检查 |

并对 `[2] ISInventoryPaneContextMenu.OnNewCraft` 下发撕布**成功**：
背包多出 **4 条 `Base.RippedSheets`**，每条 `weight 0.1`、`bandagePower 2`
（即 1 件长袖 T 恤 = 4 条布条）。

### 两个「索引会骗人」的坑（都是这一代实测踩出来的）

1. **绝不复用脱之前的 path 数组**：脱完菜单从 8 项变 4 项。
   脱之前 `[3]` 是 `onUnEquip`，脱完 `[3]` 已经变成 `OpenHandcraftWindow` ——
   复用旧索引会点成「制作」，而回执照样是 `ok:true`，看起来像成功；
2. **系统项会插在前面**：同一份菜单里既见过 `OnNewCraft` 在 `[2]`，也见过在 `[4]`，
   `onUnEquip` 既在 `[3]` 也可能更后。永远现探现点，**绝不缓存索引**。

### 技能侧对应实现：`skills/stock_dressings.js` 的 `tearWorn`（默认 `false`）

旧行为是「穿在身上的一律跳过，只记一句『得先脱才能撕』」。
在**安全窗口**里这是错的：没伤、僵尸 25 米外的时候，一件 T 恤换 4 条布条是划算买卖。
所以有可选参数 `tearWorn`：

- `false`（默认）：行为与旧版逐字一致，不碰身上的衣物（向后兼容）；
- `true`：按上面那条被验证过的顺序「探 `onUnEquip` → 脱 → **重新探菜单** → 找 `OnNewCraft` → 撕
  → 回读背包数 `Base.RippedSheets` 新增件数」，并且：
  - **优先脱最不值钱的那件**：长袜 / 短袜 → 短裤 → 长袖 T 恤 / 衬衫 → 长裤 / 裙子 → 内裤 / 文胸；
    同档里先撕更破的那件（`clothing.condition` 更低）；
  - **有护甲的一件都不脱**（`clothing.armor > 0`，或名字带 kevlar / armor / 护甲 / 防弹）；
  - 鞋 / 靴 / 帽 / 头盔 / 手套 / 皮带 / 口罩 / 眼镜 / 雨衣 / 皮衣 / 夹克一律不脱；
  - **只碰引擎标了 `rippableWorn` 的**：没标的连脱都别脱（脱了也白折腾）。
    第 57 代现场印证：`Base.Socks_Ankle`（短袜）虽然排在最前，身上却没有 `rippableWorn`，
    于是被这条挡住；真正可脱的是 T 恤 与 紧身裤，先脱 T 恤 —— 正合规格；
  - **僵尸 6 米以内一律不动手**：`params.tearWornRange` 默认 `6`，
    而且**下限就钉在 6，只能调更保守**。脱之前查一次，点「撕开衣服」之前再查一次；
  - **撕失败的那件要用菜单里的 `onWearItems` 原样穿回去**（探不到再退回 `wear_item` 原语兜底），
    绝不为了一条布让人裸着；收尾必须如实说「已经穿回去」还是「没能穿回去，身上少一件防护」；
  - 收尾按规格原话报 **「脱了 N 件、撕出 M 条布条」**：
    N = 真的脱离了身的件数，M = 回读到的 `Base.RippedSheets` 新增条数。

> 注（第 56 代曾有过的错误口径）：那一代把脱衣安全线写成 **12 米**，
> 比规格要求的 6 米更严 —— 更严不致命，但会让「僵尸 8 米、明明可以撕」时白等一整天。
> 第 57 代已改回 6 米，并把下限锁死，避免下一位为了「保守」把它调成 20 米然后永远不动手。

---

## 八、可复用操作要点：**用「永不匹配的 expectFn」只读扫菜单，409 是回显不是失败**

```
interact_invoke { target: {kind:"item", itemId: 123}, path: [i], expectFn: "PROBE_NEVER_MATCH" }
```

桥在执行前校验「预期函数名」，不匹配就**拒绝执行并回显该项真实的 `fn` / `label`**。
所以这条路**只读、无副作用**，是观察菜单的唯一安全手段。

**读法（四条，缺一条就会误判）：**

1. 回执里的 `data.fn` / `data.label` 就是该 path 上**真实的入口名**；
2. `no option at path` = 这一层**没有更多项**了，扫描到此为止（不是「菜单坏了」）；
3. `submenu header` = 这一项是**子菜单标题**，本身不可执行，要往下钻（`path.concat([j])`）；
4. 只有 `fn` **完全等于**目标函数名（`ISInventoryPaneContextMenu.OnNewCraft`、`…onUnEquip`、
   `…onWearItems`）才正式点它；别的 fn 一律跳过，绝不去猜索引。

**最重要的一句：`409 option_changed` 不是失败，是回显 —— 它就是这次只读扫描的返回值。**
看到 409 不要去重试、不要换 expectFn、更不要以为桥坏了；把它当一次成功的「读」。

配套常识：

- 菜单索引**从 1 起算，0 号恒为空**；
- 系统项会插在前面，索引**每次都漂**（同一条菜单里既见过 `[2] OnNewCraft` 也见过 `[4] OnNewCraft`，
  `onUnEquip` 既在 `[3]` 也可能更后），所以**永远现探现点，绝不缓存索引**；
- 形态也会变：**同一件东西「穿着」和「脱下来」是两棵不同的菜单树**（第七节）。

反面教材：第 7 代就是「猜索引」把牛奶点成了「装备」。

---

## 九、第 57 代：这条链的落地检查清单（照抄，别重排）

撕一件穿在身上的衣服，只有下面每一步都拿到**可验证的字段变化**才算成功：

```
① 只读扫 [1..8] 找 fn === …onUnEquip          → 拿到真实 index（不复用、不缓存）
② 点它，回读 item.equipped === false            → 没变就是没脱成，停手
③ **重新扫 [1..8]** 找 fn === …OnNewCraft       → 旧索引一律作废（8 项已变 4 项）
④ 动手前再查一次最近僵尸 ≥ 6 米                  → 进线就放弃并穿回去
⑤ 点它，回读 inventory.items 里 fullType === "Base.RippedSheets" 的新增件数
⑥ 撕失败 → 探 …onWearItems 穿回去（再退回 wear_item 原语）→ 回读 equipped === true
```

报账口径（一个字都不许含糊）：**「脱了 N 件、撕出 M 条布条」**。

- **N** = 第②步真的把 `equipped` 从 `true` 改成 `false` 的件数；
- **M** = 第⑤步回读到的 `Base.RippedSheets` 新增条数。

这两件事分开数：**不许拿「背包里布条总数」冒充「这趟撕出来的」**，
也不许拿「成功发起过撕的动作」冒充「真的撕出了布条」。
