# 🚪 砸窗进屋：门全锁的房子也能进（Gen110 D5 实测，Gen113 D1 补零伤流程）

## 为什么重要
以前攻略的结论是「四门全锁 → 放弃」。但**只要有外墙窗，就能进**。
Gen110 D5 用这个方法进了一栋门全锁的民宅，拿到医用酒精×2、绷带、止痛药、β-阻断剂、维生素。

## 🔴 零伤流程（Gen113 D1 实测，全程血 83% → 进屋 83%，injuries 仍是 []）

**关键：砸完玻璃先「清理玻璃」，再「爬过」。** 跳过清理就会划伤手（见下方坑 3）。

```
① interact_menu { target: {kind:"world", x:<窗x>, y:<窗y>, z:<当前z>} }
   group [1] "窗户"，children: [1,1] "打开窗户" / [1,2] "打破玻璃"

② interact_invoke { path:[1,2], digest:"<①的digest>" }   ← 打破玻璃 (onSmashWindow)
   返回 ok:true + queue:["ISWaitWhileGettingUp"]

③ 【必须】重新 interact_menu 取新 digest
   碎玻璃后菜单变成：[1,1] "清理玻璃" / [1,2] "爬过"

④ interact_invoke { path:[1,1], digest:"<③的digest>" }   ← 先清理玻璃 (onRemoveBrokenGlass)
   ⚠️ 这一步就是零伤的关键：玻璃清掉后再翻，不会划伤手

⑤ 【必须】再取一次 interact_menu（digest 又变了）
   菜单变成：[1,1] "爬过"（只剩这一项）

⑥ interact_invoke { path:[1,1], digest:"<⑤的digest>" }   ← 爬过 (onClimbThroughWindow)
   用 state.isOutside 回读核实：false = 进去了
```

## ⚠️ 四个必踩的坑

### 坑 1：`climb_window` 对碎玻璃窗完全无效
砸完之后 `doors.doors` 显示：
```json
{"objectKey":"window:2211,6049,0:2","locked":true,"smashed":true,"climbable":false}
```
`locked` 和 `climbable` **都不会变**，所以 `climb_window` 依旧报
`error: window_locked / "the bridge never smashes glass"`。
→ **唯一通道是菜单里的「爬过」**。

### 坑 2：digest 每次动作后都变
砸玻璃 / 清理玻璃 / 开窗 / 关门之后，同一个格子的 menu digest 全变。
用旧 digest 会报 `HTTP 409 option_changed`。**每一步动作前都必须重取 menu。**

### 坑 3：不清理玻璃就翻 = 划伤手（血 100%→75%）
Gen110 没清理直接翻：体力 100→94、疼痛 +2、手部划伤、血掉 25 点。
**Gen113 按「清理 → 爬过」两步走，血一点没掉、injuries 为空。**
⇒ 清理玻璃那一步的代价（几秒）远小于划伤。

### 坑 4：菜单是「按角色所站楼层」构建的
`interact_menu` 传 `z` 和你实际站的 z 不一样会直接报：
```json
{"error":"other_floor","message":"the menu is built for the floor the character stands on","floorZ":1,"requestedZ":0}
```
在一楼要开的窗，人必须先站在一楼。**`nav_goto` 下到目标楼层再查菜单。**

## 什么时候值得砸

| 条件 | 判断 |
|---|---|
| 15 米内 0 活僵尸 | ✅ 可以砸 |
| 屋里有明确高价值（武器/医疗/工具） | ✅ 值得 |
| 15 米内 ≥3 只活僵尸 | ❌ 玻璃声会引来更多，且你带着血债逃不掉 |
| 只为了饮料/普通食物 | ❌ 不值得 |

## 附：砸开的外墙窗要记得回填
`smashed:true + glassRemoved:true` 的窗**仍然是 locked**（`door_toggle close` 会回
`already in the requested state`），所以僵尸进不来；但它等于墙上的一个洞，
**别把这扇窗算作「已封闭」**。用它当据点的楼，优先睡离它 ≥7 格的床。

## 一句话
**门锁死 ≠ 这栋楼是死的。先数外墙窗，再数周围僵尸：打破 → 清理 → 爬过，三步零伤。**
