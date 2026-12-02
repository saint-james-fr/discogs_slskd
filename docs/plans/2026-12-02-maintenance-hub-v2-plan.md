# Maintenance hub v2

**Status:** implementing (2026-12-02)  
**Branch:** `feat/maintenance-hub-v2` (worktree)

## Goal

One maintenance session: hydrate the last scan on return, scan without wiping the UI, correct lanes, filtered untracked, orphan folders, duplicate resolution, and a reviewable bulk apply with progress and cancel.

## Locked (grill round 1 + answers)

| # | Decision |
|---|----------|
| D1 | Auto-load newest `maintenance-*.json` on page mount |
| D2 | Keep prior results visible during scan; full-width scan/apply progress |
| D3 | **Broken files** lane: `missing_file` + `unreadable`; **Names & tags** only rename/tag classes |
| D4 | Row + bulk (opt-in) clear stale filed refs; apply matrix with per-action toggles |
| D5 | Filter junk from untracked (no separate junk lane) |
| D6 | **Orphan folders** lane: library root folders with audio but no filed track |
| D7 | Extra-in-folder: list untracked paths + file actions (tracklist check secondary) |
| D8 | Duplicates: pick keeper, delete/drop other copies (not bulk) |
| D9 | Bulk plan = review screen; apply stoppable with progress |
| D10 | Ship one MR after local scratch + mele deploy test |

## Verify

```bash
just dev-web --scratch-db --scratch-library
cargo run -p dss-core --example seed_library_health_demo -- .dev/scratch/data .dev/scratch/library
```

`just check` before MR.