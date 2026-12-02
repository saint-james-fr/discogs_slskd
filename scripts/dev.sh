#!/usr/bin/env bash
# One dev workflow, two faces: the desktop app, or the daemon with Vite in front. Both run on a store and folders
# that are the dev's to break; only an explicit flag points either at the live ones.
#
#   just dev-desktop [flags]   # Tauri app (debug): its own store, the bundled slskd
#   just dev-web     [flags]   # daemon on 6767, Vite HMR on 5180, slskd in Docker on 5030
#   just dev-reset   [mode]    # wipe .dev (or one mode's)
#
# Two axes, three states each. An unstated axis follows the store, so one flag gives a whole safe pair:
#
#   (nothing)          dev      dev      .dev/<mode>/, seeded from your live store on first run
#   --scratch-db       scratch  scratch  a temp folder for this run, removed on exit
#   --fresh-db         fresh    scratch  an empty store (migrated, no seed) for a real onboarding
#   --scratch-library  dev      scratch
#   --real-db          real     real     your live data folder and the folders it names
#   --real-library     dev      real
#   --assets                            build web/dist too (the daemon's own page on 6767); otherwise
#                                       only when it is missing, since Vite serves the dev UI
#   --dry-run                           print what the two axes resolve to, and stop
#
# A scratch library needs a store of its own (writing the folder paths into your live store would leave the real
# app pointing at temp folders), so --real-db refuses it. --real-library with a dev or scratch store is allowed
# and warned about: the downloads and filed files land in your real folders.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"

usage() {
    sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
}

say() { printf '  %s\n' "$*"; }
die() {
    printf 'error: %s\n' "$*" >&2
    exit 1
}

reset() {
    local target="$repo/.dev"
    case "${1:-all}" in
    all) ;;
    desktop | web) target="$repo/.dev/$1" ;;
    *) die "reset takes desktop, web, or nothing (all)" ;;
    esac
    if [[ ! -d "$target" ]]; then
        say "nothing to reset: $target does not exist"
        return 0
    fi
    rm -rf -- "$target"
    say "removed $target"
}

mode="${1:-}"
shift || true
case "$mode" in
reset) reset "$@" && exit 0 ;;
desktop | web) ;;
-h | --help | "") usage ;;
*) die "unknown mode '$mode' (desktop, web, reset)" ;;
esac

live="${DSS_LIVE_DATA:-$HOME/Library/Application Support/com.darksoulseek.rebuild}"
dev="$repo/.dev"
daemon="target/debug/darksoulseekd"
PORT="${PORT:-6767}"
VITE_PORT="${VITE_PORT:-5180}"
SLSKD_PORT=5030
SLSKD_WEB_PORT=50300
USERNAME="admin"
PASSWORD="admin"
container="darksoulseek-dev-web-$$"
db=""
library=""
assets=""
dry_run=""

flag_name() {
    case "$1:$2" in
    store:scratch) printf -- '--scratch-db' ;;
    store:real) printf -- '--real-db' ;;
    store:fresh) printf -- '--fresh-db' ;;
    library:scratch) printf -- '--scratch-library' ;;
    library:real) printf -- '--real-library' ;;
    esac
}

store_flag() {
    if [[ -n "$db" && "$db" != "$1" ]]; then
        die "$(flag_name store "$1") and $(flag_name store "$db") ask for different stores"
    fi
    db="$1"
}

library_flag() {
    if [[ -n "$library" && "$library" != "$1" ]]; then
        die "$(flag_name library "$1") and $(flag_name library "$library") ask for different libraries"
    fi
    library="$1"
}

while (($#)); do
    case "$1" in
    --scratch-db) store_flag scratch ;;
    --fresh-db) store_flag fresh ;;
    --real-db) store_flag real ;;
    --scratch-library) library_flag scratch ;;
    --real-library) library_flag real ;;
    --assets) assets=1 ;;
    --dry-run) dry_run=1 ;;
    -h | --help) usage ;;
    *) die "unknown flag '$1' (try --help)" ;;
    esac
    shift
done

db="${db:-dev}"
if [[ -z "$library" ]]; then
    case "$db" in
    real) library=real ;;
    scratch | fresh) library=scratch ;;
    *) library=dev ;;
    esac
fi

