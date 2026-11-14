---
date: 2026-11-13
topic: library-gaps-still-missing
status: draft
---

# Library gaps vs Still missing — product experience

## What we're building

Rebalance **where** the app talks about missing tracks so Library stays a calm “what I keep on disk” view, while **Still missing tracks** becomes the place to **hunt and queue only the tracks that are still absent** after an explicit acquisition intent.

Today those ideas collide: **Download missing** on downloaded rows (`fill_gap` in `next-action.ts`) pushes gap-fill from the collection list, and **Still missing tracks** (`incomplete_album`) is narrow (partial mix only) so it is often empty while Library still nags.

## Why this approach

**Approach A (chosen): Two mental models, one action home**

- **Library** = curated collection. Primary row action stays **Open folder** (even when the album is short). Optional **small badge** for factual gap or “library edited” — never a primary **Download missing**.
- **Still missing tracks** = acquisition backlog. All gap-fill, compare, hunt-again, and queue-missing-tracks flows live here. Queue semantics stay **missing keys only** (existing `planMix` / per-track picker / escalation).
- **Opt-in for folder downloads** = short whole-folder copies do not auto-join the lane; user adds them from **Still missing** (e.g. empty state “Add releases with gaps…”), aligning with partial-mix entries.

**Approach B (rejected): Extend lane to every short downloaded album**

Auto-lists all `covered < total` releases. Conflicts with accepting a short folder as-is and with intentional deletes looking like unfinished work.

**Approach C (rejected): Library-only truth, drop the lane**

Rely on badges and panel only. Under-serves the stated need for a searchable place to retry tracks that never landed after cherry-pick / partial mix.

## Key decisions

| Topic | Decision |
|-------|----------|
| Manual deletes | **Accept with quiet note** — honest count, no re-download CTA, subtle signal that the library was edited |
| Retry section scope | **Partial mix / cherry-pick by default**; short folders only after **opt-in** from Still missing |
| Library row CTA | **Open folder** remains primary on downloaded rows; remove **Download missing** as the row button |
| Short folder display | Can **opt in** to same Still missing workflow as partial mix; not auto-nagged on library |
| Opt-in surface | **Still missing lane** (not library); library may show a **small badge** only |
| Hunt scope | **Only missing tracks** when queuing from Still missing (non-negotiable) |
| Lane vs row denominators | Lane keeps **wanted positions** for cherry-pick; library row must not imply guilt for unselected Discogs tracks |

## User stories (target)

1. **Cherry-pick partial success** — Selected 4 of 10; 2 never transferred. Release sits in **Still missing** with 2 of 4 wanted missing; user searches/peers and queues **only** those keys. Library row: “In library” + compact coverage, **Open folder**.
2. **Cherry-pick deliberate subset** — Wanted 2 of 10, got both. Lane clears; library shows 2 tracks without “7 still missing” on the album.
3. **Short folder, accepted** — Downloaded 3-file folder for 8-track album. Library: “3 tracks” or muted fraction, **Open folder**, no lane until opt-in.
4. **Short folder, change of mind** — From **Still missing**, add release → app records intent → hunt missing tracks only → dismiss or complete like partial mix today.
5. **Manual delete** — Removed B-sides from disk. Row shows quiet **library edited** note; counts update after tidy/reconcile; **no** fill CTA; **no** lane unless user had active acquisition intent.
6. **Failed / gave up** — Stays in existing Handling / Needs you lanes; escalation already targets missing keys; may **surface into Still missing** when user has stated wanted tracks (plan phase).

## Where work likely touches (for planning only)

- Copy & actions: `src/releases/next-action.ts`, `web/src/components/ReleaseRow.vue`
- Lane membership & opt-in: `src/releases/incomplete-album.ts`, `partial_mix_*` columns, list/count APIs
- Coverage semantics: `src/library/album-coverage.ts` (wanted vs full album on list items)
- Lane UX: `web/src/needs-you-lanes.ts`, Still missing empty state + “add gaps” flow
- Help: `web/src/components/HelpView.vue` (library vs Still missing split)
- Prior art: `2026-11-10-partial-album-resolution-brainstorm.md`, `2026-11-10-short-album-truth-brainstorm.md`, `2026-11-11-resolution-modal-experience-brainstorm.md`

