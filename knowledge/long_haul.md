# 长途穿城：本代（第 61 代）实测有效的走法

> 本文全是**现场实测**，不是推测。凡是与本文冲突的旧注释、旧直觉，一律以本文为准。
> 相关代码：`skills/trek.js`（含第 27 代的 `skipEntrances`）、`lib/travel.js`、`lib/threats.js`。
> 一句话：**赶路和进楼是两件不同的事**；走不动先读扇区，别原地重试；被贴身咬就一次冲刺脱离，别站桩。

## 一、起步：`trek` + `skipEntrances: true`，参数照抄这一组

长距离（> 60 格）一律这样起：

```
skills/trek.js   targetX / targetY = 终点那一格
                 skipEntrances: true      ← 关键，缺它整趟碎成几十段
                 legTiles: 16 ~ 18        ← 实测够稳（nav_head 硬顶 20）
                 maxLegs: 80 ~ 100
                 maxMs:   420000 ~ 480000
```

- **为什么必须 `skipEntrances: true`**：不带它时，`trek` 每段之后都会扫 `sectors` 的
  `doorDist` / `windowDist` / `indoorOutdoorToggleDist`，把 goal 换到沿途某扇门窗上。
  一条 137 格的路就被切成几十段「走 7 格 → 到门口 → 收工」。
  本代实测：目标 137 格的超市，前两次没带这个参数，人被沿途的入口提示反复改写目标，
  **位置一直在原地打转**；带上之后航向稳定、位置一路推进。
- `skipEntrances: true` 只是「本趟不听门口信号」，`trek` 里别的一切照旧（僵尸避让、小跑上限、
  贴墙滑行、赤脚自检、段数与时间预算）。进去之后要进门，换技能（见第五节），不靠 `trek`。
- 其余默认值不用改：`avoidRepeatDir` / `avoidZombies` / `sprintWhenChased` 都留着。

## 二、走不动：先读 `raw.sectors` 的 `blockedBy`，别先换方位

`trek` 报「被墙挡住」或浮字反复说某一脚被挡，第一件事不是原地重试，是读扇区：

| `blockedBy` | 现场含义 | 该怎么办 |
| --- | --- | --- |
| `low_fence` | 矮栏（跨得过去） | **不用绕**。`trek` 每脚都带 `allowHop:true`，让它自己翻；被挡只说明那一格落点不合适 |
| `solid` | 实墙 | **必须绕**。`clearDist` 常常只剩 6~7 格，硬朝那一边走只会一直撞 |

- 判据只看 `sectors[]` 的 `dir` / `clearDist` / `blockedBy` / `firstWallDist`，不要用「看起来空」猜。
- `solid` 的绕法，明确一步：
  1. 按目标方位的**垂直方向**挑一条有 20 格净空的干道（本代实测 E / N / W / S 常有余 20 格净空），
     发 `nav_head{dir, dist:20, run:false, allowHop:true, allowWindow:true}`；
  2. 走完回读坐标，确认真挪了（位移够一半）；
  3. **重新起一趟 `trek`**（新目标还是原终点），而不是原地重发同一个方位。
- 本代实例：往西北被 `solid` 挡在只剩 **7 格**、NW 扇区还压着 **1 只僵尸**。
  处置是先 `nav_head N 20 格`（北面是通的），再以
  `skipEntrances:true / legTiles 18 / maxLegs 100 / maxMs 480000` 重新起 `trek` —— 之后就一路顺了。
- 反例（别做）：同一方位原地重试。位移回读还是 0，纯烧帧。

## 三、徒步被 2~3 只贴身咬住：弱武器绝不站桩，一次冲刺脱离

- 手里的东西先判强弱：**平底煮锅 0.7、餐叉 0.1，都远低于 `lib.canKillHeld` 的 0.9 线**。
  不过线就等于空手，站桩对拼只会掉血（第 13/14 代用 0.4~0.53 的东西站桩，66% → 0，零击杀）。
- 正确动作是**一次** `nav_head{run:true, dist:20}`：本代实测一次就把锁着我的 4 只僵尸甩到
  **17.6 ~ 19.9 米**，生命与伤口 **0 处**，完好。
