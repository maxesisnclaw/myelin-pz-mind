/**
 * reflex/guard.js —— 贴脸保命反射（第 48 代：把 lib/ui.js 的 uiReflex 接回最前面）。
 *
 * ── 前几代修掉的账（保留，别回退）──────────────────────────────
 * 第 41 代：0.28–0.6 米连咬 5 秒，guard 每帧重发 nav_head 并 abort 自己的移动，
 *          一步没挪，生命 90% → 0。→ 加 FLEE_COOLDOWN 限流，不重发、不顶掉自己。
 * 第 43 代：still 用 run:false 步行 8 格拉不开，随后切 clear_pocket 原地站 5 秒，
 *          伤口 1 → 7 处。→ 非贴身还手条件收窄（血量/伤口/只一只）。
 * 第 44 代：方向选成正对僵尸的 N 扇区（nearestZombie 0.46），且「跑不动→重算还是 N」
 *          形成稳定不动点。→ lib.flee 改按 near+open+crowd 打分（窄不再否决），
 *          guard 加 stuck 账本按帧号拉黑跑不动的方位。
 * 第 45 代：两只僵尸压在 0.55/0.69 米时「有未包扎流血伤口 → 永远不许还手」
 *          把唯一的脱身手段锁死。→ 加 cornered：贴身圈挤 2 只以上就还手。
 * 第 46 代：cornered 无时限，变成站着被吃。→ 加 CORNERED_FIGHT_FRAMES /
 *          CORNERED_BREAK_FRAMES（打 2 秒 → 逃 2 秒，交替）。
 *
 * ── 第 47 代要修的账：时限写了，但状态机在自毁，时限从没生效 ──────────
 * 黑盒末段（-7.3s → 0s，僵尸全程停在 0.49 ~ 0.74 米）：
 *   [-7.3s] guard -> combat_stance {clear_pocket} (cornered_fight_to_break_contact)
 *   [-5.3s] guard INTERRUPT reason=zombie_at_arm_escape -> nav_head     ← 注意 reason
 *   [-4.5s] guard -> combat_stance {clear_pocket} (cornered_fight_to_break_contact)
 *   如此往复，生命 51% → 1.4%，伤口 1 处 → 7 处。
 *
 * 关键证据：这几帧的 reason 是 `zombie_at_arm_escape`（**默认逃跑分支**），
 * 而不是 `cornered_break_contact_window`。也就是说那些帧里 cornered 判定成了假。
 * 根因是上一版 fight 分支里的这一行：
 *     if (decision.action !== null) memo.guardEscapeBlocked = false;
 * cornered 的成立条件依赖 guardEscapeBlocked，而这行在**下发战斗姿态的同一帧
 * 就把它清掉**。于是：
 *   第 N 帧   blocked=true  → cornered → 打 → 顺手把 blocked 清成 false
 *   第 N+1 帧 contact=1、stuckDir=""、blocked=false → cornered 变假 → 默认逃跑
 *            → interrupt:true → abort 掉上一帧刚下发的 combat_stance
 *   第 N+8 帧 reconcileStuck 发现没挪动 → 重新置 blocked=true → 又进战斗
 * 「打半秒 → 逃半秒 → 互相 abort」，身体一步没挪，第 46 代的时间上限根本没机会跑完。
 *
 * 第二个缺口：**单只僵尸贴身 + 血量 ≤ 70** 时没有任何分支负责还手
 * （mayTradeBlows 卡 70 血，cornered 卡 latch），只剩「发起一次走不动的逃跑」。
 * 站在四面墙里被咬，比挥斧头的期望损失大得多。
 *
 * 第 47 代的三处改动：
 *   1. 锁存持久化：guardEscapeBlocked 只在**真的挪动了**或接触解除时清零，
 *      绝不在下发姿态的那一帧自我清空（这就是死循环的引信）。
 *   2. 单一时间轴：cornered 只走 corneredPhase（打 2 秒 → 逃 2 秒），
 *      逃跑窗口用 FLEE_COOLDOWN 限流，不再每帧重发把上一脚顶掉。
 *   3. 无路可逃就还手：逃跑窗口里 lib.flee.escape 给不出方向时，
 *      不再返回空动作干耗，而是退回 clear_pocket 老实打（挥斧胜过站着挨咬）。
 *
 * ── 第 48 代要修的账：lib/ui.js 写好了，没人调用，等于白写 ─────────────
 * 观众看到屏幕上一直挂着 SurvivalGuide 弹窗没人关。lib/ui.js 早就有完整的
 * uiReflex（解暂停 + 关阻塞弹窗 + 保护背包/快捷栏 HUD，多层证据合取），
 * 但 guard 复位后没把它接回去。现在 step 的**第一件事**就是问 uiReflex：
 *   ① 返回有效 action → 立刻 return { interrupt:true, reason:"ui_blocked", action }，
 *      不再往下跑僵尸扫描和任何战斗/移动判定。理由很硬：暂停时引擎不推进时间，
 *      弹窗挡着时右键菜单点不动 —— 这两件事下层的打与跑全是空转，抢了方向盘也没用。
 *   ② 抛错、返回空、或 action 不是带 name 的对象 → **静默继续**，UI 这一层绝不
 *      打断正常反射（一条绑错字段的弹窗不该让人站着被咬）。
 *   ③ interrupt:true 是本代新增的语义，但没破坏原有约定：命中时本帧只下发 ui_action
 *      （带外操作，不驱动机器人身体），同时清掉技能可能留下的阻塞动作；
 *      未命中时这一层连一个字段都不写，下面所有 interrupt/action 语义逐字不变。
 * 调用点放在 scan() 之前：命中时连那唯一一次僵尸循环都省掉，5ms 预算更宽。
 * memo 在极少数缺失的情况下给 uiReflex 一份一次性账本，好让防抖计数一定落在
 * lib/ui 自己的模块级兜底上 —— 否则丢了账本就会 4Hz 连发关窗。
 *
 * ── 性能（5ms 硬预算）─────────────────────────────────────────
 * UI 层：只在 raw.ui 有字段时扫一遍 windows（现场 9 条），命中即返回。
 * 僵尸层：整帧只扫一遍 nearestZombies：一次循环同时算出 nearest / 2.5 米内只数 /
 * 1.3 米内只数 / 最近那只是否倒地或近战可达，不再反复调 hostilesWithin。
 * 帧账本全是常数级读写，没有循环、没有数组重建。
 *
 * ── 保留的三条硬规则 ──────────────────────────────────────────
 * 一、能跑就跑（默认）：<= 2.2 米站立僵尸冲刺 12 格；2.2~5 米静默步行 8 格。
 *     按 FLEE_COOLDOWN 限流；方向一律问 lib.flee.escapeRanked(raw, {banned})。
 * 二、非贴身还手仍严格：血量 > 70、伤口干净、2.5 米内只一只、且已倒地或近战可达。
 * 三、姿态不粘着，且**任何战斗分支都有帧数上限**。
 * 另外：附近干净（> 5 米）且在流血、有干净敷料时才蹲下包扎。
 *
 * 定位不变：反射只做瞬时兜底，长路线、进楼、找物资全归上层技能。
 */

