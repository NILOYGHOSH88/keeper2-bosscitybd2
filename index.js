// Keeper bot for bosscitybd2.aternos.me:28759 (PaperMC 26.4, cracked, whitelist off)
// Separate Render service: keeps the Aternos server from auto-stopping when empty.
// Does not touch bosscitybd / minehut-bots-fra.
//
// Bot connects to the LOCAL ViaProxy (127.0.0.1:25568, started by start.sh)
// as Minecraft 1.21.11; ViaProxy translates up toward the server version.
// Direct connects were kicked outdated_client for every version
// 1.21.11..1.20.1 because server-side ViaBackwards does not translate on 26.4.
// NOTE: ViaProxy v3.4.14 (latest, 2026-09-27) supports up to 26.3 only;
// 26.4 (protocol 778) support is pending upstream — start.sh always pulls
// the latest ViaProxy release so a redeploy picks it up when it lands.
const http = require('http');
const mineflayer = require('mineflayer');

const HOST = process.env.PROXY_HOST || '127.0.0.1';
const PORT = parseInt(process.env.PROXY_PORT || process.env.VIAPROXY_PORT || '25568', 10);
const USERNAME = process.env.BOT_NAME || 'Nabil';
const VERSION = process.env.BOT_VERSION || '1.21.11';

let state = 'starting';
let attempt = 0;

// Tiny health endpoint for Render + UptimeRobot keep-awake pings.
const httpPort = parseInt(process.env.PORT || '10000', 10);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`ok keeper2 state=${state} attempt=${attempt} version=${VERSION} via=${HOST}:${PORT}\n`);
}).listen(httpPort, () => log('health server on port ' + httpPort));

function log(...a) { console.log(new Date().toISOString(), ...a); }
console.error = () => {}; // minecraft-protocol dumps full stacks; our ERROR line covers it

function connect() {
  attempt++;
  state = 'connecting';
  log(`connect attempt ${attempt} as ${USERNAME} -> ViaProxy ${HOST}:${PORT} version=${VERSION} (target bosscitybd2.aternos.me:28759)`);
  let spawned = false;
  let settled = false;
  const bot = mineflayer.createBot({
    host: HOST, port: PORT, username: USERNAME, auth: 'offline', version: VERSION,
    checkTimeoutInterval: 60 * 1000,
  });

  const spawnTimeout = setTimeout(() => {
    if (!spawned) { log('spawn timeout 90s, retrying'); try { bot.quit(); } catch (e) {} }
  }, 90000);

  bot.once('login', () => log('LOGIN ok version=' + VERSION));
  bot.once('spawn', () => {
    spawned = true;
    state = 'spawned';
    clearTimeout(spawnTimeout);
    log('SPAWN OK version=' + VERSION + ' pos=' + bot.entity.position.toString());
    const idle = setInterval(() => {
      try {
        bot.look(Math.random() * Math.PI * 2, (Math.random() - 0.5) * 0.6, false);
        if (Math.random() < 0.4) bot.swingArm();
      } catch (e) {}
    }, 45000);
    bot.once('end', () => clearInterval(idle));
  });
  bot.on('kicked', (r) => log('KICKED:', String(r).slice(0, 500)));
  bot.on('error', (e) => log('ERROR:', e && e.message));
  bot.once('end', (reason) => {
    if (settled) return; settled = true;
    state = 'disconnected';
    clearTimeout(spawnTimeout);
    const wait = spawned ? 60000 : 10000;
    log(`disconnected (${reason}); reconnect in ${wait / 1000}s`);
    setTimeout(connect, wait);
  });
}

connect();
