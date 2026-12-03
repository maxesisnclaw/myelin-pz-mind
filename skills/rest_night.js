export const SKILL_META = {
  name: "rest_night",
  description:
    "Secure the current indoor safehouse (close doors, pull curtains), move to a bedroom, locate a valid bed objectKey, sleep via the native sleep primitive, and wait quietly without moving until waking up.",
  params: {
    allowDayNap: "allow sleeping during daytime even at moderate fatigue (default false)",
    maxSleepTicks: "maximum quiet ticks to stay in coroutine while asleep (default 180)",
  },
};

const SLEEP_FN = "ISWorldObjectContextMenu.onSleep";

// 床键实测格式（后台实测 accepted:true / bedType goodBed）：
//   bed:<floor(x)>,<floor(y)>,<round(z)>:<index>，index 从 1 开始
// 键用的是「床自己所在的格子」，不是玩家格子；床离玩家 1~2 格是常态，
// 所以按玩家当前格做半径 3 的螺旋扫描，逐个试键即可命中。
const BED_RADIUS = 3;
const BED_INDEX_MAX = 2;
const MAX_TILE_TRIES = 32;
const MAX_SLEEP_CALLS = 50;
const MAX_REFUSALS = 3;
const WALK_TO_BED_TICKS = 120;
const SECOND_NAP_TICKS = 60;

function spiralTiles(cx, cy, radius) {
  const out = [];
  for (let r = 0; r <= radius; r += 1) {
    for (let dx = -r; dx <= r; dx += 1) {
      for (let dy = -r; dy <= r; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        out.push({ x: cx + dx, y: cy + dy });
      }
    }
  }
  return out;
}

function bedKey(tile, z, index) {
  return "bed:" + Math.floor(tile.x) + "," + Math.floor(tile.y) + "," + Math.round(z) + ":" + index;
}

// sleep 的应答可能是 {ok, accepted, bedType} 也可能是 {ok, data:{accepted, ...}}，两种都认。
function readReply(reply) {
  const data = reply && reply.data && typeof reply.data === "object" ? reply.data : {};
  const err = String((reply && reply.error) || data.error || "").toLowerCase();
  const accepted =
    Boolean(reply && reply.ok) && reply.accepted !== false && data.accepted !== false && err === "";
  return { accepted, err };
}

// 只有「这个格子没有床」才值得换下一个格子；其余错误是真拒绝，记下来但也要换格子再试一次。
function isMissingBed(err) {
  if (err === "") return false;
  return /not_found|no_bed|no_object|no_such|missing/.test(err);
}

