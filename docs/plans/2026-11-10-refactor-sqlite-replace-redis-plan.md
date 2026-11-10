---
title: Replace Redis with SQLite and in-process events, removing Docker
type: refactor
status: active
date: 2026-11-10
---

# Replace Redis with SQLite and in-process events, removing Docker

## Overview

Redis is the last external dependency. It holds three things — the live-change event stream, per-download progress
telemetry, and offline-peer clocks — inside a container that the app shells out to Docker to manage. This plan moves
all three into the existing SQLite file and an in-process emitter, then deletes Docker from the product entirely.

After this, darksoulseek is one `.app`: no daemon, no containers, no compose, no stale mounts.

## Measured starting point

Taken from the live instance on 2026-11-10, not estimated:

| Fact | Value |
|---|---|
| Distinct Redis commands in the codebase | ~15 (`get/set/hget/hset/hmget/hincrby/del/smembers/multis/pipeline/xadd/xread/xrange/xrevrange`) |
| Files that touch Redis at all | **4** — `live/stream.ts`, `live/socket.ts`, `downloads/clock-store.ts`, `downloads/telemetry-store.ts` |
| Live keys in Redis | 9,925 — 9,924 `download:*` hashes + 1 `live:changes` stream |
| Stream entries | 10,000 (at the `MAXLEN` cap) |
| Server processes | one |
| Test fakes already proving a seam | `tests/helpers/memory-clock.ts`, `memory-telemetry.ts` |

The surface is smaller than the 181 `.get(` grep suggests: those are mostly `Map.get`/`db.prepare(...).get()`.
**Four files** own all of Redis.

## Why this is worth doing

The app currently asks the user to install Docker Desktop to run a key-value store that a single-process app
already replaces with a file it opens at boot. The costs are concrete and were all observed today:

- **Docker Desktop must be running** or Soulseek and live updates both stop. The wizard has a whole step about it.
- **Containers outlive nothing useful and break in novel ways** — the 2026-11-10 incident needed a Docker Desktop
  relaunch because of a corrupted `host_mnt` entry.
- **A 2 GB VM** sits on the machine to host ~10 MB of state.
- Onboarding copy tells users to install, open, and wait for software they do not need.

Redis is not protecting anything here: there is one process, so there is no cross-process bus to be.

## Decisions taken (2026-11-10)

| # | Decision | Choice | Consequence |
|---|---|---|---|
| R1 | Where the three stores live | **SQLite tables in `app.db`** | One file, one backup, already WAL-mode |
| R2 | Telemetry across restart | **Persist** (keep KTD5) | `download_telemetry` gets a TTL sweep, same 7-day rule |
| R3 | Docker afterwards | **Removed entirely** | Prerequisites, compose, `electron/docker.ts`, wizard copy all go |

## Technical Approach

### The three stores, mapped

```
Redis today                          SQLite + memory after
──────────────────────────────────   ────────────────────────────────────────────────
live:changes (XADD / XREAD 10k)  →   live_events table + in-process emitter
download:<id> hashes (9,924)     →   download_telemetry table, swept after 7 days
peer-skips set + hashes          →   peer_skips table, accrued by the same 5 s tick
```

**Ordering.** Redis stream ids (`<ms>-<seq>`) are monotonic and the browser resumes from its last id, so a tab that
was asleep catches up. A SQLite table with `INTEGER PRIMARY KEY AUTOINCREMENT` gives the same monotonic resume point
(`id`), and `socket.ts` already speaks in opaque string ids — it can pass `String(id)` and nothing else changes.
The stream keeps the same trim rules: 10,000 rows and 24 hours, pruned on insert.

**Pruning is off the insert path.** Measured (see below), trimming on every insert costs 0.424 ms/event versus
0.047 ms when the trim runs every 100 inserts — the `DELETE` is the expense, not the durability. So `emitChange`
inserts and increments a counter; every 100th insert (and once on boot) runs both trims.

**Delivery.** Today `XREAD` blocks in a loop and one process reads what it wrote. That indirection exists only
because Redis is a separate process. Replace it with an `EventEmitter`: `emitChange` writes the row, then emits. The
socket broadcasts on emit. On a **publish failure** the old path called `resyncOnFailure` so browsers refetch; keep
that behaviour for a failed `INSERT`, and keep the "browser reconnects → replay from `lastId`" contract unchanged.