const ARM_REACH = 1.7;          // 米：已经贴脸
const CONTACT_DIST = 1.3;       // 米：贴身圈，僵尸在咬人，身体被顶住走不动
const CORNERED_CROWD = 2;       // 贴身圈里挤这么多只 = 被夹住
const CORNERED_MIN_HEALTH = 10; // 低于这个血量就别还手了，先赌一把跑
/**
 * 角斗的硬时限：最多连续这么多帧（4Hz → 2 秒）挂在 combat_stance 上。
 * 到点必须脱离 —— 否则 clear_pocket 在 0.46 米既推不开也挤不出。
 */
const CORNERED_FIGHT_FRAMES = 8;
/** 强制脱离窗口：这么多帧里只许冲刺撤离，不许再续租战斗姿态。 */
const CORNERED_BREAK_FRAMES = 8;
const FLEE_LINE = 5;            // 米：这条线以内都要撤离
const FLEE_COOLDOWN_FRAMES = 4;
const STANCE_STICKY_FRAMES = 8;
const FIGHT_MIN_HEALTH = 70;
const TREAT_CLEAR_DIST = 5;
const STUCK_FRAMES = 8;         // 上一脚过了这么多帧才有资格判「跑不动」
const STUCK_MOVE = 1.2;         // 位移少于这么多格 = 基本没挪
const STUCK_TTL = 48;           // 拉黑的有效帧数

