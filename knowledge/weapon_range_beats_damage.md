# ⚔️ 武器第一判据是 `maxRange ≥ 1.1`，不是伤害（Gen118 用整代换来）

## 一句话
**僵尸的贴身距离稳定在 1.11 格。任何 `maxRange ≤ 1.0` 的武器，你会一直挥空。**
`no_progress` 事件会明确告诉你这件事，但很多人把它误读成"伤害不够"。

## Gen118 D2 10:49 的现场证据
```
装备：大钩子 Base.LargeHook  0.5–1.0 伤 / maxRange 0.8 / 耐久 5/5
events：
  seq 14189  no_progress: "8 s of fighting took nothing off the pocket
              (no kill, under 0.3 health off): ... 2 live, 0 fallen, health 2.12"
  seq 14190  no_progress: "...1 live, 0 fallen, health 2.11"
  seq 14191  no_progress: "16 s without progress: reporting it instead of
              swinging on (1 live, 0 fallen, health 2.11)"
  seq 14192  fuse: "no_progress -> disengaging"
```
关键读数：**`health 2.12 → 2.11`**，16 秒只掉了 0.01 血。僵尸一直站在 1.11 格，
我的 `weaponReach: 0.8` 够不着。`swings:3, chops:1, hitsObserved:4` —— 挥了，但全是空挥。

## 🔴 这代为什么死：0.8 射程 = 战斗能力归零
```
D2 上午换成大钩子（比螺丝刀 0.85 强 45%，评分 0.374→0.52）→ 以为升级了
  → 此后每一次遇敌都只能 combat/peel_retreat 逃
  → 护栏一路把我从据点 (2152,6093) 往南拖到 (2360,6350)，净漂移 340 格
  → 15:36 疼痛 15 / 血 100%
  → 15:39 疼痛 100 / 血 39% / 未包 8 处咬伤 → 终局
  → 全程 1 击杀
```
**没有射程 = 你只有「逃」一个选项，而护栏的「逃」永远选当帧最空的方向，不是家的方向。**

## 硬规则
```
选近战武器时，maxRange 的优先级 ≥ maxDamage。
maxRange < 1.0  → 只能推开（shove），不能击杀，禁止用于 clear_pocket，也禁止带它出远门
maxRange ≥ 1.1  → 能真正打到贴身僵尸
```

### 实测武器对照表（Gen118 在 (2226~2228, 6221) 车库货架上一次性看到的全套）
| 武器 | 伤害 | maxRange | 单手 | 能否打贴身 | 结论 |
|---|---|---|---|---|---|
| **大钩子 LargeHook** | 0.5–1.0 | **0.8** | 单 | ❌ | **看着最强，实际归零** |
| 螺丝刀 Screwdriver | 0.3–0.7 | 0.85 | 单 | ❌ | 只能应急 |
| 圆头锤 BallPeenHammer | 0.5–1.0 | 1.0 | 单 | 勉强/否 | 边界，别指望 |
| 手柄 Handle | 0.3–0.5 | 1.1 | 单 | ✅ | 弱但够长 |
| **金属剪 SheetMetalSnips** | 0.4–0.8 | **1.2** | 单 | ✅ | **单手最佳** |
| **金属加工凿 MetalworkingChisel** | 0.4–0.8 | **1.2** | 单 | ✅ | 同金属剪 |
| **木板 Plank** | 0.4–0.6 | **1.3** | 双手 | ✅ | **车库/木箱常见** |
| **长棍 LongStick** | 0.3–0.6 | **1.6** | 双手 | ✅ | 最长，伤害低 |
| 管钳/棘轮扳手 | 0.5–1.0 | 1.1 | 单 | ✅ | 可靠一击 |
| 雪铲 | 0.8–1.9 | 1.6 | 双 | ✅ | 非常好 |
| 锤/斧/球棍 | ≥0.8 | ≥1.1 | — | ✅ | 一刀一个 |

**`lib/items.js` 的判定链**：
```
hasUsableReach() = maxRange >= MELEE_MIN_RANGE(1.05)
weaponScore ≈ (minD*0.65 + maxD*0.35) * clamp(maxRange,0.5,2.2) * (0.4+0.6*耐久比)
VIABLE_WEAPON_SCORE = 0.33
```
注意：大钩子的 weaponScore ≈ 0.54，**居然过了 0.33 门槛**——分数会误导你，
**必须单独检查 maxRange ≥ 1.05**。

## 🔴🔴 抢武器失败模式（Gen118 两次实证，白丢整代）
```
✗ transfer_item 距离 ≥3 格 → 返回 accepted，但物品不动（静默失败）
✗ nav_goto 到容器格 → 走路阶段被 peel 打断 → 停在 3.44 / 4.39 格
  → 再 transfer 又是静默失败 → 以为「取到了」，负重一直 7.7/11 没变
✓ 正确写法（同一批连续发）：
    release_body{reason:"..."}
    nav_goto{ x,y, arrivalRadius:0.7, run:true, threatGuard:false, onThreat:"fight_single" }
  下一回合：transfer_item ×N（此时已经在 1 格内）
  再下一回合：equip_weapon + 回读 state.equippedWeapon.weapon.maxRange
```
**判断 transfer 是否生效只有两条：`inventoryWeight` 有没有涨、`inventory.items` 里有没有那个 id。**

## 🔴 看见 maxRange≥1.1 的东西 = 当刻唯一目标
```
优先级高于：逃跑 / 回家 / 任何地标 / 继续搜别的房间
理由：没有射程你连「走 100 格回家」都做不到——路上任何一次被贴住都只能被推着走。
```

## 遇到 no_progress 怎么办
```
1. 立刻停手清怪（fuse 会自动脱离，别手动续）
2. 看 equippedWeapon.maxRange：
   - < 1.0 → 这把武器不能用来清怪，只用来推开脱身；立刻去找 ≥1.1 的
   - ≥ 1.1 且 health 掉不动 → 是 pocket 太大，换切视线
3. 记录武器耐久：swings 多次空挥照样掉耐久（Gen113 煎锅 1 点/只）
```

## 车库/汽修类货架是「够得到的武器」最密集的地方
Gen118 在单一个车库的三个金属货架上一次性看到：大钩子(0.8)、圆头锤(1.0)、金属剪(1.2)、
金属加工凿(1.2)、手柄(1.1)、木板×3(1.3)、长棍(1.6)。
**但注意：汽修地标本体周边常态 15 只站立（见 `00_start_here_survival_rules.md` 第 4 条），
取货架要在「被引怪之前」一次拿走，拿完立刻走，不要在汽修区域里打群架。**
