#!/usr/bin/env bash
# One-time migration of a desktop store into the server's data directory.
#
# Reads the source store (never writes it), copies a consistent VACUUM INTO snapshot and
# secrets.json to the server, derives the old library root from the store's own settings,
# repoints the paths that were absolute on the desktop, and merges the Soulseek credentials
# and a fresh slskd API key into the server's .env. No secret value is printed.
#
# The server's .env must already exist (copy deploy/server/.env.example and fill the DSS_*
# values); this script only adds/updates the image and Soulseek keys.
#
# Set DSS_HOST and DSS_LIVE_DATA in .deploy.env or the environment, stop the desktop app,
# then: just deploy-server-seed
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .deploy.env ]]; then
    set -a
    # shellcheck source=/dev/null
    . ./.deploy.env
    set +a
fi

HOST="${DSS_HOST:?set DSS_HOST in .deploy.env or the environment}"
REMOTE_DIR="${DSS_REMOTE_DIR:-soulseekd}"
SRC="${DSS_LIVE_DATA:?set DSS_LIVE_DATA to the desktop data folder holding app.db}"

say() { printf '  %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

env_value() {
    ssh -o BatchMode=yes "$HOST" "cd ~/$REMOTE_DIR && sed -n 's/^$1=//p' .env | head -1"
}

[[ -f "$SRC/app.db" ]] || die "no store at $SRC (set DSS_LIVE_DATA to the folder holding app.db)"
[[ -f "$SRC/secrets.json" ]] || die "no secrets.json at $SRC"
if lsof -nP -t "$SRC/app.db" >/dev/null 2>&1; then
    die "$SRC/app.db is open — quit the desktop app and any dev-web run first"
fi
command -v sqlite3 >/dev/null || die "sqlite3 is required"
ssh -o BatchMode=yes "$HOST" true || die "cannot ssh to $HOST"
ssh -o BatchMode=yes "$HOST" "test -f ~/$REMOTE_DIR/.env" ||
    die "no ~/$REMOTE_DIR/.env on $HOST — copy deploy/server/.env.example and fill it first"
DATA_DIR="$(env_value DSS_DATA_DIR)"
[[ -n "$DATA_DIR" ]] || die "DSS_DATA_DIR is empty in ~/$REMOTE_DIR/.env"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

say "snapshotting the source store (read-only)"
sqlite3 "file:$SRC/app.db?mode=ro" ".backup '$tmp/app.db'"
cp "$SRC/secrets.json" "$tmp/secrets.json"
chmod 600 "$tmp/app.db" "$tmp/secrets.json"

releases="$(sqlite3 "$tmp/app.db" 'select count(*) from releases;')"
tracks="$(sqlite3 "$tmp/app.db" 'select count(*) from tracks;')"
filed="$(sqlite3 "$tmp/app.db" 'select count(*) from tracks where filed_path is not null;')"
say "snapshot: ${releases} releases, ${tracks} tracks, ${filed} filed"

say "copying the snapshot to $HOST"
ssh -o BatchMode=yes "$HOST" 'install -d -m 700 "$HOME/.cache/soulseekd-seed"'
scp -q "$tmp/app.db" "$tmp/secrets.json" "$HOST:.cache/soulseekd-seed/"

say "rewriting paths and merging the server .env (no secrets printed)"
ssh -o BatchMode=yes "$HOST" "REMOTE_DIR='$REMOTE_DIR' DATA_DIR='$DATA_DIR' bash -s" <<'REMOTE'
set -euo pipefail
seed="$HOME/.cache/soulseekd-seed"
remote_dir="$HOME/$REMOTE_DIR"
data_dir="$DATA_DIR"

command -v sqlite3 >/dev/null || { echo "sqlite3 missing on the server" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 missing on the server" >&2; exit 1; }

if sudo test -f "$data_dir/app.db"; then
    echo "refusing: $data_dir/app.db already exists (move it aside first)" >&2
    exit 1
fi

old_root="$(sqlite3 "$seed/app.db" "select value from settings where key='folders.library'")"
if [[ -z "$old_root" ]]; then
    echo "the source store names no folders.library" >&2
    exit 1
fi

sudo install -d -o 1000 -g 1000 -m 700 "$data_dir" "$data_dir/slskd" "$remote_dir"

# substr rather than LIKE: a path is a literal prefix, not a pattern.
sqlite3 "$seed/app.db" <<SQL
UPDATE tracks
   SET filed_path = '/library' || substr(filed_path, length('$old_root') + 1)
 WHERE substr(filed_path, 1, length('$old_root')) = '$old_root';
UPDATE releases
   SET library_path = '/library' || substr(library_path, length('$old_root') + 1)
 WHERE substr(library_path, 1, length('$old_root')) = '$old_root';
-- Desktop stores often filed tracks without a release library_path claim; derive it.
UPDATE releases
SET library_path = (
    SELECT substr(
        t.filed_path,
        1,
        length(t.filed_path)
            - length(
                replace(
                    t.filed_path,
                    rtrim(t.filed_path, replace(t.filed_path, '/', '')),
                    ''
                )
            )
            - 1
    )
    FROM tracks AS t
    WHERE t.release_id = releases.id
      AND t.filed_path IS NOT NULL
      AND t.filed_path LIKE '%/%'
    ORDER BY t.ordinal
    LIMIT 1
)
WHERE (library_path IS NULL OR library_path = '')
  AND EXISTS (
      SELECT 1
      FROM tracks AS t
      WHERE t.release_id = releases.id
        AND t.filed_path IS NOT NULL
        AND t.filed_path LIKE '%/%'
  );
UPDATE settings SET value = '/downloads'    WHERE key = 'folders.downloads';
UPDATE settings SET value = '/incomplete'   WHERE key = 'folders.incomplete';
UPDATE settings SET value = '/library'      WHERE key = 'folders.library';
UPDATE settings SET value = 'http://slskd:5030/' WHERE key = 'engine.external_url';
INSERT OR REPLACE INTO settings (key, value) VALUES ('engine.mode', 'external');
SQL

old="$(sqlite3 "$seed/app.db" "select count(*) from tracks where substr(filed_path, 1, length('$old_root')) = '$old_root'")"
moved="$(sqlite3 "$seed/app.db" "select count(*) from tracks where filed_path like '/library/%'")"
old_releases="$(sqlite3 "$seed/app.db" "select count(*) from releases where substr(library_path, 1, length('$old_root')) = '$old_root'")"
moved_releases="$(sqlite3 "$seed/app.db" "select count(*) from releases where library_path like '/library/%'")"
folders="$(sqlite3 "$seed/app.db" "select key || '=' || value from settings where key like 'folders.%' order by key")"
engine="$(sqlite3 "$seed/app.db" "select value from settings where key='engine.external_url'")"
integrity="$(sqlite3 "$seed/app.db" 'PRAGMA integrity_check;')"

[[ "$old" == "0" && "$old_releases" == "0" ]] || { echo "old paths remain: tracks=$old releases=$old_releases" >&2; exit 1; }
[[ "$integrity" == "ok" ]] || { echo "integrity_check: $integrity" >&2; exit 1; }
[[ "$engine" == "http://slskd:5030/" ]] || { echo "engine url is $engine" >&2; exit 1; }

echo "moved tracks: $moved, releases: $moved_releases"
printf '%s\n' "$folders" | sed 's/^/  /'

python3 - "$seed" "$remote_dir" "$data_dir" <<'PY'
import json
import pathlib
import secrets
import sqlite3
import sys

seed = pathlib.Path(sys.argv[1])
remote_dir = pathlib.Path(sys.argv[2])
data_dir = pathlib.Path(sys.argv[3])

con = sqlite3.connect(f"file:{seed / 'app.db'}?mode=ro", uri=True)
row = con.execute("select value from settings where key = 'soulseek.username'").fetchone()
con.close()
if not row or not row[0]:
    sys.exit("the store has no soulseek.username")

secrets_file = seed / "secrets.json"
data = json.loads(secrets_file.read_text())
password = data.get("soulseek-password")
if not password:
    sys.exit("secrets.json has no soulseek-password")

# The old key belonged to the desktop's slskd; the server gets a fresh one.
api_key = secrets.token_hex(32)
data["external-slskd-api-key"] = api_key
secrets_file.write_text(json.dumps(data, indent=2) + "\n")
secrets_file.chmod(0o600)

env_path = remote_dir / ".env"
if not env_path.is_file():
    sys.exit(f"{env_path} is missing; copy deploy/server/.env.example and fill it first")
updates = {
    "SOULSEEK_IMAGE": "soulseekd:local",
    "SLSKD_USER": row[0],
    "SLSKD_PASS": password,
    "SLSKD_API_KEY": api_key,
}
lines = [
    line
    for line in env_path.read_text().splitlines()
    if line.split("=", 1)[0] not in updates
]
lines.extend(f"{key}={value}" for key, value in updates.items())
env_path.write_text("\n".join(lines) + "\n")
env_path.chmod(0o600)
print(f"updated {env_path} (0600) and patched external-slskd-api-key")
PY

sudo install -o 1000 -g 1000 -m 600 "$seed/app.db" "$data_dir/app.db"
sudo install -o 1000 -g 1000 -m 600 "$seed/secrets.json" "$data_dir/secrets.json"
rm -f "$seed/app.db" "$seed/secrets.json"

echo "installed:"
ls -la "$data_dir" | sed 's/^/  /'
REMOTE

say "done. next: just deploy-server (builds here, loads on $HOST)"