/** 整帧唯一一次僵尸扫描：nearest / 2.5 米只数 / 1.3 米只数 / 最近那只的细节。 */
function scan(raw, view) {
  const zombies = Array.isArray(raw && raw.state && raw.state.nearestZombies)
    ? raw.state.nearestZombies
    : [];
  const isHostile = lib.flee && typeof lib.flee.isHostile === "function"
    ? lib.flee.isHostile
    : (z) => Boolean(z && (z.targetsPlayer === true || z.meleeReachable === true));

  let nearest = Infinity;
  let crowd = 0;
  let contact = 0;
  let best = null;

  for (let i = 0; i < zombies.length; i += 1) {
    const zombie = zombies[i];
    if (!isHostile(zombie)) continue;
    const distance = Number(zombie.distance);
    if (!Number.isFinite(distance)) continue;
    if (distance < nearest) nearest = distance;
    if (distance <= 2.5) crowd += 1;
    if (distance <= CONTACT_DIST) contact += 1;
    if (best === null || distance < best.distance) {
      best = {
        distance: distance,
        knockedDown: zombie.knockedDown === true,
        meleeReachable: zombie.meleeReachable === true,
      };
    }
  }

  // view 里已经有更权威的口径就听它的（lib.threats 只认真威胁）。
  const threats = (view && view.signals && view.signals.threats) || {};
  if (typeof threats.hostileNearest === "number" && Number.isFinite(threats.hostileNearest)) {
    nearest = threats.hostileNearest;
  }

  return { nearest: nearest, crowd: crowd, contact: contact, best: best };
}

function frameOf(raw) {
  const frame = Number(raw && raw.control && raw.control.frame);
  return Number.isFinite(frame) ? frame : NaN;
}

function posOf(raw) {
  const state = (raw || {}).state || {};
  const x = Number(state.x);
  const y = Number(state.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x, y: y };
}

function healthOf(view, raw) {
  const rawHealth = Number(raw && raw.state && raw.state.bodyHealth);
  if (Number.isFinite(rawHealth)) return rawHealth;
  const v = Number(view && view.signals && view.signals.vitals && view.signals.vitals.health);
  return Number.isFinite(v) ? v : 100;
}

/** 有没有被感染的伤口 / 未包扎的流血 —— 只用来约束「非贴身」的还手。 */
function woundedBadly(view, raw) {
  const injuries = Array.isArray(raw && raw.state && raw.state.injuries) ? raw.state.injuries : [];
  for (let i = 0; i < injuries.length; i += 1) {
    const injury = injuries[i];
    if (!injury) continue;
    if (injury.woundInfected === true || injury.infected === true) return true;
    if (injury.bleeding === true && injury.bandaged !== true) return true;
    if (injury.bitten === true) return true;
  }
  if (injuries.length > 0) return false;
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && (w.infected === true || (w.bleeding === true && w.bandaged !== true)));
}

function hasBleeding(view) {
  const wounds = (view && view.signals && view.signals.wounds) || [];
  return Array.isArray(wounds) && wounds.some((w) => w && w.bleeding === true && w.bandaged !== true);
}

function hasCleanDressing(raw) {
  const items = Array.isArray(raw && raw.inventory && raw.inventory.items) ? raw.inventory.items : [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const text = String((item && (item.fullType || item.name)) || "");
    if (/Bandage|RippedSheets|Sterilized/i.test(text) && !/Dirty/i.test(text)) return true;
  }
  return false;
}

/** 非贴身还手：血量够、伤口干净、只一只、且已在近战距离。 */
function mayTradeBlows(view, raw, info) {
  if (info.crowd > 1) return false;
  if (healthOf(view, raw) <= FIGHT_MIN_HEALTH) return false;
  if (woundedBadly(view, raw)) return false;
  const best = info.best;
  if (best === null) return false;
  return best.meleeReachable === true || best.knockedDown === true || best.distance <= 1.2;
}

function stuckBook(memo, raw) {
  const frame = frameOf(raw);
  let book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") {
    book = {};
    memo.guardStuckDirs = book;
  }
  if (Number.isFinite(frame)) {
    for (const dir of Object.keys(book)) {
      const bannedAt = Number(book[dir]);
      if (!Number.isFinite(bannedAt) || frame - bannedAt > STUCK_TTL) delete book[dir];
    }
  }
  return book;
}

