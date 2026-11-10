---
title: Run slskd as a native macOS binary instead of a Docker container
type: refactor
status: active
date: 2026-11-10
---

# Run slskd as a native macOS binary instead of a Docker container

## Overview

Replace the `slskd` Docker container with the official native macOS build, supervised by the Electron main
process. Redis stays on Docker for now (separate plan).

This is a **runtime change only**. The slskd HTTP API, the staging folder layout, the database schema and the
`.env` contract all stay the same, so an existing install keeps working and can still roll back to Docker.

## Problem Statement / Motivation

slskd ships a self-contained .NET build for macOS (`slskd-<version>-osx-arm64.zip`, Mach-O arm64, runs on this
machine — verified: `0.26.2.0`). Docker buys nothing for it. It is a Soulseek client that speaks HTTP on
`127.0.0.1:5030`.

Two production incidents on 2026-11-10 were caused by Docker, not by slskd or by the app:

1. **Stale bind mounts after an SMB remount.** `/Volumes/storage` remounted while the container ran; inside the
   container `/app/downloads` became `Bad file descriptor`. Every enqueue then returned `HTTP 500`
   (`slskd_unreachable`), and transfers sat in the remote queue forever. Only `docker restart slskd` fixed it.
2. **Corrupted Docker file-sharing entry.** The restart then failed outright —
   `error while creating mount source path '/host_mnt/Volumes/storage/darksoulseek/slskd/downloads':
   mkdir /host_mnt/Volumes/storage: file exists` — container exit 128. Recovery required quitting and
   relaunching Docker Desktop, i.e. a third-party GUI app.

Neither can happen with a native process: it reads `/Volumes/storage/...` directly. There is no bind mount, no
`host_mnt`, no virtiofs layer, and no image to pull (a few hundred MB of first-run download disappears).

Secondary wins: no Docker Desktop prerequisite for Soulseek, smaller first-run friction, one fewer moving part
in the splash screen's startup sequence.

### Honest scope limit

Docker **remains required for Redis** until that migration lands. So this plan does not remove the Docker
prerequisite from the wizard, it only removes slskd from it. The "one `.app`, no daemon" end state belongs to
the Redis plan. Do not promise otherwise in release notes.

## Proposed Solution

Ship the slskd binary as an app resource (same pattern as `ffmpeg` today), spawn it from the Electron main
process, and supervise it the way `electron/server.ts` already supervises the API child.

```
today                                   after
─────────────────────────────           ─────────────────────────────────
Electron main                           Electron main
 ├── server.js (child)                   ├── server.js        (child, unchanged)
 └── docker compose                      ├── slskd            (child, NEW — native)
      ├── slskd  ──bind──▶ /Volumes/…     └── docker compose
      └── redis                            └── redis          (until Redis plan)
```

### Why the staging layout does not change

`queue-downloads.ts:181` sends `options.destination = stagingDir` where `stagingDirFor()` is
`release-<id>/<batchUUID>` — a **relative** path. slskd resolves it against its downloads directory. In the
container that is `/app/downloads` → host `SLSKD_DOWNLOADS_HOST_DIR`. Natively, `directories.downloads` is the
same host path. **The resulting on-disk path is byte-identical**, so `downloads.staging_dir` rows, `library_files`
rows and any in-flight transfer stay valid. No data migration.

## Technical Approach

### Decisions to confirm before building

| # | Decision | Recommendation | Why |
|---|----------|----------------|-----|
| D1 | Config: generated YAML vs `SLSKD_*` env vars | **Generated YAML** in the data dir | Deterministic, diffable, testable without spawning. The image's env-var mapping is not documented in the example config; verify in the spike, but do not depend on it. |
| D2 | Binary provenance: committed vs fetched at build | **Fetched at build**, checksum-verified | 123 MB does not belong in git. Precedent: `tools/versio` is already a downloaded macOS binary. |
| D3 | Lifetime: does slskd die with the app? | **Outlives the app** (decided 2026-11-10) | Matches today's container behaviour: downloads keep running after `Cmd+Q`. Costs a detached process, a pid file, reattach on launch, and explicit stop. See "Detached supervision" below. |
| D4 | Reuse the container's `/app` state dir? | **Yes** — point native data at `data/slskd` | Keeps slskd's own history and login token; no re-login, no lost transfer list. |
| D5 | Escape hatch for one release | **`DARKSOULSEEK_SLSKD_RUNTIME=native\|docker`** default `native` | An existing install that hits trouble can roll back without a rebuild. Remove after one release. |