#### Measured insert cost (2026-11-10, this machine)

`node:sqlite` is synchronous, so every `emitChange` blocks. Measured on a **copy of the real 25 MB database** with
the table held at its 10,000-row cap, 500-event burst:

| Variant | ms / 500 events | ms each |
|---|---|---|
| **A** `synchronous=FULL`, trim on every insert *(the plan as first written)* | **212** | **0.424** |
| B `synchronous=NORMAL`, trim on every insert | 187 | 0.375 |
| **C** `synchronous=FULL`, trim every 100 inserts | **23.5** | **0.047** |
| D `synchronous=NORMAL`, trim every 100 inserts | 10.7 | 0.021 |

**The fsync is not the cost — the trim is.** `DELETE ... WHERE id <= (SELECT MAX(id) ...) - ?` runs a range delete
every time, and at the cap that is most of the 0.42 ms. Moving it off the insert path is a **9× win**, and it keeps
`FULL` durability (B alone buys almost nothing, which is the giveaway that I/O was never the problem).

**Decision:** trim every 100 inserts, plus once on boot (`C`). That is **0.047 ms per event — 24 ms for a 500-event
burst**, against a 3-second poll tick. No write queue needed, and the plan's "fallback" is unnecessary. Variant D is
rejected: `NORMAL` risks losing the last events on a crash to save 0.026 ms, which is not a trade worth making.

Both benches are committed as `scripts/bench-live-events.ts` (isolated) and
`scripts/bench-live-events-options.ts` (variants, real DB copy) so the number can be re-checked after any change.

> Method note: the first run of the variants bench reported 6× better numbers because the warm-up inserted rows with
> a 24-hour-old timestamp, so the age trim deleted the whole table on the first insert and the steady-state cost
> disappeared. The corrected bench asserts the table actually sits at 10,000 rows and fails loudly if it does not.

**Telemetry.** Same shape as today: a row per download, keyed by `download_id`, holding the fields in
`Telemetry` and the `batchId` guard so a re-queued download ignores stale samples. The `readPendingTelemetry`
helper queries `downloads` for ids first, which stays as it is.

**Peer clocks.** These are the one place the semantics matter most: `tick()` adds elapsed time, capped at
`MAX_TICK_STEP_MS`, and a tick that cannot reach storage must add **nothing** so an outage never counts as offline
time. With SQLite the "cannot reach" case becomes a write error on a locked or missing file — same handling, same
outcome. The clock still starts at process start (`startedAt`), so time before boot is never counted.

### Phases

#### Phase 1 — Schema

`src/db/schema.ts` gains three tables, in the existing `CREATE TABLE IF NOT EXISTS` style:

```sql
CREATE TABLE IF NOT EXISTS live_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT    NOT NULL,
  change     TEXT    NOT NULL            -- the LiveChange JSON, verbatim
);

CREATE TABLE IF NOT EXISTS download_telemetry (
  download_id         INTEGER PRIMARY KEY REFERENCES downloads(id) ON DELETE CASCADE,
  batch_id            TEXT    NOT NULL,
  bytes_transferred   INTEGER,
  percent_complete    REAL,
  speed_bps           REAL,
  progress_sampled_at TEXT,
  slskd_state         TEXT,
  progress_changed_at TEXT,
  updated_at          TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS peer_skips (
  username   TEXT PRIMARY KEY,
  accrued_ms INTEGER NOT NULL,
  window_ms  INTEGER NOT NULL
);
```

`ON DELETE CASCADE` on telemetry matters: downloads rows are deleted when a batch is superseded, and an orphaned
sample would be invisible state that never expires on its own.

#### Phase 2 — Event stream (highest risk, do last-but-one)

- `src/live/emit.ts` (new): the `EventEmitter`, the `INSERT` into `live_events`, the trim, and the `resyncAll`
  fallback. `emitChange` keeps its exact signature.
- `src/live/socket.ts`: subscribe to the emitter instead of holding a `Redis`. The replay path becomes
  `SELECT change FROM live_events WHERE id > ? ORDER BY id`, and "the stream no longer reaches back that far"
  becomes "no row above `lastId` exists and `lastId` is below the minimum id" — the same resync condition, expressed
  once.
- `src/live/stream.ts`: deleted, along with `xadd`/`xread`/`xtrim`, `createRedis`, and the `dropIfStalled` retry
  dance. Keep `compareStreamIds`'s job by comparing integers.

