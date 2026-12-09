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
