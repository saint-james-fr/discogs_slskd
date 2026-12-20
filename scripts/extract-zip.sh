#!/usr/bin/env bash
# Extract a .zip to DEST. Uses unzip, bsdtar-capable tar, or PowerShell on Windows Git Bash.
# shellcheck disable=SC2034
extract_zip() {
  local archive="${1:?archive}" dest="${2:?dest}"
  mkdir -p "$dest"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q "$archive" -d "$dest"
    return 0
  fi
  if tar -tf "$archive" >/dev/null 2>&1; then
    tar -xf "$archive" -C "$dest"
    return 0
  fi
  if command -v powershell.exe >/dev/null 2>&1; then
    local win_a="$archive" win_d="$dest"
    if command -v cygpath >/dev/null 2>&1; then
      win_a=$(cygpath -w "$archive")
      win_d=$(cygpath -w "$dest")
    fi
    powershell.exe -NoProfile -Command "Expand-Archive -LiteralPath '$win_a' -DestinationPath '$win_d' -Force"
    return 0
  fi
  echo "cannot extract zip (need unzip, bsdtar, or powershell): $archive" >&2
  return 1
}