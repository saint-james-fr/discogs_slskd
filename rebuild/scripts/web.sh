#!/usr/bin/env bash
# The web build, running: the live store's data and credentials, but its own DB copy, its own folders and a
# throwaway slskd.
#
#   just web              # http://127.0.0.1:6767, admin/admin (the built bundle)
#   just web-dev          # http://127.0.0.1:5180, Vite HMR for the UI and a restart on Rust changes
#   PORT=7000 just web    # another daemon port
#   KEEP=1 just web       # keep the temp folder for debugging (the container still goes)
#   DSS_LIVE_DATA=... just web   # another live data folder
#
# Ctrl-C stops the daemon and removes the container and the temp folder. Nothing here writes to the live library.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-6767}"
LIVE="${DSS_LIVE_DATA:-$HOME/Library/Application Support/com.darksoulseek.rebuild}"
USERNAME="admin"
PASSWORD="admin"
root="$(mktemp -d "${TMPDIR:-/tmp}/darksoulseek-web.XXXXXX")"
container="darksoulseek-web-$$"
daemon_pid=""
vite_pid=""
daemon="target/debug/darksoulseekd"

say() { printf '  %s\n' "$*"; }

cleanup() {
    trap - EXIT INT TERM HUP
    if [[ -n "$vite_pid" ]] && kill -0 "$vite_pid" 2>/dev/null; then
        say "stopping the dev server"
        kill -TERM "$vite_pid" 2>/dev/null || true
        wait "$vite_pid" 2>/dev/null || true
    fi
    if [[ -n "$daemon_pid" ]] && kill -0 "$daemon_pid" 2>/dev/null; then
        say "stopping the daemon"
        kill -TERM "$daemon_pid" 2>/dev/null || true
        wait "$daemon_pid" 2>/dev/null || true
    fi
    if docker ps -a --format '{{.Names}}' | grep -qx "$container"; then
        say "removing the slskd container"
        docker rm -f "$container" >/dev/null 2>&1 || true
    fi
    if [[ "${KEEP:-0}" == "1" ]]; then
        say "kept $root (KEEP=1)"
    else
        rm -rf "$root"
    fi
    exit 0
}
trap cleanup EXIT INT TERM HUP

[[ -f "$LIVE/app.db" ]] || {
    echo "no live store at $LIVE — set DSS_LIVE_DATA to the folder holding app.db" >&2
    exit 1
}
command -v docker >/dev/null || {
    echo "docker is needed for the demo's slskd" >&2
    exit 1
}
for port in "$PORT" 5030 50300; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        echo "port $port is already taken; stop what uses it (PORT=… picks another UI port)" >&2
        exit 1
    fi
done

# A previous run that was killed outright (SIGKILL cannot be trapped) leaves its container and folder behind. Sweep
# those before starting; a folder from a run younger than an hour is left alone, in case it is still in use.
say "cleaning up stale demos"
for stale in $(docker ps -a --format '{{.Names}}' | grep '^darksoulseek-web-' || true); do
    docker rm -f "$stale" >/dev/null 2>&1 || true
done
for stale in "${TMPDIR:-/tmp}"/darksoulseek-web.*; do
    if [[ -d "$stale" && "$stale" != "$root" ]]; then
        find "$stale" -maxdepth 0 -mmin +60 -exec rm -rf {} + 2>/dev/null || true
    fi
done

say "building the daemon and the web bundle"
cargo build -q -p dss-daemon
(cd web && yarn -s build >/dev/null)

say "copying the live store and its secrets"
mkdir -p "$root"/{library,downloads,incomplete,slskd}
snapshot=""
"$daemon" backup "$root/snapshot" --data-dir "$LIVE" >/dev/null
for candidate in "$root"/snapshot/backup-*; do
    snapshot="$candidate"
done
cp "$snapshot/app.db" "$root/app.db"
if [[ -f "$snapshot/secrets.json" ]]; then
    cp "$snapshot/secrets.json" "$root/secrets.json"
    chmod 600 "$root/secrets.json"
fi
rm -rf "$root/snapshot"

say "pointing the copy at its own folders and at the demo engine"
sqlite3 "$root/app.db" "INSERT OR REPLACE INTO settings(key,value) VALUES
    ('folders.library','$root/library'),
    ('folders.downloads','$root/downloads'),
    ('folders.incomplete','$root/incomplete'),
    ('engine.mode','external'),
    ('engine.external_url','http://127.0.0.1:5030');"

say "creating the account ($USERNAME / $PASSWORD)"
printf '%s\n' "$PASSWORD" | "$daemon" passwd --data-dir "$root" --username "$USERNAME" >/dev/null

