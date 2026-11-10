---
title: "feat: Acquisition resolution stack"
type: feat
status: active
date: 2026-11-10
---

# feat: Acquisition resolution stack (single delivery)

Ship **once:** acquire ranking, modal recommendation, partial mix, **Still missing tracks** lane, and bulk `contested` rename. No phased releases — partial mix without acquire rank leaves the modal lying about “best.”

**Sources:** [`docs/brainstorms/2026-11-10-partial-album-resolution-brainstorm.md`](../brainstorms/2026-11-10-partial-album-resolution-brainstorm.md), third-eye review (2026-11-10).

---

## Goals

| # | Goal |
|---|------|
| G1 | **Acquisition truth** — Rank-1 for bulk, modal, contested top, recommendation: **≥ floor → track coverage → tier** (not tier-first fragments). |
| G2 | **One obvious action** — Resolution **`recommendation`** + primary CTA. |
| G3 | **Honest partial progress** — Partial mix + **`incomplete_album`** until library matches tracklist or dismiss (mix-only trigger). |
| G4 | **Inbox discipline** — One classifier per lane; `needsYou` = sum of lanes; no second contested SQL rule. |
| G5 | **Preserve contracts** — Escalation after exhaust; folder download ≠ incomplete lane; no auto below floor for gaps. |

---

## Findings → plan mapping (review)

| Finding | Response in this delivery |
|---------|---------------------------|
| 1× WAV beats 10× FLAC on tier rank | `acquire-rank.ts` + wire `rankedCandidateRows` |
| Modal blocked on `mix.missing`; server allows partial `queueMix` | Modal + `partial: true` + confirm |
| `settleRelease` → `downloaded` without library vs tracklist | `albumTrackCoverage` + lane sync on finalize |
| Bulk `incomplete` = contested | Rename to `contested` |
| Matcher fixes (Jerusalem) already shipped | Acquire tests use realistic filenames |
| `isContested` cross-tier file rule unchanged | Expect fewer rows after acquire rank-1 = full FLAC |
| Short folder download intentional | **No** `partial_mix_at` / lane from folder queue |
| Failed + contested → Compare | Keep; add incomplete-lane next-action |

**Deferred (North star):** `acquisition` API field; viability-only `isContested`; Library 7/8 without inbox.

### Already shipped (do not re-implement)

- Tracklist matching (`titleKeysOf`, jaz/jazz) — `src/discogs/tracklist.ts`
- `pickResolutionColumns` — diverse modal columns
- Modal: `isHighlightedColumn`, unmatched `+` files, coverage-aware `shortfall`
- Commit context: resolution modal track-matching work on current branch

---

## Target workflow (unchanged)

```mermaid
flowchart TD
  H[Hunt completes]
  H --> R{Acquire rank-1 ≥ floor and full coverage?}
  R -->|yes, uncontested| Ready[Hunt ready / bulk]
  R -->|no| SD[Compare + recommendation]
  SD --> A[Recommended / folder / partial mix]
  A -->|partial| SM[Still missing tracks]
  SM --> Done[Full library or dismiss]
```

---

## Single delivery — implementation checklist

Work in this order; **do not merge partial** without acquire + recommendation.

### A. Acquire ranking

| Item | Location |
|------|----------|
| Coverage per candidate (`coverTracklist` on candidate files) | `src/search/acquire-rank.ts` |
| Comparator: below floor last → coverage desc → `compareRankable` | same |
| Wire sort when tracklist stored | `src/search/ranked-candidates.ts` |
| `isContested` / `getResolution` use same ranked rows | `src/search/resolution.ts`, `release-detail.ts` |
| Bulk queues acquire rank-1 | `src/downloads/bulk-downloads.ts` |

**Policy without tracklist:** legacy `compareRankable` only.

### B. Recommendation (server)

| Item | Location |
|------|----------|
| `ResolutionRecommendation` + `recommendationOf(...)` | `src/search/resolution.ts` |
| Expose on `GET …/resolution` | `src/app.ts` |
| Types | `web/src/api.ts` |

Rules: `mixFromOneFolder` → **folder** not `full_mix`; never recommend below-floor acquire #1 without explicit “below floor” copy.

### B2. Resolution modal UI (align with plan + fix current UX gaps)

**Current modal problems** (review vs `ResolutionModal.vue`):

