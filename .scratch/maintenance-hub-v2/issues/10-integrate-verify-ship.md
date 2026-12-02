# 10: Integrate, verify, ship one MR

**What to build:** Single branch `feat/maintenance-hub-v2` merges all tickets; `just check` green; scratch maintenance demo + mele deploy smoke; one MR with plan/spec/ADR links.

**Blocked by:** 01, 02, 03, 04, 05, 06, 07, 08, 09

**Status:** ready-for-agent

- [ ] `just check` / targeted tests per ticket area
- [ ] `just dev-web --scratch-db --scratch-library` — all lanes, hydrate, scan overlay, plan review
- [ ] Mele: scan + hydrate after reload + sample fixes
- [ ] GLOSSARY + ADR 0008 finalized in same MR
- [ ] MR description references spec and local ticket folder