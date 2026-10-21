---
title: "feat: Discogs collection to Soulseek tracker"
type: feat
status: active
date: 2026-10-20
brainstorm: docs/brainstorms/2026-10-20-soulseek-collection-brainstorm.md
---

# feat: Discogs collection to Soulseek tracker

## Overview

A 100% local tool. It imports a Discogs collection CSV, shows the collection as a minimalist list in a browser, and drives a local slskd instance (Docker) through its HTTP API to find and download releases in controlled batches of 25. Progress is stored in a local SQLite file. Re-importing a CSV is idempotent.

Everything is decided in the brainstorm. This plan turns those decisions into phases and checks them against the real CSV and the slskd API.

## Problem Statement / Motivation

- The collection has 2,044 records (2,029 unique `release_id`s). Searching them by hand on Soulseek is slow and loses track of progress.
- There is no record of what was searched, what was found, or what was downloaded.
- Re-exporting the collection from Discogs should not create duplicates or wipe progress.

## Findings From Research

### Local data (`parisgoodrecords-collection-20261020-2011.csv`)

- 2,044 records, CRLF line endings, 13 columns. Header: `Catalog#, Artist, Title, Label, Format, Rating, Released, release_id, CollectionFolder, Date Added, Collection Media Condition, Collection Sleeve Condition, Collection Notes`.
- **15 duplicate `release_id`s** (2,044 rows, 2,029 unique). Identical except `Date Added`, or differing in condition fields for 5 of them. The importer must dedupe on `release_id`.
- Within a duplicate pair, the later row in the file wins for metadata. The condition values for 5 pairs differ, so this rule has to be explicit and tested.
- **173 artists** have a Discogs disambiguation suffix such as `Garage (2)` or `Mirage (23)`. Strip it for matching and folder names.
- **99 "Various" artist** rows. Compilations match on title and catalog number, not artist.
- `Format` describes the physical media (`12"`, `LP, Album`, `7", Single`). It says nothing about files on Soulseek, and there is no track count. A release cannot be checked for completeness from the CSV alone.
- Catalog numbers are not unique (2,018 unique values for 2,044 rows). Use them as a secondary signal only.

### slskd

