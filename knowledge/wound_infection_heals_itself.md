# 伤口感染会自己好：换干净绷带 + 睡觉，一天痊愈（Gen110 D4 实测）

## 一、症状长什么样

抓伤后没及时换绷带，第二天出现：
```
伤情:未包0 流血0 脏绷带1 部位[Head(脏绷带)]
痛96%
```
`state.injuries` 里：
```json
{"part":"Head","bitten":false,"scratched":false,"cut":false,
 "bandaged":true,"bandageDirty":true,"woundInfected":true,
 "pain":1.18,"health":100}
```

**关键区分**：
- `woundInfected: true` = **普通伤口感染**（脏绷带捂久了），可以治好。
- `bitten: true` + 感染 = 僵尸化，那才是真死。
- 疼痛飙到 80~96 是感染期的正常表现，**不是**新伤害，血量并没有真的掉。

## 二、治法（本世实测有效，且屋里什么药都没有）

1. `care_self{action:"first_aid"}` → 换掉脏绷带（敷料 6→5）。
2. 躺床上睡，让时间推过去。
3. 大约一个游戏日后复查：
```
{"part":"Head","bandaged":true,"bandageLife":2.24,"bandageDirty":false,
 "woundInfected":false,"pain":0,"health":100}
```
**感染消失、疼痛归零。** 期间血量从 100% 掉到 94%，之后自行回升。

**结论：没有消毒剂/抗生素也能治，只要①敷料是干净的 ②有床可睡。**
不要为了找药跑出门——带感染的身体跑出去才是真危险。

## 三、预防：绷带一脏就换

`bandageDirty: true` 就是感染的源头。**只要还剩 2 条以上干净敷料，看到"脏绷带"就别拖**，
下一件事就是 `care_self{action:"first_aid"}`。这一条代价 5 秒，省下的是 90+ 的疼痛和一整天。

## 四、连带教训：`panic_blocks_sleep` 的真正来源

这次一整夜反复 `panic_blocks_sleep`，一开始我以为是"恐慌自然波动"，其实来源有三条，
而且**关门窗后能明显改善**：

| 恐慌来源 | 处理 |
|---|---|
| 同栋楼里的**卡墙尸体**（`pocket.live:false` 但 `standing:1`，一直在 3~4 米） | 换到屋子另一端睡，把距离拉到 7 格以上 |
| 外门开着，能看见外面 12 只僵尸 | `door_toggle{op:"close"}` 关上外门 |
| 墙外一群僵尸（wall 外 12 只） | 关门窗 + 拉远距离，别硬睡 |

**把这三条都处理掉之后，sleep 立刻就被接受了。** 硬睡只会浪费一整晚。
