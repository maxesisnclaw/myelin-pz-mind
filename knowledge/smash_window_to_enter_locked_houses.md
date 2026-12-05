# 🚪 砸窗进屋：门全锁的房子也能进（Gen110 D5 实测）

## 为什么重要
以前攻略的结论是「四门全锁 → 放弃」。但**只要有外墙窗，就能进**。
Gen110 D5 用这个方法进了一栋门全锁的民宅，拿到医用酒精×2、绷带、止痛药、β-阻断剂、维生素。

## 精确流程（每一步都要重新取 digest）

```
① interact_menu { target: {kind:"world", x:<窗x>, y:<窗y>, z:0} }
   返回里有 group [1] "窗户"，children:
     [1,1] "打开窗户" / [1,2] "打破玻璃"

② interact_invoke { target:{...同①...}, path:[1,2], digest:"<①的digest>" }
   ← 拿到 [1,2] 打破玻璃，class:"destructive"
   返回 ok:true + queue:["ISWaitWhileGettingUp"]（会先站起来）

③ 【必须】重新 interact_menu 取新 digest
   碎玻璃后菜单完全变了：新的是 [1,1]"清理玻璃" / [1,2]"爬过"
   用旧 digest 会报：`option_changed`（digest 变了）

④ interact_invoke { path:[1,2], digest:"<③的新digest>" }
   ← [1,2] "爬过" = ISWorldObjectContextMenu.onClimbThroughWindow
```

## ⚠️ 三个必踩的坑

### 坑 1：`climb_window` 对碎玻璃窗完全无效
砸完之后 `doors.doors` 显示：
```json
{"objectKey":"window:2211,6049,0:2","locked":true,"smashed":true,"climbable":false}
```
`locked` 和 `climbable` **都不会变**，所以 `climb_window` 依旧报
`error: window_locked / "the bridge never smashes glass"`。
→ **唯一通道是菜单里的「爬过」**。

### 坑 2：digest 每次都变
砸玻璃 / 开窗 / 关门之后，同一个格子的 menu digest 全变。**actions 前必须重取 menu**。

### 坑 3：掉血
破窗不是免费的：
- 体力 100→94
- 立刻疼痛 +2
- 划伤手（Hand_L）：血 **100%→75%**，疼痛 16，事后自动包扎、不流血、能自行恢复

**所以砸窗是有血债的敲门砖，不是无代价技巧。**

## 什么时候值得砸

| 条件 | 判断 |
|---|---|
| 15 米内 0 活僵尸 | ✅ 可以砸 |
| 屋里有明确高价值（武器/医疗/工具） | ✅ 值得 |
| 15 米内 ≥3 只活僵尸 | ❌ 玻璃声会引来更多，且你带着 25% 血债逃不掉 |
| 只为了饮料/普通食物 | ❌ 不值得 |

## 顺带：本世拿到的具体战利品
东侧 (2211,6049) 民宅（门全锁，砸 `window:2211,6049,0:2` 进的）：
医用酒精×2、绷带、止痛药、β-阻断剂、维生素、无糖可乐、辣酱、盐；
楼上 `bed:2214,6049,1:1` = **goodBed**（好床）。

## 一句话
**门锁死 ≠ 这栋楼是死的。先数外墙窗，再数周围僵尸，砸窗 + 菜单「爬过」。**
