#!/usr/bin/env bash
# One dev workflow, two faces: the desktop app, or the daemon with Vite in front. Both run on a store and folders
# that are the dev's to break. Nothing here points at the production store or the real library.
#
#   just dev-desktop [flags]   # Tauri app (debug): its own store, the bundled slskd
#   just dev-web     [flags]   # daemon on 6767, Vite HMR on 5180, slskd in Docker on 5030
#   just dev-reset   [mode]    # wipe .dev (or one mode's)
#
# Ports are per-run, so two worktrees can run side by side:
#
#   PORT=6768 VITE_PORT=5181 SLSKD_PORT=5031 SLSKD_WEB_PORT=50301 just dev-web --scratch-db --scratch-library
#
# Two axes. An unstated axis follows the store:
#
#   (nothing)          dev      dev      .dev/<mode>/, seeded once from the production store
#   --scratch-db       scratch  scratch  a temp folder for this run, removed on exit
#   --fresh-db         fresh    scratch  an empty store (migrated, no seed) for a real onboarding
#   --scratch-library  dev      scratch
#   --assets                            build web/dist too (the daemon's own page on 6767); otherwise
#                                       only when it is missing, since Vite serves the dev UI
#   --dry-run                           print what the two axes resolve to, and stop
#
# Downloads and filed files always land in the dev folders or a temp folder. The production store is read once,
# read-only, only to seed a copy on first run; it is never written.
#
# Soulseek: dev may use any account except the live one. Put DSS_DEV_SOULSEEK_USER and DSS_DEV_SOULSEEK_PASS in a
# gitignored .dev.env to use a dev account; without them slskd starts disconnected. The live account is refused, and
# a seeded dev store has its Soulseek username and password stripped.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"

# A gitignored .dev.env can hold DSS_DEV_SOULSEEK_USER/PASS (and any other dev-only setting). It is deliberately not
# exported: the values stay in this script instead of leaking into the daemon and the app.
if [[ -f "$repo/.dev.env" ]]; then
    # shellcheck source=/dev/null
    . "$repo/.dev.env"
fi

usage() {
    sed -n '2,/^set -euo pipefail$/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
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
SLSKD_PORT="${SLSKD_PORT:-5030}"
SLSKD_WEB_PORT="${SLSKD_WEB_PORT:-50300}"
USERNAME="admin"
PASSWORD="admin"
# Named for this checkout and this run: cleanup can then tell a live sibling worktree's engine from an orphan.
source "$repo/scripts/dev-engines.sh"
container="$(engine_container_name "$repo" "$$")"
db=""
library=""
assets=""
dry_run=""

flag_name() {
    case "$1:$2" in
    store:scratch) printf -- '--scratch-db' ;;
    store:fresh) printf -- '--fresh-db' ;;
    library:scratch) printf -- '--scratch-library' ;;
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
    --scratch-library) library_flag scratch ;;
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
    scratch | fresh) library=scratch ;;
    *) library=dev ;;
    esac
fi

[[ -f "$live/app.db" ]] || die "no production store at $live (set DSS_LIVE_DATA to the folder holding app.db)"
if [[ -n "$assets" && "$mode" != web ]]; then
    die "--assets is for dev-web: the desktop serves its own UI"
fi

# A worktree has its own node_modules; fail before seeding or building rather than at the Vite/tauri exec.
need_web_bin() {
    [[ -x "web/node_modules/.bin/$1" ]] ||
        die "web/node_modules is missing; run \`yarn --cwd web install --frozen-lockfile\` here (each worktree installs its own)"
}
if [[ -z "$dry_run" ]]; then
    if [[ "$mode" == desktop ]]; then
        need_web_bin tauri
    else
        need_web_bin vite
    fi
fi

# One folder for the run when either axis is throwaway: the store, the folders, or both live in it.
root=""
if [[ "$db" == scratch || "$db" == fresh || "$library" == scratch ]]; then
    tmp="${TMPDIR:-/tmp}"
    root="$(mktemp -d "${tmp%/}/darksoulseek-$mode.XXXXXX")"
fi
case "$db" in
dev) data="$dev/$mode/data" ;;
scratch | fresh) data="$root/data" ;;
esac
base=""
case "$library" in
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

