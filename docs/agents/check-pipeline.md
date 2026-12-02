# Check pipeline (agents)

One entrypoint: **`just`**. Read failures from the **step summary** (`✓` / `✗`); each red step prints its **last 40 lines**.

## Verification ladder

| When | Run | Done when |
|------|-----|-----------|
| Every edit loop | `just check-changed` | All steps green (Cursor **stop** hook runs this too, up to 2 follow-ups) |
| One test / area | `just test <filter>` | Fastest while chasing one failure |
| Rust journey / bug in state machine | `cargo nextest run -p dss-core --no-tests=fail --success-output immediate <name>` | Scenario green; read timeline output |
| Before push, release, or “ship it” | `just check` | Full gate (deny, machete, all tests, sizes, version sync) — matches **develop** push CI |
| Release artifact | `just verify-release` | Per `release-verification` rule |

**Do not** run `just check` on every turn unless the user asks — it is minutes warm. **`just fix`** then **`just check-changed`** is the usual lint loop.

## What `check-changed` scopes

Inputs: **uncommitted** paths (`git diff HEAD` + untracked).

| Area | Steps |
|------|--------|
| Rust | **rustfmt/clippy/nextest** on **touched crates only**; **`cargo check`** on touched **+ dependents** (compile fallout, not their tests) |
| Web under `web/` | **`vue-tsc`** (types), **`yarn lint`** (ESLint `--max-warnings 0`, Stylelint on `src`, Prettier `--check`, Knip), **`vitest --changed`** |
| IPC surface | If `domain`, `core`, `api`, `src-tauri`, or `web/src/shared/ipc` changed: **bindings fresh** + **route parity** |
| `VERSION` only | version sync script |

If the diff is docs/scripts only: prints a hint — **not** a pass on behavior; run `just check` before push if anything user-facing moved.

## Stale Rust artifacts (multi-agent / one `target/`)

Several agents on **one checkout** share **`target/`**. If compile errors claim a field or variant that **exists in source**, the artifact is stale:

```bash
cargo clean -p domain -p dss-core -p dss-testkit
```

Then `just check-changed` again. Do **not** share `target/` across different checkouts. See [concurrent-sessions.md](concurrent-sessions.md).

## Hooks

| Hook | Effect |
|------|--------|
| `afterFileEdit` → `format.sh` | rustfmt / prettier on the edited file |
| `beforeShellExecution` → `guard.sh` | Blocks live app data, port 3847, force-push |
| `stop` → `check-changed.sh` | Red `just check-changed` → follow-up message to fix before finishing |

No git pre-commit hook in repo — humans and agents opt in via `just check` / `check-changed`.

## Aspirational vs shipped

See [harness-status.md](harness-status.md) for brainstorm items not built yet (e.g. `debug-bridge` for Tauri in a browser).