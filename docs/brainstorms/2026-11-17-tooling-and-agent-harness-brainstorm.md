---
date: 2026-11-17
topic: rust-tauri-rebuild-tooling
status: brainstorm
related:
  - 2026-11-17-architecture-brainstorm.md
  - 2026-11-17-testing-brainstorm.md
---

# Lint suite and agent harness for the rebuild

Two goals:

1. **Linting that enforces the architecture**, not just style. The rules the architecture relies on (no real time outside the clock, no database connection outside the store, no `unwrap` in production, exhaustive matches on inputs and job payloads) are checked by tools, so they don't depend on someone remembering them.
2. **An agent harness**: an agent (Cursor or another) can make a change, know whether it's right, and debug it **without the user and without touching the live app**. Fast feedback, one entrypoint, readable failures, guardrails on dangerous commands.

The Rust side follows the `rust-skills` guidelines (the `lint-*`, `err-*`, `async-*`, `type-*`, `test-*` and `proj-*` rule families). Where a rule can be a lint, it is a lint; the rest goes into scoped agent rules.

---

## Part A — Today, for reference

- No ESLint, no Prettier, no Stylelint. Quality gate = `tsc` + `vue-tsc` + `yarn test:critical` (15 tests) through `.githooks/pre-commit`.
- Agent guidance = `AGENTS.md` + four `.cursor/rules` (live updates, scratch instance, pre-commit, release) + one skill (macOS native UI).
- `yarn scratch` (isolated app with a fake slskd and a control endpoint on :3312) is the best agent tool in the repo today: it lets an agent stage peer failures without touching real data. It carries over.
- No Cursor hooks. Nothing stops an agent from finishing with red tests, or from running a command against the live data directory.

---

## Part B — Rust lint suite

### B1. Toolchain and formatting

- `rust-toolchain.toml` pins a stable version with `rustfmt` and `clippy` components, so every machine and every agent lints with the same clippy (lints change between versions).
- `rustfmt.toml`: stable options only (`edition = "2024"`, `use_field_init_shorthand = true`, `use_try_shorthand = true`). No nightly-only formatting; `cargo fmt --check` runs in `just check` (`lint-rustfmt-check`).

### B2. Workspace lints (`lint-workspace-lints`)

Configured once in the root `Cargo.toml`; every crate has `[lints] workspace = true`. No per-crate drift.

```toml
[workspace.lints.rust]
unsafe_code = "forbid"                  # no FFI in this app; Tauri's own unsafe stays in Tauri
unreachable_pub = "warn"                # pub(crate) by default (proj-pub-crate-internal)
missing_debug_implementations = "warn"
let_underscore_drop = "warn"
unused_qualifications = "warn"

[workspace.lints.clippy]
# Groups (lint-deny-correctness, lint-warn-*)
correctness = { level = "deny", priority = -1 }
suspicious  = { level = "deny", priority = -1 }
style       = { level = "warn", priority = -1 }
complexity  = { level = "warn", priority = -1 }
perf        = { level = "warn", priority = -1 }
pedantic    = { level = "warn", priority = -1 }   # lint-pedantic-selective: baseline on, noisy ones off below

# Pedantic lints turned off (noise for an app, not a published library)
missing_errors_doc = "allow"
missing_panics_doc = "allow"
module_name_repetitions = "allow"
must_use_candidate = "allow"
too_many_lines = "allow"            # file size is guarded by the 1,000-line check instead
similar_names = "allow"

# Restriction lints picked one by one: these encode architecture rules
unwrap_used = "deny"                # err-no-unwrap-prod
expect_used = "warn"                # err-expect-bugs-only: allowed with a reason via #[expect]
panic = "deny"                      # anti-panic-expected
todo = "deny"
unimplemented = "deny"
dbg_macro = "deny"
print_stdout = "deny"               # tracing only
print_stderr = "deny"
wildcard_enum_match_arm = "deny"    # matches on Input / JobPayload / Notice must be exhaustive (same intent as today's never-check rule)
allow_attributes = "deny"           # use #[expect(lint, reason = "...")] so stale suppressions fail
allow_attributes_without_reason = "deny"
await_holding_lock = "deny"         # async-no-lock-await (already in suspicious; explicit for clarity)
large_futures = "warn"
string_to_string = "warn"
rc_buffer = "warn"
```

- **`#[expect]` instead of `#[allow]`**: a suppression must give a reason, and it fails the build when it's no longer needed. Suppressions stay rare and honest.
- **Warnings are errors in the gate**: `cargo clippy --workspace --all-targets -- -D warnings`. Locally, warnings stay warnings while editing.

### B3. `clippy.toml`: architecture rules as `disallowed-*`