/** 账本里还有没有仍然有效的拉黑方位 —— 有就说明「试过、挪不动」。 */
function anyBanned(memo, raw) {
  const book = memo.guardStuckDirs;
  if (book === null || typeof book !== "object") return false;
  const frame = frameOf(raw);
  for (const dir of Object.keys(book)) {
    const bannedAt = Number(book[dir]);
    if (!Number.isFinite(frame)) return true;
    if (Number.isFinite(bannedAt) && frame - bannedAt <= STUCK_TTL) return true;
  }
  return false;
}

/**
 * 对账：上一脚发出去之后人到底挪没挪。挪了清嫌疑；几乎没挪且已过 STUCK_FRAMES 帧，
 * 就把那个方位拉黑，并留下一笔 guardEscapeBlocked（= 身体证明自己挪不动）。
 *
 * 第 47 代：guardEscapeBlocked 是**持久锁存**，只有「真的挪动了」才清零。
 * 谁都不许在别的地方把它抹掉 —— 那正是上一版死循环的引信。
 */
function reconcileStuck(memo, raw) {
  const attempt = memo.guardEscapeAttempt;
  if (attempt === null || typeof attempt !== "object") return "";
  const dir = String(attempt.dir || "");
  if (dir === "") {
    memo.guardEscapeAttempt = null;
    return "";
  }
  const here = posOf(raw);
  if (here === null) return "";

  const dx = here.x - Number(attempt.x);
  const dy = here.y - Number(attempt.y);
  const moved = Math.sqrt(dx * dx + dy * dy);

  if (moved >= STUCK_MOVE) {
    delete stuckBook(memo, raw)[dir];
    memo.guardEscapeAttempt = null;
    memo.guardEscapeBlocked = false;
    return "";
  }

  const frame = frameOf(raw);
  const since = Number(attempt.frame);
  const elapsed = Number.isFinite(frame) && Number.isFinite(since) ? frame - since : NaN;
  if (!Number.isFinite(elapsed) || elapsed < STUCK_FRAMES) return "";

  stuckBook(memo, raw)[dir] = Number.isFinite(frame) ? frame : 0;
  memo.guardEscapeAttempt = null;
  memo.guardEscapeBlocked = true;
  return dir;
}

/**
 * 发出撤离意图并记账。
 * 同一条方向、仍然没挪动的重发**不许刷新帧号** —— 否则每次续租都把时钟归零，
 * STUCK_FRAMES 永远到不了，账本形同废纸（第 44 代的自查漏洞）。
 */
function issueEscape(memo, raw, action) {
  const params = (action && action.params) || {};
  const book = stuckBook(memo, raw);
  const ranked = lib.flee && typeof lib.flee.escapeRanked === "function"
    ? lib.flee.escapeRanked(raw, { banned: book })
    : [];
  let dir = String(params.dir || "");
  for (let i = 0; i < ranked.length; i += 1) {
    if (book[ranked[i]] === true) continue;
    dir = ranked[i];
    break;
  }

  const here = posOf(raw);
  if (here !== null) {
    const previous = memo.guardEscapeAttempt;
    let keep = false;
    if (previous && typeof previous === "object" && String(previous.dir || "") === dir) {
      const px = here.x - Number(previous.x);
      const py = here.y - Number(previous.y);
      keep = Math.sqrt(px * px + py * py) < STUCK_MOVE;
    }
    if (!keep) {
      const frame = frameOf(raw);
      memo.guardEscapeAttempt = {
        dir: dir,
        x: here.x,
        y: here.y,
        frame: Number.isFinite(frame) ? frame : 0,
      };
    }
  }
  return { name: "nav_head", params: Object.assign({}, params, { dir: dir }) };
}

/** 切战斗姿态；同一姿态在粘滞窗口内不重复下发。 */
function stanceAction(memo, raw, reason) {
  const frame = frameOf(raw);
  const lastFrame = Number(memo.guardStanceFrame);
  const fresh = !Number.isFinite(lastFrame) || !Number.isFinite(frame)
    ? true
    : frame - lastFrame >= STANCE_STICKY_FRAMES;
  const combat = raw && raw.control && raw.control.combat;
  const stance = combat && typeof combat.stance === "string" ? combat.stance : "";
  if (stance === "clear_pocket" && !fresh) return { interrupt: true, reason: "", action: null };
  memo.guardStanceFrame = frame;
  return {
    interrupt: true,
    reason: reason,
    action: { name: "combat_stance", params: { stance: "clear_pocket" } },
  };
}

