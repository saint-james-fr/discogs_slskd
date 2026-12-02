#!/usr/bin/env bash
# Apt packages and tooling assumptions for GitHub Actions (Linux). Local macOS dev: no-op.
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
  exit 0
fi

sudo apt-get update -qq
sudo apt-get install -y -qq --no-install-recommends \
  build-essential \
  libgtk-3-dev \
  libwebkit2gtk-4.1-dev \
  libayatana-appindicator3-dev \
  librsvg2-dev \
  patchelf \
  libssl-dev \
  pkg-config