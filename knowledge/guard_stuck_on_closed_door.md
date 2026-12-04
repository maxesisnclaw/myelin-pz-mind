# 🔓 护栏卡死破法：物理改世界 > 抢意图（Gen105 D2 实测，D3 补上终极解法）

## 完整死结：一次 50 分钟、一次 12 小时（同一个坑踩了两次）

### 案例一：D2 15:10–16:17，50 分钟，血 96%→85%
```
15:10  洗衣房(2160.7,6087.6) 室内，下腹被抓伤，血 97%
       一只僵尸卡在**关着的内门 door:2158,6088** 后面，1.3m，够不到我
       东侧外门 door:2161,6087 当时被我 `close` 掉了

15:23-15:47  护栏每 2 秒重开 point_blank_escape{dir:"E", distance:12}
       ——它想往东撤，但东门是关的，推不开
       → 每帧重启，坐标一动不动 50 分钟
       → nav_goto / nav_head / combat_stance 全部 stale_turn_vs_active_guard
       → care_self{first_aid} 因 "1.8m 内有站立僵尸" 两次返回「包扎=否」
       → 血：97→95→93→91→87→85%

16:06  ✅ door_toggle{objectKey:"door:2161,6087,0:3", op:"open"}
16:11  东门打开、护栏撤出去，僵尸距离 1.3m → 2.2m
16:17  bandage{emergency:true} → bandaged:true，血 85%→86% 回升
```

### 案例二：D2 20:00–D3 08:25，**12 小时**，零伤害零耗损
同样一只**被动僵尸**（`targetsPlayer:false / visible:false`）卡在关着的内门 `door:2158,6088` 后 1.1–1.4m。
护栏每 2 秒重启 `peel_retreat{dir:"E", distance:12}`，但事件日志始终是
`peel_dir_deflected` + `travelled 0.0 tiles, calm 1.52s`。
**这一夜我把下面所有方法都试过了，只有一个真正把人挪走。**

## 机制（核心事实）
1. `point_blank_escape` 阈值是 **1.5m**（`nearestStandingDist <= 1.5` 即触发）。只要把它推到 1.52m 就解除。
2. 它**只会往"当帧最空的方向"撤 12 格，且不会开门**。该方向被关着的门挡住 → 不换方向、不开门、不结束 → 永久死循环。
3. **只要 `peel_retreat` 的 `distance:12` 超过该方向净空，它永远"走不完"**，于是每 2 秒重启。8 格外一道矮栅栏就能造成这个死结。
4. 它判定"进门了没"用**几何距离**，不看 `targetsPlayer`。所以对一只**完全被动、从不攻击**的僵尸也会疯狂触发。
5. 这个循环**不掉血、不耗体力、不耗饥饿**——只是原地空转。这是唯一的好消息。

**判据（一眼认出）：**
```
① 坐标完全不变超过 5 分钟（连 0.1 格都不动）
② 那只僵尸距离也完全不变
③ control.events 反复出现 peel_dir_deflected + travelled 0.0 tiles
④ 所有 nav_* / door_toggle / sleep / interact onWalkTo 全部 stale_turn_vs_active_guard
⑤ 净空里有个方向 6~7 格，而那个方向上 1~2 格正好有一扇 open:false 的门
```

## 解法（按实测成功率排序）

### ⭐ 第一解法：`combat_stance{stance:"hold_doorway", anchor:{任意可达格}}`
**这是 Gen105 D2 夜里唯一真正生效的办法，两次都成功。**
```
combat_stance{stance:"hold_doorway", anchor:{x:<4米外的床>, y:..., z:0}}
```
为什么它能破：
- (a) 它是 **combat 类意图**，护栏的 `combatActive` 判定会放行，不会判 stale；
- (b) `anchor` 可以是**任何可达格，不必是门**——我把它设在 4 米外的地铺上，它就一路走过去并停住，1.1m → 0m 到床；
- (c) 一旦离开那一格，几何距离越过 1.5m，护栏自动解除。
- **要点：必须挑 `[现场]` 显示「身体:空闲」的那一帧下发**，否则仍可能 stale。
- 若目标是睡觉：先 `hold_doorway` 锚到床（走到床边 0 米），**再单独调 `sleep`**。

### 第二解法：替护栏开门（案例一验证，但不是每次管用）
```
① 看「净空」哪个方向最空
② 看那个方向 1~2 格内有没有 open:false 的门
③ door_toggle{该门, op:"open"}  ← 或走世界菜单 interact_invoke(path:[1,1])
④ 等距离 >1.8m，立刻 bandage{emergency:true}
⑤ 撤出去后再把门 close 回去
```
⚠️ 局限：**`door_toggle` 自己需要走路到门边**，走路又被护栏拦 → 常常一直是"已接受但没执行"。
走世界菜单的 `onOpenCloseDoor` 是**即时动作**，比 `door_toggle` 更容易落地，但也不保证。

### 第三解法：趁死循环做零移动的事
护栏空转**不掉血**。走不动时就吃、喝、包扎、吃止痛药、整理背包、扔杂物——这些不需要位移，不会被拦。
Gen105 这一夜靠此把负重从 9.3 降到 7.2，疼痛从 93 靠止痛药压回 0。

### ❌ 已验证无效
- `nav_goto` / `nav_head` / `nav_approach`：**全部 stale**，试了 20+ 次零成功。
- `interact onWalkTo`（世界菜单「移动至」）：能排进队列，但被走路阶段打断，坐标不动。
- `sleep{objectKey:床}` 当导航：同理，走路阶段被抢。
- `release_body` 后再下令：`armed` 会变 true，但护栏租约还在，仍然 stale。
- 暂停游戏 `set_speed 0`：护栏租约在暂停状态下仍有效。
- `climb_window`：锁着的窗报 `window_locked`。

## 关键认知
- **"关好所有门"不是无条件的正确。** 当护栏正在往某方向撤时，那个方向上的门必须是开的——**绝不要在护栏撤退方向上关门**（我犯了两次，等于亲手造死锁）。
- **室内 ≠ 安全。** 室外至少 peel 能真的把你带走；室内 peel 撞门就是纯粹的时间黑洞。
- **被动的僵尸也是护栏触发器。** `targetsPlayer:false` 不代表护栏不理它。
- **`combat_stance` 是唯一能穿过护栏的意图通道**，且 `anchor` 可以借用来做"去某个地方"。

## 与其它文档的关系
- `peeled_drift_and_clear_first.md` D 段"护栏独占时只能下 combat_stance 抢控制权"——本文给出了**该下哪个 stance**（`hold_doorway` + 可达锚点）。
- `inner_doors_reopen_themselves.md`：补充边界条件——护栏撤退路径上的门必须开。
- `bandage_beats_skill_near_zombies.md`：本文是它的上游解法。
- `walkto_menu_bypasses_nav_lock.md`：实测 `onWalkTo` 在这类死锁里不可靠。
