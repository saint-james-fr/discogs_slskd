---
date: 2026-11-17
topic: p8-missing-tracks
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
depends_on:
  - 2026-11-17-p5-tracks-first-class-brainstorm.md
  - 2026-11-17-p9-duplicates-brainstorm.md
status: decided
---

# P8 — Missing tracks, hunted continuously

## What we're building

One policy replaces gap scout, the incomplete-gap auto-queue policy, and the incomplete-album lane with its opt-in. **Every wanted track that isn't in the library keeps being hunted**, above the quality floor, with growing gaps between tries, until it's found. You see each missing track's state live on the release page.

## Why

Pain today:
- The tracklist often has to be entered by hand (fetched on demand, not at sync).
- After "queue selected tracks", the page doesn't show anything moving.
- Three overlapping mechanisms (`src/gap-scout/`, `src/gap-incomplete/`, `incomplete_album` lane + opt-in/dismiss) with different triggers.

With P5, a gap is simply **a wanted track not in the library**, and the tracklist comes from Discogs at sync. So gap handling reduces to one per-track hunting loop.

## Key decisions

| Topic | Decision |
|-------|----------|
| Trigger | **Always on for any release you've hunted.** Hunting expresses intent. Independent of the P11 auto switches, which only decide what *starts* new hunts and downloads. |
| What counts as missing | A **wanted** track (P5) with no filed file. Unticked tracks are never hunted. |
| Search order | 1) other sources already found by the release's last search, 2) **track-level search** ("Artist – Title", starting from the remembered query, S8), 3) on the backoff schedule, **alternate** a fresh release search and track searches. |
| When track searches start | **Right after the release search**, for every wanted track that no result covers. They run alongside downloading the tracks that were found, without waiting for those downloads to finish. A track whose transfer later fails with no other source left joins the same loop. |
| Query memory per track | S8 applies at track level too: the query that found a track is remembered for that track's later searches. |
| Sources from other releases | **Accepted** when the duration matches the Discogs duration within a tolerance and quality is above the floor. Filed into this release's folder. |
| Persistence | **Forever, with growing gaps**: soon, then hours, then daily, capped at weekly. After the first few failed rounds the track also appears in Needs you as **"Not found yet"**, informational (not part of the badge), while background tries continue. |
| Below-floor only | Keep hunting above floor in the background, **and** list the track in Needs you **"Under your floor"** so you can take a below-floor copy by hand. |
| Manual surface | The separate `/release/:id/missing` workspace is **removed**. The release page track list is the single place, with live state and per-track actions. |
| Duplicates | Every request goes through the P9 gate (one file per track). |
| Retries | Per-track budget (P5). Transfer failures use the normal failover/auto-retry; this policy only governs *searching* for tracks with no usable source. |

## User stories

- When a release search finds folders covering only some wanted tracks, the app downloads those and immediately launches a track search for each uncovered track.
- When a release I hunted ends up with some wanted tracks missing, the app keeps looking for those tracks on its own, without me opening anything.
- On the release page, each missing track shows what's happening: "searching", "queued at <peer>", "downloading 40%", "next try in 3 h", "only below your floor".
- Each missing track has **Search now** (skip the wait) and **Pick a source** (choose from what was found, including below-floor ones).
- When the track is found on a compilation or another pressing with a matching duration and good quality, it's filed into this release's folder like any other track.
- When nothing is found after a few rounds, the track shows in Needs you under "Not found yet", but I'm not alarmed by the badge, and the app keeps trying less and less often.
- When only below-floor copies exist, the track shows under "Under your floor"; I can take one by hand or leave it to keep hunting.
- When I untick a missing track, hunting for it stops immediately.

## Consequences

- **Removed:** gap scout scheduler, incomplete-gap policy, incomplete-album lane opt-in/dismiss, the missing-tracks workspace route. The "dismiss incomplete album" action becomes "untick the tracks you don't want" (P5).
- **Needs you lanes:** "Incomplete tracklist" is replaced by track-level "Not found yet" (informational). "Under your floor" becomes track-level as well (grouped by release in the list).
- **Schedules (S11):** background track searches respect the automation schedule window. "Search now" ignores it.
- **Search capacity:** track searches share the same search slots as release searches. Background gap searches have **lower priority** than searches the user started.

## Open questions (planning)

- Exact backoff steps and how many rounds before "Not found yet" shows up.
- Duration tolerance for accepting a copy from another release (fixed seconds vs percentage; edits and radio versions differ by much more than rips).
- Track-search query shape for tracks with featured artists or mix names (likely reuses the existing `track-hunt-query.ts` logic plus S8 memory).