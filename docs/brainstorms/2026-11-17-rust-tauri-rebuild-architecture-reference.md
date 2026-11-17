---
date: 2026-11-17
topic: rust-tauri-rebuild-architecture
parent: 2026-11-17-rust-tauri-rebuild-brainstorm.md
status: draft
---

# Architecture reference (current codebase)

Companion to [`2026-11-17-rust-tauri-rebuild-brainstorm.md`](./2026-11-17-rust-tauri-rebuild-brainstorm.md). Describes **how darksoulseek works today** so the Rust/Tauri rebuild can preserve behavior. Paths refer to the Node/Electron tree unless noted.

---

## 1. Navigation & URLs

### Primary views

| View | Path | Component (today) | Purpose |
|------|------|-------------------|---------|
| Library | `/` | `App.vue` + list | Collection browse |
| Wantlist | `/wantlist` | same | `?wantlist=1` list API scope |
| Hunt | `/hunt`, `/hunt/queue` | `WaitingView` | Search queue |
| Hunt | `/hunt/transfers` | transfer list in shell | Active downloads |
| Hunt | `/hunt/auto` | `AutoHuntView` | Scoped automation |
| Needs you | `/needs-you`, `/needs-you/:lane` | `NeedsYouView` | Inbox lanes |
| Handling | `/handling` | `HandlingView` | Auto-retry in progress |
| Manual search | `/search` | `ManualSearchView` | Ad-hoc Soulseek search |
| Settings | `/settings` | `SettingsPanel` | Config + maintenance |
| Diagnostics | `/diagnostics` | `DiagnosticsView` | Monitor, doctor entry |
| Statistics | `/stats` | `StatisticsView` | Charts |
| Help | `/help` | `HelpView` | Guidance |
| Setup | `/setup` | `SetupWizard` | First-run wizard |

### Release deep links

| Path | UI |
|------|-----|
| `/release/:id` | `ReleasePanel` (modal/sheet) |
| `/release/:id/compare` | Resolution / compare |
| `/release/:id/missing` | `MissingTracksWorkspace` |

### Legacy redirects (`web/src/route.ts`)

| Legacy | Canonical |
|--------|-----------|
| `/collection` | `/` |
| `/waiting` | `/hunt/queue` |
| `/downloads` | `/hunt/transfers` |
| `/failed` | `/needs-you` (lane chosen from counts) |
| `/manual` | `/search` |
| `/monitor` | `/diagnostics` |

Filters for library lists live in the **query string** (`web/src/query.ts`); list API mirrors those parameters on `GET /api/releases`.

---

## 2. Layered architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  Electron main (electron/main.ts)                               │
│  - spawn/stop bundled slskd                                     │
│  - tray, userData paths, open folder via shell                  │
│  - loads dist/server + dist/web                                 │
└────────────────────────────┬────────────────────────────────────┘
                             │
┌────────────────────────────▼────────────────────────────────────┐
│  Node server (src/server.ts → buildApp in src/app.ts)           │
│  Fastify :127.0.0.1 — REST + static web + WebSocket             │
└────────────────────────────┬────────────────────────────────────┘
                             │
       ┌─────────────────────┼─────────────────────┐
       ▼                     ▼                     ▼
  src/<domain>/         src/live/            src/slskd/client.ts
  SQL + rules           journal + WS         → slskd HTTP
       │                     │
       └──────────┬──────────┘
                  ▼
            SQLite app.db
