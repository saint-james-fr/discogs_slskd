---
title: "feat: Needs you inbox and Handling page"
type: feat
status: active
date: 2026-11-09
---

# feat: Needs you inbox and Handling page

## Overview

Needs you becomes the list of decisions only. Downloads the timer is still going to retry move to a new Handling page. Both pages use Hunt's layout: group tabs and `ReleaseRow`. The custom Failed list goes away.

Source: `docs/brainstorms/2026-11-09-needs-you-inbox-brainstorm.md`.

## Problem Statement / Motivation

The sidebar badge counts every failure plus every release that already has copies. The page behind it is only `FailedView`: a one-off row, a tinted reason, and two or three buttons. Copies that disagree and copies under the quality floor, the decisions that need a person, sit in Hunt next to searches the app is still running.

Auto-retry is off unless a setting was saved, and it retries a library folder it could not write the same way it retries a peer that timed out. A failure the app can still fix looks the same as one that needs a person.

## Proposed Solution

One classifier, two pages, and a timer that skips the one failure it cannot fix.

**Needs you**, in this order, badge counts only these. The page opens on the first tab that has rows. Empty tabs are hidden.

1. **Library folder.** The files are downloaded and the move into the library threw. Shown at once. Hint: the files are downloaded, the folder could not take them. The row's button opens the library folder when one is known.
2. **Needs resolution.** `candidates_found` and contested, and not under the floor. Same compare action Hunt uses now.
3. **Low quality.** `candidates_found` and under the floor. Below the floor wins when a row is also contested. Take anyway on the row, and Search again for the tab, as Hunt does today.
4. **Search error.** `failureKind === "search"`. The row opens the terms. `fix_terms` is a primary button.
5. **Failed downloads.** A download error with failed files that Handling is not retrying: the five attempts are spent, or auto-retry is off. Hint covers both: a download that is not being retried. Retry starts it again. Bulk retry stays on this tab only.

**Handling** is a sidebar item after Needs you, path `/handling`, shortcut ⌘4. Manual search moves to ⌘5, in the rail, the command palette, and the key handler in `web/src/App.vue`. The count is a plain number. Each row is a download error with failed files, auto-retry on, and `auto_retry_count < 5`. The detail line says which attempt and when the next try is (`autoRetryDelayMs` from the later of `auto_retried_at` and `updated_at`). Retry now is the existing manual retry, which starts the budget over. When the attempts are spent, the row leaves this page and shows up under Failed downloads.

**Hunt** keeps the search queue and transfers. Its queue drops the Low quality and Needs resolution tabs. The queue count is queued + searching + clean copies above the floor. A clean copy stays here for Download best. A finished search that found nothing stays a Library filter.

**Auto-retry default** becomes on when `auto_retry_enabled` is unset. A saved off stays off. The timer's query gains "has a failed file", so a library-move release is never an attempt.

## Technical Considerations

- **One classifier, no second rule.** `src/releases/attention.ts` owns the buckets. Low quality and Needs resolution call `belowFloorOnly` and `contestedOnly`. An earlier SQL copy of the contested rule missed releases the real rule flags (`src/releases/list-releases.ts`). Failed buckets are SQL next to `IS_DOWNLOAD_ERROR_SQL`: a library move is a download error with no `downloads.state = 'failed'` row. The move message in `settleRelease` stays as copy. Membership does not parse it.
- **Same field on the row and the badge.** `listReleases` sets `attention` on each `ReleaseListItem`. The list response adds totals beside `counts`: `needsYou` and `handling`. The sidebar reads those, not `failed + candidates_found`, and not the length of the loaded page. Totals are global, like the status counts. Classifying `candidates_found` is the extra cost on each list response. That set is the small one. Do not add a cache first.
- **The page must not depend on page order.** A `candidates_found` page of 500 can be full of clean copies and hide a contested row. `GET` the attention rows by id (`release_id IN (...)`), with the same 500 cap Hunt uses, and the existing "Showing N of total" line when the cap bites.
- **`web` imports types only.** The classifier stays in `src`. The view groups on `attention`.
- **Replace `FailedView.vue`.** One view, tabs plus `ReleaseRow`, used for both pages. Do not extract a framework over `WaitingView`. Selection and the bulk action belong to the active tab: Search again on Low quality, Retry on Failed downloads, nothing on the others.
- **Live updates.** Both pages reload on the existing `refreshToken`. No polling. No new write, so no new `emitChange`. Excluding library moves from the timer is a narrower `SELECT` in `autoRetryFailedReleases`.
- **`computeNextAction`.** A library move is handled before the generic failed branch: the error is the detail, and the button opens the folder when `libraryPath` is set. Handling rows keep `try_peer`.
- **Routes.** Add `"handling"` to `AppView` in `web/src/route.ts`. `/failed` still lands on Needs you. `tests/web-route.test.ts` lists every view. `tests/web-pages-served.test.ts` lists `/needs-you`.

