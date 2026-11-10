---
title: "feat: Release action eligibility sync"
type: feat
status: active
date: 2026-11-10
---

# feat: Release action eligibility sync

## Overview

Align every release action surface with **server skip rules** so users cannot click Retry, Download best, Hunt, or lane bulk actions when work is already queued (search batch, slskd transfer, bulk job pending row, auto-hunt path). Show **disabled + short reason**; bulk primaries show **partial eligibility** counts.

**Source:** `docs/brainstorms/2026-11-10-release-action-eligibility-sync-brainstorm.md` (2026-11-10).

**Builds on:** `docs/plans/2026-11-10-feat-bulk-work-queue-and-activity-footer-plan.md` (async bulk + activity footer shipped).

**Local patterns:** `partition` / `BUSY_STATUSES` in `src/batches/batch-runner.ts`, `releaseOnActiveJob` in `src/bulk/bulk-work-runner.ts`, `computeNextAction` in `src/releases/next-action.ts`, live `release` + `batch` + `bulk_job` in `web/src/App.vue`.

**Skipped external research:** Pure client/server contract extension; no new third-party APIs.

## Problem Statement / Motivation

| Gap | Today | User feel |
|-----|--------|-----------|
| Bulk pending window | Release stays `candidates_found` while `bulk_job_releases.state = 'pending'` | Row actions stay enabled; click → skip toast |
| Row busy flags | `searchBusy` often `false`; `downloadBusy` = global `bulkBusy` | Whole view frozen or not frozen at all |
| Release panel | Local `isBusy` ref only during HTTP | Stale after navigate; ignores bulk/search queue |
| Selection footer | `primaryDisabled = selectedCount === 0 \|\| isStartingBatch` | Can retry 80 selected while 60 already busy |
| Auto-hunt | Same `search_queued` status as manual hunt | No “auto” hint in reason (brainstorm wants when known) |

Representative code:

- `web/src/components/ReleaseRow.vue:221` — `actionDisabled` uses coarse `searchBusy` / `downloadBusy` props.
- `web/src/App.vue:2293` — footer primary not tied to per-release eligibility.
- `web/src/components/HandlingView.vue:115` — `:search-busy="false"` (hunt never blocked on row).
- `src/bulk/bulk-work-runner.ts:130` — server knows `releaseOnActiveJob`; client `GET /api/work-queue` has no pending id membership.

## Proposed Solution

### Product behavior

1. **Per-release controls** (row primary, panel Retry/Download, resolution modal) disabled when the server would skip that action, with `title` / `aria-label` reason (e.g. “Queued for download”, “In bulk retry”, “Search queued (auto)”).
2. **Bulk selection primary** enabled when ≥1 selected release is eligible; label reflects split: `Retry 12 selected (5 busy)`.
3. **Lane bulk buttons** (Needs you / Waiting) use the **same** partial-eligibility label pattern (resolved open question — not all-or-nothing disable).
4. **Cross-view consistency:** eligibility derived from the same snapshot + release rows pushed on socket; no `setInterval` polling.
5. **POST races:** server still authoritative; UI minimizes double-clicks.

### Architecture

```mermaid
flowchart LR
  subgraph server [Server]
    AE[src/releases/action-eligibility.ts]
    BR[batch-runner partition]
    BWR[bulk-work-runner enqueue]
    WQ[GET /api/work-queue]
    AE --> BR
    AE --> BWR
    WQ --> AE
  end
  subgraph client [Web]
    Snap[workQueue + pending ids ref]
    Ctx[provide actionEligibilityContext]
    Row[ReleaseRow / Panel / Footer]
    Snap --> Ctx --> Row
  end
  WQ --> Snap
  socket[release / batch / bulk_job] --> Snap
```

#### 1. `src/releases/action-eligibility.ts` (new)

Pure functions + stable reason strings (reusable in `SkippedRelease.reason` where appropriate).

**Inputs:**

- Release fields: `releaseId`, `status`, optional `autoRetryCount` / handling hints for copy.
- `ActionKind`: `hunt` | `manual_hunt` | `retry` | `download_best` | … (narrow union per surface).
- `EligibilityContext`:
  - `workQueue: WorkQueueSnapshot` (extended — see below)
  - Optional `autoScheduledReleaseIds` or flags when we can detect auto-hunt batch source (v1: infer from handling `autoRetryCount > 0` + `search_queued` → reason suffix “(auto)” when on Handling view context; expand later if a DB column exists).

**Rules (mirror server v1):**

