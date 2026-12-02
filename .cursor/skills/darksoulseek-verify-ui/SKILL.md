---
name: darksoulseek-verify-ui
description: Browser-verify darksoulseek UI changes. Use when editing Vue features, routes, layout, or when the user asks to check in the browser, automate UI, or run the audit harness.
---

# Verify UI (darksoulseek)

Full ladder: [docs/agents/verify-ui.md](../../docs/agents/verify-ui.md).

## Order

1. **Vitest** — `just test <Feature>` or rely on `vitest --changed` via `just check-changed`.
2. **Audit harness** — `just dev-audit` → `http://127.0.0.1:5273/audit.html#/<route>` (mock IPC, no login).
3. **Dev web** — `just dev-web --scratch-db --scratch-library` → `http://127.0.0.1:5180/` for SSE, auth, real scans.
4. **Maintenance fixture** — `just dev-health-demo` only for library scan / maintenance lanes.

## Automated checks (no browser)

`just check-changed` on `web/` runs **vue-tsc**, **eslint + stylelint + prettier + knip**, **vitest --changed**.

## Cursor browser automation

1. **Default:** agent runs **`just dev-audit`** (5273) or **`just dev-web --scratch-db --scratch-library`** (own ports/db/lib) — then browser MCP.
2. **User session:** only if the user posts a URL **and** says the test server is already up / you may use it.
3. **Never** attach to unknown **5180/6767** tabs or live data; no port **3847**.

## Done

Green `just check-changed` on web paths **and** at least one browser check when the task was visual or cross-route; name the URL in the summary.