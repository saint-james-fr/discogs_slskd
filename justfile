set shell := ["bash", "-euo", "pipefail", "-c"]

check:
    scripts/check.sh all

check-changed:
    scripts/check.sh changed

check-staged:
    scripts/check.sh staged

fix:
    cargo fmt --all
    cargo clippy --workspace --all-targets --fix --allow-dirty --allow-staged --quiet -- -D warnings || true
    cd web && yarn -s fix

clean:
    cargo clean

test filter="":
    cargo nextest run --workspace --no-tests=pass --status-level fail --failure-output final {{ filter }}
    cd web && yarn -s vitest run --passWithNoTests {{ filter }}

scenario name:
    cargo nextest run -p dss-core --no-tests=fail --success-output immediate {{ name }}

corpus:
    cargo nextest run -p dss-core --test corpus_matcher --test corpus_download --test corpus_lookup --test corpus_transfers --test corpus_needs_you --test corpus_disk --test corpus_auto --test corpus_filing --test corpus_engine --test corpus_settings --test corpus_coverage

dev-desktop *args:
    scripts/dev.sh desktop {{ args }}

dev-web *args:
    scripts/dev.sh web {{ args }}

dev-health-demo:
    scripts/dev-library-health-demo.sh

dev-reset mode="all":
    scripts/dev.sh reset {{ mode }}

scratch onboarding="auto":
    DSS_SCRATCH_ONBOARDING={{ onboarding }} web/node_modules/.bin/tauri dev --features scratch

bindings:
    cargo run -q -p darksoulseek --bin export-bindings -- web/src/shared/ipc/bindings.ts

bench:
    cargo test -q -p dss-core --release --test claim_query claiming_stays_fast
    cargo test -q -p dss-core --release --test library_list listing_stays_fast
    cargo test -q -p dss-core --release --test transfer_bench transfer_observations_keep_up_with_polling
    cargo test -q -p dss-core --release --test auto_bench

test-contract:
    scripts/test-contract.sh

smoke-image:
    scripts/smoke-image.sh

verify-release: check bench
    scripts/test-contract.sh
    scripts/check-release-symbols.sh
    cargo deny check advisories