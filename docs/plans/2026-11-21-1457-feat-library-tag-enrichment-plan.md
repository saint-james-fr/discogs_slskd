---
title: Discogs Library Tag Enrichment - Plan
type: feat
date: 2026-11-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
origin: docs/brainstorms/2026-11-21-library-tag-enrichment-brainstorm.md
---

# Discogs Library Tag Enrichment - Plan

## Goal Capsule

**Objective:** Each of a release's files carries the Discogs album title, artist, style, label and catalog number, and the redundant copies beside them are gone, so a player reading those files shows the release once instead of three times. The user can then import to Rekordbox and read those fields as native columns.

**Means:** Port the duplicate rules the legacy app already ships (`src/library/cleanup.ts`) into `rebuild/crates/core/src/library/tools.rs`, and extend the existing `retag_and_rename` command to write tags before it moves anything (KTD1, KTD4).

**Authority:** Product behaviour is owned by the Requirements below. Implementation mechanism is owned by the Key Technical Decisions. A unit overrides neither.

**Stop conditions:** A file scheduled for deletion that the dry-run report does not list. Tag writing that overwrites `BPM`/`KEY`/`Energy` (Rekordbox-owned fields). A pass that runs with `apply` set but no confirmed report on disk.

**Execution profile:** Rust core + one IPC command + a markdown report. No schema migration. New `LibraryFs::remove_file` and a tag-read path are prerequisites (KTD8, KTD9).

## Product Contract

### Summary

The Discogs metadata is complete in `app.db` but never reached the audio files, so Navidrome and Rekordbox read whatever the old app or a copy pass left behind. This plan writes the Discogs values into the files, collapses duplicate rips using the rules the legacy app already defines, and emits a reviewable report before anything is deleted or rewritten.

### Problem Frame

Release 1426 (*Solution — Fully Interlocking*) is the case study. `app.db` knows six FLAC tracks; the folder holds nineteen files in three different `ALBUM` strings:

| Files | `ALBUM` | `GENRE` |
|---|---|---|
| 9 FLAC (created 2026-11-11) | `Fully Interlocking` | `Jazz; Rock; Funk / Soul` |
| 5 AIF (created 2026-11-20 00:56–01:00) | `Fully Interlocking (expanded & re-mastered)` | `Progessive Rock` |
| 4 MP3 (created 2026-11-20 01:05) | `CD 04: Fully Interlocking [...]` | `Rock` |

Navidrome groups by `album` + `album_artist`, so three strings read as three albums. The database holds one release with six tracks and has no row for the other thirteen files.

The legacy app already anticipated this: `src/library/cleanup.ts` defines `LOSSLESS`/`LOSSY` sets, `KEEP_FORMAT_ORDER`, `isLossyOfLossless`, `isSameAudioRerip`, `isSameLengthPair`, and an `ExtraCopyFolder` report for folders holding materially more files than the index knows. That report is *"reported only: which set to keep is the user's call, and the names do not pair."* The cleanup was written and never applied to this library.

Separately, 39 releases still carry a Discogs artist disambiguator (`Solution (4)`) and 239 carry a label one (`Archive (2)`), because those rows were catalogued before `artist_line()` began stripping them.

### Requirements

**Tag writing**

- R1. A tagging pass writes `ALBUM`, `ALBUMARTIST`, `ARTIST`, `TRACKNUMBER` and `DATE` to every filed track from the release's own metadata, so every copy of a release carries one album string.
- R2. `GENRE` receives exactly one style: the first style Discogs lists for the release.
- R3. `STYLE` receives every style the release has, as repeated values where the container supports them.
- R4. When a release has no styles, `GENRE` receives the release's first genre instead.
- R5. `LABEL` and `CATALOGNUMBER` receive the release's label and catalog number, with trailing Discogs disambiguators (` (2)`) removed.
- R6. A repeated label within one release (`The Rocket Record Company, The Rocket Record Company`) is written once.
- R7. WAV files receive `GENRE` only; the pass does not fail on the fields RIFF INFO cannot carry.
- R8. The pass never writes `BPM`, `KEY`, `Energy`, play counts, or any Rekordbox-owned field. `DATE` is written from the release year (R1) and therefore replaces an existing `DATE`; that is accepted, because the year is the Discogs-verified value.

