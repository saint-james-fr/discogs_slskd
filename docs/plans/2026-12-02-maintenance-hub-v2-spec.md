# Maintenance hub v2 — spec

**Status:** ready-for-agent (local)  
**Parent plan:** [2026-12-02-feat-library-maintenance-unified-plan.md](./2026-12-02-feat-library-maintenance-unified-plan.md)  
**ADR:** [0008-maintenance-session-from-report.md](../adr/0008-maintenance-session-from-report.md) (draft on branch `feat/maintenance-hub-v2`)  
**Tickets:** `.scratch/maintenance-hub-v2/issues/`  
**Mele evidence:** maintenance scan 2026-12-02 — 302 rows were `missing_file`/`unreadable` under Names & tags; 126/126 untracked items were non-music junk; Glenn Underground folders on disk absent from report (no filed tracks → folders never scanned).

---

## Problem Statement

Library **Maintenance** was built as one scan and one hub, but on a real library (deployed on mele) it fails the job users expect from maintenance:

- After a scan, leaving the page and coming back shows **nothing**, even though **maintenance** reports were written to disk. The hub behaves like a one-shot command, not a session tied to the latest report.
- **Scan again** replaces the whole page with a narrow progress treatment and hides prior results — confusing and unlike the rest of the app.
- **Names & tags** is misleading: it lists hundreds of **missing_file** / **unreadable** rows labeled **manual** with no action, while **Rescue missing** is empty (different finding type).
- **Untracked** is mostly false positives (covers, SMB temp files, partial downloads), while real on-disk albums that were skipped or never filed (e.g. Glenn Underground rips) **never appear** because folder scan only visits folders that already have a filed track.
- **Extra in folder** and **Check tracklist** do not help resolve “files on disk the index does not know.”
- **Duplicates** are read-only lists with no resolution path.
- **Bulk plan** is opaque: counts and a single confirm, no per-category impact (DB vs files), no opt-in matrix, no apply progress or stop.

Users need Maintenance to be a **durable session** from the saved **maintenance report**, correct **lanes** and actions, trustworthy **untracked** / **orphan** findings, a designed **duplicate resolver**, and a **bulk plan review** that states what will happen before anything runs — then one MR after scratch + mele verification.

---

## Solution

One **maintenance scan** still produces one **maintenance report** (paired markdown + JSON). The **Maintenance** page:

1. **Hydrates** from the newest completed report on load; scan replaces the session only when a new scan finishes (cancel keeps the previous session).
2. **Keeps prior results visible** during scan and apply, with full-width progress and cooperative stop.
3. Splits findings into lanes that match glossary language: **Names & tags**, **Broken files**, **Rescue missing**, **Untracked**, **Orphan folders**, **Extra in folder**, **Duplicates**, **Bulk plan review**.
4. Filters junk out of **untracked** at scan time (no separate junk lane).
5. Surfaces **orphan folders** (library album folders with audio but no filed track in that folder).
6. Offers row actions for broken files (including clearing stale filed references when the file is gone) and a duplicate **pick keeper** flow (not bulk-deleted).
7. Presents **bulk plan** as a review screen: per-action toggles, impact summary (retags, deletions, DB row effects where applicable), then apply with progress and cancel — still gated so apply only touches paths listed in the saved report JSON.

Ship as **one integration branch** (`feat/maintenance-hub-v2`), verify with scratch dev + mele deploy, then one MR.

---

## User Stories

