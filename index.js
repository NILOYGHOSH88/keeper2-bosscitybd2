// Keeper bot for bosscitybd2.aternos.me:28759 (PaperMC 26.4, cracked, whitelist off)
// Separate Render service: keeps the Aternos server from auto-stopping when empty.
// Does not touch bosscitybd / minehut-bots-fra.
const http = require('http');
const mineflayer = require('mineflayer');

const HOST = process.env.MC_HOST || 'bosscitybd2.aternos.me';
const PORT = parseInt(process.env.MC_PORT || '28759', 10);
const USERNAME = process.env.BOT_NAME || 'Nabil';
const VERSIONS = ['1.21.11', '1.21.4', '1.21.1', '1.20.4', '1.20.1'];

let state = 'starting';
let versionIdx = 0;
let goodVersion = null;
let attempt = 0;

// Tiny health endpoint for Render + UptimeRobot keep-awake pings.
const httpPort = parseInt(process.env.PORT || '10000', 10);
http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end(`ok keeper2 state=${state} attempt=${attempt} version=${goodVersion || VERSIONS[versionIdx % VERSIONS.length]}\n`);
}).listen(httpPort, () => log('health server on port ' + httpPort));

function log(...a) { console.log(new Date().toISOString(), ...a); }
console.error = () => {}; // minecraft-protocol dumps full stacks; our ERROR line covers it

function connect() {
  attempt++;
  state = 'connecting';
  const version = goodVersion || VERSIONS[versionIdx % VERSIONS.length];
  log(`connect attempt ${attempt} as ${USERNAME} -> ${HOST}:${PORT} version=${version}`);
  let spawned = false;
  let settled = false;
  const bot = mineflayer.createBot({
    host: HOST, port: PORT, username: USERNAME, auth: 'offline', version,
    checkTimeoutInterval: 60 * 1000,
  });

  const spawnTimeout = setTimeout(() => {
    if (!spawned) { log('spawn timeout 90s, retrying'); try { bot.quit(); } catch (e) {} }
  }, 90000);

  bot.once('login', () => log('LOGIN ok version=' + version));
  bot.once('spawn', () => {
    spawned = true;
    state = 'spawned';
    goodVersion = version;
    clearTimeout(spawnTimeout);
    log('SPAWN OK version=' + version + ' pos=' + bot.entity.position.toString());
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
    if (!spawned && !goodVersion) {
      versionIdx++;
      const wait = versionIdx % VERSIONS.length === 0 ? 120000 : 15000;
      log(`end before spawn (${reason}); next version in ${wait / 1000}s`);
      setTimeout(connect, wait);
    } else {
      log(`disconnected (${reason}); reconnect in 60s with version=${goodVersion}`);
      setTimeout(connect, 60000);
    }
  });
}

connect();
