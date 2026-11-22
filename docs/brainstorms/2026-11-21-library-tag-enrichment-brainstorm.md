# Library tag enrichment — brainstorm

Date: 2026-11-21 · Scope: `rebuild/` · Goal: one release = one album in Navidrome/Rekordbox, with Discogs metadata in the files.

## What we're building

A **retag pass** that writes Discogs metadata into the actual audio files, plus the duplicate-resolution and
normalization that make those tags coherent. Today the enrichment lives only in `app.db`; the files carry whatever the
old app or a third-party rip wrote, and a single release shows up as three albums.

Success: after a pass, every filed track's `ALBUM`, `ALBUMARTIST`, `ARTIST`, `GENRE`, `LABEL` and `CATALOGNUMBER`
agree within a release, and Navidrome shows one album per release.

## Evidence from the real library

Measured on the live rebuild DB (`~/Library/Application Support/com.darksoulseek.rebuild/app.db`) and `ffprobe` on disk.

**The failing case — Solution / *Fully Interlocking* (release 1426).** The DB has 6 canonical tracks (FLAC). The folder
holds 19 files in **three album strings**:

| Files | `ALBUM` | `GENRE` | Written by |
|---|---|---|---|
| 9 FLAC | `Fully Interlocking` ✅ | `Jazz; Rock; Funk / Soul` (genres, not styles) | legacy app |
| 5 AIF | `Fully Interlocking (expanded & re-mastered)` | `Progessive Rock` (typo) | third-party rip |
| 4 MP3 | `CD 04: Fully Interlocking [Last Detail (Anthology 1967 - 2006)]` | `Rock` | box-set rip |

Three album strings on the same `album_artist` = three albums in Navidrome. Nothing in the DB is wrong; the files
disagree, and the DB never learned about 13 of the 19 files.

**Corpus facts**

- 2,833 releases: 2,032 collection, 800 wantlist, 1 other. All have `discogs_id`; `release_styles` is in sync with the
  JSON column (0 mismatches).
- 8,519 filed tracks in the DB vs **9,121 audio files on disk** → ~602 files the DB never tracked (the orphan copies).
- 1,452 releases have ≥1 filed file; 1,514 album folders exist.
- **39 releases** still carry a Discogs artist disambiguator in `artist` (e.g. `Solution (4)`). `artist_line()` already
  strips it (`parse.rs:62`, tested) — these rows are **stale**, catalogued before that code landed.
- **239 releases** carry a label disambiguator (`Archive (2)`, `Black Label (15)`, `Rush Hour (4)`), and some duplicate
  the label twice: `The Rocket Record Company, The Rocket Record Company`.
- **625 of 2,208** collection/wantlist releases have **no styles at all** — so a styles-based `GENRE` needs a fallback.

## Why this approach

### 1. The tag model is dictated by the players, and they disagree

| | Rekordbox | Navidrome / Feishin |
|---|---|---|
| Multi-value genre | **Refuses.** Merges `Acid; Techno` → `"Acid Techno"`, creating a bogus genre | Splits `TCON`/`GENRE` on `;`, `/`, `,` (`Scanner.GenreSeparators`) |
| `Grouping` / `GRP1` | **Not displayed, not searchable** — Pioneer: "The Grouping field is not used in rekordbox" | Read |
| `STYLE` (custom) | Not read | Read via custom tag mapping |
| Label `TPUB` | ✅ native column | ✅ |

**The current writer is wrong for the goal.** `tags_writer.rs` puts styles in `ItemKey::ContentGroup` (Grouping), which
Rekordbox ignores — the styles are invisible there today.

Chosen model (single value per field, so no consumer disagrees with another):

- `GENRE` ← **the primary style only** (most specific; Discogs style order is meaningful). One value, so Rekordbox
  never invents a hybrid, and Navidrome shows the same one.
- `STYLE` ← **all styles** (repeated Vorbis fields; one `;`-joined string on ID3v2.3, which cannot hold true
  multi-values). Navidrome filters on it; Rekordbox ignores it harmlessly.
