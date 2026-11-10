---
date: 2026-11-10
topic: short-album-truth
status: refined
---

# Short albums: say what is actually on disk, and let me fetch the missing track

## What We're Building

A release that holds fewer tracks than its album, or that was silently patched with a
lower-quality track, currently reads **"In library · 1 track"** with a green `ok` dot, and every
"Download this source" button on it is **disabled** (`Status is downloaded`). The user has no
move except "Open folder".

We make the row tell the truth and give back the one action that works: **fetch the missing
tracks from a source that has them**, per track, from the release page.

Verified on the scratch instance: a 3-track album ended at 1 track after the other two failed,
showed green, and the API accepted `POST /releases/:id/queue {candidateId, fileIds}` → 202 →
`downloaded`, 3 tracks. The capability exists; only the UI gate and the label lie.

## Why This Approach

Chosen from four options, the two loudest being "extend the Still missing tracks lane" and "label
only". Extending the lane would **reverse an explicit scope boundary** already decided in
`2026-11-10-partial-album-resolution-brainstorm.md`:

> Only a user-initiated **partial mix** enters this lane. **Folder download** of a short copy does
> **not** — the user chose that folder as-is.

The common path (row button → whole folder) is exactly the excluded one, so the lane never fires
for it (`incompleteAlbumReleaseIds` also requires `partial_mix_at`, which only the mix dialog
writes). Rather than reopen that decision, we keep the boundary and fix the **claim**, which is
wrong regardless of which lane a release sits in.

Rejected: a per-release eligibility microservice (YAGNI — the shared rule is already the model in
`2026-11-10-release-action-eligibility-sync-brainstorm.md`); a source-only denominator (says
"3 of 3" for a 5-track album listed short by a peer).

## Key Decisions

| Topic | Decision |
|-------|----------|
| Loudness | **Honest label only.** No new lane membership for folder downloads; boundary stands. |
| Denominator | **The album's own length, fetched when missing — never a peer's file count.** Stored tracklist → fetch it → no denominator at all. *(Revised: a spot-check found only 60 of 1007 downloaded releases have a stored tracklist, so the source-count fallback would have applied ~94% of the time — exactly the rule rejected below.)* |
| Actions | **The existing per-track picker** in Sources, enabled for a short album, plus a shortcut from a failed download row. "Download this source" stays disabled on `downloaded`/`failed`: it sends no `fileIds`, so it would re-download the whole folder and file duplicates. *(Revised after verifying `queue-downloads.ts` clears and re-queues everything.)* |
| Mixed quality | **Tag the track row only** (it already shows "from peer-mp3"); no album-level warning this pass. |
| Retry copy | **Dropped.** `settle-release.ts` already gates the clause on the setting, which defaults to on; the stale sentences came from it being off on that instance. Not shipped behaviour. |
| Blocked reasons | One shared **status → sentence** map used by rows, panel and tooltips (replaces `Status is downloaded`). |
| Scope | **One delivery** — label, action, and the reason map are one story to the user. |
| Acceptance | **Scripted scratch story**: hunt → short folder → label says 1 of 3 → the picker opens with the gap → queuing it flips to 3 of 3. |

### Revised after review

A three-lens review (product, feasibility, coherence) found that four of the original six plan
steps rested on premises the code contradicts. Recorded here so the reasoning survives:

- The denominator fallback (above) would have reinstated the rejected rule for most albums.
- Enabling "Download this source" is actively destructive — `supersedes: "all"` deletes the
  release's download rows and re-downloads every file.
- A per-track picker already exists (`ReleasePanel.vue:510`); the original step built a second one.
- `tone: "attention"` is not in `NextAction.tone`, so the original plan would not have typechecked.
- The retry-copy defect did not exist as described.

### Where the pieces live

- Label: `src/releases/next-action.ts` builds `detail` today from `filesDone/filesTotal`, which
  counts **this release's download rows**, not library coverage. It should take batched coverage
  from `albumTrackCoverage` (`src/library/album-coverage.ts`) and use the existing `warn` tone.
- Denominator: extend the existing background tracklist fetch (today scoped to contested rows) to
  short downloaded albums, so the count is against the album rather than a peer's folder.
- Action: `ReleasePanel.vue` already has the per-file checkboxes and "Queue N selected tracks";
  only `canQueue` blocks them. The gate belongs **per candidate** (`missingFileIds` on
  `ReleaseDetail`), not on the release-level `ActionEligibilityInput`, which cannot express N
  candidates.
- Copy: the `Status is ${status}` strings at four sites in `action-eligibility.ts` become keys into
  the shared map; `ReleaseRow`/`ReleasePanel` read the sentence, keeping the reason machine-readable.

## Open Questions

None blocking. Deferred by decision: an album-level mixed-quality warning, and whether the "Still
missing tracks" boundary should widen to folder downloads now that the row names the gap.

## Next Steps

→ `/workflows:plan` for the label builder, the per-track action, the reason map and the scratch story.
