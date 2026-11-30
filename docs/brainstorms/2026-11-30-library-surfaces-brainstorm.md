# Library surfaces — brainstorm

Date: 2026-11-30 · Scope: `rebuild/` · Goal: one place that says what is wrong with the filed library, one place
that fixes it in bulk, and no tool that lies about what it does.

The trigger was the Settings → Library tools page: five groups, three of them doing parts of the same job, and one
of them (`Retag and rename`) promising something it does not do. Reading the code to reorganise the copy turned up
two data-integrity bugs in the bulk paths. The plan below starts by deleting, not by merging.

## The problem, as it stood

| Group | What it really does | Problem |
|---|---|---|
| Duplicate copies | `find_duplicates()` over the store | Read-only list with no next step, in a section about actions |
| Retag and rename | `retag_and_rename` → `rename_all` | Name is false (no tags written); moves files without updating the store |
| Tags and duplicate copies | `enrich_library` | The real cleanup pass; hides a deletion behind "clean up" |
| Files the folder holds for missing tracks | `file_local_file` | Duplicates the Library health page, with less context |
| Repoint the library root | `rewrite_paths` | Not maintenance at all: it is where the library lives |

Overlap: duplicates appear twice (a list and a deletion checkbox with different meanings), renaming appears twice
with different safety properties, and "file the rescued files" appears on two pages.

## What the code says

(Line numbers and sizes as of `be7064f`, before the concurrent jobs/diagnostics work.)

**1. The bulk rename corrupts the store.** `retag_and_rename` (`rebuild/src-tauri/src/ipc/tools.rs:315`) calls
`rename_all` (`rebuild/crates/core/src/library/tools.rs:580`), which does `fs.rename` and returns only counts — no
`from → to` map — then never calls `settle_library_rows`. Files move; `tracks.filed_path` keeps the old path. Every
renamed track becomes "missing" and every new file "untracked". `enrich_library` does persist
(`ipc/tools.rs:544` → `settle_library_rows`); this one does not.

**2. Both bulk rename paths can overwrite a file.** They rename to `plan_for`'s target
(`tools.rs:149`) with no collision check, and `StdLibraryFs::rename` (`crates/core/src/library/fs.rs:77`) is
`std::fs::rename` — it replaces the destination on Unix, and the cross-device fallback copies over it. Two tracks
titled "Interlude" in one folder, or an untracked file already holding the clean name, and one file is gone. The
per-row path is safe because it runs `unique_file_name` first.

**3. Every per-row fix triggers a full rescan.** `onSuccess: refresh` on rename, tag, file-it and delete in
`rebuild/web/src/features/library/HealthPage.vue` (301 lines). One click re-reads 15,453 tags over SMB. Any batch
built on today's page would freeze.

**4. The tag write is already one operation, with two entry points.** `write_track_tags`
(`crates/core/src/library/local_file.rs:178`) and the cleanup pass both build their patch with `patch_for_track` and
write through `FileTagWriter`. There is no duplicated logic to remove; the question is only which surface offers the
bulk.

Sizes at the start: `HealthPage.vue` 301, `LibraryToolsSection.vue` 358, `ipc/tools.rs` 702,
`library/report.rs` 906, `library/tools.rs` 934. The 1,000-line budget is a real constraint on this work.

## What died, and why

| Idea | Verdict | Reason |
|---|---|---|
| "Apply without a report, after a warning" (hybrid gating) | Rejected | The backend refuses a deletion the report does not list, so apply must write a report anyway. Hybrid = the same flow, a modal, and a second code path. |
| Replace Library health with one big page | Deferred | Merging the pages before unifying the two scanners (`audit_from_disk` vs `build_report_from_disk`) makes one page print two truths. Each surface keeps one job instead. |
| A checkbox matrix for what to fix | Rejected | The findings list already has a filter. Filter = selection; a second selection mechanism means reconciling "row fixed while bulk selected". |
| Bulk "delete duplicate copies" | Rejected | `duplicates()`'s own doc says *"Nothing here deletes. A duplicate is a claim about which file to keep, and that call is the reader's."* The only safe deletion is the cleanup pass's lower-quality copy inside one album folder — a different rule. |
| Bulk delete of untracked files | Rejected | Stays per-row. A bulk delete of files no track claims is the most dangerous button in the app for the least time saved. |
| JSON as the apply's input | Rejected | The authorisation set lives in the scan result in memory. The file is output for humans and tooling; a format with one consumer does not need a contract. |