[[ -f "$live/app.db" ]] || die "no live store at $live (set DSS_LIVE_DATA to the folder holding app.db)"
if [[ -n "$assets" && "$mode" != web ]]; then
    die "--assets is for dev-web: the desktop serves its own UI"
fi
if [[ "$library" == scratch && "$db" == real ]]; then
    die "a scratch library needs a store of its own: add --scratch-db so the folder paths are not written into your live store"
fi
# One app on one store: the live store's own app may already be open, and a second writer doubles every job.
live_open=""
if lsof -nP -t "$live/app.db" >/dev/null 2>&1; then
    live_open=1
fi
if [[ "$db" == real && -n "$live_open" ]]; then
    die "your live store is open (quit the running app first); or use --scratch-db for a copy of it"
fi
if [[ "$library" == real && -n "$live_open" ]]; then
    say "warning: the live app has the library open; only one app should file into it"
fi

# One folder for the run when either axis is throwaway: the store, the folders, or both live in it.
root=""
if [[ "$db" == scratch || "$db" == fresh || "$library" == scratch ]]; then
    tmp="${TMPDIR:-/tmp}"
    root="$(mktemp -d "${tmp%/}/darksoulseek-$mode.XXXXXX")"
fi
case "$db" in
real) data="$live" ;;
dev) data="$dev/$mode/data" ;;
scratch | fresh) data="$root/data" ;;
esac
base=""
case "$library" in
real)
    library_dir=""
    downloads=""
    incomplete=""
    ;;
dev) base="$dev/$mode" ;;
scratch) base="$root" ;;
esac
if [[ -n "$base" ]]; then
    library_dir="$base/library"
    downloads="$base/downloads"
    incomplete="$base/incomplete"
fi

# One writer for the folder settings, always on a store this run owns.
point_folders() {
    python3 - "$1" "$2" "$3" "$4" <<'PY'
import sqlite3, sys

db, library, downloads, incomplete = sys.argv[1:5]
with sqlite3.connect(db) as con:
    con.executemany(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
        [
            ("folders.library", library),
            ("folders.downloads", downloads),
            ("folders.incomplete", incomplete),
        ],
    )
PY
}

# The live folders, copied into a store of our own: --real-library without touching the live store.
point_folders_from_live() {
    python3 - "$live/app.db" "$1" <<'PY'
import sqlite3, sys

live, dev = sys.argv[1:3]
keys = ("folders.library", "folders.downloads", "folders.incomplete")
with sqlite3.connect(f"file:{live}?mode=ro", uri=True) as src:
    values = dict(src.execute("SELECT key, value FROM settings WHERE key IN (?, ?, ?)", keys))
missing = [key.partition(".")[2] for key in keys if not values.get(key)]
if missing:
    sys.exit(f"your live store names no {', '.join(missing)} folder; open the live app and set them once")
with sqlite3.connect(dev) as dst:
    dst.executemany("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", values.items())
PY
}

# The engine the web daemon talks to, and the two port numbers it would otherwise read from a live store.
point_engine() {
    python3 - "$1" "$2" <<'PY'
import sqlite3, sys

db, port = sys.argv[1:3]
with sqlite3.connect(db) as con:
    con.executemany(
        "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
        [("engine.mode", "external"), ("engine.external_url", f"http://127.0.0.1:{port}")],
    )
PY
}

live_folder() {
    python3 - "$live/app.db" "$1" <<'PY'
import sqlite3, sys

live, key = sys.argv[1:3]
with sqlite3.connect(f"file:{live}?mode=ro", uri=True) as con:
    row = con.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
print(row[0] if row else "")
PY
}

secret() {
    python3 - "$1" "$2" <<'PY'
import json, sys

path, key = sys.argv[1:3]
try:
    with open(path) as file:
        print(json.load(file).get(key, ""))
except FileNotFoundError:
    print("")
PY
}

show_plan() {
    local store_note="" library_note=""
    case "$db" in
    dev) store_note="seeded from your live store on first run" ;;
    scratch) store_note="a per-run copy, removed on exit" ;;
    fresh) store_note="empty and migrated, removed on exit" ;;
    real) store_note="LIVE, the store the real app writes" ;;
    esac
    case "$library" in
    dev) library_note="your dev folders" ;;
    scratch) library_note="empty, removed on exit" ;;
    real) library_note="LIVE, the folders your real app names" ;;
    esac
    say "mode     $mode"
    local word
    word="$(case "$db" in real) printf live ;; *) printf '%s' "$db" ;; esac)/$(case "$library" in real) printf live ;; *) printf '%s' "$library" ;; esac)"
    say "store    $db ($store_note)"
    say "         $data"
    say "library  $library ($library_note)"
    say "         $library_dir"
    say "         downloads $downloads"
    say "         incomplete $incomplete"
    say "badge    DEV · store ${word%/*} · library ${word#*/}"
}

