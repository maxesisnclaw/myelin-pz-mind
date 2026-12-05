# 室内战斗陷阱：贴脸撤离会把你「拖出屋」

## 现象（D3 深夜血泪实证）
夜里在二层据点读书，一只僵尸摸进屋贴到 1 米。4Hz 护栏自动触发
`point_blank_escape → combat_stance(peel_retreat)`，而 peel_retreat 在室内的事件是
`exit_route: walking out through the nearest way out` —— **它会带着你往最近的出口走**。
结果：人从二楼卧室一路被「撤离」到 z0 门厅、再到街上，然后街上的追兵继续触发
新的贴脸撤离，形成**连锁漂移**：位置从 (2152,6093) 一路漂到 (2235,6118)，整整 85 格，
中途还被同一只僵尸反复贴身，疼痛涨到 31%（虽无破皮）。

## 对策（按优先级）
1. **进屋立刻关门**。本人据点 z1 有一扇门 `door:2154,6086,1:5` 会被导航自动打开后不关，
   夜里必须手动 `door_toggle{op:"close"}`；z0 的 `door:2150,6093,0:3` 同理。
   门关上后，室内僵尸来源几乎为零，sleep 才真安全。
2. **室内遇敌不要用 peel_retreat / evade**。自己在开战前抢先用
   `combat_stance{stance:"clear_pocket", anchor:{x,y,z}, params:{maxEngaged:2, noRetreat:true}}`，
   带 anchor 就不会被拖到别的楼层/出口。
3. 如果已经被护栏接管撤离：**不要用指令覆盖**（会得到 stale_turn_vs_active_guard），
   直接输出纯文本交回控制权，等它 peeled / release，再看现场补救。
4. 有僵尸「卡在墙里」(pocket 显示 walled:1、live:0) 时它会反复触发贴脸撤离但打不到你。
   这时**不要在原地绕**，直接 `nav_goto` 走到房子另一角或楼上，脱离触发半径。

## 副产物教训
- 武器耐久在混战中会耗尽：马桶塞 3/3 打了几只就裂成「木棒(断裂)」。
  打之前留好备用武器，别赤手。
- 读书期间被战斗打断，书页进度会保留（木工书 108/220 → 打完后接着读），
  但**重新阅读必须再走一次 interact_menu → interact_invoke 的「阅读」路径**（digest 会变）。