# Writes a dev Soulseek account into the store and its secrets file, the two places both dev modes read.
write_soulseek_account() {
    python3 - "$1" "$2" "$3" "$4" <<'PY'
import json, os, sqlite3, sys, tempfile

db, secrets, username, password = sys.argv[1:5]
with sqlite3.connect(db) as con:
    con.execute(
        "INSERT OR REPLACE INTO settings (key, value) VALUES ('soulseek.username', ?)",
        (username,),
    )
try:
    with open(secrets) as file:
        data = json.load(file)
except FileNotFoundError:
    data = {}
data["soulseek-password"] = password
fd, path = tempfile.mkstemp(dir=os.path.dirname(secrets) or ".")
with os.fdopen(fd, "w") as file:
    json.dump(data, file)
os.chmod(path, 0o600)
os.replace(path, secrets)
PY
}

# Copies the live secrets a dev store still needs (Discogs, the external engine key) but never the Soulseek password.
copy_dev_secrets() {
    python3 - "$1" "$2" <<'PY'
import json, os, sys, tempfile

source, dest = sys.argv[1:3]
with open(source) as file:
    data = json.load(file)
data.pop("soulseek-password", None)
fd, path = tempfile.mkstemp(dir=os.path.dirname(dest) or ".")
with os.fdopen(fd, "w") as file:
    json.dump(data, file)
os.chmod(path, 0o600)
os.replace(path, dest)
PY
}

# Removes a live Soulseek account from a dev store, leaving every other secret alone.
scrub_soulseek_account() {
    python3 - "$1" "$2" <<'PY'
import json, os, sqlite3, sys, tempfile

db, secrets = sys.argv[1:3]
with sqlite3.connect(db) as con:
    con.execute("DELETE FROM settings WHERE key = 'soulseek.username'")
try:
    with open(secrets) as file:
        data = json.load(file)
except FileNotFoundError:
    data = {}
if "soulseek-password" in data:
    del data["soulseek-password"]
    fd, path = tempfile.mkstemp(dir=os.path.dirname(secrets) or ".")
    with os.fdopen(fd, "w") as file:
        json.dump(data, file)
    os.chmod(path, 0o600)
    os.replace(path, secrets)
PY
}

show_plan() {
    local store_note="" library_note=""
    case "$db" in
    dev) store_note="seeded from the production store on first run" ;;
    scratch) store_note="a per-run copy, removed on exit" ;;
    fresh) store_note="empty and migrated, removed on exit" ;;
    esac
    case "$library" in
    dev) library_note="your dev folders" ;;
    scratch) library_note="empty, removed on exit" ;;
    esac
    say "mode     $mode"
    say "store    $db ($store_note)"
    say "         $data"
    say "library  $library ($library_note)"
    say "         $library_dir"
    say "         downloads $downloads"
    say "         incomplete $incomplete"
    say "badge    DEV · store $db · library $library"
    if [[ "$mode" == web ]]; then
        say "ports    daemon $PORT · vite $VITE_PORT · slskd $SLSKD_PORT · slskd-web $SLSKD_WEB_PORT"
        say "engine   container $container"
    fi
    if [[ -n "${soulseek_note:-}" ]]; then
        say "soulseek $soulseek_note"
    fi
}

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

say "preparing the $mode dev set"
if [[ "$db" == fresh ]]; then
    mkdir -p "$data"
    cargo build -q -p dss-daemon
    "$daemon" migrate --data-dir "$data" >/dev/null
    # The store is empty; the Discogs token and engine key are not. Soulseek is deliberately not copied: dev uses
    # its own account (DSS_DEV_SOULSEEK_USER/PASS) or starts disconnected.
    if [[ -f "$live/secrets.json" ]]; then
        copy_dev_secrets "$live/secrets.json" "$data/secrets.json"
    fi
fi
if [[ "$db" == dev || "$db" == scratch ]]; then
    if [[ ! -f "$data/app.db" ]]; then
        mkdir -p "$data"
        say "seeding the store from $live"
        sqlite3 "$live/app.db" "VACUUM INTO '$data/app.db'"
        if [[ -f "$live/secrets.json" ]]; then
            copy_dev_secrets "$live/secrets.json" "$data/secrets.json"
        fi
    fi
