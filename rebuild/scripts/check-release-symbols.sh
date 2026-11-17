#!/usr/bin/env bash
# Release builds must not embed scratch-only peer control.
set -euo pipefail
cd "$(dirname "$0")/.."

cargo build -q -p darksoulseek --release
binary=target/release/darksoulseek
if [[ ! -f "$binary" ]]; then
  echo "missing release binary: $binary"
  exit 1
fi
if strings "$binary" | grep -Fq 'scratch peer control'; then
  echo "release binary contains scratch peer control help text"
  exit 1
fi