- `LABEL` ← cleaned label, `CATALOGNUMBER` ← catno. Both native in Rekordbox — this is the tax path.
- Discogs **genres** (`Electronic`, `Jazz`) stay in the app's Browse facets, not in the files: writing them as `GENRE`
  would collide with styles, and Rekordbox would merge them into a bogus value.

You cannot have both concepts *in one field*; you get both by using two fields plus the app's own genre browse.

### 2. Normalization belongs at the tag boundary, not in the DB

`label_line()` and `artist_line()` already clean the DB read path. The 39 stale artists and 239 labels prove that
DB-side normalization is not enough: rows written by older code keep their old shape. The retag pass therefore
**re-normalizes what it writes**, and the same `without_disambiguation`-style helper is applied to `label_line` so
`Archive (2)` → `Archive` only in the file (the app keeps the Discogs identity in `discogs_id`).

### 3. Duplicates: FLAC wins, the redundant copies are deleted

User decision (2026-11-21, revised): **keep FLAC, delete the redundant copies.** An earlier `_duplicates/` quarantine
folder was rejected — the user does not want the copies kept anywhere.

That raises the cost of a wrong call, so the delete is gated on the dry-run report (below): every file scheduled for
deletion is listed with its reason (duplicate of a FLAC track, or an orphan with no DB row), and nothing is removed
until the user confirms.

Matching is by `(release_id, position)` from the DB **plus a folder scan**: the DB knows the canonical tracks, but the
legacy import never recorded files it did not move itself, so third-party rips in the same folder have no row at all
(Solution: 6 FLAC rows, 13 files on disk). `duplicates()` alone cannot see them — it only reads `tracks` rows.

## Key decisions

1. **One retag pass, one code path.** Extend the existing `retag_and_rename` tool rather than adding a second command:
   it already reads every `FiledTrack` and already has a dry-run/apply split. It gains a `TagWriter` and writes tags
   before (or instead of) moving.
2. **Dry run stays the default.** `apply: false` returns counts + examples, exactly as today.
3. **`GENRE` = one style, `STYLE` = all styles.** Fall back to the first genre when a release has no styles (625 cases).
4. **Write in place, do not rename by default.** Renaming is a separate concern the tool already handles; a user who
   only wants coherent tags should not have their folders churned.
5. **FLAC wins; quarantine, never delete.** Into `<library>/_duplicates/<release folder>/` so it is outside the scan
   but still inspectable. One `ponytail:` comment on the "FLAC wins" heuristic naming the upgrade path (prefer the
   copy whose tags match the DB tracklist).
6. **Re-derive stale rows as part of the same pass**, or ship a small `discogs_sync` re-run: 39 artists and 239 labels
   are not worth a bespoke migration, and re-fetching is the honest fix.
7. **WAV gets `GENRE` only**, via `IGNR`. `lofty` already handles the container; the writer skips the fields RIFF INFO
   cannot name.
8. **The dry run reports per release, not totals**: each release shows its files and old → new values, so the user can
   eyeball the box-set cases before applying.

## Out of scope

- Matching the ~602 orphan files back into the DB (they stay orphans; they get quarantined if they are duplicates).
- WAV label/styles — the container cannot carry them (RIFF INFO has `IGNR` only). Accepted.
- Rekordbox MyTag / XML export.
- Changing the DB schema. No migration is needed; this reads `release_styles` and writes files.

## Open questions

None. All three are resolved below.

## Resolved questions

- **Duplicate policy** → FLAC wins, the redundant copies are **deleted** (revised 2026-11-21: quarantine rejected).
- **Styles vs genres in the file** → `GENRE` = one style, `STYLE` = all styles, genres stay in the app.
- **WAV** → write `GENRE` (IGNR); accept that label, catalog number and style are lost. The container cannot carry them.
- **Album string** → the DB title always wins. Every copy of a release gets the same `ALBUM`, which is what makes them
  group as one album. The DB is not rewritten by this pass.
- **Dry run detail** → per-release preview showing old → new `ALBUM` / `GENRE` / `LABEL` / `CATALOGNUMBER` per file,
  plus the deletion list with a reason per file. **Written to a markdown file in the repo** so it can be opened in an
  editor; `apply: false` stays the default.