- Docs ([config](https://github.com/slskd/slskd/blob/master/docs/config.md)) confirm:
  - API calls authenticate with an `X-API-Key` header. Keys are configured with a role and CIDR list. Use a key with the least privilege needed.
  - Swagger UI is served at `/swagger` when `swagger` is enabled. This is the source of truth for endpoint shapes.
  - Incomplete and completed files live in separate directories (`incomplete`, `downloads`). The app must read the downloads directory as seen from the host, which means the Docker volume mapping has to be explicit.
  - `remote_file_management` controls whether the API can delete files. Keep it off.
  - Download completion events exist at `/api/v0/events`, but polling transfers is simpler for a first version.
- I could not confirm the exact search and transfer endpoint paths from source (GitHub code search requires auth, and the controller paths returned 404). **Verifying them against a running slskd is Phase 0, and no client code is written before that.**

## Proposed Solution

### Stack

| Concern | Choice | Why |
| --- | --- | --- |
| Runtime | Node.js 26 + TypeScript | Installed locally (v26.0.0). Verified below |
| Package manager | yarn 1.22 | Your rule |
| Server | Fastify | Small, typed, serves the API and the static UI |
| Database | SQLite via built-in `node:sqlite` (`DatabaseSync`) | No dependency, nothing to install. SQLite 3.53.4 on this machine. Still experimental in Node 26, so the wrapper in `src/db/` isolates its API |
| CSV parsing | `csv-parse` | Handles CRLF and quoted fields |
| Web UI | Vue 3 (script setup) + Vite | Your rule. VueUse for small helpers (`useStorage`, `useDebounceFn`) |
| Tests | Vitest | Fast, TypeScript native |
| Soulseek | slskd in Docker | Chosen in the brainstorm |

Code style rules that apply: `types` not `interface`, const maps instead of `enum`s, named exports, `const` arrow functions.

### Architecture

```
Browser (Vue, 127.0.0.1)
   │  JSON over localhost
   ▼
Local app (Fastify)  ──► SQLite (data/app.db)
   │
   │  HTTP + X-API-Key
   ▼
slskd (Docker, :5030)  ──► Soulseek network
   │
   ▼  downloads dir (volume-mapped)
Local app moves completed folders ──► library/Artist - Title/
```

The app binds to `127.0.0.1` only. The slskd API key never reaches the browser.

### Data Model

```mermaid
erDiagram
    IMPORTS ||--o{ RELEASES : "last_seen_in"
    RELEASES ||--o{ SEARCHES : "has"
    SEARCHES ||--o{ CANDIDATES : "returns"
    CANDIDATES ||--o{ CANDIDATE_FILES : "contains"
    RELEASES ||--o{ DOWNLOADS : "has"

    IMPORTS {
        int id PK
        text filename
        text file_sha256
        text imported_at
        int records_total
        int records_new
        int records_updated
    }
    RELEASES {
        int release_id PK
        text catalog_number
        text artist
        text artist_normalized
        text title
        text label
        text format
        int released_year
        int rating
        text collection_folder
        text date_added
        text media_condition
        text sleeve_condition
        text collection_notes
        text status
        text status_message
        text library_path
        int last_seen_import_id FK
        text updated_at
    }
    SEARCHES {
        int id PK
        int release_id FK
        text slskd_search_id
        text query
        text state
        int response_count
        text started_at
        text finished_at
    }
    CANDIDATES {
        int id PK
        int search_id FK
        int release_id FK
        text peer_username
        text directory
        int file_count
        int total_bytes
        text quality_tier
        int upload_speed
        int free_upload_slots
        int queue_length
        real score
        text match_strength
        int is_chosen
    }
    CANDIDATE_FILES {
        int id PK
        int candidate_id FK
        text remote_filename
        int size
        text extension
        int bit_rate
        int bit_depth
        int sample_rate
        int length
        int is_locked
    }
    DOWNLOADS {
        int id PK
        int release_id FK
        int candidate_file_id FK
        text transfer_id
        text state
        text local_path
        text updated_at
    }
```

`releases.release_id` is the identity. `imports` records every import, which makes re-imports auditable. `SETTINGS` (strict/loose, catalog toggle, batch size, paths) is a key/value table.

### Import Rules (idempotent)

1. Parse with `csv-parse`, CRLF tolerant, header required. Refuse the file if any of the 13 expected headers is missing.
2. Within one file, the **later row wins** for a duplicate `release_id`. Log each collision with a count.
3. For each `release_id`:
   - Not in DB: insert with `status = not_searched`.
   - In DB: update Discogs fields (rating, notes, conditions, label, format, artist, title). **Never change `status`, searches, candidates, downloads, or `library_path`.**
   - Unchanged: no write.
4. A release missing from the new CSV is kept. Nothing is deleted.
5. Each import writes one `imports` row with `records_total`, `records_new`, `records_updated`.

Re-importing the same file must produce `records_new = 0` and `records_updated = 0`.

### Status Machine

Statuses are a `const` map. Allowed transitions:

```
not_searched ──search──► searching ──► candidates_found ──queue──► downloading ──► downloaded
                              │                                        │
                              ├──► no_good_match ──retry──► searching  └──► failed ──retry──► downloading
                              └──► failed ──retry──► searching
```

- `downloaded` is terminal. A re-search is an explicit user action that creates a new search and keeps the old one.
- `downloading` moves to `downloaded` only when **every** file of the chosen candidate has completed. A partial result is `failed`, and retry only re-queues the files that failed.
- Transitions live in one module, and invalid transitions throw. Each `switch` over a status uses a `never` default.

### Matching and Scoring

A release is searched as `"{artist_normalized} {title}"`. Results are grouped by `(peer_username, directory)` into candidates, because an album is a folder, not a file.

**Gate (match strength):**

- **Matching uses the folder path only.** File names are ignored. A single-track folder named after the album (for example `Kraftwerk - Minimum Maximum/Trans Europe Express.flac`) matched the album title in a live search, so file names were removed from matching.
- **Strict (default):** normalized artist AND normalized title must both appear as whole words in the folder path.
- **Loose:** token overlap on the same text, with a threshold (0.8). Tune in tests.
- **Catalog# toggle:** when on, a catalog number found in the folder path adds a bonus to the score. It does **not** replace the artist and title requirement. This is my reading of "additional option". Confirm in the open questions.
- **Ranking:** quality tier first (FLAC, WAV, ALAC, MP3 320, other), then match score, then upload speed, free upload slot, and shortest queue.

Normalization removes the `(n)` suffix, case, punctuation, and `feat.`/`ft.` variants. "Various" artists match on title only.

**Discogs disambiguation suffix:** Discogs appends `(n)` to artist names that collide with another artist, such as `Garage (2)`, `Mirage (23)`, or `Cosmosis (2)`. The number is not part of the name. Strip a trailing ` \(\d+\)$` from the **artist field only**, never from the title (titles can legitimately contain parentheses). The stripping applies in three places:

1. The search query: `Garage Saved By The Bell`, not `Garage (2) Saved By The Bell`
2. The strict and loose match comparisons
3. The library folder name (`library/Garage/Saved By The Bell/`)

Keep the original `(n)` in the DB (`artist`) so the UI can show it. Only `artist_normalized` drops it.

**Quality tier** (a candidate's tier is the tier of the majority of its audio files). Verified in Phase 0 (see `docs/plans/slskd-api-notes.md`):

- `extension` can be an empty string. Derive it from `filename` when empty.
- `bitRate` is `null` for lossless files. Detect lossless from the extension, `bitDepth`, and `sampleRate`. Use `bitRate` only for the MP3 320 kbps tier.
- Files with `isLocked: true` cannot be queued, so exclude them from candidates.


| Tier | Format |
| --- | --- |
| 1 | FLAC |
| 2 | WAV |
| 3 | ALAC |
| 4 | MP3 at 320 kbps |
| 5 | Anything lower |

**Ranking** (after the gate): quality tier ascending, then peer upload speed descending, then free upload slots, then queue length ascending. The best candidate is shown first in the review list.

Peer reliability is not a sort key in v1. Soulseek has no seed ratio.

### Downloads and Library Layout

- Queue the chosen candidate's files through the slskd transfers API. Store one `downloads` row per file.
- Poll transfer state on an interval, and on completion of all files move the folder to `library/Artist - Title/`.
- Folder name: artist with the `(n)` suffix removed, then title, sanitized for the filesystem. If the folder already exists, append ` [release_id]`.
- Move (not copy) within the same filesystem. Across filesystems, copy, verify size, then remove the source.
- Never delete slskd-owned files through the API. `remote_file_management` stays off.

### Batch Search

- The UI selects up to 25 releases (the batch size is a setting).
- Searches run with a concurrency cap of 2 to avoid hammering the network. Each search polls until its state is complete or a timeout passes, then collects responses.
- After each search, delete the search on slskd to keep its state clean.
- Results are scored and stored as candidates. The release becomes `candidates_found` or `no_good_match`.
- **Review first (decided):** nothing is queued without an explicit click on a candidate.

## Technical Considerations

- **Docker path mapping.** slskd writes inside the container. The compose file must mount the host downloads directory and the app must read that host path. This is a setting checked at startup.
- **Local paths (decided, all from env vars in `.env.example`):**

  | Purpose | Env var | Default value | slskd container path |
  | --- | --- | --- | --- |
  | slskd completed downloads | `SLSKD_DOWNLOADS_HOST_DIR` | `/Users/maxencerobinet/Soulseek Downloads/slskd/downloads` | `/app/downloads` |
  | slskd in-progress downloads | `SLSKD_INCOMPLETE_HOST_DIR` | `/Users/maxencerobinet/Soulseek Downloads/slskd/incomplete` | `/app/incomplete` |
  | Library (Artist - Title) | `LIBRARY_DIR` | `/Users/maxencerobinet/Soulseek Downloads/library` | not mounted, app-only |

  The docker-compose file reads the host paths from `.env`, so no path is hard-coded in the repo. The database path is `DB_PATH`.

  The existing `complete/` (28 files) and `downloading/` (1 album) folders are left alone. The app never scans or moves them.
- **API stability.** Pin a slskd image tag, and record the tag and swagger snapshot in the Phase 0 notes.
- **Partial albums.** Without a track count, a folder with 4 of 10 tracks scores the same as a complete one. Show file count and total size in the review list so this is visible.
- **Long-running work.** Searches and transfers are slow. Run them in the server process with a simple job table and status polling. No external queue.
- **Security.** Bind to `127.0.0.1`. Keep the API key in an environment variable, never in the DB or the browser bundle. Keep slskd on a port not exposed to the network.
- **Data safety.** The CSV is read-only. Back up `data/app.db` before any schema migration.

## Implementation Phases

### Phase 0: Spike against a real slskd (no app code yet)

- [ ] Run slskd via Docker with the downloads volume mapped to a host folder
  - Soulseek login via env vars `SLSKD_SLSK_USERNAME` and `SLSKD_SLSK_PASSWORD` (names confirmed in the slskd config reference). The password is set by the user in a local env file, never in chat or in the repo.
  - Web UI credentials are changed on first login, and `SLSKD_API_KEY` is set for the app. Both are secrets.
- [ ] Enable swagger, open `/swagger`, record the exact search, search-results, and transfer endpoints and their request/response shapes
- [ ] Run one real search for a known release, record the response fields (`bitRate`, `bitDepth`, `sampleRate`, `length`, `size`, `isLocked`, `queueLength`, upload speed, free slots)
- [ ] Record the findings in `docs/plans/slskd-api-notes.md`

**Exit criterion:** the endpoints used by the client are confirmed from swagger, and one real search returns the fields the scoring needs.

### Phase 1: Import and storage

- [x] Scaffold the project: `package.json` (yarn, `engines.node` = 26), `tsconfig.json`, Vitest, Fastify. No SQLite dependency: `node:sqlite` is built in
- [x] `src/db/schema.ts` creates the tables above
- [x] `src/import/parse-collection-csv.ts` parses and validates the CSV
- [x] `src/import/upsert-releases.ts` implements the import rules
- [x] `src/import/normalize.ts` strips the `(n)` suffix and normalizes text for matching
- [x] `POST /api/imports` accepts a CSV upload and returns counts

**Tests**

- Importing the real CSV yields **2,029** release rows and 2,044 parsed records
- Importing it twice yields `records_new = 0` and `records_updated = 0` the second time
- Duplicate `release_id`s: exactly one row each, with the later row's condition values
- A modified CSV updates metadata and leaves `status` untouched
- A release missing from a new CSV is still present

### Phase 2: Minimal list UI

- [x] `GET /api/releases` with status filter, text search, and paging
- [x] Vue list with status counts, filter tabs, and row selection (max 25)
- [x] Persisted state across restarts (the DB is the source of truth, not the browser)

**Acceptance:** you can filter by status and decade, see counts, and select any number of rows. Selection has no cap. `BATCH_SIZE` (default 25) is the wave size for searches, not a selection limit.

**Decade filter (added):** `GET /api/releases?decades=1980,1990,unknown`, combinable with status and search. Decade counts ignore the decade filter. Discogs year `0` is stored as unknown.

### Phase 3: slskd client and batch search

- [x] `src/slskd/client.ts` wraps the endpoints confirmed in Phase 0, sends `X-API-Key`, has timeouts, and retries a search start on HTTP 429
- [x] `src/search/build-query.ts`, `src/search/group-candidates.ts`, `src/search/match.ts` (scoring and ranking)
- [x] `src/search/run-release-search.ts` polls until complete, saves candidates, and sets the release status
- [x] `src/batches/batch-runner.ts` runs waves of `BATCH_SIZE` with concurrency `SEARCH_CONCURRENCY`, allows one active batch, and recovers interrupted work on startup
- [x] `POST /api/batches` starts a batch and returns a batch id; `GET /api/batches/:id` reports progress
- [x] Web: "Search selected" starts a batch and polls its progress

**Tests**

- [x] Scoring: FLAC beats MP3 320 even when the MP3 peer is faster
- [x] Strict gate rejects a folder that matches artist but not title
- [x] A title that appears only in a file name does not match
- [x] Catalog# on adds a bonus and does not satisfy the gate on its own
- [x] `(n)` suffix in artist does not block a match
- [x] Fake slskd server: candidates saved, no match, unreachable slskd, busy guard, 429 retry, omitted fields, recovery

**Observed against the live slskd (2026-10-20)**

- Searches return about 100 peer responses for a well-known album. Obscure releases can return 0.
- slskd omits null JSON fields, so optional values are normalized to `null` at the boundary.
- A second parallel search start can return HTTP 429. The client retries it with backoff.

### Phase 4: Review and download

- [x] Review panel lists candidates for a release, best first, with tier, speed, slots, file count, size (`GET /api/releases/:id`, `web/src/components/ReleasePanel.vue`)
- [x] `POST /api/releases/:id/queue` queues a whole folder or chosen tracks (`fileIds`); only allowed from `candidates_found`
- [x] Poller (every 3 s) updates `downloads` rows and moves the release to `downloaded` when all files complete
- [x] Move into `library/Artist - Title/` with collision handling (`Artist - Title [release_id]`)
- [x] `POST /api/releases/:id/retry` re-queues only the failed files

**Tests**

- [x] Invalid status transitions are rejected (409)
- [x] A candidate with one failed file ends as `failed`, and retry re-queues only that file
- [x] Collision produces `Artist - Title [release_id]`
- [x] Fake slskd server: whole-folder and single-track queue, batch destinations, slskd unreachable, batch unknown to slskd, recovery after restart

### Phase 5: Settings and polish

- [ ] Settings page: strict/loose, catalog toggle, batch size, library path, downloads path, slskd URL
- [ ] Startup check: slskd reachable, API key valid, downloads path exists and is readable

## Acceptance Criteria

### Functional

- [ ] Importing the same CSV twice produces no duplicate releases and no changes
- [ ] Re-importing an updated CSV refreshes metadata and never changes search or download state
- [ ] A batch search of 25 finishes with each release at `candidates_found` or `no_good_match`, or `failed` with a message
- [ ] Candidates are ranked quality tier first, then upload speed, then free slots
- [ ] A release is `downloaded` only when all its chosen files have completed
- [ ] Completed releases appear at `library/Artist - Title/`
- [ ] The list filters by status, and its state survives an app restart

### Non-Functional

- [ ] Listening only on `127.0.0.1`
- [ ] The slskd API key does not appear in the browser bundle, logs, or DB
- [ ] Each search and transfer call has a timeout
- [ ] A slskd outage shows an error in the UI and does not corrupt state

### Quality Gates

- [ ] Vitest suite covers import, normalization, scoring, status transitions
- [ ] No `interface`, no `enum` (const maps and `types` instead)
- [ ] Lint and type-check pass

## Success Metrics

- You can process one batch of 25 end to end without leaving the app except to click a candidate
- Re-importing your collection after a Discogs change takes one click and leaves progress intact

## Dependencies & Risks

| Risk | Impact | Mitigation |
| --- | --- | --- |
| slskd API shape differs from my assumptions | Client breaks | Phase 0 is mandatory; pin image tag |
| Docker path mapping wrong | Downloads never found, moves fail | Startup check; document the compose mount |
| Folder names on Soulseek differ from Discogs titles | Many `no_good_match` results | Strict/loose setting, Catalog# bonus, manual retry |
| Partial albums look complete | Wrong "downloaded" state | Show file count and size; validate against expected files later |
| Duplicate rows with different condition values | Wrong condition shown | Explicit later-row-wins rule, tested |
| `node:sqlite` is experimental and its API changes | Breaking change after a Node upgrade | All SQL goes through `src/db/` only. Pin Node 26 in `package.json` `engines`. Fallback: `better-sqlite3` 13.0.3, verified to install on Node 26 |

## Open Questions to Confirm Before Phase 1

These are assumptions in this plan. Each one changes behavior if it's wrong.

1. **Catalog# role:** I assume it is a score bonus only and never substitutes for artist and title. Confirm.
2. **Duplicate conditions:** I assume the later row in the file wins. Confirm.
3. **Move vs copy:** I assume completed folders are moved out of slskd's downloads directory. Confirm, since a copy keeps slskd's history intact.
4. **Concurrency of 2:** I assume two searches at once is acceptable on your connection. Confirm, or set it to 1.

## References & Research

### Internal

- Brainstorm: `docs/brainstorms/2026-10-20-soulseek-collection-brainstorm.md`
- Source data: `parisgoodrecords-collection-20261020-2011.csv`

### External

- slskd project: https://github.com/slskd/slskd
- slskd configuration reference (auth, API keys, swagger, directories): https://github.com/slskd/slskd/blob/master/docs/config.md
- slskd Docker guide: https://github.com/slskd/slskd/blob/master/docs/docker.md

### Conventions

- Your rules: TypeScript, Vue 3 script setup, VueUse, yarn, `types` over `interface`, const maps over enums, named exports.
- No `CLAUDE.md`, no `docs/solutions/` yet. This is the first code in the repo.
