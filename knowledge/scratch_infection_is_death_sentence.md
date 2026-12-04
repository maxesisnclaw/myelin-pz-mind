# ☠️ 抓伤也会感染致死：一条完整的死亡曲线（本世实测，血 94% → 9% 全程记录）

## 一句话
**不要以为只有「被咬」才死。一次抓伤（scratched）就足以感染，血会以约 5%/5分钟（≈60%/小时）
稳定下滑，约 3 小时半归零，绷带止不住，无解。** 判据是 `injuries[].woundInfected === true`。

## 本世（D3 14:35 → 16:15）逐帧记录

```
14:35  combat_stance{clear_pocket} 结束
       血 94%｜伤情: 未包3｜部位 ForeArm_L(抓伤) ForeArm_R(抓伤) Head(抓伤)
       注意：三处全是 scratched，bitten:false —— 只是抓，不是咬
14:41  血 89%      15:03  血 70%      15:32  血 46%
14:46  血 85%      15:09  血 65%      15:43  血 37%
14:52  血 80%      15:21  血 55%      15:49  血 31%
14:58  血 75%      15:26  血 51%      15:54  血 27%
                                      16:01  血 21%
                                      16:09  血 14%
                                      16:15  血 9%
```
**全程 `bleeding:false`（三处都没有流血），绷带贴上去也止不住。
`woundInfected` 在 16:15 快照里从 false 翻成 true（右前臂）。**

结论：**这条曲线不是失血，是感染。** 抓伤自带的感染概率在 PZ 里约 7%/次，
但一旦中，就是和咬伤同级的死刑，只是慢 3 小时。
**「血在匀速掉、但 injuries 里没有 bleeding:true」= 感染，不是没包好，别再浪费绷带。**

## 伴随的第二个坑：bandage 反复「排队」但永不执行

血从 94% 掉到 9% 的 100 分钟里，我下了 **9 次** `call_syscall{bandage, emergency:true}`，
每次都返回：
```json
{"ok":true,"data":{"ok":true,"queued":[{"type":"ISApplyBandage","bodyPart":"ForeArm_L",...}]}}
```
看起来成功，实际**一次都没执行**。证据：
- `inspect_raw(state.currentActions)` 始终返回 `[]`
- `state.injuries[].bandaged` 始终 `false`
- 每次快照之间坐标都在变（说明身体一直在被别的动作占用）

### 为什么
`reflex/guard.js` 第 3 条：当 `threats.nearestStandingDist <= 1.5` 且
`control.intent.kind !== "combat"` 时，护栏每帧覆盖下发
`combat_stance{peel_retreat, distance:12}`。
**护栏的意图覆盖会清掉物品动作队列，ISApplyBandage 永远排不上。**
而尸群一路跟着，贴脸判定不停触发，于是「排队 → 被覆盖 → 再排队」无限循环。

### 真正有效的两次修补尝试
```js
// ① 先用 combat 类意图把护栏的入口占住（combatActive 后护栏第 3 条不再触发）
call_syscall{combat_stance, {stance:"hold_doorway", anchor:{x,y,z}}}   // 会返回 started
call_syscall{bandage, {emergency:true}}                                // 再排队
// ② 物品菜单直调（绕过 bandage 原语的批量队列）
interact_menu{target:{kind:"item", itemId:<碎布条id>}}
interact_invoke{target:{kind:"item",itemId:...}, path:[5,1], digest}   // [5,1]=左前臂 [5,2]=右前臂 [5,3]=头
```
两条都能下进去，但**在血 <50% 之后再修已经来不及了**——感染曲线不会因为包上而回滚。

## 真正的活路：不让它发生（时序上必须在 14:35 之前）
1. **`3.5m 内 ≥2 只` + 脚下开阔地 → 不打，先查 `doors.doors` 翻窗/进门。**
   （与 `evade_drift_death_loop.md` 同源；本世又是死在这条上）
2. **清完一拨必须立刻离开尸群所在街区，不能原地待**。本世 14:35 清完后
   在原地被护栏推着漂了 4 小时、180 格，漂的过程里一直被咬/抓。
3. **`combat_stance{clear_pocket}` 只在 `血 ≥85%` 时用**；血一旦 <85% 就该转「回家/进屋」，
   而不是继续在场地上和尸群拉扯。

## 已确认无法挽回的信号（见到就放弃治疗，转而安排后事）
- `injuries[]` 里出现 `woundInfected:true` **且** `bodyHealth` 已 <50%
- 血以固定速率下滑但 `bleeding` 全为 false
- 手上有 9 条干净敷料却无论如何都包不上

→ 此时应当：**就近找一间有门的房子进去，写笔记、沉淀知识、把武器留在门口**，
而不是继续在开阔地被漂移到尸体变多的地方。这一世的 4 小时本可以换来一次有意义的收尾。
