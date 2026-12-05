#!/usr/bin/env bash
# Stages the pinned FFmpeg executable at dist/ffmpeg/ffmpeg[.exe], the path tauri.conf.json bundles.
#
# The target may be a Rust triple (`aarch64-apple-darwin`, `x86_64-pc-windows-msvc`) or an FFmpeg target name
# (`darwin-arm64`, `win32-x64`). With no argument it uses the host triple, which is what `just dev-desktop` needs.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
given="${1:-$(rustc -vV | sed -n 's/^host: //p')}"

case "$given" in
  aarch64-apple-darwin | darwin-arm64) target="darwin-arm64" exe="ffmpeg" ;;
  x86_64-apple-darwin | darwin-x64) target="darwin-x64" exe="ffmpeg" ;;
  x86_64-pc-windows-msvc | win32-x64) target="win32-x64" exe="ffmpeg.exe" ;;
  *) echo "unknown target $given (aarch64-apple-darwin, x86_64-apple-darwin, x86_64-pc-windows-msvc)" >&2; exit 2 ;;
esac

"$root/scripts/fetch-ffmpeg.sh" "$target"

rm -rf "$root/dist/ffmpeg"
mkdir -p "$root/dist/ffmpeg"
cp -R "$root/dist/ffmpeg-$target/." "$root/dist/ffmpeg/"
rm -f "$root/dist/ffmpeg/.version"
chmod +x "$root/dist/ffmpeg/$exe" 2>/dev/null || true
# Apple silicon refuses unsigned downloaded arm64 binaries; ad-hoc signing also keeps Intel happy inside the app.
if [[ "$(uname -s)" == "Darwin" ]]; then
  codesign --force --sign - "$root/dist/ffmpeg/$exe" >/dev/null 2>&1 || true
fi
echo "staged $target ffmpeg at dist/ffmpeg/$exe"