## The model

Two surfaces, one job each:

| Surface | Owns | Never does |
|---|---|---|
| **Library health** (page) | Scan, explain, per-row fixes, bulk rename, bulk file-rescued, read-only duplicate list, report export | Touch tags in bulk; delete a duplicate |
| **Settings → Library tools → Clean up** | Dry run, then bulk tag enrichment and deletion of lower-quality copies | Rename; list duplicates; repoint |

Plus:

- **Settings → Folders**: Repoint the library root, with an `N filed paths match` preview.
- **Release page** (phase 3): "Check this release" — the single-release path, which today costs a full scan.

## The plan

**Phase 0 — delete, don't build.**

- Remove the Retag and rename group, its command, `RenameReportDto`, `rename_all`/`Renamed`, the `renameFiles`
  option in the cleanup pass (`Renaming::Yes`), and `RunReport.renames`. Rename has no safe bulk home today; delete
  it rather than port the bug.
- Remove "Files the folder holds for missing tracks" (Library health has it, with context).
- Move Duplicate copies to the Library health page as a read-only section; extend `HealthDto` with `duplicates`
  (store-only, no scan cost). Delete the Settings group.
- Move Repoint to Settings → Folders, with a preview count.
- Result: Settings → Library tools is one group — *Clean up: write tags, delete lower-quality copies*.

**Phase 0.5 — break the rescan loop.** Per-row mutations update local state (drop the row, decrement the summary
cells); the scan button becomes the only way to rescan. This is the bug fix that makes phase 2 possible.

**Phase 1 — export.** `save_library_report` writes `<data>/library-report.md` and `library-report.json` from the DTO
the page already holds. New modules (`ipc/report.rs`, `library/export.rs`) so neither `ipc/tools.rs` nor
`library/report.rs` crosses 1,000 lines. Diagnostic only: what is wrong, never what the app would do about it.

**Phase 2 — safe batch fixes.** `rename_many` and `file_many` built on the per-row implementations
(`rename_filed_track`, which uses `unique_file_name` and `Input::TrackRepathed`; `file_local_file`), returning
per-item results. The UI chunks 25 at a time: progress, cancel, failures inline, in-place update, no rescan. Rename
confirms with a count and the external-app warning, and appends to the rename log — today only `enrich` writes it,
and it is the only thing Rekordbox can follow.

**Phase 3 — "Check this release"** from the release page: scan one folder, same row shape. This is the fix for the
one-file path and the highest-value item not yet scheduled.

**Not in scope:** merging the pages, unifying the two scanners, bulk-deleting copies, bulk-deleting untracked files,
reading the JSON back.

## User paths

**A. The monthly tidy.** Scan (minutes; needs progress and a cancel) → the findings → *Tags* → Clean up → dry run →
tick tags → apply. Then *Names* → **Rename all 190** → confirm the external-app warning → done. Two long operations,
no rescan between them.

**B. One file is wrong.** Today: scan 15,000 files to rename one, then find it among hundreds of flat rows with no search —
worse than before. Phase 3 is the answer ("Check this release"); search on the page is the stopgap.

**C. Export and share.** Save report → two paths → read the markdown. Decide whether the markdown carries every
untracked path or a count with the full list in the JSON.

**D. I moved the drive.** Finder move → Settings → Folders → new path → Repoint with `1,204 paths match` → Repoint →
then scan. The preview is what makes this safe, and this path is the least exercised code in the app.

## Copy decisions already agreed

**Diagnostics, the rollup check** (`DiagnosticsSection.vue`, `doctor.rs`):

- name: `rollup agrees with tracks` → **`track counts agree with the tracklist`**
- detail: `133 releases disagree` (kept)
- hint: *"Those rows show counts and statuses that are out of date. Repairing recalculates them from the tracklist —
  nothing is downloaded, moved or deleted."*
