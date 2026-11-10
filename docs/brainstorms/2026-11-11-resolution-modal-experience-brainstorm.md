---
topic: resolution-modal-experience
status: draft
date: 2026-11-11
---

# Resolution modal — “acquisition cockpit” (brainstorm)

## What we’re building

Replace the cluttered **hero + Best of each + three columns** layout with a **tracklist-first acquisition cockpit** where the user sets **intent** first, then the app proposes one clear action (folder or mix) from existing ranking rules (`acquire-rank`, `planMix`, `recommendationOf`).

Today (`ResolutionModal.vue`): server sends a fixed `Resolution` + `mix.picks`; UI is mostly read-only except confirm partial / download folder. Partial cases (e.g. Ludo — 11/12 tracks) repeat the same information in three places.

## Why this approach

- **User goal varies**: sometimes full album, sometimes “I only want these tracks” — the UI should ask that explicitly instead of guessing via `partial_mix` copy alone.
- **Trust the algo for files**: user chooses **which tracks**; the app already scores **which file** per track (`compareTrackOptions`). No need to expose three folder columns as the primary override surface in v1.
- **Hierarchy**: one screen height should answer (1) what am I trying to get? (2) what will you download? (3) optional detail.

## Key decisions (from session)

| Decision | Choice |
|----------|--------|
| Primary framing | **Two presets (tabs):** `Complete album` \| `Cherry-pick` |
| Cherry-pick default | **Nothing selected**; user **checks only** the tracks they want |
| File choice | **Algorithm only** for v1 — re-run `planMix` (or equivalent) on **selected tracks only**; no per-track file picker in first version |
| Intent effect | Switching tab **recomputes** hero CTA, mix plan, and partial / incomplete-album semantics for **selected tracks only** |
| Legacy columns | **Demote** to “Inspect sources” (collapsed or secondary panel), not equal weight with the tracklist |

## UX sketch (WHAT, not implementation)

### Complete album tab

1. **Subtitle** — one line for contested / partial / clean (already dynamic; keep short).
2. **Outcome card** — single block: summary + one primary (folder | full mix | partial mix) from `recommendation` **scoped to full tracklist**.
3. **Track checklist (read-only)** — compact list: ✓/✗ coverage for **proposed** acquisition (folder or mix), not three competing grids.
4. **Inspect sources** — collapsed: today’s 3 columns or “See every source” only.

### Cherry-pick tab

1. **Track checklist (interactive)** — Discogs positions; checkboxes start **empty** (explicit opt-in).
2. **Live outcome card** — updates as selection changes: disabled or “Pick at least one track” until ≥1 checked; then “Download N tracks · best copy each · …”.
3. **Primary CTA** — queue mix for **checked tracks only**; disabled when selection is empty; `partial: true` when checked set ≠ full tracklist or network gaps remain.
4. **Still missing tracks** lane — scoped to **what the user wanted** (checked positions) vs what landed in library, not nagging about tracks they never selected.

### De-emphasize

- Long “Best of each” duplicate of the tracklist when outcome card already shows picks.
- **Recommended folder** badge on a **partial** folder when hero is a **mix** (already partially fixed server-side; UI should never double-signal).

## Approaches considered

### Approach A: Tabbed cockpit (recommended)

Complete album | Cherry-pick at top; tracklist is the spine; sources in a drawer.

**Pros:** Matches user decisions; minimal new backend (filter tracklist → `planMix`); clear hierarchy.  
**Cons:** Need client-side or API to re-plan mix when selection changes.  
**Best when:** Default product direction for this brainstorm.

### Approach B: Smart default + expand

Single view; “Edit tracks” expands checklist.

**Pros:** Less chrome.  
**Cons:** Hides the “full vs partial” intent the user asked for.  
**Best when:** Mobile-only simplification later.

### Approach C: Keep columns, add checkboxes

Checkboxes in columns only.

**Pros:** Smallest diff.  
**Cons:** Keeps clutter; cherry-pick across columns is painful.  
**Best when:** Rejected — legacy layout fights the goal.

**Recommendation:** **Approach A** for delivery; B as a responsive collapse of the same model.

## Backend/API (high level for plan — not specified here)

- v1 may **recompute mix in the browser** from `Resolution` payload if each track’s `options` are available, or add `POST /resolution/plan` with `{ releaseId, trackPositions: string[] }`.
- `recommendationOf` should accept **selected track count / missing set** so hero is never “partial mix (11)” without showing **which** track is out of scope in cherry-pick.
- Cherry-pick queue: same `queueMix` with subset of picks; `partial: true` when user left tracks unchecked or network gap remains.

## Success criteria

- User can decide **full album vs some tracks** in &lt; 5 seconds.
- One obvious primary button; no duplicate “download mix” in hero and mix section.
- Ludo-like case: cherry-pick with 10 tracks checked (skip A1) → hero says “10 tracks”; no pressure to add A1 unless user switches to Complete album tab.
- Compare remains usable at ~520px (tabs + checklist + sticky CTA).

## Resolved questions

- Primary mode? **User picks Complete vs Cherry-pick first (tabs).**
- How intent affects algo? **Two presets; recompute outcome.**
- Cherry-pick default? **Nothing selected** (check only what you want).
- Per-track file override? **No for v1; algorithm picks.**

## Open questions (for plan)

1. **Persist cherry-pick selection** across modal close / reload for same release? (sessionStorage vs none)
2. **Complete album tab** when recommendation is partial — still allow cherry-pick tab without switching mental model?
3. **Minimum selection** — **Resolved:** block primary CTA until ≥1 track checked (aligns with empty default).

## References

- `web/src/components/ResolutionModal.vue`, `src/search/mix-plan.ts`, `src/search/resolution.ts`
- Plan B2: `docs/plans/2026-11-10-feat-partial-mix-incomplete-album-lane-plan.md`
- Partial lane: `docs/brainstorms/2026-11-10-partial-album-resolution-brainstorm.md`
