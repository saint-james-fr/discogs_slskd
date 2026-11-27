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

## Result (audit of the same 6,597 files)

The first post-repair audit counted 1,089 `name_wrong`, but most were an **audit false positive**: its file-name
comparison used `library_stem`, which strips trailing number words ("Climax V 1.1" → "climax v", "Majestic 12" →
"majestic"), so a file whose name is *exactly* the title was reported as wrong. The audit now also compares the
unmodified stem, and the real numbers are:

| class | before | after |
|---|---|---|
| agree | 5,007 | **6,055** |
| name_wrong | 1,487 | **451** |
| title_wrong | 8 | **0** |
| tag_wrong | 2 | **0** |
| no_title_tag | 5 | **3** |
| disagree | 7 | 7 |
| missing_file | 50 | 50 |
| unreadable | 31 | 31 |

Applied (recorded in `library_repairs` in the store): **4,414 path assignments**, **4,375 + 37 file renames**,
**57 tag writes**, **6 title fixes**. Rekordbox received 4,412 file-path/title updates.

A third pass reconciled the **partial folders** (`library_reconcile`): 24 releases, **37 files moved to the track
whose name they carry**, **23 tracks cleared** because their file belonged elsewhere, 37 tags and 37 Rekordbox rows.
A fourth pass renamed the 33 files the stricter name test could now place (Blaze's *Direct mix one* → *Directions
(Direct Mix One)*, a War reprise and similar), with 33 Rekordbox rows.
The aligner now sees every track of a release, including one without a file, which is what makes a file findable
when its title sits on the missing track (Boo Williams: *Tree Of Life* moved from B1 to B2). Thirty releases were
**skipped on purpose**: a move there would overwrite a file nobody else claims, so they are in the review list.

The corpus's filed-path ratchet went from 488 to **420** exceptions (68 fixed, no new failure); the numeric-title
and title-suffix matcher holes are fixed (`2 A.M.`, `8_OP`, `Direct mix one` against *Directions (Direct Mix One)*).

## What is left (needs ears, not a script)

- **451 names across 148 releases** where the file name genuinely does not carry the stored title — e.g. Boo
  Williams' folder names *Tree Of Life* while Discogs says *Teckno Drome*, Capricorn's *20 Hz (Extended)* against
  *Didn't I*. Many are positions inside a partial folder whose other file would be orphaned; some are different
  mixes. The full list with three-way evidence is `2026-11-27-library-audit-final4.jsonl`.
- **A listening review** of those 458 rows (451 mismatches + 7 disagreements): open
  `2026-11-27-manual-review.html`, pick the track each file actually is by ear, export the JSON and hand it back. The
  page is standalone (no server): it embeds the release's Discogs tracklist, the Discogs link, the current position,
  the tags, an audio attempt for the local file, and keeps decisions in `localStorage`. `keep` / `unknown` /
  `not-release` are also recorded. The agent applies the exported JSON (move, tags, `Title.ext` name, Rekordbox).
- **7 disagreements** and the 420 corpus exceptions (mostly the same rows).
- **50 missing files** and **31 unreadable ones** (a sample-pack WAV folder under The Buggles), untouched.
- Next automatic step, if wanted: fetch Discogs durations for the remaining releases with no stored duration and
  resolve the leftover file↔title pairs by length (±5 s, unique). The fetcher is built (`library_durations`), but
  Discogs has **no durations** for these vinyl releases (checked on Boo Williams, Blaze, Capricorn), so the listening
  review is the honest path for most of them.

## Backups

- Store, before each pass: `…/com.darksoulseek.rebuild/app.db.bak-library-repair-1795772679` and
  `…-1795776454` (with their `-wal`/`-shm`).
- Rekordbox, before each attempt: `~/code/backups/rekordbox-20261127-111108`, `…-112134`, `…-115019`.
- Every rename is in `2026-11-27-library-repair-plan.jsonl` / `…-plan-after.jsonl` (old path → new path), and every
  operation is in the store's `library_repairs` table with its release, position, old and new value.