| Issue | Today | Target in this delivery |
|-------|--------|-------------------------|
| Headline blurb | Always “These sources disagree…” | **Dynamic** from `resolution.isContested` + `recommendation.kind`: trade-off vs gap-on-network vs uncontested compare |
| Action hierarchy | Up to **four** full-width `primary` buttons (mix + 3 columns) | **One hero CTA** from `recommendation`; column buttons **secondary** (`quiet` / outline) |
| Mix with gaps | Picks listed; warning + **disabled** mix button | **Enabled** “Download N tracks (partial)” → confirm → `partial: true`; list **`mix.missing`** rows (✗ position + title) under picks |
| Rank chrome | `#1` + `column.top` tied to old tier rank | After acquire rank: **`Recommended`** pill on column matching `recommendation.candidateId`; drop misleading `#1` when not recommended |
| `column.incomplete` | File-count `isIncomplete` (warn border on 10-file folder) | Prefer **coverage shortfall** for warning border when tracklist exists |
| Mix vs columns order | Mix block always above 3 columns | **Hero first** (recommendation + primary); then “Other sources” columns (unchanged 3-col grid) |
| Contest context | None in modal | One line under title: e.g. server `contestDetail` or reuse list `candidateNote` prop optional |
| Extras list | `+` files, no legend | Single muted line: “Extra files in folder (not on Discogs tracklist)” |
| Eligibility | All actions use `download_best` | Add **`download_mix`** / **`download_partial_mix`** in `release-action-eligibility.ts` if pending rules differ |
| Mobile | 3 stacked primaries | Hero CTA sticky at top of sheet; one primary only |

**Layout (desktop):**

```
[ Title + dynamic subtitle                    ] [See every source] [×]
[ Hero: recommendation.summary                ]
[ Primary: Download … (per kind)              ]
[ Optional: missing tracks list for partial   ]
[ ── Other sources (3 columns) ──            ]
[   col: secondary "Download this folder"     ]
```

**Partial mix confirm (native `<dialog>` or in-modal step):**

- Bullet **missing** positions from `mix.missing`.
- Copy: “Stays in **Still missing tracks** until you fill or dismiss.”
- Cancel / Confirm queue.

**Hide / demote:**

- Hide full mix button when `recommendation.kind === 'folder'` and mix equals that folder (`mixFromOneFolder`).
- Do not show disabled primary mix when partial is available — replace, don’t stack.

**Tests:** Light component test optional; **browser pass required** before sign-off (see below).

**Browser polish (required, not optional):**

- After B2 is wired, **open the modal in the real app** (`yarn dev`, Needs you → Compare) for at least: (1) true contested trade-off, (2) partial mix / `mix.missing`, (3) Jerusalem-class acquire winner (full folder vs fragment), (4) narrow viewport (~520px sheet).
- **Refine in browser** until hierarchy looks right: one clear primary, subtitles match the case, no visual competition between hero and columns, partial confirm readable, missing rows scannable.
- Use devtools or screenshots to compare before/after; tweak spacing, copy, button variants, and `Recommended` placement until it **looks finished** — do not treat “API returns recommendation” as done without this pass.
- Loop: implement → `browser_take_screenshot` / manual check → adjust CSS and copy → re-check. Stop when the modal would make sense to a user who never read the plan.

### C. Partial mix + incomplete album lane

| Item | Location |
|------|----------|
| `partial_mix_at`, `incomplete_album_dismissed_at` | `src/db/schema.ts` |
| `albumTrackCoverage`, `syncIncompleteAlbumLane` | `src/library/album-coverage.ts` |
| `POST …/mix` `{ picks, partial? }`; dismiss route | `src/app.ts`, `queue-downloads.ts` |
| Lane classifier `incompleteAlbumReleaseIds` | `src/releases/incomplete-album.ts` (or `list-releases.ts`) |
| `incomplete_album` in `InboxLane`, counts, list, `needsYou` sum | `inbox-lanes.ts`, `list-releases.ts` |
| Next-action branch | `src/releases/next-action.ts` |
| Needs you tab + route | `needs-you-lanes.ts`, `web/src/route.ts` |
| Partial mix UI + confirm | `ResolutionModal.vue` — see **B2** |
| Settle hook after finalize | `settle-release.ts` |

**Lane rule:** `downloaded` + `partial_mix_at` + not dismissed + tracklist + library coverage &lt; total.

### D. Hygiene

