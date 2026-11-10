---
title: "feat: Short-album truth — honest counts on the release row"
type: feat
status: active
date: 2026-11-10
---

# feat: Short-album truth

## Overview

A release holding fewer tracks than its album reads **"In library · 1 track"** with a green `ok`
dot, and every "Download this source" button on it is disabled with the tooltip `Status is
downloaded`. This delivery makes the row state coverage against the album's real length and stops
the dead end.

**Source:** `docs/brainstorms/2026-11-10-short-album-truth-brainstorm.md` (2026-11-10).
**Revised** after a three-lens review (product, feasibility, coherence). The review found that
four of the original six steps rested on premises the code contradicts. They are corrected below,
and the corrections are the substance of this plan.

**Respects:** the scope boundary in `2026-11-10-partial-album-resolution-brainstorm.md` — folder
downloads do **not** join the "Still missing tracks" lane.

**Verified repro (scratch):** `12425424` (1/3 tracks) and `102569` (2/3) both reported
`downloaded` / green / `open_folder`.

## Problem Statement / Motivation

| Gap | Today | User feel |
|-----|-------|-----------|
| Count ignores the album | `next-action.ts` builds `detail` from this release's **download rows** (`filesDone/filesTotal`) | "1 track", no hint that 2 are missing |
| Green dot on a gap | `kind: "open_folder"`, `tone: "ok"` whenever `status === downloaded` | Nothing signals a gap |
| Dead source buttons | `download_best` requires `candidates_found`; the panel gates on it | 5 sources listed, all disabled, tooltip `Status is downloaded` |

### What the review corrected

- **The coverage denominator.** Measured on the live database: **60 of 1007 downloaded releases
  have a stored tracklist (6%)**. A tracklist is only ever written by the modal, the tag job, or the
  background fetch scoped to *contested* rows. So "Discogs tracklist when stored, else the best
  source's count" would take the source-count branch ~94% of the time — reinstating the rule the
  origin brainstorm explicitly rejected. The denominator has to come from the tracklist we can
  actually get, which means **fetching it**, not falling back to a peer's folder size.
- **The source button.** Enabling `download_best` on a `downloaded` release unblocks
  `queueFolder(candidate)`, which sends **no** `fileIds` → `supersedes: "all"` → deletes the
  release's download rows and re-downloads the whole folder, filing duplicates alongside with
  `" (2)"` suffixes (`src/downloads/queue-downloads.ts:388`, `src/library/finalize-release.ts:160`).
  "Download this source" is therefore the **wrong** control to enable; the per-track picker is.
- **The per-track picker already exists.** `ReleasePanel.vue:510-540` has per-file checkboxes and
  "Queue N selected tracks"; `queueTracks` already sends `fileIds` (line 237). Only `canQueue` is in
  the way. The plan's original step 4 was building a second picker.
- **`tone: "attention"` does not exist.** `NextAction.tone` is
  `"ok" | "warn" | "bad" | "info" | "neutral"` (`src/releases/next-action.ts:34`) and
  `release-row.css:63` has no `attention` dot. The original step 2 would not typecheck.
- **The retry copy was misdiagnosed.** `settle-release.ts:79` already gates the clause on the
  setting. The stale sentences in the scratch DB came from that setting being **off**, and it is on
  by default — so this is a config-flip artifact, not shipped-behaviour, and is **dropped** from
  scope.
- **Page size.** The list route caps at 500 and Needs-you/Handling request 500, not 200.

## Proposed Solution

### Product behaviour

1. **Honest count, from the album's own length.** `"2 of 3 tracks"` when 3 is known. Denominator in
   priority order: stored tracklist → tracklist fetched for this purpose → no denominator
   (`"2 tracks"`). A peer's `fileCount` is **never** the denominator.
2. **Warning tone while short.** Short albums use the existing `warn` tone; headline stays
   "In library"; primary button unchanged. Complete albums keep `ok`.
3. **The picker works when it can help.** `canQueue` opens for a `downloaded`/`failed` release when
   the open candidate holds files not already in the library. Folder-level "Download this source"
   stays **disabled** on those statuses, with an honest reason, because it would re-queue
   everything — the picker is the precise control.
4. **One shortcut for a failed track.** On a `failed` download row in the Downloads list, a
   **Download** action that opens the candidate holding that file with that file pre-ticked. No new
   queue path, no new picker.

### Implementation steps

1. **Batch coverage for the list.** `albumTrackCoverage` (`src/library/album-coverage.ts:26`) runs
   **three queries per release** and returns `null` for both "no tracklist" and "empty wanted
   positions" — two meanings the row must distinguish. Add a batched sibling
   `albumTrackCoverageFor(db, releaseIds)` returning `Map<number, {covered, total} | null>` in one
   query each (tracklists, library paths), reusing `coverTracklist`. Call it once per list request
   from the **four** `toItem` sites in `list-releases.ts` (853, 906, 977, 1153), including the lane
   sites that currently pass empty maps. Budget: 3 queries per *request*, not per row, at
   `MAX_PAGE_SIZE = 500`.
