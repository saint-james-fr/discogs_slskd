---
date: 2026-11-17
topic: rebuild-architecture
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
status: draft
---

# Rebuild architecture — Steps 2 and 3

How the Rust / Tauri / Vue rebuild should be structured, based on (1) measured defects in the current code and (2) the product decisions of Step 1 (P4–P11, S2–S11). Goal: **modular and clean, using proven patterns, but no more machinery than a single-user desktop app with well-defined roles needs.**

---

## Part A — Defects in the current architecture

Measured on the current tree (153 source files, ~46k lines including web).

### A1. No owner for state: status is written from everywhere

- `releases.status` is written from **9 files** (search, batch runner, settle, queue, cancel, stuck recovery, remove-from-search, escalation, schema repairs).
- `downloads.state` is written from **8 files** (queue, finalize, cleanup, reconcile, poll, repoint, hedge, heal).
- There is no state machine: any module can set any status. Legal transitions exist only as conventions and SQL guards (e.g. `rejected_at IS NULL` so a repeated poll doesn't re-emit).

**Consequence:** a whole family of code exists to repair inconsistent states after the fact: `startup-repairs`, `recover-stuck-searches`, `reconcile-completed`, `heal-volume-outage`, `root-repair`, `repoint-root`, deferred schema repairs, and `library/cleanup.ts` (913 lines). Repairs are a symptom, not a feature.

### A2. The download poll is a god loop

`pollDownloads` (every 3 s) does, in one pass: read slskd batches, map states, write telemetry, expire stale transfers, resolve hedge pairs, remove superseded files, cover failed rows, cover completed rows, re-settle failed releases, start hedges, then for **every** in-progress release: settle, fail over, and kick off cover art and tags. Each step **re-derives** what to do by re-reading the database, instead of reacting to what changed. Module-level mutable state (`pausedLastPoll`, 404 debounce counters) lives next to it.

**Consequence:** cost grows with the number of in-flight releases, behavior depends on step order, and every new feature (hedge, volume gate, escalation) adds another step and another guard.

### A3. Orchestration by callback wiring

`src/server.ts` builds runners as nullable `let` variables that reference each other (`getRunner: () => batchRunner`). Behavior is chained through hooks: when a batch completes, it calls auto-hunt sweep, auto-hunt top-up, gap scout idle tick and backlog auto-queue. Each download-poll tick calls auto-hunt, gap scout and backlog again. `onAutoRetryExhausted` triggers escalation searches.

**Consequence:** "what happens when X finishes" is spread across `server.ts` and five modules. Hard to test in isolation, easy to double-trigger, and the startup order matters (deferred repairs, then recover, then resume, then poll).

### A4. Five overlapping job mechanisms

Search batches (`batches` tables + in-memory queue), bulk jobs (`bulk_jobs` tables + pacing timer), auto-retry (timer inside the poll), gap scout (idle scheduler), escalation (hook-driven). Each has its own persistence, its own recovery-after-restart code and its own cancel semantics.

### A5. Typed facts carried as strings

- Failures are classified by **parsing message text**: `failure-reason.ts` has ~40 `text.includes(...)` checks (e.g. `"fetch failed"`, `"appears to be offline"`, `"refused the transfer"`).
- The Needs-you lanes, retry eligibility and UI wording all depend on that parsing. Changing a message string changes behavior.

### A6. Live updates enforced by convention, and too coarse

- "Every write must call `emitChange` after commit" is a **rule in AGENTS.md**, not something the code guarantees. A forgotten emit is a silent UI bug.
- `emitChange` and the cached-read invalidators are **global mutable singletons**.
- Events carry ids only. The shell (`App.vue`) subscribes to every kind and, on any change, refetches the queue and live lists (debounced 150 ms, max wait 500 ms). During downloads the poll emits every 3 s, so the UI refetches large lists continuously. **Read caches** were added in `list-releases.ts` to compensate, with their own invalidation hooks.

### A7. Expensive reads computed on every request

Album coverage is recomputed by fuzzy-matching library file names against the tracklist on each list read (`coverTracklist`, with LRU caches on the keys). `list-releases.ts` is 1,595 lines. The derived data (coverage, lane membership, next action) has no stored representation.

### A8. God modules at both ends

- `src/app.ts`: 2,125 lines, ~72 routes, hand-written parsing/validation (`parsePositiveIntParam`, `parseDecades`…).
- `web/src/App.vue`: 3,236 lines (routing, list loading, live handling, selection, bulk actions); `ReleasePanel.vue` 2,408; `SettingsPanel.vue` 1,938.
- `web` imports types straight from `src/` paths; there's no API contract.

### A9. Configuration split with restart rules

`.env` (boot), `settings` table (read at use time) and runtime config built once at boot coexist. Some settings apply immediately, some on restart, some on engine restart. The README needs a table to explain it.

### A10. Single-threaded runtime under heavy work

Synchronous SQLite on the Node event loop: startup repairs "block the Node thread", so health/HTML requests are deferred with `setImmediate`, and list reads needed caching to stay responsive.

### What works well and must be kept

- slskd access behind one client with a fake for tests.
- SQLite as the only store (no daemon).
- Live journal with replay/resync on reconnect.
- Volume-reachability gate before declaring files missing.
- Acquisition rank and transcode heuristics (domain knowledge worth porting as-is, with golden tests).
- Dependency injection of collaborators for tests (`BuildAppOptions`).

---

## Part B — Target architecture

### B1. Shape: a modular monolith in one process

```
┌──────────────────────────── Tauri app (one process) ────────────────────────────┐
│                                                                                  │
│  Vue webview  ◄── typed IPC (commands + queries) ──►  API layer (thin)           │
│               ◄── typed event stream ─────────────                               │
│                                                        │                         │
│                                         ┌──────────────▼──────────────┐          │
│                                         │  release::handle()          │          │
│                                         │  + queries (plain functions)│          │
│                                         └───┬──────────────┬──────────┘          │
│                                             │              │                     │
│                               ┌─────────────▼───┐   ┌──────▼─────────┐           │
│                               │ Domain (pure)   │   │ Job runtime    │           │
│                               │ state machines, │   │ durable queue, │           │
│                               │ ranking, rules  │   │ workers, sched │           │
│                               └─────────────────┘   └──────┬─────────┘           │
│                                                            │                     │
│        ┌───────────────┬───────────────┬──────────────┬────▼────────┐            │
│        │ SQLite store  │ slskd gateway │ Discogs      │ Library fs, │            │
│        │ (schema, jobs,│ (HTTP, monitor│ gateway      │ tags, ffmpeg│            │
│        │  history)     │  engine)      │ (rate limit) │             │            │
│        └───────────────┴───────┬───────┴──────────────┴─────────────┘            │
└────────────────────────────────┼─────────────────────────────────────────────────┘
                                 ▼
                         slskd (sidecar process)
```

Pattern: **functional core, imperative shell** inside a modular monolith. The domain is a pure `decide` function; the shell (`handle` + jobs) does all I/O. Traits only for out-of-process systems. No microservices, no message broker, no ORM.

### B2. Domain model: one aggregate per release (P5)

The **Release aggregate** is the only owner of acquisition state. It contains the release, its tracks, its known sources and its transfers, and it's always loaded, decided on and saved **as a whole** (a release has ~10 tracks, so this is cheap).

| Part of the aggregate | Owns | State |
|--------|------|-------|
| **Release** (root) | Discogs metadata, scope (Collection / Wantlist / Other), remembered query (S8) | None stored; status is **derived** from tracks. |
| **Track** | Position, title, duration, remembered query | **Intent** `wanted: bool` and **outcome** as one enum: `Missing { attempts, next_try_at, needs_you: Option<NeedsYou> }` · `Filed { file }`. Combinations like "filed and waiting for a retry" can't be expressed. "Searching" / "transferring" are **derived** from active searches and transfers, never stored twice. |
| **Source** | Peer, folder/file, quality tier, size-check verdict, file↔track mapping | `Available` · `Rejected(reason)` |
| **Transfer** | One file from one peer for one track | `Requested` · `QueuedAtPeer { since }` · `InProgress { bytes }` · `Completed` · `Failed(reason)`: data lives in the variant it belongs to. |

States are **enums with data per variant**, not flags plus optional fields (`type-enum-states`). Typestate (`api-typestate`) is deliberately **not** used: these states come from the database and from runtime inputs, so one runtime `match` in `decide` is the honest model. The database mirrors the enums with `CHECK` constraints (B10), so an impossible combination can't be stored either.

Outside the aggregate: **Search** (a job, with its results attached to the release as sources), **Peer** (reputation S7, refuses-non-sharers until S4b), **Settings**.

All rules are one pure function:

```rust
fn decide(release: &Release, input: Input, ctx: &Context) -> Decision

enum Input {                                   // user commands and observations, one enum
    HuntRelease, SetTrackWanted { track: TrackId, wanted: bool }, PickSource { .. }, RetryTrack { .. },
    SearchFinished(Box<SearchResults>),        // boxed: hundreds of files, the other variants are small (mem-box-large-variant)
    TransferObserved { transfer: TransferId, state: TransferState },
    FileChecked { .. }, FileFiled { .. },
}

struct Context { now: Timestamp, settings: Arc<Settings>, peers: PeerSnapshot }   // no clock call inside decide

struct Decision {
    release: Release,                  // new state; the store writes only rows that differ from the loaded copy
    jobs: Vec<JobPayload>,             // I/O to run later, enqueued in the same transaction
    peer_signals: Vec<PeerSignal>,     // reputation and refusal memory (S7, S4b), written in the same transaction
    history: Vec<History>,             // S6
}
```

`Decision` has **one typed field per kind of consequence**, instead of one `Effect` enum mixing "write this row now" with "run this I/O later": jobs and same-transaction writes are different things and the type says so.

The SQL layer persists decisions and never decides. One owner, one function, no repair code (fixes A1).

**Failure reasons are enums** (`PeerOffline`, `PeerRefused { non_sharer: bool }`, `QueueTimeout`, `Stalled`, `TransferLost`, `SizeCheckFailed`, `LibraryWrite`, `EngineUnreachable`…), mapped **once at the slskd adapter boundary** from slskd's transfer state and message. The UI turns the code into wording. This fixes A5.

### B3. One handler for every state change

There is exactly one way to change acquisition state:

```rust
release::handle(release_id, input).await
  sends the request to the writer thread (bounded mpsc + oneshot reply) and awaits the result.
  On the writer thread, in one IMMEDIATE transaction:
    1. load the aggregate
    2. decision = decide(&release, input, &ctx)        // pure, microseconds
    3. write changed rows, enqueue decision.jobs, write peer_signals, append history
    4. commit
  Back on the async side, after commit: send Notice::ReleaseChanged(release_id) to the UI
```

- **The single SQLite writer is the serialization point.** SQLite allows one writer anyway, so `handle` runs load → decide → save inside one write transaction on a dedicated writer thread that owns the write connection. Two `handle` calls can never interleave, for the same release or any other, and no per-release lock map is needed (and no lock is ever held across an `.await`, `async-no-lock-await`). Throughput is far above need: `decide` is pure and a small WAL transaction takes well under a millisecond, against ~70 observations/s at the worst case of 200 transfers polled every 3 s.
- The writer is fed by a **bounded** channel (`async-bounded-channel`): if writes ever back up, callers wait instead of memory growing.

- **User commands** (from the UI) and **observations** (from jobs and the transfer monitor) both go through `handle`. Nothing else writes `tracks`, `sources` or `transfers`.
- **Follow-up work is enqueued in the same transaction** as the state change. A crash can't lose a reaction, and there's no dispatcher to replay (fixes A3 and A6 part 1).
- **The UI notice is derived from the handler itself**, after commit: because every change goes through `handle(release_id, …)`, the notice can't be forgotten. No outbox table, no `emitChange`.
- **Commands and queries are plain async functions** exposed as Tauri commands. No command bus, no mediator, no generic handler registry.

### B4. Reactions are decisions, not subscribers

The "what happens after X" logic lives **inside `decide`**, returned with the new state as jobs, peer signals and history. Examples:

| Input | Decision (inside `decide`) |
|-------|----------------------------|
| `SearchFinished(results)` | Store the results that hold at least one of the release's tracks; a folder that carries none of them is not a source (a search on a common name also returns other albums called that). Rank per wanted track (acquisition rank, S2 filter, S7 reputation, P9 duplicate gate). If the release's "search → transfer" stage is on (P11) or the user asked: job `RequestTransfers`. Wanted tracks with no source: job `TrackSearch` now (P8). |
| `TransferObserved(Failed(reason))` | Mark source rejected; a `PeerSignal` (S7/S4b). Next source → job `RequestTransfers`. None left → track stays `Missing` with `next_try_at` on the backoff ladder; `needs_you` set if only below-floor sources exist. |
| `TransferObserved(Completed)` | Job `FileTrack`. |
| `FileFiled` / `FileChecked(failed)` | Track `Filed`, or source rejected and failover as above. |
| `SetTrackWanted(false)` | Job `CancelTransfers` for that track; its queued jobs are cancelled in the same transaction. |

Global behaviors that aren't about one release are **recurring jobs**, not policies:

- **`AutoPlanner`** (every few minutes while the "collection → search" stage is on, P11): enqueues `ReleaseSearch` for releases in scope that have never been searched, bounded by free search capacity.
- **Missing tracks (P8)** need no component at all: `decide` schedules the next `TrackSearch` / `ReleaseSearch` with `run_after` on the backoff ladder.
- **Schedules (S11)** need no component either: the job claim query skips `auto` and `background` jobs while the window is closed.

Grep `decide` and the job kinds to see all behavior. There are no subscriber registrations to trace (fixes A3).

### B5. One durable job runtime (replaces five mechanisms)

A single `jobs` table in SQLite and a small runtime on Tokio:

| Column | Purpose |
|--------|---------|
| `kind` | `ReleaseSearch`, `TrackSearch`, `RequestTransfers`, `CancelTransfers`, `FileTrack`, `DiscogsSync`, `DiscogsEnrich`, `AutoPlanner`, `RetagLibrary`, `FindDuplicates`… Every slskd / filesystem / Discogs side effect is a job, so all I/O gets the same retry and crash recovery. |
| `release_id` | Nullable. For tracing, cancellation and the release timeline; the observation a job produces goes back through `handle`. **Not** a concurrency rule: P8 needs a release's track searches to run while its downloads are being requested and filed. |
| `serial_key` | Nullable. Jobs sharing a key never run concurrently, set only where order matters on slskd (e.g. `transfer:<track>` so a `CancelTransfers` and the next `RequestTransfers` for the same track can't race). Correctness of state never depends on it: that comes from `handle`. |
| `payload` | JSON serialized from one typed `JobPayload` enum (serde-tagged). Parsed on claim; a payload that doesn't parse (e.g. written by a newer version before a downgrade) fails that job with a typed reason instead of panicking (`api-parse-dont-validate`). |
| `origin` | `user` · `auto` · `background` — priority and schedule gating (S11 applies to `auto` and `background`) |
| `dedupe_key` | e.g. `track-search:123:A2` — enqueuing the same work twice is a no-op (another duplicate source removed, P9) |
| `run_after`, `attempts`, `max_attempts`, `backoff` | Retries and the P8 backoff ladder without timers |
| `state` | `queued · running · done · failed · cancelled` |
| `lease_until` | A crash leaves `running` jobs with an expired lease; they are re-queued on boot. No custom recovery code. |

**Workers** pull by kind with per-kind concurrency: searches share **2 slots** (slskd limit), user-origin first, then auto, then background gap hunting (P8 priority rule). Discogs jobs run through a rate limiter. Filing/tagging run with small parallelism on a blocking pool.

This is the well-known pattern of Oban / Sidekiq / River / Graphile Worker, kept small (a few hundred lines) because there's one process and one database. It replaces batch runner, bulk runner, auto-retry timers, gap scout, escalation and most startup recovery (fixes A4, most of A1's repair code).

**All scheduling rules live in one claim query**, an `UPDATE … RETURNING` run by the writer thread: next job where `state = queued AND run_after <= now AND lease expired-or-null`, kind has a free slot, no running job shares its `serial_key`, and (`origin = user` OR schedule window open), ordered by origin priority then `run_after`. Priorities, ordering where it matters and S11 are three `WHERE`/`ORDER BY` clauses, not three components.

**No polling of the jobs table.** The runner sleeps until either a `tokio::sync::Notify` fires (a transaction enqueued jobs, a job finished and freed a slot, the schedule window opened) or the earliest `run_after` is reached (`sleep_until`, from the same query). Idle, it does nothing.

### B6. Reads computed from indexed rows, not materialized copies

- Track rows carry `wanted`, `outcome`, `filed_file_id`, `needs_you`, `next_try_at`, so a release rollup (wanted / filed / needs-you / active counts) is a **`GROUP BY` over indexed track rows**: about 20k rows for a 2,000-release collection, trivial for SQLite.
- Derived labels (next action, Needs-you lane) come from **one pure Rust function** over that rollup, shared by list and detail queries.
- **No `release_summary` table.** A materialized copy that every writer must keep in sync would bring back the "remember to update it" convention of A6. Materialize only if a measured query needs it.
- FTS5 index over releases and tracks for the palette (P7), kept in sync by **SQLite triggers** (enforced by the database, not by code discipline).

Today's slowness came from fuzzy-matching file names on every read (A7). P5's stored file↔track link removes that cost at the source, so no read caches and no invalidation hooks are needed.

### B7. slskd integration

- **`Slskd` port** with the real HTTP client and `FakeSlskd` for tests and scratch. Ports are held as `Arc<dyn Slskd>` in one `Deps` struct, not as generic parameters: generics would spread `App<S, D, C, F, T>` through every type for no runtime gain (`anti-over-abstraction`), and one dynamic call per network request costs nothing next to the request. Async trait methods use `async-trait` (or native async traits once they're dyn-compatible); `Clock` is a plain sync trait.
- The client handles auth, timeouts, 429 backoff and typed errors (`reqwest` + `tower`/`governor` style retry and rate limit).
- **Parse at the boundary** (`api-parse-dont-validate`): slskd JSON becomes `TransferState`, `SearchResults`, `FailureReason` inside the adapter; nothing past it sees a status string. Same for Discogs: positions become `Position`, durations `Duration`, tracklists a validated `Tracklist`.
- **`TransferMonitor`**: one task that polls slskd's downloads (one request for all transfers rather than one per batch) and **diffs** against the last snapshot. It **never writes**. Each meaningful change becomes an observation sent to `handle(release_id, TransferObserved{…})`, so it's serialized with everything else touching that release. Progress samples (bytes, speed) go straight to the UI as **one** ephemeral `Notice::TransferProgress(Vec<…>)` per poll, not one notice per transfer. Queue and stall timeouts are observations too ("queued at peer for 5 min"). It replaces the god loop (A2): settle, failover and filing become decisions on observations, not steps of a loop.
- **Search execution**: a `ReleaseSearch` / `TrackSearch` job starts a slskd search, polls until complete, then calls `handle(release_id, SearchFinished(results))`.
- **`Engine`**: one type with two variants, `Sidecar` (owns the bundled slskd process, writes its config, restarts it) and `External` (URL + key, can only report health). Both publish their status on a `tokio::sync::watch` channel (`async-watch-latest`: readers want the current value, not every change); the claim query skips job kinds that need slskd while it's down, so work waits instead of failing.
- **`VolumeMonitor`**: publishes volume reachability and free space on a `watch` channel; filing jobs and missing-file judgments pause while offline (today's volume rule, now a runtime gate). `statfs` and reachability probes run in `spawn_blocking` **with a timeout and at most one probe in flight per volume**: today's app once had its main thread parked in `statfs` on a slow volume (comment in `disk-guard.ts`), and a stuck probe must not pile up blocking threads either.
- To investigate during planning: whether the bundled slskd version exposes push notifications (SignalR hubs or event webhooks) that could replace polling. Polling with diffing stays the baseline either way.

### B8. Frontend ↔ backend contract

- **Commands and queries** are Tauri commands with Rust types exported to TypeScript (`specta` / `tauri-specta`). The frontend calls generated, typed functions; it never imports backend source. Validation happens once, in Rust, via types (fixes A8's hand-written parsing).
- **Notices** go to the webview as one generated `Notice` enum:
  - `ReleaseChanged { id }`, `JobsChanged`, `SettingsChanged`, `EngineStatus`, `VolumeStatus` → **query-cache invalidation**, defined in **one frontend module** (`notice → query keys`), not spread across components.
  - `TransferProgress { transfer, bytes, speed }` → patched into the cache directly; no refetch for progress (fixes A6 part 2).
  - **No journal and no replay.** Core and webview live in the same process: the only way to miss notices is a webview reload, which refetches anyway. Today's replay/resync protocol existed for network reconnects that can't happen over IPC.
  - Inside Rust, notices go through a `tokio::sync::broadcast` channel to the Tauri bridge (`async-broadcast-pubsub`). If the bridge ever lags (`RecvError::Lagged`), it sends one `Notice::InvalidateAll` and carries on: one line, not a protocol.
- **Frontend state**: TanStack Vue Query for server state (caching, invalidation, dedupe), Pinia only for UI state (selection, density, palette), Vue Router for routes (matching today's URLs).

### B9. Settings and secrets

- One typed `Settings` struct (serde), stored in SQLite, validated on write.
- Writing settings emits `SettingsChanged`; jobs and `decide` read the current value each time, so **nothing needs a restart** except the slskd sidecar config, which `Engine::Sidecar` applies by restarting the engine itself (fixes A9). The current `Settings` is shared as `Arc<Settings>` behind a `watch` channel; `decide` gets it through `Context`.
- `Settings` is **parsed, not validated** (`api-parse-dont-validate`): the only way to build one is from a write that passed parsing (folders exist, numbers in range), so code that holds a `Settings` never re-checks it.
- Secrets (slskd API key, Discogs token, Soulseek password) in the **OS keychain** (`keyring` crate), never in SQLite or files the webview can read.
- No `.env`: Tauri knows its data directory; ports and paths are settings.

### B10. Persistence

- SQLite via `rusqlite`, **WAL mode**. **One writer thread** (a plain `std::thread`) owns the write connection and runs `handle`, job claims and other writes, fed by a bounded channel with `oneshot` replies. A small **read pool** serves queries through `spawn_blocking`. The async runtime never runs SQLite directly (fixes A10, `async-spawn-blocking`).
- **Types at the database boundary:** `core` maps rows to domain types in explicit functions, one per enum column (`outcome_to_sql` / `outcome_from_sql` and so on), so no other code reads a status as `String` and matches it. `domain` types can't implement `rusqlite`'s `ToSql`/`FromSql` (orphan rule, and `domain` has no I/O dependencies), and a wrapper newtype per column would add types without adding safety. An unknown value read back is a `StoreError::Corrupt`, not a panic. Enum columns carry `CHECK` constraints that mirror the Rust enums (e.g. `outcome = 'filed'` exactly when `filed_file_id IS NOT NULL`), so the database refuses impossible states too.
- Migrations: versioned SQL files (`refinery` or a small runner), run at startup before anything else. No "idempotent ALTER if missing" scattered in code.
- **History (S6)** is a `release_history` table written by `handle` in the same transaction as the decision (compacted after 90 days). Progress samples are never persisted.
- **No repository traits for the store.** The store is a concrete module; tests use real in-memory SQLite. Traits (ports) exist only where tests need a fake for something outside the process: slskd, Discogs, clock, ffmpeg/filesystem.

### B11. Errors, logging, testing

- **Errors that are matched are typed; errors that are only reported use `anyhow`** (`err-thiserror-lib`, `err-anyhow-app`):
  - `thiserror` where code branches on the error: adapter errors (`SlskdError`, `DiscogsError`), `JobError { Retryable | Permanent }` (drives the job's retry), and one `CommandError { code, detail }` exported to TypeScript (the frontend maps `code` to wording).
  - `anyhow` with `.context()` only in `src-tauri` startup and composition, where failures are just reported.
  - `#[source]` on wrapped errors (`err-source-chain`) so logs and the diagnostics bundle show the full chain.
- User-facing text only in the frontend.
- No `#[non_exhaustive]` anywhere: nothing outside the workspace consumes these types, and it would defeat the exhaustive-match lint (`api-non-exhaustive` says internal types don't need it).
- `tracing` spans per job and per command (job id, release id, peer) → readable logs and the diagnostics bundle.
- Lints and agent harness: see the [tooling brainstorm](2026-11-17-tooling-and-agent-harness-brainstorm.md).
- Tests: see the [testing brainstorm](2026-11-17-testing-brainstorm.md). In short: `decide` table tests and property tests in `domain`, real-SQLite tests for the claim query and crash recovery, whole journeys through a `World` harness (fakes for every out-of-process port, fake clock, stepped job runner), typed IPC mock for Vue feature tests, plus nightly contract tests against a real slskd and a lint rule keeping the UI on design tokens and primitives formalized from today's look.

### B12. Code layout

```
crates/
  domain/          # Release aggregate, decide(), ranking, size check, failure reasons — no I/O, no async, no deps beyond serde
  core/
    src/
      release/     # handle(), load/save SQL, rollup + list/detail queries, history
      jobs/        # runtime only: jobs table, claim query, runner, JobPayload
      search/      # ReleaseSearch / TrackSearch job kinds, query memory
      transfer/    # transfer monitor, RequestTransfers / CancelTransfers job kinds
      library/     # FileTrack, tags, renaming, cover art, volume monitor, Settings tools
      collection/  # Discogs client + rate limiter, DiscogsSync / DiscogsEnrich, AutoPlanner
      peers/       # reputation and refusal memory (S7, S4b)
      settings/    # typed Settings, keychain
      engine/      # slskd sidecar | external, status
      slskd/       # HTTP adapter shared by search and transfer: client, parsing, failure reasons
      store/       # writer thread, read pool, migrations (no feature SQL here)
      clock.rs     # Clock port + system clock
      legacy/      # one-off migration from the old app.db (deleted after a few versions)
src-tauri/         # composition root: wiring, Tauri commands/notices, sidecar config
web/
  src/
    app/           # router, layout shell, providers (query client, notice bridge)
    features/      # library, release, hunt, needs-you, search, settings, setup, diagnostics
    shared/        # ui components (current look/CSS), bindings (generated), utils
```

**Modules by capability, each owning its SQL** (`proj-mod-by-feature`, and today's "one folder per capability" convention). `store/` only provides connections, the writer thread and migrations; it holds no feature queries. A capability's job kinds live next to its rules, so `jobs/` stays a small, generic runtime.

**Three crates, not six.** The one boundary worth a compiler check is "the domain does no I/O", so `domain` is its own crate. Splitting adapters into separate crates adds build and versioning friction without protecting anything that module privacy (`pub(crate)`) doesn't already protect.

**Size guardrail:** a CI check fails any Rust or Vue file over 1,000 lines and warns over 600. Each Vue feature folder holds its views, composables and queries.

### B13. Runtime lifecycle: startup, shutdown, panics

Missing from the first draft; needed so a quit or a bug never leaves state half-done.

- **Long-lived tasks** (job runner, transfer monitor, volume monitor, engine, notice bridge) are spawned into one `JoinSet` owned by the app (`async-joinset-structured`), each with a child of one root `CancellationToken` (`async-cancellation-token`).
- **Startup order:** migrations → writer thread → expire stale leases → engine → monitors → runner → webview notices. Nothing claims a job before migrations finish.
- **Shutdown** (Tauri `ExitRequested`): cancel the root token. The runner stops claiming; running jobs get a short grace period (a few seconds) and are otherwise abandoned, since their lease expires and they re-run on next launch (jobs are idempotent). The writer drains its channel and closes. The sidecar slskd is asked to stop, then killed after a timeout.
- **Panics:** the release profile keeps `panic = "unwind"`. A panicking job surfaces as a `JoinError` that is a panic: the job is marked failed with `JobError::Permanent(Panic)`, logged with its span, and the runner continues. A panicking long-lived task is logged and restarted by the supervisor loop. The writer thread catches a panic around each request, rolls back and replies with an error, so one bad decision can't take the store down.
- **Filing work** (move, tag, ffmpeg check) runs as one `spawn_blocking` closure per job using `std::fs`, rather than many small `tokio::fs` awaits (`async-tokio-fs` allows `std::fs` inside blocking tasks).

---

## Part C — How each Step 1 decision lands in this architecture

| Decision | Where it lives |
|----------|----------------|
| P1/P2 Discogs-only, auto-sync at launch | `DiscogsSync` + `DiscogsEnrich` jobs enqueued on boot (origin `background`) and after onboarding |
| P3 Discogs link | Frontend only |
| P4 Wantlist as scope | `Release.scope` field |
| P5 Tracks | Tracks inside the Release aggregate; rollup is a `GROUP BY` + one pure labeling function |
| P6 Manual search / "Other" | `RunManualSearch` command → `ReleaseSearch` job with free text; picking creates a Release with scope `Other` |
| P7 Palette | FTS5 read model + `SearchLocal` query |
| P8 Missing tracks | `decide` schedules `TrackSearch` / `ReleaseSearch` jobs with `run_after` backoff and `background` origin |
| P9 Duplicates | Duplicate gate inside `decide` (on `SearchFinished` and before `FileTrack`); job `dedupe_key`; `FindDuplicates` job |
| P10 Tags/renaming | `FileTrack` / `TagTrack` jobs; `RetagLibrary` job |
| P11 Auto granularity | `AutoPlanner` recurring job (collection → search); `decide` checks the "search → transfer" switch on `SearchFinished` |
| S2 Size check | Domain rule used by ranking (hide) and `FileTrack` (reject → failover) |
| S4b Non-sharers | Typed refusal reason at the slskd adapter; peer table |
| S6 History | `release_history` rows appended by `handle` in the decision's transaction |
| S7 Reputation | `Decision.peer_signals`, written in the decision's transaction; ranking input through `Context.peers`; color in UI |
| S8 Query memory | `Release.remembered_query`, `Track.remembered_query`; search jobs start with it |
| S11 Schedules | One clause in the job claim query (`origin = user OR window open`) |

---

## Part D — Kept deliberately simple

- **No event sourcing, no outbox, no event bus.** State is stored normally; follow-up work is jobs enqueued in the same transaction; UI notices are fire-and-forget after commit.
- **No message broker, no actors framework, no command bus.** Tokio tasks, one job table, plain functions.
- **No ORM and no repository traits.** Hand-written SQL in the store module; fakes only for out-of-process systems.
- **No materialized read models** until a measured query needs one.
- **No microservices or separate worker process.** One process; the job runtime is a module.
- **Concurrency per release**: an in-process lock per release in `handle`, plus the claim query never running two jobs of the same release at once. No distributed locks.

---

## Part E — Strict review log (2026-11-17)

A second pass on the first draft of Part B, looking for restructurings that **delete** concepts rather than rearrange them. B2–B12 above already include the fixes.

| # | Severity | Finding in the first draft | Fix applied |
|---|----------|----------------------------|-------------|
| R1 | Critical | **Durability hole.** Policies reacted to events dispatched in-process *after* commit. A crash between commit and dispatch silently lost the reaction (e.g. a finished search never planned downloads), which is exactly the kind of state that needed repair code before. Fixing it would have required per-policy outbox cursors. | Follow-up work is returned as **effects by `decide`** and **enqueued as jobs in the same transaction**. Outbox, dispatcher and policy registry deleted. |
| R2 | Critical | **A1 reborn.** Track stored phases (`Searching`, `Transferring`) that duplicated what Search and Transfer rows already said, so two writers could disagree. | **Release aggregate** (release + tracks + sources + transfers) with one `decide`. Tracks store only intent and outcome; phases are derived. |
| R3 | Major | **Race.** The transfer monitor wrote transfer state while failover/filing for the same release ran elsewhere. | The monitor **never writes**; it sends observations through `handle`, which serializes per release. |
| R4 | Major | **A6 reborn.** A `release_summary` table maintained by every writer is the same "remember to update it" convention as `emitChange`. | Rollup is a `GROUP BY` over indexed track rows plus one pure labeling function. FTS5 kept in sync by SQLite triggers. |
| R5 | Major | **Needless protocol.** Live journal and replay/resync carried over from WebSocket days; over in-process IPC nothing can be missed except on webview reload, which refetches. | Journal and replay deleted. Notices are fire-and-forget after commit. |
| R6 | Moderate | **Identity wrappers.** Repository traits for the store would only wrap SQL, and tests would fake the database instead of testing it. | Concrete store module; tests on in-memory SQLite. Traits only for slskd, Discogs, clock, ffmpeg/filesystem. |
| R7 | Moderate | **Over-split.** Six crates for one app; only the "domain does no I/O" boundary needs a compiler check. | Three crates: `domain`, `core`, `src-tauri`. |
| R8 | Minor | **Components for what are really clauses.** Scheduler, KeepHunting and AutoSearch policies. | S11 and priorities are clauses in the claim query; P8 is `run_after` on effects; P11 collection→search is one recurring `AutoPlanner` job. |
| R9 | Minor | **Frontend spaghetti risk.** Event → query invalidation mapping could spread across components. | One generated `Notice` enum and one `notice → query keys` module. |
| R10 | Guardrail | Nothing prevented files regrowing past 2–3k lines. | CI fails over 1,000 lines, warns over 600. |

**Concept count, before → after this review:** commands, queries, domain events, outbox, dispatcher, policies, jobs, read models, live journal, history → **aggregate + `decide`, inputs (commands and observations), effects (jobs), notices, history.** (Part F later splits "effects" into typed `jobs` and `peer_signals` fields on `Decision`.)

### Open from this review

- **Hedge downloads** (racing a second peer for a slow track, off by default today): **dropped for now** (user decision 2026-11-17). Per-track failover plus peer reputation (S7) cover the same need with far fewer states (no `superseded`, no pair resolution, no partial-file cleanup). Can be revisited later as a new effect kind without changing the model.

## Part F — Review against the `rust-skills` guidelines (2026-11-17)

A pass over Part B with the `rust-skills` rule families (ownership, errors, async, types, API design, project structure, testing). Fixes are already applied above.

| # | Rule(s) | Finding | Fix |
|---|---------|---------|-----|
| K1 | (correctness, found during this pass) | **The claim query serialized all jobs of a release**, which contradicts P8: a release's track searches must run while its downloads are requested and filed. | `release_id` no longer gates concurrency; an optional `serial_key` orders only what slskd needs ordered (cancel vs re-request for the same track). State correctness comes from `handle` alone. (B5) |
| K2 | `async-no-lock-await`, `async-spawn-blocking`, `async-bounded-channel`, `async-oneshot-response` | `handle` took a per-release async lock, loaded on a read connection, then wrote: a keyed lock map to manage, a lock held across awaits, and a load outside the write transaction. | **The single SQLite writer is the serialization point**: load → decide → save run in one transaction on a dedicated writer thread fed by a bounded channel. No lock map, no lock across `.await`. (B3, B10) |
| K3 | `type-enum-states`, `api-typestate` | Track state was flags plus optional fields (`wanted`, `filed`, `stuck(reason)`, `next_try_at`), which can express "filed and waiting to retry". | Intent `wanted: bool` + outcome enum `Missing {…} \| Filed {…}`; transfer states carry their data; DB `CHECK` constraints mirror the enums. Typestate rejected on purpose: states come from storage at runtime. (B2, B10) |
| K4 | `type-no-stringly`, API boundary clarity | One `Effect` type mixed "run this I/O later" (jobs) with "write this row now" (peer signals). | `Decision { release, jobs, peer_signals, history }`: one typed field per kind of consequence. (B2, B4) |
| K5 | `api-parse-dont-validate` | Adapters, settings and job payloads were "validated"; nothing guaranteed downstream code never saw raw data. | Parse at each boundary into types: slskd and Discogs adapters, `Settings`, `JobPayload` (an unparseable payload fails its job, never panics). (B5, B7, B9) |
| K6 | `err-thiserror-lib`, `err-anyhow-app`, `err-source-chain` | "`thiserror` enums per layer" everywhere. | Typed errors only where code branches (adapters, `JobError` retryable/permanent, `CommandError` for the UI); `anyhow` in startup; `#[source]` chains. (B11) |
| K7 | `async-cancellation-token`, `async-joinset-structured`, release profile | No shutdown or panic story: what happens to running jobs on quit, or when a job panics. | B13: one `JoinSet` + root token, ordered startup, graceful shutdown relying on leases, panics caught per job and per writer request, `panic = "unwind"`. |
| K8 | `async-watch-latest`, `async-broadcast-pubsub` | Engine, volume and settings status were "published" without saying how; notices had no lag behavior. | `watch` for current-value status, `broadcast` for notices with a one-line lag fallback (`InvalidateAll`), progress batched per poll. (B7, B8, B9) |
| K9 | `async-spawn-blocking` + today's `statfs` incident | Volume probes could block, and a hung probe could pile up blocking threads. | Probes in `spawn_blocking` with a timeout and one in flight per volume. (B7) |
| K10 | `anti-over-abstraction`, `anti-type-erasure` | Ports' shape was unspecified (generics vs trait objects). | `Arc<dyn Port>` in one `Deps` struct, explicitly justified; no generic parameters spreading through `App`. (B7) |
| K11 | `mem-box-large-variant` | `Input::SearchFinished` carries hundreds of files while other variants are tiny. | Boxed. `decide` keeps `&Release` and returns the new state; the store writes only changed rows (one clone of a ~10-track aggregate per decision is negligible). (B2) |
| K12 | `proj-mod-by-feature` | `core` was split by technical layer (`service`, `jobs` with every job kind, `store` with every query). | Modules by capability, each owning its SQL and job kinds; `store` reduced to connections, writer and migrations; `jobs` reduced to the runtime. (B12) |
| K13 | Runner design | The job runner's wake-up wasn't specified, which usually means polling. | `Notify` + `sleep_until(earliest run_after)`; idle means idle. (B5) |
| K14 | `api-non-exhaustive` | Risk of adding `#[non_exhaustive]` out of habit. | Not used: internal types only, and it would defeat exhaustive matching. (B11) |

Rules deliberately not followed: `test-mockall-mocking` (hand-written fakes, see the testing doc) and `panic = "abort"` from the recommended release profile (see B13).

## Decisions (2026-11-17)

| Topic | Decision | Notes |
|-------|----------|-------|
| UI ↔ core transport | **Tauri IPC only** (typed commands + events via `tauri-specta`) | No local HTTP server. Dev uses `tauri dev` with Vite hot reload. Tests drive the app layer directly, not through IPC. |
| Existing data | **Detect and offer migration** | On first launch the rebuild looks for the old `app.db` (dev data dir and `~/Library/Application Support/darksoulseek`). If found, it offers to migrate, then restarts. See "Migration" below. |
| Job runtime | **Hand-rolled on SQLite** | Rule: use a library only if it's very good and does exactly what we need. Checked 2026-11-17: `apalis-sqlite` 1.1.0 covers priorities, idempotency keys, delays, retries and crash recovery, but **not** keyed serialization (`serial_key`) or origin-gated schedules, and it requires `sqlx` as the app's driver (needed for enqueue-in-transaction). `sqliteq` (v0.1) is too young; `qoxide` lacks priorities, delays and crash recovery. Revisit only if planning shows the hand-rolled runtime growing past a few hundred lines. |
| slskd | **Bundled sidecar by default, external instance optional** | Settings choose the mode. Sidecar mode: `Engine::Sidecar` owns the process and its config. External mode: URL + API key (keychain); the app can't restart the engine, only report `EngineUp` / `EngineDown`; folder settings must match the external instance's mounts (checked by the connections test). |

### Migration from the current app

Runs once, offered at first launch when an old database is detected; the app restarts after it.

| Old data | New data |
|----------|----------|
| `releases` (collection, wantlist, tracking rows) | `Release` with scope Collection / Wantlist / Other |
| `releases.tracklist` JSON | `Track` rows; releases without one get their tracklist on the next Discogs sync |
| `partial_mix_wanted_positions` | Track `wanted` flags (others unticked) |
| `library_path` + `library_files` | Library scan of each release folder maps files to tracks → `Filed` (P9 matching, best guess) |
| Downloads in `superseded` state, hedge settings | Not migrated (hedging dropped). |
| Release status `failed` / `no_good_match` / `candidates_found` | Tracks left missing and wanted; the migration enqueues their first search (P8 backoff takes over from there). Old candidates are not migrated (stale peers). |
| `settings` | Typed `Settings`; secrets moved from `.env` / settings into the keychain |
| `peer_queue_expiries` | Seed negative S7 reputation signals |
| `activity_log`, searches, downloads, telemetry, live events, batches, bulk jobs | **Not migrated** (history starts fresh) |

Open: whether the migration also runs the "Find duplicates" scan, since the old library has known duplicates (P9).