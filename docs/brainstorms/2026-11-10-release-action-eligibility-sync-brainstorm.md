---
date: 2026-11-10
topic: release-action-eligibility-sync
---

# Unified release action eligibility (UI ↔ server)

Builds on [bulk activity footer](2026-11-10-bulk-activity-footer-brainstorm.md): async bulk is done; this pass makes **clicks match reality** everywhere.

## What We're Building

Follow-up to the bulk activity footer: **one eligibility model** so every surface (library rows, handling/needs-you lanes, release panel, resolution modal, bulk selection bar, hunt queue) agrees on whether Retry, Download best, Hunt, or lane actions are allowed *right now*.

Today the server already skips duplicates (`BUSY_STATUSES`, `releaseOnActiveJob`, batch merge rules), but the client often still shows actionable controls—local `isBusy` refs, status-only checks, and aggregate `work-queue` data do not cover releases sitting in `bulk_job_releases` pending before status flips. Users can click again; the server no-ops or skips, which feels broken even when data stays correct.

**Acceptance (product):**

- No actionable Retry / Download best / Hunt control on a release that the server would skip as busy.
- Bulk primary never implies all selected releases will run when only a subset is eligible; label shows the split.
- Navigating between Library, Handling, Needs you, Hunt, and the release panel shows the **same** disabled state without reload.
- After socket reconnect or tab focus, eligibility matches server within one `work-queue` / list resync (existing debounce pattern).

Toasts stay for “queued N”; they are not the only guard against double-clicks.

## Why This Approach

### Approaches considered

**A — Client-only heuristics (`release.status` + guesswork)**  
Pros: no API change. Cons: wrong during bulk pending window and after navigation; duplicates server rules. Rejected.

**B — New eligibility API per release (`GET /api/releases/:id/actions`)**  
Pros: always accurate. Cons: N+1 or fat list payload; second contract to maintain. Defer unless B proves insufficient.

**C — Shared pure rules in `src/` + richer snapshots + tighter live refresh (chosen)**  
Pros: one algorithm tested beside existing skip logic; web imports **types + pure functions only**; matches AGENTS layering; reuses `work-queue`, search queue, and `release` socket events. Cons: must extend snapshots so the client knows **membership** in active bulk jobs, not just `done/total`.

### Recommendation

Mirror server skip reasons in a single module (e.g. `src/releases/action-eligibility.ts`) used by tests and imported as types/pure logic in `web/`. Feed it:

- `release` row fields (status, flags the server already exposes on lists)
- `WorkQueueSnapshot` (search + bulk), extended in v1 with **pending release id sets** per active bulk kind (or equivalent compact structure)
- Optional **source** hints where known (manual vs auto-hunt) for reason strings

On `release`, `batch`, and `bulk_job` events, debounced refetch of queue snapshots (existing pattern in `App.vue`) plus row updates from socket keep all pages aligned without polling.

**Bulk bar:** compute eligible subset before POST; disable primary when eligible count is 0; label when `selected ⊂ eligible` (e.g. “Retry 12 selected (5 already busy)”). Server remains authoritative on POST.

**Per-control UX:** disable + accessible reason (`title` / `aria-describedby`); no silent dead clicks.

## Key Decisions

- **Scope v1:** All surfaces equally—rows, panels, modals, footer/lane bulk, hunt—one composable/store fed from `App` snapshots.
- **Source of truth:** Server rules; client **derives** UI state from snapshots + release rows, not ad-hoc `isBusy` toggles (remove or narrow local busy flags to in-flight HTTP only).
- **Live sync:** Keep socket-first model; strengthen data on `bulk_job` refresh so pending bulk members are visible before `release.status` changes.
- **Blocked UX:** Disabled control + human reason; bulk actions show partial counts.
- **Auto-hunt:** Same disable rules; reason **distinguishes auto vs manual when source is known**, else generic busy (“Search queued”).
- **Idempotent POST:** Still allowed server-side for race edges; UI should make those races rare.
- **Out of scope v1:** Cross-device “intent” before enqueue returns; full eligibility API; redesign of auto-hunt orchestrator.

## Resolved Questions

- Priority: all surfaces, not just footer or rows.
- Blocked UX: disable + reason (not silent, not click-to-toast-only).
- Truth model: derive client-side with **better push/snapshot data**, not a separate eligibility microservice.
- Auto-hunt copy: prefer differentiated reason when source is known.

## Open Questions

- Exact shape of bulk pending membership on `GET /api/work-queue` (full id list vs per-kind `Set` serialized as number[])—plan picks smallest payload that keeps list views correct when hundreds of releases are pending.
- Lane-level “retry all” / “download all”: same partial-eligibility label as selection bulk, or lane stays all-or-nothing disable?

## Next Steps

→ `/workflows:plan` — `docs/plans/2026-11-10-feat-release-action-eligibility-sync-plan.md` (implement shared eligibility module, snapshot extension, composable, surface wiring).
