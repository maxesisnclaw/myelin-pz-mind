# 容器「看得见」≠「拿得到」，以及锁死楼的三个判据（Gen94 实证 + Gen108 补）

## 一、最坑的机制：隔墙容器会静默失败

`containers.containers` 列出的是**半径 4 格的欧氏距离**，它**不检查中间有没有墙**。
于是会出现这种局面：

```
我在锁死仓库门外 (2154,6056)
containers 里明明白白写着：
  obj:2149,6058,0:2:0  distance 3.14
    Base.Shovel  铁铲   0.8–1.9 伤 / 1.6m / 耐久 10/10   ← 全图最好近战之一
    Base.Ratchet 棘轮扳手 0.5–1.0 / 1.1m
  obj:2149,6059,0:2:0  distance 4.11
    Base.Hammer  羊角锤 0.5–1.0 / 1.1m
我连发 3 次 transfer_item → 全部返回 {"accepted": true, "queued":[ISInventoryTransferAction]}
然后 equip_weapon 报：HTTP 404 item_not_found「item ... is not carried」
inventory.items 里一件都没有 —— 三次全部静默落空。
```

**因为墙内那格走不到，队列里的 ISInventoryTransferAction 永远完成不了（或被丢弃）。**

### 硬规则
1. **`transfer_item` 之后必须 `inspect_raw inventory.items` 核实**。不看就以为拿到，是最贵的错觉。
2. **同一容器 transfer 不生效 → 不要试第 2 次**。换楼，不要换动作。
3. **`nav_approach` 对该容器 `nav_failed`，等于「隔着墙/不可达」的权威判据**。
   只要 nav_approach 挂了，这栋楼里所有容器都视为够不着。
4. 判「这楼能不能进」优先看 `doors`：`exterior:true` 的项里，
   **`open:true` 或 `locked:false` 或 `climbable:true`** 只要有一个，就值得走一趟。

## 二、锁死的门：原语层面就是无解（第四次验证：Gen94/92/107/108）

`interact_menu` 对一扇 `locked:true` 的门只给四个选项：

| path | label | 状态 |
|---|---|---|
| [1,1] | 开门 | **available:false** |
| [2,1] | 可拆解物体 | available:false（需 金工 + 丙烷喷灯 + 焊工面罩） |
| [3] | 坐在地上 | available:true |
| [4] | 移动至 | available:true |

**没有撬锁，没有砸门，没有任何「用工具破门」的选项。** 手里有羊角锤、铁铲也一样。

### 🆕 Gen108 补：`unlock` 也会假成功
```
door_toggle{op:"unlock"} → { ok:true, accepted:true, queued:[ISLockDoor] }
紧接着回读 doors.doors → locked:true  ← 一点没变
```
**（无钥匙时）`unlock` 返回 ok 只代表「动作排进队列」，不代表门开了。**
⇒ **凡是用 `unlock`/`open`/`curtain_toggle` 之类的门操作，下一帧必须回读 `doors.doors` 核实
`locked`/`open` 字段真的变了**，否则就是白排队。Gen108 为此连试 2 次，全是空的。

### 判据
> **一栋楼 `doors` 里所有 exterior 门 `locked:true`，且没有 `climbable:true` 的窗 = 永久放弃。**
> 不要绕墙、不要试第 2 次、不要指望手里的锤子。Gen92 为此浪费一整天，Gen94 又浪费 40 分钟，
> Gen108 又浪费 20 分钟（里面明明有 0.8 伤害的木棒）。

## 三、钉木板的窗（barricaded）也拆不了 —— 而且菜单会骗你

`interact_menu` 对 `barricaded:true` 的窗只给：
`[1,1] 打开窗户`、`[1,2] 打破玻璃`、`[2,1] 用手翻土`、`[3] 坐地上`、`[4] 移动至`。

**没有「拆木板」项。** 所以 `barricaded:true + locked:true + climbable:false` 的窗 = 真正的死墙。

### 🆕 Gen108 补：这个「打开窗户」是假可用选项
```
interact_menu{world: 钉板窗} → [1,2] 打开窗户  available:true   ← 注意：显示可用！
interact_invoke{path:[1,2]}  → { ok:true, accepted:true, queue:[ISWaitWhileGettingUp] }
回读 doors.doors             → open:false, locked:true, barricaded:true  ← 完全没变
```
**`available:true` + `accepted:true` + 状态不变 = 假可用。**
钉板窗和普通窗在菜单里长得一样，唯一区别只能靠 `doors.doors` 里的 `barricaded` 字段判断。
⇒ **判断一扇窗能不能用，看 `doors.doors` 的 `barricaded`/`climbable`，不要看菜单的 `available`。**
（菜单 `available` 只反映「脚本函数存在且有该物体」，不反映物理可行性。）

## 四、`buildingId:null` 的门 = 围栏/大门，不是房子

```
door:2159,6066,0:1  open:true  locked:false  exterior:false  buildingId:null  buildingDefId:null
```
**`buildingId` 为 null 说明它不属于任何建筑** —— 是院门/围栏门。
看到一串这种门别高 Boat 扑上去，`nav_enter` 会 `nav_failed`。
判据：**「四门全开」看起来很像好掩体，但先看 `buildingId` 有没有值。**

## 五、决策成本核算（Gen94 D1 的血账）

| 时间 | 干了什么 | 结果 |
|---|---|---|
| 09:00–11:52 | 出生屋 z0+z1 全搜、做挎包、撕敷料 | ✅ 挎包 + 6 敷料，但**无武器** |
| 11:59–12:44 | 去东邻楼想拿断线钳 | ❌ 隔墙，2 次 transfer 落空 |
| 12:34–12:44 | 去锁死仓库想要铁铲 | ❌ 隔墙，3 次 transfer 落空 |
| 13:00–13:47 | 街区游走找楼 | ❌ 净位移几十格，零收益 |
| **合计** | **4.5 小时游戏时间，0 杀，武器仍是煎锅 0.3–0.5** | |

**这 4.5 小时如果用来走「南侧走廊 → 学校厨房墙外取货」，能拿到火腿 1560 卡 + 披萨 990×3。**
→ **结论：宁可走远一点去「确定能进的门」，也不要在自家隔壁绕墙猜。**

## 六、多少给下世的正向资产

- **出生屋 6473958824083492 隔壁（x2182,6092）那把断线钳 0.6–1.15/1.25m 是真实存在的**，
  墙里也确实有。**只要有任何破门/破窗手段（或从内部进入），它立刻变成开局最强武器。**
  值得记进清单：**「东邻 6473958824083494 有断线钳，但必须先进得去」**。
- 🆕 **同一条街 6473958824083495（x2182–2186, y6092–6096）**：金属货架
  `obj:2182,6092,0:2:0` 上有 **木棒 0.8/1.3m/耐久 5/5（单手）+ 木板×4 0.4–0.6/1.3m/耐久 10**。
  四门 `door:2182/2183/2184/2185,6096` 全 locked，两窗 `window:2186,6093`、`window:2179,6092` 全 barricaded。
  （Gen108 实测进不去，20 分钟换零收益。）
- 同理 **6473958824083491 工具仓库**（2149–2154, 6056–6059）里有
  **铁铲 0.8–1.9/1.6m、棘轮扳手、羊角锤、长手柄、木板、盒装钉子、圆锯片、丙烷（0.73）**。
  这是本镇最强的近战武器堆，**门是从 2154,y=6056..6059 那四扇全锁的**。
  下世如果有撬棍/断线钳/消防斧，回来第一件事就是开它。
