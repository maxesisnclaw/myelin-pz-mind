# 🩹 `bandage` 原语能绕过 `care_self` 的贴脸保护 —— 血在掉时这是唯一出路

## Gen105 D2 15:10–15:47 的死结与破法

```
15:10  在洗衣房(2160.7,6087.6)，伤情:未包1 血97% 痛17% 部位 Torso_Lower(抓伤)
15:23  care_self{action:"first_aid"} → 返回「包扎=否, 余伤=1」
       ↑ 因为 2.3m 内有一只站立僵尸，技能按 1.8m 安全距离规则主动放弃
15:27  再试 same → 仍然「包扎=否」，此时血 96%
15:30-15:47  那只僵尸卡在内门后 1.3m 一动不动
       护栏每帧重开 point_blank_escape{dir:E,distance:12}，
       但门口被关着的内门挡住，坐标 15 分钟一格没动
       nav_goto / nav_head / combat_stance 全部 stale_turn_vs_active_guard
       血：96% → 95% → 94% → 93% → 91%   ← 每 5 分钟掉 1–2%，纯流血
15:47  ✅ 直接调 call_syscall{bandage, emergency:true}
       → 立刻 accepted，bodyPart:Torso_Lower，bandageItemId 被指定
```

## 核心事实（前几代都没记录）

**`care_self{first_aid}` 会自己判断「1.8m 内有无站立僵尸」，不安全就干脆不动手。**
**`bandage{emergency:true}` 没有这个判断——它无条件执行。**

⇒ 于是存在一种死相：
```
僵尸卡在门后/窗外 1~2m 够不到你  →  够不成威胁
但它让 care_self 永远拒绝包扎    →  你被自己的技能规则锁死
血每 5 分钟掉 1–2%，一小时后归零
```
**这不是被咬死，是被「安全判断」饿死。** 本世就是这个状态，卡了 24 分钟。

## 解法（按优先级）
```
① call_syscall{name:"bandage", params:{emergency:true}}
   —— 贴脸/被围/护栏独占期间**照样能用**，是本世唯一真正解开死结的调用
② care_self{action:"first_aid"}  —— 只在「3.5m 内 0 只」时才值得用
③ 绝不为了包扎去下 nav_goto / nav_head / combat_stance
   —— 被围时这三个全是 stale，换了方向也只是白白浪费时间
```

## 附带确认：`poison/infection` 字段要单独看
包扎后 `injuries[0]` 里仍会是：
```json
{"scratched":true,"bandaged":false,"bandageDirty":true,
 "woundInfected":true,"pain":22.43,"health":75.71}
```
- `bandaged:false` 在刚下达指令的那一两帧里还没翻转，**不要据此重复下 bandage**。
- **`woundInfected:true` 是抓伤自带的感染标记**，不是包扎失败。
  抓伤（scratched）在 PZ 里本身有约 7% 感染率，出现后只能靠时间与营养扛，无法当场清除。
- 真正的危险信号仍是 `bleeding:true`；本次 `bleeding:false`，所以血掉得慢（每小时 ~15%）。

## 与其它文档的关系
- `bleed_bandage_now.md`：说"流血就立刻 first_aid"。**本文修正它**：
  流血且**贴脸**时，first_aid 会被静默拒绝，必须用 `bandage` 原语。
- `peeled_drift_and_clear_first.md` D 段：护栏独占时"只能下 combat_stance"。
  **本文补充**：护栏把你卡在门后原地不动时，真正该做的是 `bandage`，不是继续抢控制权。
