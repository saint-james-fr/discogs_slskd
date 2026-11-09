---
date: 2026-11-09
brainstorm: docs/brainstorms/2026-11-09-scoped-auto-hunt-brainstorm.md
---

# Plan: scoped auto hunt

## Acceptance

1. **Hunt → Auto** at `/hunt/auto`: filter panel (edit only when auto is off), on/off toggle, live counts, disk-block banner.
2. Auto **on** + filter saved: server tops up hunts for in-scope releases in searchable statuses; does **not** re-hunt plain `candidates_found` unless the user’s status filter forces it.
3. When a scoped release settles on `candidates_found` and passes Search-queue visibility rules, server calls the same logic as **Download best** for that release (no `allowBelowFloor`).
4. Auto **off**: no new top-ups or auto download-best; in-flight batch + transfers unchanged.
5. Filter PATCH rejected while enabled; user must turn off first.
6. Disk guard enabled and below minimum: **pause all auto scheduling** (hunts + downloads); manual `POST /api/batches` still works.
7. Settings survive restart; `GET /api/config` exposes read shape for the UI (booleans + filter, not secrets).
8. `HelpView` documents Auto (link to Hunt → Auto).
9. Activity log lines include an **Auto:** prefix when the orchestrator acts.

## Settings

| Key | Value |
|-----|--------|
| `auto_hunt_enabled` | `"on"` / `"off"` |
| `auto_hunt_filter` | JSON string: `SelectionFilter` (same validation as `parseSelectionFilter`) |

`src/settings/auto-hunt-settings.ts`: `loadAutoHuntSettings`, `saveAutoHuntSettings` (read fresh each orchestrator tick).

## Orchestrator

**New:** `src/auto-hunt/orchestrator.ts`

| Export | Role |
|--------|------|
| `createAutoHuntOrchestrator(deps)` | Holds `db`, `runner`, `downloads`, `freeSpace` reader |
| `onReleaseSearchSettled(releaseId, status)` | If enabled + in scope + `candidates_found` + hunt-queue eligible → `queueBestCandidates(db, downloads, [releaseId])` |
| `maybeTopUpHunts()` | If enabled + disk OK + runner not saturated → resolve ids needing search, call `runner.start(...)` capped by `MAX_BATCH_REQUEST` and empty `batchSize` slot logic |
| `onEnabledTurnedOn()` | `maybeTopUpHunts()` + sweep in-scope `candidates_found` (batch download-best with id list, paced) |
| `isDiskBlocking()` | Same folders as download service; uses `readDiskSpace` + `loadDiskSpaceSettings` |
| `inScope(releaseId)` | Filter match via shared SQL (`selectionWhere` + release id) |

**Deps wired in** `src/server.ts` (and test `buildApp` options if needed): pass orchestrator into batch runner / search completion path.

### Hunt top-up status set (default, no user status filter)

Intersect filter with:

- `status IN ('not_searched','no_good_match','failed')` **and** `partitionSearchable` acceptance (reuse batch-runner export or duplicate the status check in SQL minimally).
- Exclude `search_queued` / `searching` (already busy).

### Download sweep set

Intersect filter with `candidates_found` and the same predicates as `isHuntQueueItem` (not all below floor, not contested)—mirror server-side using existing column flags on list query or small helper in `src/auto-hunt/eligibility.ts`.

### Triggers (event-driven, no browser polling)

1. End of `searchRelease` / `processRelease` when status updated → `onReleaseSearchSettled`.
2. Batch `state = completed` → `maybeTopUpHunts()` (if auto still hungry).
3. `POST /api/auto-hunt` enable → `onEnabledTurnedOn()`.
4. After a successful auto `queueBestCandidates` for one release → optional `maybeTopUpHunts()` if runner idle (keeps pipeline full).

Do **not** add `setInterval` in the browser. Server may use a short debounce mutex so concurrent settles do not double top-up (in-process flag).

## HTTP

| Method | Path | Body | Notes |
|--------|------|------|-------|
| GET | `/api/auto-hunt` | — | `{ enabled, filter, counts: { needSearch, searching, needDownload, diskBlocking }, pausedReason? }` |
| PATCH | `/api/auto-hunt` | `{ enabled?, filter? }` | `filter` only when `enabled` false; validate filter like batches |

Include `autoHunt` slice on existing `GET /api/config` for first paint (optional mirror of GET).

## Web

| File | Change |
|------|--------|
| `web/src/route.ts` | `HuntStage`: `"auto"`; path `/hunt/auto`; labels; `HUNT_STAGE_PATH` regex |
| `web/src/api.ts` | types + `fetchAutoHunt` / `patchAutoHunt` |
| `web/src/components/AutoHuntView.vue` | **new** — filter UI (extract or mirror library `batchFilter` controls), toggle, counts, disk banner |
| `web/src/App.vue` | Hunt subnav third tab; render `AutoHuntView`; command palette entry |
| `web/src/help-nav.ts` | `kind: 'hunt', stage: 'auto'` |
| `web/src/components/HelpView.vue` | section + link |
| `tests/route.test.ts` | `/hunt/auto` parses |

Reuse `filter-panel` / facet patterns from library where cheap; no release list on Auto in v1 unless counts need a drill-down link (“View in library” with query params).

## Batch runner touch

Minimal: optional `onReleaseSettled?: (releaseId, status) => void` in deps, called from `processRelease` after `searchRelease` returns (after batch counters updated, outside transaction if any).

Alternatively hook only in `run-release-search.ts`—prefer **one** call site after release row is committed.

## Live updates

Orchestrator does not emit new event kinds. Existing `emitChange` from search/download/batch writes refresh Auto counts when the client subscribes to `release`/`batch` and re-fetches `GET /api/auto-hunt` on those events (same pattern as other views—hook in existing live handler, not polling).

## Tests

| File | Cases |
|------|--------|
| `tests/auto-hunt.test.ts` | enable + filter → top-up creates batch; settle → `candidates_found` → download queued; below-floor skip; off → no top-up; PATCH filter while on → 400 |
| `tests/auto-hunt-disk.test.ts` | disk guard on + low space → top-up refused; manual batch still accepted |
| `tests/route.test.ts` | `parseHuntStage('/hunt/auto') === 'auto'` |

Use `buildApp` + `fake-slskd`; Redis tests not required unless orchestrator uses telemetry store (it should not).

## Implementation order

1. Settings module + GET/PATCH routes + unit validation tests.
2. `eligibility.ts` (scope + status sets).
3. Orchestrator + wire `onReleaseSettled` + batch completed.
4. Auto page + routing + live refetch.
5. Help copy.
6. `yarn typecheck` + `yarn test` (Redis up per AGENTS.md).

## Out of scope (v1)

Job history table, auto below-floor, scheduled windows, changing `MAX_BATCH_REQUEST`.
