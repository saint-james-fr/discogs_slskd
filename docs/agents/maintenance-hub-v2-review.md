# Maintenance hub v2 — code review (branch)

**Branch:** `feat/maintenance-hub-v2`  
**Merge-base:** `54cb593bcc64d450205477677a492687eab02d21`  
**Scope:** ~150 files, maintenance session + lanes + tools API + web hub

## 2026-12-02 follow-up (Bugbot, `7db1358`)

- **Fixed:** bulk `cleared` UI matched server count; stale clear loop continues on per-row failure.
- **Fixed (`pending commit`):** session reset when `jsonPath`/scope changes (Bugbot #3).
- **Open:** `title_wrong`/`disagree` name lane actions (product follow-up).

## Verdict

**Ship with conditions** — domain invariants hold (`ClearStaleFile` via `decide`, apply gated on saved JSON), `just check` green, scratch API verifier passes all lanes (including strict dupes). Remaining gaps are operational (mele smoke, one UI soak) and maintainability follow-ups, not blockers for MR unless product requires bulk clear-stale opt-in.

## Must-fix before merge (addressed 2026-12-02)

| # | Item | Fix |
|---|------|-----|
| 1 | Apply retagged whole library | `retag_plans_from_report` — only paths in report `changes` |
| 3 | Unvalidated `json_path` | `resolve_maintenance_json_path` under `data/reports/` |
| 4 | Keeper arbitrary path | `drop_duplicate_copy` — keeper must be under library and a filed path |

| 2 | Release-scoped scan as hub session | `scopeRelease` on JSON; `load(null)` + UI hydrate; no scoped fallback |

## Nice-to-have / follow-up

| Area | Note |
|------|------|
| `use-maintenance-page.ts` + `MaintenanceLanePanels.vue` | Large composable/panel; split by lane when touching again |
| `crates/core/src/library/tools.rs` | Near 1k lines; orphan/extra/junk could move behind smaller modules |
| `drop_duplicate_copy` | Side-effect path outside `release::handle` pattern used elsewhere — document or align in a later pass |
| Hydrated JSON | Duplicate groups may omit `copyPaths` until rescan — UI tolerates; optional hydration enrichment |
| Spec story #11 | **Done in `03213df`:** `clearStaleRefs` on bulk apply (default off) |
| Orphan adopt | **Done in `03213df`:** `adopt_orphan_folder` + maintenance inspector (no multitrack manual pairing tests yet) |
| Plan hydration | Double JSON parse on load — acceptable; cache plan counts on DTO if profiling matters |

## Thermo-nuclear (summary)

**Conditional ship** (subagent run 2026-12-02, merge-base `54cb593`): ticket 10 gate OK; split `use-maintenance-page.ts` (1,080 lines) + `MaintenanceLanePanels.vue` (675) before new lanes. Top debt: god composable, `patchPlanRemaining` count heuristics vs `EnrichReportDto`, `tools.rs` ~982, substring error matching in mutations. Follow-up MR: composable/lane SFC split; apply returns done rows or invalidate-only UX.

## Security

- Apply/delete/untracked/drop commands operate only on paths from report JSON (existing invariant).
- Scratch verifier uses loopback login only; no live store paths.

## Verification evidence

| Gate | Result |
|------|--------|
| `just check` | Pass (session) |
| `scripts/verify-maintenance-hub-scratch.sh` | Pass (`VERIFY_STRICT_DUPES=1`) |
| `MaintenancePage.test.ts` | 9/9 pass |
| Browser soak (all lanes + cancel) | Partial — see [verify-maintenance-hub-v2.md](./verify-maintenance-hub-v2.md) |
| Mele | Not run (human) |

## MR checklist

- [x] Link spec, ADR 0008, tickets (PR #33 body)
- [x] Paste verifier command in test plan
- [ ] Mele smoke — human post-merge