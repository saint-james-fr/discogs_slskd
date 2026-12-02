# CI and the issue workflow

GitHub Actions mirror local gates. Issues follow [Matt Pocock triage](triage-labels.md) + [`issue-tracker.md`](issue-tracker.md); CI gates **code**, not specs.

## Flow

```text
issue opened → needs-triage (automation)
     → triage → needs-info | ready-for-human | ready-for-agent | wontfix
ready-for-agent → agent brief on issue → branch → PR
PR → Check workflow (just check) must be green → merge
```

- **`ready-for-agent` on an issue** means: brief posted, agent implements, opens PR (or user merges agent work).
- **`ready-for-agent` on a PR** means: brief names what’s left on the diff; same **Check** job applies.
- **Specs live in issues**, not in CI. Acceptance criteria in the brief should include testable outcomes (`just test …`, `just check-changed` scope, or browser URL when UI).

## Workflows

| Workflow | When | What |
|----------|------|------|
| **Check** | every PR + push to `main` | `just check` on `ubuntu-24.04` |
| **Triage label** | issue opened | adds `needs-triage` |
| **Close needs-info** | daily | closes stale `needs-info` (14d) |
| **Contract** | weekly + manual | `DSS_ALLOW_NETWORK_TESTS=1 just test-contract` |

Release builds (`just verify-release`, Tauri bundle) stay **manual** until a macOS runner is worth it — contract is the networked slice of verify-release.

## Agent / maintainer habits

- Before claiming done: **`just check-changed`** locally; PR must pass **Check**.
- `gh pr checks` is source of truth (same names as workflow).
- Do not expect CI to run browser MCP; brief should ask for vitest/audit/dev-web scratch as needed.

## Setup reference

Linux deps: `scripts/ci-setup.sh`. Toolchain: `rust-toolchain.toml`, Node `.nvmrc`, `web/yarn.lock`.