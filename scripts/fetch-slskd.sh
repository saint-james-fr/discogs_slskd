#!/usr/bin/env bash
# Downloads the pinned slskd release for a target into dist/slskd-<target>/ and verifies its checksum.
# Same version, archives and SHA-256 as today's scripts/fetch-slskd.ts: a version bump updates every pin on purpose.
#
# The tools are the ones Git Bash also has: `unzip` (or bsdtar's `tar -xf`), and `openssl` for the hash.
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

# Git Bash has openssl; macOS has shasum; Linux has sha256sum. Accept any of the three.
if command -v openssl >/dev/null 2>&1; then
  digest="$(openssl dgst -sha256 -r "$tmp/$archive" | cut -d' ' -f1)"
elif command -v sha256sum >/dev/null 2>&1; then
  digest="$(sha256sum "$tmp/$archive" | cut -d' ' -f1)"
else
  digest="$(shasum -a 256 "$tmp/$archive" | cut -d' ' -f1)"
fi
if [[ "$digest" != "$sha" ]]; then
  echo "checksum mismatch for $archive: got $digest, want $sha" >&2
  exit 1
fi

rm -rf "$out"
mkdir -p "$out"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$tmp/$archive" -d "$out"
else
  # bsdtar (macOS, Windows) reads zip; GNU tar does not, and unzip is always there on Linux.
  tar -xf "$tmp/$archive" -C "$out"
fi
for binary in "$out/slskd" "$out/slskd.exe"; do
  [[ -f "$binary" ]] && chmod +x "$binary"
done
echo "$version" >"$stamp"
echo "slskd $version for $target in $out"
