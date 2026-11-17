---
date: 2026-11-17
topic: rust-tauri-rebuild-testing
status: brainstorm
related:
  - 2026-11-17-architecture-brainstorm.md
  - 2026-11-17-rust-tauri-rebuild-brainstorm.md
---

# Testing — audit of today's suite and design for the rebuild

Goal: decide **how the rebuild is tested** before planning starts. The test shape follows from the architecture: a pure `decide`, one `handle` per release, a durable SQLite job queue, fakes only at out-of-process boundaries (see [architecture brainstorm](2026-11-17-architecture-brainstorm.md)).

---

## Part A — Today's suite, measured

Measured on 2026-11-17 on the current checkout (Node 26, `yarn test`, two runs).

| Measure | Value |
|---------|-------|
| Test files | 105 (`tests/*.test.ts`), ~19,000 lines including helpers |
| Test cases | ~900 |
| Full suite duration | 25–35 s, parallel |
| `yarn test:critical` | 3 files, **15 tests**, under 1 s |
| Result on this machine | **56 failures in 9 files**, identical on both runs |
| Raw SQL in tests | **682** `prepare`/`exec` calls in 67 files |
| Files importing `db/schema.ts` | 74 |
| Files using real sleeps or wall-clock waits | 22 (fake clock: 9) |
| Test files about repairs, recovery, migrations | 14 |
| Vue component tests | 0 (5 files test pure web helpers: theme, query, route) |
| End-to-end or visual tests | 0 (only `verify-packaged-boot` smoke at release time) |
| Tests against a real slskd | 0 |

### What works and must survive

- **Real SQLite in tests.** No database mocks; in-memory DBs make every test independent and fast. Keep.
- **Fakes at the network boundary.** `fake-slskd.ts` is an HTTP server speaking slskd's API, `fake-discogs.ts` replaces the Discogs client. Nothing in tests touches the internet. Keep.
- **Dependency injection through `BuildAppOptions`.** The idea is right; the defaults are the problem (T1).
- **Fixture rule:** assert on properties derived from `collection.csv`, not literal counts. Keep the spirit.
- **Parallel, isolated files.** No shared state between test files. Keep.
- **Scenario-shaped tests** like `retry-escalation-pipeline` (exhaust → tracklist → hunt → missing tracks) are the most valuable tests in the repo: they describe user-visible behavior, not internals.

### Defects

**T1 — The suite depends on the machine it runs on (56 red tests today).** Every one of the 56 failures has the same cause: `createDownloadService` reads free space with real `statfs` unless a test passes `freeSpace`. This Mac has 46 GB free and the guard keeps 50 GB, so every test that forgot to inject the reader refuses to queue. The critical tests pass only because they inject it. The pre-commit hook therefore runs 15 green tests while the full suite is red, and nobody notices. Root cause: **production adapters are the default**, and tests must opt out of each one by hand. Any new real-I/O default (volume reachability, ffmpeg, clock) creates the same trap.

**T2 — Tests arrange state with SQL, so they encode the schema and can build impossible states.** 682 raw statements insert rows directly into `releases`, `downloads`, `candidates`… Consequences:
- A schema change breaks dozens of unrelated tests; the tests resist exactly the refactors they should protect.
- Tests can create states the app can never reach (e.g. a `downloads` row in `queued` with no batch), and code then gets written to handle them. That is how repair modules accumulate: 14 test files exercise repairs and recoveries for states the rebuild intends to make unreachable.
- None of this code can be ported to Rust; only the scenarios can.

**T3 — Real time drives behavior.** The fake slskd advances transfers by wall-clock milliseconds (`startAfterMs`, `inProgressMs`), and 22 files `sleep`. Two `auto-hunt` tests time out at 5 s in this run. A commit literally named `fix: tests flakky` exists. Timing-based tests are slow when generous and flaky when tight.

**T4 — Every test wires the app by hand, differently.** `critical-paths` builds the app, the batch runner, the download service and the slskd client separately, and has to pass `freeSpace` to *both* the app and the service. `retry-harness.ts` is one "production-shaped stack"; other files assemble other subsets. Tests therefore run wirings that production never runs, and a collaborator added in `server.ts` is silently missing from most tests.