if [[ "$library" == real ]]; then
    library_dir="$(live_folder folders.library)"
    downloads="$(live_folder folders.downloads)"
    incomplete="$(live_folder folders.incomplete)"
    for folder in "$library_dir" "$downloads" "$incomplete"; do
        [[ -d "$folder" ]] || die "the live folder $folder is not reachable; mount it or use --scratch-library"
    done
fi

# Read by `get_app_info`: the shell badges a dev run and names its store and library.
export DSS_DEV_STATUS="{\"mode\":\"$mode\",\"store\":\"$db\",\"library\":\"$library\"}"

if [[ -n "$dry_run" ]]; then
    show_plan
    [[ -n "$root" ]] && rm -rf "$root"
    exit 0
fi

if [[ -n "$base" ]]; then
    mkdir -p "$library_dir" "$downloads" "$incomplete"
fi

previous_posture=""
if [[ "$db" == real ]]; then
    previous_posture="$(cat "$live/posture" 2>/dev/null || true)"
fi

say "preparing the $mode dev set"
if [[ "$db" == fresh ]]; then
    mkdir -p "$data"
    cargo build -q -p dss-daemon
    "$daemon" migrate --data-dir "$data" >/dev/null
    # The store is empty; the credentials are not. A fresh run still signs in to Discogs and Soulseek.
    if [[ -f "$live/secrets.json" ]]; then
        cp "$live/secrets.json" "$data/secrets.json"
        chmod 600 "$data/secrets.json"
    fi
fi
if [[ "$db" == dev || "$db" == scratch ]]; then
    if [[ ! -f "$data/app.db" ]]; then
        mkdir -p "$data"
        say "seeding the store from $live"
        sqlite3 "$live/app.db" "VACUUM INTO '$data/app.db'"
        if [[ -f "$live/secrets.json" ]]; then
            cp "$live/secrets.json" "$data/secrets.json"
            chmod 600 "$data/secrets.json"
        fi
    fi
fi
if [[ "$db" != real ]]; then
    if [[ "$library" == real ]]; then
        point_folders_from_live "$data/app.db"
        say "warning: the folders are real; downloads and filed files land in $library_dir"
    else
        point_folders "$data/app.db" "$library_dir" "$downloads" "$incomplete"
    fi
fi

# Everything this run starts is stopped again, whichever mode it was: the web side's tasks, the container, and a
# scratch folder (KEEP=1 keeps it for debugging).
daemon_pid=""
vite_pid=""
stop_daemon() {
    [[ -n "$daemon_pid" ]] || return 0
    if kill -0 "$daemon_pid" 2>/dev/null; then
        kill -TERM "$daemon_pid" 2>/dev/null || true
        for _ in $(seq 1 60); do
            kill -0 "$daemon_pid" 2>/dev/null || break
            sleep 0.2
        done
        kill -KILL "$daemon_pid" 2>/dev/null || true
        wait "$daemon_pid" 2>/dev/null || true
    fi
    daemon_pid=""
}

cleanup() {
    local status=$?
    trap - EXIT INT TERM HUP
    if [[ -n "$vite_pid" ]] && kill -0 "$vite_pid" 2>/dev/null; then
        say "stopping the dev server"
        kill -TERM "$vite_pid" 2>/dev/null || true
        wait "$vite_pid" 2>/dev/null || true
    fi
    if [[ -n "$daemon_pid" ]]; then
        say "stopping the daemon"
        stop_daemon
    fi
    if [[ -n "$container" ]] && docker ps -a --format '{{.Names}}' | grep -qx "$container"; then
        say "removing the slskd container"
        docker rm -f "$container" >/dev/null 2>&1 || true
    fi
    # The marker names the last owner; an installed build from before the lock reads it and would refuse a folder
    # a dev run took over. Put back what the user's own app expects.
    if [[ "$db" == real && -n "$previous_posture" ]]; then
        printf '%s\n' "$previous_posture" >"$live/posture" 2>/dev/null || true
    fi
    if [[ -n "$root" ]]; then
        if [[ "${KEEP:-0}" == "1" ]]; then
            say "kept $root (KEEP=1)"
        else
            rm -rf "$root"
        fi
    fi
    # Ctrl-C (130) and TERM (143) are how a dev server is stopped, not a failure; a build that failed keeps its code.
    if ((status >= 128)); then
        status=0
    fi
    exit "$status"
}
trap cleanup EXIT INT TERM HUP

