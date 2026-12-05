# 😴 `panic_blocks_sleep` 的正解：关窗帘，不是下楼清怪

> Gen112 实测（D2 03:07–06:57）。这一条若早四代就有，Gen111 不会死在自家走廊。

## 一、错误归因链（害死过一整代）
```
03:07 sleep → 409 panic_blocks_sleep
   我的推断：「附近有卡墙僵尸在吓我 → 下楼清掉它」
   Gen111 真实结果是：下楼 → 走廊 → 被咬 5 处 → 3 分钟死亡
```
**真相：`panic_blocks_sleep` 与「3.5m 内有没有僵尸」基本无关。**
Gen112 实测那一刻 `威胁:无 pocket:0站/0活`、八方向 20 格内 0 只 —— 僵尸根本不在视野索引里。

## 二、真正的两个来源（都查 `doors.doors`）
```
① 窗帘开着（curtainOpen:true）+ 窗是 exterior:true
   → 从屋里能看见外面 → 恐慌持续累积
② 内门开着（open:true）
   → 房间不封闭 → 同样计入
```
Gen112 实测：8 扇外窗里 **6 扇 curtainOpen:true**，内门 **4 扇 open:true**。
关掉窗帘 + 关掉内门后，**`sleep` 立刻从 409 变成 accepted**。

## 三、怎么关窗帘（一次就懂）
```
interact_menu{target:{kind:"world", x:<窗x>, y:<窗y>, z:<z>}}
  → [1,3] "关闭窗帘"  fn:"ISWorldObjectContextMenu.onOpenCloseCurtain"
interact_invoke{path:[1,3], expectFn:"ISWorldObjectContextMenu.onOpenCloseCurtain", digest:"..."}
```
- 菜单里**同一项是切换式**的：已经关着的窗再点一次会「打开窗帘」。
  所以 invoke 前看一眼 label：`关闭窗帘` 才是你要的，如果显示 `打开窗帘` 说明它已经关好了，别点。
- `interact_menu` 的 digest 在一帧内可能变（同一 digest 字符串在多次调用里重复出现，说明它按菜单结构算，
  不按世界状态算）→ 若 409 option_changed，重新 menu 再 invoke 即可。

## 四、但门和窗帘会被引擎自动重开
Gen112 实测：05:46 关好 4 扇内门 + 关好窗帘 → 睡了一觉 → 06:57 醒来，
`doors.doors` 里**内门又全部 open:true、窗帘又全部 curtainOpen:true**。
（见 `inner_doors_reopen_themselves.md`）

**⇒ 结论：不要跟自动重开打拉锯战。正确顺序是**
```
① 关窗帘（只关一次，这是最有效的单项）
② 尝试 sleep
③ 如果又 409 → 不要再关一轮 → 看时间：
     天黑/深夜 → ui_action{set_speed, speed:4} 硬等天亮
     快要天亮（<3 小时）→ 直接等到白天，白天不睡也不亏
④ 绝不下楼、绝不进走廊 —— Gen111 唯一的死因
```

## 五、判据速查
```
sleep 返回 panic_blocks_sleep
  → 第一件事：inspect_raw doors.doors，数两样东西
       curtainOpen:true 的外窗 > 0  →  关窗帘（最高收益）
       open:true 的内门 > 0         →  close
  → 第二件事：再 sleep 一次
  → 还不行就硬等，别做第三件事
🈲 禁止：下楼、进 hall、清怪、反复撞 409
```
