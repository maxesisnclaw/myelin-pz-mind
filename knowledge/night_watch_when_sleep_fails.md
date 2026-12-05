# 夜深关在屋里睡不着时该干什么（Gen116 实测）

## 一句话
**疲劳 < 15% 时 `sleep` 一定返回「现在还睡不着」；这时候不要反复发 sleep（会连续撞 409 空转），
把 21:00–07:00 这段死时间拿去做三件有长期收益的事：读书涨技能 / 磨刀 / 整理背包。**

## 一、判据：为什么睡不着
```
sleep 返回 accepted 但 isAsleep 始终 false，且 [现场] 的「疲」在 0~10%
  → 不是被僵尸/恐慌挡（那会写 panic_blocks_sleep / pain_blocks_sleep）
  → 纯粹是「不够累」。白天睡过 3 小时（疲 21%→4%）最容易出现。
```
Gen116 D1 白天睡了两次共 6 小时，到 20:39 疲 0%，之后整夜 `sleep` 全部无效，
21:00–23:00 反复发 sleep 只是在原地烧时间。

## 二、有效的替代动作（按价值排序）

### 1. 读技能书（最高价值）
```
interact_menu{kind:"item", itemId:<书>} → 找 path 里的「阅读」
interact_invoke{path:[3], expectFn:"ISInventoryPaneContextMenu.onLiteratureItems"}
```
- 进度看 `state.currentActions[0].progress`（0→1），一本约 25–30 分钟游戏时间。
- **技能书（`Base.SmithingMag5` 之类）读完解锁配方；普通小说/宣传册/报纸无技能收益，别浪费夜晚。**
- 夜里读书**必须有光源**：先开 `light_switch`（`fixtures` 里 kind:"light_switch"，state 写「灭着」就点开）。
  没光源读不了（见 `dark_room_blocks_reading_and_ui_rules.md`）。

### 2. 磨武器（次高价值）
```
interact_menu{kind:"item", itemId:<厨房刀/斧>} → 「磨利刀刃」path
```
- **只对「刀刃」类有效**（厨房刀、斧、砍刀）。**钝器（雪铲、扳手、锤子）菜单里没有这一项**，别白找。
- 磨完回读 `state.inventoryWeight` 与武器 condition 确认。

### 3. 整理背包 / 把重物塞进挎包
```
transfer_item{ itemId, from:"inventory", to:"inv:<bagKey>" }
```
- 包内享 50% 减重；把备用武器、磨刀石、多余布条全塞进去，把身上负重压到 70% 以下。
- **注意：整理只在室内做（第 1c 条）。**

### 4. 快进
`ui_action{action:"set_speed", speed:4}`。实测 4 倍速下一分钟只推进约 5 分钟游戏时间，
**靠它熬整夜非常慢，只适合补最后一段。**

## 三、不要做的
- ✗ 反复发 `sleep`：疲劳不够时每次都是空转，还占着 intent。
- ✗ 夜里出门：黑暗中视野差、噪音传得远，且违反了「14:00 后不追目标」。
- ✗ 在单间房熬夜：仍然是笼子（第 20 条）。

## 四、白天的正确睡法（从源头避免这件事）
```
困了就在白天睡，但不要「睡到疲劳归零」——
疲 15~25% 时睡 2~3 小时，正好把夜晚留到真正的深夜。
```
Gen116 D1 的教训：白天两次睡到疲 0%，夜里只能读书熬到天亮。
