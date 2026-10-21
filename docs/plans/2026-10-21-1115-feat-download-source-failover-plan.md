---
title: "Download Source Failover - Plan"
type: feat
date: 2026-10-21
origin: docs/brainstorms/2026-10-21-download-source-failover-brainstorm.md
product_contract_source: ce-plan-bootstrap
artifact_contract: ce-unified-plan/v1
execution: code
---

# Download Source Failover - Plan

## Goal Capsule

- **Objective:** A download stuck on a dead, offline or slow peer moves to another source within about 45 seconds when one exists. Offline peers stop costing time on every release.
- **Means:** Peer memory (an offline skip in Redis, queue-expiry history in SQLite), one hedge per file sent to a second peer, and a `superseded` state for the loser (KTD1, KTD4, KTD6).
- **Authority:** The Product Contract decides behavior. The Planning Contract decides mechanisms. Units give the order. Where they disagree, the Product Contract wins.
- **Stop conditions:** Stop and re-plan if U1 finds that slskd does not report offline peers with the text this plan assumes. Stop if a hedge would change `candidates.is_chosen`. The hedge ships off by default (KTD8) and is turned on only after the peer-etiquette question is answered.
- **Execution profile:** Standard-to-deep code work across the download engine, Redis, the release read path, and the browser. Ship in unit order. Each unit is one reviewable change.
- **Who finishes and ships:** `ce-work` runs the units. The user reviews and merges.

---

## Product Contract

### Summary

The failover that already moves failed files to other candidates of the same search gets two additions. The app remembers each peer's offline answers across releases, and it sends a slow queued file to a second peer, keeping whichever transfer starts first. Each queued file shows a countdown to the moment it moves on.

### Problem Frame

About 14% of file starts take longer than the 5-minute queue limit. Offline and slow peers cost that wait again on every release they appear in. The current failover only acts after a file has failed, so the user waits the full limit first.

### Requirements

**Peer memory**

- R1. A peer that answers "appears to be offline" is skipped for every release for the offline window. The window defaults to 60 minutes and is set by `offline_skip_minutes`.
- R2. The skip clock runs while the app runs, whether or not slskd is connected. It pauses while the app is not running, and while Redis is down. Time already counted is kept across restarts and outages.
- R3. A fresh search response from a peer clears its skip.
- R4. When the app's link to slskd drops and recovers, all offline skips are cleared. The link is checked on every poll tick, so an idle app notices too.
- R5. A skipped peer is not marked as failed for the release. It becomes eligible again when its skip ends.
- R6. When no untried source is left and some peers are skipped, the release says how many peers are skipped and when they return. A retry after that time uses them.
- R7. A peer with two or more queued-file expiries in the last seven days ranks below peers without expiries in later candidate lists.

**Hedged request**

- R8. A queued file with no start after 45 seconds is also sent to the second-best source for the same track, when that source has a free upload slot. The free-slot value is the one recorded at search time.
- R9. A file is hedged at most once. No hedge goes to a peer without a free upload slot.
- R10. The first transfer observed as "InProgress" or completed wins. The loser is cancelled in slskd, and its row is marked `superseded` once the cancel is confirmed. `superseded` does not count as a failure.
- R11. If both transfers finish, one copy is kept, the other is removed, and the drop is written to the activity log.
- R12. A track is hedged once, whatever its format. Two formats of the same track are one track.
- R13. With no second source, the 5-minute queue limit stays as it is today.

**Countdown**

- R14. Each queued file carries the time it moves on and what happens then: "tries another peer" at the hedge time when a hedge is possible, otherwise "gives up" at the queue limit. The browser counts down locally from that timestamp. At zero it shows that the app is checking for another peer until the next update.

**Storage and failure**

- R15. The offline skip clock and skip deadlines live in Redis. This follows the user's decision in the live-updates work.
- R16. Download telemetry (bytes transferred, percent complete, speed, sample time, slskd state) and the stall and queue clock move to Redis (KTD5).
- R17. When Redis is down, actions still succeed. Offline skips are not applied, so the peer is tried. Telemetry is blank, and stall and queue expiry pause until Redis returns.
- R18. Downloads queued before the upgrade keep working. Their telemetry is blank until the first poll after the upgrade.
- R19. Before code relies on them, the offline text, the cancel behavior after a start, and the link-check endpoint are confirmed against slskd and recorded in `docs/plans/slskd-api-notes.md`.

### Key Decisions

