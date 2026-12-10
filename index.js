// Keeper bot for bosscitybd2.aternos.me:28759 (PaperMC 26.3, cracked, whitelist off)
// Separate Render service: keeps the Aternos server from auto-stopping when empty.
// Does not touch bosscitybd / minehut-bots-fra.
//
// Bot connects to the LOCAL ViaProxy (127.0.0.1:25568, started by start.sh)
// as Minecraft 1.21.11; ViaProxy translates up toward the server version.
// NOTE: ViaProxy v3.4.14 (latest, 2026-09-27) supports up to 26.3 only;
// 26.4 (protocol 778) support is pending upstream — start.sh always pulls
// the latest ViaProxy release so a redeploy picks it up when it lands.
//
// Behaviour (owner order 2026-12-09 23:41 +06): move around a lot like a
// real human, but stay ban-safe for Render/Aternos:
//  - wanders on foot around the houses, looks around, jumps, sneaks,
//    swings arm, pauses idle, varied pace, occasional short sprint
//  - stays within ~40 blocks of the house area, simple ground checks,
//    stops and eats (if carrying food) when health is low
//  - NEVER breaks/places blocks, no chat spam (rare friendly line only
//    when another player is online, at most every ~10-20 min)
//  - single connection only; reconnect backoff >= 60s, 5 min after a
//    kick/throttle — no fast join-leave churn
//
// Placeholder guard (2026-12-10): while the real server is offline,
// Aternos answers with a placeholder/offline server that happily
// spawns the bot — state=spawned, but it is NOT the real world, and
// the bot then never notices when the real server comes Online
// (verified 12:04 +06: server Online, bot stuck in placeholder,
// no join, server auto-stopped). So:
//  - spawn position outside the house area (x -50..70, z -50..70,
//    y 40..120; real spawn is 10,67,18) = placeholder: wait 30s
//    (re-checking position), then quit and reconnect after 20s.
//  - a system message mentioning the server being offline triggers
//    the same placeholder escape.
//  - safety net wherever it spawned: every 4 min gracefully quit
//    and reconnect after 20s, so a placeholder trap can delay the
//    real join by at most ~4 min, and on the real server the bot
//    is back long before the ~6 min empty-server auto-stop.
const http = require('http');
const mineflayer = require('mineflayer');

const HOST = process.env.PROXY_HOST || '127.0.0.1';
const PORT = parseInt(process.env.PROXY_PORT || process.env.VIAPROXY_PORT || '25568', 10);
const USERNAME = process.env.BOT_NAME || 'Nabil';
const VERSION = process.env.BOT_VERSION || '1.21.11';

// House area (rebuilt 2026-12-10 on 26.3): house1 6,62,6  house2 18,62,6
// world spawn 10,67,18
const HOME = { x: 12, z: 10 };
const HOME_RADIUS = 40;
const WAYPOINTS = [
  { x: 8, z: 14 },   // in front of house 1
  { x: 20, z: 14 },  // in front of house 2
  { x: 14, z: 20 },  // yard south of houses, near spawn
  { x: 12, z: 0 },   // north side
  { x: 2, z: 10 },
  { x: 24, z: 10 },
];
const CHAT_LINES = [
  'Assalamu alaikum! Kemon acho?',
  'Ghor duto darun hoyeche, tai na?',
  'Ami ekhanei achi, ghure beracchi.',
  'Ajke weather ta khub valo.',
];
const FOOD_NAMES = ['cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton',
  'bread', 'baked_potato', 'apple', 'golden_apple', 'cooked_cod', 'cooked_salmon', 'carrot'];

let state = 'starting';
let attempt = 0;
let connecting = false; // single connection only
let lastError = '-';
let diag = '-'; // spawn / pre-first-move position+yaw+pitch, for diagnosis

// Tiny health endpoint for Render + UptimeRobot keep-awake pings.
const httpPort = parseInt(process.env.PORT || '10000', 10);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`ok keeper2 state=${state} attempt=${attempt} version=${VERSION} via=${HOST}:${PORT} last=${lastError} diag=${diag}\n`);
}).listen(httpPort, () => log('health server on port ' + httpPort));

