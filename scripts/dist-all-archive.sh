#!/usr/bin/env bash
# verify:release, dist:mac + boot check, dist:win + boot check, then both zips are in Google Drive.
#
# The mac artifact is built first: it is the one that runs on this machine, so a broken server bundle shows up
# before paying for the Windows packaging pass.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

bash scripts/dist-mac-archive.sh
bash scripts/dist-win-archive.sh

echo
echo "Both zips are in $(bash scripts/archive-dir.sh)"