**T5 — The pre-commit gate is too narrow to mean "safe".** 15 tests cover import/list, one search → download → library path, and retry escalation. Failover, filing, volume outage, disk guard, duplicates and the inbox lanes are only in the full suite, which is currently red (T1).

**T6 — The frontend is untested.** No component, composable or page tests. The riskiest frontend behavior today (refetch on every live event, 150 ms debounce in `App.vue`) has no test at all. Web code imports runtime modules from `src/`, so the boundary isn't tested either.

**T7 — The fake slskd is only checked against itself.** State strings like `"Completed, Rejected"` are hand-written in the fake *and* matched in `failure-reason.ts` with ~40 `includes` checks. If slskd changes its wording, fake and code keep agreeing while production breaks. There are no recorded real payloads.

**T8 — Docs drift.** `tests/README.md` and the header of `critical-paths.test.ts` still talk about Redis, which no longer exists.

### Are they useful? Are they sufficient?

- **Useful:** yes, as a **catalog of scenarios and edge cases** learned the hard way (peer offline, slskd 404 debounce, volume unmount, below-floor escalation, size mismatches). That knowledge is worth porting.
- **Sufficient:** no. Green means "the 15 tests passed", not "the app works". Large areas (UI, real slskd wording, crash recovery of jobs, packaged app beyond `/health`) have nothing.
- **Portable:** no. Because of T2 and T4, the test *code* is tied to today's schema and wiring. The rebuild ports **scenarios**, rewritten against the new harness, not files.

---

## Part B — Principles for the rebuild

1. **Test the shape the architecture gives us.** Rules live in a pure `decide`, so most behavior is tested as plain data in, data out, with no database, no async, no fakes.
2. **Arrange through behavior, never through SQL.** Integration tests reach a state by feeding inputs (commands and observations) through `handle`. Impossible states can't be arranged, so no code is written for them. Raw SQL is allowed in exactly two places: store tests (the claim query, migrations) and legacy-import tests.
3. **No real I/O by default.** The only place that constructs real adapters (slskd HTTP, filesystem, `statfs`, ffmpeg, keychain, system clock) is `src-tauri`'s `main`. Tests construct the app through one harness whose defaults are all fakes. T1 becomes impossible by construction.
4. **No wall-clock time in tests.** Time is a `Clock` port; the job runner can be stepped; the fake slskd is scripted by steps, not milliseconds. `sleep` in a test is a CI failure.
5. **One wiring.** `core::App::build(deps)` is the same function for Tauri and tests. Tests only vary `deps`.
6. **Invariants over examples where it matters.** The rebuild's promises ("one file per track", "state never goes backwards", "every change notifies the UI") are checked by property tests over random input sequences, not only by hand-picked examples.
7. **Fakes are held to the real thing.** Each fake has a contract suite that also runs against the real dependency (slskd in Docker), on demand and nightly.
8. **The look is a formalized design system, not a pixel target.** Some screens and workflows change in the rebuild (tracklists, expandable Hunt rows, palette search), so pixel parity with today's pages isn't the goal. Today's tokens and macOS-native styling are formalized into tokens + primitives in a dedicated design pass; a lint rule keeps pages on them.
9. **Green must mean shippable.** The default `check` command runs the whole fast suite (no separate "critical" subset that hides red tests), and it must stay under a time budget.

---

## Part C — The test layers

```mermaid
flowchart TB
  subgraph fast["Every commit (target: under 30 s total)"]
    D["1. Domain: decide tables + properties<br/>crates/domain, pure"]
    S["2. Store: claim query, migrations<br/>real SQLite"]
    W["3. Scenarios: World harness<br/>core + fakes + stepped jobs"]
    I["4. IPC contract: bindings fresh,<br/>notice map exhaustive"]
    F["5. Frontend: components + composables<br/>Vitest, typed IPC mock"]
  end
  subgraph slow["Nightly / before release"]
    C["6. Contract: fake slskd vs real slskd<br/>(Docker)"]
    L["8. Legacy migration: real old app.db<br/>fixtures"]
    P["9. Packaged smoke: launch .app,<br/>core ready, sidecar up"]
  end
```