- **Offline skip is per peer, across releases.** It is not per release. (Brainstorm decision.) Governs R1, R5.
- **Hedge, not a full race.** (session-settled: user-directed — chosen over a full race of every file: the race doubles peer load on every file, and the hedge only fires for the slow tail.) Governs R8, R9.
- **Redis holds the offline clock.** (session-settled: user-directed — chosen over keeping the clock in SQLite: the timer must survive restarts.) Governs R2, R15.
- **Redis holds download telemetry.** The live-updates plan names it for this plan. Governs R16.
- **Peer memory history stays in SQLite.** Queue-expiry records are history the app owns. Governs R7.

### Acceptance Examples

- AE1. **Covers R1, R5, R6.** Given peer A answered offline for release X, when release Y is queued and A has the same track, A is not asked. When the app has run for 60 minutes since the answer, A is eligible again.
- AE2. **Covers R8, R10.** Given a file queued on peer A for 45 seconds, and peer B has the same track with a free slot, when B reaches InProgress first, A's transfer is cancelled, A's row is `superseded`, and the release does not show as failed.
- AE3. **Covers R13.** Given only one source has the track, when the file is queued for 5 minutes with no start, it fails as it does today.
- AE4. **Covers R2.** Given the app stopped for 2 hours while a skip had 30 minutes left, when the app starts, the skip still has 30 minutes left once the app has run for that long.
- AE5. **Covers R17.** Given Redis is stopped, when a download is queued, it is sent and its status updates. No offline skip is applied, and its stall and queue expiry pause until Redis returns, then continue from where they stopped.

### Scope Boundaries

- A full race of every file to several peers.
- Hedging a file a second time, or hedging to more than one extra peer.
- Changing the 5-minute queue limit when no second source exists.
- A settings UI control for the offline window or hedge toggle beyond what U3 and U6 need.
- Pushing slskd's own transfer events. The app keeps polling slskd.
#### Deferred to Follow-Up Work

- Dropping the old SQLite telemetry columns. They stop being written in U5 and a later change removes them.

### Open Questions

Decided by the user:
- Peer etiquette: a hedge doubling a peer's queue slot is acceptable. `hedge_enabled` still ships off by default (KTD8). Turning it on is a separate change.
- Stall and queue clocks move to Redis, accepting that they pause during a Redis outage (KTD5).
- The offline clock pauses while Redis is down (KTD1).
- No 15-minute cap. The brainstorm's undefined "15-minute cap" is dropped. A file waits on the 5-minute queue limit or the hedge, and nothing else.

Still open (does not block implementation):
- Cancel after a start, live: needs a real peer that accepts a download. The fake covers it until then. Blocks turning the hedge on, not building it.
- The peer-demotion threshold (two expiries within seven days) and the 60-minute, 45-second and 5-minute numbers are first guesses. Check them against the activity log after one week.

### Sources & Research

- Current failover: `src/downloads/switch-candidate.ts` (`failOverRelease`, `untriedSources`, `markFailedPeers`, `assignSources`, `trackKeyOf`).
- Bulk path that picks rank 1: `src/downloads/bulk-downloads.ts` (`queueBestCandidates`).
- Poll and expiry: `src/downloads/poll-downloads.ts` (`pollDownloads`, `expireStaleTransfers`, `setTransferRow`, `pendingRows`). The poll runs every 3 s (`DOWNLOAD_POLL_MS` in `src/server.ts`) and calls slskd only for pending rows today.
- Timeouts: `src/downloads/transfer-progress.ts` (`STALL_AFTER_MS` 120 s, `QUEUE_WAIT_LIMIT_MS` 300 s, `staleReasonOf`).
- Enqueue and failure recording: `src/downloads/queue-downloads.ts` (`startDownload`, `submitFiles` and its catch, `recordBatchResponse`, `resendFailedDownloads`).
- Cancel: `src/downloads/cancel-downloads.ts`.
- slskd client: `src/slskd/client.ts`. `SlskdError` carries the HTTP status and a message that includes the first 200 characters of the response body.
- Settlement and states: `src/downloads/settle-release.ts`, `src/downloads/transfer-state.ts`, `src/db/schema.ts` (`DOWNLOAD_STATE`, `downloads` lines 124 to 134, `candidates` 93 to 109, `settings` 136 to 139).
- Ranking: `src/search/ranked-candidates.ts` (`rankedCandidateRows`, synchronous). Free slot column: `candidates.free_upload_slots`, written from the search response in `src/search/run-release-search.ts`.
- Settings pattern: `src/settings/match-settings.ts`.
- Redis: `src/live/stream.ts` (`createRedis` with `commandTimeout`, `dropIfStalled`), `src/server.ts`.
- Test fake: `tests/helpers/fake-slskd.ts`.
- Live-updates state rules: `docs/brainstorms/2026-10-21-live-updates-websocket-brainstorm.md` (Where State Lives), `docs/plans/2026-10-21-1010-feat-live-updates-websocket-plan.md` (Key Decisions, Scope Boundaries).
- Event rule: `.cursor/rules/live-updates-events.mdc` (every write to listed tables emits `emitChange`).
- slskd facts: `docs/plans/slskd-api-notes.md`.

