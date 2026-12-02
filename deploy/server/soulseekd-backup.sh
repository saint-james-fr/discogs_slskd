#!/usr/bin/env bash
# soulseekd-backup — tier-1 SQLite snapshot to S3, on the server host.
#
# Installed to /usr/local/bin/soulseekd-backup by deploy/server-backup.sh and run by
# soulseekd-backup.service as root. The snapshot itself is the app's own command:
# `darksoulseekd backup` uses SQLite VACUUM INTO, which reads a consistent copy while
# the daemon writes. This script only uploads it and refuses to lie about it.
#
# Rule: databases are dumped, files are restic'd. Never replace this with a copy of
# app.db while the daemon is running.
set -euo pipefail

if [[ ! -r /etc/soulseekd-backup/env ]]; then
    echo "missing /etc/soulseekd-backup/env (0700 dir, 0600 file, root)" >&2
    exit 1
fi
set -a
# shellcheck source=/dev/null
. /etc/soulseekd-backup/env
set +a

: "${BACKUP_BUCKET:?}" "${AWS_DEFAULT_REGION:?}" "${DSS_DATA_DIR:?}"
MIN_BACKUP_BYTES="${MIN_BACKUP_BYTES:-100000}"
export AWS_DEFAULT_REGION

say() { printf 'soulseekd-backup: %s\n' "$*"; }

command -v docker >/dev/null || { echo "docker missing" >&2; exit 1; }
command -v sqlite3 >/dev/null || { echo "sqlite3 missing" >&2; exit 1; }
command -v aws >/dev/null || { echo "aws missing" >&2; exit 1; }

# One snapshot now. The daemon writes /data/backups/backup-<seconds>/.
docker exec soulseekd darksoulseekd backup --data-dir /data >/dev/null

latest="$(find "$DSS_DATA_DIR/backups" -mindepth 1 -maxdepth 1 -type d -name 'backup-*' -printf '%T@ %p\n' \
    | sort -nr | head -1 | cut -d' ' -f2-)"
if [[ -z "$latest" || ! -f "$latest/app.db" ]]; then
    echo "no snapshot under $DSS_DATA_DIR/backups" >&2
    exit 1
fi

# A snapshot that cannot pass integrity_check is not a backup.
integrity="$(sqlite3 "$latest/app.db" 'PRAGMA integrity_check;')"
if [[ "$integrity" != "ok" ]]; then
    echo "integrity_check: $integrity" >&2
    exit 1
fi

bytes="$(stat -c %s "$latest/app.db")"
if ((bytes < MIN_BACKUP_BYTES)); then
    echo "snapshot is only $bytes bytes (< MIN_BACKUP_BYTES=$MIN_BACKUP_BYTES)" >&2
    exit 1
fi

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
prefix="soulseekd/$stamp"
for name in app.db secrets.json daemon.json; do
    [[ -f "$latest/$name" ]] || continue
    aws s3 cp "$latest/$name" "s3://$BACKUP_BUCKET/$prefix/$name" --only-show-errors
done

# Prove the object is the file we meant to upload, not a 0-byte success.
remote_bytes="$(aws s3api head-object --bucket "$BACKUP_BUCKET" --key "$prefix/app.db" \
    --query ContentLength --output text)"
if [[ "$remote_bytes" != "$bytes" ]]; then
    echo "remote app.db is $remote_bytes bytes, local is $bytes" >&2
    exit 1
fi

schema="$(sqlite3 "$latest/app.db" 'PRAGMA user_version;')"
releases="$(sqlite3 "$latest/app.db" 'SELECT count(*) FROM releases;')"
tracks="$(sqlite3 "$latest/app.db" 'SELECT count(*) FROM tracks;')"
filed="$(sqlite3 "$latest/app.db" 'SELECT count(*) FROM tracks WHERE filed_path IS NOT NULL;')"
sha="$(sha256sum "$latest/app.db" | cut -d' ' -f1)"
manifest="$(mktemp)"
trap 'rm -f "$manifest"' EXIT
python3 - "$stamp" "$bytes" "$sha" "$schema" "$releases" "$tracks" "$filed" >"$manifest" <<'PY'
import json, sys
stamp, size, sha, schema, releases, tracks, filed = sys.argv[1:]
print(json.dumps({
    "stamp": stamp,
    "bytes": int(size),
    "sha256": sha,
    "schema_version": int(schema),
    "releases": int(releases),
    "tracks": int(tracks),
    "filed_tracks": int(filed),
}, indent=2))
PY
aws s3 cp "$manifest" "s3://$BACKUP_BUCKET/$prefix/manifest.json" --only-show-errors

# Local staging only. S3 is the copy that matters; keep a week for a quick oops.
find "$DSS_DATA_DIR/backups" -mindepth 1 -maxdepth 1 -type d -name 'backup-*' \
    -mmin +$((7 * 24 * 60)) -exec rm -rf {} + 2>/dev/null || true

say "soulseekd/$stamp app.db ${bytes} bytes, schema v${schema}, ${releases} releases, ${tracks} tracks, ${filed} filed"
