#!/usr/bin/env bash
# GitHub Actions gate (see check.yml). PRs: check-changed per side; push develop: full check + corpus.
set -euo pipefail
cd "$(dirname "$0")/.."

side="${1:-}"
if [[ -z "$side" ]]; then
  echo "usage: check-ci.sh rust|web" >&2
  exit 2
fi

if [[ "${GITHUB_EVENT_NAME:-}" == "push" ]]; then
  export DSS_CHECK_SIDE="$side"
  scripts/check.sh all
  if [[ "$side" == "rust" ]]; then
    scripts/check-corpus.sh
    cargo deny --log-level error check advisories
  fi
else
  export DSS_CHECK_SIDE="$side"
  # PR gate: compile + clippy + contract; full nextest only on push develop (see docs/agents/ci.md).
  export DSS_CHECK_SKIP_NEXTEST=1
  scripts/check.sh changed
  if [[ "$side" == "rust" ]]; then
    eval "$(bash scripts/ci-paths.sh)"
    if [[ "$rust" == "true" ]]; then
      cargo deny --log-level error check advisories
    fi
  fi
fi