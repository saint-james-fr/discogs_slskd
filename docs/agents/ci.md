# CI and the issue workflow

PRs run **Check** (parallel **gate** legs + **slskd contract**). Issues: [triage-labels](triage-labels.md), [issue-tracker](issue-tracker.md).

## Check workflow (`/.github/workflows/check.yml`)

| Job | Runs | Local mirror |
|-----|------|----------------|
| **gate (rust)** | `scripts/check-ci.sh rust` | PR: `just check-changed` (Rust half); push **develop**: `just check` Rust + `scripts/check-corpus.sh` + advisories |
| **gate (web)** | `scripts/check-ci.sh web` | PR: `just check-changed` (web half); push **develop**: `just check` web half |
| **slskd contract** | `DSS_ALLOW_NETWORK_TESTS=1 just test-contract` | same |

**PRs** use `scripts/check.sh changed` with diff vs the PR base (`origin/$GITHUB_BASE_REF...HEAD`). **Corpus**, **workspace nextest**, and **machete** run only on **push to `develop`**; PR rust gate is fmt + clippy (+ IPC bindings when needed). Agents still run **`just check-changed`** locally (includes nextest).

Contract pulls Docker on every PR (parallel job). Nightly duplicate: `contract.yml` schedule.

## PR wall-clock (typical)

| Diff | `gate (rust)` | `gate (web)` | `slskd contract` | Wall |
|------|---------------|--------------|------------------|------|
| Web only | ~15s (skips toolchain) | ~1–2 min | ~1.5 min | **~2 min** |
| Docs / scripts only | ~15s | ~15s | ~1.5 min | **~2 min** |
| `dss-core` / API / IPC | ~5–12 min (clippy + bindings; **no nextest** on PR) | parallel | ~1.5 min | **~6–12 min** |

Same pattern as **corpus**: PR proves compile + lint + contract; **push to `develop`** runs workspace nextest + corpus (~35 min rust leg). Online precedent: [Zed selective `rdeps()`](https://github.com/zed-industries/zed/blob/main/.github/workflows/run_tests.yml), [nextest archive + partition](https://nexte.st/docs/ci-features/partitioning/) if we need faster full-suite wall-clock later.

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
| Workspace **nextest** | Push to **develop** (`gate (rust)` job) |
| Full workspace `just check` | Push to **develop** |
| Release perf benches | `just verify-release` |
| `smoke-image` | deploy / manual |
| macOS Tauri bundle | release day |

Setup: `scripts/ci-setup.sh`, `rust-toolchain.toml`, `.nvmrc`, `web/yarn.lock`. `cargo-machete` 0.9.1 is cached in Actions.