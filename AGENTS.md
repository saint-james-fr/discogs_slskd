# AGENTS.md

Read this before changing anything. The README explains *how to run it*; this file explains *what will break*.

**Working under `rebuild/`?** That is the Rust + Tauri + Vue rebuild; read `rebuild/AGENTS.md` instead. This file is about today's Node app.

## Commands

```bash
nvm use             # Node 26 (.nvmrc). Yarn 1 refuses any other major.
yarn install        # yarn, not npm
yarn test           # vitest. No external services needed: the store is SQLite.
yarn test:critical  # import → search → download integration. Run before commit.
yarn typecheck      # tsc + vue-tsc. Run before you say done.
yarn scratch        # throwaway app on :3311 (API :3310) with a fake slskd and its own DB. Use this, not the live app.
yarn hooks:install  # optional: git pre-commit runs test:critical + typecheck
yarn dev            # no-op: the rebuild is the app now. See rebuild/AGENTS.md.
yarn dev:legacy     # the legacy server :3000 + vite :5173. Uses the real data/ and .env — see the scratch rule.
yarn build          # bumps version via versio (local tags), writes build-info, bundles app.
yarn verify:release # test:critical + typecheck + bundle build + packaged-server boot smoke (run before dist).
yarn dist:mac       # verify is not automatic here — run verify:release first unless using dist:mac:archive.
yarn dist:mac:archive # verify:release, dist:mac, verify app in release/mac-arm64, sync zip to Drive.
yarn dist:win       # Windows payload (cross-built x64), verify, package, boot check, sync zip to Drive.
yarn build:all      # both archives, mac first, Drive upload, then install:mac.
yarn install:mac    # copy release/mac-arm64 into /Applications (also run at end of build:all).
```

