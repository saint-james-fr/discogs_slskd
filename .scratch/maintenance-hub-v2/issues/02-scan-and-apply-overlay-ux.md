# 02: Scan and apply overlay UX

**What to build:** While a scan or bulk apply runs, **previous results stay on screen**; a **full-width** progress treatment and **Stop** appear (header or overlay), consistent with design tokens. First visit with no report still shows scan CTA empty state.

**Blocked by:** 01-maintenance-session-hydrate

**Status:** ready-for-agent

- [ ] Scan-in-progress no longer replaces entire page with orphan progress row only
- [ ] Apply-in-progress shows progress + stop (wire when apply API supports cancel)
- [ ] `MaintenancePage` / composable tests cover fetching-with-existing-view