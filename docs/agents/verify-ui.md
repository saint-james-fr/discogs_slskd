# Browser verification (agents)

**Static gate:** `just check-changed` on `web/` runs **vue-tsc + lint + vitest --changed**.

Tauri desktop is poor target for Cursor browser tools. Use the **ladder** below.

## Policy

**Agents:** start **isolated** servers (`dev-web --scratch-*` or Vite for audit). Never assume the user’s tab on 5180.

**User URL:** only when they say the server is up and you may use their session.

## 1. Vitest (default)

Testing Library + `mockCommands`; runs via `check-changed` when tests change.

## 2. Audit harness (mock IPC)

No daemon, no login:

```bash
cd web && yarn dev
```

→ `http://127.0.0.1:5273/audit.html#/<route>` (`web/audit.html` + `src/audit.ts`).

## 3. Dev web + daemon

Login, SSE, real scans:

```bash
just dev-web --scratch-db --scratch-library   # throwaway — agents
# just dev-web                              # default: `.dev/web` sandbox (persistent, still not live install)
```

→ `http://127.0.0.1:5180/` (daemon `6767`). Override `VITE_PORT` / `PORT` if ports clash (multi-agent).

## Live store / library (user only)

```bash
just dev-web --real-db --real-library
```

Quit the installed app first (one writer on `app.db`). Agents: only when the user explicitly asks (`no-live-app-testing`).

## Maintenance library seed (rare)

One-off script, not a `just` recipe: `scripts/dev-library-health-demo.sh` (Broadcast fixture under `.dev/health-demo/`). Prefer **dev-web + scratch library** for normal work.

## Completion

Green `check-changed` on web; for visual work, one browser check on audit or scratch dev-web with URL noted.