say "starting slskd with the live account"
account="$(sqlite3 "$root/app.db" "select value from settings where key='soulseek.username'")"
[[ -n "$account" ]] || {
    echo "the live store has no Soulseek username to sign slskd in with" >&2
    exit 1
}
password="$(python3 -c "import json;print(json.load(open('$root/secrets.json'))['soulseek-password'])")"
key="$(python3 -c "import json;print(json.load(open('$root/secrets.json'))['slskd-api-key'])")"
docker run -d --name "$container" \
    -e SLSKD_SLSK_USERNAME="$account" \
    -e SLSKD_SLSK_PASSWORD="$password" \
    -e SLSKD_API_KEY="$key" \
    -e SLSKD_DOWNLOADS_DIR=/downloads \
    -e SLSKD_INCOMPLETE_DIR=/incomplete \
    -p 127.0.0.1:5030:5030 -p 127.0.0.1:50300:50300 \
    -v "$root/slskd:/app" \
    -v "$root/downloads:/downloads" \
    -v "$root/incomplete:/incomplete" \
    slskd/slskd:latest >/dev/null

say "waiting for slskd"
for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null -H "X-API-Key: $key" http://127.0.0.1:5030/api/v0/application 2>/dev/null; then
        break
    fi
    sleep 1
done
curl -fsS -o /dev/null -H "X-API-Key: $key" http://127.0.0.1:5030/api/v0/application || {
    echo "slskd did not answer on 5030; docker logs $container" >&2
    exit 1
}

start_daemon() {
    "$daemon" serve --data-dir "$root" --bind "127.0.0.1:$PORT" --assets web/dist &
    daemon_pid=$!
    for _ in $(seq 1 60); do
        if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then
            return 0
        fi
        sleep 0.5
    done
    echo "the daemon did not answer on $PORT" >&2
    return 1
}

say "starting the daemon"
start_daemon || exit 1

# The live secrets carry the bundled key; an external engine needs its key written through the API (which checks it
# against the running slskd).
cookie="$root/cookies"
curl -fsS -c "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$USERNAME\",\"password\":\"$PASSWORD\"}" "http://127.0.0.1:$PORT/login"
curl -fsS -b "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d "{\"url\":\"http://127.0.0.1:5030\",\"apiKey\":\"$key\"}" \
    "http://127.0.0.1:$PORT/api/use_external_engine" || {
    echo "the daemon refused the slskd key" >&2
    exit 1
}
for _ in $(seq 1 40); do
    if curl -fsS -b "$cookie" -X POST "http://127.0.0.1:$PORT/api/get_engine_status" | grep -q '"ready":true'; then
        break
    fi
    sleep 0.5
done
rm -f "$cookie"

if [[ "${DEV:-0}" == "1" ]]; then
    say "starting Vite with HMR on 5180 (API proxied to $PORT)"
    (cd web && exec node_modules/.bin/vite --port 5180 --strictPort) >"$root/vite.log" 2>&1 &
    vite_pid=$!
    for _ in $(seq 1 60); do
        if curl -fsS -o /dev/null "http://127.0.0.1:5180/" 2>/dev/null; then
            break
        fi
        sleep 0.5
    done

    printf '\n  Dark Soulseek (web dev)\n'
    printf '  UI       http://127.0.0.1:5180  (Vite HMR; API proxied to %s)\n' "$PORT"
    printf '  login    %s / %s\n' "$USERNAME" "$PASSWORD"
    printf '  data     %s\n' "$root"
    printf '  engine   slskd container %s\n' "$container"
    printf '\n  Rust changes rebuild and restart the daemon; Ctrl-C stops everything.\n\n'

    # Poll the sources: no cargo-watch on every machine, and a second of latency is fine for a dev loop.
    stamp="$root/stamp"
    touch "$stamp"
    while :; do
        if ! kill -0 "$daemon_pid" 2>/dev/null; then
            wait "$daemon_pid" 2>/dev/null || true
            cargo build -q -p dss-daemon || { sleep 2; continue; }
            start_daemon || true
            touch "$stamp"
            continue
        fi
        changed="$(find crates/daemon crates/api crates/core crates/runtime crates/domain crates/testkit Cargo.toml \
            -name '*.rs' -newer "$stamp" -print -quit 2>/dev/null)"
        if [[ -n "$changed" ]]; then
            say "changed: ${changed#./} — rebuilding"
            kill -TERM "$daemon_pid" 2>/dev/null || true
            wait "$daemon_pid" 2>/dev/null || true
            cargo build -q -p dss-daemon || { touch "$stamp"; sleep 2; continue; }
            start_daemon || true
            touch "$stamp"
        fi
        sleep 1
    done
fi

printf '\n  Dark Soulseek (web)\n'
printf '  UI       http://127.0.0.1:%s\n' "$PORT"
printf '  login    %s / %s\n' "$USERNAME" "$PASSWORD"
printf '  data     %s\n' "$root"
printf '  engine   slskd container %s\n' "$container"
printf '\n  Ctrl-C stops the daemon and removes the container and the data.\n\n'

wait "$daemon_pid"
