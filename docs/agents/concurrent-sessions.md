# Concurrent agents (one checkout, no worktrees)

Multiple Cursor agents on the **same clone** is supported with constraints.

## Shared resources

| Resource | Risk | Mitigation |
|----------|------|------------|
| `target/` | Stale or mixed incremental artifacts; bogus “field missing” errors | `cargo clean -p domain -p dss-core -p dss-testkit`; never share `target/` across clones |
| `.dev/desktop`, `.dev/web` | One agent resets or seeds while another is running | **`dev-web --scratch-db`** per session; `just dev-reset` only when user asks |
| Dev ports `6767`, `5180`, `5030`, `5273` | Second server fails bind | `PORT=6768 VITE_PORT=5181 just dev-web --scratch-db --scratch-library`, or audit Vite on 5273 only |
| Git working tree | `check-changed` sees **all** uncommitted files, not per-agent | Commit or stash between agents when possible; expect wider test scope while trees are dirty |

## Safe defaults per agent

1. **`just dev-web --scratch-db --scratch-library`** for runtime checks.
2. **`just check-changed`** before stopping (enforced by stop hook when enabled).
3. **`just check`** once before push — any agent may have touched shared crates.

## What not to do

- Two agents running **`just dev-web`** on default ports without coordinating.
- **`just clean`** while another agent is mid-compile (wastes work; rarely corrupts, but expect failures).
- **A dev run writing the production store or library** — the `--real-db` / `--real-library` flags were removed;
  dev is always sandboxed. Do not add a way back in; the rule in `.cursor/rules/no-live-app-testing.mdc` still
  applies to every live-data operation.

Worktrees avoid `target/` and port fights; when the user forbids worktrees, the table above is the contract.