#!/usr/bin/env bash
# Proves the staged ffmpeg can do the four jobs the app asks of it, on the host that will ship it:
# version, thumbnail resize, container remux, and attached-cover embedding. Run by the release workflow on
# macOS arm64/x64 and Windows x64; the Windows step is the one the old yupload bundling missed.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
ffmpeg="${1:-}"
if [[ -z "$ffmpeg" ]]; then
  if [[ -x "$root/dist/ffmpeg/ffmpeg" ]]; then
    ffmpeg="$root/dist/ffmpeg/ffmpeg"
  elif [[ -x "$root/dist/ffmpeg/ffmpeg.exe" ]]; then
    ffmpeg="$root/dist/ffmpeg/ffmpeg.exe"
  else
    echo "no staged ffmpeg; run scripts/stage-ffmpeg.sh" >&2
    exit 1
  fi
fi

"$ffmpeg" -version | head -1

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# A real audio file, a JPEG cover and a PNG cover: the PNG path exercises the mjpeg encoder.
"$ffmpeg" -v error -y -f lavfi -i "sine=frequency=440:duration=1" -c:a flac "$tmp/track.flac"
"$ffmpeg" -v error -y -f lavfi -i "color=c=red:s=320x320:d=1" -frames:v 1 "$tmp/cover.jpg"
"$ffmpeg" -v error -y -f lavfi -i "color=c=blue:s=320x320:d=1" -frames:v 1 "$tmp/cover.png"

# Gallery thumbnail: the exact scale + image2pipe + mjpeg path in core::library::artwork.
"$ffmpeg" -v error -y -i "$tmp/cover.png" -an -vf "scale=64:64:force_original_aspect_ratio=decrease" \
  -frames:v 1 -f image2pipe -vcodec mjpeg "$tmp/thumb.jpg"
[[ -s "$tmp/thumb.jpg" ]] || { echo "thumbnail is empty" >&2; exit 1; }

# Container repair: the -c copy remux in core::library::tags_writer.
"$ffmpeg" -v error -y -i "$tmp/track.flac" -map 0 -c copy "$tmp/remuxed.flac"

# Cover embedding: the attached-picture stream in core::library::cover.
"$ffmpeg" -v error -y -i "$tmp/track.flac" -i "$tmp/cover.jpg" \
  -map 0:a -map 1:v -c:a copy -c:v copy -disposition:v attached_pic "$tmp/with-cover.flac"
"$ffmpeg" -v error -y -i "$tmp/with-cover.flac" -map 0:v -c copy -f null -

echo "bundled ffmpeg OK on $(uname -s) $(uname -m)"