---

## Planning Contract

### Key Technical Decisions

KTD1. **Offline clock accrues on a tick, and pauses while Redis is down.** A stored absolute deadline would keep running while the app is down, so the clock accrues only while the app ticks. The app ticks every 5 seconds. The tick time starts at process start, so downtime is never counted. Each tick adds `min(now − last tick, 10 s)` to each skipped peer's `accruedMs` with `HINCRBY`. A tick that cannot reach Redis adds nothing, so the clock pauses during an outage (R2). A peer is skipped while `accruedMs < windowMs`. Redis keys: hash `peer-skip:<username>` with `accruedMs` and `windowMs`, and set `peer-skips`. Ceiling: a skip lasts longer in wall time by the length of any Redis outage (`ponytail: pause, not buffer; buffer ticks in memory if long outages matter`).

KTD2. **Offline is classified from slskd's status and message.** A file is offline when slskd returns HTTP 404 and the message contains "appears to be offline". The check runs in two places: the per-file rejection in `recordBatchResponse`, and the catch in `submitFiles` for a batch-level 404. Confirmed on the live container on 2026-10-21: the 404 body is `"User <name> appears to be offline"` (see `docs/plans/slskd-api-notes.md`). The classifier reads `SlskdError.message`, which holds the first 200 characters of the body, so a long body could hide the text. An offline file's `error_message` begins with a fixed prefix so the rest of the code can read it.

KTD3. **Reconnect is the app's link to slskd coming back.** Every poll tick (3 s) makes one cheap slskd call, the link probe `GET /api/v0/server`, whether or not rows are pending. A network error or 5xx is unreachable. A success with `isConnected` and `isLoggedIn` true is reachable. A success with either false counts as unreachable, so a dropped Soulseek login also clears skips. A transition from unreachable to reachable clears all skips. Startup is not a transition, so skips survive a restart.

KTD4. **A hedge is a second download row with `hedge_of` set to the primary.** `downloads` gets `hedge_of INTEGER REFERENCES downloads(id)`. `DOWNLOAD_STATE` gets `superseded`. A primary has at most one hedge row. The hedge row is created by a path that does not change `candidates.is_chosen` and does not touch the release's other rows.
- Winner: the first row observed as `downloading` or `completed` wins. When both are observed in the same poll, the primary wins.
- Loser: cancel in slskd first. Mark `superseded` only after the cancel is confirmed: a 2xx (including 204 for a transfer that already finished) or a 404 (gone). A loser that had already finished keeps its file for the both-finished rule in U6 step 3. A loser cancelled while InProgress leaves a partial file in `incomplete/<user>/`, so the app deletes that partial after the cancel is confirmed. If the cancel fails, the row stays as it is and the next poll retries.
- Failure: a failed row whose track has a `completed` or live sibling is marked `superseded`, since the file is covered. Otherwise failover runs as today.

KTD5. **Telemetry and clocks move to Redis.** Redis hash `download:<id>` holds `bytes_transferred`, `percent_complete`, `speed_bps`, `progress_sampled_at`, `slskd_state`, and `progress_changed_at` (the stall and queue clock). It expires after seven days. Each poll writes all rows in one pipeline and checks each command's result, since `exec()` does not reject on per-command errors. The release read path merges the hashes by download id. A missing hash yields nulls, and a missing `progress_changed_at` starts the clock on the next poll. While Redis is down, the poll still updates row states from slskd, but skips telemetry writes and stall and queue expiry, and logs the pause once. On retry or resend, the hash is deleted so the clock and telemetry start fresh.

KTD6. **Peer memory is history in SQLite.** Table `peer_queue_expiries(id, username, release_id, download_id, expired_at)` gets a row each time a queued file is given up for queue wait. Ranking in `rankedCandidateRows` sorts peers with two or more expiries in the last seven days after the other peers, then keeps the existing order. The threshold and window are constants in one module (first guesses).

