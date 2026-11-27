# Library repair — 2026-11-27

The store, the files, the tags and Rekordbox were aligned against each other. This is what changed, what the
evidence was, and what is left.

## Method

1. **Tag audit** over all 6,597 filed files (`library_audit`): the stored `tracks.title`, the file name, and the
   file's own `TITLE`/`TRACKNUMBER` tags. The legacy app's tag policy was **fill-empty**, so a non-empty tag is the
   peer's own evidence — except at positions the 2026-11-22 repair retagged.
2. **Per-release alignment** (`library_align`): which file actually holds which Discogs title, by the app's own
   matcher and the file's name, unique on both sides. `identity` = the current pairing is right; `permutation` = the
   right files are assigned to the wrong positions.
3. **Repair** (`library_repair`), two passes: paths for permutations, `Title.ext` names for the rest, title fixes
   where the tag and the name agreed against the store, and tags written where a permutation changed the position.
4. **Rekordbox** (`scripts/apply-rekordbox-repairs.sh`, SQLCipher with the public Rekordbox 6 key): `FolderPath`
   (which holds the full path), `FileNameL` and `Title` updated for every renamed or retitled file.

The three true permutations were confirmed by independent evidence:

- **Scan 7 — Black Moon Rising**: file 03 (337 s) matches Discogs B2 *Introducing Scan-7* (335 s), file 04 (300 s)
  matches B1 *System Work* (297 s). The store's positions were the wrong side, not the file names.
- **Golden Donna — CGI001**: files/tags say Colditz is track 3 and Soft Escape II track 4; the second repair pass
  had swapped the store titles by Discogs order.
- **Sugarhill Gang — Rapper's Delight**: long/short versions swapped between positions A and B.

## Result (same library, after the listening review and your answers)

The first audits inflated `name_wrong` twice: `library_stem` strips trailing number words ("Climax V 1.1") and the
old matcher missed a title prefix. Both are fixed, and the review then settled what names could not.

| class | before | after |
|---|---|---|
| agree | 5,007 | **6,252 / 6,283 filed (99.5 %)** |
| name_wrong | 1,487 | **0** |
| title_wrong | 8 | **0** |
| tag_wrong | 2 | **0** |
| no_title_tag | 5 | **0** |
| disagree | 7 | **0** |
| missing_file | 50 | **0** (47 unfiled and queued for re-download) |
| unreadable | 31 | 31 (Buggles sample WAVs) |

6,283 filed files remain (250 were deleted with their tracks). The corpus's filed-path ratchet went from **488 to
2** exceptions.

Applied, all in the store's `library_repairs` table:

- **4,414 path assignments**, **4,445 file renames**, **261 tag writes**, **6 title fixes** and 4,445 Rekordbox
  path/title rows from the automatic passes.
- **464 listening-review decisions** (211 `assign`, 253 `not-release`): 204 files moved to the track the reviewer
  heard, 275 tracks cleared, 204 tags written, 204 Rekordbox rows; 6 stale paths remapped through their position.
- **250 files deleted** (7.9 GB) whose tracks the review marked not-on-release, except the two "keep it" notes and
  the 2000 Black part-2 file (moved to *2000 Black: Good Good 2*, where it belongs), plus 3 duplicate files and 6
  emptied folders. 223 Rekordbox rows removed, `PRAGMA integrity_check` ok.
- Three corrupted tracklists rebuilt from Discogs: Return To Forever 12 → 6 tracks, Discomatin Edits 01 8 → 4, Jay
  Player 3 → 2, each with its duplicate files removed.
- Final title/name fixes: Theo Parrish duplicate removed, Gemini's unknown track titled *Unknown*, Reggie Dokes'
  AIFF tags written, Discomatin's ampersand title, Hometown filed.

The heuristic the review proves is now in the tool: `library_reconcile --allow-orphans`. On the pre-review state the
same reconciliation proposed **0 moves** and skipped 30 releases; with the flag it proposes **85 moves and 94
clears** — 85 of the 108 position moves the review made by hand. The remaining 23 needed ears (names unrelated) or
hit the 4 releases whose decisions conflict.

## Your answers, applied

- **Usability Now**: the old-name copies deleted; *Common Law* (C2) is wanted again so it re-downloads.
- **Open Sky Unit**: the numbering is the truth — `02.wav` is *At Man* (A2) and `06.wav` is *Valerie (Only the
  Melody)* (B3); both are filed and tagged, all six tracks now agree.
- **Pharoah Sanders — Africa**: the three alternate takes are not on Discogs; tracks 9–11 and their files removed,
  leaving the eight release tracks.
- **Steve Reich — Music For 18 Musicians**: both sides marked missing, the 13-section CD folder left untouched.
- **Deleted tracks will not come back by themselves**: all 249 tracks whose files were deleted for being
  not-on-release were still `wanted=1`, so the app would have re-downloaded them. They are `wanted=0` now; the 47
  vanished files were unfiled and set `wanted=1` to re-download.

## Purge (your "YES PURGE")

Every audio file on the library volume that no `tracks.filed_path` references was deleted, with a manifest and no
archive:

- **2,044 files, 72.6 GB**, across both classes — the 988 leftovers in known release folders *and* the 1,072 files
  in folders of albums the store never imported.
