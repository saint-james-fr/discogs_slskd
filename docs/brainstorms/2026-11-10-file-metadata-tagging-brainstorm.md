---
date: 2026-11-10
topic: file-metadata-tagging
---

# Post-download metadata tagging (ID3 / Vorbis / AIFF)

## What We're Building

After a release lands in the library—and on demand for the whole collection—write **album- and track-level tags** into on-disk audio using data we already have: CSV/DB release fields, Discogs genres/styles, optional cached tracklist, and the same **release ↔ folder ↔ file** linkage cover art uses.

Goals (from user):

1. **Rekordbox-friendly files** — consistent album artist, album title, year, genre, label, catalog #, track numbers/titles where we can match.
2. **Archival sanity** — Soulseek filenames/tags are often wrong or empty; **fill missing fields only** (do not stomp tags the file already carries).

**Out of scope for v1 (YAGNI):** BPM/key, renaming files on disk, M4A, automatic re-tag on Discogs enrich-only (no new downloads).

**Formats:** FLAC (Vorbis comments), MP3 (ID3v2.3), AIFF (embedded ID3v2.4 chunk), WAV (**RIFF `LIST/INFO` only** for Rekordbox—see below). Not one tag family for all containers.

**Triggers:**

- **On download:** when `status === downloaded`, alongside existing async `ensureCoverArt` (separate step, same moment).
- **Settings:** separate **“Write metadata tags”** button with progress polling, mirroring **Embed covers** (not a combined “enrich all” button).

## How it works today (reference)

| Piece | Role |
|-------|------|
| `ensureCoverArt` / `fillMissingCovers` | Per-release + bulk; ffmpeg stream-copy for pictures |
| `writeDiscogsMetadata` | DB-only genres/styles/cover URLs |
| `library_files` | Maps settled paths → `release_id` |
| `trackKeyOf` / `looseTrackKeyOf` | Match download filenames to logical tracks |
| `resolveTracklist` / tracklist cache | Discogs track positions + titles |

Cover and tags should share **folder resolution** (`folderFor`, `claimedFolders`) and **“downloaded release” row selection**, not one monolithic ffmpeg invocation.

## Rekordbox: container matters (verified)

