---
title: "feat: Bulk work queue and activity footer"
type: feat
status: active
date: 2026-11-10
---

# feat: Bulk work queue and activity footer

## Overview

Move slow bulk operations off the HTTP request into a server-side queue, and replace the opaque `isBulkRunning` UX with a bottom **activity footer** that shows hunt batches and bulk jobs with real progress — **fire-and-forget**, like starting a hunt batch.

**Source:** `docs/brainstorms/2026-11-10-bulk-activity-footer-brainstorm.md` (2026-11-10).

**Local patterns to mirror:** `src/batches/batch-runner.ts` (persisted queue + in-process worker + `summary()`), `StartBatchResult` / `runStart` in `web/src/App.vue`, live `batch` events → `refreshQueueSoon()` debounced.

**Skipped external research:** Same stack, existing batch runner is the reference implementation.

## Problem Statement / Motivation

| Path | Today | User feel |
|------|--------|-----------|
| Hunt selected | `POST /api/batches` → `BatchRunner` | Queue label in selection bar; header pill on Hunt |
| Retry / lane / download best | `POST` runs full loop in request (`BULK_PACE_MS` ≈ 1s/release) | `isBulkRunning` disables UI; no progress until response |
| Toast | `batchNotice` after job **ends** | Click may feel dead |

Relevant code:

- Blocking handlers: `src/app.ts` (`/api/retry`, `/api/retry/lane`, `/api/downloads/best`).
- Client gate: `web/src/App.vue` `runBulk` / `isBulkRunning` (lines ~1066–1080).
- Hunt model: `fetchSearchQueue` + `queueLabel` + `live.subscribe({ kinds: ["release", "batch", ...] })`.

## Proposed Solution

### Product behavior

1. Any bulk click returns **immediately** with `{ accepted, skipped, jobId? }` (and hunt keeps `batchId` / `batchesAhead`).
2. **Activity footer** (evolved `selection-bar`) is visible when: rows selected, search queue busy, or bulk job active — on **every** main view, not only Hunt.
3. Footer shows **determinate** progress (`done / total`) for bulk jobs and existing hunt queue text when searches run.
4. Lists and counts update **per release** via existing `release` live events; footer updates via new `bulk_job` event (no polling).
5. **TransportBar** unchanged (active transfers only).

### Architecture

```mermaid
erDiagram
  bulk_jobs ||--o{ bulk_job_releases : contains
  bulk_jobs {
    text id PK
    text kind
    text state
    int total
    int done
    int failed
    text created_at
    text finished_at
    text source
  }
  bulk_job_releases {
    text job_id FK
    int release_id
    text state
    text message
  }
```

**States (mirror batches):** `queued` → `running` → `completed` | `failed` | `cancelled` | `interrupted`.

**Kinds:** `retry`, `download_best`. Lane retry = `retry` + `source` = lane id string.

### Server

#### 1. Schema (`src/db/schema.ts`)

- Add `bulk_jobs`, `bulk_job_releases` with `CREATE TABLE IF NOT EXISTS` + idempotent guards like existing tables.
- Index: `bulk_job_releases(release_id)` for “already queued” skip at enqueue.

#### 2. `src/bulk/bulk-work-runner.ts` (name as implemented)

`createBulkWorkRunner(deps)` with:

- `enqueueRetry(releaseIds: number[], meta?: { source?: string })` → validate like today’s loop **before** insert; skip ineligible; attach pending rows; return `EnqueueBulkResult`.
- `enqueueDownloadBest(releaseIds?: number[])` → same.
- `summary(): BulkWorkSummary` → active job (newest `running` or oldest `queued`), `done`, `total`, `kind`, `label`.
- `resume()` → on startup after DB recover: resume `queued`/`running` jobs (one release step at a time).
- `recoverInterruptedBulkWork(db)` → mark orphan `running` → `interrupted` (call beside `recoverInterruptedWork` in `src/server.ts`).

Worker loop:

- Use `setInterval` **or** chained `setTimeout` on server only (not browser) — process **one release** per invocation, then `sleep(BULK_PACE_MS)` before next tick (same pacing contract as `bulk-downloads.ts`).
- Inject via `BuildAppOptions` like `batchRunner`; tests pass fake runner + `runOneBulkStepForTests`.

#### 3. Refactor `src/downloads/bulk-downloads.ts`

Extract without behaviour change:

- `retryOneRelease(db, downloads, runner, releaseId): Promise<RetryOneResult>`
- `queueBestOneRelease(db, downloads, releaseId, options): Promise<QueueOneResult>`

