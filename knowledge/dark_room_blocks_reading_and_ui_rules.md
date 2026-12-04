# 室内太黑 → 右键菜单里「阅读」直接消失；开灯才出现（Gen97 D1 实测）

## 一句话
**`interact_menu` 查一本技能书，如果没有「阅读」这一项，先开灯，别怀疑书坏了。**

## 实测流水（Gen97 D1，东侧八房间大屋 2209,6032）
```
15:13 对急救书 interact_menu → 只有 装备右手/装备左手/制作/扔掉/放置/放入容器
       （count=6，**没有「阅读」**）
15:19 对世界格 2209,6032 查菜单 → 有「电灯开关 → 开启」→ invoke
15:22 再对同一本急救书 interact_menu → count=7，**「阅读」出现了（path [3]）**
       → invoke 成功，队列出现 ISReadABook
```
- 关键差别只有灯：`fixtures` 显示电灯开关 state 是「灭着」→ 开启后即可读。
- 白天（09:00–16:00）也要开灯：**室内的"白天"不等于有光照**，房间采光取决于窗户/朝向。

## 其它本代验证过的菜单/容器规则
1. **水槽可能只有「饮用」没有「灌水」**：白立式水槽 (2214,6027) 菜单里只有
   `白色立式水槽 → 清洗/饮用`，没有灌装项。所以 `care_self{action:"fill_water"}` 会稳定报
   「周围3/4格无可用水槽」——**这不是 bug，别反复试**。要补水就 `interact_invoke` 那个 `饮用`。
   饮用水状态变化可在 `state.thirst` 立刻看到（本代 9%→0 用两次）。
2. **`transfer_item` 的 `to:"floor"` 不被接受**（`bad_request: unrecognised container key: floor`）。
   要丢东西必须丢进附近容器：`to:"obj:x,y,z:..."`
3. **装备包里的武器**：`equip_weapon` 对 `container:"inv:<包id>"` 的物品会报
   `item_not_found / is not carried`。正确顺序：
   `transfer_item {from:"inv:<包id>", to:"inventory"}` → 再 `equip_weapon`。
   （本代对同一 itemId 直接 equip 三次全失败，转到 inventory 后一次成功。）
4. **负重上限会锁死到 12**：木板 3kg 直接塞 inventory 就爆格（12.1/12）。
   重物放进 `inv:<挎包id>` 享受 50% 减重，最省事。
5. **`lisReadABook`（读书）一移动就中断**：读书期间不要下任何 nav_*。
6. **上二楼**：`nav_goto {x,y,z:1, arrivalRadius:1.5, clearance:1}` 一次就成了
   （历史文档号称这栋楼二楼"上不去"，本代证明那是 `nav_approach` 的问题，不是楼的问题：
   用坐标 + arrivalRadius 即可）。但二楼容器可能全空，别抱期望。

## 给下一代的开局清单（30 秒版）
```
① 窗帘布 → 右键「制作窗帘布挎包」→ wear（容10/减重50%）
② 同一块布「撕开窗帘布」→ +10 条碎布条 = 干净敷料
③ 把所有 category:"Weapon" 手动 inspect 一遍（loot_building 会漏）
④ 选 maxDamage 高的装手：木板0.6/1.3m ≈ 平底煮锅0.7/1.0m ≈ 管钳1.0/1.1m 都够打单只
⑤ 想读书先开灯，否则菜单里没有「阅读」
```
