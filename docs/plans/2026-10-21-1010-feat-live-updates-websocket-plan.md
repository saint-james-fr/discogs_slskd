---
title: "Live Updates over One WebSocket - Plan"
type: feat
date: 2026-10-21
origin: docs/brainstorms/2026-10-21-live-updates-websocket-brainstorm.md
product_contract_source: ce-plan-bootstrap
artifact_contract: ce-unified-plan/v1
execution: code
---

# Live Updates over One WebSocket - Plan

## Goal Capsule

- **Objective:** The browser shows the current state of queues, release lists, the Monitor and the open release panel without polling and without a page reload. After a disconnect, it catches up on its own.
- **Means:** One WebSocket to the server. Every write emits a change event after commit. Events live in a Redis Stream, and a reconnecting browser replays from its last event id (KTD1, KTD2).
- **Authority:** The Product Contract decides behavior. The Planning Contract decides mechanisms. Units give the order. Where they disagree, the Product Contract wins.
- **Stop conditions:** Stop and ask if a change would move releases, candidates, downloads or batches state out of SQLite. Stop if the server-side slskd polling would change. Stop if Redis is needed for anything beyond the event stream in this plan.
- **Execution profile:** Standard code work across server and browser. Ship in unit order. Each unit is one reviewable change.
- **Who finishes and ships:** `ce-work` runs the units. The user reviews and merges.

---

## Product Contract

### Summary

Replace the browser's four timers (queue every 1 s, live lists every 2 s, Monitor every 2 s, release panel every 2 s) with one WebSocket. The server pushes a small change event after each committed write. A reconnecting browser replays what it missed from a Redis Stream.

### Problem Frame

Four timers poll the same server every second or two, even when nothing changed. Views lag by up to a poll interval. Each view has its own polling code to keep in step. The failover plan needs the server to push countdown deadlines to the browser, and there is no channel for that yet.

### Requirements

**Delivery**

- R1. One WebSocket carries updates to the queue view, the live release lists, the Monitor view and the release panel.
- R2. The browser runs no timer for data the socket delivers. Actions keep using the existing HTTP requests.
- R3. The server pushes a change only after the write commits. A browser never sees a change that was rolled back.

**Events**

- R4. Every write to `releases`, `downloads`, `searches`, `candidates`, `batches`, `batch_releases`, `library_files` and `activity_log` produces one change event per logical change.
- R5. Events carry ids only (kind plus release, download, batch or activity id). The browser refetches the rows it shows.
- R6. Activity log lines reach the Monitor through the same stream, as an `activity` event.

**Reconnect and failure**

- R7. On reconnect, the browser sends the last event id it saw. The server replays every later event.
- R8. If the replay cannot start from that id, because the stream was trimmed past it, the server tells the browser to refetch everything it shows.
- R9. When the socket is down, the browser retries with backoff and shows a status badge. It does not fall back to polling.
- R10. When Redis is down, actions still succeed. Events that could not be written are lost. When Redis comes back, the server tells connected browsers to refetch everything they show.

**Countdown**

- R11. The server sends deadlines as timestamps. The browser counts down locally, with no per-second messages. This plan adds the transport. The failover plan adds the deadlines.

**Storage and deployment**

- R12. Redis runs in Docker next to slskd, from `docker-compose.yml`, with an append-only file on a named volume. Data survives a container restart.
- R13. The event stream keeps at most 10,000 entries and at most 24 hours of events.
- R14. The server's own 3-second slskd polling does not change.

### Key Decisions

- **Socket is the only live channel; no polling fallback.** When the socket is down, the browser shows a badge and reconnects. It does not poll. (session-settled: user-directed — chosen over slow polling while the socket is down: the user wants one channel, and polling would bring the four timers back.) Governs R2, R9.
- **Monitor moves to the socket too.** The activity log is part of the same stream. (session-settled: user-directed — chosen over keeping the Monitor on requests: one channel for every view.) Governs R1, R6.
- **Redis holds the event stream only in this plan.** The offline clock and download telemetry move to Redis in the failover plan. (session-settled: user-directed — chosen over moving them now: the failover plan owns those writes.) Governs R12, R13.

### Acceptance Examples