Pioneer documents which **file tag scheme** rekordbox reads/writes per format ([rekordbox metadata — Pioneer DJ](https://forums.pioneerdj.com/hc/en-us/articles/205021569-rekordbox-metadata)):

| Format | Container rekordbox uses | Examples rekordbox maps |
|--------|--------------------------|-------------------------|
| **MP3** | ID3v2.3 | `TIT2`, `TPE1`, `TALB`, `TCON`, `COMM`, `TRCK`, `TPE2`, `TDRC`, `TPUB`, … |
| **AIFF** | ID3v2.4 (ID3 chunk) | Same ID3 frame names as MP3 |
| **FLAC** | Vorbis comments | `TITLE`, `ARTIST`, `ALBUM`, `GENRE`, `DATE`, `TRACKNUMBER`, `ALBUMARTIST`, … |
| **WAV** | **RIFF INFO** (`LIST/INFO` subchunks) | `INAM` title, `IART` artist, `IPRD` album/product, `ICMT` comment, `IGNR` genre |

**You are correct about WAV:** rekordbox does **not** treat generic **ID3** (footer or `id3` chunk) as its source of truth for WAV. Community reports match Pioneer: ID3 pasted onto WAV is ignored by rekordbox; **INFO** chunks are what “Reload tag” picks up. Some other apps write ID3 into WAV anyway (and can confuse Traktor)—we should **not** rely on ID3-for-WAV for the Rekordbox goal.

**WAV ceilings for v1 (Rekordbox):**

- No **label** (`TPUB` / publisher) from file tags—INFO has no standard label field; stays DB-only or MP3/FLAC/AIFF only.
- **Track number** not in Pioneer’s WAV list—per-track `INAM`/`IART` only; no `TRCK` equivalent in INFO.
- **Cover art:** rekordbox does not import embedded art from WAV the way it does for MP3/FLAC/AIFF (keep cover pass behavior separate).

**Implication for “one tagger”:** One **library/process** in the app, but **format-specific writers** inside it (same pattern as Mutagen / taglib / SongKong: one API → ID3v2.3 vs ID3v2.4 vs Vorbis vs RIFF INFO). **ffmpeg `-metadata` alone is wrong tool** for WAV+Rekordbox and for fill-empty on FLAC.

Our logical field map (Discogs → unified `TagPatch`) should compile to this table:

| Logical | MP3/AIFF (ID3) | FLAC (Vorbis) | WAV (RIFF INFO) |
|---------|----------------|---------------|-----------------|
| Title | `TIT2` | `TITLE` | `INAM` |
| Artist | `TPE1` | `ARTIST` | `IART` |
| Album | `TALB` | `ALBUM` | `IPRD` |
| Album artist | `TPE2` | `ALBUMARTIST` | *(skip—no INFO field)* |
| Genre | `TCON` (genres only, per decision) | `GENRE` | `IGNR` |
| Year | `TDRC` (MP3: prefer v2.3 `TYER` if writer supports) | `DATE` | *(INFO: `ICRD` if we write year—confirm in plan)* |
| Label | `TPUB` | `LABEL` or `ORGANIZATION` | skip |
| Catalog | `TXXX:CATALOGNUMBER` or `COMM` | `CATALOGNUMBER` / comment | `ICMT` only if comment empty |
| Track # | `TRCK` | `TRACKNUMBER` | skip |

Plan phase: pick a Node library that **writes RIFF INFO on WAV** and **ID3v2.3 on MP3** explicitly (not “always 2.4”).

## Approaches considered

### Approach A: ffmpeg `-metadata` only

Extend the cover pipeline: same binary, set `artist`, `album`, `date`, `genre`, etc. while copying streams.

**Pros:** No new dependency; same `assertFfmpeg` gate. **Cons:** Poor fit for **fill-empty** (must read existing tags first); awkward Vorbis/ID3 parity; multi-file albums need per-file invocations anyway.

### Approach B: Read/write library in Node (recommended)

Use one tagging dependency that **reads existing tags** and **writes per container** (ID3v2.3 MP3, ID3v2.4 AIFF, Vorbis FLAC, **RIFF INFO WAV**). Evaluate **write** support in the plan—`music-metadata` is strong for read; pairing it with a writer that handles WAV INFO (e.g. `node-id3` + dedicated WAV/RIFF module, or a taglib binding) may be necessary. Cover stays on ffmpeg; tags never go through ffmpeg for text fields.

**Pros:** Correct **fill-empty** semantics; Rekordbox-safe mapping in one `TagPatch` → emitters layer. **Cons:** Must verify WAV INFO writes in integration tests with rekordbox or golden file bytes—not only “tags present” in Node.

### Approach C: External CLI (kid3, exiftool)

**Pros:** Battle-tested writers. **Cons:** Extra install burden for packaged app (`darksoulseek`); worse than B for a desktop bundle.

**Recommendation:** **B** for tags, keep **ffmpeg** for covers. On download: `void ensureTags(...)` next to `void ensureCoverArt(...)` in the poll settle path—both fire-and-forget, failures swallowed at call site like covers today.

## Tagging rules (v1)

| Source | Target tags (conceptual) |
|--------|---------------------------|
| `artist_normalized` / `artist` | Album artist; track artist when unmatched |
| `title` | Album |
| `released_year` | Year / date |
| `genres` only | Genre (`TCON` / `GENRE` / `IGNR`) — styles stay DB-only |
| `label`, `catalog_number` | Label, catalog / comment |
| Tracklist row | Track title, track number — match file via `trackKeyOf` + filename heuristic |
| Missing tracklist | Fetch via existing Discogs tracklist path during tag pass; then match |

**Policy:** For each standard field, **write only if absent or empty** in the file (define “empty” in plan: whitespace, placeholder “Unknown”, etc.).

**Scope of files:** Paths in `library_files` for the release, plus audio files in the resolved library folder (same discovery as cover pass).

## Key Decisions

- **Primary outcomes:** Rekordbox-ready tags + fill gaps from Discogs/DB, not full overwrite.
- **Formats:** FLAC, MP3, AIFF; WAV ceiling documented.
- **When:** On successful download + Settings bulk pass (separate from covers).
- **Tracklist:** Always write album-level tags; fetch tracklist if needed; heuristics for per-track title/number.
- **UX:** Separate Settings control with progress shape like `CoverProgress`.
- **Architecture:** New `src/library/file-tags.ts` (name TBD), parallel API routes to `/api/library/covers`, reuse folder/track matching—not a second copy of reconcile logic.

## Open Questions

- **WAV year:** Pioneer’s public WAV list omits year; some tools use RIFF `ICRD`. Confirm whether rekordbox “Reload tag” shows year from `ICRD` before we write it on WAV.
- **Library choice:** Which Node package(s) actually **write** RIFF INFO + ID3v2.3 MP3 in 2026 without re-encoding audio (evaluate in plan).

## Resolved Questions

- **Goal:** DJ library + archival fill-empty (not full overwrite).
- **Triggers:** Download + bulk Settings (no enrich-sync auto-tag).
- **Settings UX:** Separate button, not merged with covers.
- **Genre vs styles:** Genres only in file tags; styles not written.
- **Discogs provenance:** No release ID/URL in files.
- **WAV:** Write **RIFF INFO** (title/artist/album/genre/comment), not ID3; accept Rekordbox field limits (no label/track#/album artist from WAV files).

## Next Steps

→ `/workflows:plan` for dependency choice, tag map, API routes, tests (fixture files), and live-update/activity logging if we add job state tables (prefer in-memory progress like covers unless UI needs history).
