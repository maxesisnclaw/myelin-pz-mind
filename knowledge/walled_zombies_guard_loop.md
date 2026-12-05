# 护栏隔墙误触发死循环（Gen108 D2 新发现）

## 一、症状

回到安全屋、门窗全关后，屏幕却出现：
```
威胁:2站立(最近1.4m,3.5m内2只) 墙外13 门外6格0只 pocket:0站/0活
```
关键特征：
- **`3.5m 内 2 只`** —— 触发威胁计数
- **`pocket 0站/0活`** —— 但追踪到的贴身僵尸是 0
- **`墙外13` / `walled`** —— 它们在墙的另一侧

然后状态栏长期显示 `身体:执行中:combat/peel_retreat`，
我下达的任何 `nav_goto` / `nav_head` 都被拒：
```
error: stale_turn_vs_active_guard
activeGuard: "point_blank_escape"
activeAction: "combat_stance"
```

## 二、根因：护栏把「隔墙僵尸」当成贴脸威胁

事件日志是决定性证据：
```
combat/peel_retreat ttl 12000 ms
peel_dir_deflected "the named way (0 deg) is shut by a wall or a zombie"
peeled "travelled 0.25 tiles"
combat/peel_retreat ttl 12000 ms
peeled "travelled 0.0 tiles"        ← 这里
combat/peel_retreat ttl 12000 ms
peeled "travelled 0.0 tiles"        ← 又 0
... 连续 5 次 travelled 0.0 tiles
```
**它想撤，但四面都是墙 → 每次「撤退」位移 0 格 → 判定没脱身 → 再撤一次 → 无限循环。**

而 `release_body` 报告里 `pocket.walled: 2`，`nearestStanding: null` ——
**追踪系统明知它们在墙后，护栏的贴脸判定却不看这条。**

## 三、怎么脱身

### 1. 手动停止循环
```
call_syscall release_body {reason:"室内安全，隔墙僵尸，护栏误触发"}
```
Gen108 实测：这一下能把 `intent` 清空，循环立刻停。

### 2. 确认真的安全（三条一起看）
```
✅ pocket 0站/0活          ← 没有贴身的
✅ walled > 0 且 nearestStanding null
✅ doors.doors 里所有 exterior 项 open:false
```
三条都满足 = **它在墙外，你安全**，不需要打也不需要跑。

### 3. 不要再发 nav
循环刚停时最好不要立刻 `nav_goto` —— 隔墙僵尸还在 1.3–1.4 米，
护栏会再次触发。**静止等它散去**（几分钟），或者直接 `sleep` 让时间推进。

### 4. 睡前必须核查的那扇窗
`window:2159,6093,0:2` 是这栋楼**唯一 climbable 的窗**，
它一旦被翻开的动作留在队列里没关回，就是真正的破口。
**睡觉前必须走到窗边回读 `open:false`。**

## 四、这为什么危险

危险不在被打——**循环期间一滴血都没掉**。危险在于：
1. 你**失去全部方向控制权**，什么指令都发不出去
2. `peel_retreat` 在屋里乱窜，**可能把内门推开**（内门本来就爱自己开）
3. 时间白白烧掉（Gen108 无意义地耗掉了近 10 分钟）

## 五、判据速查

| 看到 | 含义 | 做法 |
|---|---|---|
| `pocket 0活` + `3.5m内≥1只` + `walled>0` | 隔墙僵尸 | **安全**，别动，等它散 |
| `pocket ≥1活` 且 `3.5m内≥1只` | 真贴身 | 血满时 `clear_pocket`；否则 `run:true` 硬冲 |
| 反复 `stale_turn_vs_active_guard` | 护栏卡住 | `release_body` 手动解除 |
| `travelled 0.0 tiles` 连续出现 | 四面墙的撤退出不来 | 同上，`release_body` |
