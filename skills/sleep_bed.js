/**
 * Coroutine skill: 找一张床，用 sleep 原语躺下，再静默等它真的睡过去。
 *
 * ── 结论先行 ─────────────────────────────────────
 * 睡觉只有一条正路：手册里的 sleep 原语，
 *   yield ctx.call("sleep", { objectKey: "bed:2157,6086,1:2" })
 * 现场已验证：回 accepted、bedType=goodBed，紧接着 state.isAsleep 变 true，
 * 疲劳从 0.91 归零。这是唯一真正有效的入睡方式。
 *
 * ── 为什么菜单那条路被彻底删掉（别再写回来）──────────
 * onSleep（ISWorldObjectContextMenu.onSleep）走的是弹窗，**桥喂不进输入**：
 *   连着三次点下去都回 accepted，可回执里 fed 恒为空、openedUi 也恒为空；
 *   人不会睡，只会挂着 ISWaitWhileGettingUp 空转一圈然后自己起身。
 *   现场代价：疲劳不但没降，反而从 0.84 涨到 0.91。
 * 所以「扫菜单 → 挑 onSleep → 补 confirm 重试」整段逻辑已经删除，
 * 不是降级、不是备选，是废弃：它不会因为多等几帧或补一个输入就好起来。
 * 菜单扫描这条路还留下过两个坑，一并记在这：
 *   - 「休息」(onRest) 只是坐下歇着，不推进时间、压不下疲劳，不能当睡觉；
 *   - 想“等一帧”就发 nav_approach 挪一步，移动意图会把睡眠动作顶掉
 *     （recentActions 全是 ISWaitWhileGettingUp，人一次次被自己叫起来）。
 *     等待一律走 lib.waitUntil / lib.waitQuiet，睡眠窗口内零身体意图。
 *
 * ── 床 key 从哪来 ────────────────────────────────
 * 优先级：
 *   1) 当前快照 containers 里 type 为床的家具。容器编号长得像
 *      obj:2157,6086,1:2:0，把末尾的容器子索引 :0 砍掉、obj: 换成 bed:，
 *      就是 bed:2157,6086,1:2 —— 这件事由 lib.menu 的辅助函数做
 *      （lib.menuBedTargets / lib.menuBedKeysFromObject），这里不自己拼字符串。
 *   2) 容器列表里没有床（或推出的 key 不管用）时，用已知常量 bed:2157,6086,1:2 兜底。
 *      这个 key 就是现场验证过的那一张。
 *
 * 每个候选先 sleep 一次：
 *   回 ok → 只用 lib.waitUntil 静默等 isAsleep 变 true / 疲劳下降，成功就 done；
 *   回 object_not_found → 换下一个候选；
 *   别的错误（没武装、手被占、太远……）→ 记账并换下一个候选，最后如实报告。
 */

export const SKILL_META = {
  name: "sleep_bed",
  description: "Sleep via the sleep primitive with a bed objectKey (derived from bed furniture containers, known constant as fallback); verify by isAsleep and falling fatigue, waiting silently without ever issuing body intents.",
  params: {
    minThreat: "僵尸近于这个距离就不睡，默认 6",
    rounds: "静默等待最多几轮，默认 12",
    fallbackBed: "兜底床 key，分号分隔多个；默认 bed:2157,6086,1:2（空字符串表示不用兜底）"
  }
};

/** 现场验证过能睡的那张床（卧室 z=1）。 */
const DEFAULT_BED_KEY = "bed:2157,6086,1:2";

function nearestZombie(raw) {
  let nearest = Infinity;
  for (const zombie of lib.asList(((raw || {}).state || {}).nearestZombies)) {
    const distance = Number(zombie && zombie.distance);
    if (Number.isFinite(distance) && distance < nearest) nearest = distance;
  }
  return nearest;
}

function fatigueOf(raw) {
  return Number(((raw || {}).state || {}).fatigue) || 0;
}

/** "2157,6086,1:2;bed:2160,6090,1:1" 之类都收；空串直接返回空数组。 */
function parseKeys(text) {
  const out = [];
  const chunks = String(text === undefined || text === null ? "" : text).split(";");
  for (const chunk of chunks) {
    const key = chunk.trim();
    if (key !== "") out.push(key);
  }
  return out;
}

/**
 * 候选 key，按优先级排好并去重：
 * 先 containers 推出来的床（近的在前），再兜底常量。
 */
