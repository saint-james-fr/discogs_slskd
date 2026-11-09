---
date: 2026-11-09
topic: needs-you-inbox
---

# Needs you, and what the app is still handling

## What We're Building

Two different lists, so a failure only asks for a person when a retry cannot fix it.

**Needs you** is the inbox. The sidebar badge counts only these, in this order:

1. The library folder could not be written. Another retry cannot fix the path, so it shows up at once.
2. Copies that disagree (Needs resolution). Compare them before taking one.
3. Copies under the quality floor (Low quality). Take one anyway, or leave it.
4. A search that errored. Fix the terms and hunt again.
5. A download that has used its five auto-retry attempts.

**Handling** is its own sidebar item, after Needs you. It lists download failures the timer is still going to retry: which attempt this is, and when the next try is. The count is a plain number, not the alert badge. A row leaves Handling when the five attempts are spent, and then it appears in Needs you. Retry now uses the existing manual retry, which starts that budget over.

A clean copy above the floor stays in Hunt, where Download best can take it. A finished search that found nothing stays a Library filter. The search queue and live transfers stay in Hunt.

Appearance keeps following the system. There is no theme control.

### Needs you page redesign

Today `FailedView` is a one-off: it only loads `failed` releases, hand-rolls its own row layout, dumps raw `status_message` in a tinted box, and stacks several buttons per row. It does not use `ReleaseRow`, virtual scrolling, or the `next` column the server already computes. It ignores the copy decisions entirely, even though the sidebar badge counts them. Bulk actions still say "Retry selected", which fits a failed list, not an inbox.

The redesigned page should feel like **Hunt → Search queue** (`WaitingView`), not a separate app:

- **Same chrome:** `filter-panel` tabs with icon + tone + count, `ListActionBar` with one contextual hint and safe bulk actions, `ReleaseRow` for every record (cover, artist/title, state column from `next`, one primary action).
- **Queues as tabs**, one visible list at a time (per `04-needs-you.html`), aligned to the four inbox types above — not download vs search only:
  - **Can't file** (library mover failed) — when non-empty, also a top **callout** that explains the incident and offers fix-the-folder / show releases (draft `04-needs-you.html`).
  - **Copies disagree** — row click opens resolution; primary action Compare.
  - **Under your floor** — bulk **Hunt again** where safe; row actions Take anyway / review.
  - **Search errored** — inline terms editor on the row (as today), primary **Fix the terms**.
  - **Download gave up** — reason **sub-groups** inside this tab (`fetch failed`, peer offline, slskd unreachable, etc.) so one engine outage is one incident with one group action, not 106 identical Retry rows (draft plan §5.3).
- **Virtual list** when a tab is long, same as WaitingView.
- **Empty state** per tab: what cleared means, not "No failed releases."
- **Handling** (sidebar item): same row shell, read-first — attempt *n* of 5, next retry in *…*, optional **Retry now** (resets budget). No checkboxes unless we add "retry all visible."

`FailedView` is replaced; routing stays `/needs-you` with legacy `/failed` redirect unchanged.

## Why This Approach

The badge today counts every failure plus every release that already has copies, while the page is only the Failed list. The decisions that need a person (copies that disagree, copies under the floor) sit in Hunt next to searches the app is still running.

Putting the timer's work on the same page, under the decisions, keeps one destination but mixes "decide this" with "the app has this". A third Hunt stage does the same mix in the other direction. A separate Handling item is the split that stays obvious: Needs you rings when there is a decision, Handling is there to see the app has not dropped the rest.

## Key Decisions

- **Auto-retry is on by default.** Peer timeouts, rejections, and offline peers stay in Handling until five attempts, with the wait doubling as it does today. A search that errored is never auto-retried.
- **A library folder the app could not write skips the timer** and goes straight to Needs you.
- **Needs you order** is the cost of leaving it: a blocked library, then the two copy decisions, then a broken search, then a download the timer gave up on.
- **Handling does not count toward the Needs you badge.**
- **No copy found** is not an inbox. **A clean copy above the floor** is not an inbox.
- **Needs you UI reuses Hunt list patterns** (`ReleaseRow`, tabs, `ListActionBar`, virtual window) instead of the bespoke `FailedView` layout.
- **Stopped downloads group by reason**, not only by `failureKind` download vs search.

## Open Questions

None.

## Resolved Questions

- Needs you needs a **full page redesign** — same components and row grammar as Hunt, matching the narrowed inbox scope in `docs/research/drafts/04-needs-you.html` (without the "A copy is ready" / "No copy found" queues we deliberately excluded from the badge).
- **Stopped downloads group by a server-set reason code** on the release when it fails, so incident bulk actions and the UI stay stable when copy changes.

## Next Steps

→ `/workflows:plan` for implementation details
