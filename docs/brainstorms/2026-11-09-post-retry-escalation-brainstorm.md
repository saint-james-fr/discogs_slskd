---
date: 2026-11-09
topic: post-retry-escalation
---

# After auto-retry: re-search and fill missing tracks (≥ floor)

## What We're Building

When a download exhausts its five auto-retries, the app stops today: the release lands in **Needs you → Download gave up** with no further automatic sourcing. We add one **escalation step** (on by default, configurable): queue a **fresh search** for that release, then **only the still-missing tracks**, each from the best **≥ quality floor** option in the new results—same rules as the resolution mix plan, but unattended.

Successful tracks from earlier attempts stay put (partial album). If no ≥‑floor source covers a missing track, escalation stops and the release stays in **Needs you** with a message that states what is still missing and why (e.g. only below-floor copies exist). The app never auto-downloads below the floor.

**Related tightening (same quality contract):** In-retry **failover** and **hedge** pick-alternate-peer logic should only consider sources **at or above the floor**, not the best peer regardless of tier (today’s failover ignores the floor).

## Why This Approach

### Approaches considered

**A — Escalation at exhaust (chosen)**  
Hook when `auto_retry_count` moves to exhausted: enqueue one search via the existing batch runner, on completion run mix/queue for missing track keys only, filtering candidates with `isBelowFloor`. Reuses `planMix`, `getResolution`, `downloads.mix` / targeted queue patterns, and `retryReleases`’s “search again” path.

**B — Smarter failover only (no re-search)**  
Keep the current search but auto-mix missing files across peers ≥ floor when retries end. Cheaper and faster, but useless when the latest search simply never had a good peer for those tracks—why the user asked for **search again** first.

**C — Manual “Escalate” only**  
Same as A but no default automation. Rejected: user wants **default on** once exhaust hits.

**D — Re-search everything below floor daily (exists)**  
`reSearchLowQualityDaily` only affects releases still **waiting with candidates**, not failed downloads. Complementary, not a substitute.

**Recommendation:** **A + in-retry floor alignment.** One bounded automatic re-search per exhaust event solves stale peer lists; missing-only scope avoids duplicate copies; the floor is the non‑negotiable guardrail.

## Key Decisions

- **Quality floor is mandatory** for escalation and for in-retry failover/hedge alternates.
- **Trigger:** Automatically **once** when auto-retry exhausts; **enabled by default**; user can turn off in Settings (same area as auto-retry).
- **Scope:** **Missing tracks only**; completed library/staging files untouched.
- **Sourcing after search:** Best **≥ floor** file per missing track (mix-plan semantics), not “queue rank‑1 folder whole album.”
- **Failure:** No ≥‑floor match → remain in **Needs you** with an explicit status/activity message (no auto “take anyway,” no below-floor lane unless user chooses later).
- **Inbox:** Successful escalation moves work out of **Download gave up** back into normal download/search states; failed escalation stays in **Download gave up** (or a clear sub-status) with copy that mentions the re-search already ran.
- **Help / Handling copy:** Explain that exhaust may trigger one more hunt before asking for a person; Handling row should not imply infinite retries.

## Open Questions

None (resolved in brainstorm).

## Resolved Questions

- Primary goal: **quality guarded**, not “grab anything.”
- Post-exhaust flow: **search again → fill missing ≥ floor.**
- Partial albums: **missing tracks only.**
- If nothing qualifies: **stay in Needs you** with explanation.
- During retries: **failover/hedge respect floor** (align with escalation).
- Default: **escalation on** when exhaust fires.

## Next Steps

→ `/workflows:plan` for implementation details (hook site in `auto-retry.ts`, batch completion callback, settings key, lane/count updates, tests).