- AE1. **Covers R1, R4.** Given the queue view is open and a download changes state, when the change commits, the queue view updates without a reload and without a timer firing.
- AE2. **Covers R7, R8.** Given the browser lost its socket for two minutes and writes happened meanwhile, when it reconnects, it receives the missed events and the views show the current rows.
- AE3. **Covers R8.** Given the browser was offline for longer than the stream keeps events, when it reconnects, it refetches everything it shows instead of replaying.
- AE4. **Covers R10.** Given Redis is stopped, when the user starts a search, the search is accepted and the release shows its new status. When Redis returns, connected browsers refetch.

### Scope Boundaries

- Moving the offline clock, peer skip state and download telemetry to Redis. Owned by the failover plan.
- Pushing slskd's own transfer events. The server keeps polling slskd.
- Countdown deadlines. The transport is here; the deadlines come with the failover plan.
- Authentication on the socket. The app is local and has no auth today.

#### Deferred to Follow-Up Work

- Redis Sentinel or clustering. A single local container is enough for one user.

### Sources & Research

- Browser polls: `web/src/App.vue` (queue poll around line 293, live lists around line 497), `web/src/components/MonitorView.vue` (line 56), `web/src/components/ReleasePanel.vue` (line 84).
- Server: `src/server.ts` starts the process and the slskd poll. `src/app.ts` `buildApp` registers routes. `src/monitor/activity-log.ts` `logActivity` writes the activity log. `src/db/transaction.ts` `withTransaction` wraps writes.
- Rule: `.cursor/rules/live-updates-events.mdc` requires `emitChange` after every listed write, and no browser timers for socket data.
- Brainstorm decisions: `docs/brainstorms/2026-10-21-live-updates-websocket-brainstorm.md`.

---

## Planning Contract

### Key Technical Decisions

**KTD1. Redis Streams as the event log.** (session-settled: user-directed — chosen over an SQLite events table: the user wants Redis for the stream and volume-backed persistence.) `XADD` gives each event an id that is ordered and survives restarts. Replay is `XRANGE` from the client's last id.

**KTD2. Emit after the SQLite commit, not inside it.** `emitChange` runs after `withTransaction` returns. A crash between the commit and the `XADD` loses one event. The reconnect refetch covers the gap. Writing to Redis inside the transaction would not be atomic with SQLite anyway.

**KTD3. Ids-only payload.** Events name what changed. The browser refetches rows through the existing GET endpoints. Rows are always current and events stay small.

**KTD4. One reader loop, fanned out to sockets.** The server runs one blocking `XREAD` loop on the stream and sends each entry to every connected socket. It does not give each socket its own Redis connection. The reader holds its own connection, because a blocking read ties up the connection it runs on. `XADD` and `XRANGE` use a second connection.

**KTD5. Client uses VueUse `useWebSocket`.** `@vueuse/core` is already a dependency. Its `autoReconnect` option gives backoff, so the browser adds no new library. (`@vueuse/core` owns reconnect behavior; the badge reads its status.)

**KTD6. Server uses `@fastify/websocket` and `ioredis`.** `@fastify/websocket` is the Fastify plugin for sockets. `ioredis` is the Redis client. Pin versions that support Fastify 5 and Node 26 (verified in U4).

**KTD7. Message protocol.** Client to server: `{ type: "hello", lastId }`. Server to client: `{ type: "change", id, kind, ...ids }` and `{ type: "resync" }`. `resync` means "refetch everything you show". A `change` without a usable id is never sent. Liveness uses WebSocket protocol-level ping and pong, sent every 30 seconds by the server, so no app-level heartbeat message exists.

**KTD8. Trimming.** After each `XADD`, trim with `XTRIM MAXLEN 10000` and `XTRIM MINID <now minus 24 h>` in one pipeline. Both are exact, not approximate (`~`), so the 10,000 cap holds in tests. Redis allows only one of the two per `XADD`, so they run as separate trims.

**KTD9. Redis outage handling.** `emitChange` catches Redis errors and logs them. The reader loop retries with backoff. When it reconnects after an outage, it sends `resync` to every socket, so no browser keeps stale rows (R10).

**KTD10. Persistence.** `redis` service in `docker-compose.yml` with `appendonly yes`, `appendfsync everysec`, and a named volume for `/data`. The app reads `REDIS_URL` from the environment. A hard crash can lose about one second of events. The stream is not the source of truth, so that is acceptable.

