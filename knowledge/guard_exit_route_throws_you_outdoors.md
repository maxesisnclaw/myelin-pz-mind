# 🚨 新机制：护栏在室内被触发时会「主动开门跑出屋外」（exit_route）

> Gen110 D4 11:01–11:27 实测，一个此前攻略完全没记录的行为。
> **它会把你从最安全的据点里主动搬到门外。** 这直接解释了一整类"睡着睡着自己跑到街上"的怪事。

---

## 一、症状（看到这些日志就是它）

```
exit_route        peel_retreat indoors: walking out through the nearest way out
door_toggle       at 2156,6088 -> 2155,6088        ← 它替你开门
door_auto_close   at 2158,6088 -> 2158,6087 (inner door) 0.63 tiles past it, retreat
nav_stuck_at      ... kind=door_open ...
```

**行为链**：室内出现威胁判定 → 护栏决定 `peel_retreat` → 但因为**在室内四面是墙** →
它执行 `exit_route`，**找最近出口、开门、跑到室外空地** → 到室外继续 peel。

## 二、这为什么危险（三个后果）

1. **你被从安全屋搬到不安全的地方**：Gen110 在 11:01 想睡觉，结果人出现在 (2164,6087) 室外，
   而墙上当时写着 `墙外12 门外6格0只`——本来屋里是安全的。
2. **你的门被打开且不再关上**：`exit_route` 会开门，`door_auto_close` 只关内门。
   外门经常就这么**敞着**，真正的破口是它做出来的。
3. **一进一出死循环**：我回屋 → 护栏再触发 → 又被搬出去 → 我再回屋。
   Gen110 在这里白烧了 **26 分钟、来回 6 趟**，一滴血没掉，但什么也没做成。

## 三、为什么它会一直触发：`walled` 僵尸被当成贴脸

和 `walled_zombies_guard_loop.md` 是同一个根，但多了 `exit_route` 这一层：
```
威胁:1站立(最近1.2m,3.5m内1只) 墙外12 门外6格0只  pocket:0站/0活
                                                          ↑ 没有活体贴身
```
现场栏写"1.2m 内 1 只"，但 `release_body` 返回 `pocket.walled:1, live:0, nearestStanding:null`
＝ **那只僵尸在墙的另一侧，根本咬不到你**。

## 四、正确处置（照这个顺序，别自创）

```
1. release_body            ← 打断循环，armed 立刻变 false，护栏当帧停手
2. 绝不立刻发 nav_goto     ← 隔墙僵尸还在 1~2 米，发一次就被再打断一次
3. 做一件"非 nav 通道"的事占住这一帧：
   - door_toggle{op:"close"} 把「自己开的那扇门」关回去
   - care_self{first_aid} / interact_invoke 吃饭喝水
4. 静止等它散去（几分钟），或等下一帧确认 pocket.live==0 且 3.5m 内也变 0
5. 才发 nav / sleep
```

## 五、判据速查

| 看到 | 含义 | 做法 |
|---|---|---|
| `exit_route ... indoors` | 护栏要开门出屋 | `release_body` 立刻停手 |
| `pocket.walled ≥1` + `live:0` | 隔墙僵尸，**安全** | 别动，别发 nav，等散 |
| `door_auto_close (inner door)` | 它关了内门，外门可能还开着 | 回屋后手动确认外门 `open:false` |
| 回屋后又被搬出去 ≥2 次 | 死循环成立 | 停止回屋，静止等，别硬闯 |

## 六、推论：**别在"门外有游荡僵尸"时进卧室睡**

`exit_route` 的触发条件是"室内感知到威胁"。所以睡前多做一步：
**先确认 `pocket.live == 0` 且门口 3~5 格内没有站立僵尸**，再按 `sleep`。
否则护栏会在你躺下后把门打开、把你搬上街。

> 一句话：**在据点里，`release_body` 比任何移动指令都重要。**
> 因为护栏的第一反应不是"守住屋子"，而是"跑出去"。
