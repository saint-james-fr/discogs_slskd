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

→ `http://127.0.0.1:5273/audit.html#/<route>` (`web/audit.html` + `src/audit.ts`). The list routes used most:
`#/library`, `#/needs-you`, `#/transfers`, `#/handling`, `#/hunts`. Maintenance is seeded too: open
`#/library/maintenance?lane=names` and click **Scan the library** once, then move between lanes (the laneless
fixtures include `?lane=dupes` for the inspector sheet). `#/setup?audit-onboarding=1` renders onboarding after it is
done, so the setup screen can be audited without resetting the harness.

**Narrow layout:** the shell switch is `--breakpoint-shell` (56.25rem / 900px). Emulate a phone at **375×812** and
**390×844** (and 320 once) with touch on; check the rail is a drawer, the header still reaches Search, the transfer
strip and selection bar stack, and no route scrolls sideways. At **1280px** the rail, hover-revealed row actions and
trailing-edge panes must be unchanged.

## 3. Dev web + daemon

Login, SSE, real scans:

```bash
just dev-web --scratch-db --scratch-library   # throwaway — agents
# just dev-web                              # default: `.dev/web` sandbox (persistent, still not live install)
```

→ `http://127.0.0.1:5180/` (daemon `6767`, slskd `5030`/`50300`). Override `PORT` / `VITE_PORT` / `SLSKD_PORT` /
`SLSKD_WEB_PORT` if ports clash (one set per worktree — [concurrent-sessions.md](concurrent-sessions.md)).

## Production data is not available to dev

`--real-db` and `--real-library` were removed. Dev always runs on `.dev/<mode>/` (or a scratch folder) and always
files into `.dev` — real downloads are fine, but they never touch the production store or the real library. The
production store is only read once, read-only, to seed a dev copy on first run. Do not reintroduce a flag that
points a dev run at `~/Library/Application Support/...` or at the real music folders.

## Maintenance library seed (rare)

One-off script, not a `just` recipe: `scripts/dev-library-health-demo.sh` (Broadcast fixture under `.dev/health-demo/`). Prefer **dev-web + scratch library** for normal work.

## Completion

Green `check-changed` on web; for visual work, one browser check on audit or scratch dev-web with URL noted.
