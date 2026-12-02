set shell := ["bash", "-euo", "pipefail", "-c"]

check:
    scripts/check.sh all

check-changed:
    scripts/check.sh changed

fix:
    cargo fmt --all
    cargo clippy --workspace --all-targets --fix --allow-dirty --allow-staged --quiet -- -D warnings || true
    cd web && yarn -s fix

clean:
    cargo clean

test filter="":
    cargo nextest run --workspace --no-tests=pass --status-level fail --failure-output final {{ filter }}
    cd web && yarn -s vitest run --passWithNoTests {{ filter }}

dev-desktop *args:
    scripts/dev.sh desktop {{ args }}

dev-web *args:
    scripts/dev.sh web {{ args }}

dev-reset mode="all":
    scripts/dev.sh reset {{ mode }}

scratch onboarding="auto":
    DSS_SCRATCH_ONBOARDING={{ onboarding }} web/node_modules/.bin/tauri dev --features scratch

bindings:
    cargo run -q -p darksoulseek --bin export-bindings -- web/src/shared/ipc/bindings.ts

sync-version:
    scripts/sync-version.sh

test-contract:
    deploy/test-contract.sh

smoke-image:
    deploy/smoke-image.sh

verify-release: check
    scripts/check-corpus.sh
    cargo test -q -p dss-core --release --test claim_query claiming_stays_fast
    cargo test -q -p dss-core --release --test library_list listing_stays_fast
    cargo test -q -p dss-core --release --test transfer_bench transfer_observations_keep_up_with_polling
    cargo test -q -p dss-core --release --test auto_bench
    DSS_ALLOW_NETWORK_TESTS=1 deploy/test-contract.sh
    scripts/check-release-symbols.sh
    cargo deny check advisories