**KTD11. Tests.** Stream and socket tests run against a real Redis at `REDIS_URL`. Start it with `docker compose up -d redis`. UI tests use a fake socket.

### High-Level Technical Design

```mermaid
flowchart LR
  W[Write in module] -->|commit| DB[(SQLite)]
  W -->|after commit| E[emitChange]
  E -->|XADD| R[(Redis Stream)]
  R -->|one XREAD loop| S[Socket fan-out]
  S -->|change / resync| B[Browser]
  B -->|hello lastId| S
  S -->|XRANGE from lastId| R
  B -->|GET rows| API[HTTP API]
```

---

## Implementation Units

Units are ordered by dependency. U1 through U4 are server work, U5 through U9 are browser work, and U10 is docs.

### U1. Redis service and config

**Goal:** Redis runs with the app and the app knows where it is.

**Requirements:** R12

**Dependencies:** none

**Files:**
- Create: `docker-compose.yml`
- Modify: `src/config.ts`, `.env.example`
- Test: `tests/config.test.ts`

**Approach:**
- `redis` service with `appendonly yes`, `appendfsync everysec`, and a named volume for `/data`.
- `slskd` service moves from today's `docker run` in `README.md` into the same compose file, with the same ports (127.0.0.1:5030, 5031, 50300), the same bind mounts for `data/slskd`, downloads and incomplete, the same environment (`PUID`, `PGID`, `SLSKD_SWAGGER`, `.env` file) and `restart: unless-stopped`.
- `REDIS_URL` is required. `.env.example` sets it to `redis://localhost:6379`. A missing value is an error at startup.
- The `docker run` command in `README.md` is replaced by `docker compose up -d` (U10). An existing `slskd` container must be stopped and removed once before the compose service takes over the name.

**Patterns to follow:** existing `loadConfig` in `src/config.ts`.

**Test scenarios:**
- Happy path: `REDIS_URL` set, config exposes it.
- Error path: `REDIS_URL` empty, startup fails with a message that names the variable.

**Verification:** `docker compose up -d redis` starts Redis, and `redis-cli ping` returns `PONG`.

### U2. Event emitter

**Goal:** One function that appends a change event to the stream without throwing.

**Requirements:** R4, R5, R10

**Dependencies:** U1

**Files:**
- Create: `src/live/events.ts`, `src/live/redis.ts`
- Test: `tests/live-events.test.ts`

**Approach:**
- `emitChange` takes a typed change (a union of kinds: release, download, batch, search, candidate, library, activity). The switch over kinds has a `never` default so a new kind fails to compile until handled.
- `XADD` the change with its ids, then run the two trims (KTD8).
- Errors are logged and swallowed (KTD9).

**Patterns to follow:** `.cursor/rules/live-updates-events.mdc`.

**Test scenarios:**
- Happy path: a release change appends one entry with the release id.
- Edge case: a trim keeps at most 10,000 entries.
- Error path: Redis unreachable, `emitChange` resolves and logs one line.

**Test expectation:** real Redis at `REDIS_URL` (KTD11).

### U3. Emit from every listed write

**Goal:** Every write in the rule emits one event after commit.

**Requirements:** R3, R4, R6

**Dependencies:** U2

**Files:**
- Modify: `src/downloads/poll-downloads.ts`, `src/downloads/queue-downloads.ts`, `src/downloads/download-service.ts`, `src/downloads/switch-candidate.ts`, `src/downloads/cancel-downloads.ts`, `src/batches/batch-runner.ts`, `src/search/*`, `src/library/*`, `src/import/*`, `src/releases/*`, `src/monitor/activity-log.ts`, and the route handlers in `src/app.ts` that write those tables directly
- Test: `tests/live-emit-coverage.test.ts`

**Approach:**
- Call `emitChange` after `withTransaction` returns, never inside it (R3).
- `logActivity` emits its own `activity` event. Do not emit a second event for the log line.
- One settle or one batch step emits one event per logical change, not one per SQL statement.

**Patterns to follow:** checklist in `.cursor/rules/live-updates-events.mdc`.

