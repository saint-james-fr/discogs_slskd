set shell := ["bash", "-euo", "pipefail", "-c"]

# Full gate — before push, release, or when you want everything (deny, machete, all tests, sizes).
check:
    scripts/check.sh all

# Default while iterating: fmt + clippy + tests for touched crates / `vitest --changed` for web.
check-changed:
    scripts/check.sh changed

# What the git pre-commit hook runs (staged paths only).
check-staged:
    scripts/check.sh staged

# Optional: gitleaks + `check-staged` on every commit (off by default for fast local commits).
hooks-on:
    git config core.hooksPath .githooks

hooks-off:
    git config --local --unset-all core.hooksPath 2>/dev/null || true

# Format and apply the automatic lint fixes.
fix:
    cargo fmt --all
    cargo clippy --workspace --all-targets --fix --allow-dirty --allow-staged --quiet -- -D warnings || true
    cd web && yarn -s fix

# Drop target/ (safe; the next check rebuilds it). Use when target/ grows past ~15G.
clean:
    cargo clean

# One test or a group, Rust and web.
test filter="":
    cargo nextest run --workspace --no-tests=pass --status-level fail --failure-output final {{ filter }}
    cd web && yarn -s vitest run --passWithNoTests {{ filter }}

# One World scenario, with its release timeline.
scenario name:
    cargo nextest run -p dss-core --no-tests=fail --success-output immediate {{ name }}

# The real-data corpus: matcher ground truth, filed ratchet, generated journey matrices.
corpus:
    cargo nextest run -p dss-core --test corpus_matcher --test corpus_download --test corpus_lookup --test corpus_transfers --test corpus_needs_you --test corpus_disk --test corpus_auto --test corpus_filing --test corpus_engine --test corpus_settings --test corpus_coverage

# The desktop app, on its own store and folders (seeded from the live store once). Flags: scripts/dev.sh --help.
dev-desktop *args:
    scripts/dev.sh desktop {{ args }}

# The browser build on 5180 with reload (Vite HMR, slskd in Docker), on its own store and folders.
dev-web *args:
    scripts/dev.sh web {{ args }}

# Library Health try-out: fake FLACs + store under .dev/health-demo only (no live DB or library).
dev-health-demo:
    scripts/dev-library-health-demo.sh

# Wipe the dev sets (all, or one mode's); the live store is never touched, and the next run seeds again.
dev-reset mode="all":
    scripts/dev.sh reset {{ mode }}

# Isolated app: fakes, its own store, never the live data. `manual` leaves onboarding to you; port 5279 steers it.
scratch onboarding="auto":
    DSS_SCRATCH_ONBOARDING={{ onboarding }} web/node_modules/.bin/tauri dev --features scratch

# Regenerate the TypeScript bindings from src-tauri/src/ipc/ (`just check` fails when this is stale).
bindings:
    cargo run -q -p darksoulseek --bin export-bindings -- web/src/shared/ipc/bindings.ts

# The release-build budgets: claim query, library list, transfer poll, auto pass. Minutes, not seconds.
bench:
    cargo test -q -p dss-core --release --test claim_query claiming_stays_fast
    cargo test -q -p dss-core --release --test library_list listing_stays_fast
    cargo test -q -p dss-core --release --test transfer_bench transfer_observations_keep_up_with_polling
    cargo test -q -p dss-core --release --test auto_bench

# The slskd contract suite against the pinned slskd in Docker. The script refuses unless DSS_ALLOW_NETWORK_TESTS=1.
test-contract:
    scripts/test-contract.sh

# The container smoke: build the image and prove login, SSE and restart survival on it.
smoke-image:
    scripts/smoke-image.sh

# Everything a release needs: the gate, the budgets, the contract suite, the release-symbol check and advisories.
verify-release: check bench
    scripts/test-contract.sh
    scripts/check-release-symbols.sh
    cargo deny check advisories
