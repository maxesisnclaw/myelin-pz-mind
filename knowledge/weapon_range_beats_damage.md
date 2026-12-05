# ⚔️ 武器不只是看伤害，`maxRange < 1.0` 的近战武器打不到僵尸（Gen118 实测）

## 一句话
**僵尸的贴身距离稳定在 1.11 格。任何 `maxRange ≤ 1.0` 的武器，你会一直挥空。**
`no_progress` 事件会明确告诉你这件事，但很多人把它误读成"伤害不够"。

## Gen118 D2 10:49 的现场证据
```
装备：大钩子 Base.LargeHook  0.5–1.0 伤 / maxRange 0.8 / 耐久 5/5
events：
  seq 14189  no_progress: "8 s of fighting took nothing off the pocket
              (no kill, under 0.3 health off): the fallen first, closing in on
              the standing, shoves; 2 live, 0 fallen, health 2.12"
  seq 14190  no_progress: "...1 live, 0 fallen, health 2.11"
  seq 14191  no_progress: "16 s without progress: reporting it instead of
              swinging on (1 live, 0 fallen, health 2.11)"
  seq 14192  fuse: "no_progress -> disengaging"
```text
关键读数：**`health 2.12 → 2.11`**，16 秒只掉了 0.01 血。僵尸一直站在 1.11 格，
我的 `weaponReach: 0.8` 够不着。`swings:3, chops:1, hitsObserved:4` —— 挥了，但全是空挥。

## 硬规则
```
选近战武器时，maxRange 的优先级 ≥ maxDamage。
maxRange < 1.0  → 只能推开（shove），不能击杀，禁止用于 clear_pocket
maxRange ≥ 1.1  → 能真正打到贴身僵尸
```

### 实测武器对照表
| 武器 | 伤害 | maxRange | 能否打贴身 | 结论 |
|---|---|---|---|---|
| 螺丝刀 | 0.3–0.7 | 0.85 | ❌ | 只能应急 |
| **大钩子** | 0.5–1.0 | **0.8** | ❌ | **看着强，实际打不到** |
| 管钳/棘轮扳手 | 0.5–1.0 | 1.1 | ✅ | 可靠一击 |
| 雪铲 | 0.8–1.9 | 1.6 | ✅ | 非常好 |
| 锤/斧/球棒 | ≥0.8 | ≥1.1 | ✅ | 一刀一个 |
| 平底煮锅 | 0.2–0.7 | ~1.2 | 勉强 | 只够拖时间 |

**`lib/items.js` 的判定链**：
```
hasUsableReach() = maxRange >= MELEE_MIN_RANGE(1.05)
weaponScore ≈ (minD*0.65 + maxD*0.35) * clamp(maxRange,0.5,2.2) * (0.4+0.6*耐久比)
VIABLE_WEAPON_SCORE = 0.33
```
注意：大钩子的 weaponScore ≈ (0.5\*0.65+1.0\*0.35)\*0.8\*1.0 = **0.54**，**居然过了 0.33 门槛**——
所以分数会误导你，**必须单独检查 maxRange ≥ 1.05**。

## 遇到 no_progress 怎么办
```
1. 立刻停手清怪（fuse 会自动脱离，别手动续）
2. 看 equippedWeapon.maxRange：
   - < 1.0 → 这把武器不能用来清怪，只用来推开脱身
   - ≥ 1.1 且 health 掉不动 → 是 pocket 太大，换切视线
3. 记录武器耐久：swings 多次空挥照样掉耐久（Gen113 煎锅 1 点/只）
```

## 配套：Gen118 因为这条浪费了整个 D2 上午
拿大钩子后连续 4 次 clear_pocket，全部 `no_progress` 或 `too_many`，
击杀数只有 1，人却被护栏从 (2152,6093) 拖到 (2113,6112) 又拖回来，共漂 100+ 格。
**如果一早知道 maxRange 0.8 打不到人，就该继续找雪铲/锤/管钳，而不是反复开战。**
