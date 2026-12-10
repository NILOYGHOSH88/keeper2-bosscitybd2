// Keeper bot for bosscitybd2.aternos.me:28759 (PaperMC 26.4, cracked, whitelist off)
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

// Tiny health endpoint for Render + UptimeRobot keep-awake pings.
const httpPort = parseInt(process.env.PORT || '10000', 10);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`ok keeper2 state=${state} attempt=${attempt} version=${VERSION} via=${HOST}:${PORT} last=${lastError}\n`);
}).listen(httpPort, () => log('health server on port ' + httpPort));

function log(...a) { console.log(new Date().toISOString(), ...a); }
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
  const bot = mineflayer.createBot({
    host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION,
    checkTimeoutInterval: 60 * 1000,
  });

  function finish(reason) {
    if (settled) return; settled = true;
    connecting = false;
    state = 'disconnected';
    clearTimeout(spawnTimeout);
    if (stopBehaviour) stopBehaviour();
    // Ban-safe pacing: never churn. Only throttle/ban/whitelist kicks get
    // the long cool-down; a plain "target unreachable" kick while Aternos
    // is offline must retry in 60s or the bot misses the short window
    // after the owner presses Start (auto-stop takes only minutes).
    const wait = longCooldown ? 5 * 60 * 1000 : 60 * 1000;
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

  bot.once('login', () => log('LOGIN ok version=' + VERSION));
  bot.once('spawn', () => {
    spawned = true;
    state = 'spawned';
    lastError = '-';
    clearTimeout(spawnTimeout);
    log('SPAWN OK version=' + VERSION + ' pos=' + bot.entity.position.toString());
    stopBehaviour = startHumanBehaviour(bot);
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
  // settle: stand perfectly still after spawn while chunks load.
  // Moving/looking before the spawn chunk settles produced Paper's
  // "Invalid move player packet" kick ~9s after join (2026-12-10).
  let mode = 'settle';        // settle | idle | walk
  let modeUntil = Date.now() + 20000;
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

  // Every rotation packet goes through here: finite yaw/pitch only,
  // yaw normalised to [-PI, PI], pitch clamped well inside the
  // protocol range. A NaN/out-of-range rotation is exactly what
  // Paper rejects as "Invalid move player packet".
  function safeLook(yaw, pitch) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    let y = yaw % (Math.PI * 2);
    if (y > Math.PI) y -= Math.PI * 2;
    if (y < -Math.PI) y += Math.PI * 2;
    const p = Math.max(-1.4, Math.min(1.4, pitch));
    try { bot.look(y, p, false); } catch (e) {}
  }

  function lookTowards(x, z, pitch) {
    if (!posFinite() || !Number.isFinite(x) || !Number.isFinite(z)) return;
    const dx = x - pos().x, dz = z - pos().z;
    if (Math.abs(dx) < 0.01 && Math.abs(dz) < 0.01) return; // already there
    const yaw = Math.atan2(-dx, dz); // MC yaw: 0 = +z (south)
    safeLook(yaw, pitch !== undefined ? pitch : rand(-0.15, 0.1));
  }

  function lookAround() {
    if (!posFinite()) return;
    safeLook(rand(-Math.PI, Math.PI), rand(-0.35, 0.25));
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
    try {
      bot.setControlState('forward', true);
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

  clearControls(); // settle period: no controls, no look, just stand
  log('behaviour: settling 20s before first movement');
  const tick = setInterval(() => {
    if (!alive || !bot.entity) return;
    try {
      if (!posFinite()) { clearControls(); return; }
      if (mode === 'settle') {
        clearControls();
        if (now() > modeUntil) { log('behaviour: settle done, starting idle/walk'); startIdle(); }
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
        bot.setControlState('forward', true);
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
    clearControls();
  };
}

connect();
