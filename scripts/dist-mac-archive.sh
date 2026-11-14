#!/usr/bin/env bash
# verify:release, dist:mac, boot smoke test, then copies the newest mac zip to Google Drive.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

dest="$(bash scripts/archive-dir.sh)"
mkdir -p "$dest"

yarn verify:release
yarn dist:mac

app="$root/release/mac-arm64/darksoulseek.app"
yarn verify:packaged-boot --app "$app"

zip="$(ls -t "$root"/release/darksoulseek-*-arm64-mac.zip | head -1)"
# Cleared only once this upload succeeded, so a failed build never leaves the Drive folder empty.
rm -f "$dest"/darksoulseek-*-arm64-mac.zip
cp "$zip" "$dest/"
echo "Copied $(basename "$zip") -> $dest/"
