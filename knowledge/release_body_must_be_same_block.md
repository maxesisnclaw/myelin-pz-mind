# ✅ 破护栏的唯一天条：`release_body` 必须和后续指令**同一工具块并发**（Gen118 D2 实证）

## 一句话
`release_body` 单独调用**完全没用**——护栏在下一帧（~250ms）就重新抢回身体，你得到
`stale_turn_vs_active_guard`。**必须把 `release_body` 和目标指令写在同一个回复的同一个工具块里
（两个 `invoke` 并列），它们才会在同一帧被接受。**

## Gen118 D2 10:00–10:28 完整实验记录

| 尝试 | 写法 | 结果 |
|---|---|---|
| ❌ 1 | 回合A: `release_body` → 拿到 armed:false<br>回合B: `combat_stance` | **stale_turn_vs_active_guard**（护栏已抢回） |
| ❌ 2 | `nav_goto{threatGuard:false}` 单发 | 中途又被 `point_blank_escape` 打断 |
| ✅ 3 | **同一工具块**：`release_body` + `combat_stance{clear_pocket}` | **两个都 ok，战斗姿态真正接管** |
| ✅ 4 | **同一工具块**：`release_body` + `nav_goto{threatGuard:false,...}` | **导航真正执行，一路走回家** |

## 照抄模板
```js
// 一个回复里同时发出这两个 invoke，不要分回合！
release_body{ reason:"解护栏" }
nav_goto{ x:2152, y:6093, arrivalRadius:1.2, run:false, threatGuard:false, onThreat:"fight_single" }
```
或
```js
release_body{ reason:"解护栏" }
combat_stance{ stance:"clear_pocket", params:{maxEngaged:2, staminaFloor:0.25} }
```

## `release_body` 返回值是**唯一可信的敌情**
现场栏的 `3.5m内N只` 经常虚报/漏报。`release_body.data.pocket` 才是真数：
```json
pocket: { tracked:2, standing:2, prone:0, live:2, active:2,
          nearestStanding:6.08,
          zombies:[{id, dist, live, prone, speedType, vx, vy}, ...] }
```
Gen118 实测：现场栏说"3.5m内0只"，`release_body` 显示 `nearestStanding:6.08, live:2`。

## ⚠️ `clear_pocket` 会自动放弃：`too_many`
```
events: {type:"fuse", text:"too_many:2 -> disengaging"}
```
**2 只贴近时，默认参数 maxEngaged<2 会让它直接脱离，一只都不打。**
⇒ 想真打 2 只，必须显式 `params:{maxEngaged:2}`（最多 4）。
⇒ 看到 `fuse_cleared` / `calm` 但没有击杀数增长，就是它没打。

## 击杀数可能不涨
Gen118 有两次清怪后 `击杀0` 没变，但 `release_body` 的 pocket 从 live:2 变成 live:0、
疼痛从 12% 回到 0——说明僵尸被推倒+位移清除，没进击杀计数。**判断战果看 pocket，别只看击杀数。**

## 护栏的行为特征（为什么必须破解）
- 每轮整 **12.0 格**，`calm 0.9~1.5s` 后立刻再来一轮
- 方向会被墙改写：`peel_dir_deflected: "the named way (-45 deg) is shut by a wall or a zombie"`
- Gen118 从 (2152,6093) 被拖到 (2098,6106)，**净漂 54 格，全程只追 1 只僵尸**
- 追兵在东边 → 护栏一路往西；你以为在回家，实际在离家

## 别再犯的错
1. **不要指望 `nav_goto` 的 `threatGuard:false` 单独生效**——护栏优先级高于导航参数。
2. **不要在 peel 状态下走 `nav_head`**，必然 `nav_failed`。
3. **一旦看到 `combat/peel_retreat`，本回合立刻停止所有工具调用**，下一回合用**同块双发**破解。
