#!/usr/bin/env bash
# Prints the Google Drive folder the release zips are copied to, or exits non-zero with a reason.
# Shared by the mac and Windows archive scripts so the two cannot drift apart.
set -euo pipefail

if [[ -n "${DARKSOULSEEK_ARCHIVE_DIR:-}" ]]; then
  printf '%s' "$DARKSOULSEEK_ARCHIVE_DIR"
  exit 0
fi

cloud="${HOME}/Library/CloudStorage"
account="$(ls -d "$cloud"/GoogleDrive-* 2>/dev/null | head -1 || true)"
if [[ -z "$account" ]]; then
  echo "Google Drive not found under $cloud (set DARKSOULSEEK_ARCHIVE_DIR)" >&2
  exit 1
fi

drive_root=""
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
