#!/usr/bin/env bash
# Runs the fast suite. Quiet when green; on failure prints the step's last lines.
#   scripts/check.sh all      every step (the commit gate)
#   scripts/check.sh changed  only the Rust or web steps touched since HEAD
set -uo pipefail

# `dss-core` is its own dev-dependency with the `testing` feature, so Cargo holds two variants of it. Incremental
# artifacts have been observed linking the wrong variant (fields present in source reported missing). The gate is
# not the place to save seconds: build it without incremental so every step sees the same source.
export CARGO_INCREMENTAL=0

cd "$(dirname "$0")/.."
mode="${1:-all}"

rust=true
web=true
if [[ "$mode" == "changed" ]]; then
  changed="$( (git diff --name-only HEAD -- .; git ls-files --others --exclude-standard -- .) | sort -u)"
  rust=false
  web=false
  grep -qE '\.rs$|Cargo\.(toml|lock)$|clippy\.toml$|deny\.toml$|rustfmt\.toml$' <<<"$changed" && rust=true
  grep -qE '(^|/)web/' <<<"$changed" && web=true
  if ! $rust && ! $web; then
    echo "✓ nothing to check"
    exit 0
  fi
fi

failed=0
log="$(mktemp)"
trap 'rm -f "$log"' EXIT

step() {
  local name="$1"
  shift
  if "$@" >"$log" 2>&1; then
    echo "✓ $name"
  else
    echo "✗ $name"
    tail -n 40 "$log" | sed 's/^/    /'
    failed=1
  fi
}

web_run() { (cd web && yarn -s "$@"); }

bindings_fresh() {
  local fresh status=0
  fresh="$(mktemp)"
  # `dss-core` is its own dev-dependency with the `testing` feature, so Cargo holds two variants of it. With
  # incremental compilation on, the bin can link a stale variant and report fields that exist in source as missing.
  # Codegen this one command without incremental so the freshness check is honest.
  if ! CARGO_INCREMENTAL=0 cargo run -q -p darksoulseek --bin export-bindings -- "$fresh"; then
    status=1
  elif ! diff -u web/src/shared/ipc/bindings.ts "$fresh"; then
    echo "Stale bindings: run \`just bindings\`."
    status=1
  fi
  rm -f "$fresh"
  return "$status"
}

if $rust; then
  # Soft guard: full DWARF + opt-level-2 deps once ballooned target/debug past 80G.
  if [[ -d target ]]; then
    target_kb="$(du -sk target 2>/dev/null | awk '{print $1}')"
    if [[ "${target_kb:-0}" -gt $((15 * 1024 * 1024)) ]]; then
      target_gb=$((target_kb / 1024 / 1024))
      echo "⚠ target/ is ${target_gb}G (budget 15G). Run \`just clean\` — next check rebuilds."
    fi
  fi
  step "rustfmt" cargo fmt --all --check
  step "clippy" cargo clippy --workspace --all-targets --all-features --message-format short --quiet -- -D warnings
  # --all-features turns scratch on, which compiles out the real adapters (keychain, HttpDiscogs wiring).
  step "clippy (app build)" cargo clippy -p darksoulseek --all-targets --message-format short --quiet -- -D warnings
  step "nextest" cargo nextest run --workspace --no-tests=pass --status-level fail --final-status-level fail --failure-output final --hide-progress-bar
  step "domain has no I/O deps" scripts/check-domain-deps.sh
  step "cargo-deny" cargo deny --log-level error check bans licenses sources
  step "cargo-machete" cargo machete
  step "ipc bindings fresh" bindings_fresh
  step "command routes match" scripts/check-route-parity.sh
fi

if $web; then
  step "vue-tsc" web_run typecheck
  step "web lint" web_run lint
  step "vitest" web_run test
fi

step "file sizes" scripts/check-file-sizes.sh

exit "$failed"
