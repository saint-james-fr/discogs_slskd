#!/usr/bin/env bash
# Apt packages and tooling assumptions for GitHub Actions (Linux). Local macOS dev: no-op.
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
  exit 0
fi

sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  build-essential \
  mold \
  ffmpeg \
  libgtk-3-dev \
  libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  libssl-dev \
  pkg-config

# export-bindings / clippy build the Tauri crate; bundle resources must exist (the staged sidecar and ffmpeg in tauri.conf).
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$root/dist/sidecar" "$root/dist/ffmpeg"
if [[ ! -x "$root/dist/sidecar/slskd" ]]; then
  printf '#!/bin/sh\nexit 0\n' >"$root/dist/sidecar/slskd"
  chmod +x "$root/dist/sidecar/slskd"
fi
if [[ ! -x "$root/dist/ffmpeg/ffmpeg" ]]; then
  printf '#!/bin/sh\nexit 0\n' >"$root/dist/ffmpeg/ffmpeg"
  chmod +x "$root/dist/ffmpeg/ffmpeg"
fi