function log(...a) { console.log(new Date().toISOString(), ...a); }
// Compact position/rotation snapshot for logs + health diag= field.
// Non-finite values show as-is (NaN/Infinity) — that is the point:
// Paper's "Invalid move player packet" means exactly that was sent.
function fmtDiag(bot, label) {
  const e = bot && bot.entity;
  if (!e || !e.position) return label + ':no-entity';
  const f = (n) => (typeof n === 'number' ? n.toFixed(2) : String(n));
  return `${label}:pos=${f(e.position.x)},${f(e.position.y)},${f(e.position.z)}`
    + ` yaw=${f(e.yaw)} pitch=${f(e.pitch)} ground=${e.onGround}`;
}
console.error = () => {}; // minecraft-protocol dumps full stacks; our ERROR line covers it
const rand = (min, max) => min + Math.random() * (max - min);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

function connect() {
  if (connecting) return;
  connecting = true;
  attempt++;
  state = 'connecting';
  log(`connect attempt ${attempt} as ${USERNAME} -> ViaProxy ${HOST}:${PORT} version=${VERSION} (target bosscitybd2.aternos.me:28759)`);
  let spawned = false;
  let settled = false;
  let longCooldown = false;
  let stopBehaviour = null;
  let reconnectWait = null;   // explicit wait for placeholder/recycle quits
  let placeholderTimer = null;
  let recycleTimer = null;
  let placeholderSuspected = false; // offline system message seen pre-spawn
  const bot = mineflayer.createBot({
    host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION,
    checkTimeoutInterval: 60 * 1000,
  });

  function finish(reason) {
    if (settled) return; settled = true;
    connecting = false;
    state = 'disconnected';
    clearTimeout(spawnTimeout);
    clearTimeout(placeholderTimer);
    clearTimeout(recycleTimer);
    if (stopBehaviour) stopBehaviour();
    // Ban-safe pacing: never churn. Only throttle/ban/whitelist kicks get
    // the long cool-down; a plain "target unreachable" kick while Aternos
    // is offline must retry in 60s or the bot misses the short window
    // after the owner presses Start (auto-stop takes only minutes).
    // Placeholder/recycle quits set reconnectWait=20s explicitly: those
    // are planned, slow cycles (30s/4min connected), not churn.
    const wait = reconnectWait !== null ? reconnectWait
      : longCooldown ? 5 * 60 * 1000 : 60 * 1000;
    log(`disconnected (${reason}); reconnect in ${wait / 1000}s`);
    setTimeout(connect, wait);
  }

  const spawnTimeout = setTimeout(() => {
    if (spawned) return;
    log('spawn timeout 90s, retrying');
    lastError = 'spawn-timeout';
    try { bot.quit(); } catch (e) {}
    // quit() on a half-open login may never emit 'end' — force-settle
    // so the reconnect loop can never wedge on a hanging proxy.
    setTimeout(() => finish('spawn-timeout'), 10000);
  }, 90000);

  // Real world = house area around spawn 10,67,18. The Aternos
  // placeholder spawns the bot somewhere unrelated (or at 0,0,0).
  function inRealWorld() {
    const p = bot.entity && bot.entity.position;
    return !!(p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
      && p.x >= -50 && p.x <= 70 && p.z >= -50 && p.z <= 70
      && p.y >= 40 && p.y <= 120);
  }

  // Planned graceful quit + reconnect after 20s. 'end' may not fire
  // through ViaProxy, so force-settle after 10s like the kick path.
  function quitAndReconnect(reason) {
    if (settled) return;
    reconnectWait = 20 * 1000;
    state = 'recycling';
    log(reason + ': quitting gracefully, reconnect in 20s');
    try { bot.quit(); } catch (e) {}
    setTimeout(() => finish(reason), 10000);
  }

  // Safety net: wherever we spawned, recycle every 4 minutes. On the
  // real server we are back in ~20s+login, well inside the ~6 min
  // empty-server auto-stop; in a placeholder we escape within 4 min
  // of the real server coming Online.
  function scheduleRecycle() {
    clearTimeout(recycleTimer);
    recycleTimer = setTimeout(() => quitAndReconnect('recycle-4min'), 4 * 60 * 1000);
  }

  function enterRealWorld() {
    state = 'spawned';
    lastError = '-';
    diag = fmtDiag(bot, 'spawn');
    log('SPAWN OK (real world) version=' + VERSION + ' ' + diag);
    if (!stopBehaviour) stopBehaviour = startHumanBehaviour(bot);
    scheduleRecycle();
  }

  // Placeholder escape: wait 30s, re-check position first (the spawn
  // position packet can settle late); only quit if still outside.
  function handlePlaceholder(why) {
    if (settled || placeholderTimer) return;
    state = 'placeholder';
    lastError = 'placeholder:' + why;
    log('PLACEHOLDER suspected (' + why + ') pos='
      + (bot.entity ? bot.entity.position.toString() : '?')
      + '; re-checking in 30s');
    placeholderTimer = setTimeout(() => {
      placeholderTimer = null;
      if (settled) return;
      if (inRealWorld() && !placeholderSuspected) {
        log('placeholder check: position now inside house area, staying');
        enterRealWorld();
      } else {
        quitAndReconnect('placeholder-escape');
      }
    }, 30000);
    scheduleRecycle();
  }

  bot.once('login', () => log('LOGIN ok version=' + VERSION));
  bot.once('spawn', () => {
    spawned = true;
    clearTimeout(spawnTimeout);
    if (placeholderSuspected) handlePlaceholder('offline-message');
    else if (inRealWorld()) enterRealWorld();
    else handlePlaceholder('pos-outside-house-area');
  });
  // System/game-info messages only — player chat must never trigger
  // this. Log them (diagnosis) and escape if they say the server is
  // offline / a placeholder.
  bot.on('message', (jsonMsg, position) => {
    try {
      if (position !== 'system' && position !== 'game_info') return;
      const text = String(jsonMsg && jsonMsg.toString ? jsonMsg.toString() : jsonMsg)
        .replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!text) return;
      log('SYSTEM MSG:', text);
      if (/server is offline|currently offline|offline server|placeholder|not (yet )?online|server (is )?starting/i.test(text)) {
        placeholderSuspected = true;
        if (spawned) handlePlaceholder('offline-message');
      }
    } catch (e) {}
  });
  bot.on('kicked', (r) => {
    const text = String(r).slice(0, 500);
    lastError = 'kicked:' + text.replace(/\s+/g, ' ').slice(0, 160);
    // Only throttle/ban/whitelist get the 5 min cool-down. An
    // "Invalid move player packet" kick must retry in 60s, or the
    // empty Aternos server auto-stops before the bot returns.
    if (/throttl|too fast|banned|whitelist|not whitelisted/i.test(text)) longCooldown = true;
    log('KICKED:', text);
    // A kick does not always produce an 'end' event through ViaProxy;
    // force-settle so the 60s reconnect can never wedge.
    setTimeout(() => finish('kicked'), 10000);
  });
  bot.on('error', (e) => {
    lastError = 'error:' + String(e && e.message).replace(/\s+/g, ' ').slice(0, 160);
    log('ERROR:', e && e.message);
  });
  bot.once('end', (reason) => finish(reason));
}

