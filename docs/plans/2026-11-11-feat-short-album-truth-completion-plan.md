---
title: "feat: Short-album truth — finish it, and make the row act"
type: feat
status: active
date: 2026-11-11
---

# feat: Short-album truth — finish it, and make the row act

Supersedes `2026-11-10-feat-short-album-truth-plan.md`, which described a system that partly
shipped and partly cannot compile. Three reviews (product, feasibility, coherence) plus a
re-read of the working tree found the plan text drifted from the code in three places, and each
time **the code was the better call**. This plan records what is already built, settles the two
open decisions, and finishes the one part that is still missing: an action the row can actually
offer.

## What already shipped (do not rebuild)

Verified in the working tree, tests green:

| Piece | Where | State |
|---|---|---|
| Batched coverage, three queries per page | `albumTrackCoverageFor` — `src/library/album-coverage.ts:65` | Done |
| `coveredTracks` / `albumTracks` on the list item | `src/releases/list-releases.ts:724` | Done |
| Honest count + warning tone on a short album | `src/releases/next-action.ts:237-257` | Done |
| Status → sentence map, no `Status is downloaded` | `src/releases/reason-labels.ts` | Done |
| Per-candidate missing files, ticked by default on open | `missingFileIds` — `src/releases/release-detail.ts:51` | Done |
| Folder button gated off once tracks are on disk | `canQueueFolder` — `web/src/components/ReleasePanel.vue:109` | Done |

`yarn vitest run tests/next-action.test.ts tests/album-coverage.test.ts` → 12 passed.

## The three corrections to the old plan

Each is a case where the plan text would have re-broken shipped behavior.

1. **`tone: "attention"` does not exist.** `NextAction.tone` is `"ok" | "warn" | "bad" | "info" | "neutral"`
   (`next-action.ts:34`). `attention` is a `StatusTone` (`web/src/status-labels.ts:22`) styled for
   pills in `styles.css`; `.release-grid .state-dot` has only `ok/warn/bad/info`. Adding the token
   would have compiled and rendered a **grey dot** — a silent downgrade from green. The code
   already uses `warn`.
2. **No peer `fileCount` denominator.** The old plan fell back to the best candidate's file count.
   The code refuses it, with the reason inline: another edition's folder makes a three-track 7"
   look complete at five. This is the exact lie the delivery exists to kill, and the brainstorm
   already rejected it.
3. **Step 6 targeted the wrong file, and half of it was already done.** The retry sentence lives in
   `src/downloads/settle-release.ts:79`, not `post-retry-escalation.ts:96` (that line is a
   different, correct activity-log message). The `enabled` gate already exists there. Only the
   *duration* was missing.

## Decisions settled

### D1 — Two denominators, one per question

The row answers "how much of the album do I have". The lane answers "how much of what I asked for
did I get". `albumTrackCoverage` scopes its denominator to `partial_mix_wanted_positions`, which is
right for the lane and wrong for the row: a cherry-picked 2 of 3 would read **"2 of 2 tracks" / green**.

**Settled: the row uses the full tracklist; the lane keeps the wanted set.**

```ts
export type AlbumTrackCoverage = {
  covered: number;
  total: number;              // full Discogs tracklist length
  wantedCovered: number;      // covered among wanted positions
  wantedTotal: number;        // wanted positions that exist in the tracklist
};
```

`libraryCoversTracklist` — the lane's predicate — keeps reading the wanted fields, so the lane's
behavior does not move. `albumTrackCoverageFor` returns both, so the list does not pay a second
pass.

### D2 — The row offers the fix, not just the truth

Today a 1-of-3 album reads "1 of 3 tracks" with a warning dot and a button that says **Open
folder** — the one action that does not address the problem. At 2,000 releases that is a state a
user scrolls past and never finds again.

**Settled: a new `fill_gap` next-action** when the album is short *and* a candidate holds the gap;
`open_folder` stays for complete albums and for the case where no source can help.

## Implementation

### Step 1 — Coverage carries both denominators

`src/library/album-coverage.ts`: extend `AlbumTrackCoverage` with the wanted pair, compute both in
`albumTrackCoverage` and in the batch loop, and change `libraryCoversTracklist` to compare
`wantedCovered >= wantedTotal`. The `covered`/`total` fields keep returning the **full** tracklist.

### Step 2 — `fill_gap` in `computeNextAction`

New input `canFillGap: boolean` (a candidate holds files the library lacks, already computed in
the panel as `missingFileIds.length > 0`; the list gets it from the candidates join).

| State | kind | headline | detail | label | tone |
|---|---|---|---|---|---|
| complete | `open_folder` | In library | `3 tracks` | Open folder | `ok` |
| short, a candidate holds the gap | `fill_gap` | In library | `1 of 3 tracks` | Download missing | `warn` |
| short, no source can help | `open_folder` | In library | `1 of 3 tracks` | Open folder | `warn` |

