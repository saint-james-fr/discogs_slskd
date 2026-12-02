# 09: Bulk plan review — toggles, progress, stop

**What to build:** **Bulk plan** tab becomes a **review screen**: counts and descriptions per action class (retag, delete listed copies, clear stale refs if enabled), **checkboxes** for what to run, then **Apply** with progress and cooperative **Stop**. Still only paths/actions from the saved report JSON.

**Blocked by:** 02-scan-and-apply-overlay-ux, 06-broken-file-actions-stale-clear

**Status:** ready-for-agent

- [ ] `MaintenanceApplyOptions` IPC contract
- [ ] Apply respects toggles; cancel mid-apply returns partial result safely
- [ ] UI review layout + progress
- [ ] Tests: apply with deletions off does not delete; gate refuses unlisted paths (existing invariant)