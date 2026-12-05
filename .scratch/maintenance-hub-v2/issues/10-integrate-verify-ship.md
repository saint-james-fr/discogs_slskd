# 10: Integrate, verify, ship one MR

**What to build:** Single branch `feat/maintenance-hub-v2` merges all tickets; `just check` green; scratch maintenance demo + mele deploy smoke; one MR with plan/spec/ADR links.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** ready-for-agent

- [x] `just check` / targeted tests per ticket area
- [x] `scripts/verify-maintenance-hub-scratch.sh` + enriched seed (all API lanes; strict dupes)
- [x] Browser soak: lanes + dup keeper + plan toggles (`docs/agents/verify-maintenance-hub-v2.md`)
- [x] Scan **Stop** mid-pass (`MaintenancePage.test.ts`: cancelCleanup + session kept)
- [ ] Mele: scan + hydrate after reload + sample fixes (human; post-merge)
- [x] Thermo-nuclear vs merge-base `54cb593` (conditional ship; follow-up decomposition MR)
- [x] GLOSSARY + ADR 0008 finalized in same MR
- [x] MR description references spec and local ticket folder (PR #33)