Keep exported `retryReleases` / `queueBestCandidates` as thin “run all sync” wrappers **for tests only** or delete after worker owns production path.

**Retry + search:** When one release needs re-search, worker calls `runner.start([releaseId])` (not `startBatchesChunked` inline in POST). Chunked lane retries enqueue hundreds of ids once; worker drains.

#### 4. Routes (`src/app.ts`)

| Route | Change |
|-------|--------|
| `POST /api/retry` | Enqueue → `202`-style immediate JSON (`jobId`, `accepted`, `skipped`) |
| `POST /api/retry/lane` | Resolve lane ids → enqueue retry |
| `POST /api/downloads/best` | Enqueue download_best |
| `GET /api/work-queue` | `{ search: SearchQueueSummary, bulk: BulkWorkSummary \| null }` |

Keep `GET /api/search-queue` for compatibility; client moves to `fetchWorkQueue` internally.

**Concurrency (v1):** One **active** bulk job at a time per kind (`retry`, `download_best`). Second enqueue **merges** pending release ids not already on the job; returns same `jobId`. Releases already on the job → `skipped` reason `already queued`.

#### 5. Live updates

Extend `LiveChange` in `src/live/events.ts` and `web/src/live/route-message.ts`:

```ts
| { kind: "bulk_job"; jobId: string }
```

Emit once per job counter update (after transaction commit), not per SQL statement on child rows if release emit already fired.

Update `.cursor/rules/live-updates-events.mdc` checklist kinds.

`App.vue`: add `bulk_job` to `live.subscribe.kinds`; debounced `refreshWorkQueue()` alongside `refreshQueue()`.

#### 6. Startup (`src/server.ts`)

After `recoverInterruptedWork(db)`:

```text
recoverInterruptedBulkWork(db)
bulkWorkRunner.resume()
batchRunner.resume()
```

### Client

#### 1. `web/src/components/ActivityFooter.vue` (new)

Replace inline selection bar block in `App.vue` (~2235–2256).

**Visible when:** `selectedCount > 0 || isQueueBusy || bulkJobActive`.

**Content:**

- Progress bar when `bulk.done < bulk.total` or hunt `running` exists.
- Primary text: `queueLabel` OR bulk label (`Retrying · 12 of 40`, `Queuing downloads · 3 of 20`).
- Selection actions when `selectedCount > 0` (Clear / Hunt selected / Retry selected).
- When only background work: no disabled primary — optional “Open Hunt” text button.

Styles: extend `web/src/styles.css`, `macos-native.css`, `responsive.css` (`.selection-bar` → `.activity-footer` or alias both during migration).

#### 2. `web/src/App.vue` changes

- Remove `isBulkRunning`, `runBulk`.
- `enqueueRetry`, `enqueueDownloadBest`, `enqueueLaneRetry` → POST, toast on `accepted`/`skipped`, `followWorkQueue()`, clear selection on success (match `searchSelected`).
- `workQueue` ref; `isBulkJobBusy` computed for **duplicate** guard on same-kind buttons only.
- Pass `bulkBusy` to views as `isBulkJobBusy('retry')` not global freeze.
- `downloadBest()` / `downloadBestRelease()` → enqueue API; completion toast from **activity** log or final `bulk_job` completed state (short message).

#### 3. `web/src/api.ts`

- `fetchWorkQueue()`, types imported from `src/bulk/` (types only).
- Adjust return types for retry/download-best POST if bodies change (keep `RetryResult` fields in **job completion** payload or activity message).

#### 4. Views

- `NeedsYouView.vue`: lane buttons use enqueue; drop full-list disable on unrelated rows.
- `HandlingView.vue` / `WaitingView.vue`: `bulkBusy` → narrow guard.
- `tests/web-pages-served.test.ts` — no new routes required unless we add a dedicated page.

### Out of scope (v1)

- Cancel in-flight bulk job (follow-up; mirror `cancelBatch`).
- Merge TransportBar.
- Redis job queue.

## SpecFlow / edge cases

