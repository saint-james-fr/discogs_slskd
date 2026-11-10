#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/release/mac-arm64/darksoulseek.app"
install_dest="/Applications/darksoulseek.app"

cd "$root"
yarn dist:mac:archive

osascript -e 'quit app "darksoulseek"' 2>/dev/null || true
sleep 1

rm -rf "$install_dest"
ditto "$app" "$install_dest"
xattr -cr "$install_dest"

echo "Installed -> $install_dest"
