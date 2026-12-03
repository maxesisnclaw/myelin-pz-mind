# 工具库是**扁平**的：没有 lib.weapon / lib.doors / lib.stamina 这些子盒子

## 一句话

`lib/*.js` 里 `export function foo()` 的导出**直接挂在 `lib` 顶层**，
所以正确写法是 `lib.foo()`，**不是** `lib.文件名.foo()`。

## 这个坑已经踩过三次（每次都死人或差点死人）

1. **perception/view.js · sharedDoorHint（已修）**
   取 `lib.doors.sectorDoorHint` 拿到 `undefined` → 有效净空不折算 →
   摘要报「南面 20 格通畅」，而 5 格外那扇门 locked:true、没钥匙。

2. **lib/flee.js · staminaApi（已修）**
   取 `lib.stamina.enduranceOf` 拿不到 → 耐力闸门整条失效。

3. **reflex/guard.js + reflex/tactics.js · canKillNow（第 55 代埋、第 56 代修）**
   ```js
   if (!lib.weapon || typeof lib.weapon.usableForCombat !== "function") return true;
   ```
   `lib.weapon` 永远不存在 → 那句 typeof 判定**恒为失败** → `return true` 恒成立：
   厨房刀 0.465、煎锅 0.45、螺丝刀 0.3 **全被判成致命武器**。
   后果是第 55 代的 grabFightWhenArmed（贴脸就打）被弱武器错误触发，
   同时 tactics 的姿态准入一起被放开 —— 两扇本该互斥的门同时打开。
   （第 54 代手里是杠铃 minDamage 1.8，那才是真正该打的一代；这个兜底让代码
   再也分不清杠铃和煎锅。）

## 两条硬规矩

### 一、写之前先确认形状，别猜

看任意一个 lib 文件头：**导出都是 `export function`，没有一个模块导出 `weapon` / `doors` 这类子对象**。
perception/view.js 的 `sharedDoorHint()`、lib/flee.js 的 `staminaApi()` 的注释里都写着同一句话。

### 二、逐级回退要「先命名空间、再扁平」，且**短路**

万一哪天形状变了，按固定顺序试，命中即返回（不遍历导出，5ms 预算里就是两三次属性读）：

```js
const nested = lib && lib.weapon ? lib.weapon : null;      // 先试子对象
if (nested && typeof nested.usableForCombat === "function") return nested.usableForCombat(x);
if (typeof lib.usableForCombat === "function") return lib.usableForCombat(x);  // 再试扁平
```

## 三、「取不到」的兜底方向必须看代价

判错的代价是**不对称**的，兜底要落在便宜的那一侧：

- 把真家伙误判成「打不死」 → 最多多跑几步（走 peel 分支，实测 0.4 米 → 7.86 米）；
- 把弱武器误判成「打得死」 → 站在 0.5 米上被啃死。

所以「手里这把能不能打死东西」在判据取不到时**一律返回 false**。
第 55 代那两处 `return true` 正好反过来，这是它最贵的一行代码。

## 现在唯一的入口

`lib/weapon.js` 的 **`canKillHeld(raw)`**（扁平调用：`lib.canKillHeld(raw)`）。
guard 与 tactics 都只调它，阈值 **0.9 只住在 `lib/weapon.js` 的 `COMBAT_RULE.minDamage`**。
反射里**不许**再出现第二份 canKillNow 实现，也不许另造数字。