if [[ "$mode" == desktop ]]; then
    show_plan
    say "launching the app"
    DSS_DATA_DIR="$data" web/node_modules/.bin/tauri dev
    exit 0
fi

command -v docker >/dev/null || die "docker is needed for the dev engine"
# A run killed outright (SIGKILL cannot be trapped) leaves its container and temp folder behind. A folder from a
# run younger than an hour is left alone, in case it is still in use.
say "cleaning up stale dev engines"
for stale in $(docker ps -a --format '{{.Names}}' | grep -E '^(darksoulseek-dev-web|darksoulseek-web)-' || true); do
    docker rm -f "$stale" >/dev/null 2>&1 || true
done
tmp="${TMPDIR:-/tmp}"
for stale in "${tmp%/}"/darksoulseek-*; do
    if [[ -d "$stale" && "$stale" != "$root" ]]; then
        find "$stale" -maxdepth 0 -mmin +60 -exec rm -rf {} + 2>/dev/null || true
    fi
done
for port in "$PORT" "$VITE_PORT" "$SLSKD_PORT" "$SLSKD_WEB_PORT"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $port is already taken; stop what uses it (PORT=… picks another UI port)"
    fi
done

say "building the daemon"
cargo build -q -p dss-daemon
if [[ -n "$assets" ]]; then
    say "building the web bundle (served from the daemon on $PORT)"
    (cd web && yarn -s build >/dev/null)
fi

point_engine "$data/app.db" "$SLSKD_PORT"

if [[ ! -f "$data/password" ]]; then
    say "creating the account ($USERNAME / $PASSWORD)"
    printf '%s\n' "$PASSWORD" | "$daemon" passwd --data-dir "$data" --username "$USERNAME" >/dev/null
fi

account="$(sqlite3 "$data/app.db" "select value from settings where key='soulseek.username'")"
if [[ -z "$account" && "$db" == fresh ]]; then
    # A fresh store has no account yet; the engine still signs in with the live one, or nothing could search.
    account="$(sqlite3 "$live/app.db" "select value from settings where key='soulseek.username'")"
    say "the fresh store has no Soulseek account; slskd signs in with the live one ($account)"
fi
[[ -n "$account" ]] || die "the store has no Soulseek username to sign slskd in with"
password="$(secret "$data/secrets.json" soulseek-password)"
[[ -n "$password" ]] || die "the store has no Soulseek password; connect Soulseek in the app once (or seed from a live store that has one)"
key="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"

say "starting slskd with the store's account ($account)"
docker run -d --name "$container" \
    -e SLSKD_SLSK_USERNAME="$account" \
    -e SLSKD_SLSK_PASSWORD="$password" \
    -e SLSKD_API_KEY="$key" \
    -e SLSKD_DOWNLOADS_DIR=/downloads \
    -e SLSKD_INCOMPLETE_DIR=/incomplete \
    -p "127.0.0.1:$SLSKD_PORT:5030" -p "127.0.0.1:$SLSKD_WEB_PORT:50300" \
    -v "$data/slskd:/app" \
    -v "$downloads:/downloads" \
    -v "$incomplete:/incomplete" \
    slskd/slskd:latest >/dev/null

say "waiting for slskd"
for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null -H "X-API-Key: $key" "http://127.0.0.1:$SLSKD_PORT/api/v0/application" 2>/dev/null; then
        break
    fi
    sleep 1
done
curl -fsS -o /dev/null -H "X-API-Key: $key" "http://127.0.0.1:$SLSKD_PORT/api/v0/application" ||
    die "slskd did not answer on $SLSKD_PORT; docker logs $container"

