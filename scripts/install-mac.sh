#!/usr/bin/env bash
# Installs the mac build from release/ into /Applications. Separate from `build:all` on purpose: making a release
# and replacing the copy on this machine are different decisions.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
app="$root/release/mac-arm64/darksoulseek.app"
install_dest="/Applications/darksoulseek.app"

if [[ ! -d "$app" ]]; then
  echo "No $app. Run \`yarn dist:mac\` (or \`yarn build:all\`) first." >&2
  exit 1
fi

osascript -e 'quit app "darksoulseek"' 2>/dev/null || true
sleep 1

rm -rf "$install_dest"
ditto "$app" "$install_dest"
xattr -cr "$install_dest"

echo "Installed -> $install_dest"