1. As a collector, I want Maintenance to show my **last completed scan** when I open it, so that I do not have to rescan to continue fixing issues.
2. As a collector, I want a new scan to **update** that session when it finishes, so that I always work from current findings unless I cancelled mid-scan.
3. As a collector, I want **cancelled scans** to leave the previous session intact, so that a stop does not wipe my place.
4. As a collector, I want to see **past reports on disk** as context, so that I know scans are persisted even if I only view the latest by default.
5. As a collector, I want **progress** during a long library scan without losing the previous results, so that I know the app is working on a large library.
6. As a collector, I want scan progress to use **full-width** affordance consistent with the design system, so that the experience feels intentional.
7. As a collector, I want **Stop** on scan to work cooperatively, so that I can abort without corrupting session state.
8. As a collector, I want **Names & tags** to list only rename/tag classes, so that the lane name matches what I can fix there.
9. As a collector, I want **Broken files** to list `missing_file` and `unreadable` rows, so that missing paths and unreadable files are not mixed with tag work.
10. As a collector, I want a clear action on **missing_file** rows (e.g. clear stale filed reference), so that I am not stuck at **manual**.
11. As a collector, I want optional inclusion of “clear stale references” in **bulk plan apply**, so that I can fix many ghost paths in one controlled pass.
12. As a collector, I want **Rescue missing** to remain for “file on disk, store says missing”, so that rescue semantics stay distinct from broken filed paths.
13. As a collector, I want **Untracked** to list only plausible **music** files, so that covers and share temp files do not dominate the list.
14. As a collector, I want junk files **excluded at scan time**, not hidden in a separate junk lane, so that untracked stays actionable.
15. As a collector, I want **Orphan folders** for album folders with audio but no filed track, so that skipped or legacy rips (e.g. Glenn Underground) appear even when the DB never filed them.
16. As a collector, I want to **file or adopt** orphan audio into a release without re-downloading, so that on-disk rips can be reconciled deliberately (not auto-deleted by bulk cleanup).
17. As a collector, I want **Extra in folder** to show the actual untracked audio paths in that folder, so that I can act without guessing from counts alone.
18. As a collector, I want **Check tracklist** as secondary context on extra folders, not the primary fix, so that tracklist drift does not block folder-level rescue.
19. As a collector, I want **Duplicates** to show each copy with enough detail to choose a keeper, so that I understand what differs.
20. As a collector, I want a **duplicate resolution** flow (pick keeper, drop or unfile others), so that duplicates are fixable without bulk apply.
21. As a collector, I want duplicate resolution to stay **non-bulk** by design, so that keeping the wrong file is never one-click for the whole library.
22. As a collector, I want **Bulk plan review** to list what retagging will touch, so that I know tags will be rewritten before I confirm.
23. As a collector, I want **Bulk plan review** to list deletion candidates with reasons, so that I know which files would be removed.
24. As a collector, I want **per-category toggles** on apply (retag, delete copies, clear stale refs, …), so that I opt in to each class of change.
25. As a collector, I want apply to show **progress** and support **stop**, so that a long apply on mele-scale libraries is survivable.
26. As a collector, I want apply to remain gated on the **saved report JSON**, so that nothing deletes or retags off an ad hoc rescan.
27. As a collector, I want **release-scoped** maintenance (`?release=`) to still work, so that release page “check maintenance” stays valid.
28. As a server user (mele), I want the daemon to expose the same commands as desktop, so that browser Maintenance matches Tauri behavior.
29. As a maintainer, I want domain rules for clearing stale filed state to go through **decide**, so that store invariants hold.
30. As a maintainer, I want **GLOSSARY** terms for **Broken file**, **Orphan folder**, and **Maintenance session**, so that UI and IPC stay aligned.

---

## Implementation Decisions

### Testing seam (primary)

**One integration seam:** `library_maintenance` (scan, optional release scope) and **`load_library_maintenance`** (read existing report JSON path) both return the same **`MaintenanceDto`** shape the Maintenance page consumes. Tests prove scan output and hydrated output agree for a fixture library; UI tests prove lanes and empty/loaded states. **Apply** is a second seam: `apply_library_maintenance` with **options** (which action classes to run) and **cancel**, still reading only the report JSON — extend existing library-tools apply tests for gating and partial apply.

Confirm this seam matches your expectations; lower layers (`health_scan_parts`, `scan_folder`, `decide` for stale clear) are tested via this DTO or domain table tests, not separate product seams.

