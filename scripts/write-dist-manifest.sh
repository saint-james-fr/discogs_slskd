#!/usr/bin/env bash
# Build dist-manifest.json for a GitHub Release from VERSION + SHA256SUMS.txt + known asset names.
# Usage: scripts/write-dist-manifest.sh <version> <assets-dir> <out.json>
set -euo pipefail

version="${1:?version}"
assets="${2:?assets dir}"
out="${3:?output path}"
sums="$assets/SHA256SUMS.txt"
repo="saint-james-fr/discogs_slskd"
base="https://github.com/$repo/releases/download/v${version}"
notes="https://github.com/$repo/releases/tag/v${version}"
image="ghcr.io/saint-james-fr/darksoulseek:${version}"

hash_for() {
  local name="$1"
  awk -v f="./$name" '$2 == f { print $1; found=1 } END { if (!found) exit 1 }' "$sums"
}

artifact() {
  local key="$1" file="$2"
  local sha
  sha="$(hash_for "$file")"
  printf '"%s":{"url":"%s/%s","sha256":"%s"}' "$key" "$base" "$file" "$sha"
}

missing=0
require() {
  local file="$1"
  if [[ ! -f "$assets/$file" ]]; then
    echo "missing required asset: $file" >&2
    missing=1
  fi
}

require "darksoulseek_${version}_aarch64.dmg"
require "darksoulseek_${version}_x64.dmg"
require "darksoulseek_${version}_x64-setup.exe"
require "darksoulseekd-linux-x64.tar.gz"
require "darksoulseekd-macos-arm64.tar.gz"
require "darksoulseekd-macos-x64.tar.gz"
require "darksoulseekd-windows-x64.tar.gz"
require "SHA256SUMS.txt"
if [[ "$missing" -ne 0 ]]; then
  exit 1
fi

{
  printf '{'
  printf '"version":"%s",' "$version"
  printf '"notes_url":"%s",' "$notes"
  printf '"channels":{'
  artifact "desktop-macos-aarch64" "darksoulseek_${version}_aarch64.dmg"
  printf ','
  artifact "desktop-macos-x64" "darksoulseek_${version}_x64.dmg"
  printf ','
  artifact "desktop-windows-nsis" "darksoulseek_${version}_x64-setup.exe"
  printf ','
  artifact "daemon-linux-x64" "darksoulseekd-linux-x64.tar.gz"
  printf ','
  artifact "daemon-macos-arm64" "darksoulseekd-macos-arm64.tar.gz"
  printf ','
  artifact "daemon-macos-x64" "darksoulseekd-macos-x64.tar.gz"
  printf ','
  artifact "daemon-windows-x64" "darksoulseekd-windows-x64.tar.gz"
  printf ','
  printf '"server-ghcr":{"image":"%s"}' "$image"
  printf '}}'
  printf '\n'
} >"$out"

python3 -m json.tool "$out" >/dev/null
echo "wrote $out"
