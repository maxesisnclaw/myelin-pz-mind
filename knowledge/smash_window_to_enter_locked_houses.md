# 🪟 砸窗进屋：判据看「右键菜单」，不看 `smashed` 字段

## 一句话结论
`climb_window` 原语对**锁着的窗永远返回 `window_locked`，它自己绝不砸玻璃**。要进屋必须：
1. 走到窗边 1 格内
2. `interact_menu{target:{kind:"world",x,y,z}}` 取菜单，调 `[1,2]`「打破玻璃」(`onSmashWindow`)
3. **再用一次 `interact_menu` 确认玻璃碎了**，调「爬过」(`onClimbThroughWindow`)

## 关键陷阱：`smashed` 字段不会刷新
Gen119 D2 实测：砸窗动作进了队列（`queue:["ISWaitWhileGettingUp"]`），但中途被僵尸 peel 打断，之后 `doors.doors` 里那扇窗**仍然显示 `smashed:false, locked:true, climbable:false`**。

**但它其实已经碎了。** 判断依据是右键菜单：
- 没砸过 → 菜单是「打开窗户 / 打破玻璃」
- 已砸碎 → 菜单变成「**清理玻璃 / 爬过**」

所以：**别信 `smashed`，信菜单。** `climb_window` 也别用（它读 `climbable` 字段，锁窗永远拒绝），一律走 `interact_invoke` 调「爬过」。

## 完整入楼流程（Gen119 成功路径）
```
nav_goto{x:窗外的空地格, arrivalRadius:0.8}        # 走到窗边
interact_menu{target:{kind:"world",x:窗x,y:窗y,z}}  # 取 digest
interact_invoke{path:[1,2], expectFn:"...onSmashWindow", digest}
interact_menu{同上}                                  # 再取一次，看菜单是否变成「爬过」
interact_invoke{path:[1,2], expectFn:"...onClimbThroughWindow", digest}   # 进去
```
注意：菜单里「爬过」的 path 可能仍是 `[1,2]`，但 `fn` 已经从 `onSmashWindow` 换成了 `onClimbThroughWindow`——**必须核对 `fn` 和 digest，不能只记 path**。

## 代价与时机
- 砸窗有声音，会吸引周边僵尸。**砸窗前后一定要看 `sectors` 或 `nearestZombies`，确认 15 米内无站立僵尸再动手**。
- Gen119 第一次砸窗时南侧 4.3 米有僵尸正在追，结果被护栏 peel 到 10 格外，白跑一趟。第二次等僵尸退到 20 米再砸，一次成功。
- 翻窗会划伤（玻璃）：Gen119 划了右手掌 + 右前臂，痛 17%，**包扎后不流血就不影响行动**，别为此放弃进屋。

## 附：`nav_goto` 到「室内格」必然失败
想从楼里出去，不要直接 `nav_goto` 到外面的坐标（导航器找不到穿过墙的路，返回 `nav_failed`）。
正确做法：先 `nav_room{roomName:"<z0 房间名>", z:0}` 下到一层，再 `nav_goto` 出去。
反之想进楼也一样，优先 `nav_room` / `nav_enter`，不行再考虑砸窗。
