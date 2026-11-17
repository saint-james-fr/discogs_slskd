---
date: 2026-11-17
topic: p10-tags-renaming
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
depends_on: 2026-11-17-p5-tracks-first-class-brainstorm.md
status: decided
---

# P10 — Tags and file names from the Discogs tracklist

## What we're building

Every filed file gets **complete tags from Discogs** and a **clean file name**, so the library imports cleanly into iTunes/Music, Rekordbox and similar software. Because each file is linked to its track (P5), the data comes straight from the track and its release. Cover embedding, which already works well, stays.

## Today

- `src/library/file-tags.ts` fills **empty** fields only (artist, album, genre, year, label); peer tags are never overwritten.
- Files keep the peer's name; only the folder is named `Artist - Title`.
- WAV uses RIFF INFO for Rekordbox; MP3, FLAC, AIFF use their normal tag containers.
- Cover is embedded into FLAC/MP3/M4A, or written as `cover.jpg` when the format can't carry a picture.

## Key decisions

| Topic | Decision |
|-------|----------|
| Tag policy | **Overwrite with Discogs data.** Peer tags are unreliable; Discogs is the source of truth. |
| Tag fields | Track artist, track title, album, album artist, track number / position, year, label, catalog number, genres, styles, cover. |
| Folder name | **`Artist - Album`** (as today). |
| File name | **Track title only** + extension, e.g. `Shine On.flac`. Everything else lives in tags. |
| Same title twice on a release | Add the position **only in that case**: `A1 - Untitled.flac`, `B1 - Untitled.flac`. |
| When tags and name are applied | **At filing**, per track (P5), right after the S2 size check. |
| Existing library | A **"Retag and rename library"** action in Settings, run by hand, with a summary of what changed. |
| Discogs data changes later | **No automatic retag.** The Settings action re-applies current Discogs data when I run it. |
| Cover | Unchanged: embed where the format supports it, else `cover.jpg`. |

## User stories

- When a track is filed, its tags are rewritten from Discogs (artist, title, album, album artist, track number, year, label, catalog number, genres, styles, cover), whatever the peer had written.
- The file is renamed to its track title, inside the `Artist - Album` folder.
- If two tracks of a release share a title, both get their position in front so neither overwrites the other.
- From Settings, I can run "Retag and rename library" to bring files filed by the old app up to the same standard, and I see a summary (files retagged, renamed, skipped and why).
- When a file is replaced by a better source (P9), the new file gets the same name and tags.

## Open questions (planning)

- **Track artist vs album artist** on compilations and "Various" releases, and how featured artists are written (Discogs artist join text, e.g. "Domu Feat. Face").
- **Genres vs styles**: one field with both, or genre in Genre and styles elsewhere (e.g. Grouping/Comment), for best results in Rekordbox.
- **WAV**: RIFF INFO only (today), or RIFF INFO plus an ID3 chunk; check what Rekordbox and Music actually read.
- **Track number format**: vinyl positions (A1, B2) don't map to numeric track numbers; store numeric order in the track-number tag and the vinyl position elsewhere?
- File-name sanitizing rules (characters invalid on Windows/macOS, very long titles).
- Renaming files that DJ software has already imported breaks their library paths. The Settings action should warn about this before running.