## Acceptance Criteria

- [ ] Needs you shows only the five buckets above, in that order, opening on the first one that has rows.
- [ ] The Needs you badge equals that total and uses the alert treatment. It does not include clean copies or downloads the timer will still retry.
- [ ] Handling lists in-flight auto-retries with attempt and next try, and its count is not an alert.
- [ ] A library folder the app could not write is in Needs you on the first failure and is never auto-retried.
- [ ] With auto-retry on, a peer failure stays in Handling until 5 attempts, then moves to Failed downloads.
- [ ] With auto-retry off, Handling is empty and those peer failures are in Failed downloads.
- [ ] Unset `auto_retry_enabled` means on. A stored `0` stays off.
- [ ] Hunt's queue no longer has Low quality or Needs resolution. Its count matches what the queue shows.
- [ ] Both new pages use `ReleaseRow` and the group tabs. `FailedView.vue` is gone.
- [ ] A search error's button opens the terms. Compare, Take anyway, and Retry do what they do on Hunt today.
- [ ] `yarn typecheck` and `yarn test` pass, including a timer test that a move failure is skipped and a failed file is still retried.
- [ ] In the browser: Needs you tabs, a Handling row's attempt line, Hunt without those two tabs, and a badge that matches the decision rows.

## Success Metrics

- A download the timer will still retry never increments the Needs you badge.
- Low quality and Needs resolution are reachable from Needs you and absent from Hunt.
- The Failed page's custom row is gone. Both pages match Hunt.

## Dependencies & Risks

- No new dependency. No schema change. `auto_retry_count` is already on `releases`.
- Changing the unset default turns auto-retry on for installs that never saved the setting. That is the decision. Do not rewrite a saved `0`.
- Recomputing contested and below-floor for every list response is the cost to watch. It has to use the existing functions. A second SQL rule is the bug to avoid.
- A below-floor row that is also contested belongs only to Low quality.

## References & Research

- Brainstorm: `docs/brainstorms/2026-11-09-needs-you-inbox-brainstorm.md`
- Timer and cap: `src/downloads/auto-retry.ts`, `src/settings/auto-retry-settings.ts` (`MAX_AUTO_RETRY_ATTEMPTS` is 5, default enabled is currently false)
- Failure split: `src/releases/failure-kind.ts`. Move failure is the `catch` in `src/downloads/settle-release.ts`.
- Floor and contested, and the warning against a SQL twin: `belowFloorOnly` and `contestedOnly` in `src/releases/list-releases.ts`
- Row actions: `computeNextAction` in `src/releases/next-action.ts`, `web/src/components/ReleaseRow.vue`
- Hunt tabs to move: `web/src/components/WaitingView.vue`
- Page to remove: `web/src/components/FailedView.vue`
- Badge and shortcuts: `web/src/App.vue` (`needsYouCount`, the ⌘1–⌘4 handler)
- No `docs/solutions/` entries apply. External research skipped: the behavior is local.
