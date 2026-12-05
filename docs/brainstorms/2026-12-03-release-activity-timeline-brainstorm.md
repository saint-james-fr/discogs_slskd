---
date: 2026-12-03
topic: release-activity-timeline
related:
  - crates/domain/src/timeline.rs
  - crates/domain/src/decision.rs (History)
  - web/src/features/release/HistorySection.vue
  - docs/plans/2026-12-01-feat-hunt-for-better-plan.md
---

# Release Activity timeline — order, story, attempt groups

## What we're building

A **useful Activity panel** on the release page: events in a clear order, and enough **download narrative** to answer "what happened to this track?" without opening Jobs or guessing.

**Problems today (from screenshot + code):**

1. **Order feels wrong** — API builds the timeline **newest first** (`domain::timeline` → `ReleaseView.timeline`), but `HistorySection.vue` **reverses** again, so "Show all" reads **oldest at the top**. Same-second lines have no tie-breaker in the UI.
2. **Story is too coarse** — Persisted `History` is mostly release-wide verbs (`hunting`, `searched …`, `queued from peer`, `filed B`). Intermediate transfer states (requested → in progress → refused → fail over) are **not recorded**; terminal failure exists (`TransferFailed`) but **without the refusal reason**. Job failures sit in a **separate** block with full text.
3. **No attempt grouping** — Everything is a flat list; hard to see one pick → download → outcome per track.

## Why this approach (not "just fix the sort")

Sorting alone does not fix trust: a successful path can jump from `queued from spiraleddie` to `filed Position("B")` with nothing in between. The domain already models transfer state in `transfer_observed`; the timeline only snapshots **decisions**, and only logs a subset of outcomes today (S6).

User wants **both** order and narrative, **milestone** density (not progress spam), **attempt groups**, reasons on timeline via **slim line + tooltip** while **Job failures** keep the durable detail.

## Key decisions

| Decision | Choice |
|----------|--------|
| Sort direction | **Newest first** in the collapsed card and when expanded (match API; drop the extra reverse or align API+UI explicitly). |
| Event density | **Milestones only** — no per-% progress; optional future "moving again" line is out of scope. |
| Failure reasons | **Short timeline line + tooltip** with full reason; **Job failures** unchanged as the archive. |
| Layout | **Attempt groups** per track/run; **release-wide** events (`catalog changed`, hunt start/end, release search) **interleaved** chronologically among groups. |
| Failover | **Two attempt runs** — failure at peer A closes one run; queue to peer C opens a new run (not one long nested run). |
| Storage | Extend **`History`** (and `decide` / `transfer_observed`) with **position-aware** download milestones and **reason on terminal failure**; grouping logic lives **server-side** in API/domain, not heuristic in Vue. |

### Milestone lines (target vocabulary)

Release-wide (flat interleaved):

- catalog / tracklist / hunt started|ended|stopped / release-level search summaries (existing where possible)

Per attempt run (grouped under track + peer context):

1. **Queued** from peer (must include **position** — today `DownloadQueued` is peer-only)
2. **Started** download (first non-queued active state from slskd/monitor)
3. **Waiting at peer** (optional single line when entering queue-at-peer — only if it explains a long gap)
4. **Failed over** or **Failed** with reason (tooltip); closes run
5. **Filed** / **Renamed** — closes successful run

Search retries inside a hunt can stay as today or fold into release-wide lines until a later pass.

## Approaches considered

### A. UI-only (sort fix + tooltips on existing lines)

Fix reverse; map `TransferFailed` to tooltip text from parallel `failures[]` by time/track.

- **Pros:** Smallest diff.
- **Cons:** Still no "started download"; no attempt groups; `DownloadQueued` without position cannot group; reasons only when a job failure row exists.

**Verdict:** Insufficient for stated goals.

### B. Richer `History` + flat timeline (sort fix)

Add variants / fields (`TransferStarted`, `position` on queue, `reason` on failure); keep flat list.

- **Pros:** Correct persistence; tests in domain tables.
- **Cons:** User wants attempt groups; Vue would re-derive runs from heuristics (fragile, duplicates domain knowledge).

**Verdict:** Necessary storage work, not sufficient UX.

### C. Richer `History` + **AttemptRun** projection in API (recommended)

1. Record milestones in `decide` / `transfer_observed` (same transaction as state).
2. Add a pure projector: flat `(timestamp, History)` → `TimelineItem` = `ReleaseEvent | AttemptRun { position, peer?, lines[] }`, respecting **two runs on failover**.
3. DTO: ordered list of items newest-first; each run renders as a compact group in `HistorySection.vue` (tooltip on failure lines).

- **Pros:** Matches invariants (domain pure, Vue layout-only); grouping rules testable in `crates/domain`; one bindings update.
- **Cons:** More types and snapshot tests; migration not needed (new events forward-only).

**Verdict:** **Recommend C** — B's data model plus explicit run projection.

## Success criteria

- Expanded Activity shows **newest group/event at the top**; preview "last 4" are the four newest items.
- For a failed download, user sees **at least**: queued → started (or waiting) → failed **with tooltip reason** without opening Jobs; Jobs still shows the same failure if persisted.
- For fail over, **two** visibly separate runs for the same track when reading top-to-bottom within a hunt window.
- No polling; still driven by stored history after refresh/notices.

## Resolved questions

- Primary pain: order **and** download story.
- Detail level: milestones only.
- Reasons: timeline line + tooltip; Job failures retained.
- Grouping: by attempt run; release events interleaved.
- Failover: two runs.
- Tooltip: shared UI tooltip/focus pattern (not bare `title`).
- Waiting at peer: log once on first `QueuedAtPeer` observation.
- Collapsed preview: last **4 timeline items** (groups may split across "Show all"; accept for v1).

## Open questions

_None — ready for planning._

## Out of scope (YAGNI)

- Live per-percent progress in Activity (still belongs on track/source UI or slskd if ever exposed).
- Rewriting S6 compaction rules (90-day window stays; new milestone kinds participate in existing `AttemptKind::Download` compaction).
- Merging Jobs monitor and Activity into one global feed.