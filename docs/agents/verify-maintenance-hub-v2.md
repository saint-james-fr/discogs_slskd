# Maintenance hub v2 — verification

**Branch:** `feat/maintenance-hub-v2`  
**Spec:** [2026-12-02-maintenance-hub-v2-spec.md](../plans/2026-12-02-maintenance-hub-v2-spec.md)  
**Tickets:** `.scratch/maintenance-hub-v2/issues/`

## Gates (automated)

| Gate | Command | Status |
|------|---------|--------|
| Full check | `just check` | Required before push |
| API lanes + hydrate + apply | `scripts/verify-maintenance-hub-scratch.sh` | After seed + dev daemon |
| Vitest / Rust | via `just check` | MaintenancePage + domain/API tests |

## Isolated demo

```bash
# One-shot isolated store + library (health-demo layout):
./scripts/dev-library-health-demo.sh

# Or attach to a running dev-web daemon (fresh store recommended):
cargo run -p dss-core --example seed_library_health_demo -- <data_dir> <library_dir>
# then onboarding.done=1 + library path in settings (see dev-library-health-demo.sh)

DAEMON_URL=http://127.0.0.1:6767 ./scripts/verify-maintenance-hub-scratch.sh
```

Seed (`seed_library_health_demo`): **missing_file** (A2 ghost path), **tag_wrong** (A1), **rescue** (A3), **untracked** + **extra** threshold (no `cover.jpg` in lane), **orphans** (GU), **credited dupes** (`01. Paper Girl` + `1. Broadcast - Paper Girl`), bulk plan ≥1 tag.

**2026-12-02 browser pass (local):** `5182` / `6772`, fresh+scratch, after seed — all lane tabs non-zero except post-fix broken; dup **Keep** UI; plan toggles + **Apply selected**; **Stop** during scan overlay; hydrate on first load. Screenshots: `t10-hydrated-all-lanes.png`, `t10-dupes-keeper-ui.png`, `t10-plan-apply-toggles.png`.

## Ticket checklist (manual UI + API)

| Ticket | What to prove | API script | Browser |
|--------|---------------|------------|---------|
| 01 hydrate | Latest JSON on load; paths filled | `load_library_maintenance` | Past report count; reload page |
| 02 overlay | Prior results during scan; Stop | — | Scan again; see overlay + Stop |
| 02 cancel | Cancel keeps session | — | `MaintenancePage.test.ts` stop scan; browser optional |
| 03 lanes | broken vs names split | broken/names counts | Lane tabs |
| 04 junk | cover.jpg not in untracked | `no cover in untracked` | Untracked lane |
| 05 orphans | GU folder | `orphans>=1` | Orphans lane |
| 06 clear stale | Clear reference | `clear_stale_filed` | Broken lane button |
| 07 extra paths | untracked_paths in extra | `extra>=1` | Extra lane paths |
| 08 dupes | keeper/drop | `dupes>=1` | Duplicates lane |
| 09 plan | toggles + apply + stop | `apply_library_maintenance` | Plan tab checkboxes, Apply |
| 10 ship | check + demo + mele | `just check` + script | Mele smoke (human) |

**Not in product (spec story #11):** bulk opt-in for clear-stale — only row + optional future toggle; `MaintenanceApplyOptions` is retag + deleteCopies only.

## Mele smoke (ticket 10)

Run on deployed daemon with user consent; confirm hydrate after reload and sample lane counts match production scan. Not automated in CI.