```

### Dependency rules (`AGENTS.md`)

- `web/` may import **types only** from `src/` (rebuild should replace with generated API types).
- All slskd traffic goes through `src/slskd/client.ts` (tests use `tests/helpers/fake-slskd.ts`).
- All Discogs traffic goes through `src/discogs/client.ts`.
- Route handlers do not embed long-running work; they enqueue into runners/services.

---

## 3. Domain module map

| Folder | Responsibility |
|--------|----------------|
| `src/app.ts` | HTTP routes, query parsing, DTO assembly |
| `src/server.ts` | Boot, wire runners, listen, recover |
| `src/db/` | `openDatabase`, schema, transactions, redis migration reader |
| `src/migrations/` | Version-gated install upgrades (`migration-state.json`) |
| `src/import/` | CSV parse, normalize, upsert |
| `src/discogs/` | Sync collection, wantlist, enrich, tracklist cache |
| `src/releases/` | List/filter, detail, inbox lanes, gap queue, failure reasons, eligibility |
| `src/search/` | Query build, slskd search poll, match, rank, resolution, manual target |
| `src/batches/` | Batch runner, stuck recovery, chunked starts |
| `src/downloads/` | Queue, poll, failover, hedge, settle, auto-retry, telemetry, volume/disk guards |
| `src/bulk/` | Bulk work runner (retry many, download best) |
| `src/library/` | Finalize paths, tags, cover embed, cleanup, root repair |
| `src/auto-hunt/` | Scoped search+download automation |
| `src/gap-scout/` | Idle gap search scheduling |
| `src/gap-incomplete/` | Auto-queue policy after search |
| `src/live/` | `emitChange`, journal, WebSocket |
| `src/monitor/` | Activity log, monitor snapshot, suggestions |
| `src/doctor/` | Diagnostics reports, integrity |
| `src/onboarding/` | Wizard persistence, setup status |
| `src/settings/` | Key/value store readers per concern |
| `src/slskd/` | Client, link monitor, docker migration helpers |
| `src/system/` | Open folder cross-platform |
| `electron/` | Desktop shell |

---

## 4. SQLite schema (entities)

Core tables from `src/db/schema.ts`:

| Table | Role |
|-------|------|
| `imports` | CSV import audit |
| `releases` | Collection row + `status`, `library_path`, failure fields, wantlist flag, etc. |
| `library_files` | Files settled in library |
| `searches` | Search attempts per release |
| `candidates` | Folder-level search results |
| `candidate_files` | Files within a candidate |
| `downloads` | Active/historic transfer rows (`transfer_id`, `state`) |
| `settings` | Key/value app settings |
| `batches` / `batch_releases` | Search batch state + membership |
| `activity_log` | User-visible log (trimmed) |
| `live_events` | WebSocket journal (JSON `change` blob) |
| `download_telemetry` | Speed/progress/stall clocks per download |
| `peer_skips` | Offline skip accrual per username |
| `peer_queue_expiries` | Rank penalty history |
| `bulk_jobs` / `bulk_job_releases` | Bulk retry/download jobs |
| `file_art_cache` | ffmpeg album-art probe cache |

**Note:** Redis was removed as a runtime dependency; telemetry, skips, and live journal are **all SQLite** (see `docs/plans/2026-11-10-refactor-sqlite-replace-redis-plan.md`). README sections that still mention Redis are stale.

---

## 5. Background workers & timers

| Worker | Location | Trigger | Interval / driver |
|--------|----------|---------|-------------------|
| Batch runner | `batches/batch-runner.ts` | API `POST /api/batches`, recover | ~1s search poll per active batch; concurrency from settings |
| Download poll | `downloads/download-service.ts` | `startDownloadPolling` | **3s** (`DOWNLOAD_POLL_MS`) |
| Auto-retry sweep | inside download service poll | timer in poll path | checks due retries |
| Clock ticks | `downloads/clock-store.ts` | `startClockTicks` | advances skip accrual while running |
| Telemetry sweep | `server.ts` | `setInterval` | 1h — drop stale telemetry |
| Log trim | `server.ts` | 30 min | slskd + server logs |
| Bulk runner | `bulk/bulk-work-runner.ts` | API enqueue | paced (`BULK_PACE_MS` between releases) |
| Auto-hunt | `auto-hunt/orchestrator.ts` | settings + batch hooks | event-driven sweeps |
| Gap scout | `gap-scout/scheduler.ts` | batch idle hook | schedules gap searches |
| Link monitor | `downloads/link-check.ts` | download service | slskd reachability flips |
| WebSocket heartbeat | `live/socket.ts` | `setInterval` | ping clients |

### Coupling on batch completion

When a batch finishes a release search, `batch-runner` invokes (from `server.ts` wiring):

1. `finishEscalationAfterSearch` (post-retry re-search path)
2. `autoHunt.onReleaseSearchSettled`
3. `applyIncompleteGapPolicy`
4. On whole batch complete: `autoHunt.maybeSweepDownloads`, `maybeTopUpHunts`, `gapScoutScheduler.maybeIdleTick`, `maybeAutoQueueBacklogTick`

This is the primary **orchestration tangle** to simplify in Rust (event bus or supervisor).

---

## 6. Live updates

### Protocol (`src/live/socket.ts`)

1. Client connects to `GET /api/live` (WebSocket).
2. Client sends JSON `{ "lastId": "<n>" | undefined }`.
3. Server **replays** journal rows with id > lastId, or sends `{ "type": "resync" }` if horizon exceeded.
4. Server pushes `{ "type": "change", "id", "change": LiveChange }`.
5. Heartbeat ping/pong; dead clients terminated.

### Change types (`src/live/events.ts`)

```ts
type LiveChange =
  | { kind: "release"; releaseId: number }
  | { kind: "batch"; batchId: string }
  | { kind: "bulk_job"; jobId: string }
  | { kind: "collection" }
  | { kind: "activity"; activityId: number; releaseId: number | null }
  | { kind: "paths"; reachable: boolean; message: string | null };