### 1. Domain — `decide` tables and invariants (`crates/domain`)

Most behavior lives here, so most tests do too. Each test is: a release state, one input, the expected decision (new state, jobs, peer signals, history).

```rust
#[test]
fn stalled_track_fails_over_to_next_source_above_floor() {
    let release = ReleaseBuilder::hunted("Artist - Album")
        .tracks(9)
        .source("alice", Tier::Flac, covers(1..=9))
        .source("bob", Tier::Mp3_320, covers(1..=9))
        .downloading(track(3), from("alice"))
        .build();

    let d = decide(&release, Input::TransferStalled { track: track(3), peer: "alice".into() }, &ctx());

    assert_eq!(d.jobs, vec![JobPayload::RequestTransfers { track: track(3), peer: "bob".into() }]);
    assert!(d.history.contains(&History::FailedOver { track: track(3), from: "alice".into(), to: "bob".into() }));
}
```

- **Builders validate.** `ReleaseBuilder::build()` calls the same `Release::check_invariants()` used in production debug assertions and in property tests. A builder can't produce a state `decide` could never produce, so domain tests keep principle 2 even without a database.
- **Coverage by enumeration, not by percentage.** A small test asserts that every `Input` and every `JobPayload` variant appears in at least one table test (a `match` with no wildcard in a test helper, so adding a variant fails to compile until it's covered).
- **Property tests** (`proptest`): generate random sequences of valid inputs (user commands interleaved with slskd observations: offline, queued, stalled, rejected, completed with wrong size, file checked, file filed) and check after every step:
  - at most one filed file and at most one active transfer per track (P9);
  - a track the user unticked is never queued (P5);
  - nothing below the floor is queued automatically (escalation rule);
  - a track that is filed never goes back to missing except by an explicit user action (reassign, untick-and-delete);
  - every decision that changes state produces history;
  - the rollup label is a pure function of track states (B6).

  This is what replaces today's 14 repair and recovery test files: instead of testing that bad states get repaired, prove they can't be reached.
- **Golden tables ported from today:** acquisition rank, search scoring, normalization, track key, size/duration check (S2), failure-reason mapping (A5). These are pure today too and port almost one-to-one, as data tables.
- **User-facing text** (failure wording, rollup labels like "In library · 7/9, hunting 2") uses `insta` snapshots. Only text, never whole state dumps: snapshotting state rubber-stamps whatever the code currently does.

### 2. Store — real SQLite, the only place SQL is asserted

- **Claim query** (the heart of B5), as table tests on a temp-file database: priority order (user > auto > background), `serial_key` ordering (and the absence of per-release blocking, so P8 track searches run alongside transfers), `run_after`, S11 window (automatic jobs wait outside the window, user jobs don't), lease expiry, dedupe keys.
- **Crash recovery**: start a job, drop the runner without completing it (simulated crash), restart, assert the lease expires and the job runs again, and that running it twice is harmless (idempotent effect). R1 in the architecture review was a crash hole; this is the test that keeps it closed.
- **Transaction atomicity**: inject a failure between "save release" and "enqueue jobs" and assert neither is visible.
- **Migrations**: fresh schema equals "all migrations applied in order"; each migration upgrades a database produced by the previous version.

### 3. Scenarios — the `World` harness (`crates/core/tests`)

Whole user journeys through the real `core` (real `handle`, real job queue, real SQLite, real ranking) with fakes only for slskd, Discogs, filesystem/volumes, ffmpeg/tagger and clock.

```rust
#[test]
fn partial_album_hunts_missing_tracks_then_completes_from_another_release() {
    let mut w = World::new();                      // every port is a fake; no real I/O possible
    let r = w.discogs.release("Artist - Album").tracks(9).in_collection();
    w.sync_collection();

    w.slskd.peer("alice").shares_album(&r, tracks(1..=7), Tier::Flac);
    w.slskd.peer("bob").shares_track_on_other_release(&r, track(8), Tier::Flac);

    w.user().hunt(&r);
    w.run_until_idle();                            // runs jobs until the queue is empty or only future jobs remain

    assert_eq!(w.view(&r).label, "In library · 8/9, hunting 1");
    w.advance(days(1));                            // moves the fake clock; due retries become claimable
    w.run_until_idle();
    assert!(w.history(&r).contains_kind(HistoryKind::TrackSearchStarted));
}
```

- **Stepped execution.** In tests the job runner doesn't spawn background tasks; `run_until_idle()` claims and runs jobs one at a time, deterministically. `advance(d)` moves the fake clock. No `sleep`, no `tokio::time::pause` needed for logic tests (`pause` stays for the slskd HTTP adapter's own timeout tests).
- **Scripted fake slskd.** Peers are described by behavior (`offline`, `queues_for(steps)`, `stalls_after(bytes)`, `rejects_non_sharers`, `sends_truncated_file`), advanced by the runner's steps, not by milliseconds. In-process (implements the `Slskd` port) for scenarios; the HTTP-level fake lives only in the adapter tests (layer 6).
- **Assert on what the user sees.** `w.view(&r)` returns the same DTO the frontend receives over IPC; `w.notices()` returns the notices sent. Scenarios don't query tables.
- **"Every change notifies" is checked for free.** The harness asserts after each `handle` commit that exactly one `ReleaseChanged` notice was sent for that release. This turns today's hand-enforced `emitChange` rule (AGENTS.md) into a harness invariant.
- **Scenario catalog** (first pass, from the Step 1 stories and today's suite): onboarding and first sync; hunt → full album; hunt → partial → track searches (P8); failover on stall, queue limit, offline peer; refusal from a peer that wants sharers (S4b); truncated file → failover + reputation hit (S2/S7); duplicate gate on retry and on mix (P9); uncertain match → reassign; better source replaces filed track; below-floor only → Needs you, hunting continues; volume unmounted mid-download → nothing marked failed → remount heals; disk guard blocks queueing; slskd engine down → jobs wait → engine up resumes; schedule window closes with transfers running (S11); app restart mid-hunt resumes from the queue; manual search pick → "Other" release → filed (P6); retag and rename library (P10).

### 4. IPC contract

- `tauri-specta` regenerates TypeScript bindings in CI; the job fails if the generated file differs from the committed one. Rust and TS can't drift.
- Tauri commands are thin; their logic is tested in layer 3. A handful of tests call command functions directly to check error mapping (typed errors → frontend error codes).
- The frontend `notice → query keys` map is typed `satisfies Record<Notice["kind"], …>`, so a new notice kind doesn't compile until it's mapped. No runtime test needed for completeness; one test checks a notice actually invalidates the right Vue Query keys.

### 5. Frontend — Vitest + Vue Test Utils + typed IPC mock

- The generated bindings are the only way the UI talks to the backend, so tests replace one module (`shared/ipc`) with a typed mock. A wrong mock shape is a type error.
- Test **features**, not leaf components: "Hunt row expands to show tracks", "release page reassigns a file", "⌘K offers Search Soulseek for… when nothing matches", "Needs you shows Not found yet as informational". Query with Testing Library–style selectors (roles, labels), not CSS classes.
- Composables (`useReleaseList`, `useNotices`) tested in isolation with a fake notice stream.
- Pure helpers (formatting, query parsing, route parsing) keep today's style; today's `web-query`, `web-route`, `web-theme` tests port almost as is.

### 6. Contract tests — keeping the fakes honest (nightly, on demand)

- One contract suite per fake, written once, run against **both** the fake and the real dependency:
  - **slskd**: a pinned slskd version in Docker, two instances talking to each other on a private network (one shares a tiny fixture library of generated silent FLAC/MP3 files). Checks search result shape, transfer state strings, cancel, 404 on unknown batch, rejection wording.
  - **Discogs**: recorded responses (collection page, wantlist page, release with tracklist, rate-limit 429) replayed from fixtures; a manual job refreshes recordings with a real token.
- **Recorded payloads** from the real slskd feed the adapter's parser tests, including the failure-reason mapping. When slskd is upgraded, the contract job is the gate.
- Not in the commit gate: Docker is slow and the fake already covers the logic. The job runs nightly and before every release build.

### 7. Design system — formalized from today's tokens, guarded by lint (decided 2026-11-17)

Some UI and workflows change with the rebuild, so the target isn't "same pixels as today" but "same design language, made explicit". Today's styling is a good base: 163 CSS custom properties in `tokens.css`, about 980 `var(--…)` uses, only 2 raw color literals outside the token file. What's missing is the layer between tokens and pages: buttons, pills, rows, sections and toolbars are styled inside large shared stylesheets (`styles.css` 821 lines, `macos-native.css` 637, `shell.css` 437) instead of being components.

- **Tokens as a single typed source.** Color, spacing, type, radius, elevation, motion, light and dark, defined once and emitted as CSS custom properties. Pages and features never use raw values.
- **Primitives in `web/src/shared/ui`.** A small set extracted from today's look (`Button`, `IconButton`, `StatusPill`, `TierPill`, `Row`, `Section`, `Toolbar`, `Sheet`, `Popover`, `EmptyState`, `Skeleton`…), each owning its CSS. Features compose primitives; feature CSS is layout only.
- **Specified in a formal pass, written down.** A design-system doc lists every token (name, value, light and dark, where it's used) and every primitive (purpose, props, states). No gallery tool: the doc and the code are the reference.
- **Primitive behavior is tested like any component** (layer 5): states and props (disabled, selected, loading, tier) render the right roles and classes.
- **Lint guard.** Stylelint forbids raw colors, spacing and font sizes outside the tokens file, so the system can't erode one hex value at a time. Runs in `just check`.
- **No screenshot tests.** Not worth the baseline churn for a single-user app whose look is guarded by tokens + primitives + lint.

The formal design pass (token naming, primitive list, which of today's styles become which primitive) is its own step before the frontend milestone; this doc only fixes how it's guarded.

### 8. Legacy migration (`core/legacy`)

- Fixtures: a few `app.db` files produced by **today's** app from scripted scenarios (small collection, mid-hunt with active downloads, failed releases, library with duplicates), anonymized. Generated by a script so they can be refreshed, not hand-edited.
- Assert on the migrated result through the new app's views (counts per state, filed tracks linked, settings carried over, secrets moved to keychain), plus `insta` snapshots of the migration report shown to the user.

### 9. Packaged smoke (release gate)

- Same intent as today's `verify-packaged-boot`: launch the built `.app`, wait for a "core ready" signal (log line or a debug-only command), check the slskd sidecar answers, quit. Fails the release if it doesn't within a time budget.
- **To verify in planning:** full WebDriver end-to-end tests of the Tauri window are not available on macOS (`tauri-driver` supports Linux and Windows webviews). That's why UI flows are covered by layer 5 (Vue feature tests with the typed IPC mock), and the packaged app only by this smoke.

---

## Part D — Wiring and commands

| Command | Runs | Budget |
|---------|------|--------|
| `just check` (pre-commit hook and CI) | `cargo nextest run` (domain + store + scenarios), `cargo clippy`, `vue-tsc`, `vitest run`, bindings freshness, file-size guardrail, "no sleep in tests" lint | under 30 s warm |
| `just test-contract` | slskd Docker contract suite, Discogs replay | minutes, nightly |
| `just verify-release` | `check` + contract + legacy fixtures + packaged smoke | pre-release |

- **No "critical" subset.** If the full fast suite fits in 30 s, the hook runs all of it. A test too slow for the hook moves to a nightly layer explicitly; it doesn't get skipped silently.
- **Flaky policy:** a flaky test is a bug in the test or in the code, fixed or deleted the same week. No retries in CI.
- **Coverage numbers aren't targets.** The enumeration test (every input and effect covered), the property suite and the scenario catalog are the coverage contract. `cargo-mutants` on `crates/domain` occasionally, to find assertions that don't assert anything.
- **Tooling:** `cargo-nextest` (parallel, per-test isolation), `proptest`, `insta`, `tempfile`; Vitest, `@vue/test-utils`, `@testing-library/vue`, Stylelint. No mocking framework on the Rust side; fakes are small hand-written structs implementing the ports.

```
crates/domain/src/**            # unit + table tests next to the code (#[cfg(test)])
crates/domain/tests/properties.rs
crates/core/src/store/**        # claim query, migrations tests next to the code
crates/core/tests/scenarios/    # one file per journey, using World
crates/testkit/                 # World, fake slskd/discogs/fs/clock/tagger, builders (a crate, so `just scratch` can reuse the fakes)
crates/core/tests/contract/     # shared contract suites (fake + real)
crates/core/tests/legacy/       # old app.db fixtures + generator script
web/src/**/*.test.ts            # feature, composable and helper tests next to the code
web/src/shared/ui/**            # primitives + their tests
```

---

## Part E — Porting today's suite

Today's 105 files are triaged by **what they teach**, not ported line by line:

| Today | Becomes | Examples |
|-------|---------|----------|
| Pure function tests | Domain golden tables, almost one-to-one | `acquire-rank`, `search-scoring`, `normalize`, `track-key`, `album-coverage`, `credited-variant`, `user-facing-failure`, `search-failure-presentation` |
| Pipeline and journey tests | Scenarios in the `World` harness | `critical-paths`, `retry-escalation-*`, `downloads`, `switch-candidate`, `mix-download`, `gap-*`, `auto-hunt`, `volume-outage`, `disk-guard-downloads`, `download-no-duplicates` |
| Route tests (`app.inject`) | A few IPC command tests; the rest is covered by scenarios | `releases-api`, `views-and-settings`, `settings-and-setup` |
| Repair and recovery tests | **Deleted**, replaced by invariants (layer 1) and crash tests (layer 2) | `tracklist-repair`, `library-root-repair`, `recover-stuck-searches`, `enqueue-recovery`, `failed-pick-recovery`, `reconcile-completed`, `batch-404-debounce` (the debounce itself moves into the slskd adapter tests) |
| Features dropped in the rebuild | **Deleted** | `import` (CSV, P1), `hedge-downloads`, `redis-migration`, `live-events`, `live-socket` (journal, R5), `electron-restart`, `web-pages-served` |
| Web helper tests | Ported to `web/src/**` | `web-query`, `web-route`, `web-theme`, `list-sort` |
| Platform and packaging | Adapter tests + packaged smoke | `windows-portability`, `packaged-data-dir`, `slskd-runtime`, `listen-port-probe` |

The triage table is filled in exhaustively, one row per file, as the first task of the plan, so no learned edge case is lost.

---

## Part F — Fixing today's suite (not now)

**Decided 2026-11-17: leave today's suite as is** until the rebuild replaces it. For the record, the two cheap fixes if it's ever needed:
- **T1:** default `freeSpace` in tests to a fixed generous answer (a shared test helper that builds the download service), so tests stop reading this Mac's disk. This turns the 56 red tests green without touching production behavior.
- **T8:** remove the Redis mentions from `tests/README.md` and `critical-paths.test.ts`.

---

## Decisions (2026-11-17)

| Topic | Decision |
|-------|----------|
| Commit gate | **Whole fast suite on every commit**, no "critical" subset; the suite must stay under ~30 s warm. |
| Keeping fakes honest | **Nightly contract tests against a real slskd in Docker**, plus recorded real payloads for the adapter's parser tests. |
| Visual testing | **No pixel parity, no gallery tool, no screenshot tests.** A formal design pass turns today's tokens and look into documented tokens + primitives; stylelint keeps pages on them. Design pass comes before the frontend milestone. |
| Today's red suite | **Not fixed now**; left until the rebuild replaces it. |

## Open questions

- Confirm that WebDriver end-to-end tests of a Tauri window aren't possible on macOS (planning).
