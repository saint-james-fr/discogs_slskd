# AGENTS.md

Read this before changing anything. The README explains *how to run it*; this file explains *what will break*.

## Commands

```bash
nvm use             # Node 26 (.nvmrc). Yarn 1 refuses any other major.
yarn install        # yarn, not npm
docker compose up -d            # slskd + Redis. Required before `yarn test`.
yarn test           # ensure-test-redis preflight, then vitest. Needs Redis running.
yarn test:critical  # import → search → download integration. No Redis. Run before commit.
yarn typecheck      # tsc + vue-tsc. Run before you say done.
yarn hooks:install  # optional: git pre-commit runs test:critical + typecheck
yarn dev            # server :3000 + vite :5173. Open 5173.
yarn build          # bumps version via versio (local tags), writes build-info, bundles app.
yarn verify:release # test:critical + typecheck + bundle build + packaged-server boot smoke (run before dist).
yarn dist:mac       # verify is not automatic here — run verify:release first unless using dist:mac:archive.
yarn dist:mac:archive # verify:release, dist:mac, verify app in release/mac-arm64, sync zip to Drive.
```

Packaging needs [versio](https://github.com/chaaz/versio) on PATH or `tools/versio` (downloaded macOS binary from releases). Each `yarn build` patches `package.json`, moves `versio-prev`, and tags the commit locally—no push.

**Before any release handoff:** run `yarn verify:release` and, after `dist:mac`, `yarn verify:packaged-boot --app release/mac-arm64/darksoulseek.app`. `dist:mac:archive` runs both. Do not install or upload until they pass.

`yarn test` without Redis fails in `live-socket`, `live-stream`, `live-events`, `clock-store` and `telemetry-store` — not because you broke something. Start Redis first: `docker compose up -d redis`.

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

Before poll-time code marks a download **failed** because a file path is missing, `readVolumeReachability` must be OK (`src/downloads/volume-reachability.ts`). If any configured root (downloads, incomplete, library) is unreadable, do not run `coverCompletedRows`, `settleRelease`, or `failOverRelease` from `pollDownloads`; block new queues with `requireReachableVolumes`. On recovery (or startup `recover()` when paths are readable), run `healVolumeOutage` — same spirit as Redis `pausedLastPoll` when telemetry is down.

**slskd batch 404:** `getBatch` 404 is debounced (`batch-404-debounce.ts`, 3 polls) before rows get `This transfer was lost`; a successful fetch clears the counter.

## Layers

```
web/src/          Vue 3, script setup, Composition API
src/app.ts        Fastify routes (no ORM; node:sqlite prepared statements)
src/<domain>/     One folder per capability; each owns its SQL
src/db/schema.ts  Schema + startup repairs, runs on every boot
src/live/         Redis stream -> WebSocket
tests/            Vitest, mostly end-to-end through `app.inject`
```

Dependencies flow one way: `web` may import **types** from `src`, never runtime code. `src/app.ts` takes its collaborators through `BuildAppOptions` so tests inject fakes (`fake-slskd.ts`, `memory-telemetry.ts`, `memory-clock.ts`).

- **`node:sqlite` only.** `DatabaseSync`, synchronous, prepared statements. No ORM, no async DB layer. There is no migration framework: `createSchema` uses `CREATE TABLE IF NOT EXISTS`, so a new column needs an idempotent `ALTER TABLE` guarded by a `PRAGMA table_info` check.
- **Redis is state, not cache.** Offline-peer skips, download telemetry and the event stream live there. A Redis outage pauses clocks rather than failing requests; match that behaviour.
- **slskd is the only network dependency that matters.** Every call goes through `src/slskd/client.ts` so tests can substitute `fake-slskd.ts`. Never `fetch` slskd from a route or a component.

## Conventions this codebase enforces

- `const` arrow functions, named exports. No `enum` (use `as const` maps), no `interface` for non-class shapes (use `type`).
- Imports at the top of the module. No inline imports.
- `switch` over a union ends in a `default` with a `never` check.
- Settings live in the `settings` table (`key`/`value` TEXT), read fresh at use time — see `src/settings/*.ts`. Read the row every time rather than capturing it at boot, so a change applies without a restart. Follow `match-settings.ts` as the template.
- Config that Docker Compose needs at container start stays in `.env`. Everything else can move to `settings`. `src/config.ts` is the single reader of `process.env`.

## Testing

- 15 test files read `tests/fixtures/collection.csv`, a trimmed Discogs export. Assert on **properties** of that file (counts derived from parsing it), not on literal row counts — hardcoded numbers break the moment the fixture is trimmed.
- Tests that need a big collection seed their own rows rather than assuming the fixture is large.
- Redis integration tests pin their own logical DB on `localhost:6380` (see `REDIS_TEST_*` in each file). Vitest runs them in a dedicated **redis** project (`vitest.config.ts`) **one file at a time** (`maxWorkers: 1`, `fileParallelism: false`) so parallel file startup does not starve the server. The other tests stay parallel in the **unit** project. `tests/helpers/redis-test.ts` waits for `ready` before `flushdb`.
- A route test builds the app with `buildApp(db, { config, telemetry })` and calls `app.inject` — no real network, no real server.

## Do not

- Do not commit `.env`, `*.csv` at the repo root, or `data/`. Only `tests/fixtures/*.csv` is exempt.
- Do not send the slskd API key or a Discogs token to the browser. `GET /api/settings` returns booleans (`slskdConfigured`, `discogsConfigured`) for this reason.
- Do not make the server bind beyond `127.0.0.1` by default; it has no authentication.
