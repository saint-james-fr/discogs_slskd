#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
readme="$root/electron/dist-readme/README.txt"

zip="$(ls -t "$root"/release/darksoulseek-*-arm64-mac.zip 2>/dev/null | head -1)"
if [[ -z "$zip" ]]; then
  echo "No darksoulseek-*-arm64-mac.zip in release/" >&2
  exit 1
fi

if [[ ! -f "$readme" ]]; then
  echo "Missing $readme" >&2
  exit 1
fi

(
  cd "$(dirname "$readme")"
  zip -q -u "$zip" "$(basename "$readme")"
)

echo "Bundled $(basename "$readme") in $(basename "$zip")"
