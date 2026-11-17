#!/usr/bin/env bash
# Downloads the pinned slskd release for a target into dist/slskd-<target>/ and verifies its checksum.
# Same version, archives and SHA-256 as today's scripts/fetch-slskd.ts: a version bump updates every pin on purpose.
set -euo pipefail

version="0.26.2"
target="${1:-darwin-arm64}"

case "$target" in
  darwin-arm64) archive="slskd-$version-osx-arm64.zip" sha="18d3ebf7760cd93296b61f640c87b383b41a142cd445a04a633d3b596313ef85" ;;
  darwin-x64) archive="slskd-$version-osx-x64.zip" sha="1df5c0cbe3b44dd6fae78f2461b5dd3353930a3c5b4128a8309d63b6bd435d95" ;;
  win32-x64) archive="slskd-$version-win-x64.zip" sha="ffe186ecbedce15bf19b6a690c6213c669f34acc793ef53aa92390a5cd9c48f0" ;;
  *) echo "unknown target $target (darwin-arm64, darwin-x64, win32-x64)" >&2; exit 2 ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist/slskd-$target"
stamp="$out/.version"
if [[ -f "$stamp" && "$(cat "$stamp")" == "$version" ]]; then
  echo "slskd $version for $target already in $out"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/$archive" "https://github.com/slskd/slskd/releases/download/$version/$archive"
echo "$sha  $tmp/$archive" | shasum -a 256 -c - >/dev/null

rm -rf "$out"
mkdir -p "$out"
unzip -q "$tmp/$archive" -d "$out"
[[ -f "$out/slskd" ]] && chmod +x "$out/slskd"
echo "$version" >"$stamp"
echo "slskd $version for $target in $out"