- 但冲刺是烧耐力换距离，两道上限必须自己压：
  - **`state.endurance` 掉到 0.35 以下立刻改走**（慢走也算换气，喘回来再考虑要不要跑）；
  - 连跑最多 2 段，之后强制慢走一段（`trek` 的 `sprintWhenChased` 内部就是这个上限，手动冲刺别破它）。
- 拉开到 15 米以上不等于甩掉：接着要**切视线**（绕转角 / 进屋关门 / 进灌木），
  再谈继续赶路。空旷街面上一直跑只会把整条街攒到身后（第 49/50 代两代同一种死法）。

## 四、黑盒读数陷阱：`nearestZombies` 里混着 `floor:1` 的僵尸

- `state.nearestZombies` 是**三维距离**换算出来的直线距离，会把二楼的僵尸算进「8~12 米」。
  本代实测：`floor:1`、`distance 8~12`、`targetsPlayer:false`、`meleeReachable:false` —— 根本咬不到人。
- 判据顺序（两条都要看，缺一条就会误判）：
  1. 先看 `zombie.floor` 与 `state.z` 是不是同类；不同层就不该当成贴身威胁；
  2. 再看 `meleeReachable` / `targetsPlayer` / 同屋（`lib.threats.isHostile` 的三条）。
- **不同层且没锁我的，不触发逃跑、不打断赶路**，只当远处的噪声。
  按直线距离慌着跑，等于被一堵楼板吓着往反方向跑掉几十格。

## 五、到地方之后：`trek` 不顶墙，改走门口

- `trek` 停在建筑外侧（真实直线 ≤ 4 格就收工）是**正常结束**，不是失败。
  这时**不要**再拿 `trek` 朝楼里硬顶 —— 那是让「赶路技能」去干「进门技能」的活。
- 交接顺序：
  1. 回读 `raw.doors.doors[]`，按 `locked` / `barricaded` / `climbable` / `exterior` 挑一扇真能过的；
  2. 用 `nav_approach`（或 `nav_goto` 带 `arrivalRadius`）走到门口那一两格；
  3. 门锁着：`door_toggle{op:"unlock"}` → **等下一帧回读 `locked === false`** → 再 `op:"open"`（unlock 是异步落地的）。
     窗要翻：`climb_window`，`climbable:false` 的窗一次都别试；
  4. 进楼之后再交给 `break_in` / `enter_and_loot` / `house_raid` 那套搜刮流程。

## 六、照抄清单（下一步只做这一件）

1. 距离 > 60 格 → `trek + skipEntrances:true + legTiles 18 + maxLegs 100 + maxMs 480000`。
2. 被挡 → 读 `sectors.blockedBy`：`low_fence` 就让它翻，`solid` 就先 `nav_head` 垂直方向 20 格再重起 `trek`。
3. 被 2~3 只贴身、手上不过 0.9 → 一次 `nav_head{run:true, dist:20}`；`endurance ≤ 0.35` 立刻改走。
4. 看到 `floor` 与 `state.z` 不同的僵尸 → 不算贴身威胁，别跑。
5. 到了楼外 → 不再 `trek` 顶墙，改 `nav_approach` + 门/窗技能进门。

## 七、禁止清单

- ❌ 长距离赶路不带 `skipEntrances:true`（会把路切成几十段 7 格，人一直在原地打转）。
- ❌ 被 `solid` 挡住还在同一方位原地重发（位移回读 0，纯烧帧）—— 先横着走 20 格，再重起。
- ❌ 拿平底煮锅 0.7 / 餐叉 0.1 站桩对拼（远低于 0.9 线 = 空手）。
- ❌ 连着冲刺把耐力烧到 0（0.35 就是这条线，下面是慢走）。
- ❌ 把 `floor:1`、`targetsPlayer:false` 的僵尸当成贴身威胁（被判据骗着逃几十格）。
- ❌ `trek` 停在楼外之后继续用 `trek` 往里顶（进门是另一件事）。