| Item | Location |
|------|----------|
| `BulkQueueResult.contested` (was `incomplete`) | `bulk-downloads.ts`, **`src/bulk/bulk-work-runner.ts`**, Hunt UI, tests |
| One line in AGENTS.md | acquire rank vs tier |

---

## Test plan (part of same delivery)

**Gates:** `yarn test:critical`, `yarn typecheck` before commit; `yarn test` before handoff.

### Invariants (automated)

1. Acquire rank-1 matches across bulk, `getResolution().candidates[0]`, and `recommendation.candidateId` (when folder kind).
2. `isContested` uses acquire rank-1 as top — no duplicate SQL rule.
3. `partial_mix_at` only from partial mix POST.
4. `incomplete_album` never for folder-only download or `candidates_found` alone.
5. Below floor never default recommendation / bulk best.
6. `emitChange` on flag/dismiss/lane-related release updates.

### New / updated files

| File | Cases |
|------|--------|
| **`tests/acquire-rank.test.ts`** | Jerusalem-shaped 1× WAV vs 10× FLAC → FLAC #1; no tracklist = legacy order; below floor after above-floor fuller; true contested fixture retained (6/8 FLAC vs 8/8 MP3) |
| **`tests/resolution.test.ts`** | `recommendation` kinds; column order vs acquire; existing `pickResolutionColumns` / `coverTracklist` regressions |
| **`tests/bulk-downloads.test.ts`** | Queues acquire rank-1 id; `contested` array renamed |
| **`tests/album-coverage.test.ts`** | Library partial/full; null tracklist |
| **`tests/incomplete-album-lane.test.ts`** (or section in downloads/list) | partial mix flag; settle → lane; dismiss; folder negative; fill → leave lane |
| **`tests/inbox-counts.test.ts`** | `needsYou` includes `incomplete_album` |
| **`tests/next-action.test.ts`** | Incomplete lane actions |
| **`tests/web-route.test.ts`** | `/needs-you/incomplete_album` |

### Fixtures

- In-test DB seeds (pattern `tests/resolution.test.ts`).
- **8-track** titles/filenames like Jerusalem for acquire + recommendation.
- Keep one **true contested** seed so contested lane tests do not empty after P0.

### Manual smoke (session end)

- Contested row → recommendation matches sensible folder; bulk would queue same id.
- Modal: **one** primary button; column downloads are secondary; subtitle matches situation.
- Partial mix confirm → **Still missing tracks** → dismiss.
- Jerusalem-class: acquire #1 = full FLAC; contested may clear (not required if true trade-off remains).

### Browser visual sign-off (B2 gate)

- [ ] Modal reviewed on desktop and mobile widths; **refined until layout/copy look intentional**, not merely functional.
- [ ] No regressions: track grid, extras legend, mix missing rows, hero vs columns order.
- [ ] Sign-off only after this pass — same bar as shipping UI elsewhere in the app.

---

## Acceptance criteria (single sign-off)

- [ ] G1–G5 met (see goals table).
- [ ] Modal **B2** checklist: hero CTA, dynamic subtitle, partial mix enabled + confirm, no quadruple primary; **browser polish complete** per B2 gate above.
- [ ] All test invariants covered; new files in test plan exist and pass.
- [ ] `needsYou` badge = sum of lanes including `incomplete_album`.
- [ ] North star items explicitly **not** in diff.

---

## Plan review vs goals (self-check)

| Goal | If we skip part of delivery |
|------|-----------------------------|
| G1 | Modal/bulk still disagree; Jerusalem stays weird |
| G2 | Users still parse three columns |
| G3 | 7/8 albums vanish from Needs you |
| G4 | Badge / lane drift |
| G5 | Broken if escalation tied to `partial_mix_at` |

**Single phase rationale:** Recommendation without acquire rank mislabels the primary CTA. Partial lane without recommendation hides the partial mix entry. One PR = one coherent experience at session end.

---

## North star (after this delivery)

- `acquisition` field on list/detail; viability-filtered `isContested`; Library 7/8 badge without inbox.

---

## References

`src/search/match.ts`, `resolution.ts`, `bulk-downloads.ts`, `mix-plan.ts`, `ResolutionModal.vue`, `inbox-lanes.ts`, `list-releases.ts`, `settle-release.ts`, `post-retry-escalation.ts`, `coverTracklist` in `tracklist.ts`, `docs/plans/2026-11-09-feat-needs-you-and-handling-plan.md`.
