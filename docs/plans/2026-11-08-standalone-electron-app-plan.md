---
title: "feat: Standalone Electron app (inner circle)"
type: feat
status: active
date: 2026-11-08
---

# feat: Standalone Electron app (inner circle)

## Overview

Ship **darksoulseek** (Discogs → Soulseek locally) as a **double-click macOS app** for friends and family. The existing **browser UI + setup wizard + Fastify server** stay as-is; Electron only **starts prerequisites**, **spawns the server**, and **opens a window** to `http://127.0.0.1:<port>`.

**Distribution:** unsigned `.zip` / `.app` — no code signing, notarization, or auto-update in v1.

**Platform:** **macOS first** — menu bar (top bar) is the home for “app is still running”.

**Hard dependencies we cannot hide:** Docker (slskd + Redis), a Soulseek account for slskd, user-chosen download folders, and **inbound TCP 50300** (wizard already explains port forwarding).

## Problem statement

Today setup assumes a **developer workflow**: clone repo, `nvm use`, Yarn 1, `yarn dev`, two ports (Vite + API), files rooted in the repo. Non-developers bounce off before the wizard (which is already good).

## Goals

| Goal | Measure |
| --- | --- |
| One artifact | Unzip → open app — no Node/Yarn/git on the machine |
| One URL | Production API serves `dist/web` on a single localhost port |
| Durable user data | DB, `.env`, slskd state, Docker Redis volume, download paths survive **reinstall** |
| Safe reinstall | Replacing the app **cleans up old install artifacts** without touching sacred data |
| Same product | Wizard, settings, live socket — no duplicate logic in Electron |
| **Background** | Close the window → app **keeps running** (API, batch/download work, slskd); explicit **Quit** only |
| **Menu bar** | Status icon in the **macOS menu bar** while running — Open / Quit without hunting the Dock |

## Non-goals (v1)

- Code signing, notarization, Sparkle/electron-updater
- Windows / Linux installers
- Running slskd without Docker (native .NET slskd is a later bet)
- Public bind beyond `127.0.0.1` or adding authentication
- Dropping Redis (Compose keeps `redis` service)

## Target UX

1. User installs **Docker Desktop** (or OrbStack) once.
2. User unzips **darksoulseek.app** into Applications (or anywhere).
3. First launch: Electron checks Docker → `docker compose up -d` → starts API → window opens **`/setup`** when needed.
4. **Close window (red button)** hides the UI — **does not quit**. API child, polling, and WebSocket-backed work continue; slskd/Redis unchanged.
5. **Menu bar:** **darksoulseek** bonfire icon stays in the **top menu bar** while the app is running (window open or hidden).
6. **Reopen:** Menu bar **Open Window…** (primary) or Dock click shows the window again (`loadURL` same localhost port; no server restart if already healthy).
7. **Quit** (menu bar **Quit** or **Cmd+Q**; confirm optional): stops API child only; **slskd and Redis keep running** by default so Soulseek downloads continue after the app exits.
8. **Update:** user replaces the `.app` with a newer build — **no import step**, data unchanged.
9. While “closed”, user may still open `http://127.0.0.1:<port>` in a browser — same server, no second instance.

## Architecture

```
darksoulseek.app (Electron main, TypeScript)
  │  spawn + env (DARKSOULSEEK_DATA)
  ▼
Fastify + dist/web (child Node process, bundled)
  │  SQLite, settings, wizard writes .env under data dir
  │  WebSocket live updates ← Redis stream
  ▼
docker compose (from app Resources)
  ├── redis  (named volume darksoulseek_redis-data)
  └── slskd  (bind: data/slskd, downloads, incomplete)
```

**Renderer:** load **`win.loadURL(http://127.0.0.1:PORT)`** — do not embed Vue in Electron; one UI build, same WebSocket behaviour as today.

**Suggested `electron/` layout:**

```
electron/
  main.ts       # app lifecycle, window, single-instance lock
  tray.ts       # macOS menu bar icon + dropdown (Electron Tray API)
  preload.ts    # minimal; extend later (openExternal, reveal path)
  paths.ts      # bundle Resources vs DARKSOULSEEK_DATA
  docker.ts     # compose up, health, --remove-orphans (never -v)
  server.ts     # spawn/kill API child, PID file
```

## Background lifecycle (macOS)

