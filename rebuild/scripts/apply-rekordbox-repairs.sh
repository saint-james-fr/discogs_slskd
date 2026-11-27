#!/usr/bin/env bash
# Apply a library_repair Rekordbox plan to Rekordbox 6's master.db.
#
# The database is SQLCipher-encrypted with Rekordbox's well-known public key. This script backs it up, refuses to run
# while Rekordbox is open, applies the FileNameL/Title updates in one transaction, and checks the integrity.
#
# Usage:
#   scripts/apply-rekordbox-repairs.sh --plan <plan.jsonl> [--db <master.db>] [--key <hex>] [--confirm]
#
# Without --confirm it prints how many updates it would apply and exits; nothing is written.
set -euo pipefail

DB="${HOME}/Library/Pioneer/rekordbox/master.db"
PLAN=""
KEY="402fd482c38817c35ffa8ffb8c7d93143b749e7d315df7a81732a1ff43608497"
CONFIRM=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --db) DB="$2"; shift 2 ;;
    --plan) PLAN="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --confirm) CONFIRM=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$PLAN" ]] || { echo "--plan is required" >&2; exit 2; }
[[ -f "$PLAN" ]] || { echo "no plan at $PLAN" >&2; exit 2; }
[[ -f "$DB" ]] || { echo "no Rekordbox database at $DB" >&2; exit 2; }
command -v sqlcipher >/dev/null || { echo "sqlcipher is required (brew install sqlcipher)" >&2; exit 2; }

if pgrep -x rekordbox >/dev/null 2>&1; then
  echo "Rekordbox is running; quit it before applying the plan." >&2
  exit 1
fi

STAMP="$(date +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
SQL="$WORK/updates.sql"

# One statement per planned path. A rename updates the file name and the title; a title-only row updates the title.
python3 - "$PLAN" "$SQL" <<'PY'
import json, sys
plan, out = sys.argv[1], sys.argv[2]
def quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"
renames = titles = 0
with open(out, "w") as sql:
    for line in open(plan):
        line = line.strip()
        if not line:
            continue
        row = json.loads(line)
        old_name = row.get("oldName", row.get("old_name"))
        new_name = row.get("newName", row.get("new_name"))
        folder = row["folder"].rstrip("/")
        old_path = quote(f"{folder}/{old_name}")
        title = quote(row["title"])
        if old_name != new_name:
            new_path = quote(f"{folder}/{new_name}")
            new = quote(new_name)
            # Rekordbox stores the full path in FolderPath (despite the name) and the bare name in FileNameL.
            sql.write(
                f"UPDATE djmdContent SET FolderPath = {new_path}, FileNameL = {new}, Title = {title} "
                f"WHERE FolderPath = {old_path} AND FileNameL = {quote(old_name)};\n"
            )
            renames += 1
        else:
            sql.write(
                f"UPDATE djmdContent SET Title = {title} "
                f"WHERE FolderPath = {old_path};\n"
            )
            titles += 1
print(f"plan: {renames} rename(s), {titles} title-only update(s)")
PY

if [[ "$CONFIRM" != true ]]; then
  echo "dry run: nothing written. Re-run with --confirm to apply."
  sed -n '1,5p' "$SQL"
  exit 0
fi

BACKUP_DIR="${HOME}/code/backups/rekordbox-${STAMP}"
mkdir -p "$BACKUP_DIR"
cp "$DB" "$BACKUP_DIR/master.db"
echo "backed up to $BACKUP_DIR/master.db"

{
  printf "PRAGMA key='%s';\n" "$KEY"
  printf "BEGIN;\n"
  cat "$SQL"
  printf "COMMIT;\n"
  printf "PRAGMA integrity_check;\n"
} | sqlcipher "$DB" | tail -5

echo "applied $(grep -c '^UPDATE' "$SQL") update(s) from $PLAN"