`disallowed-methods` and `disallowed-types` turn the testing and architecture principles into compile-time checks. The one module allowed to use each item says so with `#[expect(clippy::disallowed_methods, reason = "...")]`, so the exception is visible and greppable.

| Disallowed | Allowed only in | Why |
|------------|-----------------|-----|
| `std::time::SystemTime::now`, `std::time::Instant::now`, `chrono::Utc::now`, `chrono::Local::now`, `tokio::time::Instant::now` | `core::clock::SystemClock` | Time goes through the `Clock` port; tests use the fake clock (testing principle 4). |
| `std::thread::sleep`, `tokio::time::sleep` | job runner idle wait, slskd adapter backoff | No hidden waits in logic or tests. |
| `rusqlite::Connection::open*` | `core::store` | Only the store opens connections (writer thread + read pool); capability modules write SQL against connections it hands out, so nothing can write outside the writer thread. |
| `reqwest::Client::new`, `reqwest::Client::builder` | `core::slskd::http`, `core::discogs::http` | Network goes through the two adapters only. |
| `std::fs::*` writes, `fs_err` writes | `core::library`, `core::store` (database file), `src-tauri` (config) | File moves, tagging and filing stay in one place. |
| `std::process::Command::new` | `core::engine` (slskd sidecar), `core::library::ffmpeg` | Child processes only where expected. |
| `std::env::var` | `src-tauri` startup config | One reader of the environment (today's `config.ts` rule). |
| `serde_json::Value` (`disallowed-types`) | slskd and Discogs adapters, for tolerant parsing of unknown fields | `type-no-stringly` / `anti-stringly-typed`: typed DTOs everywhere else, including the job payload column (serialized from a typed enum). |

`clippy.toml` also sets `allow-unwrap-in-tests`, `allow-expect-in-tests`, `allow-panic-in-tests`, `allow-dbg-in-tests` and `allow-print-in-tests`, so test code stays readable.

### B4. Dependency and boundary checks

- **`crates/domain` has no I/O dependencies.** Its `Cargo.toml` lists only `serde` and `thiserror`. A `just check` step compares `cargo tree -p domain -e normal` against that allowlist; adding `tokio` or `rusqlite` to the domain fails the build.
- **`cargo-deny`**: `bans` (no duplicate major versions of big crates, no `openssl`, `rustls` only), `licenses` (allowlist), `sources` (crates.io only). Offline parts run in `just check`; `advisories` needs the network and runs nightly and in `just verify-release`.
- **`cargo-machete`**: unused dependencies, in `just check` (fast).
- **Newtype IDs** (`type-newtype-ids`): `ReleaseId`, `TrackId`, `JobId`, `PeerName` are distinct types, so mixing them up is a compile error. Enforced by review and the domain types, not a lint.

### B5. Docs lints

- This is an application, not a published library, so `missing_docs` stays off: repo convention is comments only for constraints the code can't show.
- `rustdoc::broken_intra_doc_links = "deny"` so the doc comments that do exist stay correct; `cargo doc` with `-D warnings` runs nightly.

---

## Part C — Frontend lint suite

| Tool | Config | Encodes |
|------|--------|---------|
| `vue-tsc` (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) | `tsconfig.json` | Type safety, generated bindings honored |
| ESLint flat config: `typescript-eslint` `strictTypeChecked`, `eslint-plugin-vue` `flat/recommended` | `eslint.config.ts` | Below |
| Prettier | `.prettierrc` | Formatting only, no style debates in review |
| Stylelint + `stylelint-declaration-strict-value` | `stylelint.config.mjs` | No raw colors, spacing, font sizes or radii outside the tokens file (design-system guard) |
| `knip` | `knip.json` | Unused files, exports and dependencies in `web/` |

ESLint rules that encode today's AGENTS.md conventions:

- `no-restricted-syntax` on `TSEnumDeclaration` (no `enum`, use `as const` maps).
- `@typescript-eslint/consistent-type-definitions: ["error", "type"]` (no `interface` for plain shapes).
- `@typescript-eslint/switch-exhaustiveness-check` (exhaustive switches on unions, same as the `never` rule).
- `import/no-restricted-paths` (or `eslint-plugin-boundaries`): `features/a` can't import `features/b`; only `shared/ipc` may import `@tauri-apps/api`; nothing imports generated bindings except `shared/ipc`.
- `vue/no-mutating-props`, `vue/require-explicit-emits`, `vue/define-macros-order`, `vue/block-lang` (`ts` only), `vue/no-unused-refs`.
- `no-restricted-globals` / `no-restricted-properties` on `setInterval`, `window.setInterval`: no polling for data the backend notifies (today's rule, now a lint).

---

## Part D — Repo-wide checks

- **File size guardrail** (decided in the architecture doc): fail over 1,000 lines, warn over 600, for `.rs`, `.ts` and `.vue`. Generated bindings and migration SQL are exempt by path.
- **No `sleep` in tests**: covered for Rust by `disallowed-methods`; for TS, an ESLint override on `**/*.test.ts` bans `setTimeout` promises and real timers.
- **Generated code is fresh**: regenerate the `tauri-specta` bindings and fail if `git diff` shows a change.
- **Secrets**: `gitleaks` on staged files in the pre-commit hook (the app handles a Discogs token and the slskd key).

---

## Part E — Agent harness

The harness is everything an agent needs to work alone: one command set, fast and quiet feedback, a safe sandbox, readable traces, and guardrails.

### E1. One entrypoint: `just`

Stable recipe names, quiet when green, short and specific when red. Agents and humans use the same commands.

| Recipe | Does | Notes |
|--------|------|-------|
| `just check` | fmt check, clippy `-D warnings`, `cargo nextest run`, boundary checks, `cargo deny` (offline), `cargo machete`, `vue-tsc`, ESLint, Stylelint, `vitest run`, bindings fresh, size guardrail | The commit gate (testing doc: whole fast suite, under ~30 s warm). |
| `just check-changed` | Same checks scoped to crates and web folders touched since `HEAD` | What the `stop` hook runs; a few seconds. |
| `just fix` | `cargo fmt`, `cargo clippy --fix --allow-dirty`, `eslint --fix`, `prettier --write`, `stylelint --fix` | Agents run it before re-checking. |
| `just test <filter>` | `cargo nextest run <filter>` + `vitest run <filter>` | Failure output only (`--status-level fail --failure-output final`). |
| `just scenario <name>` | Runs one `World` scenario and prints the release timeline (history entries, notices, jobs claimed) | The main debugging tool, see E4. |
| `just scratch` | Isolated app instance with fakes, see E3 | Replaces `yarn scratch`. |
| `just bindings` | Regenerate TS bindings | |
| `just verify-release` | `check` + contract + legacy fixtures + packaged smoke | Release gate (same spirit as today's rule). |

Output rules: clippy with `--message-format short`; one summary line per step (`✓ clippy`, `✗ nextest: 2 failed`); exit code non-zero on any failure. An agent reads the summary, not 2,000 lines of logs.

### E2. Agent instructions: `AGENTS.md` + scoped rules

- **`AGENTS.md`** rewritten for the rebuild, short:
  - commands (the `just` table);
  - the invariants: `handle` is the only writer of release state; `decide` is pure; follow-up work is the decision's jobs, enqueued in the same transaction; the writer thread is the only writer; no SQL in tests outside store tests; no real I/O defaults; no wall-clock time;
  - where things go: a new rule means `decide` plus a table test; a new slskd call means the adapter plus a contract test; a new screen means a `features/<name>` folder; a new setting means the typed settings table;
  - the "do not" list carried over (no secrets to the frontend, bind 127.0.0.1 only, never touch live data).
- **Scoped rules** (`.cursor/rules/*.mdc` with globs), so an agent gets the right guidance for the file it edits:

| Rule | Globs | Content |
|------|-------|---------|
| `rust-domain` | `crates/domain/**` | Pure functions only; inputs and job payloads are enums with exhaustive matches; states are enums with data per variant, never flags plus options; builders validate invariants; every new input or job kind gets a table test; pointers to `rust-skills` `type-*`, `err-*`. |
| `rust-core` | `crates/core/**` | `handle` flow; one transaction per decision; jobs idempotent; ports only for out-of-process systems; `async-*` rules (no lock across await, `spawn_blocking` for SQLite, `CancellationToken` for shutdown). |
| `tauri-commands` | `src-tauri/**` | Commands are thin: parse, call core, map errors; no logic; `specta` types only. |
| `testing` | `**/tests/**`, `**/*.test.ts` | `World` harness, arrange through behavior, no sleep, assert on views and notices. |
| `vue-features` | `web/src/**` | Feature folders, Vue Query for server state, Pinia for UI state only, `shared/ipc` only, no polling. |
| `design-tokens` | `web/src/**/*.{vue,css}` | Tokens and primitives only; how to add a token. |

- **Carried over and adapted:** `no-live-app-testing` (now about `just scratch` and the live app data dir), `release-verification` (now `just verify-release`). **Deleted:** `live-updates-events` (the rule is structural now) and `pre-commit-checks` (replaced by `just check` and the hook).
- **Skills:** keep `macos-native-ui-design`; add a small `darksoulseek-scenarios` skill describing how to write and debug a `World` scenario (the most common agent task).

### E3. A safe sandbox: `just scratch`

Same promise as today's `yarn scratch`: nothing it does can reach the real app, data or slskd.

- Launches the real app binary with a `--scratch` profile: separate data dir (`data/scratch/`), fake slskd and fake Discogs from the test support crate, seeded collection.
- **Peer control** like today's :3312: a debug-only control surface to make peers go offline, stall, queue, reject, send truncated files. Shared with the `World` fake, so a scenario and the scratch app speak the same peer vocabulary.
- **Debug HTTP bridge (debug builds only, 127.0.0.1):** the browser tool can't drive a Tauri window, so scratch builds also expose the same commands and notices over a local HTTP/WebSocket bridge. The Vue app can then run in a normal browser against a real scratch core, and agents can use the browser tool and `curl`. Compiled out of release builds (cargo feature `debug-bridge`), so the shipped app keeps IPC only and binds nothing.

### E4. Readable failures and traces

- **Scenario failure output** prints the release timeline: inputs received, decisions taken (jobs, peer signals, history), jobs claimed, notices sent. An agent sees *why* the state is wrong, not just that an assertion failed.
- `just scenario <name>` prints the same timeline for a passing scenario, for exploration.
- **Structured logs** (`tracing`, JSON in scratch): spans carry `release_id`, `job_id`, `peer`. `just logs --release 42` filters them.
- `insta` snapshots for user-facing text give reviewable diffs.

### E5. Cursor hooks (`.cursor/hooks.json`)

| Event | Hook | Behavior |
|-------|------|----------|
| `afterFileEdit` | `format.sh` | `rustfmt` the edited `.rs` file, `prettier` the edited `.ts`/`.vue`/`.css` file. Fast, deterministic, fails open. |
| `stop` | `check-changed.sh` | Runs `just check-changed`. If red, returns a `followup_message` with the failure summary so the agent fixes it before finishing (`loop_limit: 3`). |
| `beforeShellExecution` | `guard.sh` (`failClosed: true`) | Denies commands that touch the live app: its data dir (`~/Library/Application Support/darksoulseek`), today's `data/app.db`, the user's slskd, `git commit --no-verify`, `git push --force`. Asks before `git push`. |

The git pre-commit hook runs `just check` for humans and agents alike; the Cursor `stop` hook gives earlier, scoped feedback.

### E6. Review loop

- Before a milestone is called done: `just check` green, then a strict review subagent (the thermo-nuclear rubric) on the milestone diff, findings fixed or recorded.
- The size guardrail and lint config keep the review focused on design, not style.

---

## Part F — How the `rust-skills` rules are enforced

| Rule family | Enforced by |
|-------------|-------------|
| `err-no-unwrap-prod`, `anti-unwrap-abuse`, `anti-panic-expected`, `err-expect-bugs-only` | Clippy `unwrap_used`, `panic` (deny), `expect_used` (warn + `#[expect]` with reason) |
| `err-thiserror-lib`, `err-custom-type`, `err-from-impl` | `rust-core` / `rust-domain` rules + review; `anyhow` only in `src-tauri` startup |
| `async-no-lock-await`, `anti-lock-across-await` | Clippy `await_holding_lock` (deny) |
| `async-spawn-blocking`, `async-cancellation-token`, `async-bounded-channel` | `rust-core` rule + review |
| `type-newtype-ids`, `type-enum-states`, `type-no-stringly` | Domain types, `disallowed-types` on `serde_json::Value` outside adapters |
| `lint-*` | This document (B1–B5) |
| `test-proptest-properties`, `test-integration-dir`, `test-descriptive-names` | Testing doc layers 1–3 + `testing` rule |
| `test-mockall-mocking` | **Deliberately not followed**: fakes are small hand-written structs implementing ports (testing doc), clearer than generated mocks for scripted peers. |
| `proj-workspace-deps`, `proj-pub-crate-internal`, `proj-lib-main-split` | Workspace `[workspace.dependencies]`, `unreachable_pub`, thin `src-tauri/main.rs` |
| `opt-*` release profile | `[profile.release]` with `lto = "fat"`, `codegen-units = 1`, `strip = true`; **not** `panic = "abort"` (a panicking job must be caught and recorded, not kill the app) |

## Decisions (2026-11-17)

- Rust: workspace lints as in B2, `disallowed-*` architecture checks as in B3, `cargo-deny` + `cargo-machete`, `#[expect]` with reasons instead of `#[allow]`.
- Frontend: `vue-tsc` strict, ESLint (`typescript-eslint` strict type-checked + `eslint-plugin-vue`), Prettier, Stylelint token guard, `knip`.
- Agent harness: `just` as the single entrypoint, rewritten `AGENTS.md` + scoped rules, `just scratch` with a debug-only HTTP bridge, Cursor hooks for format, stop-on-red and live-data guard.
