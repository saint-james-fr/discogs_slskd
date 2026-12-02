#!/usr/bin/env bash
# Real-data / fixture ratchet (CI and local `just verify-release`). Minutes, not seconds.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo nextest run -p dss-core \
  --test corpus_matcher \
  --test corpus_download \
  --test corpus_lookup \
  --test corpus_transfers \
  --test corpus_needs_you \
  --test corpus_disk \
  --test corpus_auto \
  --test corpus_filing \
  --test corpus_engine \
  --test corpus_settings \
  --test corpus_coverage \
  --no-tests=pass --status-level fail --final-status-level fail \
  --failure-output final --hide-progress-bar