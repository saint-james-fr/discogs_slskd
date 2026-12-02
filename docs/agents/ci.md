# CI and the issue workflow

PRs run **Check** (two jobs). Issues: [triage-labels](triage-labels.md), [issue-tracker](issue-tracker.md).

## Check workflow (`/.github/workflows/check.yml`)

| Job | Runs | Local mirror |
|-----|------|----------------|
| **gate** | `scripts/check-ci.sh` | `just check` + `scripts/check-corpus.sh` + `cargo deny check advisories` |
| **slskd contract** | `DSS_ALLOW_NETWORK_TESTS=1 just test-contract` | same |

**gate** = full `just check` (fmt, clippy, nextest workspace, web, bindings, deny offline, …) **plus** corpus/fixture ratchet **plus** dependency advisories.

Contract pulls Docker on every PR (parallel job). Nightly duplicate: `contract.yml` schedule.

## Agent habits

- Iterate: `just check-changed`
- Before push: match CI → `bash scripts/check-ci.sh` (or gate steps individually)
- `gh pr checks` must show **gate** + **slskd contract** green

## Branch protection

Private repo on a **free personal** account cannot use protected branches until **GitHub Pro**, **public** visibility, or an **org** plan — see [branch-protection.md](branch-protection.md). Until then, rely on PR discipline and green **gate** + **slskd contract**.

## Not on every PR

| What | When |
|------|------|
| Release perf benches | `just verify-release` |
| `smoke-image` | deploy / manual |
| macOS Tauri bundle | release day |

Setup: `scripts/ci-setup.sh`, `rust-toolchain.toml`, `.nvmrc`, `web/yarn.lock`.