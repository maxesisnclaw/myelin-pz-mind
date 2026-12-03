/**
 * lib/firearm.js —— 枪械的唯一一份判据与操作配方（第 58 代新建）。
 *
 * ── 这个文件为什么存在（三代血账）────────────────────────────────
 * 三代都是被单只僵尸在贴身距离上咬死的，击杀数一致为 0：
 *   第 54 代 手上杠铃 minDamage 1.8（过线）—— 三条判据互锁，一张牌没打出去；
 *   第 55 代 手上剁肉刀 0.4（不过线）—— 姿态租约静默失效，10 秒一动不动；
 *   第 57 代 手上**已上膛的 JS-2000 霰弹枪 + 25 发子弹** —— 一枪没放，被咬到 27%。
 *
 * 第 57 代的黑盒铁证（最后 8 秒）：
 *   [-12.1s] guard -> nav_head NE8 run:false  → 距离 3.58 → 2.71（2 秒只拉开 0.87m，被追平）
 *   [-8.6s]  guard -> nav_head S12 run:true   → 距离 1.56m
 *   [-8.1s]  距离 0.39m                        ← run:true 之后半秒内崩掉
 *   [-7.6s] ~ [-1.1s] 距离锁死 0.23~0.60m，生命 93.8% → 27%，伤口 1 → 6 处
 * 同一代早些时候，僵尸贴到 1.03 米时**什么都不发、让 clear_pocket 跑完**，
 * 距离反而从 1.03 → 1.34 → 5.31 米，只挨了一口 —— 逃生逻辑是好的（第 56 代修的姿态续租生效了）。
 * 缺的不是逃，是**杀**。peel 只能拉开、永远杀不死，所以只要有僵尸贴上，
 * 结局就一定是拖到血流干。枪就是那个该终结循环的东西，而它一次都没响。
 *
 * ── 为什么枪必须走独立通路，绝不许混进近战判据 ────────────────────
 * `lib/weapon.js` 的 killPowerOf / usableForCombat 对 `ranged: true` 一律返回 0 / false。
 * 这条口径是**对的，一个字节都不许改**：它挡过「0.85 米触及的木桩」那种放行，死过人。
 * 后果是枪在反射层眼里等于空手 —— 第 57 代 `control.combat.bareHanded` 实测就是 **true**
 * （手里明明握着霰弹枪）。这不是 bug，是引擎的诚实：**枪不是近战武器**，
 * 它必须瞄准并开火，是一条完全独立的动作通路。
 * 所以本文件只做「枪械自己的判据」，与 near-melee 那套完全隔离：
 *   · 距离 >= MIN_FIRE_RANGE 才谈开火；贴到 2.5 米以内仍然交给 clear_pocket 的 peel；
 *   · 判「能不能打」只看 ranged + 有弹 + 耐久，绝不看 minDamage。
 *
 * ── 第 57 代试出来的菜单配方（照着做，别再重新摸）────────────────
 * 实测持有：JS-2000霰弹枪（Base.Shotgun，minDamage 1.5 / maxDamage 2.2 / maxRange 13 /
 * twoHanded / ranged，condition 10/10）+ 盒装12g子弹（Base.ShotgunShellsBox）。
 *
 * 一、**先开盒**。子弹封在盒里时，枪本体的菜单里**根本没有装填项**（第 57 代踩过）：
 *     对盒子 {kind:"item", itemId:盒id} 探 path [3]
 *     fn = ISInventoryPaneContextMenu.OnNewCraft，label「打开盒装霰弹枪子弹」。
 *     执行后弹药变成散装 Base.ShotgunShells（每发 0.06kg）。
 * 二、**再装填**。对枪 {kind:"item", itemId:枪id} 探 path [6]
 *     fn = ISInventoryPaneContextMenu.onLoadBulletsIntoFirearm，
 *     label「装填 5 发 12g子弹 到 JS-2000霰弹枪」。
 * 三、**认回执，别认 accepted**。`state.recentActions` 里必须先后出现
 *     `ISReloadWeaponAction` 与 `ISRackFirearm` 两条 completed。
 *     第 57 代就是靠这两条确认真的上膛了（队列里会给
 *     ["ISEquipWeaponAction","ISReloadWeaponAction"]，那不代表打完）。
 *
 * 枪本体菜单索引（第 57 代探针实录，索引会漂，只当线索不当契约）：
 *   [1] 子菜单（其下 [1,1] = 背着 / ISHotbar.attachItem）
 *   [2] 制作 / [3] 解除装备 / [4] 扔掉
 *   [5] 子菜单 = 武器配件（[5,1] 喉缩、[5,2] 缓冲垫）
 *   [6] = 装填
 * 菜单索引从 1 起算，0 号恒空；遇子菜单桥回 409 `option_changed: submenu header`。
 *
 * ── 一个必须交代清楚的缺口 ───────────────────────────────────────
 * **快照里读不到当前膛内有几发。** `state.equippedWeapon` 只有
 * name / fullType / maxDamage / maxRange / condition / conditionMax / twoHanded / ranged，
 * 没有 ammoCount / rounds 之类字段。所以「上膛了没有」只能靠 recentActions 推断
 * （loadVerified），或者靠此后是否又 bool 打空（无从得知）。
 * 本文件因此把判据写成「**备弹还在就随时可以再装一次**」：装填是幂等且便宜的，
 * 在开火前无条件先装一次，比猜膛内还剩几发安全得多。
 */

