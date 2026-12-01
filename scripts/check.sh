#!/usr/bin/env bash
# Runs the fast suite. Quiet when green; on failure prints the step's last lines.
#   scripts/check.sh all      every step (release / explicit commit gate)
#   scripts/check.sh changed  scoped to paths touched since HEAD (local iteration)
#   scripts/check.sh staged   scoped to staged paths (git pre-commit)
set -uo pipefail

# `dss-core` is its own dev-dependency with the `testing` feature, so Cargo holds two variants of it. Incremental
# artifacts have been observed linking the wrong variant (fields present in source reported missing). The gate is
# not the place to save seconds: build it without incremental so every step sees the same source.
export CARGO_INCREMENTAL=0

cd "$(dirname "$0")/.."
mode="${1:-all}"
quick=false
[[ "$mode" == "changed" || "$mode" == "staged" ]] && quick=true

changed="$(mktemp)"
log="$(mktemp)"
trap 'rm -f "$changed" "$log"' EXIT

if [[ "$mode" == "staged" ]]; then
  {
    git diff --cached --name-only --diff-filter=ACMR -- .
    git diff --cached --name-only --diff-filter=ACMR
  } | sort -u >"$changed"
elif [[ "$mode" == "changed" ]]; then
  {
    git diff --name-only HEAD -- .
    git ls-files --others --exclude-standard -- .
  } | sort -u >"$changed"
fi

rust=false
web=false
if $quick; then
  grep -qE '\.rs$|Cargo\.(toml|lock)$|clippy\.toml$|deny\.toml$|rustfmt\.toml$|(^|/)\.cargo/' "$changed" && rust=true
  grep -qE '(^|/)web/' "$changed" && web=true
  if ! $rust && ! $web; then
    echo "✓ nothing to check"
    exit 0
  fi
else
  rust=true
  web=true
fi

failed=0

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
  if ! CARGO_INCREMENTAL=0 cargo run -q -p darksoulseek --bin export-bindings -- "$fresh"; then
    status=1
  elif ! diff -u web/src/shared/ipc/bindings.ts "$fresh"; then
    echo "Stale bindings: run \`just bindings\`."
    status=1
  fi
  rm -f "$fresh"
  return "$status"
}

# Map touched paths to workspace packages (quick modes only). Prints one crate name per line.
affected_rust_packages() {
  if grep -qE '^Cargo\.(toml|lock)$|rust-toolchain\.toml$' "$changed"; then
    printf '%s\n' domain dss-core dss-api dss-daemon dss-runtime dss-testkit darksoulseek
    return
  fi
  grep -qE '(^|/)crates/domain/' "$changed" && echo domain
  grep -qE '(^|/)crates/core/' "$changed" && echo dss-core
  grep -qE '(^|/)crates/api/' "$changed" && echo dss-api
  grep -qE '(^|/)crates/daemon/' "$changed" && echo dss-daemon
  grep -qE '(^|/)crates/runtime/' "$changed" && echo dss-runtime
  grep -qE '(^|/)crates/testkit/' "$changed" && echo dss-testkit
  grep -qE '(^|/)src-tauri/' "$changed" && echo darksoulseek
}

if $rust; then
  if ! $quick && [[ -d target ]]; then
    target_kb="$(du -sk target 2>/dev/null | awk '{print $1}')"
    if [[ "${target_kb:-0}" -gt $((15 * 1024 * 1024)) ]]; then
      target_gb=$((target_kb / 1024 / 1024))
      echo "⚠ target/ is ${target_gb}G (budget 15G). Run \`just clean\` — next check rebuilds."
    fi
  fi

  step "rustfmt" cargo fmt --all --check

  if $quick; then
    pkg_args=()
    while IFS= read -r pkg; do
      [[ -n "$pkg" ]] || continue
      pkg_args+=(-p "$pkg")
    done < <(affected_rust_packages | sort -u)
    if ((${#pkg_args[@]} == 0)); then
      step "cargo check" cargo check --workspace
    else
      step "clippy (touched)" cargo clippy --all-targets --all-features --message-format short --quiet \
        "${pkg_args[@]}" -- -D warnings
      step "nextest (touched)" cargo nextest run --no-tests=pass --status-level fail \
        --final-status-level fail --failure-output final --hide-progress-bar "${pkg_args[@]}"
      if grep -qE '(^|/)src-tauri/' "$changed"; then
        step "clippy (app build)" cargo clippy -p darksoulseek --all-targets \
          --message-format short --quiet -- -D warnings
      fi
    fi
    if grep -qE '(^|/)crates/domain/Cargo\.toml$' "$changed"; then
      step "domain has no I/O deps" scripts/check-domain-deps.sh
    fi
    if grep -qE '(^|/)src-tauri/|(^|/)crates/api/|(^|/)web/src/shared/ipc/' "$changed"; then
      step "ipc bindings fresh" bindings_fresh
      step "command routes match" scripts/check-route-parity.sh
    fi
  else
    step "clippy" cargo clippy --workspace --all-targets --all-features --message-format short --quiet -- -D warnings
    step "clippy (app build)" cargo clippy -p darksoulseek --all-targets --message-format short --quiet -- -D warnings
    step "nextest" cargo nextest run --workspace --no-tests=pass --status-level fail --final-status-level fail --failure-output final --hide-progress-bar
    step "domain has no I/O deps" scripts/check-domain-deps.sh
    step "cargo-deny" cargo deny --log-level error check bans licenses sources
    step "cargo-machete" cargo machete
    step "ipc bindings fresh" bindings_fresh
    step "command routes match" scripts/check-route-parity.sh
  fi
fi

if $web; then
  step "vue-tsc" web_run typecheck
  step "web lint" web_run lint
  if $quick; then
    step "vitest (changed)" web_run test -- --changed
  else
    step "vitest" web_run test
  fi
fi

if ! $quick; then
  step "file sizes" scripts/check-file-sizes.sh
fi

exit "$failed"