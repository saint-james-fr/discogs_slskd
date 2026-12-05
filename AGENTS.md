# AGENTS.md

darksoulseek — Rust + Tauri + Vue. Legacy Electron/Node code was removed from `main` (branch **`electronjs`**).

Domain language: [`GLOSSARY.md`](GLOSSARY.md).

Design: `docs/design-system.md`. Active plans in `docs/plans/`; brainstorms in `docs/brainstorms/`.

## Commands

```bash
just check-changed   # iterate — also runs on Cursor stop hook when you have uncommitted changes
just check           # full gate before push or release
just fix            # cargo fmt, clippy --fix, eslint --fix, prettier, stylelint --fix
just clean          # drop target/ (safe; next check rebuilds). Use if target/ grows past ~15G
just test <filter>  # fastest: one test or a group (Rust + web), while iterating
just bindings       # regenerate web/src/shared/ipc/bindings.ts (check fails when stale)
just dev-web     [flags]  # browser UI (5180) + daemon (6767) + Docker slskd — default store is `.dev/web` (seeded once, not live)
just dev-desktop [flags]  # same flags; Tauri window instead of Vite (real adapters + bundled sidecar)
just dev-reset   [mode]   # delete `.dev/` (or only `desktop` / `web`); next dev-* run recreates from the production store once

# dev-web / dev-desktop flags (store × library). There is no flag that points dev at the production store or the
# real library; downloads and filed files always land in `.dev` or a temp folder.
#   (none)              `.dev/<mode>/` store, dev library paths — persistent sandbox, not Application Support
#   --scratch-db        temp dir, gone on exit (agents)
#   --scratch-library   temp music folders (pair with --scratch-db for agents)
#   --fresh-db          empty migrated store (onboarding)
#
# Dev never signs slskd in with the live Soulseek account. Put DSS_DEV_SOULSEEK_USER / DSS_DEV_SOULSEEK_PASS in a
# gitignored .dev.env for a dev account; without one, slskd starts disconnected. Seeded dev stores are stripped of the
# live credentials, and naming the live account is refused.
just test-contract  # the slskd Docker contract suite (needs DSS_ALLOW_NETWORK_TESTS=1)
just smoke-image    # build the container image and prove login, SSE and restart survival on it
just verify-release # check + corpus + release benches + contract + release-symbols + advisories
just sync-version   # propagate root VERSION into Cargo, Tauri, web/package.json
just sidecar <triple> # stage pinned slskd (binary + wwwroot) at dist/sidecar for the Tauri bundle (host target if omitted)
just ffmpeg <triple> # stage pinned ffmpeg at dist/ffmpeg for the Tauri bundle (host target if omitted)

# managed server deployment (deploy/README.md; target from DSS_HOST in .deploy.env):
just deploy-server [flags]  # build linux/amd64 here, stream the image, compose up
just deploy-server-seed     # one-time desktop-store migration into the target's data dir
just deploy-server-host     # one-time nginx + mDNS + Tailscale Service exposure
just deploy-server-backup   # one-time backup units (needs /etc/soulseekd-backup/env first)
```

App semver: edit **`VERSION`** at repo root, then **`just sync-version`**. Plan: `docs/plans/2026-12-02-versioning-and-release-plan.md`.

One-offs, deliberately not recipes (they are this machine's, or a release day's):

```bash
web/node_modules/.bin/tauri build --bundles app        # the macOS bundle (after `just sidecar`)
node scripts/verify-packaged-boot.ts target/release/bundle/macos/darksoulseek.app
DSS_SCRATCH_ONBOARDING=auto web/node_modules/.bin/tauri dev --features scratch  # rare: desktop + fake peers :5279
cargo nextest run -p dss-core --test engine_sidecar --run-ignored ignored-only   # the real sidecar, 10x
cargo run -q -p dss-core --example job_watch -- "$HOME/Library/Application Support/com.darksoulseek.rebuild/app.db"
scripts/check-release-symbols.sh                       # also run by verify-release
scripts/check-corpus.sh                              # fixture ratchet (also CI + verify-release)
cargo nextest run -p dss-core --no-tests=fail --success-output immediate <scenario>  # World timeline
cargo test -q -p dss-core --release --features testing --test claim_query claiming_stays_fast  # release benches
```

Node 26 (`nvm use 26`), yarn in `web/`. Rust is pinned by `rust-toolchain.toml`.

`target/debug` stays lean because `profile.dev` uses `debug = "line-tables-only"` (full DWARF +
`opt-level = 2` on deps once hit 80G). `just check` warns if `target/` grows past 15G.

