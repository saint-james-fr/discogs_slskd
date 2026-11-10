---
date: 2026-11-10
topic: bulk-activity-footer
---

# Background bulk work and an activity footer

## What We're Building

Bulk actions (retry selected, lane retries, download best, hunt selected) should feel **fire-and-forget**, like starting a hunt batch: the click returns in milliseconds, work continues on the server, and the UI always shows what is still running.

Today, **hunt** already matches that model (`startBatch` → `BatchRunner` → `GET /api/search-queue` + live `batch` events). **Retry** and **download best** block on one HTTP call, pace ~1s per release on the server, and set `isBulkRunning` so every related button goes dead with no progress until the response lands.

The product change has two halves:

1. **Backend queue** for slow bulk operations (retry releases, retry lane, queue best candidates), same spirit as the search batch runner: enqueue, validate upfront, process on a server loop, emit after each step.
2. **Activity footer** — evolve the fixed selection bar into a bottom strip that lists **all** in-flight user work (search batches, bulk jobs, and optional “N selected” when relevant), with determinate progress where the server knows `done/total`.

The user should never stare at a disabled primary button wondering if anything happened.

## Why This Approach

### Approaches considered

**A — Async-only UI (indeterminate footer, keep blocking APIs)**  
Pros: tiny diff. Cons: does not fix the wait; only hides it. Rejected.

**B — Backend bulk queue + unified activity footer (chosen)**  
Pros: same mental model as hunt; real progress; lists update via existing socket `release`/`batch` events while work runs. Cons: new runner + schema slice; must not double-queue releases.

**C — Fold everything into `BatchRunner`**  
Pros: one queue endpoint. Cons: search batches and slskd pacing are different machines; coupling makes both harder. Rejected for v1; footer may still **aggregate** multiple sources client-side.

### Recommendation

Mirror **`StartBatchResult`**: POST accepts work, returns `accepted` / `skipped` / `jobId` immediately. A **`BulkWorkRunner`** (or similarly named module next to `batch-runner.ts`) drains jobs on the server tick, calling the same `retryReleases` / `queueBestCandidates` **per-release** helpers but without holding the HTTP connection.

Hunt selected already queues; only wire it into the same footer summary so queue state is visible off the Hunt page (selection bar already swaps to `queueLabel` when `isQueueBusy` — generalize that component).

## Key Decisions

- **Enqueue, don’t block:** `POST /api/retry`, `/api/retry/lane`, and `/api/downloads/best` return as soon as the job is persisted and eligible releases are recorded. HTTP timeout is not a progress channel.
- **One job per kind at a time (v1):** Starting retry while retry runs **merges** new release ids into the active job or returns `already_running` with the current job id — avoid parallel duplicate slskd hammering. (Exact merge vs reject is a plan detail; default: merge ids not yet in the job.)
- **Progress is server-owned:** Job row holds `kind`, `state`, `total`, `done`, `failed`, `label`, `created_at`. Each processed release increments counters and `emitChange` so lists move without `refreshAll` after the whole job.
- **Activity footer is the single “what’s running” surface:** Visible when `selectedCount > 0`, `isQueueBusy`, or any bulk job active — not only when something is selected. TransportBar stays **transfers-only** (bytes on the wire).
- **Immediate feedback on click:** Short toast (“Queued retry for 38 releases”) from the POST body; footer shows sustained progress. No `isBulkRunning` gate on the whole UI; disable only **duplicate** starts of the same job kind or show “Add to queue”.
- **Search side unchanged:** Still `BatchRunner`; footer composes `SearchQueueSummary` + bulk job snapshot (new `GET /api/work-queue` or extend `pending-work`).
- **Startup recovery:** Interrupted bulk jobs → `failed` or `interrupted` with a monitor hint, same tone as batch recovery.

## Resolved Questions

- **v1 progress granularity:** Determinate `done/total` on the job row (accurate once work is queued). No fake time-based bar.
- **Footer placement:** Evolve `selection-bar` → `activity-footer` (fixed bottom), larger when work is active (progress + primary line).
- **Lane bulk buttons:** Same enqueue path as selection retry, not a separate blocking code path.

## Open Questions

- Cancel v1? (Skip unless easy: mark job `cancelled`, skip remaining ids — same pattern as cancel queued batch.)
- Should “download best” for **whole handling queue** be one job or many? Default: one job, total = eligible count at start.

## Next Steps

→ `docs/plans/2026-11-10-feat-bulk-work-queue-and-activity-footer-plan.md`