### Phase 0 — Spike (½ day, throwaway)

Before writing production code, prove the runtime on this machine with real paths.

- Extract the binary, write a minimal `slskd.yml` pointing `directories.downloads` / `.incomplete` at
  `/Volumes/storage/darksoulseek/slskd/{downloads,incomplete}` and `web.port: 5030`.
- Confirm: it logs in, the existing API key from `.env` is accepted, `POST /transfers/downloads/batches` with
  `destination: release-X/uuid` writes to the expected path, and files land where `library_files` expects.
- Confirm whether `SLSKD_*` env vars bind to config (D1) — record the answer in `docs/plans/slskd-api-notes.md`.
- Kill criterion: if the native build cannot write into the SMB path without a container-uid workaround, stop and
  report before continuing.

### Phase 1 — Ship the binary

- `scripts/fetch-slskd.ts` (new): resolve the pinned version, pick `osx-arm64`/`osx-x64` by `process.arch`,
  download from GitHub releases, verify SHA-256 against a pinned constant, extract `slskd` to `dist/slskd/`,
  `chmod 0o755`. Idempotent (skip when the checksum already matches).
- Register in `scripts/build-electron.ts` alongside the existing ffmpeg copy, so `yarn build` always produces it.
- `package.json`: `build` gains the fetch step; a `slskd:fetch` script for manual runs.
- `electron-builder.json`: `extraResources` gains `{ "from": "dist/slskd", "to": "slskd" }`.
- `yarn verify:release` gains a gate: the binary exists, is executable, and `--version` answers.

Note on signing: the upstream binary is **adhoc-signed**, not notarized. Inside a signed `.app` this is fine
(`identity` is currently `null`); it becomes a real concern the day notarization is added. Record that.

### Phase 2 — Config generation

- `src/slskd/config-file.ts` (new):
  - `renderSlskdConfig(input)` → YAML text. Pure, unit-testable.
  - `writeSlskdConfig(dataDir, input)` → writes `<dataDir>/data/slskd/slskd.yml`, mode `0o600`.
  - Inputs come from the same values the wizard already writes to `.env`: `SLSKD_SLSK_USERNAME`,
    `SLSKD_SLSK_PASSWORD`, `SLSKD_API_KEY`, `SLSKD_DOWNLOADS_HOST_DIR`, `SLSKD_INCOMPLETE_HOST_DIR`, listen port
    `50300`.
  - Keys: `soulseek.username/password/listen_port`, `directories.downloads/incomplete`,
    `web.port: 5030`, `web.authentication.api_keys.<name>: <key>`, `web.authentication.disabled: false`.
- Config is **regenerated on every boot** from `.env` + settings, so the wizard's existing "write .env then
  restart" flow keeps working unchanged.
- Guard: never write a config with an empty password or API key — fail loudly at boot instead.

### Phase 3 — Supervise the process

- `electron/slskd.ts` (new), modelled on `electron/server.ts`:
  - `startSlskd()` → `spawn(binary, ["--config", configPath, "--app-dir", dataDir], { stdio: ["ignore","pipe","pipe"] })`.
  - `stopSlskd()`, `isSlskdRunning()`, `pollSlskdHealth(url, key, timeoutMs)` (reuse the shape of `pollHealth`).
  - Restart-on-unexpected-exit with backoff, capped; a crash loop surfaces on the splash rather than spinning.
- `electron/main.ts` `boot()`: run `startSlskd()` **before** `pollHealth(serverUrl)`, in the same
  `Promise.all` slot `dockerTask` occupies today. Splash text `"Checking Docker…"` → `"Starting Soulseek…"`.
- `electron/paths.ts`: add `slskdBinary()`, `slskdConfigFile()`, `slskdDataDir()`.

#### Detached supervision (from decision D3 — slskd outlives the app)

Because slskd must keep downloading after `Cmd+Q`, `spawn` needs `detached: true` and `stdio: "ignore"`, and the
child must not be torn down by `before-quit`. That is not enough on its own — three things follow:

