---
date: 2026-11-09
topic: scoped-auto-hunt
---

# Scoped auto hunt (search + download best)

## What We're Building

A **persistent auto mode** on **Hunt → Auto**: set a **collection filter** (same shape as library hunt / `BatchFilter`), turn it **on**, and the server keeps feeding the existing hunt + download machinery until you turn it off or **disk space guard** blocks new downloads.

**Happy path**

1. Matching releases that **need a search** are queued through the normal batch runner (`not_searched`, `no_good_match`, `failed` with a searchable status—same eligibility rules as today’s bulk hunt, not a new list).
2. When a hunt **ends in `candidates_found`**, auto immediately tries **download best** for that release (single-release `queueBestCandidates` semantics).
3. Matching releases that **already have `candidates_found`** when auto turns on (or when they re-enter the filter) get **download best** without being re-searched first—unlike library “hunt all”, which can re-search `candidates_found` because it uses `SEARCHABLE_STATUSES`.
4. Releases that bulk **Download best** would skip (`belowFloor`, contested/incomplete best, offline peers, disk guard) are **skipped**; auto does not pause the pipeline.

**Toggle off:** in-flight searches and transfers finish; no new auto top-up hunts and no new auto download-best calls.

**Auto page** shows: on/off, read-only filter summary while on (edit only when off), counts for the scoped slice (need search / in flight / need download / skipped this session), disk-guard banner, and a short activity line tied to the existing log style.

**Help:** new **Hunt → Auto** section in `HelpView` (filter, toggle, unattended rules, disk floor, Needs-you skips, turning off).

## Why This Approach

Hunt already runs in the background; **Download best** on Search queue is still manual. Auto closes that gap for a **defined slice** of the library without unattended downloads for the whole catalog.

**Settings + server orchestrator** (v1): `enabled` flag + serialized filter in `settings`, same pattern as match / disk / auto-retry. Hooks: after each release search settles; when the runner has capacity and auto is hungry for more hunts. Reuses `selectReleaseIds`, batch runner, `queueBestCandidates`, disk guard, socket events—no job table yet.

Rejected for v1: download-only hook; explicit job/history table (revisit if users need audit).

## Acceptance Criteria

- User can open `/hunt/auto`, configure filter (off), enable auto, and see status update live without polling.
- With auto on, a release in scope that lands on `candidates_found` queues download of rank-1 when allowed, without clicking **Download best**.
- With auto on, runner eventually receives hunts for in-scope releases in **need search** statuses until none remain or auto is off.
- Turning auto off does not cancel the current batch or active transfers.
- Changing filter requires auto off (controls disabled while on).
- Manual library hunts and manual **Download best** still work; auto does not block them.
- App restart with auto enabled in settings resumes orchestration (settings read fresh at use time).
- Disk guard enabled and tripped: auto stops scheduling new downloads (and does not keep hunting ahead if that would only pile up undownloadable candidates—see below).

## Key Decisions

| Area | Decision |
|------|----------|
| Placement | Hunt stage **Auto** beside Search queue and Transfers (`HuntStage` grows a third value; default hunt route can stay queue). |
| Scope | `in_collection = 1` only; manual search rows never auto-download (existing bulk rule). |
| Filter | Reuse `SelectionFilter` / `BatchFilter` fields: status, statuses, q, letter, decades, genres, styles. |
| Default when no status filter | **Need search:** `not_searched`, `no_good_match`, `failed` (runner searchable). **Need download:** in-scope `candidates_found` that would appear on Search queue (`!allCandidatesBelowFloor && !hasContestedCandidates`). |
| Re-search | Auto **never** re-hunts plain `candidates_found` unless the user’s status filter explicitly targets re-hunt scenarios (out of scope for default). |
| Needs you | Same skips as bulk download best; no auto-pause. |
| Toggle off | Finish in-flight work only. |
| Filter edit | Auto off first. |
| Throughput | Existing batch size, concurrency, and `MAX_BATCH_REQUEST` (2000) per top-up—no Auto-specific cap. |
| Disk guard | When a download would fail `requireFreeSpace`, skip that release. If guard is enabled and space is below minimum, **pause all auto scheduling** (no new downloads, **no new auto hunt top-ups**) until space is OK again—manual hunts unchanged. Surface state on Auto page. |
| Live updates | Orchestrator emits normal `release` / `batch` / `activity` events; no new socket kind in v1. |
| Help | Document Auto alongside existing hunting / Download best copy. |

## Coexistence and Edge Cases

- **User-started batches:** Auto top-up calls the same `startBatch` APIs; batches queue behind existing work (`batchesAhead` unchanged).
- **Release leaves scope:** If filter changes after off→on, releases no longer matching are not auto-fed; already-queued batch rows behave as today (runner may skip stale `search_queued` rows).
- **Status filter narrower than defaults:** User-chosen `status` / `statuses` on Auto replace the implicit need-search / need-download sets for that dimension only.
- **Below-floor / contested already in `candidates_found`:** Not on Search queue today; auto does not download them; they remain for Needs you / manual actions.
- **Offline peers on best candidate:** Same skip reason as bulk; auto continues.
- **No good match after search:** Stays `no_good_match`; auto may re-hunt on a later top-up cycle if still in scope (searchable).
- **Activity visibility:** Log lines prefixed or scoped so Monitor can distinguish “Auto: …” from manual bulk actions (wording only; same `activity` events).

## Non-Goals (v1)

- Scheduled / cron windows.
- Per-release auto exceptions or priority.
- Auto **Allow below floor** or contested overrides.
- Separate transfer concurrency from today’s download service.
- New job history table or export.

## Open Questions

None.

## Resolved Questions

- Persistent daemon with scoped filter; full pipeline; Hunt → Auto placement.
- Settings orchestrator, not job table.
- Needs-you skips; toggle-off finishes in-flight; filter edit requires off; batch limits unchanged.
- Default statuses aligned with runner + Search queue visibility rules.
- Help content required at ship.
- Survives restart via settings storage.
- **Disk-blocked:** pause auto hunts and auto downloads; manual hunts still allowed.

## Next Steps

→ `/workflows:plan` for settings keys, orchestrator module, batch-completion hook, `GET/PATCH /api/auto-hunt` (or settings extension), route + Auto view, disk-block interaction, tests (`app.inject` + one Redis-free orchestrator test).
