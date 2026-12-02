#!/usr/bin/env bash
# GitHub Actions gate: everything short of Docker contract and release-only benches (see check.yml jobs).
set -euo pipefail
cd "$(dirname "$0")/.."
just check
scripts/check-corpus.sh
cargo deny --log-level error check advisories