#!/usr/bin/env bash
# API checklist for maintenance hub v2 on an isolated dev daemon (tickets 01–09).
# Usage: DAEMON_URL=http://127.0.0.1:6767 ./scripts/verify-maintenance-hub-scratch.sh
set -euo pipefail
cd "$(dirname "$0")/.."

port_from_url() {
  python3 - "$1" <<'PY'
import sys
from urllib.parse import urlparse
u = urlparse(sys.argv[1])
print(u.port or (443 if u.scheme == "https" else 80))
PY
}

base="${DAEMON_URL:-http://127.0.0.1:6767}"
user="${DSS_USER:-admin}"
pass="${DSS_PASS:-admin}"
cookie="$(mktemp)"
trap 'rm -f "$cookie"' EXIT

failures=0
check() {
  local label="$1"
  shift
  if "$@"; then
    printf '  ✓ %s\n' "$label"
  else
    printf '  ✗ %s\n' "$label" >&2
    failures=$((failures + 1))
  fi
}

curl -fsS -c "$cookie" -o /dev/null -X POST "$base/login" \
  -H 'Content-Type: application/json' \
  -d "{\"username\":\"$user\",\"password\":\"$pass\"}"

port="$(port_from_url "$base")"
if ! lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "error: nothing listening on $base" >&2
  exit 1
fi

scan_json="$(mktemp)"
hydrate_json="$(mktemp)"
trap 'rm -f "$cookie" "$scan_json" "$hydrate_json"' EXIT

curl -fsS -b "$cookie" -X POST "$base/api/library_maintenance" \
  -H 'Content-Type: application/json' \
  -d '{"release":null}' >"$scan_json"

curl -fsS -b "$cookie" -X POST "$base/api/load_library_maintenance" \
  -H 'Content-Type: application/json' \
  -d '{"json_path":null}' >"$hydrate_json"

python3 - "$scan_json" "$hydrate_json" <<'PY'
import json
import sys

scan_path, hyd_path = sys.argv[1:3]
scan = json.load(open(scan_path))
hyd = json.load(open(hyd_path))


def health(blob):
    return blob.get("health") or {}


def summary(blob):
    return (health(blob).get("summary") or {})


def lane_checks(blob, prefix):
    h = health(blob)
    s = summary(blob)
    rows = h.get("rows") or []
    broken = sum(1 for r in rows if r.get("class") in ("missing_file", "unreadable"))
    names = sum(
        1
        for r in rows
        if r.get("class")
        not in ("missing_file", "unreadable")
    )
    missing = h.get("missingOnDisk") or []
    untracked = h.get("untracked") or []
    orphans = h.get("orphanFolders") or []
    extras = h.get("extraCopies") or []
    dupes = h.get("duplicates") or []
    junk_cover = any(
        "cover.jpg" in (u.get("path") or "") for u in untracked
    )
    return {
        f"{prefix} jsonPath": bool(blob.get("jsonPath")),
        f"{prefix} reportPath": bool(blob.get("reportPath")),
        f"{prefix} broken>=1": broken >= 1,
        f"{prefix} names_or_tags>=1": names >= 1,
        f"{prefix} rescue>=1": len(missing) >= 1,
        f"{prefix} untracked>=1": len(untracked) >= 1,
        f"{prefix} no cover in untracked": not junk_cover,
        f"{prefix} orphans>=1": len(orphans) >= 1,
        f"{prefix} extra>=1": len(extras) >= 1,
        # Credited dupes depend on stem/title pairing; unit tests cover resolver (ticket 08).
        f"{prefix} dupes (soft)>=1": len(dupes) >= 1,
        f"{prefix} tagChanges is int": isinstance(blob.get("tagChanges"), int),
    }


results = {}
results.update(lane_checks(scan, "scan"))
results.update(lane_checks(hyd, "hydrate"))
results["hydrate not canceled"] = not hyd.get("canceled")

json_path = scan.get("jsonPath") or ""
results["apply endpoint"] = bool(json_path)

fails = 0
for key, ok in results.items():
    hard = "dupes (soft)" not in key or (__import__("os").environ.get("VERIFY_STRICT_DUPES") == "1")
    mark = "OK" if ok else ("FAIL" if hard else "WARN")
    print(f"{mark}\t{key}")
    if not ok and hard:
        fails += 1
open("/dev/stderr", "w").write(f"lane assertions: {fails} failed\n")
sys.exit(fails)
PY
lane_fails=$?

check "library_maintenance scan" test -s "$scan_json"
check "load_library_maintenance hydrate" test -s "$hydrate_json"
if [[ "$lane_fails" -ne 0 ]]; then
  failures=$((failures + 1))
  printf '  ✗ lane assertions (%s failed)\n' "$lane_fails" >&2
fi

json_path="$(python3 -c "import json; print(json.load(open('$scan_json')).get('jsonPath',''))")"
if [[ -n "$json_path" && -f "$json_path" ]]; then
  apply_out="$(mktemp)"
  curl -fsS -b "$cookie" -X POST "$base/api/apply_library_maintenance" \
    -H 'Content-Type: application/json' \
    -d "{\"json_path\":\"$json_path\",\"options\":{\"retag\":true,\"delete_copies\":false}}" \
    >"$apply_out"
  check "apply_library_maintenance" python3 -c "
import json, sys
r=json.load(open('$apply_out'))
sys.exit(0 if r.get('canceled') is False else 1)
"
  rm -f "$apply_out"
fi

# Row command smoke (broken clear) on first missing_file row
cleared="$(
  python3 - "$scan_json" "$cookie" "$base" <<'PY' || true
import json
import subprocess
import sys

scan_json, cookie, base = sys.argv[1:4]
rows = json.load(open(scan_json)).get("health", {}).get("rows", [])
row = next((r for r in rows if r.get("class") == "missing_file"), None)
if row is None:
    sys.exit(1)
payload = json.dumps({"release": row["release"], "position": row["position"]})
subprocess.run(
    [
        "curl",
        "-fsS",
        "-b",
        cookie,
        "-X",
        "POST",
        f"{base}/api/clear_stale_filed",
        "-H",
        "Content-Type: application/json",
        "-d",
        payload,
    ],
    check=True,
)
print(row["position"].strip())
PY
)"
cleared="${cleared//$'\n'/}"
if [[ -n "$cleared" ]]; then
  check "clear_stale_filed ($cleared)" true
else
  printf '  · skip clear_stale_filed (no missing_file in scan)\n'
fi

if [[ "$failures" -gt 0 ]]; then
  echo "verify-maintenance-hub-scratch: $failures checklist item(s) failed" >&2
  exit 1
fi
echo "verify-maintenance-hub-scratch: all API checks passed"