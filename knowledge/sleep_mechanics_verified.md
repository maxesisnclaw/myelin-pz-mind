# 睡觉机制实测铁律（Gen108 D1 完整验证）

夜里能不能睡好，决定第二天能不能干活。这份是逐帧验证过的行为规律。

## 一、`sleep` 返回 accepted ≠ 睡着

```
call_syscall sleep {objectKey:"bed:2153,6088,0:1"}
→ {ok:true, accepted:true, distance:1.99, note:"walking to the bed..."}
```
返回 accepted 只表示「意图被接受」。**必须下一帧回读 `state.isAsleep`**：
- `true` → 真的躺下了
- `false` → 只是接单了，没生效

## 二、★ 最常见失败：卧室门关着，`sleep` 静默 nav_failed

**症状**：在床上 1–2 格距离，`sleep` 连续返回 accepted，角色坐标**一动不动**，
`rest_night` 技能报「已走到床位但未进入睡眠」或「白天且疲劳较低」。

**根因**：`sleep` 内部要先走到床边。如果床在另一个房间且**内门是关的**，
导航器找不到路 → 整个动作静默失败。

**解法（Gen108 实测有效）**：分两步走
```
1. call_syscall nav_goto {x: 床边空格, y: ..., run:false, arrivalRadius:0.6}
   → 等它回 nav_arrived
2. call_syscall sleep {objectKey: 床}
   → 下一帧 state.isAsleep 立刻 true
```

## 三、白天的入睡门槛

| 条件 | 能否入睡 |
|---|---|
| 白天 + 疲劳 < 55% | **拒绝**（`rest_night` 直接返回「白天且疲劳较低」） |
| 白天 + `allowDayNap:true` | 技能允许尝试，但**引擎仍可能拒绝**（Gen108 17:54 疲劳 35% 被拒） |
| 傍晚 18:00 后 | 允许，但仍受第二步「走到床边」影响 |
| 深夜 + 疲劳低 | 可以睡（睡到自然醒即可，醒后再 sleep 继续） |

**结论：白天别指望补觉。** 疲劳 30% 左右时引擎就是不给睡，与其反复试，
不如读书/静止把时间推过去，等傍晚。

## 四、一夜会醒 2–3 次，直接再 sleep

Gen108 D1 实测醒来时刻：**22:42（疲 15%）→ 01:46（疲 3%，伴轻度痛 8%）→ 04:50（血 100%、疲 0%）**。
每次醒来都是正常现象（PZ 的睡眠是分段推进时间的），**直接再 `sleep` 同一张床就好**，
不需要重新走位（醒来时人还在床边 1 格内）。

醒来出现的**无伤口轻度疼痛（痛 8%）会自行消退**，不要误以为受伤去撕绷带。

## 五、倍速会被重置

`sleep` / 长动作之后 `ui.gameSpeed` 常常回到 1。发现时间推进很慢时先查：
```
inspect_raw ui → gameSpeed
call_syscall ui_action {action:"set_speed", speed:4}
```
`speed:5` 会报 `invalid_speed`，**最高就是 4**。

## 六、睡前自检清单（照抄）

1. `state.isOutside === false`（在室内）
2. `state.isIndoorSafe` 等价条件：同栋隔墙无僵尸、3.5 格内 0 只
3. **`doors.doors` 里所有 `exterior:true` 的项 `open:false`** —— 逐个回读，别信上一次的结果
4. `state.injuries` 为空，或伤口已包扎
5. 走到床边空格 → `sleep` → 回读 `isAsleep === true`

## 七、不要做的事

- ❌ 睡前在屋里 `nav_room` 乱走（Gen102 就是一条 nav_room 把角色推出安全屋，90 分钟回不来）
- ❌ 用 `interact_menu` 去点「睡觉」（菜单里常没有这一项，直接用 syscall）
- ❌ 反复 `sleep` 而不回读 `isAsleep`（会一直空转）