Test-only APIs (`dss_core::testing`, `domain::ReleaseBuilder`) compile under `debug_assertions`, or under the
`testing` cargo feature for release-mode benches, so dev builds share one `dss-core` artifact and incremental
compilation stays safe. Shipped builds never enable that feature. Never share `target/` between checkouts or
concurrent sessions. If a compile error claims a field or an enum variant that plainly exists in source, the artifact
is stale: run `cargo clean -p domain -p dss-core -p dss-testkit` and rebuild, rather than `just clean`.

## Verification (agents)

**Check ladder:** [docs/agents/check-pipeline.md](docs/agents/check-pipeline.md) — `check-changed` while editing, `check` before push.

**Browser / UI:** [docs/agents/verify-ui.md](docs/agents/verify-ui.md) — `check-changed` includes **vue-tsc + full web lint**; browser = agent-owned **audit** or **scratch dev-web**, or user URL only when they say server is up.

**Several agents:** worktrees first — one branch and one `target/` per agent: [docs/agents/concurrent-sessions.md](docs/agents/concurrent-sessions.md).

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
  Those reach the store and queue through `dss_core::testing` and `domain`'s `ReleaseBuilder`, both behind
  `debug_assertions` or the `testing` feature (dev/test builds and release-mode benches only). Nothing else in
  `dss-core` is public for tests' sake.

## Where things go

| Change | Goes in |
|--------|---------|
| A new rule ("when X, do Y") | `decide` + a table test in `crates/domain` |
| A new kind of I/O | a `JobPayload` variant + its job in the owning `core` module |
| A new slskd or Discogs call | the adapter (`core::slskd`, `core::collection`) + a contract test |
| A new screen | `web/src/features/<name>/` |
| A user journey test | `crates/core/tests/scenarios/<journey>.rs` with `dss_testkit::World`; a new fake goes in `crates/testkit` |
| A bug report about real data | a curated offer under `crates/core/tests/fixtures/corpus/offers/`, or a new axis in `crates/core/tests/corpus_download.rs`; run `scripts/check-corpus.sh` |
| A new refusal reason or download state | one generated case that produces it, and its entry in the corpus manifest |
| A new setting | the typed `Settings` struct |
| A schema change | a new `crates/core/src/store/migrations/NNNN_*.sql` (never edit a shipped one), then accept the schema snapshot with `INSTA_UPDATE=always just test schema` and review `store/snapshots/` |
| A new enum column | a `text_column!` in `core::release::columns` + the matching `CHECK` list |

## Conventions

- Rust: `thiserror` where code matches on the error, `anyhow` only in `src-tauri` startup; `#[expect(lint, reason)]`,
  never `#[allow]`; newtype IDs; exhaustive matches (no wildcard arms on our enums).
- TypeScript: `type`, not `interface`; no `enum` (use `as const` maps); exhaustive switches; no polling.
- Comments only for constraints the code can't show.
- **Commits: conventional commits** (`feat`, `fix`, `chore`, `docs`, `refactor`, `test`, optional scope), one commit per
  finished unit. Use `just check-changed` while iterating; run `just check` before push or release.

## Do not

- Do not touch the live app: `~/Library/Application Support/darksoulseek`, `data/app.db` if you pointed dev at it, port 3847, the user's slskd.
- Do not send secrets (slskd API key, Discogs token, Soulseek password) to a client; they live in the OS keychain (release desktop) or `<data>/secrets.json` at 0600 (daemon and debug builds).
- The desktop binds nothing beyond 127.0.0.1. The **daemon** serves the browser build on loopback (`just dev-web`); see `deploy/README.md` for server posture. Non-loopback daemon bind is refused unless `--insecure` names the risk.
- Do not commit `.env`, `data/`, or CSV files.
- **Do not start a real slskd or talk to Soulseek unless the user has said it is allowed.** `just check` never does:
  the real-engine suite is `#[ignore]`d, and `just test-contract` refuses unless `DSS_ALLOW_NETWORK_TESTS=1` is set,
  because `verify-release` would otherwise start a Docker slskd as a side effect of a release gate. The user lifts and
  re-imposes this; when in doubt, do not.

## Agent skills

### Issue tracker

GitHub Issues on `saint-james-fr/discogs_slskd` via `gh`. See `docs/agents/issue-tracker.md`.

**`/ticketing`** — end-to-end bug loop (issue, triage, fix, test, PR, close): skill [`.cursor/skills/ticketing/`](.cursor/skills/ticketing/).

### Triage labels

Five canonical roles mapped to GitHub labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md`; ADRs in `docs/adr/` when present. See `docs/agents/domain.md`.

### Check pipeline, CI, and UI verify

**CI:** `docs/agents/ci.md` (PR = `check-changed` legs; push `develop` = full check + corpus; triage labels on issues). Local: `check-pipeline.md`, `concurrent-sessions.md`, `harness-status.md`.

When changing screens or verifying in the browser: `docs/agents/verify-ui.md` and skill `.cursor/skills/darksoulseek-verify-ui/`.