**Test scenarios:**
- Happy path: queueing a release emits a release change and a download change, each once.
- Edge case: a poll tick that writes five download rows emits one change per release, not five.
- Error path: a write that rolls back emits nothing.
- Integration: `logActivity` emits exactly one `activity` event.

**Verification:** every `INSERT`, `UPDATE` or `DELETE` on the listed tables is followed by an `emitChange` call (grep check in the Definition of Done).

### U4. Socket server with replay

**Goal:** Browsers connect, replay what they missed, and receive live changes.

**Requirements:** R1, R7, R8, R10

**Dependencies:** U2

**Files:**
- Create: `src/live/socket.ts`
- Modify: `src/app.ts` (register the route), `src/server.ts` (start and stop the reader loop)
- Test: `tests/live-socket.test.ts`

**Approach:**
- Register `@fastify/websocket` and expose the socket at `/api/live`.
- On `hello`, if `lastId` is before the oldest entry still in the stream, send `resync`. Otherwise `XRANGE` from the exclusive start `(lastId` (Redis 6.2 and later), so the client never gets its last event twice.
- The reader loop runs once per process (KTD4). It retries with backoff when Redis is down and sends `resync` after reconnecting (KTD9).
- Send WebSocket protocol ping every 30 seconds. Remove sockets that do not answer with pong (KTD7).

**Patterns to follow:** existing route registration in `src/app.ts`.

**Test scenarios:**
- Happy path: client sends `hello` with no id, receives later changes.
- Happy path: client sends a recent `lastId`, receives every later event in order, then live ones.
- Edge case: `lastId` older than the stream start, receives `resync` and no replay.
- Error path: Redis stopped mid-session, reader retries, and on recovery each socket receives `resync`.
- Integration: two sockets both receive the same change once each.

**Test expectation:** real Redis at `REDIS_URL`, real WebSocket client.

### U5. Browser socket client

**Goal:** One composable owns the connection and routes messages to subscribers.

**Requirements:** R1, R2, R7, R9

**Dependencies:** U4

**Files:**
- Create: `web/src/live/use-live.ts`, `web/src/live/route-message.ts`
- Test: `tests/web-route-message.test.ts`

**Approach:**
- `useWebSocket` from `@vueuse/core` with `autoReconnect` and its backoff (KTD5).
- `route-message.ts` is a pure function: it takes a message and the subscriber map, and returns what to call. Keep it free of Vue so it can be unit tested.
- The composable remembers the last `change` id and sends it in `hello` on reconnect.
- On `resync`, call every subscriber's refetch.
- Expose `status` (connected, reconnecting, offline) for the badge.

**Patterns to follow:** VueUse composables already in `web/src/App.vue`.

**Test scenarios:**
- Happy path: a `change` with kind `release` calls only the release subscribers.
- Edge case: a `change` with an unknown kind is ignored, not thrown.
- Edge case: `resync` calls every subscriber once.
- Error path: a malformed message is dropped and logged.

**Test expectation:** unit test on `route-message.ts`. The composable is covered by the U6 to U8 checks.

### U6. Queue view and live lists on the socket

**Goal:** The queue view and the live release lists update from events, with their timers removed.

**Requirements:** R1, R2, AE1

**Dependencies:** U5

**Files:**
- Modify: `web/src/App.vue`

**Approach:**
- Replace the queue timer around line 293 with a subscription. Keep the existing `refreshQueue` and `refreshAll` logic. Subscribe to batch and download changes for the queue.
- Replace the live timer around line 497 with subscriptions to release, download, candidate and library changes.
- Remove the `useIntervalFn` calls for these two. `useDocumentVisibility` stays, if it is still used elsewhere.

**Test scenarios:**
- Happy path: a download change refreshes the queue without a timer. Covered by AE1.
- Edge case: a change for a release not on screen does not refetch the list.

**Test expectation:** manual check with two tabs, plus `grep` that the timers are gone (Definition of Done).

### U7. Monitor view on the socket

**Goal:** The Monitor updates from `activity` events.

**Requirements:** R1, R6, R2

**Dependencies:** U5, U3

**Files:**
- Modify: `web/src/components/MonitorView.vue`

