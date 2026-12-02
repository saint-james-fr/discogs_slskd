#!/usr/bin/env bash
# Usage: check.sh all | changed
set -uo pipefail

cd "$(dirname "$0")/.."
mode="${1:-all}"
quick=false
[[ "$mode" == "changed" ]] && quick=true

changed="$(mktemp)"
log="$(mktemp)"
trap 'rm -f "$changed" "$log"' EXIT

if [[ "$mode" == "changed" ]]; then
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
fi

rust=false
web=false
if $quick; then
  grep -qE '\.rs$|Cargo\.(toml|lock)$|clippy\.toml$|deny\.toml$|rustfmt\.toml$|(^|/)\.cargo/' "$changed" && rust=true
  grep -qE '(^|/)web/' "$changed" && web=true
else
  rust=true
  web=true
fi

case "${DSS_CHECK_SIDE:-all}" in
rust) web=false ;;
web) rust=false ;;
all) ;;
*)
  echo "DSS_CHECK_SIDE must be all, rust, or web" >&2
  exit 2
  ;;
esac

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
  if ! cargo run -q -p darksoulseek --bin export-bindings -- "$fresh"; then
    status=1
  elif ! diff -u web/src/shared/ipc/bindings.ts "$fresh"; then
    echo "Stale bindings: run \`just bindings\`."
    status=1
  fi
  rm -f "$fresh"
  return "$status"
}

# Direct map: touched paths → owning crate (quick mode only).
affected_rust_packages_direct() {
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

# Dependents that must compile when an upstream crate changes (quick: check only, not full test matrix).
rust_package_closure() {
  while IFS= read -r pkg; do
    [[ -n "$pkg" ]] || continue
    printf '%s\n' "$pkg"
    case "$pkg" in
    domain) printf '%s\n' dss-core dss-api dss-testkit ;;
    dss-core) printf '%s\n' dss-api dss-runtime dss-testkit ;;
    dss-runtime) printf '%s\n' dss-api ;;
    dss-api) printf '%s\n' dss-daemon darksoulseek ;;
    dss-testkit) printf '%s\n' dss-core ;;
    esac
  done
}

affected_rust_packages() {
  affected_rust_packages_direct | rust_package_closure | sort -u
}

collect_pkg_args() {
  local stream="$1"
  pkg_args=()
  while IFS= read -r pkg; do
    [[ -n "$pkg" ]] || continue
    pkg_args+=(-p "$pkg")
  done <"$stream"
}

ipc_surface_touched() {
  grep -qE '(^|/)src-tauri/|(^|/)crates/api/|(^|/)web/src/shared/ipc/' "$changed"
}

if $quick && ! $rust && ! $web; then
  if grep -qE '^VERSION$|^\.versio' "$changed"; then
    step "version sync" scripts/check-version-sync.sh
    exit "$failed"
  fi
  echo "✓ nothing to check (docs/scripts only — run \`just check\` before push if behavior changed)"
  exit 0
fi

if $rust; then
  if ! $quick && [[ -d target ]]; then
    target_kb="$(du -sk target 2>/dev/null | awk '{print $1}')"
    if [[ "${target_kb:-0}" -gt $((15 * 1024 * 1024)) ]]; then
      target_gb=$((target_kb / 1024 / 1024))
      echo "⚠ target/ is ${target_gb}G (budget 15G). Run \`just clean\` — next check rebuilds."
    fi
  fi

  if $quick; then
    pkg_args=()
    collect_pkg_args <(affected_rust_packages_direct | sort -u)
    if ((${#pkg_args[@]} > 0)); then
      step "rustfmt (touched)" cargo fmt "${pkg_args[@]}" -- --check
    else
      step "rustfmt" cargo fmt --all --check
    fi

    # ponytail: clippy + nextest compile on CI; skip a separate check pass for wall time.
    if [[ "${GITHUB_ACTIONS:-}" != "true" ]]; then
      pkg_args=()
      collect_pkg_args <(affected_rust_packages | sort -u)
      if ((${#pkg_args[@]} == 0)); then
        step "cargo check" cargo check --workspace
      else
        step "cargo check (deps)" cargo check "${pkg_args[@]}"
      fi
    fi

    pkg_args=()
    collect_pkg_args <(affected_rust_packages_direct | sort -u)
    if ((${#pkg_args[@]} > 0)); then
      step "clippy (touched)" cargo clippy --all-targets --all-features --message-format short --quiet \
        "${pkg_args[@]}" -- -D warnings
    fi

    if [[ "${DSS_CHECK_SKIP_NEXTEST:-}" != "1" ]]; then
      pkg_args=()
      collect_pkg_args <(affected_rust_packages_direct | sort -u)
      if ((${#pkg_args[@]} > 0)); then
        step "nextest (touched)" cargo nextest run --no-tests=pass --status-level fail \
          --final-status-level fail --failure-output final --hide-progress-bar "${pkg_args[@]}"
      fi
    elif $quick && [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
      echo "✓ nextest (skipped on PR CI — full suite on push to develop)"
    fi

    if grep -qE '(^|/)src-tauri/' "$changed"; then
      step "clippy (app build)" cargo clippy -p darksoulseek --all-targets \
        --message-format short --quiet -- -D warnings
    fi
    if grep -qE '(^|/)crates/domain/Cargo\.toml$' "$changed"; then
      step "domain has no I/O deps" scripts/check-domain-deps.sh
    fi
    if ipc_surface_touched; then
      step "ipc bindings fresh" bindings_fresh
      step "command routes match" scripts/check-route-parity.sh
    fi
  else
    step "rustfmt" cargo fmt --all --check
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
  step "version sync" scripts/check-version-sync.sh
  step "file sizes" scripts/check-file-sizes.sh
fi

exit "$failed"