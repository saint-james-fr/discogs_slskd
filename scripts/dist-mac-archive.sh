#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

resolve_google_drive_dest() {
  if [[ -n "${DARKSOULSEEK_ARCHIVE_DIR:-}" ]]; then
    printf '%s' "$DARKSOULSEEK_ARCHIVE_DIR"
    return
  fi

  local cloud="${HOME}/Library/CloudStorage"
  local account
  account="$(ls -d "$cloud"/GoogleDrive-* 2>/dev/null | head -1 || true)"
  if [[ -z "$account" ]]; then
    echo "Google Drive not found under $cloud (set DARKSOULSEEK_ARCHIVE_DIR)" >&2
    exit 1
  fi

  local drive_root=""
  for name in "Mon Drive" "My Drive"; do
    if [[ -d "$account/$name" ]]; then
      drive_root="$account/$name"
      break
    fi
  done
  if [[ -z "$drive_root" ]]; then
    echo "Neither Mon Drive nor My Drive under $account" >&2
    exit 1
  fi

  printf '%s' "$drive_root/PERSO/DEV/darksoulseek"
}

dest="$(resolve_google_drive_dest)"

mkdir -p "$dest"
rm -f "$dest"/darksoulseek-*.zip

cd "$root"
yarn verify:release
yarn dist:mac

app="$root/release/mac-arm64/darksoulseek.app"
yarn verify:packaged-boot --app "$app"

zip="$(ls -t "$root"/release/darksoulseek-*-arm64-mac.zip | head -1)"
cp "$zip" "$dest/"
echo "Copied $(basename "$zip") -> $dest/"
