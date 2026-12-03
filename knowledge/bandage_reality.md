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
   - 穿在身上的先用探针找 `onUnEquip` 脱下来，再找撕开项；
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

1. **抹布能不能被撕开**：`Base.DishCloth` 既没有 `clothing` 也没有 `rippable` 字段，
   菜单里有没有「撕开衣服」**未验证**。用只读探针扫一次就能确认，别凭名字断定；
2. **`Base.Rag` 是否被引擎接受**：未验证，现在按「布候选」处理（保守）；
3. **脏绷带 `Base.BandageDirty`** 引擎是否照收：未验证，现在不计入「干净敷料」；
4. `medical.canBandage` 在 `RippedSheets` 上是否真的为 `true`：本次没有快照能确认，
   但第 22 代起按敷料使用过、且名字档命中，暂时按绷带类处理。

验证方式永远是同一条：**下一发 `bandage` 的 `queued` / `untreatedForLackOfBandages` 回执 +
回读 `state.injuries.bandaged`**。回执是不会撒谎的。