#### Phase 3 — Telemetry and clocks

- `src/downloads/telemetry-store.ts`: same `TelemetryStore` type, SQLite implementation. The `read`/`write`/`forget`
  contract stays (`null`/`false` on failure) so callers and the disk-guard pause logic do not change.
- `src/downloads/clock-store.ts`: same `ClockStore` type, SQLite implementation. The `attempt` guard becomes a
  try/catch that logs once per outage.
- `src/downloads/redis-guard.ts`: replaced by a storage-agnostic guard, or deleted if the two catch blocks suffice.
- TTL sweep: `DELETE FROM download_telemetry WHERE updated_at < ?` on the same interval that trims the event table.

#### Phase 4 — Remove Docker

- `electron/docker.ts`, `scripts/ensure-test-redis.ts`: **deleted**.
- `src/onboarding/prerequisites.ts`: **deleted entirely.** With no Docker and Soulseek bundled, there is no
  prerequisite left to check. The wizard's step 0 goes away, and `canContinue` for step 0 with it.
- `src/onboarding/setup.ts`: drop `startContainers`, `runCompose`, and the `compose`/`probe` options. Setup becomes:
  validate folders, write `.env`, seed settings, done.
- `src/app.ts`: remove the `/api/onboarding/prerequisites` route and the `repoRoot`-for-compose wiring.
- `src/config.ts`: `requireRedisUrl` and `REDIS_URL` go. `slskdEnabled` stays.
- `docker-compose.yml`, `.env` Redis keys: **deleted**. `electron-builder.json` stops copying compose.
- `web/src/components/SetupWizard.vue` + `HelpView.vue`: remove the Docker step, the "install Docker Desktop"
  walkthrough, and the 5-minute estimate. The wizard drops from 5 steps to 4.
- `web/src/api.ts`: `Prerequisite`, `fetchPrerequisites` deleted.
- `electron/main.ts`: `ensureDockerOnPath`, `dockerAvailable`, `stackIsRunning`, `startStack` all go; `slskdTask`
  is the only startup task left. `electron/slskd-migration.ts` keeps working by **not finding Docker** — its
  `docker_absent` branch already handles that, so the migration becomes a pure marker write.
- `electron/dist-readme/README.txt`: rewrite the Docker paragraph.

#### Phase 5 — Data migration for existing installs

On first boot after the upgrade:

1. If `REDIS_URL` is set / a Redis container is running, **read the live keys and copy them in**:
   `download:*` hashes → `download_telemetry`; `peer-skips` → `peer_skips`. This keeps in-flight progress and skip
   windows across the cutover. Best-effort: a failure logs and continues, because telemetry is re-derivable from
   slskd and skip windows expire on their own.
2. Stop the Redis container (`docker compose stop redis`) if Docker is present. Same reasoning as the slskd
   migration: leave the volume on disk, delete nothing.
3. Write `~/.darksoulseek/.redis-runtime` = `sqlite`. Second boot is a no-op.

**Idempotence:** guarded by the marker, and every step tolerates absence. A machine that never had Docker takes the
`docker_absent` path and just writes the marker.

## Acceptance Criteria

### Functional

- [ ] A fresh install completes setup **with Docker not installed** and downloads an album.
- [ ] An existing Redis install upgrades with no manual step: telemetry and skip windows carry over, the Redis
      container stops, downloads continue.
- [ ] Live updates still work: a status change in one tab appears in another with no reload.
- [ ] A tab that was closed/reopened replays the events it missed; one that missed more than 10,000 or 24h gets a
      resync instead of a wrong state.
- [ ] Killing the app and relaunching keeps download progress visible (R2).
- [ ] `pgrep -f docker` shows nothing started by the app after boot.
- [ ] Uninstalling Docker Desktop does not break any feature.

### Non-functional

- [ ] `GET /api/releases` latency unchanged or better (measure before/after with the bench script).
- [ ] A 500-event burst costs under 50 ms of event-loop time (bench says 24 ms; the gate catches a regression to
      the per-insert trim, which was 212 ms).
- [ ] No event loss under a burst: a bulk action that writes 500 rows delivers 500 events (or one coalesced kind)
      without dropping the tail.
