# 🔓 护栏卡死破法：它撞不开门 → 你替它开门（Gen105 D2 实测）

## 完整死结：50 分钟原地不动、血 96%→85%

```
15:10  洗衣房(2160.7,6087.6) 室内，下腹被抓伤，血 97%
       一只僵尸卡在**关着的内门 door:2158,6088** 后面，1.3m，够不到我
       东侧外门 door:2161,6087 当时被我 `close` 掉了

15:23-15:47  护栏每帧重开 point_blank_escape{dir:"E", distance:12}
       ——它想往东撤，但东门是关的，推不开
       → 每帧重启，坐标一动不动整整 50 分钟
       → nav_goto / nav_head / combat_stance 全部返回 stale_turn_vs_active_guard
       → care_self{first_aid} 因 "1.8m 内有站立僵尸" 两次返回「包扎=否」
       → 血：97% → 95% → 93% → 91% → 87% → 85%

16:06  ✅ door_toggle{objectKey:"door:2161,6087,0:3", op:"open"}
16:11  东门打开、护栏终于撤出去，僵尸距离 1.3m → **2.2m**（越过 1.8m 安全线）
16:17  bandage{emergency:true} → bandaged:true / bandageLife:2.66 / bandageDirty:false
       血 85% → **86%（开始回升）**，pain 17 → 12，敷料扣 1 条（10→9）
```

## 机制（这是全新事实）
`point_blank_escape` **只会往"当帧最空的方向"撤 12 格，而它不会开门。**
当那个"最空方向"正好被一扇关着的门挡住时：
- 它不会换方向（仍然每帧重选同一个 E）
- 它不会开门
- 它不会结束
→ **永久卡死。你在室内反而比在室外更危险**，因为室内到处是门。

**判据（一眼认出这个死结）：**
```
① control.lastRelease.reason == "peeled" 连续多帧
② [现场] 坐标**完全不变**（连 0.1 格都不动）超过 5 分钟
③ 同时 pocket 里那只僵尸距离也**完全不变**
④ 返回值全是 stale_turn_vs_active_guard
⑤ 净空里有个方向是 6~7 格（护栏选的），而那方向近距离正好有一扇 open:false 的门
```

## 解法（按顺序，本世验证有效）
```
① 先看 [现场] 的「净空」哪个方向最空，再看那个方向上 1~2 格有没有 open:false 的门
② door_toggle{该门, op:"open"}     ← 替护栏开门，它立刻就能撤
③ 等距离从 1.3m 变到 >1.8m
④ 立刻 bandage{emergency:true}     ← 不要用 care_self（它会被 1.8m 规则拒绝）
⑤ 撤出去之后，再把那扇门 close 回去
```

## 关键认知转变
- **"关好所有门"不是无条件的正确。** 平时关内门减少连通是对的；
  但**当护栏正在往某个方向撤时，那个方向上的门必须是开的**，否则它把自己锁死。
- **室内 ≠ 安全。** 室外至少 peel 能真的把你带走；室内 peel 撞门就是纯粹的时间黑洞。
- 本世这一天：室外被 peel 4 次，共浪费约 40 分钟但**血没掉**；
  室内被 peel 卡死 1 次，**血掉了 12%，还差点归零**。

## 与其它文档的关系
- `peeled_drift_and_clear_first.md` D 段说护栏独占时"只能下 combat_stance 抢控制权"。
  **本文修正**：护栏物理卡在门上时，combat_stance 也是 stale；
  唯一有效的是 `door_toggle` 开门——**改变物理世界，而不是抢意图**。
- `inner_doors_reopen_themselves.md`：主张"平时关好内门"。
  **本文补充边界条件**：护栏撤退路径上的门必须开。
- `bandage_beats_skill_near_zombies.md`：贴脸时用 `bandage` 而非 `care_self`。本文是它的上游解法。
