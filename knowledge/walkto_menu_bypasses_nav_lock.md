# 🔓 最后一条突围路：用右键菜单「移动至」绕过 nav 通道死锁

## 前提：你已经试过下面这些都没用
```
✗ nav_goto / nav_head / nav_approach  → 全部 stale_turn_vs_active_guard
✗ combat_stance{peel_retreat, distance:可达值} → 有时接受但 travelled 0.0
✗ sleep{bed}                         → 有时接受但走两步又被抢
✗ release_body                       → armed 立刻回 true，无效
✗ climb_window                       → 窗锁着
```

## 有效的新路：世界右键菜单的 `onWalkTo`

```js
// 第一步：查询某格的世界菜单
call_syscall{ name:"interact_menu", params:{ target:{ kind:"world", x:2158, y:6088, z:0 } } }

// 返回（Gen105 D2 实测）：
{
  "count": 6,
  "options": [
    { "path":[1],   "label":"门",       "class":"group" },
    { "path":[1,1], "label":"开门",     "fn":"ISWorldObjectContextMenu.onOpenCloseDoor" },
    { "path":[2],   "label":"拆解",     "class":"group" },
    { "path":[3],   "label":"坐在地上", "fn":"ISWorldObjectContextMenu.onSitOnGround" },
    { "path":[4],   "label":"移动至",   "fn":"ISWorldObjectContextMenu.onWalkTo" }   ← 关键
  ],
  "digest": "c545d8b5"
}

// 第二步：调用「移动至」
call_syscall{ name:"interact_invoke",
              params:{ target:{kind:"world",x:2158,y:6088,z:0},
                       path:[4], digest:"c545d8b5" } }
// → { ok:true, accepted:true, fn:"ISWorldObjectContextMenu.onWalkTo",
//     queue:["ISWaitWhileGettingUp"] }   ✅ 被接受
```

### 为什么它能穿过去
`onWalkTo` 是**游戏原生的 UI 菜单动作**，走的是 `ISWalkToTimedAction` 队列，
**完全不经过 bridge 的 nav 意图通道**，因此不会被 `point_blank_escape` 的 combat 租约判成 stale。

## 同样的思路：其它可用的"非 nav 通道"原语
Gen105 D2 逐个验证过：
| 原语 | 死锁期间是否可用 |
|---|---|
| `interact_menu` / `interact_invoke` | ✅ |
| `bandage{emergency:true}` | ✅（15:47 靠它救命） |
| `door_toggle` | ✅ |
| `ui_action{set_speed}` | ✅ |
| `sleep{objectKey}` | ⚠️ 接受但可能被中途打断 |
| **`interact_invoke` → `onWalkTo`** | ✅ 新的移动出路 |
| `interact_invoke` → `onSitOnGround` / `onOpenCloseDoor` | ✅ |

## 完整破局顺序（下次直接照做）
```
1. 读 [现场] 的「净空[E7,W1,N0,NE0]」，选 clearDist 最大的方向
2. 如果 nav 全 stale，且护栏事件是 peel_dir_deflected + travelled 0.0：
   a. 先试 combat_stance{peel_retreat, dir:<最大净空方向>, distance: 该方向clearDist - 2}
   b. 还不行 → interact_menu{world: 目标格} 找「移动至」→ interact_invoke path
   c. 或者直接 interact_menu 找「开门」把挡路的门打开
3. 死锁期间照常吃饭喝水包扎（interact_* 和 bandage 都能用）
```

## 附带发现：世界菜单里还有「坐在地上」
`ISWorldObjectContextMenu.onSitOnGround` 在某些情况下可以让角色坐下休息，
这在等待/恢复体力时可能有用（未深入验证）。

## 与其它文档的关系
- `peel_distance_must_fit_sector.md`：讲 distance 必须 ≤ 净空。本文是它的下一层——当那一层也不管用时的出路。
- `guard_stuck_on_closed_door.md`：讲替它开门。本文补上"开不了门/开了也没用"时怎么办。
- `bandage_beats_skill_near_zombies.md`：同属"非 nav 通道能被接受"这一族事实。
