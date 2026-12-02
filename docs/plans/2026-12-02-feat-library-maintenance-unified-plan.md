# Library maintenance — unified scan and Maintenance page

**Status:** ready to implement (2026-12-02)  
**Brainstorm:** [2026-12-02-library-maintenance-unified-brainstorm.md](../brainstorms/2026-12-02-library-maintenance-unified-brainstorm.md)  
**Verify on:** `just dev-web --scratch-db --scratch-library` → `#/library/maintenance` (or `scripts/dev-library-health-demo.sh` for the Broadcast fixture)

## Goal

One library scan → one DTO → **Maintenance** UI (`UiTabRow` lanes + row fixes + bulk apply tab). Auto-write `maintenance-*` reports. Retire Health page and Settings enrich flow.

## Decisions (locked)

| # | Decision |
|---|----------|
| D1 | Route `library-maintenance`; rail leaf **Maintenance** (replaces Health) |
| D2 | Lanes via **`UiTabRow`** + `?lane=` (Collection status pattern); optional `?release=` |
| D3 | Scan completes → always save md+json `kind: maintenance` |
| D4 | Past reports on hub; list **maintenance-*** only in UI |
| D5 | Settings: enrich removed; **Open Maintenance** link on Library files |
| D6 | Apply uses report from last completed scan (same deletion gate as `enrich_library`) |

## Phase 1 — Core: one scan (`crates/`)

**Outcome:** `build_maintenance_from_disk` (name TBD) runs **one** pass: tag reads + `audit_from_disk` inputs + folder scans + `build_run_report` plan — reuse `build_report_from_disk` internals where possible instead of calling health then enrich separately.

1. Add struct **`MaintenanceScan`** (or extend existing report type) holding:
   - `HealthDto`-equivalent slices (rows, missing_on_disk, untracked, extra_copies, duplicates, summary)
   - `RunReport` / enrich plan (tag changes, deletions)
   - Scan timestamp for report filename
2. **Cancel:** wire `start_cleanup` / atomic flag through the unified pass (behavior of enrich today).
3. **Scope:** `Option<ReleaseId>` filter on filed tracks (parity with `library_health(release)`).
4. Unit/integration test in `crates/core` with small fixture tracks (no full corpus).

**Touch:** `library/audit.rs`, `library/report.rs`, `api/src/tools.rs`, `daemon` command map.

## Phase 2 — API & reports

1. New command **`library_maintenance`** (scan, optional release) → `MaintenanceDto` JSON for UI.
2. **`library_maintenance_apply`** (or `apply: bool` on same command with guard): reads **last written** maintenance report paths from scan response — no second disk pass for apply-only.
3. **`write_report_pair(..., "maintenance", ...)`** on completed scan; return paths in DTO.
4. **`list_library_reports`:** filter or tag kind for UI (`maintenance` only in web list).
5. Keep row mutation commands unchanged: `rename_track`, `write_track_tags`, `file_local_file`, `delete_untracked`.
6. Deprecate primary UX paths for `library_health` + dry-run `enrich_library`; keep IPC shims temporarily if tests need them, then remove in same PR series.

**Touch:** `api/src/report.rs`, `web/src/shared/ipc/bindings.ts`, `src-tauri/src/ipc/tools.rs`.

## Phase 3 — Web: `MaintenancePage.vue`

**Replace** `HealthPage.vue` + route rename.

1. **Router:** `library/health` → `library/maintenance`; redirect old hash for bookmarks.
2. **`AppShell`:** rail leaf Maintenance with count (row-level issues from last scan or live query).
3. **Page layout:**
   - `UiPageHeader` — Past reports, Scan again
   - `UiSummaryStrip` — to fix / agree / bulk counts
   - `UiTabRow` — lanes: `names`, `missing`, `untracked`, `dupes`, `plan` (disable at 0)
   - Per-lane list: reuse **HealthPage** row logic (settled rows, mutations, `actionLine`) but **UiReleaseRow**-style layout + `UiPill` in meta
   - **Plan tab:** `UiSettingsGroup` with Apply (danger) + open report path; no “Write report” (scan already wrote)
4. **States:** empty (scan CTA), `UiProgress` + Stop while scanning, error `UiEmptyState`.
5. **Release page:** link to `{ name: 'library-maintenance', query: { release } }`.
6. Delete issue cards / HTML tables / Save report button.

**Touch:** `features/library/MaintenancePage.vue`, tests from `HealthPage.test.ts`, `ReleasePage.vue`.

## Phase 4 — Settings & help

1. **`LibraryToolsSection`:** remove steps 1–2 enrich; keep Past reports component **moved** to Maintenance or shared import on Maintenance only.
2. **`FoldersSection` or Library files:** link **Open Maintenance**.
3. Update **`help-content.ts`** `library-health-vs-tools` → single maintenance story.

## Phase 5 — Verification

| Check | Command / action |
|-------|------------------|
| Critical paths | `just check` or targeted `cargo test` / `cd web && yarn test` if web-only slice |
| Demo UI | dev-web scratch or health demo script; scan, all tabs, rename/tag/file/delete, plan apply |
| Typecheck | `cd web && yarn typecheck` |

**Done when:** one scan on demo &lt;10s; six fixture issues visible across tabs; report file appears; apply gated; Settings has no second scan.

## Suggested PR order

1. **Core + IPC + DTO** (no UI) — tests prove one pass output matches old health+cleanup on fixture.
2. **MaintenancePage** (still call new command) — delete Health.
3. **Settings + help + report list filter**.

## Risks

| Risk | Mitigation |
|------|------------|
| Double I/O if scan+apply re-reads library | Apply reads **saved report JSON**, not rescan |
| Long scan blocks UI | Progress + cancel; spawn_blocking as today |
| `?lane=` + `?release=` interaction | Default lane = first with count &gt; 0 (mirror Needs you default) |

## Out of scope (YAGNI)

- Migrating `health-*` / `cleanup-*` filenames in data dir
- HTML draft polish (`docs/research/drafts/10-*` reference only)
- Legacy Node app