#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

zip="$(ls -t "$root"/release/darksoulseek-*-arm64-mac.zip 2>/dev/null | head -1)"
if [[ -z "$zip" ]]; then
  echo "No darksoulseek-*-arm64-mac.zip in release/" >&2
  exit 1
fi

bash "$root/scripts/bundle-readme.sh" "$zip" "$root/electron/dist-readme/README.txt"
