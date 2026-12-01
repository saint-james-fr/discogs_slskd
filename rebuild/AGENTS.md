# AGENTS.md — rebuild/

The Rust + Tauri + Vue rebuild of darksoulseek. Today's Node app lives in the repository root and has its own
`AGENTS.md`; nothing here imports from it, and nothing there imports from here.

Domain language: [`GLOSSARY.md`](GLOSSARY.md) (product terms for the rebuild app).

Design docs (read before a non-trivial change): `../docs/brainstorms/2026-11-17-architecture-brainstorm.md`,
`…-testing-brainstorm.md`, `…-tooling-and-agent-harness-brainstorm.md`, and the plan
`../docs/plans/2026-11-17-feat-rust-tauri-rebuild-plan.md`.

## Commands

```bash
just check          # the commit gate: fmt, clippy, nextest, boundaries, deny, machete, bindings, route parity, web, sizes
just check-changed  # same, limited to the Rust or web side you touched (the Cursor stop hook runs this)
just fix            # cargo fmt, clippy --fix, eslint --fix, prettier, stylelint --fix
just clean          # drop target/ (safe; next check rebuilds). Use if target/ grows past ~15G
just test <filter>  # one test or a group, Rust and web
just scenario <n>   # one World scenario with its release timeline
just corpus         # the real-data corpus: matcher ground truth, filed ratchet, generated journey matrices
just bindings       # regenerate web/src/shared/ipc/bindings.ts (check fails when stale)
just scratch        # isolated app with fakes and its own data dir (from M0-U7)
                    # peer control: curl 127.0.0.1:5279 (peers, engine state, held searches; debug only)
just dev-desktop [flags]  # the app, on a store and folders of its own: rebuild/.dev/desktop, seeded from the
                          # live store on first run
just dev-web     [flags]  # the browser build on 127.0.0.1:5180 with reload (Vite HMR, the daemon restarted on Rust
                          # changes), rebuild/.dev/web, slskd in Docker on 5030
just dev-reset   [mode]   # wipe rebuild/.dev (all, or one mode's); the next run seeds from the live store again
                          # both dev flows: --scratch-db / --scratch-library for a per-run temp set, --fresh-db for
                          # an empty store (real onboarding), --real-db / --real-library for the live ones, --assets
                          # to build the bundle the daemon serves, --dry-run to print the pair. An unstated axis
                          # follows the store, so --scratch-db alone is a copy of the live store with temp folders.
                          # A dev window badges its store and library, and turns orange on the live ones.
just bench          # the release-build budgets (claim, list, transfers, auto); minutes, not seconds
just test-contract  # the slskd Docker contract suite (needs DSS_ALLOW_NETWORK_TESTS=1)
just smoke-image    # build the container image and prove login, SSE and restart survival on it
just verify-release # check + bench + contract + release-symbols + advisories
```

One-offs, deliberately not recipes (they are this machine's, or a release day's):

```bash
scripts/fetch-slskd.sh darwin-arm64                    # the pinned sidecar into dist/
web/node_modules/.bin/tauri build --bundles app        # the macOS bundle (after fetch-slskd)
npx tsx scripts/verify-packaged-boot.ts target/release/bundle/macos/darksoulseek.app
cargo nextest run -p dss-core --test engine_sidecar --run-ignored ignored-only   # the real sidecar, 10x
cargo run -q -p dss-core --example job_watch -- "$HOME/Library/Application Support/com.darksoulseek.rebuild/app.db"
scripts/check-release-symbols.sh                       # also run by verify-release
```

Node 26 (`nvm use 26`), yarn in `web/`. Rust is pinned by `rust-toolchain.toml`.

`target/debug` stays lean because `profile.dev` uses `debug = "line-tables-only"` (full DWARF +
`opt-level = 2` on deps once hit 80G). `just check` warns if `target/` grows past 15G.

`rebuild/.cargo/config.toml` turns incremental off: `dss-core` is its own dev-dependency with the `testing` feature,
so Cargo holds two variants of it, and incremental has left the wrong one in `target/`. Never share `target/` between
checkouts or concurrent sessions for the same reason. If a compile error claims a field or an enum variant that
plainly exists in source (`variant not found in Input`), the artifact is stale: run `cargo clean -p domain -p
dss-core -p dss-testkit` and rebuild, rather than `just clean`.