**Duplicate resolution**

- R9. Within one release folder, a lossy file whose track the folder also holds losslessly is a deletion candidate.
- R10. A folder holding materially more files than the release's index (`untracked >= max(3, ceil(indexed * 0.5))`) also produces an extra-copy report entry. The entry is advisory and does not suppress R9's candidates: the legacy `buildPlan` runs its collapse pass over every folder before it computes `extraCopies`, so the two coexist.
- R11. Deletion happens only for files the dry-run report listed, and only after the user confirms.
- R12. A file whose duration cannot be read is never deleted on the strength of its name. This is a deliberate deviation from `src/library/cleanup.ts`, whose `verdictFor` returns `lossy-copy` from the extension pair before reading any duration.

**Report**

- R13. A dry run writes a markdown report to the repo listing, per release, each file with its current and proposed `ALBUM`, `GENRE`, `LABEL` and `CATALOGNUMBER`, plus every deletion candidate with its reason.
- R16. The report also names each release whose folder holds files for tracks the database still calls `missing`, because a release reported as incomplete while its files sit on disk is wrong in the same direction a missing tag is. This is a report only; matching those files back into the library is deferred.
- R14. The report is overwritten on each run and is not written into the music tree.

**Data repair**

- R15. Stale artist disambiguators and label disambiguators in `app.db` are repaired by re-fetching from Discogs, not by an SQL migration.

### Scope Boundaries

**Deferred for later**

- Matching the untracked files back into the library as real tracks with their own rows.
- Rekordbox MyTag generation, playlist export, and anything reading Rekordbox's own database.

**Outside this product's identity**

- Transcoding between formats. The pass moves and tags files; it never re-encodes audio.
- Fetching new artwork or tracklists. Those already exist in `app.db`.

### Success Criteria

- Re-running the dry run after an applied pass reports zero tag changes and zero deletion candidates.
- Every album folder holds one file per track position, in one format, and `ffprobe` on each shows the Discogs album title.
- Every filed FLAC for an enriched release reports a `STYLE` value to `ffprobe`.
- A Navidrome scan of the changed folders shows one album where it previously showed three. The scan is the user's action; this plan changes the files it reads.

### Key Decisions

