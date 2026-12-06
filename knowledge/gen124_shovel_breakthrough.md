# Gen124 实证：铁锹清群 + 追杀循环破解 + 学校/废车场侦察结论

（D1–D3，10 杀，仍活着；本 seed 出生点 2152,6092）

## 一、最要命的一条：贴脸追击别逃，直接对拼
护栏的 `point_blank_escape` 会在僵尸进 1.6m 时自动 peel_retreat。
**但如果那只僵尸一直跟（速度和你步行差不多），逃 = 无限 peel 循环**，实测被拖 15 分钟以上、位置乱漂、还可能撞进更大尸群。

正确做法：
```
combat_stance{ stance: "clear_pocket", params: { maxEngaged: 1, standGround: true } }
```
`standGround: true` 才会停住正面打。血 100% + 铁锹 + 只有 1 只时，这一步稳吃。
（Gen124 D3 12:02 和 12:40 各用一次，都是几秒解决；之前逃了 15 分钟没解决。）

判据：`equippedWeapon.maxRange >= 1.5` 才值得正面对拼；否则还是跑。

## 二、学校（x2033–2080, y6170–6200）实地结论
- 房间：bathroom/bedroom/breakroom/cafeteria/cafeteriakitchen/elementaryclassroom/elementaryhall/empty
- **同栋隔墙常驻 11–12 只**，搜刮必被打断
- 有食物（cafeteria + 厨房）、手电筒、橡皮擦；**没找到大背包**
- z0 goodBed `bed:2063,6183,0:2`
- **学校南侧 x2060–2140 / y6170–6260 是超密集尸群区**，D3 上午连续 3 次贴脸撤离也没能穿过去。白天不要横穿这一带。

## 三、废车场/汽修（junkyard）——本 seed 全部是空场
地标 value 写着"工具、千斤顶、电池与车钥匙"，但实际：
- zone4 (2277,6130)：纯露天堆场，**零容器**，只有低栅栏
- zone5 (2328,6044)：整栋楼只有一间 **bathroom**，台面上两个手电筒+橡皮擦+纸
- 判断法：`state.buildingRooms` 只有 1–2 项就是单间小房；不要为了地标 value 白跑 100 格

## 四、背包容量是 D1–D3 的真正瓶颈
- 初始装备常是 `Bag_SheetSlingBag` capacity **10**、负重上限 **12**
- 学校/民宅翻遍没找到大包 → 拿不到大包就**只能靠"家里囤货"**：把食物/敷料/工具存进据点容器，出门只带必需品
- 出生屋厨房台面是最方便的囤货点（东西扔台上不会丢）

## 五、家里水槽要手动喝
`care_self{action:"fill_water"}` 在本 seed 出生屋厨房判不出水槽（radius 3 内无可用源）。
改用原生菜单：
```
interact_menu{target:{kind:"world", x:2159, y:6088, z:0}}
  → path [1,2] 饮用         (解渴一次到位，渴直接归零)
  → path [1,3,1] 灌塑料瓶   (储备干净水)
```

## 六、疼痛飙到 90% 的元凶 = 脏绷带
D2 14:05 疼痛从 1% 跳到 97%，`state.injuries` 显示同一个 Head 抓伤。
换干净敷料（`care_self`）后疼痛立刻归零，**不是感染扩散**。
推断：绷带 `bandageDirty` → 疼痛暴涨。看到 pain 陡升先查 injuries 的 bandageDirty，别急着吃止痛药。