The label is deliberately short. The action column is a fixed `--col-act: 136px` and
`button.primary` sets `white-space: nowrap`, so a longer string is clipped at both ends rather than
wrapping. Measured in the built app: `Download 2 missing tracks` is 152px and clipped at 136px;
`Download missing` is 129px and fits; the previously longest label, `Try another source`, is 134px,
i.e. 2px of headroom. The count already lives in the detail line, so the label does not repeat it.

Also fix the count itself: a complete album must read **`3 tracks`**, not `3 of 3 tracks`. Gate the
fraction on the gap, not on both numbers being known.

`ReleaseRow`: `fill_gap` emits a new `fillGap` event; `rowKindToAction` returns `null` for it (the
panel owns its own gating, so no release-level rule applies). `PRIMARY_ACTION_KINDS` gains
`fill_gap` so the button is the one obvious move.

`App.vue` wires `@fill-gap` to the same handler as `@resolve`/`@review`, which opens the release
page where the picker lives.

### Step 3 — Honest retry copy

`src/downloads/settle-release.ts:79` already gates on `enabled`. Add the wait, and omit the promise
when the attempts are spent:

```ts
const settings = loadAutoRetrySettings(deps.db);
const attemptsLeft = (row.auto_retry_count ?? 0) < settings.maxAttempts;
const next = settings.enabled && attemptsLeft
  ? `Trying again in about ${Math.round(autoRetryDelayMs(settings, row.auto_retry_count ?? 0) / 60_000)} minutes.`
  : "Retry to start them again.";
```

The delay **doubles** per attempt, so the number is the real next wait, not a flat setting.

### Step 4 — Completion log tells the truth

`src/downloads/settle-release.ts:107` logs `All 1 files done` for a 1-of-3 album — ungrammatical
and false, in the one place this delivery says should tell the story. Read coverage after
finalize and log `Filed 3 tracks into <path>`, or `Filed 1 of 3 tracks into <path> — 2 still
missing`.

### Step 5 — Findable again without a new lane

Respect the boundary: folder-download gaps still do **not** join "Still missing tracks". But the
user needs a way back. Shipped as a `?coverage=short` list filter plus a **Short albums** tab in the
Collection's status row, counted from `shortAlbumReleaseIds` — the same membership rule the list
uses, so the count and the list cannot disagree. A query and a tab, not a lane.

Two details that the build forced:

- The tab appears only when the count is greater than zero, so it is never a tab that leads nowhere.
- The status tabs use `flex: 1 1 auto` (`responsive.css:131`), so a fourth tab wrapping onto its own
  line stretched the full width and read as a stray button at phone size. It carries
  `.status-seg-extra` (`flex: 0 0 auto`) and keeps its natural width. Measured at 390px: 112px, no
  clipping, no page overflow.

## Testing

| File | Cases to add |
|---|---|
| `tests/next-action.test.ts` | complete reads `3 tracks` / `ok`; short + `canFillGap` → `fill_gap` + `"Download missing"`; short without → `open_folder` / `warn`; no denominator → `2 tracks` |
| `tests/album-coverage.test.ts` | full and wanted numbers both returned; cherry-picked 2 of 3 reads `{covered: 2, total: 3, wantedCovered: 2, wantedTotal: 2}` |
| `tests/incomplete-album-lane.test.ts` | wanted fields still drive lane membership (unchanged behavior, now explicit) |
| `tests/releases-list.test.ts` | 200-row page with tracklists stays inside the existing latency budget |
| `tests/releases-api.test.ts` | `?coverage=short` membership, the count on an unfiltered read, zero when complete, no tracklist is never short, unknown value ignored |
| `tests/web-query.test.ts` | `coverage=short` round-trips; an unknown coverage value is dropped and reported |
| `tests/downloads.test.ts` | retry copy names a delay when enabled, none when disabled or attempts spent |

Gates: `yarn typecheck`, `yarn test:critical`, `yarn test`.

## Out of scope

- Folder-download gaps joining the incomplete-album lane (boundary kept).
- A per-track folder action using `supersedes: "all"` — the folder button stays off once files are
  on disk; the picker handles that case.
- Any change to `partial_mix_at` semantics or acquisition ranking.

## Risks

| Risk | Mitigation |
|---|---|
| Two denominators read as an inconsistency to a future engineer | One function returns both, named for the question each answers; the lane test states it |
| `fill_gap` adds a fourth button family beside the picker | It navigates to the picker, it does not duplicate it |
| Coverage now full-tracklist on the row changes a green to amber for cherry-pickers | Intended (D1). A cherry-picked album that omitted tracks is genuinely short of the album |
| Retry copy naming a duration promises a wait the peer may beat | The sentence names the auto-retry clock, not the peer's queue; `movesOn` already owns the per-file countdown |
| A longer row label silently clips in the fixed 136px action column | Label measured against the column at desktop width; the same check applies to any future label (see the table in step 2) |
| The per-track "Get this track from <peer>" button can overflow on a long username | It is capped at the row width and ellipses; the full text is in `title` |
