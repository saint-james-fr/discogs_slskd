# Browser verification (agents)

**Static web gate (no browser):** any `web/` touch in `just check-changed` runs **`vue-tsc` + full `yarn lint` + `vitest --changed`** — same lint/types as `just check`, scoped tests only.

Tauri desktop is poor target for Cursor browser tools. Use the **ladder** below — smallest step that can falsify the change.

## Browser automation policy

**Default (agents):** start an **isolated** server — never assume the user’s dev session.

| Mode | Command | Data |
|------|---------|------|
| Mock UI | `just dev-audit` | No DB; port **5273** |
| Real HTTP | `just dev-web --scratch-db --scratch-library` | Temp/scratch store + scratch library; ports **5180** / **6767** |
| Maintenance | `just dev-health-demo` | `.dev/health-demo/` only |

If defaults are busy (another agent or your own server), set **`VITE_PORT`** and **`PORT`** before `dev-web`, or use **audit only** on 5273.

**User’s running server:** use **only** when the user gives an explicit URL **and** says the test server is up / you may use their session. Do not open `127.0.0.1:5180` or `.dev/web` by default — that may be their live dev tree.

**Never:** live Application Support, `--real-db` / `--real-library`, port **3847** (`no-live-app-testing`).

## 1. Vitest (default)

**Use when:** component logic, labels, mutations, error copy, route params.

- Pattern: Testing Library + `mockCommands` from `@/shared/ipc/testing`.
- Runs in **`just check-changed`** for touched tests via `vitest --changed`.

## 2. UI audit harness (mock IPC, real Vue)

**Use when:** layout across routes, tabs, empty states, design tokens, screenshots — **no daemon, no login**.

```bash
just dev-audit
```

Open **`http://127.0.0.1:5273/audit.html#/<route>`** — same hash routes as the app, e.g.:

- `#/library`
- `#/library/maintenance`
- `#/settings`
- `#/release/7`
- `#/transfers`

Entry: `web/audit.html` → `web/src/audit.ts` (seeded IPC handlers; not bundled in production).

**Cursor:** start **`just dev-audit` yourself**, then browser MCP on **5273**. No live data; no Tauri.

## 3. Dev web + daemon (real HTTP, SSE, auth)

**Use when:** login cookie, `/events` SSE, real API errors, proxy, maintenance **scan** against files on disk.

```bash
just dev-web --scratch-db --scratch-library
```

**Agents:** always **`--scratch-db --scratch-library`**. UI **`http://127.0.0.1:5180/`** unless you set `VITE_PORT`; daemon **`6767`** unless you set `PORT`. Script prints URLs on start.

**Library maintenance fixture (heavy):**

```bash
just dev-health-demo
```

→ **`http://127.0.0.1:5180/#/library/maintenance`** (isolated `.dev/health-demo/`, login `admin`/`admin`, seeded Broadcast library). Needs `ffmpeg` + Docker for optional slskd.

**Do not** point at live store unless the user explicitly asked (`--real-db` / `--real-*`). See workspace rule `no-live-app-testing`.

## 4. Desktop scratch

**Use when:** Tauri-only commands (folder picker, native opener), IPC paths not mirrored on the daemon.

```bash
just scratch
```

Peer debug (fake slskd): `curl 127.0.0.1:5279/...` per `AGENTS.md`.

## Choosing

| Change | Verify with |
|--------|-------------|
| One screen / composable | Vitest first; audit URL if layout-heavy |
| New IPC command / DTO | `just bindings` + vitest; audit or dev-web if transport differs |
| SSE / notices / session | dev-web scratch |
| Library scan / file tools | dev-health-demo or dev-web + scratch library |
| Release polish | `just check` then user desktop smoke |

## Completion

- **Vitest-only tasks:** green `just check-changed` on web paths.
- **Browser tasks:** at least one **snapshot or interaction** on audit or dev-web URL that would fail if the bug regressed; say which URL in the PR/summary.