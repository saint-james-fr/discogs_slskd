---

> **Dated record (2026-11-17).** The commands named below are the ones that existed then; they have since been
> trimmed to the recipes in `rebuild/AGENTS.md` (`just bench` covers the benches, one-off builds are shell commands).

title: "darksoulseek rebuild in Rust + Tauri + Vue - Plan"
type: feat
date: 2026-11-17
artifact_contract: ce-unified-plan/v1
execution: code
origin: "User request: rebuild darksoulseek in Rust/Tauri/Vue now that the flows and retries are understood; brainstorms first, then plans"
---

# darksoulseek rebuild in Rust + Tauri + Vue - Plan

## Goal Capsule

- **Objective:** Replace the Node/Fastify/Electron app with a Rust + Tauri 2 + Vue 3 app that does the same job (Discogs collection → Soulseek via slskd → tagged library) with the Step 1 product changes, on an architecture where state has one owner, follow-up work can't be lost, and the UI is notified by construction.
- **Means:** Three crates (`domain`, `core`, `src-tauri`) plus `web/`. A pure `decide` per Release aggregate, one `handle(release_id, input)` writer, a durable SQLite job queue, fakes only at out-of-process boundaries, typed IPC with generated bindings. Built milestone by milestone, each ending with green scenarios.
- **Authority:** The brainstorm docs decide behavior and architecture; this plan decides order and exit criteria. Where they disagree, the brainstorms win and this plan is corrected.
  - Product: [rebuild brainstorm](../brainstorms/2026-11-17-rust-tauri-rebuild-brainstorm.md) (Step 1 stories, P1–P11, S-items), [P5 tracks](../brainstorms/2026-11-17-p5-tracks-first-class-brainstorm.md), [P6 manual search](../brainstorms/2026-11-17-p6-manual-search-brainstorm.md), [P7 palette](../brainstorms/2026-11-17-p7-palette-search-brainstorm.md), [P8 missing tracks](../brainstorms/2026-11-17-p8-missing-tracks-brainstorm.md), [P9 duplicates](../brainstorms/2026-11-17-p9-duplicates-brainstorm.md), [P10 tags](../brainstorms/2026-11-17-p10-tags-renaming-brainstorm.md), [small items](../brainstorms/2026-11-17-small-items-brainstorm.md).
  - Architecture: [architecture brainstorm](../brainstorms/2026-11-17-architecture-brainstorm.md), [reference of today's app](../brainstorms/2026-11-17-rust-tauri-rebuild-architecture-reference.md).
  - Quality: [testing brainstorm](../brainstorms/2026-11-17-testing-brainstorm.md), [tooling and agent harness](../brainstorms/2026-11-17-tooling-and-agent-harness-brainstorm.md).
- **Decisions already taken (2026-11-17):** Tauri IPC only; detect old `app.db` and offer migration; hand-rolled SQLite job runtime; slskd bundled sidecar with optional external instance; hedging dropped; whole fast suite as commit gate; nightly slskd contract tests in Docker; no pixel parity, a formal design pass on tokens and primitives instead; today's suite left as is.
- **Stop conditions:**
  - Stop and re-plan if the M0 claim query can't express priorities + `serial_key` ordering + S11 windows in one statement with acceptable latency (under 5 ms on 50k jobs).
  - Stop if `handle` on the single writer thread can't keep up with transfer observations at 3 s polling for 200 concurrent transfers (M3 benchmark).
  - Stop if the Tauri sidecar can't own slskd's lifecycle reliably on macOS (M2 spike).
- **Execution profile:** M0 is strictly first. The design pass (D) comes next, before any UI work (decided 2026-11-17). M1 → M2 → M3 are ordered (each needs the previous pipeline stage). M4 and M5 can overlap after M3. M6 is last.
- **Who finishes and ships:** agents run the units with the harness from M0; the user reviews each milestone and decides when the rebuild replaces today's app.

---

## Product Contract

### Summary

Same app, same job, same look and feel, with the Step 1 changes:

- No CSV import (P1); Discogs sync at launch and after onboarding, with tracklists fetched at sync (P2, P5).
- Tracks are first-class: per-track intent (all wanted by default), per-track state, per-track retry; the release is the unit of search (P5).
- Missing tracks are hunted automatically with release and track searches and growing backoff (P8).
- One file per track, gate before queueing and at filing (P9).
- Discogs data overwrites tags; `Artist - Album/Title.ext` naming (P10).
- Free-text manual search creating "Other" releases (P6); ⌘K palette across releases and tracks (P7).
- Auto granularity: collection→search and search→transfer stages plus a global switch (P11); schedules (S11).
- Size/duration sanity check (S2), refusal handling for peers that want sharers (S4b), release timeline (S6), peer reputation shown as name color (S7), query memory (S8).
- No hedging.

### Acceptance (whole rebuild)

- Every Step 1 user story is covered by at least one passing scenario or Vue feature test (traceability table built in M0-U8, completed in M6).
- A user with today's `app.db` launches the new app, accepts migration, and finds their collection, library links, settings and secrets in place.
- `just verify-release` green: fast suite, slskd contract suite, legacy fixtures, packaged smoke.
- The user has used the rebuild for a week of normal hunting with no state needing manual repair.

---

## Planning Contract

### Key Technical Decisions

- **KTD1 — Location (decided 2026-11-17): a `rebuild/` subfolder of this repository.** Paths in this plan are relative to `rebuild/`. Consequences:
  - `rebuild/AGENTS.md` (nested) carries the rebuild's instructions; the root `AGENTS.md` gets one line pointing to it. Scoped rules use `rebuild/**` globs so legacy and rebuild guidance never mix.
  - The git pre-commit hook dispatches by staged paths: `just check` when anything under `rebuild/` is staged, today's `test:critical` + `typecheck` when anything outside it is staged, both when both are.
  - Cursor hooks (`.cursor/hooks.json`) filter by path the same way: the `stop` hook runs `just check-changed` only if `rebuild/` files changed.
  - `rebuild/` has its own `Cargo.toml` workspace and `web/package.json`; nothing imports across the two apps.
  - At cut-over (M6), today's app moves out (`legacy/` or deleted) and `rebuild/` becomes the root.
- **KTD2 — Workspace.** `crates/domain`, `crates/core`, `src-tauri`, `web/`, `crates/testkit` (fakes and `World`; a library crate so `just scratch` reuses the fakes, dev-dependency of `core`). Workspace dependencies and lints in the root `Cargo.toml`.
- **KTD3 — Store.** `rusqlite` (bundled SQLite with FTS5), WAL, one writer thread owning the write connection (runs `handle` and job claims, fed by a bounded channel), a small read pool through `spawn_blocking`. `core` maps rows to domain types in explicit per-column functions (the orphan rule rules out `ToSql`/`FromSql` on `domain` types); `CHECK` constraints mirror the enums. Migrations: a small versioned runner (numbered SQL files embedded with `include_str!`), no ORM.
- **KTD4 — Jobs.** One `jobs` table and one claim query (architecture B5): origin priority, `serial_key`, `run_after`, leases, S11. A decision's jobs are enqueued in the same transaction as the state change. Runner wakes on `Notify` or the earliest `run_after`, never polls. Stepped runner in tests, Tokio-driven runner in the app.
- **KTD4b — Lifecycle.** One `JoinSet` + root `CancellationToken`, ordered startup, graceful shutdown relying on leases, panics caught per job (architecture B13).
- **KTD5 — IPC.** Tauri commands + `tauri-specta` bindings; one generated `Notice` enum; a single frontend `notice → query keys` module.
- **KTD6 — Frontend.** Vue 3 `<script setup>`, Vue Router, TanStack Vue Query for server state, Pinia for UI state only, `web/src/{app,features,shared}`; tokens + primitives from the design pass.
- **KTD7 — Quality gates.** As in the tooling doc: workspace lints, `disallowed-*` architecture checks, `just check` under ~30 s, Cursor hooks, size guardrail.

### Milestones

| # | Milestone | Delivers | Exit criteria |
|---|-----------|----------|---------------|
| **M0** | Foundations and harness | Workspace, lints, `just`, hooks, `AGENTS.md`, domain skeleton, store + migrations, job queue, `World` harness, Tauri shell, test triage | `just check` green on an empty-but-wired app; claim-query and crash tests green; a trivial scenario runs through `World`; triage table complete |
| **D** | Design pass | Design-system doc (tokens, primitives, mapping from today's CSS), tokens file, first primitives | Doc approved by the user; Stylelint guard active; primitives covered by component tests |
| **M1** | Collection | Onboarding (Discogs token in keychain, folders), Discogs sync (collection, wantlist, tracklists, enrich), Release aggregate creation, rollup query, FTS5; app shell, library list, release page (tracklist, Discogs link) | Scenarios: onboarding → first sync; resync adds/updates; wantlist is a scope (P4); list and release page render real data in scratch |
| **M2** | Search | slskd adapter (HTTP, recorded payloads, contract suite), engine (sidecar + external), search jobs, ranking and scoring ported as golden tables, S2 size filter, S8 query memory, candidates on the release page | Scenarios: hunt → candidates ranked by acquisition rank; contradicted sizes hidden; query memory reused; engine down → jobs wait; contract suite green against real slskd |
| **M3** | Acquire and file | Transfer monitor (observations into `handle`), queueing wanted files only, failover (stall, queue limit, offline), S4b, S7 reputation, P9 duplicate gate, filing with tags and naming (P10), volume and disk guards, Hunt transfers page | Scenarios: full album filed; partial + failover; refusal from sharers-only peer; truncated file → failover + reputation hit; volume unmount → nothing failed → heal; duplicate gate on retry; observation benchmark under budget |
| **M4** | Missing tracks and automation | P8 track searches and backoff, P11 stages + global switch, `AutoPlanner`, S11 schedules, Needs you lanes, release rollup states | Scenarios: partial → track searches → completed from another release; below-floor only → Needs you while hunting continues; schedule window respected, user clicks bypass it; restart mid-hunt resumes |
| **M5** | Search UX, history, settings | Manual search (P6) and "Other" releases, ⌘K palette (P7), S6 timeline + compaction, full settings, Settings tools (find duplicates, retag and rename library), statistics, diagnostics bundle | Scenarios + Vue feature tests per story in the traceability table |
| **M6** | Migration, packaging, cut-over | Legacy `app.db` import (`core/legacy`) with fixtures, packaging for **macOS arm64 and Windows x64 together** (per-target slskd and ffmpeg sidecars, magic-number check as today), `just verify-release`, Drive archive step, packaged smoke on both targets, traceability complete, repository restructure (`rebuild/` becomes the root) | Acceptance list above, on both platforms |

### Sequencing and Gates

- Each milestone ends with: `just check` green, every row assigned to it in `rebuild/docs/traceability.md` covered, a strict review (thermo-nuclear rubric) on the milestone diff with findings fixed or recorded, and a short user demo in `just scratch`.
- New scenarios are written **before** the code that makes them pass, from the triage table (M0-U8) and the Step 1 stories.
- No milestone adds a repair or startup-fix module. If a state needs repairing, the fix is in `decide` or the job queue, plus an invariant in the property suite.

---

## Implementation Units — M0 (Foundations and harness)

Later milestones get their own unit breakdown when they start, using what M0 teaches.

### U1. Workspace, toolchain and lint suite

- Create the workspace: `crates/domain`, `crates/core`, `src-tauri` (Tauri 2 app), `web/` (Vite + Vue 3 + TS).
- `rust-toolchain.toml`, `rustfmt.toml`, root `Cargo.toml` with `[workspace.dependencies]` and `[workspace.lints]` exactly as tooling doc B2; `clippy.toml` with the `disallowed-*` table (B3) and the `allow-*-in-tests` options.
- `deny.toml` (`bans`, `licenses`, `sources`), `cargo-machete` config.
- `web/`: `tsconfig` strict, ESLint flat config, Prettier, Stylelint (token guard on, with an empty tokens file for now), `knip`.
- **Done when:** `cargo clippy --workspace --all-targets -- -D warnings` and `pnpm/yarn lint` pass on the skeleton; a deliberate `Instant::now()` in `domain` and an `enum` in `web/` both fail.

### U2. `just` recipes, hooks and agent instructions

- `justfile` with `check`, `check-changed`, `fix`, `test`, `scenario`, `scratch` (stub until U7), `bindings`, `verify-release` (stub); quiet output and one summary line per step.
- Size guardrail, domain dependency allowlist, bindings freshness, gitleaks: small scripts called by `just check`.
- Git `pre-commit` dispatching by staged paths (KTD1): `just check` for `rebuild/`, today's checks for the rest. `.cursor/hooks.json`: `afterFileEdit` format, `stop` → `just check-changed` with follow-up, `beforeShellExecution` live-data guard (`failClosed`). Scripts executable and tested by triggering each event once.
- `AGENTS.md` (rebuild version) and scoped rules `rust-domain`, `rust-core`, `tauri-commands`, `testing`, `vue-features`, `design-tokens`; adapt `no-live-app-testing` and `release-verification`.
- **Done when:** a red test makes the `stop` hook send a follow-up; a command touching `~/Library/Application Support/darksoulseek` is denied; `just check` runs in under 30 s warm.

### U3. Domain skeleton: the Release aggregate and `decide`

- Newtype IDs (`ReleaseId`, `TrackId`, `JobId`, `PeerName`), `Release` with tracks (`wanted` + `TrackOutcome` enum), sources, transfers (`TransferState` enum with data per variant); `Input`, `JobPayload`, `PeerSignal`, `History` enums and the `Decision` struct, with the first variants needed by M1 (`ReleaseSynced`, `SetTrackWanted`, `HuntRelease`).
- `Release::check_invariants()`, `ReleaseBuilder` that calls it.
- The enumeration test (every `Input` and `JobPayload` variant appears in a table test) and the `proptest` harness with the first invariants (P5 unticked never queued; state changes produce history).
- **Done when:** table tests and the property suite run in under 2 s; adding an `Input` variant without a test fails to compile.

### U4. Store: schema, migrations, rollup

- Migration runner and the first migration: `releases`, `tracks`, `transfers`, `release_history`, `settings`; FTS5 table with triggers. `jobs` arrives as migration 2 in U5; `sources` and `peers` with the milestones that use them (M2, M3), so no table exists before the code that writes it.
- `load_release` / `save_release` (one aggregate in, one out), rollup `GROUP BY` query + pure labeling function.
- **Done when:** fresh-schema = migrations-applied test; save/load round-trips through a property test; rollup labels match the pure function on generated data.

### U5. Job queue and `handle`

- Writer thread (owns the write connection, bounded channel, `oneshot` replies, panic caught per request). The read pool moves to U7, where the first queries reach the UI; until then reads go through the writer.
- Finished jobs are deleted rather than kept as `done`; failed jobs stay for diagnostics. Expired leases are re-queued by the claim itself, so there is no boot-time recovery step.
- `jobs` table, typed `JobPayload` serialized to the payload column (unparseable payload → job failed, no panic), the claim query as `UPDATE … RETURNING` (priority by origin, `serial_key`, `run_after`, lease, dedupe key; S11 window as a parameter, unused until M4).
- `handle(release_id, input)`: on the writer thread, one transaction: load → `decide` → write changed rows + enqueue jobs + peer signals + history → commit; after commit, `Notice::ReleaseChanged`.
- Runner: Tokio-driven in the app (wakes on `Notify` or earliest `run_after`); stepped (`run_one`, `run_until_idle`) behind the same trait for tests. `JoinSet` + `CancellationToken` lifecycle, panics → `JobError::Permanent(Panic)`.
- **Done when:** a test shows a release's track search runs while its transfer job runs (no per-release serialization, P8); claim-query table tests, crash-recovery test (drop mid-job, lease expires, job re-runs, idempotent), atomicity test (failure between save and enqueue leaves neither), and the 50k-jobs latency check (stop condition) all pass.

### U6. `World` harness and fakes

- `crates/testkit`: `World::new()` builds the real `App` with every port faked. In M0 the only port is the clock (`ManualClock`); jobs that will need slskd, Discogs or the filesystem are recorded. Scripted `FakeSlskd` (peer behaviors, step-driven), `FakeDiscogs`, `FakeLibraryFs` (volumes, free space, reachability) and `FakeTagger` arrive with their ports in M1–M3.
- `run_until_idle`, `advance`, `view`, `notices`, `history`; harness invariant "exactly one `ReleaseChanged` per committed `handle`"; timeline printed on failure.
- `just scenario <name>` prints the timeline.
- **Done when:** a first scenario (sync one release, tick a track off, see the notice and the view) passes, and its failure output shows the timeline.

### U7. Tauri shell, IPC and scratch

- `src-tauri`: app state built from production deps (the only place real adapters are constructed), two commands (`list_releases`, `get_release`), `Notice` emitted to the webview, `tauri-specta` bindings generated into `web/src/shared/ipc`.
- `web/`: `shared/ipc` wrapper, Vue Query setup, `notice → query keys` module typed exhaustively, an empty app shell.
- `just scratch`: launches the app with the `scratch` feature (fakes from `crates/testkit`, seeded store in `data/scratch/`). The debug-only HTTP bridge and peer control move to M2, where there are peers to control; the "release build has no bridge" check moves with them.
- **Done when:** the scratch app opens and lists seeded releases; a Vue test shows the list refreshing on a `ReleaseChanged` notice.

### U8. Test triage and story traceability

- One row per file of today's 105 test files: ported as golden table / rewritten as scenario / replaced by invariant / deleted (with reason), and the target milestone.
- One row per Step 1 user story: the scenario or Vue feature test that will cover it, and the milestone.
- Lives in the rebuild repo as `docs/traceability.md`; milestone exit criteria point to it.
- **Done when:** every file and every story has a row; the user has reviewed the deletions.

---

## Implementation Units — M1 (Collection)

Decided when M1 started (2026-11-17):

- **Two Discogs inputs.** A collection or wantlist page lists a release without its tracklist; `GET /releases/{id}` fetches the tracklist. So `decide` takes `ReleaseListed` (metadata and scope, from a page) and `ReleaseFetched` (metadata and tracks, from the release endpoint), replacing M0's `ReleaseSynced`. Listing a release that was never fetched returns a `FetchRelease` job in the same transaction, so a new release can't miss its tracklist. Catalog metadata (year, genres, styles, label, format, covers, date added) is on the aggregate, as the architecture brainstorm puts it.
- **Soulseek onboarding moves to M2.** Stories 1.3, 1.7 and 1.8 need the engine, which arrives in M2. M1's onboarding is folders, Discogs and preferences.
- **Enrich is the release fetch.** Collection pages already carry genres, styles and covers; what they lack is the tracklist. `DiscogsEnrich` in the architecture brainstorm is the `FetchRelease` job.

### M1-U1. Domain: listed and fetched releases

- `Catalog` (artist, title, year, genres, styles, label, catalog number, format, cover and thumb URLs) and `added_at` on `Release`; `tracklist` becomes fetched-or-not, so "Discogs lists no tracks" and "not fetched yet" differ.
- `Input::ReleaseListed`, `Input::ReleaseFetched`; `JobPayload::FetchRelease`; scope merge unchanged. Schema 0001 changes in place (nothing ships before M6).
- **Done when:** table tests cover listing (new, known, scope merge, fetch job only once), fetching (P5 intent kept, removals), and the property suite still passes.

### M1-U2. Discogs port and HTTP adapter

- `core::collection`: a `Discogs` port (`identity`, `collection_page`, `wantlist_page`, `release`), the `reqwest` adapter (token header, user agent, 1 request per second, one retry on 429 with `Retry-After`), and parsing into domain inputs (artist joins, index headings and headings dropped, blank positions refused, `m:ss` durations).
- Recorded payloads in `crates/core/tests/fixtures/discogs/` are parsed by contract tests; `FakeDiscogs` in testkit serves pages and releases from fixtures and can fail on cue.
- **Done when:** the parser golden tests and the fake-vs-recording shape tests pass.

### M1-U3. Settings and secrets

- Typed settings in the `settings` table (folders, Discogs username, onboarding done, quality floor, auto stages), read at use time. A `Secrets` port: `keyring` in the app, in memory in tests, a file under `data/scratch` in scratch.
- Commands: `get_settings` (booleans for secrets, 1.9), `save_folders` (create missing), `connect_discogs` (validated live through `identity`, 1.4), `save_preferences`, `finish_onboarding` (enqueues a full sync, 1.6).
- **Done when:** `settings_view_has_no_secrets` and `onboarding_rejects_a_bad_discogs_token` pass.

### M1-U4. Sync jobs

- `DiscogsSync { full }`: collection pages newest first, stopping at the first page with nothing new unless `full`, then the wantlist the same way; each item goes through `App::list_release`. A full sync also fetches every known release's tracklist again, which is how a tracklist Discogs changed reaches the app (scenario `full_sync_refreshes_tracklists`). `FetchRelease` runs through `handle` with `ReleaseFetched`. Discogs jobs share one slot group of 1.
- The executor dispatches every payload; slskd and filesystem payloads stay recorded until M2–M3. Launch enqueues an incremental sync when onboarding is done (3.1).
- **Done when:** scenarios `onboarding_then_first_full_sync`, `launch_sync_adds_only_new_releases`, `full_sync_walks_every_page`, `resync_never_deletes`, `wantlist_is_a_scope`, `discogs_actions_need_a_token` pass.

### M1-U5. Library queries

- Paged list query with filters (scope, status, genre, decade, first letter, text through FTS5) and sort keys (artist, title, year, added); facet counts; the release detail with tracklist and Discogs URL.
- **Done when:** store tests for each filter and sort pass and the 50k-release list query stays under budget (`just bench-list`).

### M1-U6. App shell, onboarding and library screens

- Vue Router; the shell (rail with `NavItem`s, page header); `/setup` until onboarding is done (1.1), folders with the native dialog (1.2), Discogs, preferences; the library list with toolbar filters and URL state (4.1, 4.2); the release page with tracklist and Discogs link (4.3); `InvalidateAll` refetches everything (16.2).
- **Done when:** the Vue tests named in the traceability table pass and the screens show real data in `just scratch` (scratch serves `FakeDiscogs` with a few hundred releases).

---

## Implementation Units — M2 (Search)

Decided when M2 started (2026-11-17):

- **Sources belong to the aggregate.** A search's results become the release's sources (peer, folder, files mapped
  onto tracks, tier, size verdict, peer stats) through `Input::SearchFinished`. A release search replaces the
  sources from the previous one; a track search adds to them. Ranking is a pure function in `domain` that the
  release page calls at read time, so a ranking change never needs a data migration.
- **Search states are derived, not stored.** "Queued" and "searching" come from the release's search job row
  (queued or running); "candidates found" from its sources. The store's rollup joins them; `Rollup` gains a
  search activity field and `ReleaseStatus` the matching variants.
- **Stopping a hunt withdraws queued work.** `Decision` gains `withdraw: Vec<JobPayload>`: queued copies (matched
  by dedupe key) are deleted in the same transaction. A running search finishes, and `decide` ignores its
  results on a release that is no longer hunting.
- **Peers (S7 reputation, S4b) wait for M3.** M2 ranks without reputation; the tie-break slot is there.
- **Nothing downloads in M2** (8.4 holds by construction: there is no transfer payload yet). The invariant test
  is written now so M3 and M4 inherit it.
- **The Docker contract suite runs logged out.** Soulseek needs real accounts to return results, so the Docker
  suite checks what slskd answers on its own (search lifecycle, states, 404s, error wording). Response bodies
  with files come from recorded payloads.

### M2-U1. Engine spike: slskd as a sidecar on macOS

- `just fetch-slskd` downloads the pinned slskd (0.26.2, same archives and SHA-256 as today's
  `scripts/fetch-slskd.ts`) into `dist/slskd-<target>/`. A `core::engine` sidecar starts it with an environment
  config on non-default ports in a temporary data dir, waits for `GET /api/v0/server`, and stops it (asked, then
  killed after a timeout). A crash restarts it with backoff.
- **Done when:** an ignored-by-default test (`just test-engine`) starts and stops the real binary ten times with no
  orphan process, and kills the app mid-run to show the sidecar dies with it. If that fails, stop and re-plan.
- **Done (2026-11-17).** `just test-engine` passes twice in a row (7 tests, about 33 s) with nothing left running.
  slskd runs under a `/bin/sh` watchdog in its own process group. The watchdog stops it within about 2 s of the
  app's process disappearing (`kill -9` included); a pid file lets the next start reap a group the watchdog failed
  to stop. Findings that shape U6:
  - slskd allows **one instance per login session** (a named mutex in its `Program.cs`, independent of the app dir
    and the ports). A running slskd, the user's own or today's app's (which outlives quit), blocks the sidecar.
    The sidecar reports it as `SidecarError::AlreadyRunning`. U6 offers to stop the other one or to connect to it
    in External mode. Real-binary tests take turns (nextest group `real-slskd`).
  - slskd prints a refused configuration (missing folder, unwritable folder) and **exits with status 0**. The
    error carries the end of its output, which U6 turns into the onboarding message.
  - Without `SLSKD_HTTP_IP_ADDRESS` slskd's API listens on every interface; today's app does not set it. The
    sidecar binds the API to `127.0.0.1` and sets `SLSKD_NO_VERSION_CHECK`. The Soulseek listen port stays on
    every interface, as peers must reach it.
  - Windows needs its own "dies with the app" mechanism (a Job Object) in M6; `core::engine` is unix-only until then.

### M2-U2. Domain: queries and track matching

- `domain::search`: name normalization, query variants and the ladder (S8's remembered query first), file
  classification into tiers, mapping files onto tracklist positions (coverage), with today's tables ported as
  golden data (`normalize`, `track-key`, `track-alignment`, `search-retry-shorter-query`, the classification and
  query parts of `search-scoring`).
- **Done when:** the golden tables pass and every legacy case is either kept or dropped with a reason.

### M2-U3. Domain: sources, ranking and `SearchFinished`

- `Source` on the aggregate; S2 size check (contradicted sources hidden, weaker hints ranked lower); acquisition
  rank (coverage, then tier, then completeness, match score, peer stats); quality floor flag (8.2); contested
  releases and up to three comparison columns (8.3). `Input::SearchFinished` (sources, the query used, S8
  memory), `Input::StopHunt`, `JobPayload::TrackSearch` for wanted tracks no source covers (P8's immediate
  search). Migration `0003_sources.sql`.
- **Done when:** golden tables (`acquire-rank`, `resolution`, `transcode-check`, the ranking part of
  `search-scoring`) and table tests per input pass; the property suite covers "stopped hunts get no sources" and
  "`SearchFinished` never queues a transfer".
- **Done (2026-11-17).** `rank_goldens` (size check, acquisition rank, floor, expected count, contested, columns),
  table tests in `hunting.rs`, the property suite (late results change nothing, a search only queues track
  searches, one folder per peer, at most 20), and the store round trip with sources. Decisions taken here:
  - Tier, coverage, size check and rank are **computed on read** (`rank_sources`); only what the peer said is
    stored, so a rule change applies to sources already found.
  - Acquisition rank is a **sort key**, not a comparator (Rust's sort may panic on an inconsistent one): below
    floor, suspect, tracks covered, tier in the user's order, size check, partial copy, match score, speed, free
    slot, queue. "Partial copy" is now fixed per source: under 80 % of the fullest folder of its tier. Today's
    pairwise rule compared two folders at a time, which is not transitive.
  - Contested uses the **acquisition-rank top** (the invariant in `AGENTS.md`): with a tracklist, a full lower
    tier leads and nothing is contested; today's list query took the tier-first top when no files were stored.
  - A track search's file from another release counts when its length is within **max(5 s, 3 %)** of the Discogs
    duration; a file or track without a length is let through.
  - A release search replaces the release-search sources and keeps track-search ones; a track search adds files
    not already held, at most 20 per track. Stopping or ending a hunt withdraws its queued searches
    (`Decision.withdraw`); a running one finishes and its result is ignored.
  - The tier order is a preference since M2-U7 (`preferences.tier_order`); `Context.ranking` reads it with the
    floor.

### M2-U4. slskd port, HTTP adapter and contract suite

- `core::slskd`: the `Slskd` port (start, state, responses, stop, delete, server state), the `reqwest` adapter
  (API key header, timeouts, 429 backoff), parsing at the boundary. Recorded payloads in
  `crates/core/tests/fixtures/slskd/`. `FakeSlskd` in testkit with scripted peers (shares, offline, slow to
  answer) and step-driven searches. `just test-contract` runs the adapter against slskd in Docker.
- **Done when:** parser tests over the recordings, the fake-vs-recording shape tests, and the Docker suite pass.
- **Done (2026-11-17).** `slskd_http` (wiremock over the recordings: parsing, request bodies, status mapping),
  `slskd_contract` (each case runs against `FakeSlskd` in the fast suite and against real slskd in
  `just test-contract`, 12/12 on `slskd/slskd:0.26.2`), and `FakeSlskd` in testkit. `verify-release` runs the
  contract suite. Findings from probing slskd 0.26.2:
  - Logged out, `POST /searches` answers 409 with "must be connected and logged in", yet keeps the search as
    `Completed, Errored`: the job deletes it. A reused id is a 500, so the job deletes its id before starting;
    ids are GUIDs built from job, attempt and rung (`SearchId::new`). Unknown ids are 404 with an empty body.
  - slskd answers **429 to a search start that overlaps another** (a one-slot semaphore around `POST /searches`
    in `SearchesController`, no wait, not configurable). The POST returns once the search is under way, so two
    searches still run at once (the search slot group); `HttpSlskd` makes only the starts take turns. A 429
    (another client of an external slskd) retries in 5 s. Real contract cases take turns (nextest group
    `real-slskd`).
  - Nightly: `.github/workflows/slskd-contract.yml` runs `just test-contract` at 03:17 UTC once it is on the
    default branch, and by hand (`workflow_dispatch`) before that.

### M2-U5. Search jobs and the engine gate

- `ReleaseSearch` and `TrackSearch` jobs: walk the query ladder, poll to completion, stop and settle, read
  responses, delete the search, `handle(SearchFinished)`. Engine status on a `watch`; the claim query skips the
  search and transfer groups while the engine is down. Bulk hunt over a library filter. The rollup's search
  activity.
- **Done when:** scenarios `hunt_finds_candidates_ranked_by_acquisition_rank`, `contradicted_sizes_are_hidden`,
  `remembered_query_comes_first`, `engine_down_jobs_wait`, `rate_limited_search_retries_later`,
  `cancelling_a_queued_search`, `bulk_hunt_by_filter`, `search_states_in_the_queue`, `two_searches_run_at_once`
  pass.
- **Done (2026-11-17).** The eight scenarios plus `contradicted_sizes_are_hidden` and
  `a_logged_out_slskd_leaves_no_search_behind`; `search_jobs` runs the app's concurrent runner for two searches
  at once and the deadline; `search_plan` tests the domain step. Decisions taken here:
  - `domain::plan_search` says which queries to try (none once the hunt stopped or the track is filed or
    unwanted); `domain::sources_from` turns slskd's answers into sources, a track search judged against the artist
    and the track title. The job moves to the next query **only when no peer answered at all**, as today.
  - A search waits up to twice its idle window plus 10 s, then is stopped and given 5 s to settle; its answers
    are kept. A search slskd ends in error retries in a minute. Every search is deleted from slskd afterwards,
    refused ones included; ids come from job, attempt and rung, and a retry deletes its earlier attempts' ids.
  - **Engine gate:** `App::set_engine_ready` feeds a `watch<bool>`; the claim query skips slot groups that need the
    engine (search, transfer) while it is false, and the runner wakes when it changes. It starts false: U6's
    supervisor sets it from the sidecar and the Soulseek login. Until then the app build's searches wait.
  - **Search activity** (idle, queued, searching) is read from the job queue with every row
    (`jobs_searches_by_release` index), never stored; the runner announces `Notice::JobsChanged` when a search
    starts or ends. "Candidates found" is a stored status (`source_count` rollup column), since sources live on
    the release.
  - The release page read model carries the ranked candidates, `contested` and the last search.
  - `handle` now announces every write: a decision that only appends history, withdraws or queues a job
    committed silently before (the remembered-query scenario caught it).
  - Match rules (strict or loose, catalog signal) and the search limits use today's defaults until the settings
    screen offers them. `CancelTransfers` does nothing until transfers exist (M3).

### M2-U6. Engine modes and Soulseek onboarding

- `Engine::Sidecar` (from U1, config from settings and keychain, restart on change) and `Engine::External` (URL and
  API key, health only). Onboarding's Soulseek step: dedicated account (password in the keychain), generated API
  key kept across re-runs, warning before swapping accounts, listen-port check (1.3, 1.7, 1.8). Nothing binds
  beyond 127.0.0.1 (2.1); the sidecar starts and stops with the app (2.2).
- **Done when:** scenarios `onboarding_soulseek_account`, `rerunning_onboarding_keeps_the_key`,
  `port_check_reports_reachability` and the engine golden tables (`slskd-env`, `slskd-host-data-dir`,
  `setup-status`, `slskd-runtime`) pass.
- **Done (2026-11-17).** Scenarios `onboarding_soulseek_account`, `rerunning_onboarding_keeps_the_key`,
  `the_bundled_slskd_waits_for_folders_and_an_account`, `an_external_slskd_is_checked_before_it_is_kept`;
  `engine_supervisor` (External mode against `FakeSlskd`); `port_check` (`port_check_reports_reachability` and
  the failure texts); the engine goldens in `engine::{spec, state}` and `slskd_http`; and, in `just test-engine`,
  `sidecar_starts_and_stops_with_the_app`, which also checks with `lsof` that only the API on 127.0.0.1 and the
  Soulseek port listen (2.1). Decisions taken here:
  - **One supervisor, one swappable client.** `engine::run_engine` reads `EnginePlan` (from settings and the
    keychain), runs it, and starts over when an engine setting changes (`App::engine_settings`, bumped by the
    Soulseek, engine-mode and folder commands); the sidecar gets its graceful stop first. Jobs hold one
    `EngineSlskd` that the supervisor points at the sidecar, the user's slskd, or nothing.
  - **`EngineState` replaces the ready flag.** The runner's gate opens only on `Ready`; every change sends
    `Notice::EngineChanged`, and the status line (severity and words, from today's `setup-status`) is
    `EngineState::line`. A running slskd is asked for its link every 5 s. "Signing in" is today's rule:
    logging in, connecting, or transitioning but not disconnecting.
  - **Bundled ports are 5230/5231**, not today's 5030, so the two apps never answer for each other; the Soulseek
    listen port stays 50300, which users already forward.
  - **The account:** username in settings, password and the generated API key (64 hex characters, generated once)
    in the keychain. The same account with a blank password keeps the stored password; another account needs
    `confirm_swap`. Only the username counts as a swap; a new password for the same account doesn't.
  - **External mode** keeps an address and a key only after slskd answered with them (`use_external_engine`);
    going back to bundled keeps the address.
  - **Another slskd running** (`AnotherSlskdRunning`): the app doesn't stop a process it didn't start. The status
    line says to quit it or connect to it in External mode, and the supervisor retries with backoff, so quitting
    it is enough. **Refused folders** become `FoldersRefused` with slskd's own lines.
  - **Not yet required to finish onboarding:** `finish_onboarding` asks for the Soulseek step once the setup
    screen has it (M2-U7), so the app build stays usable between units. Scratch saves a fake account and is
    always ready.

### M2-U7. Screens and scratch

- Release page: hunt and stop, search state, candidates in acquisition-rank order with tier, coverage, size
  verdict and floor flag, contested comparison in up to three columns. Library: search states, hunt everything
  matching the filter. Setup: the Soulseek step; engine status in the shell. Scratch serves `FakeSlskd` with peer
  control from the debug-only HTTP bridge.
- **Done when:** the Vue tests named in the traceability table pass and a hunt shows ranked candidates in
  `just scratch`.
- **Done (2026-11-17).** Vue tests for the release page (hunt and stop, why a search waits, candidates,
  comparison), the library (search pills, hunt everything not hunted under the filters), setup (Soulseek account,
  swap confirm, own slskd, port check, tier order) and the shell's engine status; scenarios
  `below_floor_candidates_are_flagged_and_ranked_last`, `a_contested_release_compares_distinct_sources`,
  `the_tier_order_setting_reorders_candidates`; `peer_control` in the testkit. Decisions taken here:
  - **`finish_onboarding` needs the Soulseek step** (`SoulseekMissing`): a Soulseek account for the bundled
    engine, or a checked address and key for an external one.
  - **The tier order is a preference**, edited with move up and move down in the preferences section. Saving a
    floor or an order that changes the ranking sends `Notice::RankingChanged`, which refetches open release pages;
    ranks are computed on read, so nothing is rewritten.
  - **The release page reads one view** (`get_release`): candidates in acquisition-rank order, the contested
    columns as indexes into them, and the last search. Hunts and stops go through `handle`; the bulk hunt takes
    the list's own request, so the button and the list never disagree about what matches.
  - **Peer control is its own debug-only server on 127.0.0.1:5279**, in the testkit next to `FakeSlskd`, not a
    route in the app's bridge: it steers fakes, so release builds don't compile it. It lists, adds and changes
    peers, switches the engine between ready, logged out and down, and holds searches so the queued state can be
    seen.
  - **Match settings move to the M5 settings page**; setup keeps the stages, the floor and the tier order.

**Milestone M2 closed (2026-11-17).** `just check` and `just verify-release` green; traceability rows for M2 are
**covered** except deferred items in `rebuild/docs/2026-11-17-m2-review.md`. Story **8.4** is locked by
`nothing_downloads_without_a_click` until M3 extends `JobPayload`.

---

## Implementation Units — M3 (Acquire and file)

Decided when M3 started (2026-11-17). Authority: milestone table (above), architecture brainstorm B2/B5/B13,
testing brainstorm Part C, `rebuild/docs/traceability.md`. **No unit starts without its scenario or golden
names on the traceability row; scenarios are written before the code that makes them pass** (Sequencing and
Gates).

Inherited from M2:

- **Transfers are already in the schema** (`0001_init.sql`); M3 fills `decide`, jobs and the monitor. No
  download job exists yet; the M2 property gate lists only search-shaped payloads.
- **Ranking on read** stays: reputation (S7) and sharer refusal (S4b) update peer rows and the rank tie-break
  slot M2 reserved; sources on the aggregate are not re-ranked at write time except where the traceability table
  says otherwise (`keep_best` caps).
- **P11 "search → transfer" automation** is M4 (`AutoPlanner`). In M3, transfers start only from explicit user
  commands (and story 8.4 stays true: extend `assert_no_download_jobs` when `JobPayload` grows).
- **Hedging is dropped** (architecture decision 2026-11-17); failover is the next source per track, not a
  second concurrent transfer.

### M3-U1. Domain: queue, observe, fail over

- `Input`: user download intents (`DownloadBest`, per-track picks from ranked sources — exact shape matches today's
  resolution actions), and `TransferObserved { … }` with `TransferState` / `FailureReason` enums (mapped once in
  the slskd adapter, not in `decide`). `PeerSignal` for offline skip and refusal memory (S7, S4b).
- `JobPayload`: `RequestTransfers`, `FileTrack`; extend `CancelTransfers` to run against slskd in M3. Table tests
  for every new input; extend the property suite (one active transfer per track, P5 queue skip, P9 at queue time).
- Goldens ported: `failure-reason` → boundary mapping, `transfer-progress` / stall rules, `mix-plan`, `library-and-
  transfer-state` (slskd state names only in the adapter), `user-facing-failure` text via `insta` where the
  brainstorm shows snapshots.
- **Done when:** domain table and property tests pass; enumeration tests cover new `Input`/`JobPayload` variants;
  `assert_no_download_jobs` is updated to allow only the acquire payloads M3 actually queues from `decide`.

### M3-U2. Library port, naming and tags (P9, P10)

- `core::library`: filesystem port (reachable roots, free space, atomic writes), `Artist - Album/Title.ext`
  naming, clash suffix, duplicate gate before queue and at filing (`credited-variant`, `library-duplicate-copies`,
  `reconcile-completed`). `FakeLibraryFs` and `FakeTagger` in testkit (brainstorm: fakes only at boundaries).
- Goldens: `file-tags`, `release-folder`, `disk-guard` thresholds; `disk-guard-downloads` and `filing_names_and_
  clashes` scenarios wait on U4/U5 for end-to-end paths.
- **Done when:** goldens pass; a property test asserts the library never holds two files for one track (P9).

### M3-U3. slskd transfers and `TransferMonitor`

- Extend `core::slskd`: queue/cancel transfers, one batch poll for all active transfers (architecture:
  `TransferMonitor` diffs snapshots, **never writes SQL**). Observations go to `handle`; progress is
  `Notice::TransferProgress` per poll, not one notice per row.
- `FakeSlskd`: scripted transfer lifecycle (queued, in progress, completed, stalled, refused, offline, truncated
  file). Recorded payloads + contract cases for transfer states and 404 debounce (`batch-404-debounce` golden).
- **Done when:** `slskd_http` / contract tests cover transfer endpoints; a unit test shows the monitor emits one
  observation per meaningful state change and does not touch the store.

### M3-U4. Transfer jobs and peer memory

- Migration `0004_peers.sql` (peer skips, refusal/reputation fields — only columns the traceability row needs).
  Read fresh at rank time.
- `RequestTransfers` job: idempotent enqueue to slskd; `serial_key` `transfer:<position>` so cancel and re-request
  don't race (architecture K1). `FileTrack` after completion observation. Executor slot group for transfers.
- **Done when:** `enqueue-recovery` scenario passes; `queue-skip-filed-tracks` invariant in properties; job
  enumeration tests cover new payloads.

### M3-U5. Core scenarios (milestone exit journeys)

Write these **first**, in this order, then implement U1–U4 until green:

1. `full_album_filed` (6.2) — hunt → download best → all wanted tracks filed.
2. `cherry_pick_queues_only_wanted` (6.2, P5).
3. `stalled_track_moves_to_next_source` (9.2) — domain scenario from testing brainstorm.
4. `offline_peer_skipped_then_retried` (9.1) + `refusal_from_sharers_only_peer` (S4b).
5. `volume_unmount_fails_nothing_then_heals` (6.6).
6. `mix_from_two_candidates` (6.5).
7. `countdown_from_deadline` (6.3) — server deadlines, no client timers in UI logic.

- **Done when:** the milestone exit list in the table above is covered (`partial + failover` folds into 3–4;
  truncated file + reputation into 3–4; `duplicate gate on retry` into P9 tests in U2).

### M3-U6. Observation benchmark (stop condition)

- `just bench-transfers` (new): simulate 200 concurrent transfers, 3 s poll, observations through `handle`; fail
  if the writer thread can't keep up (plan stop condition).
- **Done when:** benchmark passes on a release build within the budget documented in the recipe.

### M3-U7. Hunt transfers UI

- Vue: transfers page / monitor (traceability `TransfersPage`, story 6.1), download actions on the release page
  wired to new IPC commands, move-on countdown from server-stored deadlines (6.3).
- **Done when:** Vue tests named in traceability for M3 pass; `just scratch` can queue a download and show
  progress without polling release list data the socket already pushes.

**M3 exit (unchanged):** `just check` green; every M3 row in `rebuild/docs/traceability.md` **covered** or
deferred with reason; strict review on the milestone diff; user demo in `just scratch` (hunt → download → filed
track visible on the release page).

---

## Implementation Units — M4 (Missing tracks and automation)

Decided when M4 started (2026-11-18). Authority: milestone table (above), the P8 brainstorm
(`2026-11-17-p8-missing-tracks-brainstorm.md`), S11 in the small-items brainstorm, and
`rebuild/docs/traceability.md`. Same gate as M3: **no unit starts without its scenario or golden names on the
traceability row**, and the scenario is written first.

Inherited from M3:

- **A track search is enqueued, never repeated.** `uncovered_track_searches` queues one `TrackSearch` per wanted
  missing track right after a release search; nothing brings it back once it reports. M4 makes that loop
  persistent.
- **The queue already has `run_after`, `attempts`, `max_attempts` and a refunding retry**, so a track's next
  try is a `run_after`, not a new timer. `Claim::Idle.next_due` already reports the next `run_after`.
- **`Gates.window_open` is a flag** until S11 gives it a window; the claim query already applies it to non-user
  work.
- **Needs you does not exist yet**: no lane tables, no badge. `Rollup` has no "needs a person" field.

### M4-U1. Per-track hunting loop with backoff (P8, story 12.1)

- Domain: a track records its hunt state — attempts and when the next search is due — and `search_finished`
  reschedules a track search that found nothing usable, with growing gaps (soon, hours, daily, capped weekly).
  A track search that found a source stops rescheduling; a transfer failure that exhausts sources puts the
  track back in the loop.
- `Track` carries the retry state; migration `0007_track_hunt.sql` adds the columns; the store round-trips them.
- The **`Search now`** input clears the wait for one track (user bypasses the schedule).
- **Done when:** `partial_then_track_searches_then_complete` still passes plus table tests for the ladder
  (first gap, grown gaps, cap, found-stops-the-loop, untick-stops-it, an exhausted track rejoining), and the
  property suite keeps every reachable state consistent.

### M4-U2. Needs you: below the floor, and not found yet (stories 11.1, 11.2, 12.2)

- Domain: `Rollup` gains what a person must decide (below-floor-only tracks, tracks past the first rounds with
  nothing found, unfilable writes), and a pure lane mapping so the store and the UI label from one function.
- Scenario `below_floor_needs_you_while_hunting`: a track with only below-floor copies lists under "Under your
  floor" while its background searches continue; taking a copy by hand files it and clears the lane.
- **Done when:** the lane counts derived from SQL equal `Rollup` over the same data (the `inbox-counts` row),
  and the below-floor scenario passes.

### M4-U3. Auto stages and `AutoPlanner` (P11, stories 7.1–7.4)

- `AutoPlanner`: which releases the auto scope covers (the library filter vocabulary), what each stage may start
  (search, transfer), and why it pauses (full disk, volume offline, only human picks left). Pure: a planner
  input → a list of payloads, so a goldens table covers it.
- The two stages plus the global switch act through `handle`, at `Origin::Auto`, so the claim keeps user work
  ahead of it. The `perf-improvements` planner snapshot lands here.
- **Done when:** `auto_search_only`, `auto_transfer_only`, `auto_scope_filter` and `auto_pauses_when_blocked`
  pass, and no release state is written outside `decide`.

### M4-U4. S11 schedules (story 7.3, S11)

- The settings window (one window, per-weekday, off by default) replaces `RunnerConfig.window_open`; the claim
  takes the window as a computed fact, so a change applies without a restart. Running transfers finish when the
  window closes; nothing new starts.
- `Claim::Idle.next_due` includes the next window opening (the M0 review deferral).
- **Done when:** `a_closed_schedule_window_holds_back_everything_but_user_work` and
  `schedule_window_respected` pass, and the claim test shows the runner sleeping to the opening rather than
  polling.

### M4-U5. Auto-retry and escalation (stories 10.1–10.5, S6-adjacent)

- Backoff ladder as a table (`auto-retry` goldens); per-track retry with growing gaps and the five-attempt
  budget; exhausted retries re-search the release once, above the floor only.
- Handling: attempt *n* of *m* and the next try, from the stored retry row — not from a timer in the UI.
- **Done when:** `retry_backs_off_per_track`, `exhausted_retries_research`, `manual_retry_ladder` and
  `bulk_retry` pass.

### M4-U6. Restart mid-hunt and the crash contract (story 5.4)

- The lease already re-runs a job; this unit proves the *hunt* resumes: an interrupted release search or track
  search comes back with its attempt and schedule intact, and nothing double-searches.
- **Done when:** `restart_mid_hunt_resumes` passes, and a track whose search was running at the crash keeps its
  backoff rather than restarting at attempt 1.

### M4-U7. Release page track states (story 12.3)

- Vue: the release page shows each missing track's state (searching, waiting for the next try, only below the
  floor) and its two actions (Search now, Pick a source), from the view the IPC already returns.
- **Done when:** the Vue test named in traceability passes and `just scratch` shows a partial album hunting a
  gap track with a countdown.

**M4 exit:** `just check` green; every M4 row in `rebuild/docs/traceability.md` **covered** or deferred with
reason; strict review on the milestone diff; demo in `just scratch` (partial album → gap searches on a schedule
→ completed from another release).

**Milestone M4 closed (2026-11-18).** Every unit landed, with two deliberate widenings beyond the unit text:
the Auto page also carries the schedule window and the `includeWantlist` scope switch (U2/U3's UI remainder), and
Handling joined the Transfers page (10.3). `just check` green, `just bench-auto` within budget, 230 web tests.
Traceability rows for M4 are covered, or deferred with a reason in
`rebuild/docs/2026-11-18-m4-review.md`. Five real defects were found by the milestone's own invariants and each now
has a guard: the retry loop, the spent-budget reset, "Take anyway" having no accepting input, a failure stranding a
peer, and a closed window blocking the Discogs sync. Deferred with reasons: S7 reputation, the post-download S2
check and ffmpeg verdict (both need the ffmpeg probe), the production MME tag writer, cancel/switch from the UI,
and the Auto scope's editable filter.

### Carried work: where every M4 deferral goes

Nothing deferred is dropped. Each item below has a named home, so a milestone's exit criteria include it:

| Deferred from M4 | Home | Why there |
|------------------|------|-----------|
| Cancel / switch source from the UI | **M5-U5** | It is a release-page action and an IPC command; M5 already builds the settings and diagnostics surfaces that list jobs and transfers, so one pass covers the actions and the lists that explain them. |
| The auto scope's editable filter | **M5-U6** | The library filter vocabulary exists; the editor belongs with the settings work, not with the automation rules. |
| S7 peer reputation | **M6-U2** | It needs a peer-signal table shaped by real transfer telemetry; the legacy import (M6) is the moment real peer data first exists, so ranking by reputation can be validated against it. |
| Post-download S2 size check | **M6-U3**, with the ffmpeg verdict | Both read the downloaded file's real duration; one ffmpeg probe serves both, so they land together. |
| ffmpeg transcode verdict | **M6-U3** | Same dependency as the line above. |
| MME tag writer | **M6-U4** | It writes into the user's real library; the packaged smoke test and the cut-over give it a target that can be validated on both platforms. |
| Second source after a completed album | **Dropped** | S3 was dropped in the 2026-11-17 review, not deferred. Re-listing it would contradict that decision. |

---

## Implementation Units — M5 (Search UX, history, settings)

Decided when M5 started (2026-11-18). Authority: the milestone table (above), the P6 and P7 brainstorms, S6 in the
small-items brainstorm, and `rebuild/docs/traceability.md`. Same gate as M3 and M4: no unit starts without its
scenario or Vue test names on the traceability row, and the test is written first.

Inherited from M4:

- **The release page already shows per-track state** (12.3); manual search adds a way to *create* a release, not a
  new way to read one.
- **`next_action` is the single source of the actions the UI offers**, and the eligibility invariant proves `decide`
  accepts them. A new action (cancel, retry) joins that function and the invariant, not a component's `v-if`.
- **Settings are read at use time**; M5 adds the page that writes them, not a cache in the UI.

### M5-U1. Manual search creates an "Other" release (P6, stories 13.1, 13.2)

- Domain: `Input::ManualRelease` (a typed query with a Discogs release id, or a bare release with tracks the user
  supplies), scope `Other`. A manual release never enters the auto scope.
- Core: `manual_search` runs a search through the existing search job path and returns candidates; picking one
  creates the "Other" release and hunts it.
- Vue: the manual search page — release or track mode, remembered between visits, with recent queries.
- **Done when:** `manual_search_creates_other_release`, `search_mode_remembered`, `recent_manual_searches` pass and a
  manual release is never fed by the auto stages.

### M5-U2. "Not the release you meant?" (story 13.3)

- Core: re-pick returns the Discogs search results for the typed words; choosing another release replaces the
  "Other" release's catalog and tracklist through `decide`, keeping filed tracks.
- **Done when:** `manual_search_repick` passes, including that filed tracks survive the swap.

### M5-U3. ⌘K palette (P7)

- Store: one query over releases and tracks, ranked (exact prefix first), paged.
- Vue: the palette opens on ⌘K anywhere, finds releases and tracks, and hunts from a result.
- **Done when:** `palette_finds_tracks` (store) and the `Palette` Vue tests (open, filter, keyboard selection, hunt)
  pass.

### M5-U4. Release timeline with compaction (S6)

- Domain: `History` is already written per change; this unit adds the compaction rule (full detail for 90 days, then
  one summary line per attempt) as a pure function, and a `compact_history` job.
- Vue: the release page's timeline section, newest first, with the compacted form for old entries.
- **Done when:** `timeline_records_attempts` and `timeline_compaction` pass.

### M5-U5. Full settings, plus the danger zone (stories 14.1, 14.4, 14.5, and M4's cancel/switch)

- Vue: the settings page — folders, Discogs, Soulseek/engine, preferences, disk guard, auto-retry, schedule, and the
  connections panel (engine reachability, port, folder alignment).
- Core: the danger zone actions (clear searches, cancel transfers, stop automation) and **cancel/switch source**,
  the M4 deferral: `CancelTransfers` gains a command, and `next_action` offers it while a transfer is active. The
  eligibility invariant covers the new action.
- **Done when:** `settings_apply_without_restart`, `ConnectionsPanel`, `danger_zone_actions` and the cancel/switch
  scenario pass.

### M5-U6. Settings tools: duplicates, retag and rename (14.3, P9/P10, and M4's Auto filter)

- Core: find duplicate copies (the P9 gate read as a report), retag and rename the library from Discogs data, and
  repoint the library root. Each is a job, so a long pass shows progress and survives a restart.
- Vue: the tools inside settings, with a dry run before anything moves a file.
- Also here: **the Auto scope's editable filter** (the M4 deferral) — the same filter vocabulary the library uses,
  saved as settings, read by `auto_query`.
- **Done when:** `library-cleanup`, `repoint-library-root` and `retag_and_rename_library` pass, and the Auto page's
  filter narrows what a pass starts.

### M5-U7. Statistics and diagnostics (stories 15.1–15.4)

- Store: statistics counts derived from the rollup (one query, agreeing with `Rollup::of`).
- Core: the doctor's integrity checks and the diagnostics bundle (jobs, searches, transfers, log tail, slskd log
  excerpt), written to a file the user can attach to a report.
- Vue: the diagnostics page and the help page.
- **Done when:** `statistics_match_rollup`, `DiagnosticsPage`, `diagnostics_bundle_contents`, `log-excerpt` and
  `slskd-log` pass.

### M5-U8. Menu actions (story 2.3)

- Tauri: the app menu (engine start/stop, quit, open folders) wired to the same commands the UI uses.
- **Done when:** `menu_actions` passes.

**M5 exit:** `just check` green; every M5 row in `rebuild/docs/traceability.md` **covered** or deferred with a
reason in `rebuild/docs/2026-11-18-m5-review.md`; the review lists what was deferred and where it went; UI checked
against the Electron screens per `.cursor/rules/rebuild-ui-parity.mdc`.

### M5 — CLOSED (2026-11-18)

`rebuild/docs/2026-11-18-m5-review.md` records the pass. All eight units landed, and every row the milestone table
assigned to M5 is **covered**: 2.3 (menu), 6.2's cancel, 7.2's editable filter, 13.1–13.4 (manual search and re-pick),
14.1, 14.3, 14.4, 14.5, 15.1–15.4. The only rows still `planned` in the traceability table are M6's packaged smoke
(2.4, 2.5) and the density toggle (4.5), which sits after the cut-over by its own row.

What M5 added that the plan did not name in advance, because the milestone's own invariants asked for it:

- **`show_page` notice.** A menu item cannot be a route. Rather than a second IPC channel, the menu asks the window
  for a page through the notice stream the shell already listens to.
- **`engine_paused`.** "Stop Soulseek engine" is not a settings change: writing `engine.mode` would have made a
  deliberate stop look like a configuration choice. The supervisor reads a paused flag instead, so starting again runs
  the same plan.
- **`ManualError::AlreadyHeld`.** Re-picking a release the library already owns must not make a second row; the
  command answers with the row to open, and the page navigates there.

Deferred with a home, from the review: full settings parity beyond the listed sections (4.5 and post-cut-over
polish), live transfer speed (M6, with the size telemetry), and per-source cancel from the compare view (post-cut-over
polish). "A stop everything that also pauses the engine" is **not** deferred — it is a deliberate split, because
stopping the engine ends the connection peers dial, which is a different intent from stopping the app's work.

**Two M5 parity gaps found by comparing each page against its draft, both deferred to M6 as units in their own right**
(recorded in the review, and qualified on their traceability rows rather than claimed as covered):

| Gap | What the draft wants | Why it is not a UI fix |
|-----|----------------------|------------------------|
| ~~Search asks Discogs, not Soulseek~~ | **Closed in M5**, the same day: `domain::lookup` (grouping, S2, completeness, ranking, tracklist from file names), `App::lookup` (asks slskd outside the queue, writes nothing), `Input::PickedFolder` (a pick becomes an "Other" release, and starts the pursuit so failover and retries apply), and the rewritten page. | M5 |
| Diagnostics is the doctor, not the live activity page (draft 09) | A live account — batches by wave, the searches running now, what happened, cancel per batch. | The job queue can feed it, but the read model and the per-batch cancel do not exist yet; it lands with the transfer telemetry. |

---

## Implementation Units — M6 (Migration, packaging, cut-over)

Planned 2026-11-19, when M5 closed. Authority: the milestone table's M6 row, the acceptance list (whole rebuild),
the four M3 deferrals in `rebuild/docs/2026-11-17-m3-review.md`, the M5 review's deferral table, and the open rows in
`rebuild/docs/traceability.md`. Same gate as every milestone: no unit starts without its scenario, golden or Vue test
named here, and the test is written first.

**What was found when planning this, which shapes the units below.** Today's app and the rebuild disagree more than a
schema rename would suggest:

- **Legacy has no tracks.** `releases` is one row per Discogs release with a `status` string; the music on disk is
  `library_files(path, release_id)` — a list of paths, with no position, no per-track intent and no per-track state.
  The rebuild's whole model is the opposite (tracks first-class, `tracks` keyed by `(release_id, position)`). An import
  therefore has to *derive* a tracklist from file paths, which is lossy and must be honest about it.
- **The status vocabularies are disjoint.** Legacy: `not_searched`, `search_queued`, `searching`, `candidates_found`,
  `queued`, `downloading`, `downloaded`, `no_good_match`, `failed`. Rebuild: `no_tracks`, `nothing_wanted`, `complete`,
  `transferring`, `candidates_found`, `hunting`, `not_hunted`. There is no honest row-by-row mapping; the import maps
  what it can (downloaded → complete, failed/no_good_match → a state the user can act on) and re-derives the rest from
  the tracks it built.
- **Secrets live in a `.env`**, next to the database, not in the keychain, and the rebuild reads `process.env` only
  through `src/config.ts`. The rebuild's keychain has different keys (`DiscogsToken`, `SoulseekPassword`,
  `BundledSlskdKey`, `ExternalSlskdKey`). Migration has to move values across, once, and never log them.
- **`rebuild/src-tauri/tauri.conf.json` has `bundle.active: false`**, there is no ffmpeg in the rebuild at all, and
  the tag writer is `FakeTagger`. Packaging is greenfield, not a port.
- **Only three traceability rows are still `planned`** (2.4, 2.5 packaged smoke; 4.5 density), plus seven
  `deferred`/`covered-with-gap` rows (S2 download-time, 8.5 ffmpeg, 9.2 queue limit, 9.3 invariant, 9.4/S7
  reputation, 15.1 live diagnostics, 6.1 transfer speed).

### M6-U1. The legacy import (`core/legacy`)

- Core: a new `core::legacy` module that reads today's `app.db` **read-only** and writes through the rebuild's own
  migration-safe path. It fills: releases (catalog, scope from `in_collection`/wantlist date, added date), the
  tracklist derived from `library_files` paths, filed outcomes with their paths, settings (the keys that have an
  equivalent), and the secrets moved from `.env` into the keychain. It is idempotent: running it twice changes
  nothing the second time.
- **The derived tracklist must be honest.** A path's file name gives a title and often a position (`01 Title.flac`).
  Where a position cannot be read, the file's own order is used and the release is marked as having a guessed
  tracklist, which the release page can say. Nothing is invented to make a release look complete.
- Fixtures: a small legacy `app.db` built by a script from today's schema (`rebuild/scripts/make-legacy-fixture.ts` or
  a committed binary fixture generated once), so the import is tested against the real schema rather than a
  hand-written approximation.
- **Done when:** `legacy_import_brings_the_collection_across`, `legacy_import_is_idempotent`,
  `legacy_import_derives_tracks_from_library_paths`, `legacy_import_moves_secrets_to_the_keychain`,
  `legacy_import_leaves_the_legacy_file_untouched` pass, and the imported store passes the doctor's checks
  (`doctor::health`) with no finding.

### M6-U2. S7 peer reputation, shown and ranked (M3 deferral)

- Store: remember the signals the app already computes — a peer that refused as a non-sharer, one that went offline
  mid-transfer, one whose queue expired. `peer_offline_skips` and non-sharer memory exist; this adds the *ranking*
  and the *display*.
- Domain: `rank_sources` already sorts suspect/skipped peers; a reputation score joins that sort, with goldens for
  "a peer that burned its queue ranks below one that did not".
- Vue: the peer name in the candidates table is toned by reputation, with a tooltip saying why.
- **Done when:** `a_peer_that_burned_its_queue_ranks_lower`, `reputation_goldens`, and Vue "tones a peer name by its
  record" pass, and rows 9.4 / S7 are covered.

### M6-U3. The probe: post-download S2 (and what became of the "ffmpeg verdict")

**Corrected while building it (2026-11-19).** The unit was planned as an ffprobe sidecar serving two deferrals. Reading
the app being replaced before writing it showed the second half did not exist to port:

- **Row 8.5 was misnamed.** `src/search/transcode-check.ts` is 102 lines of size-versus-claim arithmetic with **no
  process spawn** — `grep ffmpeg` finds nothing. The verdict table it defines (`ok`/`contradicted`/`inferred`/
  `unchecked`, and `clean`/`unverified`/`suspect` per source) is what `check.rs` already ports and `rank_sources`
  already sorts on. The "ffmpeg verdict" phrasing came from the M3 review, not from the code. Row 8.5 is therefore
  **covered by goldens that already existed**, and the row now says so instead of promising a decode that never
  happened. A real spectral transcode detector is a different feature nobody asked for.
- **No ffprobe either.** Duration, bitrate, sample rate and bit depth live in every container's header, and `lofty` —
  already a dependency for the tag writer — parses all of them. Spawning a binary per file would add a packaged
  sidecar, a failure mode and latency to read 42 bytes of FLAC. The old app also read headers rather than shelling out
  (`durationOf` in `cleanup.ts`).

What the unit delivers:

- `library::probe::read_audio` — the real numbers from the container, or `None` when it cannot be read (unchecked,
  never clean).
- **S2 at filing**: before a staged file joins the library, its real duration is compared with the track's Discogs
  length. A clear mismatch is refused with `LibraryError::SizeCheckFailed` and the library is left untouched; a file
  within 25 % of its length still files, because refusing a good rip costs more than accepting a doubtful one.
- **Done when:** `a_real_flac_reports_its_own_numbers`, `a_file_whose_length_contradicts_its_track_is_not_filed`,
  `a_file_close_to_its_discogs_length_is_filed`, `a_track_with_no_discogs_length_is_not_checked_and_still_files`,
  `a_short_track_is_not_checked_because_its_header_says_little` pass, and rows S2 and 8.5 are covered.

### M6-U4. The production tag writer (M3 deferral)

- Core: a real writer behind the existing `Tagger` trait, covering what the app actually files — FLAC (Vorbis
  comments), MP3 (ID3v2.4), and the MME/RIFF case the deferral named. Discogs data overwrites the tags; the cover is
  written into the file when the user asked for it.
- Tests write to a temp directory and read the bytes back with a parser, so nothing depends on the user's library.
- **Done when:** `tags_written_from_discogs_data_read_back`, `the_cover_is_embedded_when_asked`,
  `an_unsupported_format_is_left_alone_without_failing` pass.

### M6-U5. The live Diagnostics page (draft 09)

- Store: an `activity_log` table (area, level, message, at) written by the app's own events, trimmed on a rolling
  window, and a batch read model over the job queue (what a wave is doing, how many it has done).
- Core: the counters the draft's header shows — searching, waiting for a slot, downloading, queued at a peer, stopped
  in the last hour, peers being skipped — read from the queue and the peer tables.
- Vue: the page the draft describes: the summary line, batches with their progress and a cancel per batch, the two
  search slots, and "What happened" with its area/level filters. The doctor's checks stay on the page too, below,
  since both are diagnostics.
- **Done when:** `activity_is_recorded_and_filtered`, `the_batch_read_model_counts_a_wave`,
  Vue "shows the running batches and the two search slots" and "filters what happened by area and level" pass, and
  row 15.1's parity gap is closed.

### M6-U6. Packaging for both targets

- `rebuild/src-tauri/tauri.conf.json` gets `bundle.active: true` with the per-target sidecars as `externalBin`:
  `dist/slskd-<target>/` and `dist/ffmpeg-<target>/`, exactly as today's app does it, because a shared folder is
  whichever platform built last.
- `rebuild/scripts/fetch-slskd.sh` grows a `fetch-ffmpeg.sh` sibling, and `verify-release-target` moves into the
  rebuild with its magic-number check, so a Mach-O binary inside the Windows bundle fails the build rather than the
  user.
- `just dist:mac` / `just dist:win` / `just dist:mac:archive` mirror the legacy scripts, including the Drive sync.
- **Done when:** `yarn verify:release`'s equivalent (`just verify-release`) passes, a packaged macOS build boots and
  answers, and the Windows payload's sidecars pass the magic-number check.

### M6-U7. Packaged smoke on both targets

- A `verify-packaged-boot` equivalent for the rebuild: launch the built app, wait for the store to open and the engine
  to report, then exit cleanly. On Windows, the packaged payload is inspected (binaries, sidecars, magic numbers)
  even when the box cannot run it.
- **Done when:** rows 2.4 (ffmpeg bundled, nothing to install) and 2.5 (unsigned builds with data in the platform
  folder) are covered by a passing packaged-smoke run recorded with its output.

### M6-U8. Repository restructure and cut-over

- Today's app moves to `legacy/` (kept for one release so a user can go back) and `rebuild/` becomes the repository
  root: its `justfile` gains the recipes the root had, its `AGENTS.md` becomes the root one, and the root keeps a
  pointer while both exist.
- The hooks and rules dispatch by path as KTD1 promised, and are simplified once there is only one app.
- **Done when:** `just check` runs from the repository root, the Electron app is gone from the tree (or under
  `legacy/`), and a fresh clone builds with the new layout.

### M6-U9. The queue-timeout ladder and the release-level failure invariant (two M3 deferrals)

The two rows M3 left without a home, and they share a cause: both are about what happens after every source is spent.

- Core: `transfer_queue_wait_minutes` exists as a setting in today's app and was never ported. A transfer that has
  waited longer than that at a peer is abandoned and the track moves to the next source, recorded against the peer so
  it ranks lower (which feeds M6-U2's reputation).
- Invariant: a property test over `decide` — a release fails only when **no** source remains for any wanted track, and
  never while one does. This is the one row the milestone table left explicitly deferred, and it belongs in the
  property suite beside the others.
- **Done when:** `a_transfer_that_waited_too_long_moves_to_the_next_source`,
  `a_release_fails_only_when_no_source_remains` (property) pass, and rows 9.2 and 9.3 are covered.

### M6-U10. Transfer speed and progress (row 6.1's remainder)

- Core: the transfer monitor already records bytes; this adds a windowed rate per transfer and an overall rate the
  page can show, computed from the telemetry table rather than held in memory, so a restart does not lose the line.
- Vue: the Transfers page shows speed and remaining bytes per active transfer, and the aggregate at the top.
- **Done when:** `the_rate_is_measured_over_a_window`, Vue "shows the speed of each active transfer" pass, and row 6.1
  is covered in full.

### M6-U11. The density toggle (row 4.5)

- Vue: the list's row density (comfortable/compact) as a display preference, remembered locally, with the row
  grammar unchanged in both.
- **Done when:** Vue "toggles the list density and remembers it" passes and row 4.5 is covered.

### M6-U12. Traceability completion and the M6 review

- Every row `covered` with a passing named test; `rebuild/docs/2026-11-19-m6-review.md` records what landed, what
  was consciously dropped (with the decision that dropped it), and the acceptance run.
- **Done when:** no row anywhere in `traceability.md` reads `planned` or `deferred`, the review exists, and the plan
  marks M6 closed.

**M6 exit:** the acceptance list — every Step 1 story covered by a passing test; a user with today's `app.db` launches,
accepts migration, and finds collection, library links, settings and secrets in place; `just verify-release` green on
both targets; the repository restructured.

---

## Risks

- **Scope creep from parity.** Today's app has many small behaviors. Mitigation: the traceability table is the scope; anything not in it is a conscious addition or a conscious drop.
- **slskd sidecar on macOS** (signing, lifecycle, ports). Mitigation: M2 spike first, external-instance mode as fallback.
- **Observation throughput through `handle`.** Mitigation: M3 benchmark and stop condition; the monitor can coalesce observations per release per tick.
- **Two apps in parallel for a long time, in one repository.** Mitigation: today's app gets fixes only; hooks and rules dispatch by path so each app's checks and guidance stay separate; no imports across `rebuild/` and the rest.
- **Windows in the same milestone as macOS** widens M6. Mitigation: per-target sidecars and the magic-number check from today's build are reused; a cross-built Windows package with the target check is produced from M2 onward (as `yarn dist:win` does today), so surprises surface early, not in M6.
- **Migration fidelity.** Mitigation: fixtures generated from today's app by script, assertions through the new views.

## Decisions (2026-11-17)

- Rebuild lives in `rebuild/` in this repository (KTD1).
- Windows ships with macOS in M6.
- Design pass right after M0, before any UI work.

## Open Questions

- Confirm the primitive list once the design-system doc is drafted (milestone D).
- Whether the bundled slskd version offers push notifications that could replace polling (M2 spike).
