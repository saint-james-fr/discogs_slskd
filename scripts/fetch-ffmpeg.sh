#!/usr/bin/env bash
# Downloads the pinned FFmpeg 9.1 executable for a desktop target into dist/ffmpeg-<target>/ and verifies its SHA-256.
#
# The builds are GPLv3 (FFmpeg is invoked as a separate process; see THIRD_PARTY_NOTICES.md). The archives are
# mirrored in this repository's `ffmpeg-9.1` prerelease so CI does not depend on the providers' rate limits; the
# checksums below are the upstream archives' hashes, so a changed mirror fails the build deliberately.
set -euo pipefail

version="9.1"
target="${1:-darwin-arm64}"

case "$target" in
  darwin-arm64)
    url="https://github.com/saint-james-fr/discogs_slskd/releases/download/ffmpeg-9.1/ffmpeg-9.1-darwin-arm64.zip"
    sha="2d645bb619ba294ae7a4f7a01aa251d549610bfdcd82c7ec03fc963afcb59d5a"
    binary="ffmpeg"
    ;;
  darwin-x64)
    url="https://github.com/saint-james-fr/discogs_slskd/releases/download/ffmpeg-9.1/ffmpeg-9.1-darwin-x64.zip"
    sha="9962f7b3c01af9ac89673c91df9ef998343a280ac0857c295e2d2a301820598a"
    binary="ffmpeg"
    ;;
  win32-x64)
    url="https://github.com/saint-james-fr/discogs_slskd/releases/download/ffmpeg-9.1/ffmpeg-9.1-win32-x64.zip"
    sha="b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd"
    binary="ffmpeg-9.1-essentials_build/bin/ffmpeg.exe"
    ;;
  *)
    echo "unknown target $target (darwin-arm64, darwin-x64, win32-x64)" >&2
    exit 2
    ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/dist/ffmpeg-$target"
stamp="$out/.version"
exe="ffmpeg"
[[ "$target" == win32-x64 ]] && exe="ffmpeg.exe"
if [[ -f "$stamp" && "$(cat "$stamp")" == "$version" && -f "$out/$exe" ]]; then
  echo "ffmpeg $version for $target already in $out"
  exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
archive="$tmp/ffmpeg.zip"
curl -fsSL -o "$archive" "$url"

if command -v openssl >/dev/null 2>&1; then
  digest="$(openssl dgst -sha256 -r "$archive" | cut -d' ' -f1)"
elif command -v sha256sum >/dev/null 2>&1; then
  digest="$(sha256sum "$archive" | cut -d' ' -f1)"
else
  digest="$(shasum -a 256 "$archive" | cut -d' ' -f1)"
fi
if [[ "$digest" != "$sha" ]]; then
  echo "checksum mismatch for $target: got $digest, want $sha" >&2
  exit 1
fi

mkdir -p "$tmp/extract"
if command -v unzip >/dev/null 2>&1; then
  unzip -q "$archive" -d "$tmp/extract"
else
  tar -xf "$archive" -C "$tmp/extract"
fi

rm -rf "$out"
mkdir -p "$out"
cp "$tmp/extract/$binary" "$out/$exe"
chmod +x "$out/$exe" 2>/dev/null || true
cp "$root/licenses/FFmpeg-GPLv3.txt" "$out/LICENSE.txt"
cp "$root/licenses/FFmpeg-SOURCE.txt" "$out/SOURCE.txt"
echo "$version" >"$stamp"
echo "ffmpeg $version for $target in $out"
