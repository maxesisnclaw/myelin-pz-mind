# 内门会自己重新打开，每次 nav 后必须复查 `doors`

## Gen105 反复实测（同一栋楼，一天内五次）

```
D1 10:15  door:2156,6088 关 → ok
D1 10:40  loot_building 跑完 → 摘要显示 door:2158,6088 开、door:2156,6088 开   ← 两扇都开了
D1 11:19  手动 close 两扇 → ok
D1 16:34  睡前复查 → 两扇又都是 open:true                              ← 又开了
D2 09:34  返程入屋复查 → door:2158,6088 open:true、door:2156,6088 open:true  ← 还是开
D2 09:42  手动 close 两扇
```

## 机制
**任何一次会「穿过房间」的动作，都会把路上的内门推开且不关回去。**
触发者至少包括：
- `loot_building`（`sweepRooms:true` 时走遍所有房间）
- `nav_goto` / `nav_room` 跨房间移动
- `rest_night` 里走向床位的 `nav_approach`
- `care_self` 里走向水槽的动作

**它们只负责"走过去"，没有任何一步会替你关门。**
所以「我已经把门关好了」这句话的有效期 = 直到下一次跨房间移动为止。

## 判据：什么时候必须复查
```
✓ 每次 loot_building / travel / nav_room 结束后
✓ 每次下 sleep 之前（睡前自检四条的其中一条）
✓ 每次从外面回来之后第一件事
✗ 不需要每分钟查 —— 只在"刚才动过"之后查
```

## 睡前自检清单（四条，全过才睡）
```
① 未包伤口 == 0        （看 [现场] 的「干净敷料N」有没有减少过）
② 3.5m 内 0 只
③ 同栋隔墙 == 0 只
④ **所有内门 open:false**   ← 本条最容易被忘，也最容易失败
```

## 顺带：外门的三种状态要分清
```
open:false, locked:false  → 关着没锁，door_toggle{op:"close"} 是空操作，要 op:"open" 才能开
open:false, locked:true   → 上锁，直接 open 会 409 locked，必须先 op:"unlock"
open:true                 → 开着，直接 close
```
Gen100 D2 就卡在「直接 open 返回 409 locked」上两次。
**正确顺序：unlock → open → 走过去 → close（→ 需要的话 lock）。**

## 但在漂移中被围时，门的处理优先级又不相同
`peeled_drift_and_clear_first.md` 的 B 段说得对：
**被 peel 时"5 格内开着的门"是活路，"锁着的门"不是。**
所以真正有用的不是"把所有门都关死"，而是：
- **平时**：内门关好，减少意外连通的房间
- **紧急时**：只需要知道**那一扇**能立刻穿过去的门/可翻窗在哪
（Gen105 就是靠记住「南侧 window:2155,6093 可翻」这一条，才敢出门并安全返程。）
