#!/usr/bin/env bash
# Builds both payloads, copies the zips to Google Drive, then installs the mac build into /Applications.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

bash scripts/dist-all-archive.sh
bash scripts/install-mac.sh