2. **Fill the denominator when it is missing.** Extend the existing background tracklist fetch
   (already scoped to `missingTracklists`, currently contested-only — `list-releases.ts:517`) to
   also cover **downloaded releases whose count is short of their best candidate**. This is what
   makes the label truthful for the 94% of albums without a stored tracklist, and it reuses a
   mechanism that ships today. Until the fetch lands, those rows show `"2 tracks"` with a `warn`
   tone — honest, denominator-free.
3. **Label builder.** In `next-action.ts`, the `downloaded` branch: gap + total known → `${covered}
   of ${total} tracks`, `tone: "warn"`; gap + total unknown → `${covered} tracks`, `tone: "warn"`;
   no gap → today's wording, `ok`. Extend `NextActionInput` with `coveredTracks` / `albumTracks`.
4. **Eligibility, per candidate not per release.** `ActionEligibilityInput` is per release and
   shared by the row, the panel and the bulk partition, so a release-level boolean cannot gate N
   candidate buttons. Add **`missingFileIds` per candidate** to `ReleaseDetail` (server-side, where
   `library_files` already lives — `src/releases/release-detail.ts:109`), and let the panel compute
   `canQueue` from `candidate.missingFileIds.length > 0`. Keep the shared `action-eligibility.ts`
   rule **unchanged** for `download_best` so the bulk partition keeps matching
   `queueBestOneRelease`'s own `candidates_found` gate (`src/downloads/bulk-downloads.ts:60`).
5. **Failed-track shortcut.** Downloads list, `failed` rows only: a button that opens the candidate
   whose file matches and pre-ticks it. Reuses `toggleTracks` + `queueTracks`.
6. **Reason map.** New `src/releases/reason-labels.ts`: `reason` becomes a key plus the sentence, so
   rows and tooltips read "Open the download's source below" / "Nothing to download — you have
   every track" instead of `Status is downloaded`. Replace the four sites in
   `action-eligibility.ts`; the five tooltip consumers switch to the sentence.

### Testing strategy

- **Scratch story** (`scripts/stories/short-album.mts`, `yarn story:short-album`): hunt → queue a
  folder whose track 2 fails → assert `next.detail === "2 of 3 tracks"` and `tone === "warn"` →
  assert the picker opens with the missing file unticked → tick and queue it → assert
  `"3 of 3 tracks"` / `ok`.
- **Unit tests** (`tests/next-action.test.ts`): the three denominator branches; `ok` unchanged for a
  complete album.
- **Unit test** (`tests/list-releases.test.ts`): 200-row list issues a constant number of queries
  (regression guard for step 1).
- **Regression:** the two scratch releases stop reading green.

## Acceptance Criteria

- [ ] A 1-of-3 album reads `"1 of 3 tracks"` with `warn`, or `"1 track"` with `warn` when the
      tracklist is still unknown — never `ok`.
- [ ] A complete album is unchanged: `"3 tracks"`, `ok`, "Open folder".
- [ ] "Download this source" on a `downloaded` release stays disabled and explains why; the
      per-track picker is enabled and queues **only** the missing files.
- [ ] No path can re-queue a downloaded release's whole folder as a side effect of this work.
- [ ] Tooltips carry sentences, never `Status is <internal>`.
- [ ] `yarn typecheck`, `yarn test:critical`, `yarn test`, `yarn story:short-album` pass.

## Out of Scope

- Retry-copy wording (already gated on the setting; the stale rows were a config artifact).
- Adding folder-download gaps to the "Still missing tracks" lane (boundary kept).
- An album-level mixed-quality warning.
- Any change to `partial_mix_at` semantics.

## Risks

| Risk | Mitigation |
|------|------------|
| Batched coverage adds latency to a 500-row list | 3 queries per request, asserted by a query-count test |
| Extending the background tracklist fetch hits Discogs rate limits (60/min) | Reuse the existing cache + queue; fetch only short albums, never on the hot path |
| `warn` dots with no lane become noise | The count itself is the signal; the picker is the action. No badge change |
| The picker's eligibility diverges from the bulk rule | Bulk rule deliberately untouched; `download_best` bulk keeps gating on `candidates_found` |

## Sources & References

- Brainstorm: `docs/brainstorms/2026-11-10-short-album-truth-brainstorm.md`
- Boundary precedent: `docs/brainstorms/2026-11-10-partial-album-resolution-brainstorm.md`
- Rule precedent: `docs/brainstorms/2026-11-10-release-action-eligibility-sync-brainstorm.md`
- Scratch harness: `.cursor/rules/no-live-app-testing.mdc`, `scripts/scratch.ts`
