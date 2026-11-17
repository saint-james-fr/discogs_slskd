---
date: 2026-11-17
topic: p9-duplicates
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
depends_on: 2026-11-17-p5-tracks-first-class-brainstorm.md
status: decided
---

# P9 — Duplicate detection and avoidance

## What we're building

**One file per track, always.** Each track (release + Discogs position, see P5) has at most one file in the library. Every path that can request audio goes through the same duplicate gate before queueing and again at filing. That covers first download, retry, failover, mix, gap fill, re-search and manual pick.

## Why duplicates happened before

Past duplicates came from darksoulseek's own repeated passes, not from music already on disk. In the current code:

- The pre-queue check (`skipFiledTracks` in `src/downloads/queue-downloads.ts`) works **only when a tracklist is stored**. Tracklists are fetched on demand, so many releases had no check at all.
- Adding a **second source** to a release already in the library **skips the check on purpose**.
- "Same track?" is decided by **file names**. The same track named differently by two peers counts as two tracks, and both get filed.
- Hedging and failover create several in-flight rows for one track. Finalize drops the extra copy only when the names collide.

P5 removes the root causes: tracklists always exist (fetched at sync), and each filed file is **linked to a track** in storage instead of re-matched by name on every read.

## Key decisions

| Topic | Decision |
|-------|----------|
| Rule | **One file per track** in the library. |
| Gate placement | **Before queueing** (don't request a track that is filed or already in flight) and **at filing** (never file a second file for a track). |
| In flight | **At most one active request per track.** Hedging is dropped in the rebuild, so there is no intentional second request; failover cancels the old transfer before queueing the next source. |
| Matching a file to a track | Signals: title match (existing `coverTracklist` logic), track number in the file name, **duration vs Discogs duration**, size consistent with duration and format (S2). |
| Uncertain match | **Best guess.** The file is downloaded and linked to the most likely track. The release page lets you **reassign** a file to another track afterwards. |
| Better source for a filed track | **Replace.** When you explicitly pick another source for a filed track, the new file replaces the old one once filed and checked. Still one file per track. |
| Same song on two releases | **Independent.** Each release has its own folder and its own copy (single vs album are often different versions, and DJ software expects complete album folders). Not a duplicate. |
| Existing duplicates in the library | A **"Find duplicates" tool in Settings**, run by hand. Not an automatic migration step. |

## User stories

- When the app is about to request a file, it first checks whether that track is already filed or already being downloaded, and skips it if so. This applies to every path: retry, failover, mix, gap fill, re-search, manual pick.
- When two sources finish the same track (a failover race, where the old peer completes after all), only one file reaches the library.
- When a file's match is uncertain, the app downloads it as its best guess, and the release page shows which track it was linked to. I can move it to another track; the track it left becomes missing again and is hunted if wanted.
- When I pick a better source for a track I already have, the new file replaces the old one after it passes the size check.
- The same song on two different releases is downloaded once per release, into each release's folder.
- From Settings, I can run "Find duplicates": it scans the library, maps files to tracks, and lists tracks with more than one file. I choose what to keep.

## Assumptions to confirm in planning

- "Find duplicates" **never deletes on its own**: extras are listed, and removal (or moving to a review folder) is a confirmed action.
- Replacement keeps the old file until the new one is filed and checked, so a failed replacement never leaves the track empty.
- A reassignment by hand is remembered and wins over automatic matching on later scans.

## Open questions

- Vinyl-specific mappings (A1+A2 as one continuous file at a source, digital releases with different positions): with best-guess matching, how is a one-file-for-two-tracks source represented? Probably "covers both tracks" on the link. To settle during planning.
- Confidence threshold: how wrong can a duration be before the guess is rejected entirely (e.g. a 2-minute file for a 9-minute track)? Ties in with the S2 size check.