KTD7. **Deadlines are server-computed timestamps with a kind.** For each queued row the server returns `moves_on_at` and `moves_on_kind`. Base time is the queue clock (`progress_changed_at` from the Redis hash). If a hedge is possible, the kind is `hedge` at base + 45 s. Otherwise the kind is `give_up` at base + 5 min. A hedge is possible only when `hedge_enabled` is on and the same source selection that U6 uses finds a second source. While Redis is down, or the clock has not started, `moves_on_at` is null and the kind is `paused`. Each release also returns the earliest `moves_on_at` among its queued rows. The browser computes the remaining time with VueUse `useNow`. The server sends no per-second messages.

KTD8. **Settings in the `settings` table, same pattern as match settings.** `offline_skip_minutes` defaults to 60. `hedge_enabled` defaults to off until the peer-etiquette question is answered.

### High-Level Technical Design

Download row states, with the failover edges marked:

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> downloading: InProgress
  queued --> failed: offline, refused, or queue limit
  queued --> superseded: sibling reached InProgress first
  downloading --> completed: Succeeded
  downloading --> failed: stalled or errored
  downloading --> superseded: sibling reached InProgress first
  completed --> superseded: sibling also completed, copy removed
  failed --> superseded: track covered by a live or completed sibling
  completed --> [*]
  failed --> [*]
  superseded --> [*]