The app behaves like a **menu bar app with a window**, not a single-window toy. The **menu bar icon is always visible** while the API child is running.

### Branding — darksoulseek

Artwork: user-provided bonfire (`electron/assets/darksoulseek/darksoulseek.png`). Regeneration steps in that folder’s `README.md`.

| Use | File (under `electron/assets/darksoulseek/`) | Notes |
| --- | --- | --- |
| Master | `darksoulseek.png` | Colour bonfire — source of truth |
| Menu bar | `darksoulseek-Template.png`, `darksoulseek-Template@2x.png` | Black silhouette on alpha (22 / 44 px); `tray.setTemplateImage(true)` |
| Electron `Tray` | Load template pair above | `tray.setTitle('')` |
| `.app` / Dock | `darksoulseek.icns` | `electron-builder` `productName: darksoulseek`, `mac.icon: darksoulseek.icns` |
| Browser tab | `web/public/favicon.png` | 32×32 from same master |

### Menu bar (top bar) — v1

| Item | Notes |
| --- | --- |
| **Icon** | **darksoulseek** template PNGs (see above) |
| **Click icon** | Toggle: show/focus main window if hidden; hide if focused (optional — or always open menu on click; pick **toggle window** for fewer clicks) |
| **Menu** | **Open Window**, separator, **Quit darksoulseek** |
| **Tooltip** | “darksoulseek — running” / “… — setup needed” when health says `needsSetup` |
| **Later** | Subtitle lines: slskd connected, active batch count (poll health or lightweight `/api/status`) |

Create the `Tray` on `app.whenReady()` **before** the window is shown so the icon appears even during Docker/server startup (tooltip: “Starting…”).

**Dock:** keep the default Dock icon in v1 (users find the app the first time). Optional v1.1: hide Dock when window is hidden (`app.dock.hide()`) so the menu bar is the only chrome — not required for inner circle.

| User action | Behaviour |
| --- | --- |
| First launch | Menu bar icon → compose up → spawn API → show window |
| Red close button / Cmd+W | **Hide** window (`close` → `preventDefault`, `win.hide()`). **Do not** stop server; **menu bar icon stays** |
| `window-all-closed` | On darwin: **do not** `app.quit()` |
| Menu bar → Open / icon toggle | `show()` + focus window |
| Dock click (no visible window) | Same as Open |
| Second launch while running | **Single instance**: focus hidden window |
| Menu bar → Quit | `app.quit()` → SIGTERM API child → **destroy Tray**; optional setting later: stop compose |
| Login at boot | **Optional v1.1** (`app.setLoginItemSettings`) |

**First-time close:** in-app toast once: “Closing the window keeps searches and downloads running. Use the **menu bar icon** to open again or quit.”

**Server ownership:** Electron main owns the API child for the process lifetime. Hidden window does **not** tear down Fastify, batch runner, or download polling — that already lives server-side (`src/server.ts`).

**Settings mirror (later):** `Quit stops Docker stack` — default **off**, same as today’s “leave slskd up” rule.

## Data layout (reinstall anchor)

All **writes** go under a fixed data directory — never into the `.app` bundle.

```text
~/Library/Application Support/darksoulseek/      # SACRED — never wiped on upgrade
  .env
  app.db                    # or DB_PATH from config
  data/slskd/               # slskd container state bind mount
  logs/
  .install-meta.json        # { appVersion, lastLaunchedAt }
  .server.pid               # child API process owned by this app

# User-chosen (wizard / settings) — NEVER deleted on reinstall
  ~/Soulseek Downloads/...  # downloads, incomplete, library (or custom paths)
```

**Bundle (read-only, replaced on reinstall):**

```text
darksoulseek.app/Contents/Resources/
  docker-compose.yml        # template; paths point at DARKSOULSEEK_DATA + user dirs
  server/                   # dist/server (compiled JS)
  web/                      # dist/web
  node/                     # pinned Node binary for child process (not Electron’s Node in-process)
```

**Environment:**

| Variable | Set by | Purpose |
| --- | --- | --- |
| `DARKSOULSEEK_DATA` | Electron main | Root for db, `.env`, `data/slskd`, logs |
| `COMPOSE_PROJECT_NAME` | Electron / compose | Fixed `darksoulseek` — one stack across upgrades |
| `APP_PORT` | Default in bundled builds | e.g. `3847` (avoid dev 3000 / 5173) |

