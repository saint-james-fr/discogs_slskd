# 06: Broken file actions — clear stale filed reference

**What to build:** **Broken files** rows offer **Clear reference** (or equivalent) when the store points at a missing/unusable file, via **decide** — not SQL shortcuts. Row success removes the row from the session view; optional inclusion as a bulk-plan toggle lands in ticket 09.

**Blocked by:** 03-lane-taxonomy-broken-vs-names

**Status:** ready-for-agent

- [ ] New `Input` + table test in domain
- [ ] IPC command from Maintenance broken lane
- [ ] UI button replaces **manual** for `missing_file` / actionable `unreadable` where defined