- **`GENRE` carries one style, `STYLE` carries them all** (session-settled: user-directed — chosen over a multi-value `GENRE`: Rekordbox merges `Acid; Techno` into a bogus `Acid Techno`). Governs R2, R3.
- **Redundant duplicates are deleted, not quarantined** (session-settled: user-directed — chosen over a `_duplicates/` folder: the user does not want the copies retained anywhere). Governs R9, R11.
- **The database's album title always wins** (session-settled: user-approved — chosen over preserving each rip's own album string: one string per release is what makes the player group them). Governs R1.
- **A folder with many untracked files is reported, not collapsed by name** (ported from `src/library/cleanup.ts`: the names do not pair, so pairing them is unsafe; `R9`'s extension-and-duration signal still applies). Governs R10.

## Planning Contract

### Key Technical Decisions

- KTD1. **Extend `retag_and_rename` rather than add a command.** The command reads every `FiledTrack` and calls one planner, `report(tracks, apply)`; `apply` is a field on that same function, not a second function. It gains a tag-writing step, and the one plan list feeds both the markdown report and the apply pass. Chosen over a new `retag` command: two commands would each need their own dry run and their own confirmation.

- KTD2. **`GENRE` gets one style, `STYLE` gets all of them, via `ItemKey`.** `FileTagWriter` already sets `ItemKey::ContentGroup` for styles (R3 target moves to `STYLE`); `GENRE` is a plain `set_genre`. Styles need a repeated-item write rather than the current joined single value, so the writer grows a per-field path for `STYLE`. Chosen over writing a semicolon-joined `STYLE` string: Navidrome splits on `;` but the repeated form is the only one Rekordbox and TagLib both read without configuration.

- KTD3. **One `carries(extension, field)` function inside `write_fields`, not a table.** Only WAV differs today (R7), so the function is a single branch with a comment naming the RIFF INFO limit; a table with one row would be an abstraction with nothing to abstract. `write_fields` keeps its per-field `if let` structure and consults the function, so "a format that cannot carry a field skips it" keeps its one home. Chosen over per-format writer types: `lofty` already abstracts the containers; only field presence differs.

- KTD4. **Duplicate detection ports the legacy rules verbatim, over a folder scan.** `tools.rs::duplicates` currently only reads `tracks` rows, so files the import never recorded are invisible (the thirteen in release 1426). The port adds `file_names_in` (already on `LibraryFs`) plus the legacy predicates: `LOSSLESS`/`LOSSY`, `isLossyOfLossless`, `isSameLengthPair` at 0.5 s same-format / 2.5 s cross-format, `KEEP_FORMAT_ORDER` (`.flac`, `.ape`, `.wv`, `.aiff`, `.aif`, `.wav`), and the `extraCopies` threshold. Chosen over inventing new heuristics: the legacy rules were tuned against this exact library and already encode the user's preference order.

- KTD5. **Deletion is an explicit `apply`-only path with a report precondition.** `apply: false` writes the markdown report and changes nothing (R13). `apply: true` re-derives the same plan and deletes only entries the previous report listed. Chosen over a single mutating call: R11 makes the report the record that a deletion was authorized.

- KTD6. **The report is a plain markdown file written through the existing filesystem port.** Path is repo-relative and outside the library root (R14). Chosen over JSON: the user asked to open it in an editor and read it.

- KTD7. **The report path is a constant beside the writer, not a setting.** `write_diagnostics` already established the shape: a fixed location returned to the caller. Chosen over a `Settings` key: the key would have exactly one reader, no UI control, and would still need a default, so it buys nothing this plan uses.

- KTD8. **`LibraryFs` gains `remove_file`, and both implementations get it.** The trait is currently "existence, listing, mkdir, write, and rename" — there is no way to delete. `StdLibraryFs` and the testkit's fake both need the method, or the deletion half of U4 cannot be built or tested.

- KTD9. **The pass needs a tag *read* path, and `filed_tracks` must carry styles and label.** Two gaps block R13 as written: `filed_tracks` selects `r.artist, r.title, r.year, r.genres` and no `styles`/`label`/`catalog_number`, so a `TagPatch` cannot be built for most requirements; and the only tag reader in the codebase is behind `#[cfg(test)]` in `tags_writer.rs`, so a dry run cannot show a *current* value. Both are added to U1 and U2 rather than invented at the call site.

- KTD10. **The file loop runs off the command thread with bounded concurrency.** The pass touches 9,121 files on an SMB-backed volume; `rebuild/AGENTS.md` requires filesystem work in `spawn_blocking`, and the existing `retag_and_rename` builds `StdLibraryFs` inline with no port injection. The port is threaded from the composition root and the loop bounded, following the `EXISTS_CONCURRENCY` precedent in the Node app's `disk-guard.ts`.

- KTD11. **Deleting a file also settles its store row.** `tracks` rows carry `filed_path`; removing a file without touching the row leaves the next pass planning a move from a path that no longer exists. A deleted duplicate's row is repointed to the surviving file where one exists, and any `filed_file_id`/`filed_path` that no longer resolves is cleared. Nothing here writes release state through any path other than the existing writer.

### Assumptions

- `lofty` writes repeated `STYLE` values to FLAC/Vorbis and a single `;`-joined value to ID3v2.3, which is what the library's MP3s carry. Verified only against the crate's API surface, not yet by a test on a v2.3 file.
- Re-fetching a release returns the same style order, so `GENRE` (first style) is stable across runs.
- `DATE` written from the release year is acceptable, even where a file already held a different one (R8).

### Technical Design

```mermaid
flowchart TB
  subgraph plan [Dry run — apply: false]
    A[filed_tracks: styles, label, catno] --> B[per release folder: file_names_in]
    B --> C[classify: indexed / untracked / duplicate]
    A --> D[read current tags, build patch]
    D --> E[markdown report]
  end
  subgraph apply [Apply — apply: true]
    E --> F{report lists the file?}
    F -->|no| G[refuse]
    F -->|yes| H[FileTagWriter: write fields]
    H --> I[rename if needed]
    I --> J[delete lossy-of-lossless]
    J --> K[settle store rows]
  end
```

## Implementation Units

### U1. Tag shapes, the `STYLE` field, and the tag reader

- **Goal:** `TagPatch` can carry several styles and one primary style, the writer can emit them per container, and the pass can read a file's current tags.
- **Requirements:** R2, R3, R4, R5, R7
- **Dependencies:** none
- **Files:** `rebuild/crates/core/src/library/tags.rs`, `rebuild/crates/core/src/library/tags_writer.rs`, `rebuild/crates/core/src/library/filing.rs`
- **Approach:**
  1. Change `TagPatch` so it can carry R2 and R3 apart: the styles field becomes a list, and a separate primary-style field holds the one value `GENRE` receives. `filing.rs::patch_for_track` is the only caller and stops joining styles through `genre_label`.
  2. Add the capability question as one function `carries(extension, field)`. Today only WAV differs (R7), so the function is a single WAV branch with a comment; keep the existing per-field `if let` structure in `write_fields` and consult the function inside it.
  3. Add a production tag *read* to the port (KTD9), mirroring what `tags_writer.rs`'s test-only `read_tag` already does, so a dry run can show a current value.
  4. The existing test `the_label_styles_and_catalog_number_are_written` asserts `ContentGroup == "Synth-pop"` and will change with the field's move to `STYLE`.
- **Patterns to follow:** `FileTagWriter::write_fields`; the test-only `read_tag` in `tags_writer.rs`.
- **Test scenarios:**
  - A FLAC written from a patch with three styles reads back three `STYLE` values.
  - An MP3 written from the same patch reads back one `;`-joined `STYLE` value.
  - A WAV written from a patch with label, catalog and styles writes `GENRE` and drops the other three.
  - `patch_for_track` with empty styles and genres `["Jazz"]` produces `GENRE = "Jazz"`.
  - `patch_for_track` with styles `["Deep House", "House"]` produces `GENRE = "Deep House"` and both styles as `STYLE`.
  - Reading a file that carries no tags returns empty fields rather than an error.
- **Verification:** Each container's written file, re-read through the new read path, returns the expected fields.

### U2. Folder scan and the ported duplicate rules

- **Goal:** The pass sees files the database never recorded and classifies them with the legacy rules.
- **Requirements:** R9, R10, R12
- **Dependencies:** none
- **Files:** `rebuild/crates/core/src/library/tools.rs`, `rebuild/crates/core/src/library/fs.rs`, `rebuild/crates/core/src/library/probe.rs`
- **Approach:** Add a per-folder classifier (KTD4) that lists the folder via the existing `file_names_in`, marks each name indexed or untracked, and pairs duplicates with `isLossyOfLossless` then `isSameLengthPair`. R12 is a deliberate deviation: a candidate from the extension pair is only emitted when both files have a readable duration, because `verdictFor` in the legacy code returns `lossy-copy` by name before reading one. The R10 threshold additionally emits an extra-copy entry; it does not suppress R9's candidates, matching the legacy order where the collapse pass runs first.
- **Patterns to follow:** `src/library/cleanup.ts` `isSameLengthPair`, `keepScoreOf`, `copyGroupsOf`, `buildPlan`; existing `tools.rs::duplicates`.
- **Test scenarios:**
  - A folder with one FLAC and one MP3 of the same duration yields the MP3 as a deletion candidate.
  - A folder with one FLAC and one AIF of the same duration keeps the FLAC.
  - A folder with two lossy files of one track deletes neither (no lossless present).
  - A folder with six indexed and thirteen untracked files is reported *and* still yields its lossy-of-lossless candidates.
  - A file whose header cannot be read is never a candidate even when its name pairs with a filed track.
- **Verification:** Release 1426 yields its four MP3 candidates and one extra-copy entry, not one or the other.

### U3. The dry-run report

- **Goal:** A run with `apply: false` writes one reviewable markdown file and changes nothing.
- **Requirements:** R13, R14
- **Dependencies:** U1, U2
- **Files:** `rebuild/crates/core/src/library/report.rs` (new), `rebuild/src-tauri/src/ipc/tools.rs`
- **Approach:** A renderer takes the tag diffs and the classifier output and emits sections per release: a tag table (file, field, current, proposed) and a deletion list with a reason column. Current values come from U1's tag read; a file whose current tags already match the patch appears as unchanged, which is what makes the second-run check in Success Criteria meaningful. The path is a constant beside the renderer, returned to the caller (KTD7). `retag_and_rename` writes it before returning. The renderer takes `&dyn LibraryFs` so its tests run against an in-memory fake instead of the real volume.
- **Patterns to follow:** `rebuild/src-tauri/src/ipc/diagnostics.rs::write_diagnostics` for the fixed-path-and-return-location shape; `ipc/tools.rs::report` for the DTO.
- **Test scenarios:**
  - A dry run over two releases writes a report containing both release headings.
  - The report lists every deletion candidate with a non-empty reason.
  - The report shows a current and a proposed value for each changed field.
  - A dry run over files already carrying the patch reports zero changes.
  - A dry run leaves file mtimes unchanged.
- **Verification:** The report opens in an editor and every proposed change is readable without cross-referencing the code.

### U4. Apply: tag, rename, delete, settle

- **Goal:** `apply: true` calls U1's writer on each filed track before `rename_all` moves it, deletes the report-listed candidates, and settles the store rows those changes leave behind.
- **Requirements:** R1, R8, R11
- **Dependencies:** U1, U2, U3
- **Files:** `rebuild/crates/core/src/library/tools.rs`, `rebuild/crates/core/src/library/fs.rs`, `rebuild/crates/testkit/src/library.rs`, `rebuild/crates/core/src/library/filing.rs`, `rebuild/src-tauri/src/ipc/tools.rs`, `rebuild/web/src/features/settings/SettingsPage.vue`, `rebuild/web/src/features/settings/SettingsPage.test.ts`
- **Approach:**
  1. Add `remove_file` to `LibraryFs` and implement it for `StdLibraryFs` and the testkit fake (KTD8).
  2. Widen `filed_tracks` to select `r.styles`, `r.label` and `r.catalog_number` and carry them on `FiledTrack`, or load the release catalog per release; without it no `TagPatch` can satisfy R2–R5 (KTD9).
  3. Write tags before the move, so a renamed file is already correct.
  4. Run the whole file loop off the command thread inside `spawn_blocking` with bounded concurrency, with the ports threaded from the composition root instead of constructing `StdLibraryFs` inline (KTD10).
  5. After a delete or move, settle the affected `tracks` rows (KTD11): repoint a deleted duplicate's row to its survivor, clear any `filed_path` that no longer resolves. `release::handle` stays the only writer of release state.
  6. Delete before rename, so a surviving file whose name loses its ` (2)` marker cannot land on a candidate's name.
  7. R8 is a property of `write_fields`, which chooses every `ItemKey`; add a test pinning the field list so a future addition cannot reach `BPM`/`KEY`/`Energy` silently. A deleted duplicate loses whatever analysis that file carried — that is inherent in deleting it.
- **Test scenarios:**
  - Applying without a report on disk refuses and deletes nothing.
  - Applying with a report deletes exactly the listed candidates and no others.
  - After apply, `BPM`/`KEY` on a Rekordbox-analysed MP3 are unchanged.
  - `write_fields` emits no `ItemKey` for BPM, key, energy or play count.
  - After apply, `filed_tracks` returns the new paths, and the release's filed-track count is unchanged.
  - A tag write failure on one file leaves the rest of the pass completed and reports the failure.
  - Re-running the dry run after apply reports zero tag changes and zero candidates.
- **Verification:** Release 1426's folder holds only its six FLAC tracks, all carrying `Fully Interlocking`, and a second dry run is empty.

### U5. Repair stale artist and label rows

- **Goal:** The 39 disambiguated artists and 239 disambiguated labels leave the database.
- **Requirements:** R5, R15
- **Dependencies:** none
- **Files:** `rebuild/crates/core/src/collection/parse.rs`, `rebuild/crates/core/src/collection/sync.rs`
- **Approach:** Two separate causes, two separate fixes. Cleaning `label_line` fixes what *future* catalogues write. For rows already stored, re-fetching a release repairs `artist` and `label` because `decide::fetch` clones the fetched catalog over the stored one, while a list page only overwrites a release that was never fetched. So the repair is a full list sync, not `Fetches::All` — and it is scoped to the rows that still match the disambiguator pattern rather than all 2,833.
- **Test scenarios:**
  - `label_line` on `["Archive (2)"]` yields `Archive`.
  - `label_line` on `["Black Market Records (4)", "Big Life"]` yields `Black Market Records, Big Life`.
  - `label_line` on `["Sun (Ra)"]`-style input leaves a non-numeric parenthetical alone.
  - A repeated label within one release yields one entry.
  - A re-fetched release overwrites a stored disambiguated artist with the cleaned one.
- **Verification:** A post-sync query for `artist GLOB '*(*[0-9])*'` and for the label equivalent both return zero rows.

## Verification Contract

| Gate | Command | Applies to |
|---|---|---|
| Full commit gate | `cd rebuild && just check` | all units |
| Rust tests | `cd rebuild && cargo nextest run -p dss-core library::` | U1, U2, U4 |
| Collection tests | `cd rebuild && cargo nextest run -p dss-core collection::` | U5 |
| Web tests | `cd rebuild && yarn --cwd web vitest run` | U4 |
| Bindings fresh | `cd rebuild && just bindings` | U4 |
| Real-library dry run | the report from U3, opened and reviewed by the user | U3, U4 |

The real-library dry run is the acceptance gate: the report must name every file the apply will delete before apply is run.

## Definition of Done

- Every unit's tests pass under `just check`.
- The dry-run report has been produced against the real library and reviewed.
- Release 1426's folder holds only its six FLAC tracks under `Fully Interlocking`, and `ffprobe` shows the Discogs album title, label and style on each.
- No file was deleted that the report did not list.
- No `BPM`, `KEY`, `Energy` or play-count field changed on any file.
- `filed_tracks` returns paths that all resolve, and a second dry run is empty.
- The scratch passes used by tests are left out of the diff; no abandoned detection heuristic remains in `tools.rs`.

## Risks & Dependencies

- **The writer's policy is overwrite.** A `GENRE` the user tuned by hand is replaced by Discogs' first style on every pass. Accepted for R2–R5; if hand-tuned genres ever matter, the pass needs a per-field opt-out.
- **`read_audio` reports whole seconds.** Its `duration_secs` is `u32` seconds, so the 0.5 s same-format tolerance cannot separate two pairs closer than a second, unlike the legacy `flacDurationOf` which reads samples. Harmless for R9's extension-based signal; it would matter if `isSameLengthPair` ever had to carry a deletion on its own.
- **Rename and delete can target the same name.** `clean_file_name` strips a ` (2)` copy marker, so a surviving file can be renamed onto a candidate's name in one pass. U4 orders delete before rename to avoid it; a test pins that order.
- **The report precondition is checked against a re-derived plan.** If the folder changes between the dry run and apply, a file could differ from what was listed. R11 permits only listed files, so an unlisted new file is refused rather than deleted.

## Appendix

Source measurements taken 2026-11-21 from `~/Library/Application Support/com.darksoulseek.rebuild/app.db` and `ffprobe` against `/Volumes/storage/darksoulseek/library`:

- 2,833 releases; 8,519 filed tracks; 9,121 audio files on disk.
- 39 releases with a numeric artist disambiguator; 239 with a numeric label disambiguator.
- 625 of 2,208 collection/wantlist releases have zero styles.
- Release 1426: 6 indexed tracks, 19 files on disk, 13 untracked.
