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

# Worktrees: one branch per concurrent agent, each with its own target/ (docs/agents/concurrent-sessions.md).
worktree *args:
    scripts/worktree.sh {{ args }}

dev-desktop *args:
    scripts/dev.sh desktop {{ args }}

dev-web *args:
    scripts/dev.sh web {{ args }}

dev-reset mode="all":
    scripts/dev.sh reset {{ mode }}

bindings:
    cargo run -q -p darksoulseek --bin export-bindings -- web/src/shared/ipc/bindings.ts

# Stage the pinned slskd where tauri.conf.json bundles it (host target by default; pass a Rust triple for CI).
sidecar target="":
    scripts/stage-sidecar.sh {{ target }}

# Stage the pinned ffmpeg where tauri.conf.json bundles it (host target by default; pass a Rust triple for CI).
ffmpeg target="":
    scripts/stage-ffmpeg.sh {{ target }}

sync-version:
    scripts/sync-version.sh

test-contract:
    deploy/test-contract.sh

smoke-image:
    deploy/smoke-image.sh

# Server deployment — build on this machine (linux/amd64), stream the image, compose up.
# Target from DSS_HOST in .deploy.env; see deploy/README.md.
deploy-server *args:
    deploy/server-deploy.sh {{ args }}

deploy-server-seed:
    deploy/server-seed.sh

deploy-server-host:
    deploy/server-host.sh

deploy-server-backup:
    deploy/server-backup.sh

verify-release: check
    scripts/check-corpus.sh
    cargo test -q -p dss-core --release --features testing --test claim_query claiming_stays_fast
    cargo test -q -p dss-core --release --features testing --test library_list listing_stays_fast
    cargo test -q -p dss-core --release --features testing --test transfer_bench transfer_observations_keep_up_with_polling
    cargo test -q -p dss-core --release --features testing --test auto_bench
    DSS_ALLOW_NETWORK_TESTS=1 deploy/test-contract.sh
    scripts/check-release-symbols.sh
    cargo deny check advisories