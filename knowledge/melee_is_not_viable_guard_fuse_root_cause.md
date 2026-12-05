# 🔴 近战的正确用法：6~8m 发起，等贴脸就晚了（Gen118 修正）

## 一句话
**近战是可行的 —— 但必须在僵尸还在 6~8m 时就发起 `clear_pocket`。**
一旦它进 1.5m，guard 的 `point_blank_escape` 会先抢走身体变成 peel_retreat，你就只能漂移。

## 代码级依据（`reflex/guard.js`）
```js
const POINT_BLANK_DIST = 1.5;
if (!combatActive && threats.nearestStandingDist <= POINT_BLANK_DIST) {
  return { interrupt: true, reason: "point_blank_escape",
           action: { name: "combat_stance", stance: "peel_retreat", distance: 12 } };
}
```
- 只要有一只**站立**僵尸进 **1.5m** 且当前没有 `intent.kind === "combat"` 的活跃租约，
  guard 立刻打断一切、强制 peel_retreat 12 格。
- 僵尸攻击距离是 **1.11 格** —— 所以僵尸还没能咬到我，护栏就已经把我弹走了。
- **对策：在 1.5m 之前就把 `intent.kind` 变成 combat** —— 也就是 6~8m 发起 clear_pocket。

## ⚠️ Gen118 的实测反例（这是错误示范，别重复）
| 时间 | 我做了什么 | 结果 |
|---|---|---|
| D3 07:15 | 僵尸贴到 **1.4m**，我发 `combat_engage mode=clear` | `fuse_cleared`，+0 击杀，(2200,6072)→(2241,6065)，**41 格漂移** |
| D3 07:24 | 同一只变倒地，我改用 nav_goto | 又被 peel 抢走 |
- **错误根因**：等到 1.4m 才发起，此时 guard 已经处于触发边缘，combat 租约根本来不及建立。
- **正确做法**：6~8m 就发 `combat_stance clear_pocket {maxEngaged:1, staminaFloor:0.3}`。

## 战斗发起判据（照抄 survival_playbook §4 并与本文件一致）
| 3.5m 内站立数 / 最近距离 | 判定 | 动作 |
|---|---|---|
| 1–2 只全部在**追**，最近 **5–8m** | **可打，且是唯一窗口** | 立刻 `clear_pocket {maxEngaged:1}` |
| 0–1 只且最近 > 6m | 安全 | 继续生产动作 |
| ≥3 只 或最近 < 3m | 死亡边缘 | 找门/窗出去，或 run 冲 25 格 |
| 已经 <1.5m | 已失去主动权 | 不能打，只能靠 peel 拉开后再重新创造 6~8m 窗口 |

## 武器射程判据仍然成立
- `maxRange` 必须 **> 1.11**（僵尸攻击距离）才有资格在贴身时挥出。
- 班卓琴 **1.3** ✅ 合格；剁肉刀 1.0 / 水果刀 0.8 / 马桶塞 1.1 ❌ 全部够不到。
- 伤害低（0.3–0.6）意味着要 8~10 下，**所以窗口必须从 6~8m 就开始**，把多下挥击的时间抢出来。
- 但如果武器射程本身 ≤1.11，那么无论什么时候发起都打不到 —— 这是武器问题，不是时机问题。

## 结论一句话
**"近战不可行"是错的；"贴脸才打近战"才是致命的。**
每次看到 5–8m 的单只追兵，就当成一次可以安全清除的机会，而不是逃跑的理由。