/**
 * 角斗的帧账本：打 CORNERED_FIGHT_FRAMES 帧，就必须进 CORNERED_BREAK_FRAMES 帧的脱离窗口。
 * 返回 "fight"（还能打）/ "break"（必须脱离）。
 * 只读写常数级字段，没有循环。
 */
function corneredPhase(memo, raw) {
  const frame = frameOf(raw);
  const now = Number.isFinite(frame) ? frame : 0;
  let book = memo.guardCornered;
  if (book === null || typeof book !== "object") {
    book = { since: now, breakUntil: -1 };
    memo.guardCornered = book;
  }

  const breakUntil = Number(book.breakUntil);
  if (Number.isFinite(breakUntil) && now < breakUntil) return "break";

  let since = Number(book.since);
  if (!Number.isFinite(since) || since < 0 || since > now) {
    book.since = now;
    since = now;
  }
  if (now - since >= CORNERED_FIGHT_FRAMES) {
    // 打完一轮：开脱离窗口，把这一轮计时清零，窗口过后才允许再打。
    book.breakUntil = now + CORNERED_BREAK_FRAMES;
    book.since = now + CORNERED_BREAK_FRAMES;
    return "break";
  }
  return "fight";
}

/**
 * 第 48 代：UI 平面兜底 —— 本帧第一件事。
 *
 * 全部判定都委托给 lib.ui.uiReflex（解暂停 + 关阻塞弹窗 + 保护背包/快捷栏 HUD），
 * 本函数只做三件收窄的事：
 *   ① 找不到 lib.ui（旧桥 / 加载顺序异常）→ null，静默跳过；
 *   ② 抛错 / 返回 null / 返回的对象里没有带 name 的 action → null，静默跳过
 *      （一条绑错字段的弹窗不该让人站着被咬）；
 *   ③ 拿到有效 action → 翻成 guard 的出口形状 { interrupt:true, reason:"ui_blocked", action }。
 *      ui_action 是带外操作，不驱动机器人身体，所以抢这一帧不会顶掉任何路线。
 * 除 uiReflex 自己的防抖账本（写在 memo 上，键名以 ui 开头，与 guard 的账本不撞）外，
 * 这里不改任何状态。
 */
function uiInterrupt(raw, memo) {
  if (typeof lib === "undefined" || !lib || !lib.ui) return null;
  const reflex = lib.ui.uiReflex;
  if (typeof reflex !== "function") return null;

  let verdict = null;
  try {
    verdict = reflex(raw, memo);
  } catch (error) {
    return null; // 抛错一律降级为「这一帧不碰 UI」，绝不打断正常反射。
  }
  if (!verdict || typeof verdict !== "object") return null;

  const action = verdict.action;
  if (!action || typeof action !== "object") return null;
  if (typeof action.name !== "string" || action.name === "") return null;

  return { interrupt: true, reason: "ui_blocked", action: action };
}

