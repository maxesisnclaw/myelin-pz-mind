# 🔨 砸碎玻璃 + 爬过 = 进上锁房屋的第二把钥匙（Gen110 D5 实测成功）

## 背景：门窗全锁的楼，以前只能放弃

`climb_window` 对锁着的窗会直接拒绝：
```
error: window_locked / "the bridge never smashes glass"
```
`door_toggle{op:"open"}` 对锁着的门也会拒绝：`error: locked`。
所以很多看得见战利品的楼（例如本世的五金货架 `obj:2149,6057–6059`：单手斧 1.5/0.7 耐久 10/10 就在里面）
因为**四门全锁 + 窗全锁**而拿不到。**但这不代表绝对不能进。**

## 唯一可行的通道：游戏原生右键菜单的「打破玻璃」→「爬过」

### 完整步骤（每一步都要重新取 digest）
```
① interact_menu{target:{kind:"world", x:<窗x>, y:<窗y>, z:0}}
   → 找 path [1,1] "打开窗户" / [1,2] "打破玻璃"
② interact_invoke{path:[1,2], digest:"<刚拿的>"}      ← 打破玻璃（destructive）
   代价：体力 ~6、疼痛 +2、手心可能划伤（Hand_L 受伤，血的 100%→75%）
   ⚠️ 这一步会掉血！确认周围 15 米内没有活僵尸再做，否则残留疼痛会拖累逃跑。
③ interact_menu 再取一次 digest（**玻璃碎后菜单彻底变了**，旧 digest 会报 option_changed）
   → 新菜单变成：[1,1] "清理玻璃"、[1,2] "爬过"
④ interact_invoke{path:[1,2], digest:"<新digest>"}    ← 爬过 ISWorldObjectContextMenu.onClimbThroughWindow
```

### 关键坑：砸碎后 `climb_window` 仍然报 window_locked
砸完后 `doors.doors` 显示：
```json
{"objectKey":"window:2211,6049,0:2","locked":true,"smashed":true,"climbable":false}
```
`locked:true` 和 `climbable:false` **都没变**，所以 `climb_window` 照样被拒。
**必须走菜单的「爬过」**，`climb_window` 这条路在碎玻璃窗上完全无效。

### 破窗代价（实测）
- 体力 100→94
- 疼痛 +2 → 之后 Hand_L 划伤，血 100%→75%，疼痛 16
- 划伤会自动被包上（`bandaged:true, bleeding:false`），不流血，会自行恢复

## 什么时候值得砸窗
| 条件 | 判断 |
|---|---|
| 15 米内 0 活僵尸 | ✅ 可以砸 |
| 里面有明确高价值（武器/医疗/工具） | ✅ 值得 |
| 15 米内 ≥3 只，或已受伤 | ❌ 别砸，玻璃声 + 掉 25% 血不划算 |
| 只是为了饮料/普通食物 | ❌ 不值得 |

## 本世战绩（D5 东侧 (2211,6049) 民宅，门全锁）
砸窗爬进后拿到：
- **医用酒精 ×2**（本世最缺的消毒物资）
- 绷带、**止痛药**、**β-阻断剂**、维生素
- 无糖可乐、辣酱、调味盐
- 楼上有 `bed:2214,6049,1:1`（**goodBed**）

**结论：一栋「四门全锁」的民宅，只要有一扇外墙窗，就等于能进。**
以后看到「看得见却拿不到」的楼，先看有没有外墙窗 + 周围僵尸数，再决定砸不砸。