- **185 emptied folders removed**; the library has **1,259 top-level folders** (was 1,449).
- **Rekordbox**: every `djmdContent` row and its playlist/cue references for those 2,044 paths removed (0 remain);
  `PRAGMA integrity_check` ok; backup at `~/code/backups/rekordbox-purge-20261127-170711/`.
- The app store never referenced them (that is what unfiled means), so nothing to remove there.
- **13 unfiled files remain on purpose**: the Steve Reich 13-section CD folder you asked to leave.

Manifest: `2026-11-27-purged-unfiled.jsonl`.

## What is left

- **47 missing files**: tracks whose file is gone (the store knows the path, disk does not). They need a re-download,
  not a metadata fix. The 253 deleted files are not in this count: those tracks are intentionally missing.
- **31 unreadable files**: a sample-pack WAV folder under The Buggles; untouched.
- **4 releases whose review decisions conflict** (two files assigned to one track): Usability Now, Steve Reich,
  Open Sky Unit, Pharoah Sanders. They are listed in `2026-11-27-decisions-report.md`; one more listening pass or a
  tracklist refresh settles them.
- **Steve Reich — Music For 18 Musicians** is a different edition: the folder is a 13-section CD, the store a 2-side
  vinyl; side B is unfiled and marked missing.
- **The Steve Reich CD folder** (13 files) is the only unfiled audio left, deliberately.
- The 31 unreadable Buggles WAVs are still referenced and untouched.
- **Tracklist duplication** is a real class (Return To Forever, Discomatin, Jay Player all had it): comparing the
  store's track count to Discogs would flag it before a repair pass, not after.

## In-app diagnosis and fix (Library tools)

The same knowledge now lives in the app, not only in these reports:

- **Settings → Library tools** scans the filed library. "Write the report" produces `library-cleanup-report.md`
  with, per release: tag changes, delete candidates, renames, "folder holds more than the index knows", and
  "tracks the database calls missing, whose files are on disk".
- The new **Files the folder holds for missing tracks** list shows each of those tracks and its file, with one
  **File it** button. It tags the file from the release's Discogs catalog and files it through the release handler
  (`Input::LocalFileFiled`) — no transfer, nothing moved, and `release::handle` stays the only writer.
- Covered by tests and fixtures: the domain decision table (`a_local_file_filing_marks_the_track`), the scan
  fixture (`a_missing_track_appears_only_when_its_file_is_on_disk`, now carrying release/position/path), and the
  Settings UI test (`files a file the folder holds for a missing track`).
- Still to come in the app: the full three-way audit (title tag vs stored vs file name vs track number) as its own
  view, a Delete action for untracked extras, and a Discogs tracklist count check on sync.

## Library health (in-app, full loop)

**Library → Health** is the page built from the same knowledge as these reports:

- **Scan** runs the three-way audit over every filed file (store title vs `TITLE` tag vs file name, plus
  `TRACKNUMBER`) and scans each release folder. It reports `agree`, `name_wrong`, `title_wrong`, `tag_wrong`,
  `no_title_tag`, `disagree`, `missing_file`, `unreadable`, plus **files the folder holds for missing tracks**,
  **files no track points at**, and **folders holding more than the index knows**.
- **Rename** (name wrong) renames to the title and points the store at the new path through
  `Input::TrackRepathed`.
- **Write tag** (tag wrong / no title tag) writes the release's title and track number with the tag writer.
- **File it** (file on disk for a missing track) tags the file and files it through `Input::LocalFileFiled`.
- **Delete** (file no track points at) removes it through `LibraryFs::remove_file`, refusing any path a track still
  references, and appends the path to **`library-deletes.tsv`** in the app data directory (beside the rename log), so
  Rekordbox or any other database can drop the same path afterwards. The page shows the log path next to the list.
- **Check tracklist** (on a folder holding more than the index knows) fetches the linked Discogs pressing and compares
  counts, positions and titles. **Refresh tracklist** makes Discogs authoritative: `Input::TracklistReplaced` carries
  each filed file to the new position by title, then drops the rows Discogs no longer lists — the 12-vs-6 corruption
  becomes 6, with the files kept. A normal sync (`ReleaseFetched`) also carries files by title now, but stays
  conservative and keeps a filed row Discogs does not list (a possible bonus track).
- `title_wrong`, `disagree` and `unreadable` are shown with their evidence and left manual: the store title is the
  odd one out, or the file cannot be read, and guessing either would be worse than showing it.

Covered by fixtures: the domain decision table (`a_rename_only_changes_the_filed_path`,
`a_local_file_filing_marks_the_track`, `a_tracklist_refresh_carries_a_filed_file_to_its_new_position`), the audit
class tests and the scan fixture (`a_missing_track_appears_only_when_its_file_is_on_disk`), the delete-log tests, the
`HealthPage` UI tests (rename, write tag, file it, delete, check/refresh tracklist), and the Settings “File it” test.

## Backups

- Store: `app.db.bak-library-repair-*`, `…-decisions-1795792058`, `…-tracklists-1795793376`, `…-finalfix-*`
  (with their `-wal`/`-shm`).
- Rekordbox: `~/code/backups/rekordbox-20261127-*`, including `…-delete-20261127-162301` and `…-dedupe-*`.
- Every file moved or deleted is in `2026-11-27-library-repair-plan*.jsonl`, `2026-11-27-decisions-plan.jsonl` and
  `2026-11-27-deleted-files.jsonl`; every store operation is in `library_repairs` with its release, position, old and
  new value.
