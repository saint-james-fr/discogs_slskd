---
date: 2026-11-10
topic: partial-album-resolution
status: refined
---

# Partial mixes and “still missing” after download

## Chosen direction

**Approach A:** Allow a **partial mix** from the resolution modal when `mix.missing` is non-empty. After those files land in the library, keep the release in a new Needs you lane **“Still missing tracks”** until Discogs tracklist coverage is complete or the user dismisses.

**Scope boundary (explicit):** Only a user-initiated **partial mix** (multi-peer `queueMix` with known gaps) enters this lane. **Folder download** of a short copy does **not**—the user chose that folder as-is; coverage stays visible in Compare only.

## Problem

The modal hides the best available work when one track has no peer (`mix.missing`). If we later allow queuing the other tracks, `settleRelease` still marks the release **`downloaded`** as soon as queued rows finish, with **no** tracklist-vs-library check. The album vanishes from Needs you even though Discogs still lists a gap.

## Assumption check (verified against code)

| Assumption | Verdict |
|------------|---------|
| Partial mix could be queued today | **Backend yes**, **UI no** (`queueMix` vs `canQueueMix` in `ResolutionModal.vue`). |
| Stays in Needs resolution after success | **No** — `settleRelease` → `downloaded` when all queued rows complete. |
| Dedicated “missing track” lane exists | **No** — contested is pre-download only; post-download gaps use failed / Handling / escalation. |
| Failed + contested → Compare again | **Yes** (`next-action.ts`). |
| Escalation fills gaps after retry exhaust | **Yes** (`post-retry-escalation.ts`) — automatic, ≥ floor, missing keys only. |

## Case matrix (today)

| Phase | Situation | Resolution today |
|-------|-----------|------------------|
| Pre-download | Contested, full mix | Compare → folder or mix → leaves contested |
| Pre-download | `mix.missing` > 0 | Mix **disabled**; folders only |
| In-flight | Partial transfer failure | `failed` → Handling / gave up |
| Post-download | All queued OK | `downloaded` (no tracklist check) |
| Post-download | Some failed | `failed`; Compare if still contested |
| Auto | Retries exhausted | Escalation: re-hunt → queue missing ≥ floor |

**Four “missing” concepts:** (1) matcher false ✗, (2) no peer file `mix.missing`, (3) download failed / not queued, (4) library gap `ownedTracksOf`. Only (3)–(4) drive status today.

## Target experience (Approach A, refined)

```mermaid
stateDiagram-v2
  [*] --> Contested: candidates_found
  Contested --> PartialMixQueued: user confirms partial mix
  PartialMixQueued --> Downloading: queueMix picks only
  Downloading --> StillMissing: finalize + library gap
  StillMissing --> Downloaded: gap filled or dismissed
  Contested --> Downloaded: full folder/mix (unchanged)
```

### Modal

- Show **Download partial mix (N tracks)** when `picks.length > 0`, even if `mix.missing.length > 0`.
- Confirmation lists **missing positions** and states the release will stay in **Still missing tracks** until filled or dismissed.
- Keep full-mix button when `missing.length === 0` (unchanged).

### Settle / classifier

- On finalize after a mix flagged **`partial_mix_intent`** (new persisted flag on release or download batch metadata):
  - Compute coverage: `coverTracklist(tracklist, library_files)`.
  - If gap remains and tracklist known → **`attention`: `incomplete_album`** (new lane), keep **candidates** available for Compare/Hunt.
- **Do not** apply this path for whole-folder queue.
- Extend **`isInboxLane`** + `list-releases` snapshot once; no parallel SQL rule.

### Needs you lane: “Still missing tracks”

- Placement: after **Sources disagree**, before **Under your floor** (decision-ish, not quality-ish).
- Row copy: e.g. **“7 of 8 in library — A2 not on the network yet.”**
- Actions: **Hunt again**, **Compare** (if candidates), **Open library folder**, **Mark complete anyway** (dismiss).

### Interaction with escalation

- Escalation remains the **automatic** path after retry exhaust on **failed** rows.
- Incomplete lane is for **user-chosen** partial success; escalation may still run later if a partial-mix track fails.
- Both use the same **missing-key** + `planMix` / coverage primitives; do not duplicate pick logic.

## Key decisions

| Topic | Decision |
|-------|----------|
| Partial mix in modal | Yes, with confirmation |
| Incomplete-album lane trigger | **Partial mix only** (user choice) |
| Album “complete” | Library covers full Discogs tracklist when known |
| vs contested | Separate lane — source trade-off vs acquisition gap |
| Below floor for last track | Manual only (same as escalation) |
| Dismiss | **Mark complete anyway** clears lane |

## Resolved questions

- Approach **A** selected; folder download does **not** open incomplete lane.
- Backend partial `queueMix` already supported.
- **Status model:** **`downloaded`** + **`incomplete_album` attention** (+ persist partial-mix intent / dismiss flag as needed in plan).
- **Compare in incomplete lane:** Whenever **candidates exist**; stale-search hint + **Hunt again** when appropriate.

## Next steps

→ `/workflows:plan` to specify schema flag, classifier hooks, modal API, and tests.
