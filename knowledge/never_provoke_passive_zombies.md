# ⭐⭐ 绝不要主动去"激活"僵尸 —— 本世最贵的一次犯错

## Gen105 D2 10:48–11:17 的完整实测

```
10:28  在 livingroom(2152,6089)，楼内 2 只僵尸在 4.2/4.3m，targetsPlayer 全 false
10:48  下到 z0 客厅，血满体满，心想"清掉据点隐患"
10:50  combat_engage{mode:"clear"} → 返回 "clear_pocket 完成(calm)：击杀 +0"
       ↑ 判 calm：被动僵尸不进入交战，护栏根本不出手
10:54  我主动走到 (2155,6089) 想"贴近激活它们"
       → 距离变 1.4m / 1.9m
       → 4Hz 护栏立刻启动 point_blank_escape，南撤 12 格
10:54  我的 combat_engage 指令被拒：stale_turn_vs_active_guard
10:59  (2153,6103) 已在室外，1 只在西北 3.6m 追
11:11  花 12 分钟东移才把追兵甩到 15.8m
11:17  从南窗翻回室内，才恢复安全
```

**代价：18 分钟、两次被顶到室外、零击杀、零收益。而如果什么都不做，那两只僵尸从头到尾都不会追我。**

## 机制
- `combat_stance{clear_pocket}` 只对 **targetsPlayer:true** 的目标生效。
- 被动游荡的僵尸（`targetsPlayer:false`）会让 clear 返回 `calm`，**击杀恒为 0**。
- 但只要我**走近到 2m 内**，护栏的 `point_blank_escape` 会先于任何指令触发——
  于是"我想打它"变成"我被推出去"。

## 判据：什么时候该打，什么时候绝对别碰
```
✅ 该打：targetsPlayer:true 且距离 3–8m 且血满体满 武器≥0.5 → combat_engage{clear, maxEngaged:1}
❌ 别碰：targetsPlayer:false（被动游荡）→ 清不掉，只会白招 peel
❌ 别碰：同栋隔墙、不追人、不挡唯一通路 → 它就是个摆设，绕开走
❌ 别碰：已经贴到 <2m → 护栏只会跑，任何战斗指令都会 stale
```

## 直接推论：室内被动僵尸的正确处理是「不管它」
Gen105 那两只在厨房/浴室区待了一整上午，我照常吃饭、喝水、洗手、上楼睡觉——
**它们一次都没有咬我**。反倒是我想清它们的那 6 分钟把据点搞乱了。

**⇒ 「据点里有僵尸」不等于「据点危险」。危险的是 targetsPlayer:true。**
**⇒ 判断据点是否安全，只看这一条：`威胁:室内安全(墙外N只)` 且 pocket 0站0活。**

## 与其它文档的关系
- `peeled_drift_and_clear_first.md` 的 A 段说"有追兵先清干净"——**前提是它已经追你了**。
  本文补的是另一半：**不要自己去把 passive 变成 hostile。**
- `inner_doors_reopen_themselves.md`：被 top 出门后，回屋第一件事是 close 外门。