- [ ] Event table stays bounded: `SELECT COUNT(*) FROM live_events` never exceeds 10,000 after a burst.
- [ ] `yarn test` needs no Redis (`ensure-test-redis` is gone, and so is the `redis` vitest project's reason to exist).
- [ ] `yarn test:critical` and `yarn typecheck` pass.

### Quality gates

- [ ] Contract tests for each store, run against SQLite: the existing `memory-clock`/`memory-telemetry` fakes stay
      valid, so the suites that already cover the real stores must pass unchanged.
- [ ] A test that the trim runs every 100 inserts and on boot, and that `live_events` never exceeds ~10,100 rows
      across a 2,000-event burst.
- [ ] A migration test: fake Redis key dump → rows written → marker set → second run no-op.
- [ ] An event-ordering test: emit N events, reconnect with `lastId` in the middle, assert the replay is exactly the
      tail.

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| SQLite write contention between the poll loop and event inserts | **Measured: not a problem** | 0.047 ms/event with the trim moved off the insert path (bench above). The original 0.42 ms was trim cost, not contention. |
| Synchronous `emitChange` blocking the request path | **Measured: acceptable** | 24 ms for a 500-event burst. A write queue is unnecessary; the plan no longer proposes one. |
| The trim drifting off the insert path and letting the table grow | Medium | Run it every 100 inserts *and* on boot; an assertion in the bench (`rows` must stay near 10,000) catches a regression. |
| Future changes re-introducing a per-insert trim | Medium | The bench scripts are committed; re-run them, the difference is 0.42 vs 0.047 ms and impossible to miss. |
| Losing "survives restart" for events (browsers only) | Low | Events are per-tab catch-up, not durable business data. `resync` already covers the gap. |
| Event table growth | Low | Same trim constants as the stream, enforced on every insert. |
| A user who wants Docker back | Low | R3 says removed. The old commit is one revert away; no in-app switch. |
| Wizard step renumbering bugs | Medium | `Step` is a `0|1|2|3|4` union — the type will surface every missed offset, and the wizard's own tests cover progression. |

## Dependencies & Prerequisites

- Nothing external. This is the point.
- Must land **after** the native slskd work (commit `4ea5386`), which already removed the container that mattered.
- `node:sqlite` only; no new dependency, per `AGENTS.md`.

## Rollback

Revert the commit. `REDIS_URL` and the compose file return with it. The SQLite tables are additive and are ignored by
the old code, so a rollback does not corrupt anything — but telemetry written after the cutover will not appear in
Redis.

## Documentation Plan

- `AGENTS.md`: the commands block loses `docker compose up -d`; the "Redis is state, not cache" bullet is rewritten
  as "SQLite is the only store; there is no external daemon."
- `README.md`: install section drops Docker; add the `.app`-only claim.
- `HelpView.vue` and `electron/dist-readme/README.txt`: drop Docker, keep the port-forwarding advice (still needed
  for Soulseek).
- Delete `.cursor/rules` references to Redis if any become wrong.

## References & Research

### Internal

- `src/live/stream.ts` — `XADD`/`XREAD` loop, trim constants (`MAX_ENTRIES = 10_000`, `MAX_AGE_MS = 24h`),
  `resyncOnFailure`. This is the file to delete.
- `src/live/socket.ts` — hello/`lastId` replay contract; already storage-agnostic apart from the two `xrange` calls.
- `src/downloads/clock-store.ts` — `MAX_TICK_STEP_MS`, the "outage adds nothing" rule (KTD1).
- `src/downloads/telemetry-store.ts` — `batchId` staleness guard, 7-day TTL.
- `src/db/schema.ts` — `CREATE TABLE IF NOT EXISTS` + `PRAGMA table_info` guard pattern.
- `src/db/database.ts` — WAL, `busy_timeout = 5000`, `foreign_keys = ON`.
- `tests/helpers/memory-clock.ts`, `memory-telemetry.ts` — the seam that makes this a swap, not a rewrite.
- `docs/plans/2026-11-10-refactor-native-slskd-runtime-plan.md` — the migration-marker pattern reused here.

### External

- `node:sqlite` `DatabaseSync` — synchronous by design; the contention risk above depends on this.

### Related

- Commit `4ea5386` — native slskd, the first half of "no Docker".
- `docs/brainstorms/2026-10-21-live-updates-websocket-brainstorm.md` — why the socket exists at all.