/** 枪械自己的规则。这些数字只住在这里，别处不许另写一份。 */
export const FIREARM_RULE = {
  /** 低于这个距离（米）就别谈开枪：贴身交给 clear_pocket 的 peel（实测 0.4 → 7.86 米）。 */
  minFireRange: 2.5,
  /** 高于这个距离就别浪费子弹：霰弹枪 maxRange 13，留一格余量。 */
  maxFireRange: 12,
  /** 理想交战距离（米）：站在这一带既够得着，又不会被贴着。 */
  idealRange: 5,
  /** 耐久低于两成不许开枪（跟 lib/weapon 的 COMBAT_RULE 同口径，但只作用于枪）。 */
  minConditionRatio: 0.2,
  /** 一次交火最多连开几枪，然后必须重新评估走位。 */
  maxShotsPerEngage: 3
};

/** 判断是不是枪：ranged 为真，或全名像枪。 */
const GUN_TYPE = /shotgun|rifle|pistol|revolver|sniper|枪|霰弹/i;

/** 散装弹药的全名（第 57 代实测：Base.ShotgunShells，每发 0.06kg）。 */
const SHELL_TYPE = /ShotgunShells$/i;
/** 盒装弹药（要先用 OnNewCraft 开盒才装得进枪）。 */
const BOX_TYPE = /ShotgunShellsBox|AmmoBox|壳盒|盒装/i;

/** 装填 / 开盒 / 卸弹的稳定函数名（索引会漂，函数名不会）。 */
export const LOAD_FN = "ISInventoryPaneContextMenu.onLoadBulletsIntoFirearm";
export const OPEN_BOX_FN = "ISInventoryPaneContextMenu.OnNewCraft";
export const UNLOAD_FN = "ISInventoryPaneContextMenu.onUnloadBulletsFromFirearm";

/** recentActions 里「真的上膛了」的两条签名（必须都见到才算数）。 */
export const RELOAD_ACTION = "ISReloadWeaponAction";
export const RACK_ACTION = "ISRackFirearm";

/**
 * 开火相关菜单项的名字线索。桥有没有直接的开火原语**至今未经实测证实**，
 * 所以这里只给线索，由技能用 lib.menu.menuScan 只读扫一遍再决定，
 * 绝不拿猜出来的索引去点（lib/menu.js 的血账：曾把牛奶点成「装备」）。
 */
export const FIRE_ENTRY_HINTS = ["fire", "shoot", "射击", "开火", "瞄准", "aim", "开炮"];

