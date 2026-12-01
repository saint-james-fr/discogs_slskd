#!/usr/bin/env bash
# dev-web on an isolated store and library seeded for Library Health — never reads the live app.db or library.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"

say() { printf '  %s\n' "$*"; }
die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

command -v ffmpeg >/dev/null || die "ffmpeg is needed to generate demo audio files"
command -v docker >/dev/null || die "docker is needed for the dev slskd container"

root="$repo/.dev/health-demo"
data="$root/data"
library_dir="$root/library"
downloads="$root/downloads"
incomplete="$root/incomplete"
daemon="target/debug/darksoulseekd"
PORT="${PORT:-6767}"
VITE_PORT="${VITE_PORT:-5180}"
SLSKD_PORT="${SLSKD_PORT:-5030}"
SLSKD_WEB_PORT="${SLSKD_WEB_PORT:-50300}"
USERNAME="admin"
PASSWORD="admin"
container="darksoulseek-health-demo-$$"

mkdir -p "$data" "$library_dir" "$downloads" "$incomplete"

say "migrating an empty store at $data"
cargo build -q -p dss-daemon
"$daemon" migrate --data-dir "$data" >/dev/null

rm -f "$data/app.db" "$data/app.db-wal" "$data/app.db-shm"
"$daemon" migrate --data-dir "$data" >/dev/null

say "seeding the demo library (Broadcast — Tender Buttons)"
cargo run -q -p dss-core --example seed_library_health_demo --features testing -- "$data" "$library_dir"

python3 - "$data/app.db" "$library_dir" "$downloads" "$incomplete" <<'PY'
import json
import sqlite3
import sys

db, library, downloads, incomplete = sys.argv[1:5]
with sqlite3.connect(db) as con:
    con.executemany(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
        [
            ("folders.library", library),
            ("folders.downloads", downloads),
            ("folders.incomplete", incomplete),
            ("onboarding.done", "1"),
            ("soulseek.username", "dss-health-demo"),
            ("engine.mode", "external"),
            ("engine.external_url", "http://127.0.0.1:5030"),
        ],
    )
secret = db.replace("app.db", "secrets.json")
with open(secret, "w") as file:
    json.dump({"soulseek-password": "not-a-real-password"}, file)
PY
chmod 600 "$data/secrets.json"

if [[ ! -f "$data/password" ]]; then
    say "login for the dev UI: $USERNAME / $PASSWORD"
    printf '%s\n' "$PASSWORD" | "$daemon" passwd --data-dir "$data" --username "$USERNAME" >/dev/null
fi

for port in "$PORT" "$VITE_PORT"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $port is in use; set PORT or VITE_PORT to a free one"
    fi
done

key=""
slskd_free=1
for port in "$SLSKD_PORT" "$SLSKD_WEB_PORT"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        slskd_free=""
        break
    fi
done

if [[ -n "$slskd_free" ]]; then
    key="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"
    say "starting slskd on $SLSKD_PORT (optional; library health needs no engine)"
    docker run -d --name "$container" \
        -e SLSKD_SLSK_USERNAME="dss-health-demo" \
        -e SLSKD_SLSK_PASSWORD="not-a-real-password" \
        -e SLSKD_API_KEY="$key" \
        -e SLSKD_DOWNLOADS_DIR=/downloads \
        -e SLSKD_INCOMPLETE_DIR=/incomplete \
        -p "127.0.0.1:$SLSKD_PORT:5030" -p "127.0.0.1:$SLSKD_WEB_PORT:50300" \
        -v "$data/slskd:/app" \
        -v "$downloads:/downloads" \
        -v "$incomplete:/incomplete" \
        slskd/slskd:latest >/dev/null || true
else
    say "slskd ports busy; skipping the engine (fine for library health)"
fi

daemon_pid=""
vite_pid=""
cleanup() {
    local status=$?
    trap - EXIT INT TERM HUP
    [[ -n "$vite_pid" ]] && kill -TERM "$vite_pid" 2>/dev/null || true
    [[ -n "$daemon_pid" ]] && kill -TERM "$daemon_pid" 2>/dev/null || true
    docker rm -f "$container" >/dev/null 2>&1 || true
    exit "$status"
}
trap cleanup EXIT INT TERM HUP

if [[ ! -d web/dist ]]; then
    say "building web/dist once"
    (cd web && yarn -s build >/dev/null)
fi

say "starting the daemon on 127.0.0.1:$PORT"
"$daemon" serve --data-dir "$data" --bind "127.0.0.1:$PORT" --assets web/dist &
daemon_pid=$!
for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then
        break
    fi
    sleep 0.5
done
curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" || die "daemon did not start"

cookie="$data/cookies"
curl -fsS -c "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$USERNAME\",\"password\":\"$PASSWORD\"}" "http://127.0.0.1:$PORT/login"
if [[ -n "$key" ]] && curl -fsS -o /dev/null -H "X-API-Key: $key" "http://127.0.0.1:$SLSKD_PORT/api/v0/application" 2>/dev/null; then
    curl -fsS -b "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
        -d "{\"url\":\"http://127.0.0.1:$SLSKD_PORT\",\"apiKey\":\"$key\"}" \
        "http://127.0.0.1:$PORT/api/use_external_engine" || true
fi
rm -f "$cookie"

say "starting Vite on http://127.0.0.1:$VITE_PORT (API → 127.0.0.1:$PORT)"
export DSS_DAEMON_URL="http://127.0.0.1:$PORT"
(cd web && exec node_modules/.bin/vite --port "$VITE_PORT" --strictPort) >"$data/vite.log" 2>&1 &
vite_pid=$!
for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$VITE_PORT/" 2>/dev/null; then
        break
    fi
    sleep 0.5
done

say ""
say "Library Health demo — isolated under $root"
say "  UI:     http://127.0.0.1:$VITE_PORT/#/library/maintenance"
say "  Login:  $USERNAME / $PASSWORD (if prompted)"
say "  Store:  $data/app.db (not your live store)"
say "  Files:  $library_dir"
say "  Click  Scan the library to see mismatches on Broadcast — Tender Buttons."
say ""
say "  Use this URL only — other ports still talk to your normal dev store and scan the whole library."

wait "$vite_pid"