#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="${HOME}/perso/dev/darksoulseek"

mkdir -p "$dest"
rm -f "$dest"/darksoulseek-*.zip

cd "$root"
yarn dist:mac

zip="$(ls -t "$root"/release/darksoulseek-*-arm64-mac.zip | head -1)"
cp "$zip" "$dest/"
echo "Copied $(basename "$zip") -> $dest/"