## Open questions

- **Badge language:** One badge for “short vs album” vs separate “edited” vs “acquisition incomplete” — or one badge with tooltip disambiguation?
- **Cherry-pick without partial mix flag:** If modal queues picks but `partial_mix_at` is never set, lane stays empty today — is that a bug to fix as part of this work?
- **Opt-in persistence:** Does opt-in set `partial_mix_wanted_positions` to full tracklist, custom subset, or “all missing from tracklist”?
- **Dismiss semantics:** Should dismiss on Still missing also suppress library gap badge for that release?

## Resolved (this session)

- **Edit detection** → show “library edited” only after **Tidy library / doctor** reconciliation updates `library_files` vs disk (no background scan)
- Manual delete → quiet note, no nag
- Dedicated retry → partial mix default; folder via opt-in from Still missing
- Library → open folder primary; actions live in Still missing
- Must queue **missing tracks only**

## Release page companion (column layout + tracklist card)

The list row stays calm; **the release page is where alignment actually happens** — Discogs truth vs library vs downloads vs peers, in one place.

### Today (`ReleasePanel.vue`)

Single vertical stack: meta → **Downloads** (slskd rows) → **Sources** (peer folders with nested file checkboxes). Tracklist matching exists in `release-detail.ts` (`coverTracklist`, `missingFileIds`) but **is not shown as a Discogs spine** — only hinted inside each candidate’s file list (`· in your library`). That inverts the mental model: users think in **A1, A2…**; the UI thinks in **peer folder #3**.

### Proposed layout (2 columns on wide, 1 column on narrow)

| Column | Role |
|--------|------|
| **Primary (left ~45%)** | **Album spine card** — Discogs tracklist rows with per-position status. |
| **Secondary (right)** | Status + acquisition actions, Downloads in flight, Sources (collapsed or rank-ordered). |

**Album spine card (the centerpiece)**

One row per Discogs position (and subtracks if we store them):

- **Position + title** (from stored tracklist).
- **Library** — linked filename on disk, tier badge, or empty; glyph: in library / missing / **wanted** (cherry-pick) / **removed** (post-tidy drift).
- **Acquisition** — best peer file that would fill the gap (read-only v1, same `planMix` / acquire rank), or “nothing on network”.
- **Download row** — state pill if this track is queued/failed/completed (join `downloads` → position via existing filename rules).

Footer on the card:

- Summary line: `7/11 on disc · wanted 4/4 · 3 acquisition gaps` (reuse `albumTrackCoverage` + wanted positions).
- Contextual actions **only here** (not on library list): “Queue N missing tracks”, “Track remaining album tracks” (opt-in to Still missing), “Mark wanted set complete”, open folder.

### Why this is the right deepening

1. **Separates curation from acquisition** — Library list = badge; release page explains *which* tracks and *why* a gap is acquisition vs edit vs intentional skip.
2. **Unifies four “missing” concepts** from partial-album brainstorm into one visual (matcher ✗, no peer, download failed, library gap).
3. **Reuses backend** — `coverTracklist`, `missingFileIdsOf`, `albumTrackCoverage`, download rows; mostly **one new DTO**: `TrackAlignment[]` on `GET /api/releases/:id`.
4. **Pairs with resolution modal** — Modal = decide intent; release page = **live ledger** after the fact (same row component pattern as resolution cockpit brainstorm).
5. **Avoids doubling Sources** — Right column stays “machinery”; left card answers “what do I have / what’s left?”.

### UX guardrails

- No scan on every open — **library row states** come from DB + optional “stale after tidy” flag, not live `readdir` (consistent with edit-detection decision).
- Checkbox queueing for missing keys stays on card or per-row actions, not buried under each peer.
- Sources column: default **collapsed** when status is `downloaded` and card shows gaps; expand for compare/hunt.

### Out of scope for v1

- Manual remapping (“this FLAC is B2 not B1”) — doctor/audit only.
- Per-track file override across peers (resolution modal v2).

## Next steps

1. **POC validated** — proceed to thin vertical slice or `/workflows:plan`.
2. Plan: opt-in from Still missing, remove library `fill_gap` button, badge copy.
3. Plan slice: **`trackAlignment` API** + release page 2-column shell + album spine card (read-only states first, actions second).