```

### Client behavior (`web/src/live/use-live.ts`)

- Maintains `lastId`, refetches release rows / lists on `release` and `collection`.
- On `resync`, refetches visible page data.
- `paths` toggles volume-offline banner.

### Write rule

After **commit** of any mutation to domain tables → `emitChange` once per logical operation. See `.cursor/rules/live-updates-events.mdc`.

---

## 7. HTTP API catalog

Grouped by concern. Methods and paths from `src/app.ts`.

### Health & config

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/health` | Startup status, version |
| GET | `/api/config` | Non-secret runtime config for UI |
| GET | `/api/settings` | Settings DTO; secrets as booleans |
| PUT | `/api/settings` | Patch settings; clears caches where needed |

### Collection & releases

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/releases` | Paginated list, facets, lanes, wantlist scope |
| GET | `/api/releases/:id` | Detail + candidates + downloads |
| GET | `/api/releases/:id/resolution` | Resolution modal payload |
| POST | `/api/releases/:id/tracklist` | Refresh tracklist from Discogs |
| POST | `/api/imports` | CSV body |
| POST | `/api/discogs/sync` | Collection (+ wantlist in same call) |
| POST | `/api/discogs/enrich` | Metadata only |
| DELETE | `/api/releases/:id/wantlist` | Local wantlist remove |
| GET | `/api/inbox/counts` | Needs-you badge |

### Search & batches

| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/releases/:id/search` | Single release |
| POST | `/api/batches` | Filter or id list |
| GET | `/api/batches/:id` | Batch status |
| POST | `/api/batches/:id/cancel` | Cancel batch |
| POST | `/api/batches/cancel-queued` | Drain queued batches |
| POST | `/api/search/remove` | Remove releases from search queue |
| GET | `/api/search-queue` | Queue summary |
| GET | `/api/work-queue` | Search + bulk snapshot |

### Manual search

| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/manual-search` | Run search |
| GET | `/api/manual-search/lookup` | Discogs guess |
| GET | `/api/manual-search/discogs/:id` | Release card |
| GET | `/api/manual-search/recent` | History |

### Downloads & actions

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/downloads` | Active + telemetry |
| POST | `/api/releases/:id/queue` | Queue download |
| POST | `/api/releases/:id/mix` | Multi-candidate mix |
| POST | `/api/releases/:id/queue-gap` | Gap track queue |
| POST | `/api/releases/:id/retry` | Retry release |
| POST | `/api/releases/:id/cancel` | Cancel release transfers |
| POST | `/api/downloads/best` | Bulk download best |
| POST | `/api/retry` | Bulk retry |
| POST | `/api/retry/lane` | Retry whole inbox lane |
| POST | `/api/bulk-jobs/cancel` | Cancel bulk job |

### Incomplete album

| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/releases/:id/dismiss-incomplete-album` | |
| POST | `/api/releases/:id/opt-in-incomplete-album` | |
| GET | `/api/incomplete-album/opt-in-candidates` | |

### Automation

| Method | Path | Notes |
|--------|------|-------|
| GET/PATCH | `/api/auto-hunt` | Read/update auto-hunt |
| GET/PATCH | `/api/gap-scout` | Gap scout settings/status |

### Library maintenance

| Method | Path | Notes |
|--------|------|-------|
| POST | `/api/library/cleanup` | |
| POST/GET | `/api/library/covers` | Start/progress |
| POST/GET | `/api/library/tags` | Start/progress |
| POST | `/api/library/open` | Shell open folder |
| POST | `/api/releases/:id/open` | Open release folder |

### Onboarding & engine

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/onboarding` | Wizard state |
| GET | `/api/onboarding/prerequisites` | |
| POST | `/api/onboarding/pick-folder` | Native dialog |
| POST | `/api/onboarding` | Save steps |
| POST | `/api/onboarding/check` | Connectivity |
| GET/PATCH | `/api/soulseek/sign-in` | Account status |
| GET | `/api/slskd/log` | Tail log |
| GET | `/api/server/log` | Server log |

### Diagnostics & maintenance

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/monitor` | Monitor snapshot |
| GET | `/api/activity/:id` | Single log line |
| GET | `/api/statistics` | Stats page |
| GET | `/api/doctor` | Report |
| GET | `/api/doctor/integrity` | DB checks |
| POST | `/api/doctor/bundle` | Export zip |
| GET | `/api/disk-space` | Free space |
| GET | `/api/maintenance/pending-work` | |
| POST | `/api/maintenance/clear-search-queue` | |
| POST | `/api/maintenance/cancel-all-downloads` | |
| POST | `/api/maintenance/stop-automation` | |
| POST | `/api/maintenance/slskd-reconnect` | |
| POST | `/api/maintenance/slskd-restart-engine` | |
| POST | `/api/maintenance/recover-stuck-searches` | |

### Realtime

| Method | Path | Notes |
|--------|------|-------|
| GET | `/api/live` | WebSocket |

---

## 8. Search → download pipeline (data flow)

```mermaid
sequenceDiagram
  participant UI as Vue UI
  participant API as Fastify
  participant BR as Batch runner
  participant SL as slskd
  participant DB as SQLite
  participant DS as Download service
  participant WS as Live WS

  UI->>API: POST /api/batches or /releases/:id/search
  API->>BR: start batch
  BR->>DB: status searching
  BR->>WS: emit batch/release
  BR->>SL: create search
  loop poll search
    BR->>SL: get results
  end
  BR->>DB: candidates, candidates_found
  BR->>WS: emit release
  UI->>API: GET /api/releases/:id
  UI->>API: POST .../queue
  API->>DS: queue()
  DS->>SL: enqueue transfer
  DS->>DB: downloads queued
  DS->>WS: emit release
  loop every 3s
    DS->>SL: poll transfers
    DS->>DB: telemetry, failover, state
    DS->>WS: emit release
  end
  DS->>DB: settle library_path downloaded
  DS->>WS: emit release
