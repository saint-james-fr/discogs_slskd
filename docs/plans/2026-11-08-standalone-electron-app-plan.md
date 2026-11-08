---
title: "feat: Standalone Electron app (inner circle)"
type: feat
status: active
date: 2026-11-08
---

# feat: Standalone Electron app (inner circle)

## Overview

Ship **Discogs → Soulseek** as a **double-click macOS app** for friends and family. The existing **browser UI + setup wizard + Fastify server** stay as-is; Electron only **starts prerequisites**, **spawns the server**, and **opens a window** to `http://127.0.0.1:<port>`.

**Distribution:** unsigned `.zip` / `.app` — no code signing, notarization, or auto-update in v1.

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

## Non-goals (v1)

- Code signing, notarization, Sparkle/electron-updater
- Windows / Linux installers
- Running slskd without Docker (native .NET slskd is a later bet)
- Public bind beyond `127.0.0.1` or adding authentication
- Dropping Redis (Compose keeps `redis` service)

## Target UX

1. User installs **Docker Desktop** (or OrbStack) once.
2. User unzips **Discogs Slskd.app** into Applications (or anywhere).
3. First launch: Electron checks Docker → `docker compose up -d` → starts API → window opens **`/setup`** when needed.
4. **Quit** stops the API child process; **slskd and Redis keep running** by default so downloads continue.
5. **Update:** user replaces the `.app` with a newer build — **no import step**, data unchanged.

## Architecture

```
Discogs Slskd.app (Electron main, TypeScript)
  │  spawn + env (DISCOGS_SLSKD_DATA)
  ▼
Fastify + dist/web (child Node process, bundled)
  │  SQLite, settings, wizard writes .env under data dir
  │  WebSocket live updates ← Redis stream
  ▼
docker compose (from app Resources)
  ├── redis  (named volume discogsslskd_redis-data)
  └── slskd  (bind: data/slskd, downloads, incomplete)
```

**Renderer:** load **`win.loadURL(http://127.0.0.1:PORT)`** — do not embed Vue in Electron; one UI build, same WebSocket behaviour as today.

**Suggested `electron/` layout:**

```
electron/
  main.ts       # app lifecycle, window
  preload.ts    # minimal; extend later (openExternal, reveal path)
  paths.ts      # bundle Resources vs DISCOGS_SLSKD_DATA
  docker.ts     # compose up, health, --remove-orphans (never -v)
  server.ts     # spawn/kill API child, PID file
```

## Data layout (reinstall anchor)

All **writes** go under a fixed data directory — never into the `.app` bundle.

```text
~/Library/Application Support/DiscogsSlskd/    # SACRED — never wiped on upgrade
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
Discogs Slskd.app/Contents/Resources/
  docker-compose.yml        # template; paths point at DISCOGS_SLSKD_DATA + user dirs
  server/                   # dist/server (compiled JS)
  web/                      # dist/web
  node/                     # pinned Node binary for child process (not Electron’s Node in-process)
```

**Environment:**

| Variable | Set by | Purpose |
| --- | --- | --- |
| `DISCOGS_SLSKD_DATA` | Electron main | Root for db, `.env`, `data/slskd`, logs |
| `COMPOSE_PROJECT_NAME` | Electron / compose | Fixed `discogsslskd` — one stack across upgrades |
| `APP_PORT` | Default in bundled builds | e.g. `3847` (avoid dev 3000 / 5173) |

Server and `loadConfig` must read paths from `DISCOGS_SLSKD_DATA` instead of `process.cwd()` for db and `.env`. Setup’s `repoRoot` becomes **bundle Resources** (compose file) plus **data dir** for writes — extend `BuildAppOptions` / `applySetup` accordingly.

## Reinstall / upgrade contract

> **Upgrade replaces code in the bundle and recycles containers; it never destroys `DISCOGS_SLSKD_DATA`, user media paths, or Compose volumes.**

### What each reinstall **replaces**

| Replace | Do not touch |
| --- | --- |
| Previous `.app` in Applications (user drag-drops new version) | Everything under `DISCOGS_SLSKD_DATA` |
| Bundled server, web, compose **template**, bundled Node | User download / incomplete / library directories |
| Stale containers from the same `COMPOSE_PROJECT_NAME` (orphans) | Docker volume `discogsslskd_redis-data` |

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

- `env_file`: `$DISCOGS_SLSKD_DATA/.env`
- Volumes: absolute host paths for `data/slskd`, downloads, incomplete from `.env` / settings
- Ports: keep current model — `50300` published for Soulseek; Redis on `127.0.0.1:6380`
- `restart: unless-stopped` unchanged
- Project name: **`discogsslskd`** always

## Implementation phases

### Phase 0 — Decisions (done)

- [x] Electron shell (TypeScript)
- [x] Inner circle, unsigned
- [x] Docker retains slskd + Redis
- [x] Reinstall cleans bundle + orphans, preserves data dir and volumes

### Phase 1 — `DISCOGS_SLSKD_DATA` (blocker)

- [ ] `config.ts` / `server.ts`: resolve `dbPath`, `.env` load, slskd data paths from `DISCOGS_SLSKD_DATA`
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
- [ ] Quit: SIGTERM child; leave containers running
- [ ] `electron:dev` with `DISCOGS_SLSKD_DATA` pointing at temp or dev data dir so git root dev still works

### Phase 4 — Bundle & release

- [ ] `extraResources`: compose, `dist/web`, `dist/server`, Node binary
- [ ] `yarn dist:mac` → `release/Discogs Slskd.app` + zip
- [ ] **USER.md**: Docker, unzip, Gatekeeper, port 50300 pointer to wizard/README

### Phase 5 — Polish (optional)

- [ ] Splash: “Starting Docker… / Waiting for server…”
- [ ] Tray: Open, Restart server, Reveal data folder
- [ ] Settings: “Stop containers on quit”
- [ ] Auto-update, Windows, native slskd — only if inner circle outgrows manual zip

## Testing checklist

- [ ] Fresh Mac user path: no repo clone; only Docker + app
- [ ] Upgrade: v1 data dir → v2 `.app` → same collection, settings, slskd login
- [ ] Re-run wizard does not clobber account without confirm (existing behaviour)
- [ ] `yarn test` unchanged for CI; optional integration test for path resolution with `DISCOGS_SLSKD_DATA` in temp dir
- [ ] Dev workflow: `yarn dev` still works when `DISCOGS_SLSKD_DATA` unset (falls back to repo cwd for contributors)

## Risks

| Risk | Mitigation |
| --- | --- |
| Data written into bundle | Phase 1 blocker; all paths from env |
| Accidental `compose down -v` | Never in main startup; factory wipe only |
| Two stacks after rename | Fixed `COMPOSE_PROJECT_NAME` |
| Electron Node vs server Node | Separate child `node` in Resources |
| Gatekeeper | USER.md for inner circle |

## Docs split (when shipping)

- **README.md** — contributors (Node 26, yarn, tests)
- **USER.md** — install, update, Docker, port forward, troubleshooting

## One-line implementer invariant

**Replace the app, not the library.**