function num(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function listOf(value) {
  if (Array.isArray(value)) return value;
  if (typeof lib !== "undefined" && lib && typeof lib.asList === "function") return lib.asList(value);
  return [];
}

function textOf(item) {
  return String((item && item.fullType) || "") + " " + String((item && item.name) || "");
}

/** 这件东西是不是枪。 */
export function isFirearm(item) {
  if (!item) return false;
  if (item.ranged === true) return true;
  if (item.weapon && typeof item.weapon === "object" && item.weapon.ranged === true) return true;
  return GUN_TYPE.test(textOf(item));
}

/** 手里握着的那把枪（不是枪就返回 null）。 */
export function heldFirearm(raw) {
  const held = ((raw || {}).state || {}).equippedWeapon;
  if (!held) return null;
  return isFirearm(held) ? held : null;
}

/** 耐久比例 0~1；读不到耐久当完好。 */
export function gunConditionRatio(item) {
  if (!item) return 0;
  const nested = item.weapon && typeof item.weapon === "object" ? item.weapon : null;
  const condition = num(nested ? nested.condition : item.condition, NaN);
  const conditionMax = num(nested ? nested.conditionMax : item.conditionMax, NaN);
  if (!Number.isFinite(condition)) return 1;
  if (Number.isFinite(conditionMax) && conditionMax > 0) {
    return Math.max(0, Math.min(1, condition / conditionMax));
  }
  return condition > 0 ? 1 : 0;
}

/**
 * 背包里的弹药盘点：{ shells, boxes, shellIds, boxIds, total }。
 *   shells —— 散装子弹件数（每件 = 一发，Base.ShotgunShells）
 *   boxes  —— 还没开的盒数（要先开盒）
 *   total  —— 散装 + 盒数（盒里至少有一发，所以按 1 计，宁可低估不虚报）
 */
export function ammoOf(raw) {
  const items = listOf(((raw || {}).inventory || {}).items);
  const shellIds = [];
  const boxIds = [];
  for (const item of items) {
    if (!item) continue;
    const type = String(item.fullType || "");
    if (SHELL_TYPE.test(type)) {
      shellIds.push(Number(item.id));
      continue;
    }
    if (BOX_TYPE.test(type) || BOX_TYPE.test(String(item.name || ""))) {
      boxIds.push(Number(item.id));
    }
  }
  return {
    shells: shellIds.length,
    boxes: boxIds.length,
    total: shellIds.length + boxIds.length,
    shellIds: shellIds,
    boxIds: boxIds,
    /** 还有没开的盒子 —— 想装满就必须先开盒（第 57 代实测：封在盒里枪没有装填项）。 */
    needsOpenBox: boxIds.length > 0 && shellIds.length === 0
  };
}

/**
 * 枪现在能不能开火：握的是枪 + 耐久够 + 身上有弹（散装或盒装都算，
 * 因为开盒只是多一步，不是「没弹」）。
 * 返回 { ok, reason, gun, ammo }。
 */
export function firearmReady(raw) {
  const gun = heldFirearm(raw);
  if (!gun) return { ok: false, reason: "no_gun", gun: null, ammo: null };
  const ammo = ammoOf(raw);
  if (ammo.total <= 0) return { ok: false, reason: "no_ammo", gun: gun, ammo: ammo };
  const wear = gunConditionRatio(gun);
  if (wear < FIREARM_RULE.minConditionRatio) {
    return { ok: false, reason: "gun_broken", gun: gun, ammo: ammo, wear: wear };
  }
  return { ok: true, reason: "", gun: gun, ammo: ammo, wear: wear };
}

/**
 * 这一帧该不该开火 —— 交战距离的唯一口径。
 * 返回 "fire" | "too_close" | "too_far" | "no_gun" | "no_ammo"。
 *
 * 刻意**不**看 minDamage、不看 nearby 僵尸数量下限：枪的意义就是
 * 在 2.5~12 米这个「peel 够不着、又还没贴近」的带里把循环终结掉。
 */
export function fireBand(raw, nearest) {
  const ready = firearmReady(raw);
  if (!ready.ok) {
    if (ready.reason === "no_ammo") return "no_ammo";
    if (ready.reason === "gun_broken") return "gun_broken";
    return "no_gun";
  }
  const distance = Number(nearest);
  if (!Number.isFinite(distance)) return "too_far";
  if (distance < FIREARM_RULE.minFireRange) return "too_close";
  if (distance > FIREARM_RULE.maxFireRange) return "too_far";
  return "fire";
}

/**
 * 在 fireBand === "too_close" 时该往哪儿挪、挪多远：
 * 退到 idealRange（5 米）外侧一点点，**步行**（run:false）—— 贴身圈里冲刺净位移为 0，
 * 这是三代反复验证过的（第 54/55/57 代）。
 * 返回 { dist, run } 或 null（不需要挪）。
 */
export function backOffPlan(raw, nearest) {
  const distance = Number(nearest);
  if (!Number.isFinite(distance)) return null;
  if (distance >= FIREARM_RULE.minFireRange) return null;
  const want = FIREARM_RULE.idealRange - distance;
  return { dist: Math.max(3, Math.min(9, Math.round(want))), run: false };
}

/**
 * recentActions 里有没有「真的上膛」的签名。
 *
 * 这是第 57 代唯一可靠的验证手段（快照没有膛内计数）：
 * 必须**同时**见到 ISReloadWeaponAction 与 ISRackFirearm 两条 completed。
 * 只看 accepted、或只看 queue 里排队的那两条，都不算 —— 桥接住 ≠ 子弹进膛。
 */
export function loadVerified(raw) {
  const actions = listOf(((raw || {}).state || {}).recentActions);
  let reloaded = false;
  let racked = false;
  for (const action of actions) {
    if (!action) continue;
    const type = String(action.type || "");
    const done = String(action.outcome || "") === "completed";
    if (!done) continue;
    if (type === RELOAD_ACTION) reloaded = true;
    if (type === RACK_ACTION) racked = true;
  }
  return reloaded && racked;
}

/**
 * 开火前的一句话体检，给技能和浮字用。如实报数，不虚报。
 * 返回 { text, ready, band }。
 */
export function situationText(raw, nearest) {
  const ready = firearmReady(raw);
  const band = fireBand(raw, nearest);
  const distance = Number(nearest);
  const where = Number.isFinite(distance) ? (Math.round(distance * 10) / 10) + " 米" : "距离未知";
  if (!ready.gun) return { text: "手上没有枪", ready: false, band: band };
  if (ready.reason === "no_ammo") {
    return { text: "有枪有匣，但身上一发弹也没有", ready: false, band: band };
  }
  if (ready.reason === "gun_broken") {
    return { text: "枪快散架了（耐久 " + Math.round(num(ready.wear, 0) * 100) + "%），打不了", ready: false, band: band };
  }
  const load = loadVerified(raw) ? "已上膛" : "上膛状态未确认";
  return {
    text: ready.gun.name + "（" + load + "，散装 " + ready.ammo.shells + " 发、未开盒 "
      + ready.ammo.boxes + " 盒），僵尸在 " + where + " → " + band,
    ready: true,
    band: band
  };
}

export const CONSTANTS = {
  MIN_FIRE_RANGE: FIREARM_RULE.minFireRange,
  MAX_FIRE_RANGE: FIREARM_RULE.maxFireRange,
  IDEAL_RANGE: FIREARM_RULE.idealRange,
  MIN_CONDITION_RATIO: FIREARM_RULE.minConditionRatio,
  MAX_SHOTS_PER_ENGAGE: FIREARM_RULE.maxShotsPerEngage,
  LOAD_FN: LOAD_FN,
  OPEN_BOX_FN: OPEN_BOX_FN,
  RELOAD_ACTION: RELOAD_ACTION,
  RACK_ACTION: RACK_ACTION
};