1. **Pid file + reattach.** Write `<dataDir>/.slskd.pid` on start (reuse the `readPid`/`isAlive`/`killStale`
   shape from `electron/server.ts`, including its "only signal a pid we recognise" guard). On boot: if that pid
   is alive **and** `/api/v0/server` answers with our API key, reattach instead of spawning a second instance.
   Bind failure on port 5030 is the failure mode to avoid, so liveness is confirmed by the health probe, not by
   the pid alone.
2. **Stale pid after a crash or reboot.** A pid file whose process is gone, or whose pid now belongs to something
   else, must be treated as "not running". The existing `isAlive` check plus the API probe covers both.
3. **Explicit stop.** Quitting no longer stops Soulssek, so there must be a way to stop it: tray menu item
   ("Stop Soulseek engine") calling `stopSlskd()`, and the uninstall/danger-zone path
   (`src/maintenance/stop-automation.ts` already exists for the containers — extend it).

Startup ordering also changes: `pollHealth(/api/health)` may now find slskd already running from a previous
session, so the splash must not block on a login it does not need. Probe first, spawn only if absent.

### Phase 4 — Migrate existing installs (the compatibility requirement)

This is the part that must not break a running install. Runs once, at boot, before `startSlskd()`.

`src/slskd/runtime-migration.ts` (new):

1. **Detect a Docker-era install.** True when any of: `docker compose ps` reports a running `slskd` service;
   or `<dataDir>/.slskd-runtime` is absent and `SLSKD_STATE_HOST_DIR` is set in `.env`.
2. **If a container is running, stop it** (`docker compose stop slskd`) and wait for the port to free. Two
   slskd processes on `5030` is a bind failure, so this is not optional.
3. **Write `<dataDir>/.slskd-runtime` = `native`** (the marker makes steps 1–2 one-shot).
4. **Never delete anything.** The container definition, the image and `docker-compose.yml` stay on disk, so
   `DARKSOULSEEK_SLSKD_RUNTIME=docker` + `docker compose up -d slskd` is a complete rollback.
5. **Idempotent and quiet.** Already migrated → no-op, no log. Docker not installed at all → skip detection
   entirely (a fresh install must not shell out to a missing binary).

Failure handling: if `startSlskd()` cannot bind because something still holds `5030`, log one activity line naming
the cause and show it on the splash. Do not silently fall back to Docker — a half-migrated install is worse than a
clear error.

### Phase 5 — Remove the Docker path for slskd

- `electron/docker.ts`: drop `startStack`/`stackIsRunning` for the slskd service; keep the Redis service. Rename to
  reflect that it now only manages Redis.
- `src/onboarding/prerequisites.ts`: the `image` check (`docker pull slskd/slskd`, the ~100-line pull-progress
  parser `readPullLine`/`startImagePull`/`stopImagePull`) is **deleted**, together with its state machine. Keep
  the `docker` and `daemon` checks — Redis still needs them.
- `src/onboarding/setup.ts`: `startContainers` no longer runs `compose up` for slskd; it writes `.env`, generates
  `slskd.yml`, and probes the key. The `--force-recreate slskd` retry becomes an API-key regeneration + process
  restart.
- `docker-compose.yml`: keep the `slskd` service in a `profiles: ["docker-slskd"]` block so the escape hatch and
  contributors still work, without `up -d` starting it.
- `web/src/components/SetupWizard.vue:249`: copy still says "Docker is the one piece you install yourself" — true
  for Redis, so soften it rather than delete it. Remove the pull progress bar and `isPullPending` gate.
- Docs: `README.md`, `AGENTS.md` commands block (`docker compose up -d` → note Redis only), Help copy.

## Acceptance Criteria

### Functional

- [ ] A **fresh** install (no Docker slskd container ever) completes the wizard and downloads an album.
- [ ] An **existing Docker-era install** upgrades with no manual step: at boot the container is stopped, native
      slskd starts, the existing API key is accepted, and the in-flight transfers resume.
- [ ] `docker compose stop slskd` → `yarn dist:mac` → install → launch: no `host_mnt` error, downloads work.
- [ ] SMB remount while running: killing and relaunching only the app restores downloads — **no Docker restart
      required**. (This is the regression that motivated the change.)
- [ ] `DARKSOULSEEK_SLSKD_RUNTIME=docker` still starts the container and works.
- [ ] Existing `downloads.staging_dir` / `library_files` rows remain valid; no re-download of finished albums.

