# 唯一可靠的自救流程：release_body → 同回合 clear_pocket（Gen113 D2 四次实战验证）

## 一句话
**`point_blank_escape` 一旦接管，你下的任何其他指令都会被 `stale_turn_vs_active_guard` 拒绝。
唯一的开关是先 `release_body`（armed:false），然后 `combat_stance{clear_pocket}` 才会被接受。**

---

## Gen113 D2 完整实测数据

### 事故起点
13:31，据点楼上 bedroom z1 读书时，1 只僵尸从 hall 摸进来贴到 **1.27m**（`targetsPlayer:true`）。
我想下楼脱身，下了 `nav_goto{onThreat:"evade"}` —— **这是本世最大的战术错误**。

### 漂移过程（`release_body` 的 events 里可以逐条读到）
```
intent combat/peel_retreat ttl 12000ms   ← 护栏自己下的
peeled travelled 12.04 tiles, calm 0.88s ← 每轮整 12 格
release peeled
intent combat/peel_retreat ttl 12000ms   ← 立刻再来一轮
peeled travelled 12.04 tiles
...连续 6 轮...
```
从 (2152,6093) 一路被推到 **(2174,6170)，净漂约 80 格**，全程只追 1 只僵尸。
`peel_dir_deflected: "the named way (90 deg) is shut by a wall or a zombie"` —— 连方向都会被墙改写。

### 关键反直觉：现场栏会虚报距离
- 现场栏：`威胁:15站立(最近2.7m,3.5m内1只)`、甚至 `3.5m内0只`
- `release_body` 真实 pocket：`nearestStanding: 3.63 / 5.38 / 6.33, live:1, speedType:2`
**⇒ 想看真数，只有 `release_body`。**

---

## ✅ 标准作业流程（照抄即可）

### 第一步：判定是否该清
- 血 > 80% 且 体力 > 90% 且 **追兵 ≤ 2 只** → 清
- 追兵 ≥ 3 或 体力 < 80% → 找门/窗穿过去（peel 永远不如翻窗）

### 第二步：解除
```
release_body{reason:"...自己想清"}
```
返回 `armed:false`，护栏当帧停手。**看返回值里的 `pocket` 拿真实距离与 `live` 数。**

### 第三步：同一回合下清怪指令（关键，别拖延）
```
combat_stance{stance:"clear_pocket", params:{maxEngaged:1, staminaFloor:0.3}}
```
- ⚠️ **先 release 再 combat，同一回合连续两个 tool call。**
  隔一回合再下，护栏会用旧帧重新抢回，又变成 `stale_turn_vs_active_guard`。
- `maxEngaged:1` 会把多只排成单人流水线，是安全的。
- 结束返回 `calm`，pocket 变 `0站/0活`。

### 第四步：确认战果
现场栏 `击杀 +1`、`pocket:0站/0活`、`最近威胁` 跳到 30m 外 → 可以继续走路。

---

## Gen113 的战果账（同一个流程，连续 4 次成功）
| 时间 | 追兵 | speedType | 结果 |
|---|---|---|---|
| 14:18 | 1 只 | 2（冲刺） | 击杀 +1，零伤 |
| 14:32 | 1 只 | 3 | 击杀 +2，零伤 |
| 14:50 | 1 只 | 3 | 击杀 +3，零伤 |

血从 87% **涨到 96%**（清怪期间反而恢复），因为 clear_pocket 打完会 calm 站着。
**这直接推翻了"有僵尸就逃"的直觉：血满体力满时，清掉比逃跑安全得多。**

---

## 配套：清完怎么走回家（别再用长导航）

被 peel 漂到陌生位置后，**不要下 `nav_goto` 到远处坐标**（会 `nav_failed` 或再被中断）。
用 `nav_head{dir, dist:12~18}` 分段：
- 先看 `净空[]`，只挑 `>=12` 的方向；某方向 `<8` 就换一个斜向
- 每次 12–18 格，到达后再决定下一段
- Gen113 用这个从 (2174,6170) 分 6 段走回 (2155,6090)，全程零失败零伤

若路上又被 1 只咬上（中途出现 `nav_failed: blocked_by_zombies` 且 `3.5m内1只`）：
**重复"release → clear → nav_head"**，不要试图跑赢冲刺型僵尸（speedType 2 步行甩不掉）。

---

## 武器耐久会掉（必须记账）
Gen113 的**平底煮锅（0.2-0.7，耐久 5/5）打 3 只后掉到 2/5**，约 **1 点/只**。
⇒ 每次清完怪必须查 `equippedWeapon.condition`；剩 2 以下就要找替代品，
否则武器报废时手上没东西，用拳头打僵尸等于送命。