- `BUSY_STATUSES` equivalent for search/download overlap (export from batch-runner or duplicate once in eligibility module and import in batch-runner — prefer **one const**).
- `SEARCHABLE_STATUSES` for hunt bulk.
- Membership in `pendingBulkRetryIds` / `pendingDownloadBestIds` from work-queue.
- `releaseOnActiveJob` logic duplicated as pure check on id sets (not DB in web).

**Outputs:** `{ allowed: boolean; reason: string | null }` plus helpers:

- `partitionReleaseIds(ids, action, ctx)` → `{ eligible, blocked: { releaseId, reason }[] }` for bulk labels.

**Tests:** `tests/action-eligibility.test.ts` — table-driven cases aligned with `tests/bulk-downloads.test.ts` and batch partition behaviour.

**Refactor (incremental):** Optionally call shared partition from `batch-runner.partition` and `bulk-work-runner.enqueue` skip loop in a follow-up commit within same PR to avoid drift (recommended in Phase 1).

#### 2. Extend `GET /api/work-queue`

Add to `BulkWorkSummary` (or sibling field on snapshot):

```ts
pendingByKind: {
  retry: number[];
  download_best: number[];
};
```

Populated by one SQL per kind: pending `bulk_job_releases` joined to active `bulk_jobs`. Full id lists (typical lane ≤500; bulk jobs bounded by user selection). No hash shortcut in v1.

Update `BulkWorkSummary` type in `src/bulk/bulk-work-runner.ts`, route in `src/app.ts`, `web/src/api.ts` types-only import.

**Live:** No new event kind — existing `bulk_job` debounced `refreshWorkQueue()` already refetches snapshot (includes pending sets).

#### 3. Client wiring

**`web/src/composables/use-action-eligibility.ts` (new)**

- Accepts `Ref<WorkQueueSnapshot>` + optional `Ref<Set<number>>` for auto hints.
- `stateFor(releaseId, releaseStatus, action)` → computed-friendly pure call.
- `partitionSelected(selectedIds, releasesById, action)` for footer/lane labels.

**`App.vue`**

- Hold `bulkWork` / `workQueue` ref (already present).
- `provide(ACTION_ELIGIBILITY_KEY, …)` updated on socket + `refreshWorkQueue`.
- Replace `bulkBusy` boolean prop with **per-action** helpers: `isRetryBusy(releaseId?)`, or pass context to children once.
- Computed `bulkPrimaryLabel` / `bulkPrimaryDisabled` using `partitionSelected` for current selection + lane actions.
- Remove misleading globals: stop passing `isBulkWorkBusy` as row `download-busy` everywhere.

**Surfaces**

| File | Change |
|------|--------|
| `ReleaseRow.vue` | Replace `searchBusy`/`downloadBusy` with `actionState(kind)` from inject OR explicit props per action from parent using shared helper |
| `ReleasePanel.vue` | Drop persistent `isBusy`; disable during in-flight HTTP only; else eligibility |
| `ResolutionModal.vue` | Same for queue actions |
| `NeedsYouView.vue` / `WaitingView.vue` / `HandlingView.vue` | Lane buttons: partial count labels; row props from parent helper |
| `ActivityFooter.vue` | Accept `primaryDisabled` + `primaryLabel` from App (already props-driven) |
| `App.vue` Manual search | Keep `isStartingBatch` for single-flight POST; merge with eligibility for manual hunt |

**Accessibility:** Disabled buttons expose reason via `title` and `aria-describedby` linking to visually hidden span where `title` is insufficient on mobile.

### Out of scope (v1)

- Dedicated `GET /api/releases/:id/eligibility` endpoint.
- Cross-tab intent before POST returns.
- Redis-backed pending sets.
- Changing auto-hunt orchestrator scheduling.

## SpecFlow / edge cases

| Scenario | Expected |
|----------|----------|
| Release enqueued in bulk retry, status still `failed` | Row Retry disabled; reason “In bulk retry” |
| Release `search_queued` from auto-hunt on Handling | Hunt/retry disabled; reason mentions auto when `autoRetryCount > 0` |
| User selects 10, 4 in bulk job pending | Primary: “Retry 6 selected (4 busy)”; POST sends 6 ids |
| Lane “Retry all” with mixed eligibility | Button enabled if any eligible; label shows partial count |
| Hunt + bulk run together | Hunt row actions use status + batch queue; download uses bulk pending set |
| Socket disconnect | On resync, one `fetchWorkQueue` + release list heal |
| Fast double-click before socket | Server skip; button may briefly enable — acceptable |
| `try_peer` row action | Maps to `retry` eligibility |
| `take_copy` / `take_anyway` | Maps to `download_best` |
| Cancel download on row | Unchanged; not gated by bulk pending unless status says busy |