### Non-functional

- [ ] Splash reaches `/api/health` in under 15 s on a warm start (slskd login is the slow part; measure it).
- [ ] No orphaned `slskd` process after a **crash** of the app (`pgrep -f slskd` still one, reattachable).
- [ ] After `Cmd+Q`, slskd **keeps running** and a relaunch reattaches to it without spawning a second instance
      (assert exactly one `slskd` process and no port-5030 bind error).
- [ ] "Stop Soulseek engine" in the tray ends the process and the pid file is cleared.
- [ ] `yarn test:critical` and `yarn typecheck` pass.
- [ ] `yarn verify:release` fails loudly if the binary is missing, non-executable, or wrong-arch.

### Quality gates

- [ ] Unit tests: `renderSlskdConfig` (paths with spaces, quoting, empty-key rejection).
- [ ] Migration test: fake `docker compose ps` output → asserts `stop` was called exactly once and the marker
      written; second run is a no-op.
- [ ] Version-pin test: pinned SHA-256 and version constants match the fetch script.

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Native slskd cannot write to the SMB share (uid/permissions differ from the container's `PUID`) | Medium | Phase 0 spike runs before any production code; kill criterion documented |
| adhoc-signed binary blocked by Gatekeeper on another Mac | Low today | Fine inside an unsigned `.app`; flagged for the notarization plan |
| +123 MB app size (zip 147 MB → ~210 MB) | Certain | Accepted; could later ship a `.tar.zst` and decompress on first run |
| `SLSKD_*` env vars do not bind (D1) | Low | Plan generates YAML and does not depend on env binding |
| Users rely on containers outliving a quit | Medium | D3 keeps that behaviour (detached daemon + reattach); the risk moves to stale-pid handling, covered by the API-probe check |
| Orphaned slskd after an app crash, no way to stop it | Medium | Pid file + `killStale` guard + tray "Stop Soulseek engine" |
| Two slskd instances fight for port 5030 during migration | Medium | Phase 4 step 2 stops the container and waits for the port; failure is surfaced, not silent |

## Dependencies & Prerequisites

- `slskd` release `0.26.2` (or newer) with an `osx-arm64` asset — confirmed present.
- Docker stays installed for Redis. **The wizard's Docker prerequisite is not removed by this plan.**
- Electron `spawn` of a packaged resource: same mechanism `server.ts` already uses for `server.js`.

## Rollback

1. `DARKSOULSEEK_SLSKD_RUNTIME=docker` in `<dataDir>/.env`.
2. `docker compose --profile docker-slskd up -d slskd`.
3. Delete `<dataDir>/.slskd-runtime` so detection runs again.

No database change, so rollback needs no migration.

## Future Considerations

- Redis migration (separate plan) is what finally removes Docker; it should reuse the supervision pattern
  established here.
- Once both land: a single `.app` with zero external dependencies. That is the real target.
- Notarization later requires signing the nested slskd binary.

## References & Research

### Internal

- `electron/server.ts` — the child-process supervision pattern to copy (pid file, `pollHealth`, `restartServer`).
- `electron/main.ts:143-194` — `boot()`, `dockerTask`, the `Promise.all` to restructure.
- `scripts/build-electron.ts:19-21` — the ffmpeg resource-copy precedent.
- `src/downloads/queue-downloads.ts:68,181` — `stagingDirFor` and the relative `destination` that makes the
  layout migration-free.
- `docker-compose.yml` — the slskd service to keep behind a profile.
- `src/onboarding/prerequisites.ts:110-149` — the image-pull state machine to delete.
- `docs/brainstorms/2026-11-10-library-volume-unmount-brainstorm.md` — the infrastructure-pause principle this
  follows ("Is the dependency up?" before "is the file missing?").

### External

- slskd releases (verified on this machine): `slskd-0.26.2-osx-arm64.zip`, `Mach-O 64-bit executable arm64`,
  `0.26.2.0 (0.26.2.0+e472ecd7)`, adhoc-signed.
- `config/slskd.example.yml` from the release — `directories.downloads/incomplete`, `web.port`,
  `web.authentication.api_keys`.

### Related

- `docs/plans/2026-11-10-fix-volume-offline-paths-gate-plan.md` — the app-side outage handling that made this
  failure survivable but noisy.