function candidateKeys(raw, fallbackText) {
  const out = [];
  const seen = {};
  const push = (key) => {
    const text = String(key === undefined || key === null ? "" : key).trim();
    if (text === "") return;
    if (seen[text] === true) return;
    seen[text] = true;
    out.push(text);
  };

  for (const bed of lib.asList(lib.menuBedTargets(raw))) push(bed && bed.key);

  const fallback = fallbackText === undefined ? DEFAULT_BED_KEY : parseKeys(fallbackText).join(";");
  for (const key of parseKeys(fallback)) push(key);

  return out;
}

/** 把一次 sleep 的回执压成可判断的文字（桥把原因写在 error 里）。 */
function sleepErrorText(result) {
  const data = (result && result.data) || {};
  const text = String((result && result.error) || data.message || data.error || "");
  return text.toLowerCase();
}

function isMissingObject(text) {
  const hay = String(text || "");
  return hay.indexOf("object_not_found") >= 0 || hay.indexOf("not_found") >= 0 || hay.indexOf("not found") >= 0;
}

export function* run(params, ctx) {
  const options = params || {};
  const minThreat = Number.isFinite(Number(options.minThreat)) ? Number(options.minThreat) : 6;
  const rounds = Number(options.rounds) || 12;

  const startRaw = ctx.raw() || {};
  if (lib.isAsleep(startRaw)) {
    return ctx.done("已经睡着了，不用再找床");
  }

  const fatigueBefore = fatigueOf(startRaw);
  const threat = nearestZombie(startRaw);
  if (threat < minThreat) {
    return ctx.done("附近 " + threat.toFixed(1) + " 格就有僵尸，睡着太危险");
  }

  const keys = candidateKeys(startRaw, options.fallbackBed);
  if (keys.length === 0) {
    return ctx.done("容器里没有床，也没有可用的兜底床 key");
  }

  yield ctx.emit("疲劳 " + fatigueBefore.toFixed(2) + "，抓着 " + keys.length + " 个床 key 去睡", "act");

  const failures = [];

  for (const key of keys) {
    const nowRaw = ctx.raw() || {};
    if (lib.isAsleep(nowRaw)) {
      return ctx.done("已经睡着了");
    }
    if (nearestZombie(nowRaw) < minThreat) {
      yield ctx.emit("僵尸靠近了，不睡了", "warn");
      return ctx.done("有僵尸逼近，放弃睡觉");
    }

    // 主路径：直接下发 sleep 原语。没有菜单、没有 probe、没有 confirm 补丁。
    const attempt = yield ctx.call("sleep", { objectKey: key });
    if (!attempt || attempt.ok !== true) {
      const text = sleepErrorText(attempt);
      if (isMissingObject(text)) {
        yield ctx.emit("这张床不认：" + key, "warn");
        failures.push(key + "=object_not_found");
        continue;
      }
      yield ctx.emit("睡觉被拒：" + (text || "未知原因"), "warn");
      failures.push(key + "=" + (text || "unknown"));
      continue;
    }

    yield ctx.emit("躺下了，安静等它睡过去", "act");

    // 关键：等待期间只打浮字，绝不下发任何身体意图，否则会把自己从床上叫起来。
    const settled = yield* lib.waitUntil(
      ctx,
      () => {
        const raw = ctx.raw() || {};
        return lib.isAsleep(raw) || fatigueOf(raw) < fatigueBefore - 0.02;
      },
      rounds,
      () => nearestZombie(ctx.raw() || {}) < 3
    );

    const endRaw = ctx.raw() || {};
    const after = fatigueOf(endRaw);
    const asleep = lib.isAsleep(endRaw);

    if (asleep || after < fatigueBefore - 0.02) {
      yield ctx.emit(
        (asleep ? "睡着了" : "睡了一觉") + "，疲劳 " + fatigueBefore.toFixed(2) + "→" + after.toFixed(2),
        "gain"
      );
      return ctx.done("用 " + key + " 睡下，疲劳降到 " + after.toFixed(2));
    }

    if (nearestZombie(endRaw) < 3) {
      yield ctx.emit("睡着时僵尸贴脸，得醒", "warn");
      return ctx.done("刚躺下就有僵尸靠近，醒了");
    }

    // ok 了却没效果：桥接受了，但人没躺下。别拿 accepted 当成功。
    failures.push(key + "=accepted_no_effect(疲劳仍 " + after.toFixed(2) + ")");
    if (!settled) {
      yield ctx.emit("这张床点了没躺下，换下一个 key", "warn");
    }
  }

  return ctx.done("试完 " + keys.length + " 个床 key 都没睡成：" + failures.join("；"));
}