fi
point_folders "$data/app.db" "$library_dir" "$downloads" "$incomplete"

# Dev may sign slskd in with any Soulseek account except the live one. One account cannot be signed in twice: the
# second login kicks the first, and slskd deliberately does not retry after a kick. This is the guard that keeps a
# local dev run from taking the deployed stack down (and vice versa).
live_account="$(sqlite3 "$live/app.db" "select value from settings where key='soulseek.username'" 2>/dev/null || true)"
live_password="$(secret "$live/secrets.json" soulseek-password)"
dev_account="${DSS_DEV_SOULSEEK_USER:-}"
dev_password="${DSS_DEV_SOULSEEK_PASS:-}"
soulseek_note=""

if [[ -n "$dev_account" || -n "$dev_password" ]]; then
    [[ -n "$dev_account" && -n "$dev_password" ]] ||
        die "set both DSS_DEV_SOULSEEK_USER and DSS_DEV_SOULSEEK_PASS (or neither)"
    [[ "$dev_account" != "$live_account" ]] ||
        die "refusing to run dev as the live Soulseek account ($live_account); use any other account"
    [[ -z "$live_password" || "$dev_password" != "$live_password" ]] ||
        die "refusing to run dev with the live Soulseek password; use another account"
    write_soulseek_account "$data/app.db" "$data/secrets.json" "$dev_account" "$dev_password"
    soulseek_note="dev account $dev_account"
else
    dev_account="$(sqlite3 "$data/app.db" "select value from settings where key='soulseek.username'" 2>/dev/null || true)"
    dev_password="$(secret "$data/secrets.json" soulseek-password)"
    if [[ -n "$live_account" ]]; then
        if [[ "$dev_account" == "$live_account" ]] ||
            { [[ -n "$live_password" ]] && [[ "$dev_password" == "$live_password" ]]; }; then
            scrub_soulseek_account "$data/app.db" "$data/secrets.json"
            dev_account=""
            dev_password=""
            say "Soulseek: removed the live account from this dev store"
        fi
    fi
    if [[ -n "$dev_account" && -n "$dev_password" ]]; then
        soulseek_note="dev account $dev_account"
    else
        soulseek_note="none — engine starts disconnected (set DSS_DEV_SOULSEEK_USER/PASS in .dev.env)"
    fi
fi
say "Soulseek: $soulseek_note"
# The app refuses to save this account while a dev run is active: the deployed stack owns it.
export DSS_LIVE_SOULSEEK_USER="$live_account"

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
# A run killed outright (SIGKILL cannot be trapped) leaves its container and temp folder behind. Only a container
# whose dev.sh PID is gone is removed: a sibling worktree's engine has a live PID and is left alone. A folder from
# a run younger than an hour is left alone, in case it is still in use.
say "cleaning up stale dev engines"
reap_stale_engines
tmp="${TMPDIR:-/tmp}"
for stale in "${tmp%/}"/darksoulseek-*; do
    if [[ -d "$stale" && "$stale" != "$root" ]]; then
        find "$stale" -maxdepth 0 -mmin +60 -exec rm -rf {} + 2>/dev/null || true
    fi
done
for port in "$PORT" "$VITE_PORT" "$SLSKD_PORT" "$SLSKD_WEB_PORT"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        die "port $port is already taken; give this run its own PORT, VITE_PORT, SLSKD_PORT and SLSKD_WEB_PORT (docs/agents/concurrent-sessions.md)"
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

key="$(python3 -c 'import secrets; print(secrets.token_hex(16))')"

engine_auth=()
if [[ -n "$dev_account" && -n "$dev_password" ]]; then
    engine_auth=(-e SLSKD_SLSK_USERNAME="$dev_account" -e SLSKD_SLSK_PASSWORD="$dev_password")
    say "starting slskd with the dev Soulseek account ($dev_account)"
else
    engine_auth=(-e SLSKD_FLAGS_NO_CONNECT=true)
    say "starting slskd disconnected: no dev Soulseek account"
fi
docker run -d --name "$container" \
    "${engine_auth[@]}" \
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