```

Each 3-second poll, in order: probe slskd (KTD3), read batch state and write telemetry (KTD5), expire stalled or queue-expired files and record expiries (KTD6), resolve hedge pairs (winner, loser cancel, duplicate completion), start hedges for queued primaries older than 45 s, then run failover for releases with failed rows that have no live sibling.

---

## Implementation Units

### U1. Confirm slskd behavior and extend the fake

**Goal:** Pin the slskd facts the failover depends on before code relies on them.

**Requirements:** R19 (underpins R1, R4, R10)

**Dependencies:** None

**Files:**
- Modify: `docs/plans/slskd-api-notes.md`
- Modify: `tests/helpers/fake-slskd.ts`
- Modify: `tests/slskd-client.test.ts`

**Approach:**
- Done on 2026-10-21 with the user's approval, live: the offline 404 text, and the link probe `GET /api/v0/server` (`isConnected`, `isLoggedIn`). Recorded in `docs/plans/slskd-api-notes.md`.
- Done on 2026-10-21 with the user's approval, live: cancel of an InProgress transfer. DELETE returned 204, and the transfer then read `Completed, Cancelled`. The partial file stayed in `incomplete/<user>/...`, so the app must remove it. Cancel of a finished transfer also returns 204, not 404. Recorded in `docs/plans/slskd-api-notes.md`.
- Extend the fake: an offline peer (404 with the confirmed text), a delayed start (queued for N seconds, then InProgress), the link-probe endpoint, and cancel of an InProgress transfer.

**Patterns to follow:** existing `startFakeSlskd` route handling in `tests/helpers/fake-slskd.ts`.

**Test scenarios:**
- Happy path: the fake's delayed start reports Queued, then InProgress after N seconds.
- Error path: enqueue to an offline peer returns the offline 404. `SlskdError` carries status 404 and the text.
- Edge case: cancel of a transfer already InProgress returns 204 and the transfer reads `Completed, Cancelled`. A second cancel returns 204 too (live, 2026-10-21 and the earlier finished-transfer probe). The fake must match this, not return 404.

**Verification:** `slskd-api-notes.md` lists the confirmed strings and endpoints. The fake covers the three cases above.

### U2. Redis clock store for offline skips

**Goal:** A Redis-backed offline clock that accrues only while the app runs and pauses while Redis is down. Reads fail open.

**Requirements:** R1, R2, R15, R17

**Dependencies:** U1

**Files:**
- Create: `src/downloads/clock-store.ts`
- Modify: `src/server.ts` (start the tick)
- Modify: `src/downloads/deps.ts` (inject the clock store)
- Create: `tests/clock-store.test.ts`
- Modify: `.env.example` (`REDIS_TEST_CLOCK_URL`, Redis DB 12)

**Approach:**
1. Keys as KTD1: `peer-skip:<username>` and `peer-skips`.
2. `skipPeer(username, windowMs)`, `clearSkip(username)`, `clearAllSkips()`, and `isSkipped(username)`.
3. A tick every 5 seconds. For each skipped peer, add the capped elapsed time with `HINCRBY`. A failed write adds nothing. Remove a peer from the set once its `accruedMs` reaches its window.
4. `isSkipped` returns false when Redis fails, and logs once per outage.
5. Take `now` as a parameter so tests can move time without waiting.

**Patterns to follow:** `createRedis` and `dropIfStalled` in `src/live/stream.ts`.

**Test scenarios:**
- Happy path: a skip is active after `skipPeer`. Ticks add elapsed time. The skip ends at the window.
- Edge case: a gap of 2 hours inside a running process (for example, a laptop sleep) counts at most 10 seconds per tick.
- Edge case: `clearAllSkips` removes every skip. A second call is a no-op.
- Error path: Redis stopped for 10 minutes while the app ticks. The clock adds nothing, and once Redis returns the skip resumes with the time it had before the outage.
- Error path: with Redis stopped, `isSkipped` returns false and does not throw. The error is logged once.

**Verification:** tests pass against Redis DB 12.

### U3. Offline peers are skipped

**Goal:** An offline answer skips that peer across releases. The file moves to another source. Skipped peers are retried after the window.

**Requirements:** R1, R3, R5, R6

**Dependencies:** U1, U2

**Files:**
- Modify: `src/slskd/client.ts` (or a classifier module next to it)
- Modify: `src/downloads/queue-downloads.ts` (`recordBatchResponse`, the catch in `submitFiles`, `resendFailedDownloads`)
- Modify: `src/downloads/switch-candidate.ts` (`markFailedPeers`, `untriedSources`, `failOverRelease`, messages)
- Modify: `src/downloads/bulk-downloads.ts` (`queueBestCandidates`)
- Modify: `src/search/run-release-search.ts` (clear a skip when a peer answers)
- Create: `src/settings/offline-skip-settings.ts`
- Modify: `tests/switch-candidate.test.ts`, `tests/downloads.test.ts`, `tests/bulk-downloads.test.ts`

**Approach:**
1. Classify a rejection as offline by KTD2, in `recordBatchResponse` (per file) and in the `submitFiles` catch (batch-level). Store the file's `error_message` with the fixed prefix.
2. For an offline row, call `skipPeer` with the window from `offline_skip_minutes`. Do not set `candidates.rejected_at`. Other failures keep the current marking.
3. `failOverRelease` reads the skip set once per pass with `await` and passes it to `untriedSources` as a plain `Set`. The source selection stays synchronous.
4. `failOverRelease` also keeps a per-call set of peers that answered offline and excludes them from that call. Without it, a Redis outage (reads fail open) would re-send to the offline peer in a loop.
5. `queueBestCandidates` takes the first ranked candidate whose peer is not skipped, not rank 1.
6. When no source is left and some peers are skipped, the activity message gives the count and the return time.
7. `resendFailedDownloads` does not send to a skipped peer. The release stays failed with the same message.
8. A search response from a peer calls `clearSkip` for that peer.

**Patterns to follow:** `src/settings/match-settings.ts` for the setting; `markFailedPeers` for the marking that offline must skip.

**Test scenarios:**
- Happy path: offline on A, the file goes to B, A is not `rejected_at`.
- Happy path: a second release skips A while A is skipped, including via the bulk path.
- Edge case: a batch-level offline 404 is classified as offline, not as unreachable.
- Edge case: a response from A clears its skip, and A is tried again.
- Edge case: after the window passes (injected clock), A is eligible again.
- Error path: no source left and A skipped: the release message names one skipped peer and its return time.
- Error path: retry does not send to A while A is skipped.
- Error path: Redis stopped during failover: the loop ends, with no repeated enqueue to A.

**Verification:** tests pass. AE1 is covered.

### U4. Reconnect clears offline skips

**Goal:** When the app loses slskd and gets it back, the offline answers are forgotten, even when no downloads are pending.

**Requirements:** R4

**Dependencies:** U2, U3

**Files:**
- Modify: `src/downloads/poll-downloads.ts` (the link probe each tick)
- Modify: `src/downloads/download-service.ts` (hold the link state across polls)
- Modify: `tests/downloads.test.ts`

**Approach:**
1. Probe every tick with the endpoint from U1 (KTD3).
2. Track the last link state. Startup is unknown and is not a transition.
3. On unreachable → reachable, call `clearAllSkips` and log how many were cleared.

**Test scenarios:**
- Happy path: a failed probe followed by a successful one clears the skips and logs the count.
- Edge case: a 404 on a known batch does not count as unreachable.
- Edge case: the first probe after startup clears nothing, so skips survive a restart.
- Edge case: a link drop while no downloads are queued is still seen and clears the skips.

**Verification:** tests pass.

### U5. Download telemetry in Redis

**Goal:** Download telemetry and the stall and queue clock live in Redis, as the live-updates plan names them.

**Requirements:** R16, R17, R18

**Dependencies:** U2 (shares the Redis client)

**Files:**
- Create: `src/downloads/telemetry-store.ts`
- Modify: `src/downloads/poll-downloads.ts` (`setTransferRow` and `expireStaleTransfers` read and write the hash)
- Modify: `src/downloads/transfer-progress.ts` (pure functions keep their signatures; the clock comes from the hash)
- Modify: `src/downloads/queue-downloads.ts` (retry and resend delete the hash)
- Modify: the release read path that returns download rows (locate it in `src/releases/`)
- Modify: `src/downloads/deps.ts`
- Modify: `tests/downloads.test.ts`, `tests/transfer-progress.test.ts`

**Approach:**
1. Write each download's telemetry and `progress_changed_at` to `download:<id>` in one pipeline per poll, checking each command's result (KTD5).
2. The read path merges the hashes by download id. A missing hash yields nulls.
3. A missing `progress_changed_at` starts the clock on the poll that first sees the row. Downloads queued before the upgrade start their clocks then (R18).
4. When Redis is down, the poll still updates row states from slskd. Telemetry writes and stall and queue expiry are skipped for that poll, and the activity log says so once.
5. SQLite telemetry and clock columns stop being written.
6. Retry and resend delete the hash for the rows they re-queue.

**Test scenarios:**
- Happy path: telemetry written in one poll is returned by the release read path.
- Happy path: a file with no bytes for 2 minutes expires as stalled, from the Redis clock.
- Error path: Redis stopped: the poll completes, no row is failed by a timeout, telemetry reads as blank, and expiry pauses (AE5). When Redis returns, the clock resumes from where it stopped.
- Edge case: a missing telemetry hash yields nulls, not errors.
- Edge case: retry deletes the old hash, so the retried file shows no stale progress or clock.

**Verification:** tests pass. The release list shows progress from Redis in the browser.

### U6. Hedge a slow queued file

**Goal:** A file queued for 45 seconds with a second source is also sent to that second source. The first start wins.

**Requirements:** R8, R9, R10, R11, R12, R13

**Dependencies:** U1 (cancel behavior), U3 (skips), U5 (queue clock)

**Files:**
- Modify: `src/db/schema.ts` (`superseded` in `DOWNLOAD_STATE`, `hedge_of` via `addColumnIfMissing`, the `hedge_enabled` default)
- Create: `src/downloads/hedge-downloads.ts`
- Modify: `src/downloads/poll-downloads.ts` (call the hedge step before failover, and the failure rule in KTD4)
- Modify: `src/downloads/queue-downloads.ts` (a hedge path that does not change `is_chosen`)
- Modify: `src/downloads/settle-release.ts` (`superseded` does not count as a file that needs work)
- Modify: `src/library/finalize-release.ts` (one copy per track when both finished)
- Modify: `src/downloads/switch-candidate.ts` (no failover for a track with a live or completed sibling)
- Create: `tests/hedge-downloads.test.ts`

**Approach:**
1. Each poll, for each queued primary older than 45 seconds with no hedge: find the first untried source with the same track (`trackKeyOf`), excluding the primary's peer and skipped peers, with a free slot from search time. Enqueue there as a hedge row. Skip the step when `hedge_enabled` is off.
2. Each poll, for each pair where one row was observed as `downloading` or `completed`: cancel the other transfer in slskd, then mark the other `superseded` once the cancel is confirmed (KTD4).
3. When both completed: keep the primary, cancel nothing, delete the other copy's file from its staging folder, mark the other `superseded`, and log the drop. The poll keeps `superseded` rows whose file has not been removed in its set until the removal succeeds.
4. A failed row covered by a `completed` or live sibling is marked `superseded` (KTD4). Only an uncovered failure triggers failover.
5. A hedge that fails leaves the primary running.
6. Hedges are gated by `hedge_enabled`, which is off by default (KTD8).

**Patterns to follow:** `startDownload` and `submitFiles` in `src/downloads/queue-downloads.ts`; `failOverRelease` for the source choice.

**Test scenarios:**
- Happy path: a primary queued for 45 seconds with a free second source gets a hedge row (with `hedge_enabled` on).
- Happy path (AE2): the primary starts first, the hedge is cancelled and `superseded`, and the release is not failed.
- Happy path: the hedge starts first, and the primary is cancelled.
- Edge case: a transfer that goes from queued straight to completed between two polls wins its pair.
- Edge case: the cancel fails: the loser stays as it was and the next poll retries.
- Edge case: no free slot on the second source: no hedge.
- Edge case: two formats of one track (FLAC and AIFF) from different peers produce one hedge.
- Edge case: a file that already has a hedge is not hedged again.
- Edge case: both transfers complete: one copy is kept, the other removed, and the activity log records it.
- Error path: the hedge fails while the primary completes: the hedge row is `superseded`, and the release settles as downloaded.
- Error path: the primary fails while its hedge is still queued: failover is not called for that track.
- Error path: a single source: the 5-minute limit still fails the file (AE3).
- Edge case: `hedge_enabled` off: no hedge is started.

**Verification:** tests pass. A manual check with the fake shows the hedge in the Monitor log.

### U7. Peer memory for queue expiries

**Goal:** A peer whose queued files expired recently ranks lower in later searches.

**Requirements:** R7

**Dependencies:** U5 (the queue clock)

**Files:**
- Modify: `src/db/schema.ts` (`peer_queue_expiries` table)
- Modify: `src/downloads/poll-downloads.ts` (record each queue expiry, not stalls)
- Modify: `src/search/ranked-candidates.ts` (ranking key)
- Create: `src/downloads/peer-memory.ts` (threshold and window constants)
- Modify: `tests/switch-candidate.test.ts`, `tests/search-scoring.test.ts`

**Approach:**
1. Record a row when a queued file is given up for queue wait. Stalls are not recorded.
2. Ranking: peers with two or more expiries in the last seven days sort after the rest. Otherwise the existing order holds.
3. The constants live in one module and carry a first-guess note.

**Test scenarios:**
- Happy path: two expiries within seven days demote the peer below one with none.
- Edge case: one expiry does not demote.
- Edge case: expiries older than seven days are ignored.
- Edge case: a stall is not recorded as a queue expiry.

**Verification:** tests pass.

### U8. Countdown and superseded in the UI

**Goal:** Each queued file shows when it moves on and what happens then. A superseded row reads as a replacement, not a failure.

**Requirements:** R14

**Dependencies:** U3, U6

**Files:**
- Create: `src/downloads/moves-on.ts` (pure: the moves-on time and kind for a row, and the earliest for a release)
- Modify: the release read path (add `moves_on_at`, `moves_on_kind` per queued row, the release aggregate, and the peer username on each row)
- Modify: `web/src/status-labels.ts` (a download-state label and tone map, separate from the release status map)
- Modify: `web/src/components/ReleaseRow.vue` (earliest countdown for the release)
- Modify: `web/src/components/ReleasePanel.vue` (each queued row's countdown; a superseded row nested under its replacement with "Replaced by <peer>")
- Modify: `web/src/components/MonitorView.vue` (counts exclude `superseded` rows)
- Modify: `tests/releases-api.test.ts`

**Approach:**
1. The server computes `moves_on_at` and `moves_on_kind` from KTD7 and returns them on each queued row, plus the release's earliest `moves_on_at`.
2. The browser shows "tries another peer in m:ss" for `hedge` and "gives up in m:ss" for `give_up`, computed from the timestamp with VueUse `useNow`. At zero it shows "Checking for another peer…" until the next release update. For `paused`, it shows "Paused while Redis is down".
3. Superseded rows use a separate download-state label, "Replaced by another peer", in neutral tone, with no countdown.
4. The Monitor's done, total and failed counts exclude `superseded` rows, so a finished release reads as complete.

**Test scenarios:**
- Happy path: a queued row with a possible hedge returns `moves_on_kind` `hedge` and `moves_on_at` 45 seconds after its queue clock.
- Happy path: a queued row with no second source returns `give_up` at the queue limit.
- Edge case: `hedge_enabled` off: a row returns `give_up`, even when a second source exists.
- Edge case: a superseded row has no `moves_on_at`.
- Edge case: Redis down: a queued row returns `moves_on_kind` `paused` and the UI shows "Paused while Redis is down".
- Edge case: a release aggregate returns the earliest queued deadline, not the first file's.

**Verification:** API tests pass. A browser check (see Verification Contract) confirms the countdown ticks without network requests.

### U9. Docs and backup

**Goal:** Docs match the behavior. The Redis volume is in the backup set.

**Requirements:** R1, R15 (documentation), R19 (notes)

**Dependencies:** U2 through U8

**Files:**
- Modify: `README.md` (failover description, offline window and hedge settings, backup of the Redis volume)
- Modify: `docs/plans/slskd-api-notes.md` (any U1 results not yet recorded)
- Modify: `.env.example` (`REDIS_TEST_CLOCK_URL`)

**Approach:** Describe the offline skip, the hedge (off by default), the countdown, and the pause during a Redis outage. Note that `docker compose down -v` erases the skips, the running clocks and telemetry.

**Test expectation:** none -- documentation only.

---

## Verification Contract

| Check | Command or method | Covers |
| --- | --- | --- |
| Unit and integration tests | `yarn test` | U1 to U8 |
| Types and Vue types | `yarn typecheck` | U2 to U8 |
| Clock store and telemetry against Redis | `yarn test tests/clock-store.test.ts` and the telemetry tests with `REDIS_TEST_CLOCK_URL` (DB 12) | U2, U5 |
| Fake slskd: offline, delayed start, cancel | Tests in `tests/hedge-downloads.test.ts` and `tests/downloads.test.ts` | U1, U3, U6 |
| Live slskd: offline text and cancel behavior | One enqueue to a name that does not exist, after the user approves a probe of the running container | U1 |
| Browser: countdown and superseded | Open a queued release; confirm the countdown moves with no request per second in the Network panel; confirm a superseded row reads "Replaced by another peer" | U8 |

The real-peer hedge cannot be tested live while sharing is off (see `docs/plans/slskd-api-notes.md`). The fake covers the hedge logic.

---

## Definition of Done

**Global**
- `yarn test` and `yarn typecheck` pass.
- Every write to a listed table still calls `emitChange` (`.cursor/rules/live-updates-events.mdc`).
- The Open Questions above are answered, or left open with the plan default in use.
- The offline text, the cancel behavior and the link-probe endpoint are recorded in `docs/plans/slskd-api-notes.md`.
- `hedge_enabled` is off in the shipped defaults.

**Per unit**
- U1: notes list the confirmed strings; the fake covers the three cases.
- U2: tick, pause during an outage, cap, fail-open and clear tests pass against DB 12.
- U3: AE1, the bulk path and the skipped-peer message are verified; the failover loop ends under a Redis outage.
- U4: reconnect test passes while idle; startup does not clear skips.
- U5: telemetry read path returns Redis values; stall still expires from the Redis clock; a Redis outage does not fail a poll and pauses expiry.
- U6: AE2 and AE3 pass; `hedge_enabled` off stops hedging; `is_chosen` unchanged.
- U7: demotion tests pass.
- U8: API tests pass; browser check done.
- U9: README matches behavior.

**Cleanup:** temporary test scripts and scratch files are removed. Abandoned code is not left in the diff.

---

## System-Wide Impact

- **Poll load:** each 3-second poll now makes one slskd probe (KTD3) and one Redis pipeline for telemetry. Both are light at one user's download count.
- **Release read path:** rows gain telemetry from Redis, `moves_on_at` and `moves_on_kind`, the release's earliest deadline, and a `superseded` state. Consumers that switch on state need the new value.
- **Ranking:** `rankedCandidateRows` is shared by the candidate list and by failover. A demotion changes both.
- **Live updates:** the poll already emits release events. Skip writes emit nothing, since no view shows them.
- **Backup:** the Redis volume now holds the offline clock, the stall and queue clocks, and telemetry. `docker compose down -v` erases skips and running clocks. Backups must include the Redis volume (as the brainstorm says).

---

## Risks & Dependencies

- **Unverified slskd text (U1).** The offline classifier depends on a string that is not yet confirmed. Mitigation: U1 runs first, and the plan stops if the text differs.
- **Redis outage.** Skips fail open, so offline peers are tried again during an outage. Telemetry is blank. Stall and queue expiry pause, so a stuck file waits until Redis returns. Mitigation: AE5 and tests in U2 and U5. The user accepted the pause.
- **Skip overrun.** A skip lasts longer in wall time by the length of any Redis outage, because the clock pauses. Accepted and noted in KTD1.
- **Peer load.** A hedge doubles one file's queue slot on a second peer. Peer etiquette is open, and the hedge ships off (see Open Questions).
- **Duplicate copies on disk.** Both transfers can finish before the cancel lands. Mitigation: U6 step 3 removes the extra copy.
- **Stale free-slot data.** The free-slot value comes from search time. A hedge can reach a peer whose slot has gone. The file then waits and records a queue expiry, which U7 counts.
- **Ranking side effects.** Demotion changes the candidate list shown to the user, not only failover. Accepted; visible in the candidate list.
