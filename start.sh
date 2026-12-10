#!/usr/bin/env bash
# Render entrypoint for keeper2-bosscitybd2 (bot Nabil -> bosscitybd2).
#
# Same pattern as the old city bundle (render-bundle/start.sh):
# Render's Node runtime has no Java, so download Temurin JRE 21 +
# ViaProxy.jar into ./vendor at boot (jar too big to commit).
# ViaProxy listens on 127.0.0.1:25568 and translates the bot's
# 1.21.11 protocol up toward the server version; index.js connects
# to the proxy, never directly to Aternos.
#
# NOTE (2026-12-09): Minecraft 26.4 (protocol 778, released 8 Dec)
# is NOT yet supported by ViaProxy/ViaVersion — latest ViaProxy
# v3.4.14 tops out at 26.3 (777) and logs "Invalid target server
# version. Defaulting to auto detect." for 26.4. So start.sh always
# resolves the LATEST ViaProxy release first (pinned fallback), and
# TARGET_VERSION defaults to 26.4: today it auto-detects, and the
# first redeploy after ViaProxy adds 26.4 will translate for real.
set -u
cd "$(dirname "$0")"

VENDOR_DIR="$PWD/vendor"
PROXY_DIR="$VENDOR_DIR/viaproxy"
JRE_DIR="$VENDOR_DIR/jre"
VIAPROXY_PINNED="${VIAPROXY_VERSION:-3.4.14}"
PROXY_PORT="${VIAPROXY_PORT:-25568}"
TARGET_ADDRESS="${TARGET_ADDRESS:-bosscitybd2.aternos.me:28759}"
TARGET_VERSION="${TARGET_VERSION:-26.3}"
# Server moved 26.4 -> 26.3 on 2026-12-10; a stale 26.4 env var on
# Render would break ViaProxy translation, so force 26.3.
[ "$TARGET_VERSION" = "26.4" ] && TARGET_VERSION="26.3"

mkdir -p "$PROXY_DIR"
PIDS=()
cleanup() {
  for pid in "${PIDS[@]:-}"; do
    [ -n "${pid:-}" ] && kill "$pid" 2>/dev/null || true
  done
}
trap cleanup EXIT INT TERM

# Bot first: its health endpoint must answer on $PORT immediately
# (Render health check + UptimeRobot). It retries connecting to the
# proxy until ViaProxy is up.
echo "[start] starting keeper bot + health server on PORT=${PORT:-10000}"
node --max-old-space-size=96 index.js &
PIDS+=($!)
BOT_PID=$!

if [ "${BOT_DIRECT:-0}" = "1" ]; then
  echo "[start] BOT_DIRECT=1 — skipping ViaProxy (bot must use MC_HOST/MC_PORT direct)"
  wait "$BOT_PID"
  exit $?
fi

# --- Java runtime (Temurin JRE 21) -------------------------------------------
JAVA_BIN=""
if command -v java >/dev/null 2>&1; then
  JAVA_BIN="$(command -v java)"
elif [ -x "$JRE_DIR/bin/java" ]; then
  JAVA_BIN="$JRE_DIR/bin/java"
else
  echo "[start] downloading Temurin JRE 21 (one-time per deploy)..."
  mkdir -p "$JRE_DIR"
  curl -fL --retry 3 -o "$VENDOR_DIR/jre.tar.gz" \
    "https://api.adoptium.net/v3/binary/latest/21/ga/linux/x64/jre/hotspot/normal/eclipse"
  tar -xzf "$VENDOR_DIR/jre.tar.gz" -C "$JRE_DIR" --strip-components=1
  rm -f "$VENDOR_DIR/jre.tar.gz"
  JAVA_BIN="$JRE_DIR/bin/java"
fi
echo "[start] java: $("$JAVA_BIN" -version 2>&1 | head -1)"

# --- ViaProxy jar: latest release first, pinned fallback ---------------------
JAR="$PROXY_DIR/ViaProxy.jar"
if [ ! -s "$JAR" ]; then
  LATEST_URL="$(curl -s --max-time 30 https://api.github.com/repos/ViaVersion/ViaProxy/releases/latest \
    | grep -o '"browser_download_url": *"[^"]*\.jar"' \
    | grep -v 'java8' | head -1 | sed 's/.*: *"//; s/"$//')"
  if [ -n "$LATEST_URL" ]; then
    echo "[start] downloading latest ViaProxy: $LATEST_URL"
    curl -fL --retry 3 -o "$JAR" "$LATEST_URL" || rm -f "$JAR"
  fi
  if [ ! -s "$JAR" ]; then
    echo "[start] latest failed; downloading pinned ViaProxy ${VIAPROXY_PINNED}..."
    curl -fL --retry 3 -o "$JAR" \
      "https://github.com/ViaVersion/ViaProxy/releases/download/v${VIAPROXY_PINNED}/ViaProxy-${VIAPROXY_PINNED}.jar"
  fi
fi
echo "[start] ViaProxy jar: $(du -h "$JAR" | cut -f1)"

# Always refresh config from the bundle copy so repo edits take effect.
cp -f viaproxy.yml "$PROXY_DIR/viaproxy.yml"

echo "[start] launching ViaProxy (target ${TARGET_ADDRESS}, version ${TARGET_VERSION})..."
# Supervise ViaProxy: if it dies (e.g. OOM at too-small heap) the bot
# would loop on ECONNREFUSED forever while health stays "ok". Restart
# it with a short backoff and surface its last log lines each time.
(
  cd "$PROXY_DIR"
  while true; do
    "$JAVA_BIN" -Xms64M -Xmx256M -XX:+UseSerialGC -jar ViaProxy.jar cli --bind-address "127.0.0.1:${PROXY_PORT}" --target-address "${TARGET_ADDRESS}" --target-version "${TARGET_VERSION}" --proxy-online-mode false --auth-method NONE --connect-timeout 30000 >> "$PROXY_DIR/viaproxy.log" 2>&1
    echo "[start] ViaProxy exited rc=$?; last log lines:" >&2
    tail -15 "$PROXY_DIR/viaproxy.log" >&2 || true
    echo "[start] restarting ViaProxy in 10s" >&2
    sleep 10
  done
) &
PIDS+=($!)

echo "[start] waiting for ViaProxy on 127.0.0.1:${PROXY_PORT}..."
for i in $(seq 1 90); do
  if (exec 3<>"/dev/tcp/127.0.0.1/${PROXY_PORT}") 2>/dev/null; then
    exec 3>&- 3<&- || true
    echo "[start] ViaProxy is listening after ~$((i * 2))s"
    break
  fi
  if [ "$i" = "90" ]; then
    echo "[start] ERROR: ViaProxy did not open port ${PROXY_PORT} in 180s; last log lines:" >&2
    tail -30 "$PROXY_DIR/viaproxy.log" >&2 || true
    # Keep bot+health alive so Render/UptimeRobot still see the service;
    # bot keeps retrying the proxy port.
    break
  fi
  sleep 2
done
grep -E "Initializing ViaProxy|Highest supported|Invalid target" "$PROXY_DIR/viaproxy.log" | sed 's/\x1b\[[0-9;]*m//g' || true

wait "$BOT_PID"