Packaging needs [versio](https://github.com/chaaz/versio) on PATH or `tools/versio` (downloaded macOS binary from releases). Each `yarn build` patches `package.json`, moves `versio-prev`, and tags the commit locally—no push.

**Before any release handoff:** run `yarn verify:release` and, after `dist:mac`, `yarn verify:packaged-boot --app release/mac-arm64/darksoulseek.app`. `dist:mac:archive` runs both. Do not install or upload until they pass.

**Two binaries are per-target, and each lives in its own `dist/` folder.** `dist/slskd-<target>/` and
`dist/ffmpeg-<target>/`, because a shared folder is whichever platform built last — a Mach-O ffmpeg inside the
Windows zip builds fine and breaks on the user's machine. `scripts/verify-release-target.ts` gates on the magic
number, so a cross-platform mix-up fails the build rather than the user. Adding a platform means a target in
`fetch-slskd.ts`, a `fetch-ffmpeg-*` path, and an `electron-builder.<platform>.json` that appends its two
`extraResources` entries to the shared base config.

`yarn test` needs nothing running. The live stream, download telemetry and peer clocks are SQLite tables in the same process, so no daemon has to be up.

## The one invariant that is not obvious

**Acquisition rank** (coverage → tier, not tier alone) drives bulk download, resolution rank-1, contested top, and modal `recommendation`. Legacy tier-first `compareRankable` still applies without a stored tracklist.

**Every SQL write must announce itself.** The browser has no polling; it listens on one socket and the server pushes what changed. A write that skips the emit is invisible until the user reloads.

- After any `INSERT`/`UPDATE`/`DELETE` on `releases`, `downloads`, `searches`, `candidates`, `batches`, `batch_releases`, `library_files` or `activity_log`, call `emitChange(...)` from `src/live/events.ts`.
- **Emit after the transaction commits**, never inside `withTransaction`. A listener must not see a change that is later rolled back.
- Emit **once per logical change**, not per statement. A settle that writes five rows emits one `release` event.
- `logActivity` emits its own `activity` event. Do not emit a second one for the log line.
- Never add `setInterval`/`useIntervalFn` polling for data the socket already delivers. Add an event instead.

Full rule: `.cursor/rules/live-updates-events.mdc`.

### Volume / folder offline

Before poll-time code marks a download **failed** because a file path is missing, `readVolumeReachability` must be OK (`src/downloads/volume-reachability.ts`). If any configured root (downloads, incomplete, library) is unreadable, do not run `coverCompletedRows`, `settleRelease`, or `failOverRelease` from `pollDownloads`; block new queues with `requireReachableVolumes`. On recovery (or startup `recover()` when paths are readable), run `healVolumeOutage` — same spirit as pausing the telemetry writer when the store cannot be written.

**slskd batch 404:** `getBatch` 404 is debounced (`batch-404-debounce.ts`, 3 polls) before rows get `This transfer was lost`; a successful fetch clears the counter.

## Layers

```
web/src/          Vue 3, script setup, Composition API
src/app.ts        Fastify routes (no ORM; node:sqlite prepared statements)
src/<domain>/     One folder per capability; each owns its SQL
src/db/schema.ts  Schema + startup repairs, runs on every boot
src/live/         SQLite journal -> WebSocket
tests/            Vitest; `yarn test:critical` — see tests/README.md; fakes in tests/helpers/
```

Dependencies flow one way: `web` may import **types** from `src`, never runtime code. `src/app.ts` takes its collaborators through `BuildAppOptions` so tests inject fakes (`fake-slskd.ts`, `memory-telemetry.ts`, `memory-clock.ts`).

- **`node:sqlite` only.** `DatabaseSync`, synchronous, prepared statements. No ORM, no async DB layer. **Schema** still uses `CREATE TABLE IF NOT EXISTS` plus idempotent `ALTER TABLE` guarded by `PRAGMA table_info`. **Install upgrades** use version-gated scripts in `src/migrations/` (ledger: `migration-state.json` in the data dir).
- **SQLite is the only store.** Offline-peer skips (`peer_skips`), download telemetry (`download_telemetry`) and the live-event journal (`live_events`) are tables in `app.db`; there is no external daemon. The journal trims every 100 inserts, not on each one — see `scripts/bench-live-events-options.ts`.
- **slskd is the only network dependency that matters.** Every call goes through `src/slskd/client.ts` so tests can substitute `fake-slskd.ts`. Never `fetch` slskd from a route or a component.

## Conventions this codebase enforces

- `const` arrow functions, named exports. No `enum` (use `as const` maps), no `interface` for non-class shapes (use `type`).
- Imports at the top of the module. No inline imports.
- `switch` over a union ends in a `default` with a `never` check.
- Settings live in the `settings` table (`key`/`value` TEXT), read fresh at use time — see `src/settings/*.ts`. Read the row every time rather than capturing it at boot, so a change applies without a restart. Follow `match-settings.ts` as the template.
- `.env` holds what the engine and the server need at process start. Everything else can move to `settings`. `src/config.ts` is the single reader of `process.env`.

## The library can be a network share

`LIBRARY_DIR` and the slskd folders are often an SMB mount, where one `stat` or `readdir` costs 20 ms on a good minute and a full second on a bad one. Anything that touches those paths on a request path or a poll tick must:

- **Leave the thread.** `node:fs/promises`, not `readdirSync`/`existsSync`/`statSync`. A synchronous call parks the event loop, and every HTTP request waits with it. A `sample` during a stall showed 81% of samples inside `fs::ExistsSync`.
- **Bound its concurrency.** This is the part that bites. Making a fan-out async is not enough and can be *worse*: the sync version was serial by accident, so converting it to unbounded `Promise.all` queued hundreds of stats and made a slow share slower than before (4 of 120 health probes blocked, against 0 of 120 for the serial original). Use a small fixed limit — see `EXISTS_CONCURRENCY` in `src/downloads/disk-guard.ts`.
- **Take a cached answer** where a few seconds of staleness is harmless — `defaultPathExists` remembers both hits and misses, and `missingFileShouldFail` gives a volume 2 minutes before a row is called lost.

When you make a function async, grep every caller. Nine call sites in this codebase silently dropped the promise after `settleRelease` and `removeIfEmpty` changed shape, including a `guard()` that let a queue run on a full disk. `tsc` does not flag a floating promise.

## Testing

- 15 test files read `tests/fixtures/collection.csv`, a trimmed Discogs export. Assert on **properties** of that file (counts derived from parsing it), not on literal row counts — hardcoded numbers break the moment the fixture is trimmed.
- Tests that need a big collection seed their own rows rather than assuming the fixture is large.
- Tests run in parallel. Nothing is shared between files except the fixtures, so there is no dedicated serial project any more.
- A route test builds the app with `buildApp(db, { config, telemetry })` and calls `app.inject` — no real network, no real server.

## Do not

- Do not commit `.env`, `*.csv` at the repo root, or `data/`. Only `tests/fixtures/*.csv` is exempt.
- Do not send the slskd API key or a Discogs token to the browser. `GET /api/settings` returns booleans (`slskdConfigured`, `discogsConfigured`) for this reason.
- Do not make the server bind beyond `127.0.0.1` by default; it has no authentication.
