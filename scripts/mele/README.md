# One-off scripts — the 2026-11-22 library migration on mele

These are the throw-away scripts that ran against the migrated library and store during the 22/11 cleanup:
tags, duplicate deletion, the marker/`missing` repairs, and the path remap for the home server. They are kept
here as an audit trail, not as supported commands. The maintained tools are:

- `crates/core/examples/title_repair/` — the title repair, the review plan, and the retag/rename pass;
- `crates/core/examples/import_legacy.rs` — re-running the legacy import and replaying its tracklists;
- `crates/core/examples/find_duplicates.rs` — the duplicate report.

`apply_mele.rs` and `bench_mele.rs` are historical snapshots of the `dss_core::library::tools` API of that day.
Re-read `crates/core/src/library/tools.rs` before running them again. They sit outside `crates/core/examples/`
on purpose so `just check` does not build them. To run one:

```bash
cp scripts/mele/apply_mele.rs crates/core/examples/apply_mele.rs
cd "20 20 101 12 61 79 80 81 98 701 33 100 204 250 395 398 399 400git rev-parse --show-toplevel)" && cargo run -q -p dss-core --example apply_mele -- "<store app.db>"
rm crates/core/examples/apply_mele.rs
```

## The path mapping

The Mac sees the share at `/Volumes/storage`; mele sees the same files at `/mnt/storage`. The store always
contains the Mac path. Anything that runs **on mele** must remap it in memory, exactly as `apply_mele.rs` and
`bench_mele.rs` do; do not rewrite the paths in the store for one host.

## What ran, in order

1. **Tagging / duplicate pass on mele** — `apply_mele.rs`, dry run first. It remapped
   `/Volumes/storage` → `/mnt/storage`, scanned each release folder, wrote the tags, deleted only the duplicate
   candidates the dry run listed, and settled the rows. A backup of the store was taken first.
2. **Marker repair on the Mac** — `apply_markers.py`. The pass ran on mele, so `settle_rows` could not find the
   Mac paths and `tracks.tagged_at` stayed NULL. `/tmp/markers.tsv` (from the mele run) was applied to the Mac
   store, dry run first.
3. **Missing-path reconciliation** — `reconcile_missing.py`. Rows whose recorded path no longer existed were
   marked `missing` and the release counters recomputed. This is the script that cleared 386 rows after the
   release folders had been renamed (see the cleanup report); it clears the path, it does not re-point it.
4. **Cover rows** — `fix_cover_rows.py`. Cleared the rows a folder scan had paired with `cover.jpg`.
5. **Genres/styles backfill** — `backfill_genres_styles.py`, on the Mac. Copies the legacy app's
   `genres`/`styles` into the rebuild store for the 566 releases whose Discogs id matches, with `--apply`.

Every writing script takes a backup beside the store (`app.db.bak-*`) and is a dry run without `--apply`.

## Rekordbox path remap

The rename pass filled `title_repairs.new_path` (`old_path → new_path`, 1,254 rows). Rekordbox's `master.db`
was opened with its public SQLCipher format key and updated from that table:

- `djmdContent.FolderPath`, `djmdContent.FileNameL` and `djmdContent.Title` follow the new path/title;
- Rekordbox was closed (no process or agent) before the write;
- `PRAGMA integrity_check` returned `ok` after the replacement;
- 1,178 rows updated; 76 files from the audit were not in the Rekordbox collection.

Backups, in order: `~/code/backups/rekordbox-20261122-1903/` (before the first read),
`~/code/backups/rekordbox-20261122-2003/` (before the replacement). The full mapping is
`docs/reports/2026-11-22-rekordbox-paths.csv` (ignored by git, kept locally).

The generated `UPDATE`/`CHECK` SQL stayed in `/tmp/rb/` and is deliberately not committed: it is one run's data,
not a script. Regenerate it from `title_repairs.old_path`/`new_path` if the remap has to be replayed.

## Safety rules for a re-run

- Never run a writing script against the live store without a copy; open a snapshot with
  `sqlite3 "file:...?mode=ro"` for a dry run.
- Check the volume first: `ls /mnt/storage/darksoulseek/library` on mele, `/Volumes/storage/...` on the Mac.
- The pass deletes only paths the dry-run report listed. Do not add a second source of deletion candidates.
- If a folder was renamed at the release level, clearing `filed_path` (step 3) is not a repair. Re-point the
  rows by hand or with a reviewed matcher; the exact count still open is in the cleanup report.