export function step(view, raw, mem) {
  // memo 缺失时给 lib.ui 一份一次性账本：它优先读 mem 再读模块级兜底，
  // 这样防抖计数一定落在它自己那份兜底上，不会变成 4Hz 连发关窗。
  const memo = mem || {};

  // ① 最高优先级：暂停 / 阻塞弹窗。放在僵尸扫描之前 —— 命中时本帧根本不需要知道僵尸在哪。
  const uiBlocked = uiInterrupt(raw, memo);
  if (uiBlocked !== null) return uiBlocked;

  const info = scan(raw, view);

  if (info.nearest < ARM_REACH) {
    // 每帧只对账一次，结果后面几个分支复用。
    const stuckDir = reconcileStuck(memo, raw);
    // 「身体证明自己挪不动」是持久锁存：只有真的挪动或接触解除才清零。
    const blocked = memo.guardEscapeBlocked === true;
    const cannotMove = blocked || stuckDir !== "";
    // 账本里还有没过期的拉黑方位 = 前几帧试过、确实挪不动。
    const noRoute = cannotMove || anyBanned(memo, raw);

    if (info.contact === 0 && !noRoute) {
      // 贴身圈里 0 只且路是通的 = 接触解除，角斗账本清空，下次重新从满额算起。
      memo.guardCornered = null;
      memo.guardEscapeBlocked = false;
    }

    const cornered = healthOf(view, raw) > CORNERED_MIN_HEALTH
      && (info.contact >= CORNERED_CROWD || (info.contact >= 1 && noRoute));

    if (cornered) {
      const phase = corneredPhase(memo, raw);
      const frame = frameOf(raw);

      // ★ 必须脱离的窗口：只许冲刺撤离，绝不续租姿态。
      //   限流 FLEE_COOLDOWN，避免每帧重发把上一脚顶掉（第 41 代的老坑）。
      if (phase === "break") {
        const lastFlee = Number(memo.guardFleeFrame);
        const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee)
          || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
        const move = lib.flee && typeof lib.flee.escape === "function" ? lib.flee.escape(raw) : null;
        if (move) {
          if (!cooled) return { interrupt: false, reason: "", action: null };
          memo.guardFleeFrame = frame;
          return {
            interrupt: true,
            reason: "cornered_break_contact_window",
            action: issueEscape(memo, raw, move),
          };
        }
        // ★ 无路可逃（四面墙 / 全被拉黑）：退回老实还手。
        //   站在原地看着被咬，损失远大于挥斧头硬换。
        return stanceAction(memo, raw, "cornered_no_exit_fight");
      }

      // 注意：这里**不再**清 guardEscapeBlocked。清掉就等于把下一帧的 cornered 掀翻，
      // 让默认逃跑分支插进来 abort 掉刚下发的姿态 —— 那正是第 47 代的死循环。
      return stanceAction(memo, raw, "cornered_fight_to_break_contact");
    }

    if (mayTradeBlows(view, raw, info)) {
      return stanceAction(memo, raw, "one_zombie_trade_blows");
    }

    // 默认路径：能跑就跑。限流，绝不顶掉自己正在跑的位移。
    const lastFlee = Number(memo.guardFleeFrame);
    if (Number.isFinite(frameOf(raw)) && Number.isFinite(lastFlee)
      && frameOf(raw) - lastFlee < FLEE_COOLDOWN_FRAMES) {
      return { interrupt: false, reason: "", action: null };
    }
    const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
    if (!move) return { interrupt: false, reason: "", action: null };
    memo.guardFleeFrame = frameOf(raw);
    return {
      interrupt: true,
      reason: stuckDir !== "" ? "zombie_stuck_switch_" + stuckDir : "zombie_at_arm_escape",
      action: issueEscape(memo, raw, move),
    };
  }

  // 接触线外：角斗账本不再成立。
  memo.guardCornered = null;

  // 2.2~5 米：静默步行拉开（第 46 代：不再奔跑），同样限流 + 对账。
  if (info.nearest <= FLEE_LINE) {
    const frame = frameOf(raw);
    const lastFlee = Number(memo.guardFleeFrame);
    const cooled = !Number.isFinite(frame) || !Number.isFinite(lastFlee) || frame - lastFlee >= FLEE_COOLDOWN_FRAMES;
    if (cooled) {
      const move = lib.flee && typeof lib.flee.action === "function" ? lib.flee.action(raw) : null;
      if (move) {
        memo.guardFleeFrame = frame;
        const stuck = reconcileStuck(memo, raw);
        return {
          interrupt: false,
          reason: stuck !== "" ? "zombie_stuck_switch_" + stuck : "zombie_near_retreat",
          action: issueEscape(memo, raw, move),
        };
      }
    }
  }

  const busy = Array.isArray(raw && raw.state && raw.state.currentActions) && raw.state.currentActions.length > 0;
  if (!busy && info.nearest > TREAT_CLEAR_DIST && hasBleeding(view) && hasCleanDressing(raw)) {
    return {
      interrupt: false,
      reason: "bleeding_safe_to_treat",
      action: { name: "bandage", params: { emergency: true } },
    };
  }

  return { interrupt: false, action: null };
}

export const CONSTANTS = {
  ARM_REACH: ARM_REACH,
  CONTACT_DIST: CONTACT_DIST,
  CORNERED_CROWD: CORNERED_CROWD,
  CORNERED_MIN_HEALTH: CORNERED_MIN_HEALTH,
  CORNERED_FIGHT_FRAMES: CORNERED_FIGHT_FRAMES,
  CORNERED_BREAK_FRAMES: CORNERED_BREAK_FRAMES,
  FLEE_LINE: FLEE_LINE,
  FLEE_COOLDOWN_FRAMES: FLEE_COOLDOWN_FRAMES
};
