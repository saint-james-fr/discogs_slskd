# 05: Orphan folders lane

**What to build:** Maintenance reports **orphan folders**: top-level album directories under the library root that contain audio but have **no filed track** in that folder (skipped imports, legacy rips). New lane lists folder + audio paths; actions defer heavy “adopt” to follow-up commands where needed.

**Blocked by:** 04-untracked-junk-filter (shared audio/junk rules)

**Status:** ready-for-agent

- [ ] Health scan includes orphan folder list when library root known
- [ ] DTO + UI lane `orphans` (name per glossary)
- [ ] Test: folder with audio only, no DB filed path → appears in orphans, not in indexed untracked