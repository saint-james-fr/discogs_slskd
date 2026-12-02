# Maintenance hub v2 — code review (branch)

**Branch:** `feat/maintenance-hub-v2`  
**Merge-base:** `722eefdb4925b84148b8bac20eb4ff86b3e1948e`  
**Scope:** ~150 files, maintenance session + lanes + tools API + web hub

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
| Spec story #11 | Bulk opt-in for clear-stale not implemented — row action + API only |
| Plan hydration | Double JSON parse on load — acceptable; cache plan counts on DTO if profiling matters |

## Thermo-nuclear (summary)

Prior pass vs merge-base: **conditional approve**. Architecture matches ADR 0008 (report-backed session). Tests cover domain table for stale clear, library_tools for junk/orphans/duplicates, MaintenancePage vitest (6 tests) for lanes and mock IPC. No new secrets surface; daemon routes remain session-gated.

## Security

- Apply/delete/untracked/drop commands operate only on paths from report JSON (existing invariant).
- Scratch verifier uses loopback login only; no live store paths.

## Verification evidence

| Gate | Result |
|------|--------|
| `just check` | Pass (session) |
| `scripts/verify-maintenance-hub-scratch.sh` | Pass (`VERIFY_STRICT_DUPES=1`) |
| `MaintenancePage.test.ts` | 6/6 pass |
| Browser soak (all lanes + cancel) | Partial — see [verify-maintenance-hub-v2.md](./verify-maintenance-hub-v2.md) |
| Mele | Not run (human) |

## MR checklist

- [ ] Link spec, ADR 0008, `.scratch/maintenance-hub-v2/issues/`
- [ ] Paste verifier command in test plan
- [ ] Note mele smoke as post-merge or pre-merge human step