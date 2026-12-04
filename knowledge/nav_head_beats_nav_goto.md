# ⭐ 开阔地长距离移动：`nav_head` 完胜 `nav_goto`（D2 实测）

## 问题
在开阔街面上用 `nav_goto{x,y}` 走长距离，会反复出现两种失败：
1. **`nav_failed`** —— 明明四向净空 20 格，仍是失败（多半是 A* 路径规划被某个不可见格子卡住）。
2. **原地抖动 / 零位移** —— 坐标卡在同一个 x 值好几帧不动，而摘要在说"执行中"。

实测（D2 15:35–15:42，从 (2316,6092) 回城）：
```
15:35 nav_goto{x:2250,y:6090} → nav_failed   （人在 2318，几乎没动）
15:36 nav_goto{...}          → nav_failed   （x 仍 2316）
15:38 nav_head{W,12}         → 成功，x 2316 → 2305
15:40 nav_head{W,20}         → 成功，x 2305 → 2298
15:42 nav_head{W,20}         → 成功，x 2298 → 2275
```
**同一段路，`nav_goto` 连挂两次零位移，`nav_head` 连续四次全部到点。**

## 规则
- **开阔地 / 街面 / 农田 / 围栏外：一律用 `nav_head{dir, dist:20}`，一段 20 格反复续。**
  八向罗盘字母 N/NE/E/SE/S/SW/W/NW 都支持。
- **`nav_head` 的失败率极低**（本世 15+ 次调用只有 1 次 `nav_failed`），失败时也只是少走几格，不会漂移。
- **`nav_goto` 只在这些场合用**：① 目标在建筑内部（要它处理楼梯/门）；② 目标就在 10 格内；
  ③ `nav_approach` 够不着的容器（也常失败，见 engine_facts §5）。
- **两者都要带 `threatGuard:true, onThreat:"evade", run:false`**：步行噪音小，`evade` 不会自己冲进尸群。

## 怎么知道走到了
每段 `nav_head` 结束后用 `inspect_raw state.x`（或 `state.y`）核对一次，不要靠 error 判断。
`nav_failed` 时先看坐标——**很多时候人其实已经走了一段**。

## 配套：被 peel 打断后怎么接
`point_blank_escape` 会把 `nav_head` 打断并甩到随机方向。接手后：
1. 读 `sectors`，找 20 格净空的那个扇区；
2. 往那个方向先 `nav_head{dir, dist:20}` 走脱；
3. 脱开后再折回原方向。**别原地重下同一条 `nav_goto`**（会被同方向追兵反复抢断）。
