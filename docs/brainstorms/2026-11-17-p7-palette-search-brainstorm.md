---
date: 2026-11-17
topic: p7-palette-search
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
depends_on:
  - 2026-11-17-p5-tracks-first-class-brainstorm.md
  - 2026-11-17-p6-manual-search-brainstorm.md
status: decided
---

# P7 — Command palette searches your releases and tracks

## What we're building

The command palette (⌘K) becomes the quick way to find anything you have, not just a navigation menu. It searches releases across Collection, Wantlist and Other, plus track titles, alongside the existing navigation and actions. When nothing matches, it hands the text to manual search.

## Today

`web/src/components/CommandPalette.vue` covers navigation and actions only. Finding a release means going to Library and using the list's text filter.

## Key decisions

| Topic | Decision |
|-------|----------|
| What it searches | **Releases** in Collection, Wantlist and Other (artist, title, label, catalog number), **track titles** (P5), and the existing **navigation/actions**. |
| Result layout | Grouped by type: Releases, Tracks, Go to, Actions. |
| Picking a release | Opens its release page. |
| Picking a track | Opens its release page with that track highlighted. |
| No local match | Offers **"Search Soulseek for '…'"**, which opens manual search (P6) with the text filled in. |
| Manual search page | **Soulseek only.** It does not list local matches; the palette is where you check what you already have. |

## User stories

- I press ⌘K, type "domu", and see matching releases (with their scope: Collection, Wantlist, Other) and matching tracks.
- I type a catalog number and land on the release.
- I type a track title and land on its release page with the track highlighted.
- When nothing I have matches, the palette offers to search Soulseek for the same text.
- Navigation and actions (go to Hunt, open Settings, etc.) still work in the same palette.

## Open questions (planning)

- Matching: prefix vs fuzzy, accent folding (reuse `normalizeForMatch`), ranking between release and track hits.
- Result limit per group, and whether each release hit shows status (in library, hunting, missing tracks).
- Search index: SQLite FTS5 table over releases and tracks vs plain `LIKE` queries; FTS5 is likely needed for track titles across a ~2,000-release collection.