# 01: Maintenance session — hydrate from latest report

**What to build:** Opening Maintenance shows the **newest completed maintenance report** (health + bulk counts + report paths) without rescanning. A new scan replaces the session only when it **finishes**; cancel keeps the previous session. Past report count remains visible.

**Blocked by:** None (can start immediately).

**Status:** ready-for-agent

- [ ] `load_library_maintenance` (or equivalent) returns the same DTO shape as a completed scan
- [ ] Page mounts and hydrates from latest `maintenance-*.json` when present
- [ ] Cancelled scan does not clear hydrated session
- [ ] Daemon and desktop IPC/bindings updated
- [ ] Test: fixture report round-trips to DTO; UI test: empty vs hydrated states