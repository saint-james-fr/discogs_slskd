---
title: "feat: Resolution modal acquisition cockpit"
type: feat
status: active
date: 2026-11-11
---

# feat: Resolution modal acquisition cockpit

**Brainstorm:** [`docs/brainstorms/2026-11-11-resolution-modal-experience-brainstorm.md`](../brainstorms/2026-11-11-resolution-modal-experience-brainstorm.md)

Replace the stacked **hero + Best of each + three columns** Compare UI with a **tracklist-first cockpit**: user chooses **Complete album** or **Cherry-pick**, the app proposes one acquisition (folder or mix) using existing ranking (`acquire-rank`, `planMix`, `recommendationOf`). Sources move to a collapsed **Inspect sources** panel.

**Builds on:** acquisition stack shipped 2026-11-10 (`acquire-rank`, `recommendation`, partial mix, `incomplete_album` lane). This plan is **UI + scoped planning API** only — no change to Soulseek search or contested SQL rules.

---

## Problem

| Pain | Example |
|------|---------|
| Duplicate story | Ludo: hero partial 11 tracks + long “Best of each” + three column grids |
| Wrong default mental model | User wants 8/12 tracks; UI assumes full album or server’s full `mix` |
| Weak hierarchy | Four primary-weight actions; “Recommended folder” on a 1/12 FLAC while mix is the real answer |
| No intent | `recommendation` and `partial_mix` ignore **which tracks the user cares about** |

---

## Goals

| # | Goal |
|---|------|
| G1 | **Intent first** — `Complete album` \| `Cherry-pick` tabs when a tracklist exists |
| G2 | **One outcome** — Single outcome card + one primary CTA; inspect detail on demand |
| G3 | **Cherry-pick** — Checkboxes **start empty**; CTA disabled until ≥1 track; algo picks files (`planMix` / `compareTrackOptions`) |
| G4 | **Live plan** — Selection changes recompute picks, summary, and queue payload without reopening modal |
| G5 | **Honest partial lane** — Incomplete-album attention uses **wanted positions** for cherry-pick queues, not full Discogs list |
| G6 | **No regression** — Folder download, full mix, contested bulk skip, Help copy, 520px sheet (browser gate) |

---

## Non-goals (v1)

- Per-track file override UI (algo only)
- Persist checkbox state across sessions (deferred; see Open items)
- Replacing `See every source` / full candidate list route
- New acquisition ranking rules

---

## Proposed solution (Approach A)

```mermaid
flowchart TD
  Open[Open Compare] --> Tabs{Tracklist?}
  Tabs -->|no| Legacy[File-count mode: compact folder compare]
  Tabs -->|yes| Mode[Complete album | Cherry-pick]
  Mode --> Plan[planForSelection positions + trackPlans]
  Plan --> Outcome[Outcome card + primary CTA]
  Outcome --> Queue[queueDownload | queueMix partial?]
  Outcome --> Inspect[Inspect sources collapsed]
```

### Complete album tab

- Uses **full tracklist** for `recommendation` + `mix` (today’s server payload).
- **Read-only** track list: proposed pick per row (✓ file summary or ✗ missing), no checkboxes.
- Primary CTA = current `recommendation` (folder | full_mix | partial_mix).
- **Inspect sources** — accordion; existing 3-column grid + quiet folder buttons inside (not above the fold).

### Cherry-pick tab

- **Interactive checklist** — Discogs order; **nothing checked by default**.
- Client (or server) runs `planMix` on `trackPlans` filtered to **checked positions only**.
- Outcome card: “N tracks · M missing on network” (only among **checked**).
- CTA: `queueMix` with subset of picks; `partial: true` when checked ⊂ full tracklist **or** any checked track has no network file.
- Confirm step when partial relative to **wanted set** (not full album).

---

## Technical approach

### 1. API: expose planning inputs

`getResolution` today builds `trackCandidatesOf(...)` internally but only returns `mix` + `candidates`. Cherry-pick needs every track’s **options** (or equivalent) to re-plan client-side.

| Option | Verdict |
|--------|---------|
| **A. Add `trackPlans: TrackCandidates[]` to `Resolution`** | **Preferred** — one GET; web imports `planMix` from `src/search/mix-plan.ts` (already imports server helpers elsewhere) |
| B. `POST /api/releases/:id/resolution/plan` `{ positions: string[] }` | Use if payload size is a problem later |

**Types:** extend `Resolution` in `src/search/resolution.ts`; mirror in `web/src/api.ts` via existing type import.

**Size note:** cap options per track as today’s search cap; omit verbose fields if needed. If `trackPlans` &gt; ~100KB, switch to POST in a follow-up.

### 2. Scoped recommendation helper

Extract or add `recommendationForPlan(...)` in `resolution.ts`:

- Inputs: acquire-ranked top, `MixPlan`, contested flag, **scope** = `all` \| `cherry`, **selected positions**, tracklist length.
- Cherry-pick: never recommend **folder** unless **one folder covers every checked track** (`mix.candidateIds.length === 1` && no missing among checked).
- Complete album: keep current `recommendationOf` behavior.

Use in `getResolution` for default tab; web calls shared pure function for cherry tab (import from `src` in Vite bundle).

### 3. Vue: `ResolutionModal.vue` → cockpit layout

New structure (component split optional, not required):

