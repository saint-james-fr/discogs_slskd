# CI and the issue workflow

PRs run **Check** (parallel **gate** legs + **slskd contract**). Issues: [triage-labels](triage-labels.md), [issue-tracker](issue-tracker.md).

## Check workflow (`/.github/workflows/check.yml`)

| Job | Runs | Local mirror |
|-----|------|----------------|
| **gate (rust)** | `scripts/check-ci.sh rust` | PR: `just check-changed` (Rust half); push **develop**: `just check` Rust + `scripts/check-corpus.sh` + advisories |
| **gate (web)** | `scripts/check-ci.sh web` | PR: `just check-changed` (web half); push **develop**: `just check` web half |
| **slskd contract** | `DSS_ALLOW_NETWORK_TESTS=1 just test-contract` | same |

**PRs** use `scripts/check.sh changed` with diff vs the PR base (`origin/$GITHUB_BASE_REF...HEAD`). **Corpus** and the full workspace **nextest/clippy** matrix run only on **push to `develop`**, not on every PR.

Contract pulls Docker on every PR (parallel job). Nightly duplicate: `contract.yml` schedule.

## PR wall-clock (typical)

| Diff | `gate (rust)` | `gate (web)` | `slskd contract` | Wall |
|------|---------------|--------------|------------------|------|
| Web only | ~15s (skips toolchain) | ~1–2 min | ~1.5 min | **~2 min** |
| Docs / scripts only | ~15s | ~15s | ~1.5 min | **~2 min** |
| `dss-core` / API / IPC | cold cache ~15–25 min; warm ~8–12 min | parallel | ~1.5 min | **max(rust, web)** |

PR **#15** split rust/web and scoped `check-changed`; this branch trims PR setup (no `cargo-machete`, skip toolchain when no `.rs`, optional Tauri apt, skip redundant `cargo check` on Actions, `mold` linker). **Push to `develop`** still runs the full gate + corpus (~35 min rust leg).

## Agent habits

- Iterate: `just check-changed`
- Before push to **develop**: `just check` + `scripts/check-corpus.sh` (matches post-merge gate)
- `gh pr checks` must show **gate (rust)**, **gate (web)**, and **slskd contract** green

## Branch protection

Private repo on a **free personal** account cannot use protected branches until **GitHub Pro**, **public** visibility, or an **org** plan — see [branch-protection.md](branch-protection.md). When available, require **both** `gate (rust)` and `gate (web)` plus **slskd contract**.

## Branch protection

Private repo on a **free personal** account cannot use protected branches until **GitHub Pro**, **public** visibility, or an **org** plan — see [branch-protection.md](branch-protection.md). Until then, rely on PR discipline and green **gate** + **slskd contract**.

## Not on every PR

| What | When |
|------|------|
| Corpus ratchet | Push to **develop** (`gate (rust)` job) |
| Full workspace `just check` | Push to **develop** |
| Release perf benches | `just verify-release` |
| `smoke-image` | deploy / manual |
| macOS Tauri bundle | release day |

Setup: `scripts/ci-setup.sh`, `rust-toolchain.toml`, `.nvmrc`, `web/yarn.lock`. `cargo-machete` 0.9.1 is cached in Actions.