export function* run(params, ctx) {
  const opts = params || {};
  const allowDayNap = opts.allowDayNap === true;
  const maxSleepTicks = Math.max(40, Math.min(300, Math.round(lib.numOf(opts.maxSleepTicks, 180))));

  let raw = ctx.raw() || {};
  const fatigueBefore = lib.numOf(raw.state && raw.state.fatigue, 0);

  if (lib.isPlayerAsleep(raw)) {
    yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
    return ctx.done("已自然醒来，当前疲劳 " + Math.round(lib.numOf((ctx.raw() && ctx.raw().state || {}).fatigue, 0) * 100) + "%");
  }

  let pos = lib.playerPos(raw);
  if (pos.isOutside) {
    return ctx.done("目前在室外，不能直接睡觉；请先用 enter_and_clear 进一栋安全屋");
  }

  if (!allowDayNap && !lib.isEveningHour(raw) && fatigueBefore < 0.55) {
    return ctx.done("现在还是白天且疲劳较低（" + Math.round(fatigueBefore * 100) + "%），暂无需睡觉");
  }

  if (!lib.isIndoorSafe(raw)) {
    return ctx.done("屋内仍有未隔墙僵尸，不安全，暂不入睡");
  }

  for (const door of lib.openExteriorDoors(raw).slice(0, 3)) {
    yield ctx.call("door_toggle", { objectKey: door.objectKey, op: "close" });
  }
  for (const win of lib.openCurtainWindows(ctx.raw()).slice(0, 4)) {
    yield ctx.call("door_toggle", { objectKey: win.objectKey, op: "curtain_toggle" });
  }

  pos = lib.playerPos(ctx.raw());
  if (!/bedroom/i.test(pos.roomName)) {
    const navParams = { roomName: "bedroom", run: false, threatGuard: true };
    if (pos.buildingDefId !== null) navParams.buildingDefId = pos.buildingDefId;
    yield ctx.call("nav_room", navParams);
  }

  raw = ctx.raw() || {};
  if (!lib.isIndoorSafe(raw)) {
    return ctx.done("进入卧室后发现威胁，中止入睡");
  }
  pos = lib.playerPos(raw);

  const z = Math.round(pos.z);
  const tiles = spiralTiles(Math.floor(pos.x), Math.floor(pos.y), BED_RADIUS);

  // 可选加速：只读探一次脚下格有没有 onSleep 菜单项。探不到也照常硬试键，探到就把这一格排最前。
  let probeHit = false;
  const hint = yield* lib.probeWorldPath(ctx, tiles[0].x, tiles[0].y, z, SLEEP_FN, null, 4);
  if (hint) probeHit = true;

  let sleepAccepted = false;
  let chosenKey = "";
  let refusalReason = "";
  let refusals = 0;
  let tilesTried = 0;
  let calls = 0;

  for (let i = 0; i < tiles.length && !sleepAccepted; i += 1) {
    if (tilesTried >= MAX_TILE_TRIES || calls >= MAX_SLEEP_CALLS) break;
    const tile = tiles[i];
    tilesTried += 1;
    for (let idx = 1; idx <= BED_INDEX_MAX && !sleepAccepted; idx += 1) {
      const key = bedKey(tile, z, idx);
      const reply = yield ctx.call("sleep", { objectKey: key });
      calls += 1;
      const meta = readReply(reply);
      if (meta.accepted) {
        sleepAccepted = true;
        chosenKey = key;
        break;
      }
      if (isMissingBed(meta.err)) continue; // 这一格这一档没有床，试下一档/下一格
      refusalReason = meta.err || "refused";
      refusals += 1;
      break; // 有床但引擎拒绝，换下一格再试
    }
    if (refusals >= MAX_REFUSALS) break;
  }

  if (!sleepAccepted) {
    return ctx.done(
      refusalReason !== ""
        ? "找到床但被引擎拒绝入睡：" + refusalReason
        : "脚下及周边 " + tilesTried + " 格都没试出可用床位（" + (pos.roomName || "当前房间") + "），可换一间卧室或民居" +
          (probeHit ? "（菜单探测有睡眠项，键格式可能不同）" : "")
    );
  }

  yield ctx.emit("上床睡觉（" + chosenKey + "）", "act");

  // sleep 原语是「自己走过去再躺下」：实测距离 6 格时要走好几秒，24 tick 远远不够。
  let fellAsleep = yield* lib.waitUntil(ctx, (snap) => lib.isPlayerAsleep(snap), WALK_TO_BED_TICKS);
  if (!fellAsleep) {
    // 再补一次同一个键（身体可能被打断或路由失败），然后再给一段入睡时间。
    yield ctx.call("sleep", { objectKey: chosenKey });
    fellAsleep = yield* lib.waitUntil(ctx, (snap) => lib.isPlayerAsleep(snap), SECOND_NAP_TICKS);
  }
  if (!fellAsleep) {
    return ctx.done("已走到床边但未进入睡眠（可能不够困或受痛/惊恐影响）");
  }

  yield* lib.waitUntil(ctx, (snap) => !lib.isPlayerAsleep(snap), maxSleepTicks);
  const endState = (ctx.raw() && ctx.raw().state) || {};
  return ctx.done(
    "一觉醒来！第 " + (endState.gameDay || "?") + " 天，疲劳 " +
    Math.round(fatigueBefore * 100) + "% -> " + Math.round(lib.numOf(endState.fatigue, 0) * 100) + "%"
  );
}