| Zone | Content |
|------|---------|
| Header | Title + dynamic subtitle (existing) |
| Tabs | `complete` \| `cherry` (hidden if `tracklist === null`) |
| Outcome card | `summary` + sticky primary (`hero-cta`) |
| Track spine | `ResolutionTrackSpine.vue` — checklist or read-only rows |
| Inspect | `<details>` “Inspect sources” — columns from today |

**State:**

```typescript
type AcquisitionMode = "complete" | "cherry";
const mode = ref<AcquisitionMode>("complete");
const selectedPositions = ref<Set<string>>(new Set()); // cherry only; starts empty
```

**Computed chain:** `scopedTrackPlans` → `scopedMix = planMix(...)` → `scopedRecommendation` → `queuePayload`.

Remove duplicate blocks: drop standalone “Best of each” when outcome card lists the same picks (expand “Show pick details” if needed).

### 4. Queue + incomplete album (cherry scope)

| Case | `partial` | Lane |
|------|-----------|------|
| Complete album, full mix, all tracks | `false` | — |
| Complete album, gaps on network | `true` | full tracklist vs library |
| Cherry-pick, strict subset of tracklist | `true` | **wanted positions only** |
| Cherry-pick, all tracks checked, no network gaps | `false` | — |

**Schema:** add `partial_mix_wanted_positions TEXT` (JSON array of positions) on `releases`, set in `queueMix` when body includes `wantedPositions: string[]`.

**Lane:** extend `albumTrackCoverage` / `incomplete-album.ts`:

- If `partial_mix_wanted_positions` set → coverage **denominator = wanted.length**, not full tracklist.
- Clear column when wanted set satisfied or dismiss.

**API:** `POST …/mix` body: `{ picks, partial?, wantedPositions?: string[] }`.

### 5. Help

Update [`web/src/components/HelpView.vue`](../web/src/components/HelpView.vue) § Compare: tabs, cherry-pick default empty, incomplete lane scoped to wanted tracks.

---

## Implementation phases

### Phase 1 — Data contract

- [ ] `trackPlans` on `Resolution`
- [ ] `planMixForPositions(trackPlans, tierOrder, positions: Set<string>)` — thin wrapper in `mix-plan.ts`
- [ ] `recommendationForPlan` + tests (complete + cherry matrix)
- [ ] `GET /api/releases/:id/resolution` returns new field (no breaking change)

### Phase 2 — Cockpit UI

- [ ] Tabs + track spine + outcome card refactor
- [ ] Collapse “Inspect sources”
- [ ] Cherry CTA disabled when selection empty; partial confirm copy uses **wanted** tracks
- [ ] Mobile: sticky outcome CTA, tabs scroll-safe

### Phase 3 — Cherry partial + lane

- [ ] `wantedPositions` on mix POST + schema column
- [ ] `albumTrackCoverage` / lane filter uses wanted set
- [ ] Tests: cherry 10/12 does not flag A1 in lane logic

### Phase 4 — Polish gate

- [ ] Browser sign-off (contested full mix, cherry partial, single-track, no tracklist)
- [ ] Help updated
- [ ] Remove dead CSS / duplicate hero paths

---

## Test plan

**Gates:** `yarn test:critical`, `yarn typecheck` before commit.

| File | Cases |
|------|--------|
| `tests/mix-plan.test.ts` | `planMixForPositions` — empty set → empty picks; subset → missing only outside set |
| `tests/resolution.test.ts` | `recommendationForPlan` cherry: folder only when single-folder full coverage on selection; Ludo-shaped partial |
| `tests/incomplete-album-lane.test.ts` | Wanted positions JSON → lane until those covered |
| `tests/web-route.test.ts` | unchanged |
| Manual | Screenshots: Fine Time contested, Ludo cherry 10/12, desktop + 520px |

---

## Acceptance criteria

- [ ] G1–G6 met
- [ ] Cherry-pick opens with **zero** tracks selected; primary disabled until user checks ≥1
- [ ] No duplicate full-width primaries; inspect columns behind accordion
- [ ] `trackPlans` present when tracklist loaded; cherry replan without extra round-trip
- [ ] Incomplete lane respects `wantedPositions` after cherry partial mix
- [ ] Help documents tabs and cherry-pick behavior
- [ ] Browser visual sign-off per acquisition stack plan (B2 gate)

---

## Dependencies and risks

| Risk | Mitigation |
|------|------------|
| Large `trackPlans` JSON | Monitor payload; POST fallback |
| Duplicating `recommendationOf` logic | Single `recommendationForPlan`; unit matrix |
| web imports `planMix` | Already import `src` runtime in modal eligibility; keep planning pure |
| Cherry + complete tab drift | Both use same `trackPlans` + tierOrder from resolution |

---

## Open items (deferred)

1. **sessionStorage** for cherry selection per `releaseId` — add if users ask; not v1.
2. **Per-track file picker** — v2 behind “Advanced” in inspect panel.

---

## References

- Brainstorm: `docs/brainstorms/2026-11-11-resolution-modal-experience-brainstorm.md`
- Prior stack: `docs/plans/2026-11-10-feat-partial-mix-incomplete-album-lane-plan.md`
- `src/search/resolution.ts`, `src/search/mix-plan.ts`, `web/src/components/ResolutionModal.vue`
- `src/library/album-coverage.ts`, `src/releases/incomplete-album.ts`, `src/downloads/queue-downloads.ts`
- `AGENTS.md` — acquisition rank invariant; emit rules unchanged
