#!/usr/bin/env bash
# PR gate: which sides need toolchain + compile (mirrors scripts/check.sh path rules).
# Push develop: always full rust + web. Writes shell assignments on stdout (eval in Actions).
set -euo pipefail
cd "$(dirname "$0")/.."

rust=false
web=false
ipc=false

if [[ "${GITHUB_EVENT_NAME:-}" == "push" ]]; then
  rust=true
  web=true
  ipc=true
  printf 'rust=%s\nweb=%s\nipc=%s\n' true true true
  exit 0
fi

changed="$(mktemp)"
trap 'rm -f "$changed"' EXIT

if [[ "${GITHUB_EVENT_NAME:-}" == "pull_request" && -n "${GITHUB_BASE_REF:-}" ]]; then
  git fetch --no-tags origin "${GITHUB_BASE_REF}"
  {
    git diff --name-only "origin/${GITHUB_BASE_REF}"...HEAD -- .
    git ls-files --others --exclude-standard -- .
  } | sort -u >"$changed"
else
  {
    git diff --name-only HEAD -- .
    git ls-files --others --exclude-standard -- .
  } | sort -u >"$changed"
fi

grep -qE '\.rs$|Cargo\.(toml|lock)$|clippy\.toml$|deny\.toml$|rustfmt\.toml$|(^|/)\.cargo/' "$changed" && rust=true
grep -qE '(^|/)web/' "$changed" && web=true
grep -qE '(^|/)src-tauri/|(^|/)crates/api/|(^|/)web/src/shared/ipc/' "$changed" && ipc=true

printf 'rust=%s\nweb=%s\nipc=%s\n' "$rust" "$web" "$ipc"