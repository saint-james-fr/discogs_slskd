#!/usr/bin/env bash
# Builds both payloads and copies the zips to Google Drive. Installs nothing.
#
# `build:all` used to be `dist:mac:archive` plus a ditto into /Applications, which conflated "make a release"
# with "put it on this Mac". Those are separate jobs now: this makes the artifacts, `yarn install:mac` installs.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

bash scripts/dist-all-archive.sh
