/**
 * 桥的「到底还能不能接指令」判据 —— 全仓唯一一份（第 41 代）。
 *
 * ── 这一版修的账：armed = false 被当成「桥没接管」，白扔一整趟 ──────────
 * 现场铁证（同一帧，fridge_grab 正在冰箱前）：
 *   control.armed = false、control.intent = null、control.paused = false、
 *   control.lastRelease.reason = "dead"，而技能下发的 transfer_item 回
 *   ok:true accepted:true —— 牛奶 / 干酪 / 烤肠 / 塔克饼四件**真的**落进了背包。
 * 旧判据里有一句「control.armed === false → 桥没接管」，于是技能在搬运
 * 全部成功的情况下，第一次 syscall 失败就 ctx.done「桥没接管，身体动不了」，
 * 一轮量子白烧；观众看到的是「吃的就在眼前，人却站着不动」。
 *
 * armed 只说明「cerebellum 此刻有没有抓着方向盘」，不是「桥不接指令」的证据：
 * 手动接管、意图刚被释放（lastRelease.reason = nav_arrived / dead）、
 * 反射层短暂放权，都会让 armed 变 false，而 transfer_item / door_toggle /
 * wear_item 这类**一次性原子操作**照样被接受、照样落地。
 *
 * 所以「桥断了」收窄成两条，命中任一才算，别的都不算：
 *   ① control.paused === true —— 游戏自己暂停，租约根本不会被消费；
 *   ② syscall 的 error 原文里出现 intent_lost / intent rejected —— 桥亲口说的。
 * armed === false、faulted、frame 不动、intent 为 null 一律只当**提示**
 * （armedHint 给一句人话），写进收队句和浮字里让人看见，
 * 但绝不因此提前收队，也绝不因此把「箱子是空的 / 门窗不通 / 走不过去」记成事实。
 *
 * ── 为什么单独成文件 ────────────────────────────────────────────
 * 同一句判据在 skills/fridge_grab、skills/scavenge_run、skills/loot_matching
 * 里各抄了一份，抄的那几份抄错了同一个地方（把 armed 当硬停），
 * 于是同一具身体在不同技能里得出「能不能动手」的不同结论。
 * 以后只改这里：lib.bridge.* 是唯一出口。
 *
 * ── 给调用方的最小面 ─────────────────────────────────────────────
 *   controlOf(raw)、isPaused(raw)、isArmed(raw)  —— 只读标量
 *   bridgeDown(raw)        —— 只认 paused（这是唯一的硬停条件）
 *   armedHint(raw)         —— armed=false 时给一句提示，否则空串
 *   statusFlags(raw)       —— 收队句里的 armed / paused / 故障实况
 *   resultText(result)     —— 把桥的 error 压成一句可匹配的原文
 *   isBridgeRefusal(result, raw) —— 这一次失败是不是「桥根本不接指令」
 *   refusalText(raw, result)     —— 收队那句话（含实况 + armed 提示）
 *
 * 纯读纯算：不读时钟、不碰身体、不写记忆；4Hz 里就是几次字段读取。
 */

/**
 * 桥亲口说「意图丢了 / 意图被拒」时的字样。
 * 故意写得很窄，只认这两句：cancelled / rejected 这种通用词也可能是
 * 「手被占住」之类的普通失败，混进来就会把「够不到」洗成「桥没接管」。
 */
const LOST_PATTERN = /intent[ _-]?lost|intent[ _-]?reject/i;

/** control 段；拿不到就是 null（未知，不是故障）。 */
export function controlOf(raw) {
  const control = (raw || {}).control;
  return control && typeof control === "object" ? control : null;
}

/** 游戏自己暂停了吗 —— 这是唯一能让「所有意图都落不了地」的确定性状态。 */
export function isPaused(raw) {
  const control = controlOf(raw);
  return control !== null && control.paused === true;
}

/** 桥此刻有没有抓着身体。**只作提示**，不是停止条件。 */
export function isArmed(raw) {
  const control = controlOf(raw);
  return control !== null && control.armed === true;
}

/**
 * 桥断了（别再发任何意图）。
 *
 * 只有 paused === true 算。armed === false 明确**不算** ——
 * 现场它和「搬运成功」同时存在过。
 */
export function bridgeDown(raw) {
  return isPaused(raw);
}

/** 收队句里的实况：armed 三态、paused、桥故障。 */
export function statusFlags(raw) {
  const control = controlOf(raw) || {};
  const flags = [];
  const armed = control.armed === true ? "true" : control.armed === false ? "false" : "未知";
  flags.push("armed=" + armed);
  if (control.paused === true) flags.push("paused=true");
  if (control.faulted === true) {
    const text = typeof control.faultText === "string" ? control.faultText : "";
    flags.push(text === "" ? "桥有故障" : "桥有故障 " + text);
  }
  return flags;
}

/**
 * armed = false 的人话提示：说清它只是提示，顺便带上桥最后一次放权的原因。
 * armed 为真 / 读不到 control 时返回空串（正常态一个字都不多说）。
 */
export function armedHint(raw) {
  const control = controlOf(raw);
  if (control === null) return "";
  if (control.armed === true) return "";
  const release = control.lastRelease && typeof control.lastRelease.reason === "string"
    ? control.lastRelease.reason
    : "";
  const why = release !== "" ? "，lastRelease=" + release : "";
  return "（armed=false 只作提示" + why + "：一次性操作照样会被接受）";
}

/**
 * 把一次 syscall 的结果压成一句能匹配、能放进报告的原文。
 * error 可能是字符串，也可能是 { reason, code, message }，只挖一层已知字段。
 */
export function resultText(result) {
  if (!result) return "";
  const parts = [];
  const push = (value, depth) => {
    if (value === undefined || value === null) return;
    if (typeof value === "string") {
      if (value !== "") parts.push(value);
      return;
    }
    if (typeof value === "number" || typeof value === "boolean") {
      parts.push(String(value));
      return;
    }
    if (typeof value === "object" && depth < 2) {
      for (const key of ["reason", "code", "message", "text", "kind", "error"]) push(value[key], depth + 1);
    }
  };
  push(result.error, 0);
  push(result.reason, 0);
  push(result.message, 0);
  const text = parts.join(" ");
  return text.length > 80 ? text.slice(0, 80) : text;
}

/** 错误原文里是不是有「意图丢失 / 意图被拒」；命中就返回原文，否则空串。 */
export function rejectionText(result) {
  const text = resultText(result);
  return LOST_PATTERN.test(text) ? text : "";
}

/**
 * 这一次失败是「桥根本不接指令」吗？
 *   一、错误原文里有 intent_lost / intent rejected → 是；
 *   二、control.paused === true（游戏暂停，租约不会被消费）→ 是；
 *   其余（包含 armed === false、够不到、手被占住）→ 不是，那只是普通失败。
 */
export function isBridgeRefusal(result, raw) {
  if (!result || result.ok === true) return false;
  if (LOST_PATTERN.test(resultText(result))) return true;
  return isPaused(raw);
}

/**
 * 收队那句话：说清身体为什么动不了，并带上 control 的实况与 armed 提示。
 * 句子开头区分「游戏暂停」与「桥没接管」—— 这两件事的处置不一样。
 */
export function refusalText(raw, result) {
  const head = isPaused(raw) ? "游戏暂停，身体动不了" : "桥没接管，身体动不了";
  const flags = statusFlags(raw).join("、");
  const why = resultText(result);
  const inner = flags + (why !== "" ? "，最后一次：" + why : "");
  return head + "（" + inner + "）" + armedHint(raw);
}