**Approach:**
- Replace the timer around line 56 with subscriptions to `activity`, `release` and `batch`. The log comes from `activity`, but the Searches and Downloads blocks come from the snapshot, which changes on `release` and `batch` events without a log line. Bursts are debounced. The socket stays open in background tabs. Browsers may throttle a hidden tab's timers and message handling, so refetch once when the tab returns to the foreground, using `useDocumentVisibility`. That is a catch-up, not a timer.

**Test scenarios:**
- Happy path: a new activity line appears without a timer.
- Edge case: tab hidden, then visible, the Monitor refetches once.

**Test expectation:** manual check.

### U8. Release panel on the socket

**Goal:** The open release panel updates from events for its release.

**Requirements:** R1, R2

**Dependencies:** U5, U3

**Files:**
- Modify: `web/src/components/ReleasePanel.vue`

**Approach:**
- Replace the timer around line 84 with a subscription filtered to the panel's release id.
- Keep the speed and time-left text as it is. The countdown from the failover plan replaces it later.

**Test scenarios:**
- Happy path: a download change for this release refreshes the panel.
- Edge case: a change for another release does not refetch.

**Test expectation:** manual check.

### U9. Connection status badge

**Goal:** The user can see when live updates are down.

**Requirements:** R9, R10

**Dependencies:** U5

**Files:**
- Create: `web/src/components/LiveStatus.vue`
- Modify: `web/src/App.vue` (place the badge in the header)

**Approach:**
- Show nothing while connected. Show "Reconnecting" while retrying and "Live updates off" when offline.

**Test scenarios:**
- Happy path: badge hidden when connected.
- Error path: badge says "Reconnecting" after the socket drops.

**Test expectation:** manual check with Redis stopped and the socket killed.

### U10. Docs

**Goal:** A new developer can start the app with Redis.

**Requirements:** R12

**Dependencies:** U1

**Files:**
- Modify: `README.md`

**Approach:**
- Document `docker compose up -d`, the `REDIS_URL` variable, and the test prerequisite (KTD11). Note the crash window in one line (KTD10).

**Test expectation:** none -- documentation only.

---

## Verification Contract

- `yarn typecheck`: server and web type checks pass.
- `docker compose up -d redis`, then `yarn test`: all suites pass, including the Redis-backed ones.
- `yarn build:web`: the browser build succeeds.
- Manual: run `yarn dev`, open two tabs, queue a release, and confirm both tabs update without a reload. Stop Redis, confirm the badge shows and actions still succeed, start Redis, confirm the tabs refetch.

## Definition of Done

Global:
- Every listed table write is followed by an `emitChange` call after commit (grep for writes and check each one).
- No `useIntervalFn` or `setInterval` remains in the four views for data the socket delivers. Only `useDebounceFn` and the slskd poll on the server stay.
- No abandoned experiment code remains in the diff.

Per unit:
- U1: Redis starts with `docker compose up -d redis` and persists across a restart.
- U2: `emitChange` never throws to its caller.
- U3: every listed write emits once, after commit.
- U4: replay, `resync` and reconnect-after-outage tests pass.
- U5: routing tests pass.
- U6 to U8: each view updates from events with no timer.
- U9: the badge shows the three states.
- U10: README covers the setup and the test prerequisite.

## System-Wide Impact

- **Every write path:** each module that writes the listed tables gains an `emitChange` call. The rule is enforced in review.
- **Redis is now required at startup.** The app fails fast without it (U1). Local development needs the container running.
- **The Redis stream and SQLite can disagree after a crash.** The stream may miss one event. The reconnect refetch covers it (KTD2).

## Risks & Dependencies

- **Dependency compatibility:** `@fastify/websocket` and `ioredis` must support Fastify 5 and Node 26. Check in U4 before writing code on top of them.
- **Two stores:** the event stream is a second store beside SQLite. Its only job is to tell the browser what to refetch, so a loss is safe but not silent (KTD2, KTD9).
- **Scope creep into the failover plan:** the offline clock and telemetry belong to the failover plan. Keep them out of this plan's units.

## Deferred Implementation Notes

- Exact Redis key names and the event field layout are set while writing U2.
- Whether the browser stores its last event id in memory or in `sessionStorage` is decided in U5. Memory is the default.
- The 30-second protocol ping (KTD7) is a starting value. Tune it when the reconnect test runs.
