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

# export-bindings / clippy build the Tauri crate; bundle resources must exist (macOS sidecar in tauri.conf).
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$root/dist/slskd-darwin-arm64"
if [[ ! -x "$root/dist/slskd-darwin-arm64/slskd" ]]; then
  printf '#!/bin/sh\nexit 0\n' >"$root/dist/slskd-darwin-arm64/slskd"
  chmod +x "$root/dist/slskd-darwin-arm64/slskd"
fi