## Technical Considerations

- **AGENTS.md:** Web imports **types + pure functions** from `src/releases/action-eligibility.ts` only — no runtime server imports in components.
- **Performance:** Work-queue payload +2 int arrays sized to pending rows; refresh debounced like today (~same as search queue).
- **Single source:** Export `BUSY_STATUSES` from one module to shrink drift between batch and UI.
- **No polling** for eligibility.
- **Electron / packaged app:** Same API; no special case.

## Acceptance Criteria

### Functional

- [ ] `GET /api/work-queue` returns `pendingByKind` matching DB pending rows for active jobs.
- [ ] `tests/action-eligibility.test.ts` covers busy status, bulk pending membership, hunt searchable status, partial partition.
- [ ] Release row primary action disabled with visible reason when release is bulk-pending (test via component test or e2e-style web test if exists).
- [ ] Selection footer primary disabled when **zero** eligible releases in selection; label shows busy count when partial.
- [ ] Lane retry/download-all shows partial label (not global `bulkBusy` disable on rows).
- [ ] `ReleasePanel` Retry respects eligibility without relying on `isBusy` after navigation.
- [ ] Handling view row hunt disabled when `search_queued` (regression fix for `search-busy=false`).
- [ ] After `bulk_job` event, eligibility updates without full page reload (manual or vitest inject mock).

### Quality gates

- [ ] `yarn test:critical` and `yarn typecheck`.
- [ ] Extend `tests/bulk-downloads.test.ts` or work-queue route test asserting pending ids shape.
- [ ] Update `.cursor/rules/live-updates-events.mdc` only if new emit paths added (unlikely).

## Implementation Phases

### Phase 1 — Shared rules + API snapshot

- Add `action-eligibility.ts` + unit tests.
- Extend `summary()` / `workQueue()` with `pendingByKind`.
- Optional: wire batch/bulk enqueue to shared partition helpers.

### Phase 2 — Client context

- `use-action-eligibility.ts` + `provide` from `App.vue`.
- Debounced refresh already on `bulk_job` / `batch` — verify pending sets refresh.

### Phase 3 — Rows and panels

- `ReleaseRow.vue`, `ReleasePanel.vue`, `ResolutionModal.vue`.
- Remove coarse `bulkBusy` on row download; per-release state.

### Phase 4 — Bulk and lane chrome

- Footer/lane labels and disabled state in `App.vue`, `NeedsYouView`, `WaitingView`, `HandlingView`.
- Drop or narrow `bulkBusy` prop.

### Phase 5 — Manual verification

- Demo: `BULK_PACE_MS` slow job + click rows during pending window.
- Navigate Library ↔ Needs you ↔ release panel during job.

## Success Metrics

- Zero “enabled but server skipped” paths in manual audit script (checklist of 6 scenarios above).
- No restoration of global `isBulkRunning`-style freeze on unrelated rows.

## Dependencies & Risks

| Risk | Mitigation |
|------|------------|
| Client/server rule drift | Shared module + tests; refactor enqueue to use partition |
| Large pending id arrays | Same order of magnitude as lane size; monitor if jobs >2k ids |
| Auto vs manual false positives | Conservative generic “Search queued” when source unknown |
| Inject churn in virtual lists | Pure function call per row with stable context ref |

## References & Research

### Internal

- `src/batches/batch-runner.ts:22-34` — `SEARCHABLE_STATUSES` / `BUSY_STATUSES`
- `src/bulk/bulk-work-runner.ts:130-138` — `releaseOnActiveJob`
- `web/src/App.vue:997-1005` — `refreshWorkQueue`
- `web/src/components/ReleaseRow.vue:221-228` — `actionDisabled`
- `src/releases/next-action.ts` — maps UI `next.kind` → actions
- `src/auto-hunt/orchestrator.ts` — auto scheduling (reason copy only)

### Brainstorm decisions carried forward

- One eligibility model on all surfaces.
- Disable + reason; partial bulk labels.
- Derive client-side from enriched work-queue + release socket (no eligibility API v1).
- Lane buttons: partial labels (resolved in plan).

### Follow-ups (post-v1)

- Persist `search_source` / `retry_source` on release for accurate auto vs manual everywhere.
- Fold eligibility counts into Monitor `pending-work`.
