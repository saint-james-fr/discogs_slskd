---
date: 2026-11-17
topic: p5-tracks-first-class
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
status: decided
---

# P5 — Tracks as first-class citizens

## What we're building

Tracks become real entities with their own state, intent and retries. Releases stay the main **unit of search**, because one folder search can cover many tracks at once. Each release is broken into its tracks, and the release shows a **rollup** of its wanted tracks.

This replaces today's model, where tracks are derived on every read by fuzzy-matching library file names against a tracklist JSON blob. Today there's no per-track state, wanted tracks exist only after a partial mix (`partial_mix_wanted_positions`), and the tracklist is fetched on demand instead of at sync.

## Why this approach

Three options were considered:

- **Track as the unit of state and intent, release as the unit of search (chosen).** Fixes cherry-picks, gaps, duplicates and per-track retries at the root, and keeps the efficiency of searching once per release.
- Release as the only unit, tracks visible as sub-rows. Rejected: it keeps release-level retries and gap logic, which are the source of today's pain.
- Hybrid release-mode / track-mode switch. Rejected: two models to maintain and explain.

## Key decisions

| Topic | Decision |
|-------|----------|
| Unit of state | **Track** (release id + Discogs position). Release status is a rollup. |
| Unit of search | **Release first** (folder search covers many tracks); track-level searches fill what's left. When and how is decided in P8. |
| Wanted by default | **All tracks wanted.** You untick what you don't want, before or after hunting. Unticks are remembered and never re-hunted. |
| What gets downloaded | **Only wanted files.** Fewer queued files per peer means better acceptance and less stalling; requesting one more file later is cheap. |
| Tracklist source | **Discogs**, fetched at sync with durations. If a release has **no Discogs tracklist**, the **best candidate folder's file list** stands in as its tracklist. |
| Files matching no track | Shown on the release page as **"extra files at this source"**, downloadable by hand. Never downloaded automatically. |
| Filing | **Per track**: a track moves into the album folder as soon as it completes and passes the S2 size check. |
| Release rollup | A **partial state** of its own, e.g. "In library · 7/9, hunting 2". Counted as present in Library, also visible in Hunt for the remaining tracks. **Complete** only when every wanted track is in. |
| Auto-retry budget | **Per track.** One stubborn track runs out of retries and goes to Needs you alone; its siblings aren't penalized. |
| Unticking a filed track | **File stays.** The track stops counting as wanted (no nag, no re-hunt). Deleting is a separate, deliberate action. |
| Visibility | **Release page**: full tracklist with per-track state. **Hunt is rethought**: rows expand to show their tracks (peer, progress, retries) instead of staying release-only. |

## User stories

**Tracklist**
- When a release syncs from Discogs, its tracklist (positions, titles, durations) is stored as tracks. No manual entry in the normal case.
- If Discogs has no tracklist, the first good search result's folder defines the tracks.
- The release page lists every track with its state.

**Intent**
- By default, hunting a release wants all its tracks.
- I can untick tracks I don't want, before or after hunting. Unticked tracks are never searched, downloaded or counted as missing.
- I can tick a track again later. If a known source has it, the app requests just that file.

**Download and filing**
- When a source folder is chosen, only the wanted tracks' files are requested.
- Each track is filed into the album folder as soon as it completes and passes the size check.
- Files at a source that match no track appear as "extra files at this source", and I can download them by hand.

**Progress and status**
- A release shows "In library · X/Y" while some wanted tracks are still being hunted, and "Complete" when all are in.
- In Hunt, I can expand a release to see each of its tracks: hunting, queued at which peer, downloading with progress, retry count.

**Retries**
- Each track has its own retry budget. When one track runs out, only that track appears in Needs you; the rest of the release keeps going.

## Consequences for other items

- **P8 (gaps):** a "gap" is simply a wanted track not in the library. The three current mechanisms (gap scout, incomplete policy, incomplete lane opt-in) collapse into one per-track hunting policy. P8 decides when to switch from release search to track search.
- **P9 (duplicates):** the gate becomes "is this track (release + position) already filed or in flight?", backed by a stored file↔track link instead of re-matching names on every read.
- **P10 (tags/renaming):** each filed file knows its track, so tags and file names come straight from the track (position, title, duration, artists).
- **P6 (manual search):** open question whether a manual track search creates a standalone track or attaches to a release.
- **Needs you lanes:** "Out of retries" and "Incomplete tracklist" become track-level. Lane rows still group by release.
- **Library list:** status tabs stay release-level; coverage shows wanted tracks.

## Open questions (for later passes)

- Same track on two releases in the collection (single and album): one file or two? Belongs to P9.
- Vinyl-specific tracklists (e.g. A1/A2 as one continuous file at a source, or a digital release with different positions): the tracklist edit option was not chosen, so how is a mismatched mapping handled? Revisit in P9 when designing file↔track matching.
- How the stored file↔track link is created and corrected (automatic match at filing, confidence, manual reassignment). Belongs to P9.