web_daemon_assets() {
    if [[ -n "$assets" ]]; then
        [[ -d web/dist ]] || die "run with --assets after yarn build in web/"
        printf '%s\n' web/dist
        return
    fi
    # The daemon requires --assets for its fallback route; web/dist there would be stale. A redirect nudges :6767 → Vite.
    local stub="$data/dev-web-assets"
    mkdir -p "$stub"
    cat >"$stub/index.html" <<EOF
<!doctype html>
<meta charset="utf-8">
<title>darksoulseek dev</title>
<meta http-equiv="refresh" content="0; url=http://127.0.0.1:$VITE_PORT/">
<p>Dev UI is on <a href="http://127.0.0.1:$VITE_PORT/">http://127.0.0.1:$VITE_PORT/</a> (Vite HMR).</p>
EOF
    printf '%s\n' "$stub"
}

start_daemon() {
    local asset_dir=()
    if [[ "$mode" == "web" ]]; then
        asset_dir=(--assets "$(web_daemon_assets)")
    elif [[ -n "$assets" && -d web/dist ]]; then
        asset_dir=(--assets web/dist)
    fi
    if ((${#asset_dir[@]})); then
        "$daemon" serve --data-dir "$data" --bind "127.0.0.1:$PORT" "${asset_dir[@]}" &
    else
        "$daemon" serve --data-dir "$data" --bind "127.0.0.1:$PORT" &
    fi
    daemon_pid=$!
    for _ in $(seq 1 60); do
        if curl -fsS -o /dev/null "http://127.0.0.1:$PORT/healthz" 2>/dev/null; then
            return 0
        fi
        sleep 0.5
    done
    printf 'the daemon did not answer on %s\n' "$PORT" >&2
    return 1
}

say "starting the daemon"
start_daemon || exit 1

cookie="$data/cookies"
curl -fsS -c "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d "{\"username\":\"$USERNAME\",\"password\":\"$PASSWORD\"}" "http://127.0.0.1:$PORT/login"
curl -fsS -b "$cookie" -o /dev/null -X POST -H 'Content-Type: application/json' \
    -d "{\"url\":\"http://127.0.0.1:$SLSKD_PORT\",\"apiKey\":\"$key\"}" \
    "http://127.0.0.1:$PORT/api/use_external_engine" || die "the daemon refused the slskd key"
for _ in $(seq 1 40); do
    if curl -fsS -b "$cookie" -X POST "http://127.0.0.1:$PORT/api/get_engine_status" | grep -q '"ready":true'; then
        break
    fi
    sleep 0.5
done
rm -f "$cookie"

say "starting Vite with HMR on $VITE_PORT (API proxied to $PORT)"
export DSS_DAEMON_URL="http://127.0.0.1:$PORT"
(cd web && exec node_modules/.bin/vite --port "$VITE_PORT" --strictPort) >"$data/vite.log" 2>&1 &
vite_pid=$!
for _ in $(seq 1 60); do
    if curl -fsS -o /dev/null "http://127.0.0.1:$VITE_PORT/" 2>/dev/null; then
        break
    fi
    sleep 0.5
done

printf '\n'
show_plan
printf '\n  UI       http://127.0.0.1:%s/  (Vite HMR — open this; :%s is API-only, not your latest Vue)\n' "$VITE_PORT" "$PORT"
printf '  login    %s / %s\n' "$USERNAME" "$PASSWORD"
printf '  engine   slskd container %s on %s\n' "$container" "$SLSKD_PORT"
printf '\n  Rust changes rebuild and restart the daemon; Ctrl-C stops everything.\n\n'

# Poll the sources: no cargo-watch on every machine, and a second of latency is fine for a dev loop.
touch "$data/stamp"
while :; do
    if ! kill -0 "$daemon_pid" 2>/dev/null; then
        wait "$daemon_pid" 2>/dev/null || true
        daemon_pid=""
        cargo build -q -p dss-daemon || {
            sleep 2
            continue
        }
        start_daemon || true
        continue
    fi
    changed="$(find crates/daemon crates/api crates/core crates/runtime crates/domain crates/testkit Cargo.toml \
        -newer "$data/stamp" -name '*.rs' -o -newer "$data/stamp" -name 'Cargo.toml' 2>/dev/null | head -1)"
    if [[ -n "$changed" ]]; then
        say "Rust change, rebuilding the daemon ($changed)"
        stop_daemon
        cargo build -q -p dss-daemon || {
            sleep 2
            continue
        }
        start_daemon || true
    fi
    touch "$data/stamp"
    sleep 1
done
