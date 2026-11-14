#!/usr/bin/env bash
# Builds the Windows payload (unsigned, x64), smoke-tests the server it contains, and copies the zip to Google
# Drive beside the mac one.
#
# Cross-built from macOS on purpose: the server and Electron bundles are plain JavaScript, so only the two
# binaries are platform-specific, and those are fetched per target (slskd-win-x64, ffmpeg-win32-x64). The result
# is a portable zip: unzip it anywhere and run darksoulseek.exe. Nothing is installed on this machine.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

dest="$(bash scripts/archive-dir.sh)"
mkdir -p "$dest"

yarn test:critical
yarn typecheck
yarn write-build-info
yarn build:web
tsx scripts/build-electron.ts --target=win32-x64
tsx scripts/verify-release-target.ts --target=win32-x64

npx electron-builder --config electron-builder.win.json --win --x64

# The unpacked build is what the smoke test reads; the zip is the artifact that gets shipped.
unpacked="$root/release/win-unpacked"
tsx scripts/verify-packaged-boot.ts --app "$unpacked"

zip="$(ls -t "$root"/release/*-win.zip | head -1)"
# Bundled before the upload so the copy on Drive is the one with the first-launch steps in it.
bash scripts/bundle-readme.sh "$zip" "$root/electron/dist-readme/README-win.txt"
# Cleared only once this upload succeeded, so a failed build never leaves the Drive folder empty.
rm -f "$dest"/darksoulseek-*-win.zip
cp "$zip" "$dest/"
echo "Copied $(basename "$zip") -> $dest/"
