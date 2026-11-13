# Testing

## Layers

| Layer | Files | What it proves |
|-------|--------|----------------|
| **Critical (pre-commit)** | `critical-paths`, `retry-escalation-pipeline`, `retry-escalation-api` | Import/browse HTTP; retry/escalation service + HTTP with fakes |
| **Service integration** | Most `tests/*.test.ts` | One domain through real SQLite + injected fakes |
| **Route-only** | `views-and-settings`, parts of `bulk-downloads` | Fastify handlers without full slskd |
| **Pure** | `normalize`, `acquire-rank`, `autoRetryDelayMs` | Functions with no I/O |

Run before commit: `yarn test:critical` (no Redis, no live slskd/Discogs).

Full suite: `yarn test`.

## Fakes (`tests/helpers/`)

- **`fake-slskd.ts`** — HTTP server mimicking slskd search + transfers (`albumFor` / `flacFor` responders).
- **`fake-discogs.ts`** — `DiscogsClient` with in-memory tracklists; records `fetchRelease` calls.
- **`retry-harness.ts`** — Production-shaped stack: download poll, auto-retry exhaust → escalation, bulk work with Discogs prefetch, batch `afterReleaseSearch`.

Inject fakes via `BuildAppOptions`; never hit the network in tests.

## Hot paths (retry / search / download)

| Goal | Service test | HTTP test |
|------|----------------|-------------|
| Auto-retry skips attempt when peer offline | `retry-escalation-pipeline` | — |
| Exhaust → tracklist → hunt → missing tracks | `retry-escalation-pipeline` | `retry-escalation-api` (poll path) |
| Bulk lane `searched_no_match` + Discogs | `retry-escalation-pipeline` | `POST /api/retry/lane` |
| Bulk / single retry redownload | `bulk-downloads` | `POST /api/retry`, `POST /api/releases/:id/retry` |
| Startup repairs (interval + escalation lock) | pipeline | `runDownloadStartupRepairs` in api suite |
| Import → search → queue → library | `critical-paths` | — |

## Conventions

- Fixture CSV: `tests/fixtures/collection.csv`; assert on **properties** derived from parsing, not hardcoded row counts.
- After batch/search work: drain runner queue or call `bulkWork.drainForTests()` before closing DB (avoids async log writes on a closed DB).
- Route tests use `app.inject`; slskd tests use `createSlskdClient({ baseUrl: fake.baseUrl })`, not raw `fetch` to slskd.
