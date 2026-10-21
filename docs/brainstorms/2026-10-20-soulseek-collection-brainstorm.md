# Discogs Collection to Soulseek Tracker: Brainstorm

Date: 2026-10-20
Source: `parisgoodrecords-collection-20261020-2011.csv` (Discogs export, 2,044 records, 2,029 unique `release_id`s)
Reference: [slskd/slskd](https://github.com/slskd/slskd) (self-hosted Soulseek client with an HTTP API)

## What We're Building

A 100% local tool that takes a Discogs collection CSV and helps you hunt each release on Soulseek in controlled batches. A minimalist local web page shows the collection as a list. You can see what is downloadable, what the best-quality candidate is, and where each release stands in your search.

The app drives a local slskd instance through its REST API. It never touches the Soulseek network directly.

## Why This Approach

- **slskd as the backend.** It already handles the Soulseek protocol, and it exposes an API for search, results, and transfers. Reimplementing the protocol would be a large detour.
- **Local web page.** A list with filters and checkboxes is easiest to use in a browser. It needs no packaging.
- **SQLite for state.** Progress per release (status, candidates, chosen file, timestamps) is relational data. It stays one local file, so the "nothing fancy" goal still holds.
- **Import is the source of truth for metadata.** The CSV is read-only. The app's own DB holds only progress.

## Key Decisions

- **Identity:** `release_id` is the unique key. The CSV has real duplicate rows (e.g. "Save It" by Domu Feat. Face appears twice), so import dedupes on `release_id`.
- **Idempotent re-import:**
  - Existing releases: refresh Discogs metadata (rating, notes, condition) from the new CSV, keep search and download state.
  - Releases missing from a new CSV are kept and never auto-deleted.
  - New `release_id`s are added in `not searched` status.
- **Statuses:** not searched, searching, candidates found, queued, downloading, downloaded, no good match, failed.
- **Quality ranking:** FLAC > WAV > ALAC > MP3 320 > lower bitrates.
- **Peer ranking:** upload speed and free upload slots first. Soulseek has no seed ratio, so "best ratio seed" is interpreted as this.
- **Batch workflow:** select releases, search in batches of 25 by default, then review the candidates. Nothing is queued without your confirmation.
- **"Downloaded" definition:** slskd reports the transfer as completed.
- **Matching:** a settings toggle chooses strict (artist and title must match after normalization) or loose (fuzzy, review every candidate). A separate toggle adds Catalog# as an extra matching signal.

## Open Questions

None. All previously open questions are resolved (see below).

## Resolved Questions

- UI: local web page.
- Backend: slskd REST API, slskd not yet installed.
- State store: SQLite (you confirmed this over CSV/YAML).
- Statuses: detailed set.
- Re-import: keep state, refresh metadata, never auto-delete.
- Batch size: 25.
- "Downloaded": slskd reports completion.
- Ranking: lossless first, then peer speed/slots.
- Batch review: after each batch search, results are shown for review. Nothing is queued automatically.
- slskd install: Docker.
- Library layout: flat `Artist - Title` folders directly under the library root (no year or label). Changed from nested `Artist/Title` folders after review.
- Defaults: strict matching on, Catalog# signal on.

## Next Step

Run `/workflows:plan` to turn these decisions into an implementation plan.