```

### Ranking touchpoints

1. **Search match** — `search/match.ts` filters slskd files by settings.
2. **Candidate rows** — `search/ranked-candidates.ts` orders for UI list.
3. **Acquisition rank** — `search/acquire-rank.ts` drives download best, resolution, contested detection.
4. **Resolution** — `search/resolution.ts` builds compare columns and mix plans.

---

## 9. Failure taxonomy → inbox

`releases/failure-reason.ts` and `failure-kind.ts` classify errors.

- **Download errors** — eligible for auto-retry and Handling view.
- **Search errors** — `search_failed` lane; user edits query.
- **Library move** — `library` lane; not fixed by download retry alone.
- **Contested / below floor** — not `failed` status; appear as `candidates_found` with inbox rules.

`releases/inbox-lanes.ts` maps lanes → SQL WHERE clauses. `needsYou` count excludes `searched_no_match` and `handling`.

---

## 10. Action eligibility

`releases/action-eligibility.ts` centralizes when buttons are enabled:

| Action | Typical blockers |
|--------|------------------|
| `hunt` | Busy status, already pending in bulk/search |
| `manual_hunt` | Same + collection flag |
| `retry` | Wrong status, pending bulk retry |
| `download_best` | No candidates, below floor without flag, busy |

UI injects `pendingByKind` from `GET /api/work-queue` via composable context.

---

## 11. Configuration layers

| Layer | Examples | Read when |
|-------|----------|-----------|
| `.env` / process env | `APP_PORT`, `DB_PATH`, slskd URLs, API key, host paths for engine | Process start |
| `settings` table | batch size, concurrency, match mode, auto-retry, tokens | Each use (most) or restart (runtime rebuild) |
| Wizard | Writes env + seeds settings | Once |

`GET /api/settings` never returns raw tokens. UI uses `slskdConfigured`, `discogsConfigured`.

---

## 12. Frontend architecture (today)

| Piece | File(s) | Rebuild note |
|-------|---------|--------------|
| Shell + router logic | `App.vue` (~3k lines) | Split into layout + `vue-router` |
| Route parsing | `route.ts` | Keep semantics; move to router config |
| List query URL sync | `query.ts` | Composable |
| API client | `api.ts` | Keep; generate types from OpenAPI |
| Live socket | `live/use-live.ts` | Pinia store |
| Status copy | `status-labels.ts`, `next-action` server fields | Unchanged |
| Feature views | `components/*View.vue` | Keep markup/CSS; reduce props drilling |

**Visual assets:** `tokens.css`, `shell.css`, `library.css`, `settings.css`, `responsive.css`, `drag-drop.css`.

---

## 13. External dependencies

### slskd

- HTTP API wrapper in `src/slskd/client.ts`.
- Batch search APIs, transfer APIs, peer info — documented in `docs/plans/slskd-api-notes.md`.
- Rate limit 429 → retry with backoff.

### Discogs

- Collection pagination, release detail for tracklists, wantlist endpoint.
- Optional; app runs without (CSV-only mode).

### ffmpeg (bundled)

- Cover embed: `library/cover-art.ts`
- Transcode probe: `search/transcode-check.ts`
- File art cache avoids repeated probes on NAS.

---

## 14. Target mapping (Rust/Tauri)

Use this table when splitting crates:

| Current module | Suggested Rust owner |
|----------------|---------------------|
| `src/db` + `migrations` | `crates/db` |
| `src/search` + `batches` | `crates/workers::search` |
| `src/downloads` | `crates/workers::transfer` |
| `src/bulk` | `crates/workers::bulk` |
| `src/auto-hunt`, `gap-*` | `crates/workers::policy` |
| `src/live` | `crates/live` |
| `src/app.ts` routes | `crates/api` |
| `electron/main` | `app-tauri` |

**Test parity:** Port `tests/critical` scenarios first against `fake-slskd` equivalent.

---

## 15. Suggested parity matrix columns

When you add a spreadsheet or table in a follow-up doc, use columns:

`Story ID | User story | Route(s) | Domain module | Worker | Live event | Critical test | Rust milestone`

Story IDs can mirror section numbers from the main brainstorm doc (§1–§16).