Server and `loadConfig` must read paths from `DARKSOULSEEK_DATA` instead of `process.cwd()` for db and `.env`. Setup’s `repoRoot` becomes **bundle Resources** (compose file) plus **data dir** for writes — extend `BuildAppOptions` / `applySetup` accordingly.

## Reinstall / upgrade contract

> **Upgrade replaces code in the bundle and recycles containers; it never destroys `DARKSOULSEEK_DATA`, user media paths, or Compose volumes.**

### What each reinstall **replaces**

| Replace | Do not touch |
| --- | --- |
| Previous `.app` in Applications (user drag-drops new version) | Everything under `DARKSOULSEEK_DATA` |
| Bundled server, web, compose **template**, bundled Node | User download / incomplete / library directories |
| Stale containers from the same `COMPOSE_PROJECT_NAME` (orphans) | Docker volume `darksoulseek_redis-data` |

### On launch after version change

1. Read bundle version vs `.install-meta.json`; update meta after successful health check.
2. **Optional tidy** in data dir only: rotate/cap `logs/` — never `.env`, `*.db`, `data/slskd/**`.
3. Docker: `docker compose up -d --remove-orphans` — **never** routine `compose down -v`.
4. Kill **only** the API child recorded in `.server.pid` (scoped to this app); spawn new child from new bundle.
5. **No forced wizard** if already configured (`onboarding_done` + valid slskd `.env`) — same rules as `readOnboardingState` today.
6. One-shot **schema / settings migrations** run from server boot keyed by version — not “delete and re-run setup”.

### Explicit destructive actions (never default)

| Action | When | Effect |
| --- | --- | --- |
| **Reinstall app** (default) | User drops new `.app` | Bundle only; data intact |
| **Reset configuration** | Settings (later) | Wizard + new `.env`; keep DB unless opted in |
| **Factory wipe** | Hidden / confirmed twice | Delete data dir + optional `down -v` |

### Inner-circle Gatekeeper note

Unsigned app: document **right-click → Open** or `xattr -cr` in a short **USER.md** shipped beside the zip.

## API addition

**`GET /api/health`** (for Electron splash / errors):

```json
{
  "ok": true,
  "redis": "up" | "down",
  "slskdReachable": boolean,
  "needsSetup": boolean
}
```

Poll until `ok` before `loadURL`. Wizard can stay the source of truth for Docker/slskd messaging; health is for “server is up”.

## Production build (no tsx in artifact)

| Step | Output |
| --- | --- |
| `yarn build:web` | `dist/web` |
| `yarn build:server` (new) | `dist/server` — compiled ESM from `src/server.ts` entry |
| Electron packages Resources | web + server + compose + node binary |

**Scripts (end state):**

```text
yarn build          # web + server
yarn electron:dev   # electron against local bundle or watch
yarn dist:mac       # unsigned .app / zip in release/
```

Today prod path already exists conceptually: `build:web` + `start` serves `dist/web` from Fastify (`src/server.ts`).

## Docker compose (bundled)

- `env_file`: `$DARKSOULSEEK_DATA/.env`
- Volumes: absolute host paths for `data/slskd`, downloads, incomplete from `.env` / settings
- Ports: keep current model — `50300` published for Soulseek; Redis on `127.0.0.1:6380`
- `restart: unless-stopped` unchanged
- Project name: **`darksoulseek`** always

## Implementation phases

### Phase 0 — Decisions (done)

- [x] Electron shell (TypeScript)
- [x] Inner circle, unsigned
- [x] Docker retains slskd + Redis
- [x] Reinstall cleans bundle + orphans, preserves data dir and volumes
- [x] Close window = background; **Quit** is explicit (menu bar / Cmd+Q)
- [x] macOS **menu bar** icon always on while running
- [x] Branding: **darksoulseek** artwork + templates (`electron/assets/darksoulseek/`)

### Phase 1 — `DARKSOULSEEK_DATA` (blocker)

- [ ] `config.ts` / `server.ts`: resolve `dbPath`, `.env` load, slskd data paths from `DARKSOULSEEK_DATA`
- [ ] `onboarding/setup.ts`: write `.env` and mkdir under data dir; `repoRoot` = bundle Resources, data path separate
- [ ] Grep and fix `process.cwd()` assumptions for production
- [ ] Default bundled `APP_PORT` (e.g. 3847)
- [ ] Document sacred vs tidy paths (shared constant list for Electron + server)

