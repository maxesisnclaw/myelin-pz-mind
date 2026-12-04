# 🔒 护栏死循环：`peel_retreat` 的 distance 必须 ≤ 该方向净空（Gen105 D2 卡了 2.5 小时）

## 现象：坐标 2.5 小时一格不动，血从 96% 掉到 85%

```
位置：洗衣房 (2159.4,6087.3)，室内
僵尸：一只 passive 僵尸（targetsPlayer:false / visible:false / meleeReachable:false）
      卡在**关着的内门 door:2158,6088** 后 1.43 米 —— 它根本过不来，也从没咬过我

护栏条件（reflex/guard.js）：
  POINT_BLANK_DIST = 1.5
  if (!combatActive && threats.nearestStandingDist <= 1.5) → point_blank_escape
  → combat_stance{stance:"peel_retreat", params:{dir: pickEscapeDir(), distance: 12}}

执行器（cerebellum）：
  combat.phaseName = "peel"，但 pocket.tracked = 0、pocket.standing = 0
  → 「没有 targetsPlayer:true 的追兵」→ 判 calm
  → 1.52 秒后结束，travelled 0.0 tiles，然后 release 意图

事件日志（control.events）每 2 秒无限重复：
  intent: combat/peel_retreat ttl 12000 ms
  peel_dir_deflected: the named way (0 deg) is shut by a wall or a zombie...
  peeled: travelled 0.0 tiles, calm 1.52 s
  release: peeled
```

**这是逻辑死锁，不是物理堵死。** 护栏"要撤"，执行器"觉得不用撤"，两边都以为对方会动。

## 同时失效的一切
| 手段 | 结果 |
|---|---|
| `nav_goto` / `nav_head` / `nav_approach` | ❌ 一律 `stale_turn_vs_active_guard` |
| `combat_stance{peel_retreat, dir:E, distance:12}` | ❌ 同样 stale（护栏持有 combat 租约） |
| `care_self{first_aid}` | ❌ 因 1.8m 有僵尸静默拒绝 → 白流血 50 分钟 |
| `climb_window` | ❌ 那扇窗 locked |
| `release_body` | ⚠️ 执行成功，但 `armed` 立刻回 true，无效 |

## ✅ 真正有效的破法（Gen105 逐个实测）

### 1. 能穿过死锁的原语（它们不走 nav 通道）
```
✅ bandage{emergency:true}        —— 15:47 靠它把血从 85% 救回来
✅ interact_menu / interact_invoke —— 吃东西、喝水、扔东西全部正常
✅ door_toggle                    —— 开门/关门立刻生效
✅ ui_action{set_speed}
✅ sleep{objectKey}               —— 一开始被接受（distance 8.07），但走路途中又被抢
```

### 2. 最终真正解开死锁的一招
```
combat_stance{stance:"peel_retreat", params:{dir:"E", distance:5}}
                                              ↑↑↑↑↑ 关键在这
```
**判据：`distance` 必须 ≤ 该方向的 `sectors[dir].clearDist`。**
本例东侧 `clearDist:7`：
- `distance:12` → 目标在 8 格外的低栅栏之后 → 永远走不完 → 0 位移
- `distance:5`  → 可达 → **立刻 accepted 并成功撤出**

## 三条可直接套用的规则

### 规则 A：下 `peel_retreat` 前先看 `sectors`
```
读 [现场] 的「净空[E7,W1,N0,NE0]」这一行
→ 选 clearDist 最大的方向
→ distance 取 max(3, clearDist - 2)
✗ 绝不无脑用默认 12
```

### 规则 B：死锁期间别浪费回合
```
连续 2 次收到 stale_turn_vs_active_guard 之后：
  ✗ 不要再发第 3 次 nav / combat_stance（护栏每 2 秒重租，你抢不过）
  ✓ 改做零移动的事：吃东西、喝水、包扎、整理背包、关门
  ✓ 或者等一个护栏未抢帧的瞬间，用「可达 distance」下 combat_stance
```

### 规则 C：识别"被动僵尸触发的假警报"
```
判据：state.nearestZombies[0] 三个标志全 false
      targetsPlayer:false + visible:false + meleeReachable:false
     且在关着的门后
→ 它不会攻击你。真正的问题只是护栏的 1.5m 几何阈值，不是敌人。
→ 不要去 clear 它（clear_pocket 判 calm，击杀恒 0）
→ 要么把 distance 改小撤出去，要么开门让撤离有路
```

## 与其它文档的关系
- `guard_stuck_on_closed_door.md`：讲"替它开门"。**本文补充**：开门只是让路通了，
  但如果 `distance` 大于该方向净空，仍然 0 位移。
- `bandage_beats_skill_near_zombies.md`：贴脸用 `bandage` 而非 `care_self`。本文是同一死锁的另一个出口。
- `peeled_drift_and_clear_first.md` D 段：说护栏独占时"下任意 combat_stance 即可"。
  **本文修正**：必须是 combat_stance **且 distance 可达**，否则一样 stale。
