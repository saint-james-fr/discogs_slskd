---
name: darksoulseek-verify-ui
description: Browser-verify darksoulseek UI changes. Use when editing Vue features, routes, layout, or when the user asks to check in the browser.
---

# Verify UI (darksoulseek)

Full ladder: [docs/agents/verify-ui.md](../../docs/agents/verify-ui.md).

1. **Vitest** — `just test <Feature>` or `just check-changed`.
2. **Audit** — `cd web && yarn dev` → `http://127.0.0.1:5273/audit.html#/<route>`.
3. **Dev web** — `just dev-web --scratch-db --scratch-library` → `http://127.0.0.1:5180/`.
4. **Desktop** — `just dev-desktop` (same flags); only for native shell bugs.

Browser MCP on URLs you started. No port 3847, no live data dirs.