// ---------------- human-like activity ----------------
function startHumanBehaviour(bot) {
  let alive = true;
  let target = null;          // {x,z} current walk goal
  // Movement safety, round 2 (2026-12-10): bot joined 12:54:30 and
  // was kicked 12:54:49 "Invalid move player packet received" —
  // ~19s in, exactly when the old 20s settle ended and the first
  // lookAround() fired a full random-turn bot.look(yaw,pitch,false).
  // Paper sends that kick when a move packet carries a non-finite
  // position/rotation. Suspects: mineflayer's smooth (force=false)
  // look interpolation, a non-finite/out-of-range spawn yaw/pitch
  // coming through ViaProxy translation, or physics simulating a
  // fall through a not-yet-loaded spawn chunk. So now, in order:
  //  1. settle 30s: physics OFF, no controls, no look, no swing —
  //     nothing that can emit a move packet while chunks load.
  //  2. require position stable across 10 ticks (4s) AND the block
  //     below loaded before anything moves (max wait 75s).
  //  3. probe: ONE tiny look change (+0.05 rad) from the current
  //     yaw/pitch via bot.look(yaw,pitch,true) — force=true, no
  //     smooth interpolation — then wait 6s. Surviving the probe
  //     proves rotation packets are accepted.
  //  4. only then idle/walk, with turn rate clamped per tick and
  //     small look deltas instead of random full turns.
  // A server teleport ('forcedMove') restarts the settle.
  let mode = 'settle';        // settle | probe | idle | walk
  let settleStart = Date.now();
  let modeUntil = settleStart + 30000;
  let stableTicks = 0;
  let lastPos = null;
  let lastGood = null;        // last finite {x,y,z,yaw,pitch}
  let walkForwardAt = 0;      // look first, forward a tick later
  let sprinting = false;
  let sneaking = false;
  let lastChat = Date.now();
  let nextChatIn = rand(10, 20) * 60 * 1000;
  let eating = false;

  const now = () => Date.now();
  const pos = () => bot.entity.position;
  const distHome = () => Math.hypot(pos().x - HOME.x, pos().z - HOME.z);

  function clearControls() {
    try { bot.clearControlStates(); } catch (e) {}
    sprinting = false; sneaking = false;
  }

  function posFinite() {
    const p = pos();
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
  }
  function rotFinite() {
    return Number.isFinite(bot.entity.yaw) && Number.isFinite(bot.entity.pitch);
  }
  const wrapYaw = (y) => {
    let w = y % (Math.PI * 2);
    if (w > Math.PI) w -= Math.PI * 2;
    if (w < -Math.PI) w += Math.PI * 2;
    return w;
  };
  const clampPitch = (p) => Math.max(-1.4, Math.min(1.4, p));

  // Sanitise the entity itself: mineflayer's physics loop sends
  // position_look from bot.entity every tick, so a non-finite
  // spawn yaw/pitch (ViaProxy translation suspect) would poison
  // every packet even if we never call bot.look. Restore the last
  // known-good values, or 0/0 if we have none yet.
  function sanitiseEntity() {
    if (!bot.entity) return;
    if (!rotFinite()) {
      log('WARN non-finite rotation ' + fmtDiag(bot, 'bad-rot') + '; resetting');
      bot.entity.yaw = lastGood ? lastGood.yaw : 0;
      bot.entity.pitch = lastGood ? lastGood.pitch : 0;
    } else {
      bot.entity.yaw = wrapYaw(bot.entity.yaw);
      bot.entity.pitch = clampPitch(bot.entity.pitch);
    }
    if (!posFinite() && lastGood) {
      log('WARN non-finite position ' + fmtDiag(bot, 'bad-pos') + '; restoring last good');
      bot.entity.position.set(lastGood.x, lastGood.y, lastGood.z);
      if (bot.entity.velocity) bot.entity.velocity.set(0, 0, 0);
    }
    if (posFinite() && rotFinite()) {
      lastGood = {
        x: pos().x, y: pos().y, z: pos().z,
        yaw: bot.entity.yaw, pitch: bot.entity.pitch,
      };
    }
  }

  // Every rotation packet goes through here: finite yaw/pitch only,
  // yaw normalised to [-PI, PI], pitch clamped well inside the
  // protocol range, turn rate clamped to 0.35 rad per call so we
  // never snap 180 degrees in one packet, and force=true so
  // mineflayer sets the rotation directly instead of running its
  // smooth-look interpolation (round-1 suspect).
  function safeLook(yaw, pitch) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch) || !rotFinite()) return;
    const delta = wrapYaw(wrapYaw(yaw) - bot.entity.yaw);
    const step = Math.max(-0.35, Math.min(0.35, delta));
    const y = wrapYaw(bot.entity.yaw + step);
    try { bot.look(y, clampPitch(pitch), true); } catch (e) {}
  }

  function lookTowards(x, z, pitch) {
    if (!posFinite() || !Number.isFinite(x) || !Number.isFinite(z)) return;
    const dx = x - pos().x, dz = z - pos().z;
    if (Math.abs(dx) < 0.01 && Math.abs(dz) < 0.01) return; // already there
    const yaw = Math.atan2(-dx, dz); // MC yaw: 0 = +z (south)
    safeLook(yaw, pitch !== undefined ? pitch : rand(-0.15, 0.1));
  }

  function lookAround() {
    if (!posFinite() || !rotFinite()) return;
    // Small human glance from where we already face — never a
    // random full turn in a single packet.
    safeLook(bot.entity.yaw + rand(-0.8, 0.8), rand(-0.35, 0.25));
    if (Math.random() < 0.5) { try { bot.swingArm(); } catch (e) {} }
  }

  function chooseTarget() {
    if (distHome() > HOME_RADIUS - 6 || Math.random() < 0.55) {
      const w = pick(WAYPOINTS);
      return { x: w.x + rand(-3, 3), z: w.z + rand(-3, 3) };
    }
    // random point in the yard, kept inside the home radius
    const a = rand(0, Math.PI * 2), r = rand(4, HOME_RADIUS - 8);
    return { x: HOME.x + Math.cos(a) * r, z: HOME.z + Math.sin(a) * r };
  }

  function startWalk() {
    target = chooseTarget();
    mode = 'walk';
    modeUntil = now() + rand(8000, 25000);
    // Gentle, packet-safe walking only: plain forward at walk pace.
    // No sprint, no sneak+forward, no strafe — combined control
    // states through ViaProxy translation are what got the bot
    // kicked for an invalid move packet. Still human: varied
    // destinations, pauses, looking around, rare little jumps.
    sprinting = false;
    sneaking = false;
    lookTowards(target.x, target.z);
    // Rotation first, forward from the next tick: never change
    // facing and start moving in the same packet burst.
    walkForwardAt = now() + 450;
    try {
      bot.setControlState('forward', false);
      bot.setControlState('sprint', false);
      bot.setControlState('sneak', false);
      bot.setControlState('left', false);
      bot.setControlState('right', false);
    } catch (e) {}
  }

  function startIdle() {
    mode = 'idle';
    modeUntil = now() + rand(3000, 12000);     // short human pauses
    clearControls();
    lookAround();
  }

  // Ground safety: is there solid ground a step ahead / below?
  function groundAhead() {
    try {
      const yaw = bot.entity.yaw;
      const dx = -Math.sin(yaw), dz = Math.cos(yaw);
      for (const dy of [-1, -2, -3]) {
        const b = bot.blockAt(pos().offset(dx * 1.2, dy, dz * 1.2));
        if (b && b.boundingBox === 'block') return true;
      }
      return false;
    } catch (e) { return true; }
  }
  function inDangerBlock() {
    try {
      const b = bot.blockAt(pos().offset(0, 0.1, 0));
      return b && /lava|fire|magma/.test(b.name);
    } catch (e) { return false; }
  }

  async function maybeEat() {
    if (eating || !bot.inventory) return;
    if (bot.food > 14 && bot.health > 10) return;
    const food = bot.inventory.items().find((i) => FOOD_NAMES.includes(i.name));
    if (!food) return;
    eating = true;
    clearControls();
    try { await bot.equip(food, 'hand'); await bot.consume(); log('ate ' + food.name); }
    catch (e) {}
    eating = false;
  }

  function maybeChat() {
    if (now() - lastChat < nextChatIn) return;
    const others = Object.keys(bot.players || {}).filter((n) => n !== USERNAME);
    if (others.length === 0) return; // never talk to an empty server
    lastChat = now();
    nextChatIn = rand(10, 20) * 60 * 1000;
    try { bot.chat(pick(CHAT_LINES)); } catch (e) {}
  }

  // Ground chunk loaded? blockAt returns null for unloaded chunks.
  function groundLoaded() {
    try { return !!bot.blockAt(pos().offset(0, -1, 0)); } catch (e) { return false; }
  }

  function enterSettle(ms, why) {
    mode = 'settle';
    settleStart = now();
    modeUntil = settleStart + ms;
    stableTicks = 0;
    lastPos = null;
    clearControls();
    // Physics off while settling: no simulated fall through an
    // unloaded spawn chunk, no move packets from the physics loop.
    try { bot.physicsEnabled = false; } catch (e) {}
    log('behaviour: settle ' + Math.round(ms / 1000) + 's (' + why + ') ' + fmtDiag(bot, 'settle'));
  }

  // Server teleport/respawn: position was just forced — re-settle
  // before moving again instead of trusting the new spot instantly.
  function onForcedMove() {
    if (!alive) return;
    log('behaviour: forcedMove (teleport) ' + fmtDiag(bot, 'teleport'));
    sanitiseEntity();
    enterSettle(10000, 'after teleport');
  }
  bot.on('forcedMove', onForcedMove);

  sanitiseEntity();
  enterSettle(30000, 'spawn');
  const tick = setInterval(() => {
    if (!alive || !bot.entity) return;
    try {
      sanitiseEntity();
      if (!posFinite()) { clearControls(); return; }
      if (mode === 'settle') {
        clearControls();
        // Track position stability across ticks (400ms each).
        const p = pos();
        if (lastPos && Math.hypot(p.x - lastPos.x, p.y - lastPos.y, p.z - lastPos.z) < 0.01) {
          stableTicks++;
        } else stableTicks = 0;
        lastPos = { x: p.x, y: p.y, z: p.z };
        const waited = now() - settleStart;
        const ready = now() > modeUntil && stableTicks >= 10 && groundLoaded();
        if (!ready && waited < 75000) return;
        if (!ready) log('behaviour: settle max-wait hit, probing anyway stableTicks='
          + stableTicks + ' groundLoaded=' + groundLoaded());
        // Probe: physics back on, one tiny forced look, then wait.
        try { bot.physicsEnabled = true; } catch (e) {}
        diag = fmtDiag(bot, 'pre-move');
        log('behaviour: settle done, probe look ' + diag);
        mode = 'probe';
        modeUntil = now() + 6000;
        if (rotFinite()) {
          try {
            bot.look(wrapYaw(bot.entity.yaw + 0.05),
              clampPitch(bot.entity.pitch), true);
          } catch (e) {}
        }
        return;
      }
      if (mode === 'probe') {
        clearControls();
        if (now() > modeUntil) {
          diag = fmtDiag(bot, 'probe-ok');
          log('behaviour: probe survived 6s, starting idle/walk ' + diag);
          startIdle();
        }
        return;
      }
      // low health: stop, sneak, eat if possible — don't die pointlessly
      if (bot.health !== undefined && bot.health <= 8) {
        if (mode !== 'idle') startIdle();
        bot.setControlState('sneak', true);
        maybeEat();
        return;
      }
      maybeEat();
      maybeChat();

      if (mode === 'walk' && target) {
        const d = Math.hypot(target.x - pos().x, target.z - pos().z);
        if (d < 1.6 || now() > modeUntil || distHome() > HOME_RADIUS + 5) { startIdle(); return; }
        if (inDangerBlock() || !groundAhead()) { // cliff/lava ahead: turn away
          clearControls(); lookAround(); startIdle(); return;
        }
        lookTowards(target.x, target.z);
        bot.setControlState('forward', now() >= walkForwardAt);
        bot.setControlState('sprint', false);
        bot.setControlState('sneak', false);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
        // hop over a block only when actually blocked; rare idle hop
        if (bot.entity.isCollidedHorizontally && bot.entity.onGround) {
          bot.setControlState('jump', true);
          setTimeout(() => { try { bot.setControlState('jump', false); } catch (e) {} }, 180);
        } else if (Math.random() < 0.005 && bot.entity.onGround) {
          bot.setControlState('jump', true);
          setTimeout(() => { try { bot.setControlState('jump', false); } catch (e) {} }, 160);
        }
        if (Math.random() < 0.03) bot.swingArm();
      } else { // idle
        if (Math.random() < 0.25) lookAround();
        if (now() > modeUntil) startWalk();
      }
    } catch (e) {}
  }, 400);

  // Extra anti-AFK look even between ticks (kept gentle).
  const lookTimer = setInterval(() => { if (alive && mode === 'idle') lookAround(); }, 20000);

  return function stop() {
    alive = false;
    clearInterval(tick);
    clearInterval(lookTimer);
    try { bot.removeListener('forcedMove', onForcedMove); } catch (e) {}
    clearControls();
  };
}

connect();