| Scenario | Expected |
|----------|----------|
| User clicks Retry all (80) and navigates to Library | Footer shows 12/80; rows update as releases process |
| Second Retry selected while job running | New ids merge; skipped duplicates |
| Retry release that becomes search_queued mid-job | Worker skips or marks release row skipped; no double search |
| slskd 503 | Enqueue returns 503; no job row |
| App restart mid-job | Job `interrupted` or resumes from pending `bulk_job_releases` |
| Hunt + bulk retry simultaneously | Footer **two lines**: hunt batch + bulk job (search runner independent) |
| Empty enqueue (all skipped) | No job row; toast explains skips (today’s behaviour) |
| `searchAgain` lane (below floor) | Uses **existing** `runStart` / batch path — footer already shows queue; ensure `searchAgainAction` does not call blocking bulk |
| Electron sleep / laptop close | Same as batch recover on next boot |
| Live socket offline | Footer stale until reconnect; `visibility` + `onResync` refetch `work-queue` (existing pattern) |

## Technical Considerations

- **`BuildAppOptions`:** `bulkWorkRunner?: BulkWorkRunner | null` in `src/app.ts`; `buildApp` tests inject memory runner.
- **Volume offline:** Before worker queues downloads, respect `requireReachableVolumes` / existing download guards (same as route today).
- **AGENTS.md:** No browser polling for progress; `bulk_job` event is the source of truth.
- **Performance:** Enqueue O(n) eligibility checks; cap lane size already 500 on Needs you lists — job table bounded.
- **Breaking API:** Clients that waited for full `RetryResult` on POST must read job completion from activity or poll `GET /api/work-queue` once on reconnect only.

## Acceptance Criteria

### Functional

- [ ] `POST /api/retry` with 500 ids returns in &lt;500ms (enqueue only) in `app.inject` test.
- [ ] Worker test: after N steps, `done === N` and releases mutated like synchronous `retryReleases`.
- [ ] Activity footer shows bulk progress on Needs you **without** selection.
- [ ] Hunt queue progress still visible from Collection (regression: `queueLabel` text).
- [ ] No global `isBulkRunning` disable on row actions after enqueue.
- [ ] `bulk_job` in socket → footer updates without `setInterval`.
- [ ] Startup: interrupted job does not block server listen; monitor/activity mentions recover when applicable.

### Quality gates

- [ ] `yarn test:critical` and `yarn typecheck`.
- [ ] New: `tests/bulk-work-runner.test.ts` (or extend `tests/bulk-downloads.test.ts`).
- [ ] Live: update `web/src/live/route-message.test.ts` if present for new kind.
- [ ] Manual: Retry all on long lane → instant toast + footer; browse away; progress continues.

## Implementation Phases

### Phase 1 — Backend foundation

- `schema.ts` tables + recover
- `bulk-work-runner.ts` + single-release extracts in `bulk-downloads.ts`
- Swap POST handlers; `GET /api/work-queue`
- Unit/route tests

### Phase 2 — Live + wire-up

- `bulk_job` event end-to-end (server stream + `route-message.ts`)
- `server.ts` resume/recover
- `fetchWorkQueue` + debounced refresh in `App.vue`

### Phase 3 — Activity footer UI

- `ActivityFooter.vue`; remove `runBulk`
- CSS / a11y (`role="status"`, progressbar semantics)

### Phase 4 — View polish

- Needs you lane buttons; Handling download best
- Copy: queued vs finished toasts
- Remove stale comment on search-queue “poll” in `app.ts` if touched

## Success Metrics

- No bulk POST holds connection &gt;2s under normal load.
- User can leave the page during lane retry and still see backlog drain in footer.

## Dependencies & Risks

| Risk | Mitigation |
|------|------------|
| Double slskd load if two bulk workers | Single global worker; merge enqueues |
| Missed `emitChange` on job update | Checklist + test asserting publisher received `bulk_job` |
| API consumers of sync `RetryResult` | Same fields in activity summary at job end |
| Large lane (thousands) | Lane APIs already server-side id list; job rows scale linearly |

## References & Research

### Internal

- `src/batches/batch-runner.ts:543` — `summary()` pattern
- `src/batches/batch-runner.ts:563` — `recoverInterruptedWork`
- `src/downloads/bulk-downloads.ts:22` — `BULK_PACE_MS`
- `web/src/App.vue:958` — `runStart` (hunt enqueue UX)
- `web/src/App.vue:1547` — live subscription kinds
- `web/src/components/TransportBar.vue` — stays separate

### Brainstorm decisions carried forward

- Backend queue + unified footer (not UI-only)
- Determinate `done/total` on job row
- Merge duplicate enqueues into active job (v1)
- Cancel deferred

### Follow-ups (post-v1)

- `POST /api/bulk-jobs/:id/cancel`
- Fold `pending-work` snapshot to include bulk counts for Monitor
