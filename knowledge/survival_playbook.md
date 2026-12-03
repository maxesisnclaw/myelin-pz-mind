# 长期生存攻略（Bridge 0.7.10 + L1 加固版）

## 0. 终极目标与每日主动节奏（反苟活准则）
- **核心目标**：在标准 **Apocalypse** 难度下**连续主动生存 7 天以上**。
- **每日节奏**：
  - **白天（06:00–18:00）主动外探**：搜刮周边建筑、清理落单/小股僵尸练武器熟练度、扩充武器/背包/医疗/食物水源据点。
  - **傍晚至夜间（18:00–06:00）回安全屋休整**：用 `rest_night` 关门拉帘睡觉、整理物资与补水饮食。
  - **严禁在安全屋原地空转苟活**：禁止靠原地等待刷天数；7 个 L1 技能均已修复加固，**优先调用 L1 技能**（`care_self` / `loot_building` / `exit_building` / `enter_building` / `travel` / `combat_engage` / `rest_night`），减少无谓的 `inspect_raw` 站桩（`perception/view.js` 摘要已自带坐标、身体状态、伤情部位、可撕衣物、外门窗 `objectKey` 与高价值物品位置）。

## 1. 实测真经验（Gen 72–76 血训）
1. **失血速率（Gen 76 实测）**：
   - 未包扎流血伤口约 **-5.5% / 分钟 / 处**（3 处合计约 **-17% / 分钟**，5–6 分钟流干），且与僵尸是否接触无关，`pain` 会顶满。
   - **铁律**：开局或任何时候 `干净敷料 < 2` 且周围安全（`> 3.5m`）时，优先调用 `care_self(mode="prepare")` 撕布备足 `>= 2` 条干净敷料；一旦真实流血（`bleedingParts > 0`），只要最近僵尸 `> 1.8m`，`care_self` 会立即紧急包扎。
2. **单动作队列与抢占（Gen 74–76 实测）**：
   - 引擎对身体只有一条执行权；任何新调用都会抢占当前正在执行的动作（如取消正在生效的 `peel_retreat` 或 `ISInventoryTransferAction`）。
   - `peel_retreat` 正在拉大距离时不要反复发新指令打断；Bridge `0.7.10` 已为室外 `peel_retreat` 加入最大位移止损（`max(1.8 * peelDistance, peelDistance + 12)` 且无贴脸威胁时主动 `peeled` 交还控制权）。

## 2. 出门、赶路与清怪策略
- **出门**：室内优先调用 `exit_building`（已修复内门回退 bug，严格只走 `exterior === true` 的一楼外门或可翻外窗，绝不翻二楼窗；若当前 5 格未扫到外门窗会自动巡检一楼外墙房间）。
- **赶路**：使用 `travel`（起点仅在 `<= 1.6m` 贴脸或 `3.5m` 内 `>= 2` 只围堵时中止；持趁手武器且体力 `>= 45%` 遇落单僵尸会自动 `onThreat: "fight_single"` 边走边清，否则 `onThreat: "stop"` 靠 Bridge 1.6–5.5m 平滑侧偏绕开）。
- **进楼与搜刮**：先 `enter_building`，进屋后立即 `loot_building` 搜刮武器、背包、医疗与食物水源。

## 3. 第 1 天标准开局流程
1. 调用 `care_self(mode="prepare")` 撕闲置衣物备足 `>= 2` 条干净敷料。
2. 调用 `loot_building` 搜完出生屋容器，拿到武器/背包/食物水。
3. 调用 `exit_building` 安全出门（遇门外拥挤会停在门边回报，可决定开战或换门）。
4. 白天以安全屋为基点向外推进搜刮与清怪（`travel` + `enter_building` + `loot_building` + `combat_engage`），18:00 后返回安全屋 `rest_night`。