### Phase 2 — Production server build

- [ ] Add `build:server` (tsc or esbuild to `dist/server`)
- [ ] `yarn build` runs web + server
- [ ] `GET /api/health`
- [ ] Verify static + WebSocket on single port

### Phase 2b — Reinstall safety

- [ ] `.install-meta.json` + version on successful health
- [ ] Log rotation only under `logs/`
- [ ] `.server.pid` lifecycle (start/stop on quit)
- [ ] Compose: `up -d --remove-orphans`; document **never** `-v` on upgrade
- [ ] Test: seed data dir → swap bundle → assert db, `.env`, paths, redis volume intact

### Phase 3 — Electron bootstrap

- [ ] Add `electron`, `electron-builder` (or `--dir` only for inner circle)
- [ ] `main.ts` sequence: ensure data dir → Docker check → compose up → spawn server → poll health → `loadURL`
- [ ] **Background:** `close` hides window; `window-all-closed` does not quit on macOS
- [ ] **Menu bar (v1):** `Tray` on ready — template icon, Open + Quit; persists until Quit
- [ ] Icon click or menu **Open**; Dock click still works
- [ ] Bundle `electron/assets/darksoulseek/darksoulseek-Template.png` (+ `@2x`); `setTemplateImage(true)`
- [ ] `electron-builder` → `productName: darksoulseek`, `mac.icon: electron/assets/darksoulseek/darksoulseek.icns`
- [ ] **Single-instance lock** so re-launch focuses instead of spawning a second server
- [ ] **Quit only:** SIGTERM child; leave containers running (unless future setting)
- [ ] One-time “still running in background” hint on first window close
- [ ] `electron:dev` with `DARKSOULSEEK_DATA` pointing at temp or dev data dir so git root dev still works

### Phase 4 — Bundle & release

- [ ] `extraResources`: compose, `dist/web`, `dist/server`, Node binary, `darksoulseek/` (templates + master for rebuilds)
- [ ] `yarn dist:mac` → `release/darksoulseek.app` + zip
- [ ] **USER.md**: Docker, unzip, Gatekeeper, port 50300 pointer to wizard/README

### Phase 5 — Polish (optional)

- [ ] Splash: “Starting Docker… / Waiting for server…”
- [ ] Menu bar: Restart server, Reveal data folder (Open/Quit ship in Phase 3)
- [ ] Optional: hide Dock when window hidden (`app.dock.hide()`)
- [ ] **Open at login** toggle
- [ ] Settings: “Stop containers on quit”
- [ ] Auto-update, Windows, native slskd — only if inner circle outgrows manual zip

## Testing checklist

- [ ] Fresh Mac user path: no repo clone; only Docker + app
- [ ] Upgrade: v1 data dir → v2 `.app` → same collection, settings, slskd login
- [ ] Re-run wizard does not clobber account without confirm (existing behaviour)
- [ ] `yarn test` unchanged for CI; optional integration test for path resolution with `DARKSOULSEEK_DATA` in temp dir
- [ ] Dev workflow: `yarn dev` still works when `DARKSOULSEEK_DATA` unset (falls back to repo cwd for contributors)
- [ ] Close window → batch/download still progresses; reopen window without restart; health stays `ok`
- [ ] Quit from menu bar → Tray gone, API down; browser refresh fails; slskd container still up
- [ ] Menu bar icon visible while window hidden; tooltip updates after health OK
- [ ] Second `.app` launch while backgrounded → one server, window focused

## Risks

| Risk | Mitigation |
| --- | --- |
| Data written into bundle | Phase 1 blocker; all paths from env |
| Accidental `compose down -v` | Never in main startup; factory wipe only |
| Two stacks after rename | Fixed `COMPOSE_PROJECT_NAME` |
| Electron Node vs server Node | Separate child `node` in Resources |
| Gatekeeper | USER.md for inner circle |
| User thinks red button quit | First-close hint + **menu bar icon** always visible while running |
| Orphan API after crash | `.server.pid` + relaunch adopts or replaces stale child |

## Docs split (when shipping)

- **README.md** — contributors (Node 26, yarn, tests)
- **USER.md** — install, update, Docker, port forward, troubleshooting

## One-line implementer invariants

**Replace the app, not the library.**

**Close the window, not the work.**
