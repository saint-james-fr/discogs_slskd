# 08: Duplicate resolution experience

**What to build:** **Duplicates** lane shows each copy (path, position) in a group. User **picks keeper** and resolves losers (delete file + store alignment via handle), one group at a time — not bulk apply.

**Blocked by:** 01-maintenance-session-hydrate

**Status:** ready-for-agent

- [ ] Duplicate groups in health payload include per-copy detail
- [ ] Resolver command + confirmations
- [ ] UI flow designed (keeper vs drop) with tests on mock IPC
- [ ] Copy in lane explains non-bulk policy