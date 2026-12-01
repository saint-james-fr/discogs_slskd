#!/usr/bin/env bash
# crates/domain stays pure: its direct dependencies must be in this list.
set -euo pipefail
cd "$(dirname "$0")/.."

# unicode-normalization: accent folding for name matching, pure computation.
allowed="serde thiserror unicode-normalization"

deps="$(cargo tree -p domain -e normal --depth 1 --prefix none --quiet | tail -n +2 | awk '{print $1}' | sort -u)"
bad=""
for dep in $deps; do
  [[ " $allowed " == *" $dep "* ]] || bad="$bad $dep"
done

if [[ -n "$bad" ]]; then
  echo "crates/domain depends on:$bad"
  echo "Only [$allowed] are allowed: the domain does no I/O."
  exit 1
fi
