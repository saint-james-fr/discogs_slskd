---
date: 2026-11-09
brainstorm: docs/brainstorms/2026-11-09-post-retry-escalation-brainstorm.md
---

# Plan: post-retry escalation

## Acceptance

1. When auto-retry marks a release exhausted and **escalate on exhaust** is on (default), queue one collection search and set `escalation_pending = 1`.
2. When that search completes, if `escalation_pending`, run **fill missing ≥ floor** via mix picks for failed track keys only; clear pending; stamp `escalation_at`.
3. No ≥‑floor file for a missing track → activity + status message; release stays failed.
4. Manual retry / queue resets `escalation_at`, `escalation_pending`, and auto-retry budget (existing).
5. **failover** + **hedge** alternate peers must be ≥ floor.
6. Settings: `autoRetry.escalateOnExhaust` in API + Settings panel + Help blurb.

## Schema

`releases`: `escalation_pending INTEGER NOT NULL DEFAULT 0`, `escalation_at TEXT NULL`.

## Modules

| File | Change |
|------|--------|
| `src/settings/auto-retry-settings.ts` | `escalateOnExhaust`, default true |
| `src/downloads/post-retry-escalation.ts` | **new** — start search, apply mix after search |
| `src/downloads/auto-retry.ts` | on exhaust → `onExhausted(releaseId)` |
| `src/downloads/download-service.ts` | optional `escalation` deps in poll |
| `src/downloads/switch-candidate.ts` | `untriedSources` filter ≥ floor |
| `src/downloads/hedge-downloads.ts` | uses filtered sources (via untriedSources) |
| `src/search/run-release-search.ts` | call `afterSearch` hook |
| `src/batches/batch-runner.ts` | pass `afterSearch` from deps |
| `src/server.ts` | wire runner ↔ downloads |
| `src/app.ts`, `web/*` | settings + types |
| `tests/*` | auto-retry, escalation, switch-candidate floor |

## Hook wiring

```
auto-retry exhaust → escalation.startSearch(runner, releaseId)
searchRelease success/errored → escalation.afterSearch(downloads, releaseId, status)
```

`afterSearch` no-ops unless `escalation_pending`.

## Tests

- Exhaust + escalate on → pending set, batch accepted.
- After fake search + candidates, only missing tracks queued; below-floor peer skipped in failover.