- result: `Repaired 133 releases.` → **`Repaired 133 releases — 112 no longer count as complete.`**

**Diagnostics, the red pill** (`DiagnosticsSection.vue:141`): it is wired to `view.ok`, the whole report, but it sits on the export
row, so it reads as "saving a bundle is broken". Move it to the Checks header as a count (`1 failing` / `All pass`)
and drop the footer sentence so one verdict exists, not three.

**Library tools, per tool** — each row answers *what it does*, *what you get*, *what to do next*:

- Clean up: *"Writes Discogs tags into filed files and deletes lower-quality duplicate copies inside one album
  folder. Applying only deletes what the last dry run lists."*
- Duplicates (on the health page): *"Lists every track you have filed more than once. Read-only — which copy to keep
  is your call."*
- Repoint: *"After you moved the library folder yourself, point darksoulseek at it. Rewrites saved paths; it does not
  move files."* Plus the preview count and a zero case: *"No filed path starts with that root — nothing changed."*

## Live-data appendix: the 133 rollup drift (2026-11-30)

Checked read-only on a copy of `~/Library/Application Support/com.darksoulseek.rebuild/app.db`
(2,819 releases, 15,453 tracks, 406 sources, schema 18).

| Column | Releases wrong | Direction |
|---|---|---|
| `track_count` | 4 | stored higher (12 stored, 6 rows) |
| `wanted_count` | 90 | stored higher, all 90 |
| `filed_count` | 110 | higher 109, lower 1 |
| `wanted_missing_count` | 72 | stored lower, all 72 |
| `active_transfer_count` / `source_count` | 0 | — |
| `status` | 112 | all `complete` → `not_hunted` |
| **Union** | **133** | |

All 133 appear in the `library_repairs` audit table written by the Nov 26–27 maintenance passes; 0 are untouched by
them. The pass rewrote tracks directly (e.g. release 121: *"file missing: queued for a re-download"*) and never
recomputed the release rollups. The tracks are the truth; the stored rollup is optimistic.

Repair, dry-run on the copy inside a transaction and rolled back: 133 count rows, 112 status rows, under 100 ms,
converges to zero disagreements, idempotent. After it: `complete` 1,318 → 1,206, `not_hunted` 813 → 925, "In
library" −112 (collection 1,314 → 1,183). The repair touches six counters and `status` on `releases` only; it
writes no track, source, transfer, history row or file, and enqueues no job.

Known quirk: the 40 releases whose every track is unticked read "never hunted" rather than "nothing wanted", because
`nothing_wanted` is reserved for `skipped` in `Rollup::status`. That is a domain decision, not a repair bug.

## Invariants this work installs

- One selection mechanism per screen: a row, or "all in this view". Never both.
- `duplicates()` is listed, never bulk-deleted.
- Report is output. Authorisation lives in the scan result in memory.
- One safe rename implementation (`rename_filed_track`); no path without `unique_file_name`.
- A fix updates the page in place. Rescans are explicit.
- No file crosses 1,000 lines.

## Risks and open questions

- **Scan cost is unmeasured.** The 15k tag reads over SMB are the price of every visit; measure before phase 2 and
  design progress/cancel from the measurement, not a guess.
- **Deleting `retag_and_rename` and `RunReport.renames`** touches report tests and the corpus; the phase 0 commit
  must update them, not delete coverage.
- **Two tag entry points remain** (per-row on the page, bulk in Clean up) sharing `patch_for_track`. Acceptable, but
  the copy must say which one is bulk.
- **The markdown's size** with hundreds of untracked paths — decide before writing it.
- Phase 3 may be the better first investment if the one-file path bothers you more than the monthly tidy.

## Sequence (conventional commits)

1. `fix(rebuild): delete the bulk rename that never repointed the store`
2. `refactor(rebuild): move duplicates and repoint out of Library tools`
3. `fix(web): stop rescanning the library after one row is fixed`
4. `feat(rebuild): export the library report as markdown and json`
5. `feat(web): rename and file in bulk from the findings`
6. `feat(web): check one release from its page`