### Architectural

- **Maintenance session** = in-memory view hydrated from latest `maintenance-*.json` by default; explicit scan replaces on success (ADR 0008).
- **Report JSON** remains authoritative for bulk apply; toggles only enable subsets of actions **already computed** in that report/plan — no second disk scan on apply.
- **Lane split:** audit classes routed to UI lanes; counts and tab disable logic use lane-specific slices, not raw `rows.length`.
- **Untracked junk:** classified in core folder scan (`is_library_audio_name` / junk rules); junk never appears in untracked DTO (no junk tab).
- **Orphan folders:** library-root pass for child directories with audio and **no** filed track in that folder; distinct from per-release untracked inside indexed folders.
- **Stale filed reference:** new **`Input`** variant handled in **`decide`** (filed track whose path is missing → back to **missing** / clear path per existing outcome model); exposed as row command and optional bulk opt-in.
- **Duplicates:** extend duplicate groups in health payload with per-copy paths (and positions where known); resolver uses existing file delete + release handle pattern, not bulk plan.
- **Apply progress:** cooperative cancel on existing cleanup atomic or dedicated apply flag; progress surfaced to UI via mutation state and/or phased apply (chunked) without polling store — align with notice-driven cache rules where commits occur.

### API / IPC (contracts)

- **`load_library_maintenance`:** argument: report path or “latest”; returns `MaintenanceDto` (`canceled: false`, paths filled).
- **`MaintenanceDto` / `HealthDto`:** add orphan folder entries; extra-folder entries include untracked path list; duplicate entries include copy list; optional summary fields for plan review counts.
- **`apply_library_maintenance`:** arguments: `jsonPath` + **`MaintenanceApplyOptions`** (booleans per action class); returns `EnrichReportDto` with `canceled` when stopped mid-apply.

### UI

- Maintenance page: hydrate query on mount; scan/apply overlay does not unmount results.
- New lane **broken** (and **orphans**); rename/count logic per glossary.
- Plan tab becomes **review + apply** with toggles and progress.
- Duplicate lane: keeper selection UI (per group).

### Branch / delivery

- Work on **`feat/maintenance-hub-v2`** (dedicated worktree). **Do not** land partial worktree experiments on main without this spec’s ticket order.
- One MR after `just check` + scratch maintenance demo + mele smoke.

---

## Testing Decisions

- **Good tests** assert **user-visible outcomes**: DTO lane counts, filtered untracked length, hydrate returns same health as scan file, apply respects toggles and report gate, cancel leaves store unchanged for unfinished chunks.
- **Modules:** `dss-core` library health scan + tools (unit), `dss-api` maintenance commands (integration with fixture DB/files), `web` MaintenancePage + composable (vitest with IPC mock).
- **Prior art:** `seed_library_health_demo`, `MaintenancePage.test.ts`, `library_tools.rs` apply/candidate tests, `health_scan` / audit table tests.

**Acceptance commands:** `just test maintenance` (or filtered tests per ticket), `just check` before MR, `just dev-web --scratch-db --scratch-library` for UI, mele deploy for integration.

---

## Out of Scope

- Separate **junk** lane (junk is filtered, not shown).
- Automatic adoption/linking of orphan folders to Discogs releases without user action.
- Migrating legacy `health-*` / `cleanup-*` report filenames in existing data dirs.
- Re-downloading skipped releases as part of orphan cleanup.
- Bulk duplicate deletion.
- Migrating old Health route bookmarks beyond existing redirect.

---

## Further Notes

- Partial implementation may exist on worktree **`feat/maintenance-hub-v2`**; **reconcile or discard** against tickets before continuing — spec/tickets are source of truth, not unreviewed code.
- Mele scan reference: 271 `missing_file`, 31 `unreadable`, 0 rescue rows, 596 tag changes in plan, 0 delete candidates in that snapshot.