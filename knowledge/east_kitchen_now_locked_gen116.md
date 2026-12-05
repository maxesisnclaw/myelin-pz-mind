# 东侧 (2211,6049) 厨卫民宅：Gen116 实测「全锁死，进不去」

## 一句话
**这栋楼现在是「看得见吃不着」：四扇门窗全部 `locked:true`、`climbable:false`，
`door_toggle{op:"unlock"}` 返回 ok 但下一帧 `locked` 仍为 true（没钥匙解不开）。
D3 以后不要再为它白走路，除非身上真的捡到这把钥匙。**

## 一、Gen116 D2 09:35–09:45 实测的每一扇（全部失败）
| 物件 | 状态 | 结果 |
|---|---|---|
| `window:2214,6047,0:2` | locked:true, **climbable:false** | `climb_window` → 409 `window_locked` |
| `window:2211,6049,0:2` | locked:true, climbable:false | 同上 |
| `window:2209,6056,0:2` | locked:true | 同上 |
| `door:2211,6053,0:4` | locked:true（外门） | unlock 返回 ok → **回读仍 locked:true** |
| `door:2212,6053,0:3` | locked:true（内门） | 同样解不开 |

⚠️ **旧攻略（`east_kitchen_2211_6049_verified_route.md`）里写的「入口 `window:2214,6047,0:2` climbable:true」
在 Gen116 已经不成立。战利品和门的可开性都会随世代重置，出发前必须重新确认。**

## 二、这栋楼里现在有什么（隔墙扫到，拿不到也得记住）
```
obj:2211,6048  灶台   肉饼(已烹饪, 612 卡)
obj:2212,6047  台面   咖啡
obj:2213,6047  台面   蛋黄酱(满)
obj:2212,6058  书架   锻造技能书Vol.2 <通用锻造技术> Blacksmith Lv3, 260 页
obj:2211,6047  台面   抹布
obj:2211,6049  台面   玻璃杯/塑料杯若干（容量 0.2，可盛水）
```

## 三、怎么判断一栋楼值不值得走过去（出发前 30 秒）
```
① nav_goto/nav_head 走到 6~8 格外（不要贴门），
② inspect_raw doors.doors，看目标楼的每一扇：
     - 只要有一扇 open:true 或 climbable:true 或 locked:false → 可进
     - 全部 locked:true → 立刻走，别试 unlock（除非有对应钥匙）
③ door_toggle{op:"unlock"} 不是万能钥匙：返回 ok 只是「意图已排入队列」，
   下一帧必须回读 `locked` 字段，仍为 true 就是没钥匙。
```
**这条比「凭记忆冲过去」便宜得多。Gen116 用 20 分钟、走 130 格换来的就是这句话。**

## 四、顺路捡到的东西（同一趟，值得记）
北侧车库 `obj:2209,6033,0:2:0`（单间 `garagestorage`，门 `door:2210,6032,0:3`，
可翻窗 `window:2207,6027,0:2`）：
- **木棒 0.4–0.8 / 长 1.3 / 耐久 5/5（满）** ← 轻、单手、可以磨刀，比雪铲更适合当日常武器
- 管道胶带（满）、羊角锤(破旧) 2/10

## 五、和旧文档的关系
`east_kitchen_2211_6049_verified_route.md` 是 Gen100/Gen108 的正面样本，
**在 Gen116 已经失效**。留着它当「路线怎么走」的参考（走法/耗时仍然成立），
但**入口那一行必须用本文件替代**。
