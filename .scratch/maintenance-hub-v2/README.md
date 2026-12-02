# Maintenance hub v2 — local tickets

**Spec:** [docs/plans/2026-12-02-maintenance-hub-v2-spec.md](../../docs/plans/2026-12-02-maintenance-hub-v2-spec.md)

## Dependency order

```
04 ──┬──► 05 ──► 10
     └──► 07 ───────► 10
01 ──┬──► 02 ──┬──► 10
     ├──► 03 ──┼──► 06 ──► 09 ──► 10
     └──► 08 ───────► 10
```

## Frontier (start now)

- **01** Maintenance session hydrate
- **04** Untracked junk filter

No GitHub issues filed (per user request).

**Note:** Worktree `../discogs_slskd-maintenance-v2` may contain abandoned partial edits — discard or realign to ticket 04/05 only after review.