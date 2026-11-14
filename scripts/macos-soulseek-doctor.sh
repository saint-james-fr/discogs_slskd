#!/usr/bin/env bash
# Collect (and optionally repair) darksoulseek + slskd on macOS.
# The in-app Diagnostics page runs the same checks automatically; this script is for terminal support.
#
# Usage:
#   bash macos-soulseek-doctor.sh
#   bash macos-soulseek-doctor.sh --fix
#
# Run with darksoulseek open so the watchdog can restart slskd after --fix.

set -euo pipefail

FIX=0
[[ "${1:-}" == "--fix" ]] && FIX=1

HTTP_PORT=5030
LISTEN_PORT=50300
APP_PORT=3847
DATA_DIR="${HOME}/Library/Application Support/darksoulseek"
REPORT="${HOME}/Desktop/darksoulseek-macos-doctor-$(date +%Y-%m-%d_%H-%M-%S).txt"

say() { echo "$*" | tee -a "$REPORT"; }

say "darksoulseek macOS doctor"
say "Generated: $(date -Iseconds)"
say "Fix mode: $FIX"
say ""

say "=== Data directory ==="
say "Path: $DATA_DIR"
mkdir -p "$DATA_DIR" 2>/dev/null || true
say "Exists: $(test -d "$DATA_DIR" && echo yes || echo no)"
ENV_FILE="$DATA_DIR/.env"
say ".env exists: $(test -f "$ENV_FILE" && echo yes || echo no)"

read_env() {
  local key="$1"
  if [[ ! -f "$ENV_FILE" ]]; then echo ""; return; fi
  grep -E "^${key}=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed 's/^"//;s/"$//'
}

USER_NAME="$(read_env SLSKD_SLSK_USERNAME)"
say "SLSKD_SLSK_USERNAME set: $([[ -n "$USER_NAME" ]] && echo "yes ($USER_NAME)" || echo NO)"
say "SLSKD_SLSK_PASSWORD set: $([[ -n "$(read_env SLSKD_SLSK_PASSWORD)" ]] && echo "yes (hidden)" || echo NO)"
say "SLSKD_API_KEY set: $([[ -n "$(read_env SLSKD_API_KEY)" ]] && echo yes || echo NO)"
say ""

say "=== Processes ==="
say "darksoulseek: $(pgrep -l darksoulseek 2>/dev/null || echo not running)"
say "slskd: $(pgrep -l slskd 2>/dev/null || echo not running)"
PID_FILE="$DATA_DIR/.slskd.pid"
say ".slskd.pid: $(test -f "$PID_FILE" && cat "$PID_FILE" || echo missing)"
say ""

say "=== Ports ==="
for port in "$HTTP_PORT" "$LISTEN_PORT" "$APP_PORT"; do
  if command -v lsof >/dev/null 2>&1; then
    line="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -1 || true)"
    say "TCP $port: ${line:-nothing listening}"
  else
    say "TCP $port: (lsof not available)"
  fi
done
say ""

API_KEY="$(read_env SLSKD_API_KEY)"
BASE="http://127.0.0.1:${HTTP_PORT}"
say "=== slskd API ==="
if [[ -z "$API_KEY" ]]; then
  say "Cannot query: no API key in .env"
else
  if body="$(curl -sf -H "X-API-Key: $API_KEY" --max-time 8 "${BASE}/api/v0/server" 2>/dev/null)"; then
    say "$body"
  else
    say "GET /api/v0/server failed"
  fi
fi
say ""

say "=== App health ==="
curl -sf --max-time 8 "http://127.0.0.1:${APP_PORT}/api/health" 2>/dev/null && say "" || say "GET /api/health failed"
say ""

say "=== Internet port check (TCP $LISTEN_PORT) ==="
if command -v curl >/dev/null 2>&1; then
  curl -4 -sf --max-time 15 -H 'Accept: application/json' "https://ifconfig.co/port/${LISTEN_PORT}" 2>/dev/null | tee -a "$REPORT" || say "ifconfig.co check failed"
else
  say "curl not available"
fi
say ""

say "=== slskd.log (last 40 lines, redacted) ==="
LOG="$DATA_DIR/slskd.log"
if [[ -f "$LOG" ]]; then
  tail -40 "$LOG" | sed -E 's/(password|passwd|token|apikey)[:=][^[:space:]]+/\1=***/Ig' | tee -a "$REPORT"
else
  say "No slskd.log"
fi
say ""

if [[ "$FIX" == 1 ]] && [[ -n "$API_KEY" ]]; then
  say "=== Fix attempts ==="
  curl -sf -X PUT -H "X-API-Key: $API_KEY" --max-time 15 "${BASE}/api/v0/server" >/dev/null && say "PUT /api/v0/server OK" || say "PUT /api/v0/server failed"
  sleep 5
  curl -sf -H "X-API-Key: $API_KEY" --max-time 8 "${BASE}/api/v0/server" | tee -a "$REPORT" || true
  if [[ -f "$PID_FILE" ]]; then
  pid="$(tr -d '[:space:]' <"$PID_FILE")"
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      logged="$(curl -sf -H "X-API-Key: $API_KEY" "${BASE}/api/v0/server" 2>/dev/null || true)"
      if ! echo "$logged" | grep -q '"isLoggedIn"[[:space:]]*:[[:space:]]*true'; then
        say "Still not logged in; stopping slskd PID $pid (keep darksoulseek open)…"
        kill "$pid" 2>/dev/null || kill -9 "$pid" 2>/dev/null || true
        sleep 45
        curl -sf -H "X-API-Key: $API_KEY" --max-time 8 "${BASE}/api/v0/server" | tee -a "$REPORT" || say "slskd still not answering"
      fi
    fi
  fi
  say ""
fi

say "Report saved to: $REPORT"
say "Prefer in-app Diagnostics (includes the same host checks in report.json + slskd-log.txt in the zip)."