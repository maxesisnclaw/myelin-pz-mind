# 🩸 深伤口（deepWounded）唯一正解：睡觉，不是找针线

Gen114 D2 实测数据，血淋淋的教训换来的。

## 现场

D2 15:17 从 z1 北窗往下翻（想出去探北面），落地后被玻璃划伤：

- 血 100% → **66%**（一次翻窗就掉 34 点）
- `injuries[0]`：`part:"UpperLeg_L"`, `deepWounded:true`, `deepWoundTime:16.76`, `bitten:false`, `infected:false`, `woundInfected:false`, `bandaged:true`, `bandageDirty:true`, `pain:41.35`, `health:49.81`

之后血**匀速下滑**：66% → 63% → 58% → 56% → 55% → 53% → 49%。
每 5 分钟游戏时间掉约 2 点，完全不因包扎而停止。

## 关键判断：这不等于感染

一开始我按攻略第 15 条「匀速下滑 = 感染」判断，但 `woundInfected:false`、`infected:false` 明确否定。
真相是：**深伤口（deepWounded）在未缝合（`stitched:false`）时会持续掉血，脏绷带只是加速。**

`bandage{emergency:true}` 返回 `409 no_wounds` —— 说明「已包住」不等于「已治好」，包扎只能停流血，
止不住深伤口本身的持续掉血。

## 唯一有效的疗法：睡觉

D2 17:06 从 16:01 睡到 17:06（约 1 小时游戏时间）：

- 血 **49% → 83%**（一小时回 34 点，约每分钟 0.57 点）
- 疼痛 29 → 28（几乎不动）

**结论：深伤口在睡眠中会被游戏暂停恶化并大幅回血。睡觉 > 一切其它处理。**

## 操作流程（照抄即可）

1. 深伤口 + 持续掉血 + 已经包扎 → **不要慌，不要出门，不要到处找医药箱**。
2. 回室内最安全的好床（goodBed）。
3. 先解决两个睡眠门槛：
   - `409 panic_blocks_sleep` → 关掉**全部**窗帘（`curtainOpen:true` 的每一扇），必要时关内门。
   - `409 pain_blocks_sleep` → 疼痛 2 级以上会挡睡；吃**安眠药**（`PillsSleepingTablets`，
     右键菜单 path 通常是 [3]「吃药」）强行压过去。
   - `409 unreachable`（no free tile next to bed）→ 换**另一张**床，别死磕同一张。
4. 睡，然后接着睡，直到血回满。中途醒来血若掉了就继续睡。

## 翻窗的代价（必须记住）

同一扇窗，D2 上午翻出去没事，D2 下午翻出去被划成深伤口。**翻窗不是零风险动作。**

- 出门优先找**开着的门**（`open:true` 且 `locked:false`），别贪翻窗。
- 翻窗后立刻 `inspect_raw state.injuries` 核对：有无 `deepWounded`、血掉了多少。
- 翻出去的窗**可能锁上**：D2 15:17 翻出去后想翻回来，得到 `409 window_locked`，
  只能绕到 2.74 米外那扇开着的门才回得屋。**翻窗之前先确认回程入口不止一个。**

## 一句话

深伤口掉血 ≠ 感染 ≠ 要缝合。**回床上睡觉，一小时回 34 点，比任何药都强。**
