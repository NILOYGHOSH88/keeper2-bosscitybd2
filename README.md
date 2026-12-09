# keeper2-bosscitybd2 — separate Render service

Single keeper bot **Nabil** for `bosscitybd2.aternos.me:28759` (PaperMC 26.4,
cracked, whitelist off). Keeps the Aternos server from auto-stopping when
empty. Does **not** touch the old city server or `minehut-bots-fra`.

## Deploy (Render dashboard, saved login in browser)
1. Push this folder to a new GitHub repo (e.g. `keeper2-bosscitybd2`) — or add
   it as a folder in an existing repo and set Root Directory accordingly.
2. Render → New → Web Service → connect that repo.
   - Name: `keeper2-bosscitybd2`, Runtime: Node, Plan: Free
   - Build: `npm install` · Start: `node index.js` · Health check path: `/`
   - (Or New → Blueprint and point at this folder's `render.yaml`.)
3. Aternos: make sure bosscitybd2 is **Online** (Start in panel if stopped —
   a bot cannot start a fully stopped Aternos server).
4. Verify in Render Logs: `SPAWN OK version=... pos=...`.
   Health URL `https://keeper2-bosscitybd2.onrender.com/` returns
   `ok keeper2 state=spawned ...` once in-game.
5. Add the health URL to UptimeRobot (5-min ping) so Render free tier
   doesn't sleep.

Bot retries forever: version rotation 1.21.11→1.20.1 until one spawns,
then 60s reconnect with the working version. No chat, gentle anti-AFK.

## Update 2026-12-09 — ViaProxy translation (v1.1.0)
Direct connects were kicked `outdated_client` for 1.21.11/1.21.4/1.21.1/
1.20.4/1.20.1 (server ViaBackwards not translating on PaperMC 26.4).
Now same pattern as old city: `start.sh` downloads Temurin JRE 21 +
latest ViaProxy.jar into `vendor/`, runs ViaProxy on 127.0.0.1:25568
(target `bosscitybd2.aternos.me:28759`, `TARGET_VERSION=26.4`), and
`index.js` connects to the proxy as 1.21.11. Start command is now
`bash start.sh` (update Render dashboard / blueprint accordingly).

**Blocker:** ViaProxy latest v3.4.14 (2026-09-27) supports up to
Minecraft 26.3 (protocol 777); 26.4 (protocol 778, released 8 Dec 2026,
changed login protocol) is not yet supported by ViaProxy/ViaVersion.
With `TARGET_VERSION=26.4` ViaProxy logs "Invalid target server
version. Defaulting to auto detect." — translation to a 26.4 server
will only work after ViaProxy adds 26.4; `start.sh` always pulls the
latest release, so redeploy then. Alternatives until then: run
bosscitybd2 on 26.3 (bot joins via ViaProxy; 26.4 client cannot), or
wait for ViaProxy 26.4 support.
