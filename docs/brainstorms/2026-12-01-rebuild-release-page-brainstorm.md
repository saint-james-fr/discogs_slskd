---
date: 2026-12-01
topic: rebuild-release-page
---

# Rebuild release page — hero, metrics, and sources

## What We're Building

A tighter release detail screen in `rebuild/web` where **coverage**, **sources**, and **hunt on/off** sit in one metrics row—without footer clutter, a second Sources card, or hunt verbs copied in three places.

1. **No footer** — Remove / Discogs not in a foot row. Delete in **… More** only.
2. **Title links** — beside the title: **Discogs** (disc icon), **library folder** (folder icon when something is filed; needs `libraryFolder` on view + `open_path`).
3. **Metrics A + B** — five tiles: **Library** (or context-aware first tile), **Sources** (accent, opens pane), Best quality, Last search, **Hunt**.
4. **Hunt tile — simple** — fifth tile is one toggle, labeled **Hunt** when off and **Hunting** when on (words match the pill). Icons can stay play/pause shapes; copy is **not** Play/Pause. Whole tile is the button.
5. **Hero** — primary is an **outcome** only: `Download n`, `Take anyway`, `Cancel downloads`, `Unskip & hunt`. **Never Hunt** on the hero; the metrics tile owns hunt on/off. No release-level hunt missing now.
6. **Tracklist** — per-row **Sources** and **Search now** when a track needs a nudge; engine handles the rest while hunting.

**Where “what is it doing?” lives:** status **pill**, optional **status line** under hero (`search` activity), tracklist—not the hunt tile.

## First metric: library vs source coverage

Today `coverageSummary` counts **wanted tracks that have a Soulseek source**, not **filed on disk**. That is useful while acquiring; for a **completed** release it can read as **0/N** or a thin fraction even though the album is done—same tile, wrong story.

**Principle:** the first tile answers **“how much of this release do I already have?”** Source coverage is a **hunt-time** detail, not a duplicate headline.

| Release shape | First tile (label + value) | Meter |
|---------------|----------------------------|--------|
| Still acquiring (`filed < wanted`) | **In library** · `filed of wanted` | % filed |
| All wanted filed | **In library** · `N of N` (or “Complete”) | full |
| Optional sub-line when missing > 0 | e.g. `3 of 5 missing have sources` — small, not the big number | — |

Do **not** show source `covered/total` as the hero figure when **all wanted tracks are filed**; Sources count + tracklist carry peer detail.

**Rejected:** one fixed “Coverage” number that flips meaning without label change (what mocks showed as `2 of 19` = sources, not library).

**Open (pick in plan):** rename tile **Library** always vs keep **Coverage** only while `filed < wanted` then switch to **In library**.

## Why This Approach

| Piece | Choice |
|-------|--------|
| Layout | **A** — five equal tiles |
| Sources | **B** — accent tile, open pane, no bottom card |
| Hunt | **Simple toggle** — rejected split Play/Now/Pause, status paragraphs, and conditional Search again (too busy for you) |

Complex hunt mockups (`v-f`, `v-g`) are **exploration only**, not the product direction.

## Key Decisions

- Footer gone; remove in More only.
- Title: disc + folder icons.
- Sources metric opens pane; remove `ReleaseSourcesPanel`.
- Hunt metric: labels **Hunting** / **Hunt**; actions `stopHunt` / `huntRelease`.
- First metric: **filed/wanted** primary; source coverage as sub-line only while tracks still missing.
- Remove hero `quick`, release `huntMissing` primary, and bulk `huntMissing` from metrics.
- Drop the amber **“N tracks have no source”** banner: same story as the In library sub-line + Sources tile + tracklist **Search now** / hunt tile; no release-level **Hunt B1** or duplicate **Skip**.
- `release-action.ts` + `release-menu.ts`: documented state matrix; primary never `hunt`.

## Hero primary vs metrics tile vs … More

| Rollup-ish situation | Status examples | Hero primary | Hunt tile | … More |
|----------------------|-----------------|--------------|-----------|--------|
| Skipped | `nothing_wanted` | **Unskip & hunt** | hidden | Check†, Remove |
| Complete / nothing missing | `complete` | none | **Hunt** (re-search) | Skip, Check†, Remove |
| Never hunted, gaps | `not_hunted` | none | **Hunt** | Skip, Anyway‡, Remove |
| Hunting, no picks yet | `hunting` | none | **Hunting** | Skip, Anyway‡, Remove |
| Sources ready | `candidates_found` | **Download n** | Hunt/Hunting | Skip, Cancel§, Anyway‡, … |
| Below floor only | (plan leftOut) | **Take anyway** | Hunt/Hunting | Skip, Cancel§, … |
| Transferring, nothing to queue | `transferring` | **Cancel** | Hunting | Skip, Remove |
| No wanted tracks | `not_hunted` (wanted=0) | none | hidden | Skip, Remove |
| `other` scope | any | (as above) | (as above) | + Repick / Enrich |

† Check files when any track is filed. ‡ Take anyway when below-floor leftouts exist and primary is not Take anyway. § Cancel when transfers run and primary is not Cancel. Picks beat cancel: download stays primary while transfers run.

## Resolved Questions

- Layout: **A + B** + **simple hunt tile**.
- No release-level “hunt missing now” on hero or metrics.
- Title links: Discogs + library folder when applicable.

## HTML mockups

**Chosen direction:** `docs/research/drafts/release-rebuild/v-h-simple.html`

Earlier: `v-e-chosen-abd.html` (layout), `index.html` (gallery).

## Open Questions

- First tile name: **Library** always, or **Coverage** only until complete?
- Complete release: ~~hide Hunt vs re-search~~ → **resolved:** tile says **Hunt for better** on complete releases; see [`docs/plans/2026-12-01-feat-hunt-for-better-plan.md`](../plans/2026-12-01-feat-hunt-for-better-plan.md).
- **`libraryFolder` on `ReleaseView`** + folder icon behavior.
- **Skipped release**: resolved — primary **Unskip & hunt**, hunt tile hidden.
- **Narrow layout**: 2×2 + hunt tile wrapping.
- **History** single-column when Sources card removed.

## Implementation

Lande in `rebuild/web` (2026-12-01): `ReleaseMetrics`, `ReleaseHero`, `ReleasePage`, `library-metrics.ts`, `libraryFolder` on `ReleaseView`, `play`/`pause` icons, `revealInFileManager`.