// ═══════════════════════════════════════════════════════════════════════════
// 量纲陷阱：同一个概念，两套单位同时存在。读这一页，别再重犯。
// ═══════════════════════════════════════════════════════════════════════════
// 原始状态里同时躺着：
//   state.health      = 0..1   的比例（1 = 满血）        ← 实测 1
//   state.bodyHealth  = 0..100 的百分比（100 = 满血）    ← 实测 100
// 两者描述同一件事，量纲却差 100 倍。任何一处写成
//     hp = numOf(state.health, 100)   // 得到 1
// 再和 60 比，就永远判定失败：满血的角色被判成濒死，于是「可以打」的分支被关掉、
// 该硬气的时候错误触发撤退、该包扎的时候却在逃跑。
//
// 这是同一类病根（类型 / 量纲不一致）第三次咬人：
//   第 1、2 次是反射把「正在跑的动画」当成「没开始」，每个快照都重启一次，进度永远卡在 0.1。
// 病根都一样：读到的值的「单位/含义」没有被显式建模，就被拿去和某个常数比较。
//
// 铁律：
//   1. 任何模块都不许直接拿 state.health / bodyHealth / endurance / fatigue /
//      hunger / thirst / pain 去和阈值比较。先过本文件，出口统一是 0..100 的百分比。
//   2. 新增阈值时先想清楚方向（见下面的「方向约定」），写反了比不用还糟。
//   3. 判别规则：|值| <= 1 视为 0..1 比例，乘 100；否则视为已经是 0..100，原样使用。
//      正好等于 1 必须当成「比例满分」（=100%），这是本模块存在的理由之一。
//   4. 只有 health 一个字段需要交叉校验：bodyHealth 按引擎文档本来就是 0..100，
//      所以当 bodyHealth <= 1 时先和 health 对一下——两者都在 0..1 且数值相称才按比例解释，
//      否则按百分比解释（宁可把 1 读成 1% 的濒死，也不要读成满血去送死）。
//
// 方向约定（写阈值时别搞反）：
//   越高越好：healthPct、endurancePct      （healthPct >= 60 才算打得动）
//   越高越糟：fatiguePct、hungerPct、thirstPct、painPct （越高越该睡 / 吃 / 喝 / 收手）
// ═══════════════════════════════════════════════════════════════════════════

// 判别分界：|值| 不超过它就当成 0..1 的比例。
const RATIO_CUTOFF = 1;

function clampPct(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function stateOf(raw) {
  if (!raw || typeof raw !== "object") return {};
  const state = raw.state;
  return state && typeof state === "object" ? state : {};
}

function firstNumber(values) {
  for (let i = 0; i < values.length; i += 1) {
    const parsed = Number(values[i]);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

// 万能量纲归一：0..1 比例 -> 0..100 百分比，已经是百分比的原样返回（都夹到 0..100）。
// fallbackPct 是「字段整个缺失」时的兜底，单位同样是百分比。
export function toPct(value, fallbackPct) {
  const parsed = Number(value);
  const fallback = Number(fallbackPct);
  if (!Number.isFinite(parsed)) return Number.isFinite(fallback) ? clampPct(fallback) : 0;
  const asPct = Math.abs(parsed) <= RATIO_CUTOFF ? parsed * 100 : parsed;
  return clampPct(asPct);
}

// 反向：百分比 -> 0..1 比例。给需要 0..1 参数的场合（例如姿态参数）用。
export function toRatio(pctValue) {
  return clampPct(Number(pctValue)) / 100;
}

// 血量：优先 bodyHealth（引擎文档说是 0..100），但它和 health 是同一个概念，
// 所以 <= 1 的 bodyHealth 要先和 health 交叉校验，避免把 0..1 的值当成 1%。
export function healthPct(raw) {
  const state = stateOf(raw);
  const body = Number(state.bodyHealth);
  const ratioSource = Number(state.health);
  const bodyOk = Number.isFinite(body);
  const ratioOk = Number.isFinite(ratioSource);
  const ratioPct = ratioOk ? toPct(ratioSource, 100) : 0;

  if (bodyOk) {
    // 两个字段都落在 0..1 且数值相称 => 这一帧两套字段都是比例量纲。
    if (Math.abs(body) <= RATIO_CUTOFF && ratioOk && Math.abs(body - ratioSource) < 0.01) {
      return clampPct(body * 100);
    }
    // 其余情况按引擎文档解释 bodyHealth = 0..100（1 就是 1% 的濒死，宁可保守）。
    return clampPct(body);
  }
  if (ratioOk) return ratioPct;
  return 100;
}

// 体力：0..1，1 = 满体力。越高越好。
export function endurancePct(raw) {
  return toPct(stateOf(raw).endurance, 100);
}

// 疲劳：0..1，1 = 精疲力尽。越高越糟。
export function fatiguePct(raw) {
  return toPct(stateOf(raw).fatigue, 0);
}

// 饥饿：0..1，1 = 饿死。越高越糟。
export function hungerPct(raw) {
  return toPct(stateOf(raw).hunger, 0);
}

// 口渴：0..1，1 = 脱水。越高越糟。
export function thirstPct(raw) {
  return toPct(stateOf(raw).thirst, 0);
}

// 疼痛：0 不疼，越高越难受。越高越糟。
export function painPct(raw) {
  return toPct(stateOf(raw).pain, 0);
}

// 一次性取齐六项，省得每个模块各写一遍字段名（写错字段名 = 又一个静默 bug）。
export function vitals(raw) {
  return {
    healthPct: healthPct(raw),
    endurancePct: endurancePct(raw),
    fatiguePct: fatiguePct(raw),
    hungerPct: hungerPct(raw),
    thirstPct: thirstPct(raw),
    painPct: painPct(raw),
  };
}
