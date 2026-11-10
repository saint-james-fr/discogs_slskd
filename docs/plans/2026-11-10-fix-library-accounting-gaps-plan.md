---
title: fix the gap between hunted, in library, and needs-you
type: fix
status: planned
date: 2026-11-10
related:
  - docs/plans/2026-11-10-fix-volume-offline-paths-gate-plan.md
---

# fix: "hunted" 1,695 vs "in library" 998 — where the 697 went

## Overview

The Stats page says **1,695 hunted** and **998 in library**. That leaves **697 releases** with no
visible destination: not in the library, not in any Needs-you lane, not queued. `downloadedPct`
(49.2%) and `huntedPct` (83.5%) are both true numbers that describe different denominators, and the
UI never says so.

This plan reconciles the accounting and gives the 559 stranded releases an explicit home.

**Not in scope:** a release marked `downloaded` whose files the user has since deleted. That is
allowed and is not a defect.

## The accounting, measured

`in_collection = 1`, 2,029 total:

| bucket | n |
|---|---|
| In library (`downloaded`) | 998 |
| Never hunted (`not_searched`) | 334 |
| **Needs-you lanes (all of them)** | **142** |
| **`no_good_match` — in no lane, no page** | **559** |
| `candidates_found` not shown in a lane | 16 |

998 + 334 + 142 + 559 − 16 (candidates double-counted in the 142) = **2,029**. Nothing is missing
from the database. Nothing is corrupt. The gap is **presentation**, not data loss.

### The actual defect

`downloaded 998 + no_good_match 559 = 1,557`, which is what "hunted" means
(`huntedCount = total − not_searched`). So:

```
998 in library  +  559 no_good_match  =  1,557   (hunted and settled)
                 +  138 failed/candidates with work left in a lane
```

**The 559 are hunted and settled.** They have their own status, their own number on the Stats page,
and **no page in the app ever lists them.** A user hunting 1,695 records sees 998 land, 142 needing
attention, and 555 records that simply cease to exist in the UI.

`inbox-lanes.ts` confirms it: `InboxLane` is a closed union of 7 lanes. `no_good_match` matches
**none** of the clauses. It is unreachable from Needs you, Hunt, or Library.

## Plan

### Phase 1 — Say what "hunted" means (no behaviour change)

1. **`buildStatisticsSnapshot`** (`src/statistics/build-statistics-snapshot.ts`): add an
   `accounting` block so the UI can render the identity instead of leaving subtraction to the user:
   ```
   accounting: {
     inLibrary: number;        // 998
     notHunted: number;        // 334
     needsYou: number;         // 142
     searchedNoMatch: number;  // 559
     total: number;            // 2029
   }
   ```
2. **Stats page**: replace the bare "1,695 hunted / 998 in library" with the identity, plus one line
   naming the 559: "559 searched, no source above your floor — not in the library and not in Needs
   you."
3. **`tests/statistics-accounting.test.ts`**: assert the four buckets sum to `total` for a seeded DB,
   and that the identity holds when each bucket is empty. This test is the regression guard: if a
   future status is added and lands in no bucket, it fails.

**Exit:** the numbers on screen add up, and the 559 are named rather than implied.

### Phase 2 — Give the 559 somewhere to go

1. **New lane `searched_no_match`** in `src/releases/inbox-lanes.ts`:
   ```ts
   case "searched_no_match":
     return [{ sql: "status = 'no_good_match'", params: [] }];
   ```
   Add to `INBOX_LANES`, `InboxCounts`, and `countForNeedsYouLane`. Make it **retryable**
   (add to `RetryableInboxLane`) so the whole lane can be re-hunted in one action — the existing
   `retryInboxLane` already handles `no_good_match` by searching again
   (`bulk-downloads.ts`: `row.status === no_good_match → runner.start([releaseId])`).
2. **Do not count it in the `needsYou` badge.** 559 is a backlog number, not an alarm. The rail shows
   it beside Hunt, the badge keeps meaning "needs a decision". Otherwise the badge goes from 142 to
   701 and stops being a signal.
3. **Sort it last** in the Needs-you nav so it never buries real work.
4. **`tests/inbox-lanes.test.ts`**: a `no_good_match` release appears in exactly this lane and in no
   other; a retry from the lane calls search, not download.

**Exit:** no release in the collection is unreachable from the UI.

### Phase 3 — Kill the false "gave up" signal

`inbox-lanes.ts` `download_gave_up` (96) counts releases that exhausted auto-retry. **51 of those
hold `completed` download rows** — the bytes arrived, the album is just partial. Presenting them as
"download gave up" is wrong and is the other half of the user's impression that things "went through".

1. **Route partials to the lane that already exists.** `509244` (4 Hero) proves a release can hold a
   filed track while reading `failed`. `syncIncompleteAlbumLane` (`src/releases/incomplete-album.ts`)
   already models "some tracks here, some missing" — call it on the settle **failure** path too, not
   only on success (`settle-release.ts` currently calls it after `setStatus(downloaded)` only).
2. **`download_gave_up` excludes releases with any `completed` row**, so those 51 move to
   *Incomplete album* where the UI already offers "mix" and "pick tracks".

**Exit:** "gave up" means "nothing arrived", and the 314 delivered files on those 51 releases are
visible as partial albums instead of hidden behind a failure label.

## Out of scope

- Re-downloading anything.
- Treating `downloaded` + missing files as a defect (explicitly allowed by the user).
- Changing match scoring or the quality floor.
- The slskd stale-bind-mount issue — separate, needs a container restart, not app code.

## Risks

| Risk | Mitigation |
|---|---|
| New lane pushes the Needs-you badge to 701 | lane is counted separately, excluded from `needsYou` |
| `download_gave_up` loses items users relied on to find failures | they move to *Incomplete album*, which already lists per-track state; nothing is hidden |
| Statistics test over-fits today's numbers | assert the identity, never literal counts (repo convention) |

## Verification

- `yarn test:critical` + `yarn typecheck` before commit.
- `yarn vitest run tests/statistics-accounting.test.ts tests/inbox-lanes.test.ts`.
- Live: `GET /api/statistics` accounting sums to 2,029; `GET /api/inbox/counts` shows
  `searched_no_match: 559` and `download_gave_up` drops from 96 to ~45.