## Invariants

- **`release::handle` is the only writer of release state.** It runs load → `decide` → save on the writer thread, in
  one transaction, and sends `Notice::ReleaseChanged` after commit. Nothing else writes tracks, sources or transfers.
- **`decide` is pure** (`crates/domain`): no I/O, no async, no clock. Time comes in through `Context.now`.
- **Follow-up work is `Decision.jobs`**, enqueued in the same transaction as the state change. No in-memory
  dispatch after commit.
- **States are enums with data per variant**, never flags plus optional fields. `CHECK` constraints mirror them.
- **No real I/O by default.** Real adapters are built only in `src-tauri`; tests and scratch use fakes.
- **No wall-clock time and no sleeps** outside `core::clock` and the job runner (clippy enforces it).
- **Tests arrange state through behavior** (`World`, builders), never with SQL, except store and legacy tests.
  Those reach the store and queue through `dss_core::testing` and `domain`'s `ReleaseBuilder`, both behind a
  `testing` feature that only dev-dependencies enable. Nothing else in `dss-core` is public for tests' sake.

## Where things go

| Change | Goes in |
|--------|---------|
| A new rule ("when X, do Y") | `decide` + a table test in `crates/domain` |
| A new kind of I/O | a `JobPayload` variant + its job in the owning `core` module |
| A new slskd or Discogs call | the adapter (`core::slskd`, `core::collection`) + a contract test |
| A new screen | `web/src/features/<name>/` |
| A user journey test | `crates/core/tests/scenarios/<journey>.rs` with `dss_testkit::World`; a new fake goes in `crates/testkit` |
| A bug report about real data | a curated offer under `crates/core/tests/fixtures/corpus/offers/`, or a new axis in `crates/core/tests/corpus_download.rs`; run `just corpus` |
| A new refusal reason or download state | one generated case that produces it, and its entry in the corpus manifest |
| A new setting | the typed `Settings` struct |
| A schema change | a new `crates/core/src/store/migrations/NNNN_*.sql` (never edit a shipped one), then accept the schema snapshot with `INSTA_UPDATE=always just test schema` and review `store/snapshots/` |
| A new enum column | a `text_column!` in `core::release::columns` + the matching `CHECK` list |

## Conventions

- Rust: `thiserror` where code matches on the error, `anyhow` only in `src-tauri` startup; `#[expect(lint, reason)]`,
  never `#[allow]`; newtype IDs; exhaustive matches (no wildcard arms on our enums).
- TypeScript: `type`, not `interface`; no `enum` (use `as const` maps); exhaustive switches; no polling.
- Comments only for constraints the code can't show.
- **Commits: conventional commits** (`feat`, `fix`, `chore`, `docs`, `refactor`, `test`, with scope `rebuild` or a
  module), one commit per finished unit or big step, after `just check` is green. The pre-commit hook runs it.

## Do not

- Do not touch the live app: `~/Library/Application Support/darksoulseek`, `../data/app.db`, port 3847, the user's slskd.
- Do not send secrets (slskd API key, Discogs token, Soulseek password) to a client; they live in the OS keychain (release desktop) or `<data>/secrets.json` at 0600 (daemon and debug builds).
- The desktop binds nothing beyond 127.0.0.1, and its debug HTTP bridge exists only in debug builds. The daemon is the deliberate exception: its bind is documented in `deploy/README.md`, and a non-loopback bind is refused unless `--insecure` names the risk.
- Do not commit `.env`, `data/`, or CSV files.
- **Do not start a real slskd or talk to Soulseek unless the user has said it is allowed.** `just check` never does:
  the real-engine suite is `#[ignore]`d, and `just test-contract` refuses unless `DSS_ALLOW_NETWORK_TESTS=1` is set,
  because `verify-release` would otherwise start a Docker slskd as a side effect of a release gate. The user lifts and
  re-imposes this; when in doubt, do not.
