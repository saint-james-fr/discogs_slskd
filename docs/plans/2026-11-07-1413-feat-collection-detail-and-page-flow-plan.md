---
title: "Collection Detail and Page Flow - Plan"
type: feat
date: 2026-11-07
artifact_contract: ce-unified-plan/v1
execution: code
origin: "UX review of all six pages against the live collection (2026-11-07)"
---

# Collection Detail and Page Flow - Plan

## Goal Capsule

- **Objective:** Turn the app from a job runner bolted to a CSV viewer into a collection browser: real release metadata (genres, styles, covers), URL-addressable filters, and pages that each own one job. Then make "download my whole collection" a single action instead of 19 page-by-page selections.
- **Means:** One pass over the Discogs collection endpoint (21 requests, not 2,029), four new columns, a pure query module for the URL, and a re-cut of what Downloads and Monitor each show. No new dependencies.
- **Authority:** The Product Contract decides behavior. The Planning Contract decides mechanisms. Units give the order. Where they disagree, the Product Contract wins.
- **Stop conditions:** Stop and re-plan if U1 finds the Discogs collection endpoint does not return `genres`/`styles` for your account, or if the token is rejected at a scope that makes per-user auth necessary. Stop if U5's server-side selection would exceed `MAX_BATCH_REQUEST` (2,000) while the collection is under 2,000 — that means the filter is resolving wrong.
- **Execution profile:** Mostly additive backend work, then browser work. U1 to U3 are the foundation; U4 to U8 are independent of each other and can land in any order after U3.
- **Who finishes and ships:** `ce-work` runs the units. The user reviews and merges.

---

## Product Contract

### Summary

Today the collection list shows artist, title, catalog number, label, format and year — everything a CSV happens to carry. The Discogs API already knows each release's genres, styles and cover, and it returns them in the same paginated collection response the app could consume. Adding that turns a flat list of 2,029 rows into something you can browse and filter by taste rather than by alphabet.

The pages also need to stop overlapping. Downloads is 100% finished work by default; Monitor holds the detail that belongs on Downloads. And the stated goal — download the whole collection — still requires selecting 1,879 releases one page at a time, because bulk search only ever acts on the current page's selection.

### Problem Frame

Measured against the live database on 2026-11-07 (2,029 releases, 95 downloaded, 16 failed, 36 no match, 2 with candidates, 1 searching, 1,879 not searched):

- The Collection has no covers and no genres, so every row looks alike.
- Filters live in component refs only. Search "blue note", get 12 results, press reload, get 2,029 back. Back and forward do not step within a page.
- `date_added` is populated for all 2,029 rows and never shown or sorted on. The list is alphabetical, which is the least useful order for working through a backlog.
- The Downloads page opens on `All 95`, of which 95 are `Downloaded`. The status worth seeing (`Downloading`) is one tab away and usually empty.
- The Downloads page cannot say *why* a release failed; the Monitor page can, and can do nothing about it. Monitor has peer queue depth and slskd state; Downloads has Cancel buttons.
- Monitor has chips for searching, queued, waiting, downloading, failed — and none for `candidates_found`, the one state that needs a human decision.
- `POST /api/imports` exists and is only reachable by `curl`.
- Bulk search takes an explicit `releaseIds` list, max 2,000, and the UI can only select what is on the current page (100 rows). Reaching 1,879 releases means 19 rounds of select-page/search.

### Requirements

**Discogs metadata (R1-R8)**

- R1. A release carries `genres`, `styles`, `coverUrl` and `thumbUrl` when Discogs knows them, and nulls otherwise. Country is not among them: see KTD10.
- R2. Metadata comes from one pass over `GET /users/{username}/collection/folders/0/releases`, 100 releases per page. One request per 100 releases, not one per release.
- R3. The pass is idempotent. Running it twice changes nothing the second time.
- R4. The pass never writes fields the CSV owns: artist, title, catalog number, label, format, year, rating, condition, notes. A CSV import and a Discogs pass cannot undo each other.
- R5. Authentication is a personal access token in `.env` (`DISCOGS_TOKEN`), and the account name in `DISCOGS_USERNAME`. The token never reaches the browser.
- R6. Without a token the app starts and every other page works. The sync endpoint answers 503, the same way slskd endpoints do.
- R7. The pass is rate-limit aware: at most one request per second, and a 429 waits and retries rather than failing the pass.
- R8. The pass writes one `{ kind: "collection" }` live event when it commits, following `.cursor/rules/live-updates-events.mdc`.

**Genres in the UI (R9-R13)**

- R9. The Collection page shows a genre filter row next to the decade row, with a count per genre, and the same dashed "Clear" affordance decades have.
- R10. Genre filters combine as OR within the row and AND with the other filters, exactly like decades.
- R11. A release row shows its genres as small muted text after the existing metadata line, capped to two and then "+N".
- R12. The release panel shows the cover image, every genre and style, and the country when one is stored (see KTD10).
- R13. A release with no genres is not filtered out by having none; the genre counts simply do not include it.

**Filters in the URL (R14-R18)**

- R14. The Collection and Downloads pages put their filter state in the query string: `q`, `decades`, `genres`, `letter`, `status`, `sort`, `page`.
- R15. Reloading a URL restores the exact list. So does opening it in a new tab.
- R16. Changing a filter replaces the current history entry. It does not create one per keystroke, so Back leaves the page rather than undoing typing.
- R17. Back and forward restore the previous filter state, including the page number.
- R18. An unparseable value in the URL is ignored and removed, the same way an unknown path already falls back to `/`. It is never an error page.

**Sorting and detail (R19-R23)**

- R19. The Collection can sort by Artist (default), Title, Year, or Recently added. The order persists in the URL.
- R20. Collection has status tabs: All, Downloaded, Not searched. The tab count comes from the existing status counts.
- R21. Downloads lists only active transfers. `downloaded` is no longer part of it.
- R22. A release row shows its year and, in the panel, the media and sleeve condition and the collection notes when they are set.
- R23. Rating is not shown anywhere. 1,897 of 2,029 rows have no rating, so a column of blanks is noise.

**Whole-collection search (R24-R27)**

- R24. The Collection can queue every release matching the current filters with one action, not just the visible page.
- R25. The action reports how many were accepted and how many were skipped, and names the first skip reason, the same shape as a normal batch start.
- R26. The server resolves the ids. The browser sends the filter, never a list of thousands of ids.
- R27. The action refuses when the filter would match more than 2,000 releases, and says so, so a stray empty filter cannot queue the library.

**CSV import (R28-R29)**

- R28. The Settings page can pick and upload a collection CSV, and shows the import summary the API already returns.
- R29. A successful import refreshes the lists through the existing `collection` live event, not a manual reload.

**Sync ownership (R36-R38)**

- R36. The CSV remains the source of truth for every field it carries. Enrichment never adds a release, never removes one and never re-orders the list; only the sync (R39-R41) may add one.
- R37. When Discogs and the CSV disagree about a field both can supply (artist, title, year, label, catalog number, format), the CSV wins and neither enrichment nor the sync overwrites it.
- R38. A release removed from the Discogs account is not detected, hidden or deleted. A removal from Discogs never removes a row here.

**Live Discogs sync (R39-R41)**

- R39. A sync inserts releases present on Discogs but absent from the database, with the same starting status a CSV import gives a new row (`not_searched`), so a record bought today appears without exporting a CSV.
- R40. A sync is incremental. It pages newest-first and stops as soon as a whole page is already known, so a routine run costs one request rather than a full pass.
- R41. A sync reports inserts, updates and unchanged counts separately, and emits exactly one `collection` event.

**One upsert seam (R42)**

- R42. The CSV import and the sync write new releases through one shared upsert, so a field rule cannot hold on one path and not the other.

**Downloads and Monitor split (R30-R35)**

- R30. The Downloads page shows, per release: status, file counts, speed, peer, the reason it is where it is, and the existing Cancel action.
- R31. The Downloads page shows Retry for failed downloads and Choose for releases with candidates, in the row.
- R32. The Downloads page has tabs for Active, Queued and Downloading, and Active is the default. The nav badge counts active transfers.
- R33. Monitor keeps searches, the queue and the activity log. Its download table moves to Downloads.
- R34. Monitor gains a `Candidates` chip that links to the Waiting page, so the one state needing a decision is never invisible.
- R35. A release name in the Downloads table opens its release panel, so the peer and file detail is one click from the row.

### Key Decisions

- **One collection pass, not per-release fetches.** (`session-settled: user-directed` — the ripvinyl_go approach calls `GET /releases/{id}` per release; the collection endpoint carries genres, styles, thumb and cover, so 2,029 releases cost 21 requests instead of 2,029. ripvinyl_go's per-release call exists because it needs `country`, `identifiers` and community stats, none of which the collection endpoint returns. Governs R1, R2.)
- **Enrichment is separate from import.** The CSV stays the authority for Discogs fields it carries, and enrichment only fills the columns the CSV cannot. Governs R4, R36, R37. This is what lets both run in any order.
- **No live sync in U1.** Enrichment only adds metadata. A real sync is U10, and it is scoped narrowly: it inserts new records and never removes one. Governs R36, R38, R39, KTD11.
- **Personal token, not OAuth.** One user, one machine. `ripvinyl_go` needs OAuth because it serves other people. Governs R5.
- **Sort by added, not alphabetical, as the useful second order.** `date_added` is present for every row and is the order you actually add records in. Governs R19.
- **Downloads is about work in flight.** A record you already have is collection state, and the Collection already filters by status. Governs R21, R32.
- **Monitor is a log with a queue, not a second Downloads.** Its value is the timeline and the reasons, which Downloads borrows. Governs R33.
- **The server resolves "search everything matching".** Sending 2,000 ids from the browser to re-derive the same rows is work the database already did. Governs R26.
- **`sort` maps through a record, never string concatenation.** Four allowed orderings, looked up in a table. Governs R19.

### Acceptance Examples

- AE1. **Covers R2, R3.** Given a token and 2,029 releases, when enrichment runs, it makes 21 collection requests, and a second run makes 21 more and reports 0 changed.
- AE2. **Covers R4.** Given a CSV import ran after a sync, when you look at a release, its genres are still there and its title still comes from the CSV.
- AE3. **Covers R14, R15.** Given the URL `/?q=blue+note&decade=1980&sort=added&page=2`, when it is opened cold, the search box holds `blue note`, the 1980s decade is active, the order is added, and page 2 is shown.
- AE4. **Covers R16.** Given you type six characters into the search box, when you press Back, you go to the previous page, not to six earlier search states.
- AE5. **Covers R21.** Given 95 downloaded and 0 active, when you open Downloads, you see "Nothing is downloading or queued" and not a 95-row list.
- AE6. **Covers R24, R27.** Given 1,879 not-searched releases, when you press "Search all 1,879", the batch is accepted and the queue reports it. Given 2,500 rows match, the button is disabled and says why.
- AE7. **Covers R6.** Given no `DISCOGS_TOKEN`, when the app starts, the Collection, Waiting, Downloads, Failed and Monitor pages all work, and Settings says Discogs is not configured.
- AE8. **Covers R36, R38.** Given a record was deleted from the Discogs account but is still in the last CSV, when enrichment runs, that record keeps its row and its genre columns update normally. Enrichment never inserts a release (R36); insertion is the sync's job (R39).
- AE9. **Covers R37.** Given a Discogs pass says the year is 1984 and the CSV says 1985, after both have run the row reads 1985.
- AE10. **Covers R39, R40.** Given the three newest Discogs entries are already stored, when the sync runs, it makes one request, inserts 0, and reports `{ inserted: 0 }`. Given a record added today is missing locally, the same call inserts 1 with status `not_searched`.
- AE11. **Covers R42.** Given a CSV import and a sync both insert the same release id in separate databases, every field they write is identical.

### Scope Boundaries

- Multiple users, OAuth, write-back to Discogs (wantlist, ratings, custom fields).
- Fetching `GET /releases/{id}` for `country`, community stats, identifiers or tracklist.
- Detecting or applying removals from Discogs (R38). The collection only grows.
- Local caching of cover images. The browser caches them; Discogs serves them.
- A background scheduler. Enrichment and sync both run when asked.
- Changing the matching, ranking or download engines. This plan is read-path and UI.
- Reworking the CSV column set. The parser is unchanged.

#### Deferred to Follow-Up Work

- Applying removals from Discogs, if that becomes wanted (R38 currently forbids it).
- Wantlist import as a second source of "what to download next".
- A "recently downloaded" feed. Once R21 lands, the Collection's Downloaded tab plus R19's added sort covers it.
- Playlist crate-digging: filtering by style across the whole collection with a saved filter set.

### Open Questions

Decided by the user, or settled here:
- Genres as a filter row, not a dropdown. It matches the decade row that already exists.
- Downloads becomes active-only; `Downloaded` moves to the Collection's status tabs.
- Monitor loses its download table.
- **CSV stays the source of truth**; Discogs only adds the metadata the CSV cannot carry (user, 2026-11-07). Governs R36, R37.
- **Removals are ignored.** A record deleted from the Discogs account keeps its row here (user, 2026-11-07). Governs R38.

Still open (does not block implementation):
- Whether the Discogs token ends up in `.env` per install or in the `settings` table. The plan uses `.env`, which matches every other credential here. Moving it later is one read.
- Whether cover images on rows are worth the visual noise at 100 rows per page. U2 ships thumbnails behind a constant so turning them off is one line.

### Sources & Research

- Discogs collection shape, confirmed in `ripvinyl_go` at `internal/discogs/api.go` (`FetchCollectionPage`) and the vendored `irlndts/go-discogs@v0.3.6/user_collection.go` (`BasicInformation` carries `Genres`, `Styles`, `Year`, `Thumb`, `CoverImage`).
- Per-release alternative this plan rejects: `ripvinyl_go/internal/discogs/release.go` (`FetchRelease`, and the `ReleaseDetail` struct with `Identifiers` and `Community`).
- Current list read path: `src/releases/list-releases.ts` (`listReleases`, `toItem`, `decadeClause`, the hardcoded `ORDER BY` at line 285, `decadeCounts`).
- Current detail read path: `src/releases/release-detail.ts` (`ReleaseDetail`, `getReleaseDetail`).
- Schema and the additive-column helper: `src/db/schema.ts` (`addColumnIfMissing` at line 32, `releases` at lines 52 to 75).
- CSV authority: `src/import/upsert-releases.ts` (`DISCOGS_FIELD_KEYS`, `hasChanged`, one `collection` event at the end).
- Import endpoint and the batch start: `src/app.ts` (`POST /api/imports` at line 493, `POST /api/batches` at line 162, `MAX_BATCH_REQUEST` 2,000 at line 59, enforced in the route at line 179, not in the runner).
- Filter state today: `web/src/App.vue` (`buildQuery` at line 132, `showView` at line 472, `applyRoute` at line 479), `web/src/route.ts`.
- Monitor's table, being moved: `web/src/components/MonitorView.vue` (`downloads`, `peerDetail`, `downloadReason` in `src/monitor/monitor-snapshot.ts`).
- Live-update rules: `.cursor/rules/live-updates-events.mdc`.
- Verified locally: SQLite 3.51.2 behind `node:sqlite` has JSON1 (`json_each` grouped and filtered correctly in a scratch database).

---

## Planning Contract

### Key Technical Decisions

KTD1. **Enrichment pages the collection endpoint.** `GET https://api.discogs.com/users/{username}/collection/folders/0/releases?per_page=100&page=N` with `Authorization: Discogs token=<token>` and a `User-Agent` naming the app. The response's `pagination.pages` drives the loop, so the pass does not assume a collection size. Requests are serialized with `await sleep(1000)` between them; a 429 reads `Retry-After` if present and otherwise waits 60 s once, then fails. A full pass over 2,029 releases takes about 21 s. `ponytail: one request per second, no token bucket; a bucket only matters if this ever syncs several accounts.`

KTD2. **Five columns, JSON arrays in text.** `releases` gains `genres TEXT`, `styles TEXT`, `cover_url TEXT`, `thumb_url TEXT`, `discogs_synced_at TEXT`, all added through `addColumnIfMissing`, all nullable. Genres and styles are stored as JSON arrays because that is what the API returns and `json_each` reads them back. Verified: `json_each(NULL)` yields no rows rather than failing, so releases without genres drop out of facet counts and out of genre-filtered lists without any special case.

KTD10. **Country is out of scope, on evidence.** The collection endpoint's `basic_information` carries `id`, `master_id`, `master_url`, `resource_url`, `thumb`, `cover_image`, `title`, `year`, `formats`, `labels`, `artists`, `genres`, `styles` — verified by parsing the recorded collection fixture in `irlndts/go-discogs@v0.3.6/testing_data.go`. It does **not** carry `country`; that field exists only on `GET /releases/{id}`, which is why ripvinyl_go calls that endpoint per release. Getting country here would cost 2,029 requests and break the one-pass budget (R2). The `country` column is therefore still created, so a later per-release pass can fill it without a migration, but nothing writes it and R12 only shows it when present. This is the one place the plan pays for its own speed.

KTD3. **Enrichment writes only its own columns.** A dedicated `UPDATE releases SET genres = ?, styles = ?, cover_url = ?, thumb_url = ?, discogs_synced_at = ? WHERE release_id = ?`. It never touches `DISCOGS_FIELD_KEYS` from `upsert-releases.ts`. The two writes cannot collide, so a sync and an import can run in either order (R4, R37, AE2). A release Discogs returns that is not in the collection is skipped, counted, and not inserted: the CSV decides what is in the collection (R36, R38).

KTD4. **Genre facets use the same shape as decade facets.** `ListReleasesResult` gains `genreCounts: Record<string, number>`, computed like `decadeCounts` — over the base clauses minus the genre filter itself, so counts do not collapse to whatever is already selected.

KTD5. **One pure module maps between URL and filter state.** `web/src/query.ts` exports `parseListQuery(search: string): ListQuery` and `toSearch(query: ListQuery): string`. No Vue import, so it is tested like `route.ts` already is. `App.vue` holds the state in refs and watches them; on `popstate`, `applyRoute` reads pathname *and* search from one place. Writes use `history.replaceState` (R16); only `showView` pushes. Unparseable values are dropped on read and the cleaned URL is written back with `replaceState` (R18).

KTD6. **`sort` is a lookup, not a string.** `const ORDER_BY: Record<SortKey, string>` with four entries and a default. `parseListQuery` validates against `Object.keys(ORDER_BY)`. The query builder never interpolates a caller string.

KTD7. **Server-side selection reuses the existing query builder.** `POST /api/batches` gains an optional `{ filter: { status?, statuses?, q?, letter?, decades?, genres? } }` form. The handler runs the same clauses as `listReleases` — extracted into one exported `selectionWhere(query)` so the two cannot drift — counts first, refuses over `MAX_BATCH_REQUEST` with a 400, then starts the batch. `releaseIds` keeps working unchanged, so nothing existing breaks.

KTD8. **The Downloads page reads one endpoint it already has.** R30 to R31 need per-release reason and peer, which `listReleases` does not return and `buildMonitorSnapshot` already does. Rather than widening the list response for every consumer, `downloadsOf` from `monitor-snapshot.ts` is exported as its own `readActiveDownloads(db, telemetry, queue)`, used by both the Monitor route (until U8) and a new `GET /api/downloads`. The browser then drops `fetchReleases` for that page. This is the one place the plan adds an endpoint instead of widening an existing one, and it is because the shape genuinely differs: the release list is paginated and sorted, the active download set is not.

KTD9. **Row thumbnails are on, behind one constant.** `SHOW_ROW_THUMBS = true` in `ReleaseRow.vue`; the panel always shows the full cover. The cell is always rendered at 40×40 even without art, so text never shifts between rows, and `onerror` hides a broken image in place. 100 thumbnails per page at Discogs's `thumb` size is a few hundred KB, which is why this ships on rather than as an opt-in.

KTD11. **Enrichment and sync are two units, sharing one client and one upsert.** Enrichment (U1) writes only metadata columns on rows that already exist: it is idempotent and safe to run anytime. The sync (U9) is strictly additive: it inserts rows Discogs has and the database does not, and never touches an existing row except through enrichment's columns. Neither detects removals (R38). The seam that keeps them honest is `upsertNewReleases(db, records)`, called by both `importCollection` and the sync, so "a new row looks like this" is defined once (R42). Discogs offers no delta endpoint; the watermark is `sort=added&sort_order=desc` plus an early exit once a whole page is known, which makes a routine sync one request (R40).

---

## Implementation Units

### U1. Discogs client and collection enrichment

**Goal:** One call fills genres, styles and covers for every release, safely and repeatably.

**Requirements:** R1-R8

**Dependencies:** None

**Files:**
- Create: `src/discogs/client.ts` (the paginated fetch, injected `fetch` and `sleep`)
- Create: `src/discogs/enrich-releases.ts` (the enrichment pass, injected db)
- Create: `tests/discogs-enrich.test.ts`
- Modify: `src/db/schema.ts` (`addColumnIfMissing` calls)
- Modify: `src/config.ts` (`discogs: { username, token } | null`)
- Modify: `src/app.ts` (`POST /api/discogs/enrich`, `discogsConfigured` in `SettingsResponse`)
- Modify: `src/server.ts` (pass the client to `buildApp`)
- Modify: `.env.example` (`DISCOGS_USERNAME`, `DISCOGS_TOKEN`)

**Approach:**
1. Config: read both env values; `discogs` is null unless both are non-empty. Nothing else changes when it is null (R6).
2. `client.ts`: `fetchCollectionPage({ username, token, page, perPage })` returning a narrowed type with `pagination.pages` and the per-item `{ id, basic_information: { genres, styles, thumb, cover_image } }`. Throw a typed error carrying the status so the caller can tell 429 from 401.
3. `enrich-releases.ts`: loop pages, collect the rows, then one `withTransaction` doing the updates. Count `updated`, `unchanged` (compare before write, like `hasChanged` does), and `notInCollection`. One `emitChange({ kind: "collection" })` after the transaction (R8). The endpoint path says `enrich`, not `sync`, because that is what it does (KTD11).
4. Endpoint: 503 without a token, else run and return `{ pages, updated, unchanged, notInCollection }`. A 401 returns 400 with a message naming `DISCOGS_TOKEN`.

**Patterns to follow:** `src/slskd/client.ts` for the injected-fetch shape, `src/import/upsert-releases.ts` for `withTransaction` plus the trailing `emitChange`.

**Test scenarios:**
- Happy path (R1, R2): a fake API serving 3 pages of 100 for 250 releases writes genres for all 250 and reports 3 pages.
- Idempotent (R3): a second pass over the same fixture reports `updated: 0`, `unchanged: 250`.
- Authority (R4, R37, AE9): an enrichment after an import leaves `title`, `artist` and `released_year` untouched, and an import after enrichment leaves `genres` untouched.
- Membership (R36, R38, AE8): a release on Discogs that is not in the database is counted in `notInCollection` and not inserted; a database row missing from Discogs keeps its row.
- Rate limit (R7): a 429 with `Retry-After: 0` retries and completes; two consecutive 429s fail the pass with the status in the message.
- Missing token (R6): the endpoint answers 503 and `SettingsResponse.discogsConfigured` is false.

**Verification:** `yarn test tests/discogs-enrich.test.ts`; one real pass against the live collection.

---

### U2. Genres, styles and covers in the UI

**Goal:** Genres are filterable and visible; the panel shows the record.

**Requirements:** R9-R13

**Dependencies:** U1

**Files:**
- Modify: `src/releases/list-releases.ts` (add `genres`/`styles` to `ReleaseListItem`, `genreClause`, `genreCounts`)
- Modify: `src/releases/release-detail.ts` (cover and styles on `ReleaseDetail["release"]`; `country` passed through when a row has it)
- Fix: `src/app.ts` (`genres` query param parsing, mirroring `parseDecades`)
- Modify: `web/src/api.ts` (`genres` on `ReleasesQuery`)
- Modify: `web/src/App.vue` (genre row, `toggleGenre`, `clearGenres`)
- Modify: `web/src/components/ReleaseRow.vue` (genre text, optional thumb)
- Modify: `web/src/components/ReleasePanel.vue` (cover, styles, country)
- Modify: `tests/releases-api.test.ts`

**Approach:**
1. `genreClause`: `EXISTS (SELECT 1 FROM json_each(releases.genres) WHERE value IN (...))` per selected genre, OR-joined (R10).
2. `genreCounts` over the base clauses, exactly like `decadeCounts`.
3. Genre row in `App.vue` reuses the `.decades` markup and pill styles; a genre with a zero count and no selection is hidden, as decades already do.
4. Row text: first two genres, then `+N`. Panel: `cover_url` at panel width, all styles as chips, country on the metadata line when a row has one (R12, KTD10).
5. Row thumbnails behind `SHOW_ROW_THUMBS = false` (KTD9).

**Patterns to follow:** `decadeClause` and `visibleDecades` in `list-releases.ts` and `App.vue`.

**Test scenarios:**
- Happy path (R9, R11): a release with genres `["House","Deep House"]` is returned with both, and filtered in by `genres=House`.
- OR within the row (R10): `genres=Disco,House` returns the union, not the intersection.
- AND with the rest: `genres=House&decade=1980` returns only 1980s house.
- Edge case (R13): a release with a null `genres` column is absent from `genreCounts` and never errors.
- Edge case: a genre nothing matches returns an empty list and 200, not 400.

**Verification:** `yarn test tests/releases-api.test.ts`; browser check of the genre row and the panel cover.

---

### U3. Filter state in the URL

**Goal:** Every filtered view is a link. Back and forward work inside a page.

**Requirements:** R14-R18

**Dependencies:** U2 (the genre filter is part of the state)

**Files:**
- Create: `web/src/query.ts` (`ListQuery`, `parseListQuery`, `toSearch`, `EMPTY_QUERY`)
- Create: `tests/web-query.test.ts`
- Modify: `web/src/route.ts` (no change to `parseRoute`; the page and the query are read together by the caller)
- Modify: `web/src/App.vue` (initialize refs from `location.search`, watch them, write back with `replaceState`, extend `applyRoute` to apply the query)
- Modify: `web/src/components/FailedView.vue` and `WaitingView.vue` (unchanged — verified they own no URL state)

**Approach:**
1. `ListQuery` = `{ q: string; letter: string; decades: DecadeFilter[]; genres: string[]; status: ReleaseStatus | "all"; sort: SortKey; page: number }`.
2. `parseListQuery` returns `{ query, cleaned }`. Unknown values are dropped; `cleaned` is what gets written back so the address bar never holds junk (R18).
3. In `App.vue`, one `watch` on the whole state object calls `writeQuery()`, which does `history.replaceState` only when the serialized string actually changed (this is what stops a keystroke creating an entry, R16).
4. `applyRoute` now reads pathname and search together, so `popstate` restores both (R17). A page change while a view is already active must not `activate()` and wipe the state — guard on the view only.

**Test scenarios:**
- Round trip (R14, R15): `toSearch(parseListQuery(s).query) === s` for a set of representative strings.
- Unknown values (R18): `?decade=1995&sort=zzz&page=-1` parses to empty filters and a cleaned `""`.
- Missing values: an empty search parses to `EMPTY_QUERY` and serializes to `""`, not `"?"`.
- Ordering: the same state always serializes identically (stable key order), so the replace-on-change guard holds.
- Browser (R16, R17): type six characters, one history entry gained, Back leaves the page; jump a page, Back returns to the previous page.

**Verification:** `yarn test tests/web-query.test.ts`; browser walk of AE3, AE4.

---

### U4. Sorting, status tabs and per-row detail

**Goal:** Order the backlog the way you actually work through it.

**Requirements:** R19-R23

**Dependencies:** U3

**Files:**
- Modify: `src/releases/list-releases.ts` (`sort` in `ListReleasesQuery`, `ORDER_BY` record, exported `selectionWhere`)
- Modify: `src/app.ts` (`sort` param, validated against the record)
- Modify: `web/src/query.ts` (`sort` already in `ListQuery` from U3)
- Modify: `web/src/App.vue` (sort control, status tabs on Collection)
- Modify: `web/src/components/ReleaseRow.vue` (year always shown; panel gets condition and notes)
- Modify: `web/src/components/ReleasePanel.vue`
- Modify: `tests/releases-api.test.ts`

**Approach:**
1. `ORDER_BY`: `artist` (existing), `title`, `year` (`released_year DESC NULLS LAST` — SQLite sorts NULLs first, so use `released_year IS NULL, released_year DESC`), `added` (`date_added DESC`). Each keeps `artist_normalized, title, release_id` as trailing keys so paging is stable.
2. Sort control in the Collection toolbar: four buttons or a `<select>`, matching how Settings renders the page size.
3. Collection status tabs reuse the Downloads tab markup: All / Downloaded / Not searched. `COLLECTION_STATUSES` becomes the "All" tab's set; `downloaded` gets its own tab (R20, R21).
4. Condition and notes in the panel only, and only when set (R22). Rating stays out (R23).

**Test scenarios:**
- Sorting (R19): `sort=added` returns newest `date_added` first; `sort=year` puts null years last.
- Stable paging: page 2 of 2,029 with `sort=title` has no row from page 1.
- Bad sort: `sort=id` returns 400 with the allowed list.
- Status tabs (R20): `status=downloaded` returns 95.

**Verification:** `yarn test tests/releases-api.test.ts`; browser check of each sort order.

---

### U5. Search the whole remaining collection

**Goal:** "Download my full collection" is one click, not nineteen pages of selecting.

**Requirements:** R24-R27

**Dependencies:** U4 (the filter shape is shared)

**Files:**
- Modify: `src/releases/list-releases.ts` (export `selectionWhere`, used by the list and the new selector)
- Create: `src/releases/select-releases.ts` (`selectReleaseIds(db, filter, limit): { ids, total }`)
- Modify: `src/app.ts` (`POST /api/batches` accepts `{ filter }`; 400 over the cap naming the count)
- Modify: `src/batches/batch-runner.ts` (no change expected; `start()` already takes an id list — confirm the 2,000 cap lives in the route, not the runner)
- Modify: `web/src/api.ts` (`startBatchByFilter`)
- Modify: `web/src/App.vue` (action in the selection bar / toolbar, disabled with a reason when over the cap)
- Modify: `tests/batch-search.test.ts`

**Approach:**
1. `selectReleaseIds` runs the count first (reuse the clause builder), then the id query with the same clauses ordered by `artist_normalized` so a partial run is deterministic.
2. Route: if `filter` is present, resolve ids; if `total > MAX_BATCH_REQUEST` return 400 `{ error: "This filter matches N releases. The limit is 2000. Narrow it." }`. Then the existing `sendStartResult` path, unchanged (R25).
3. Label the button with the count: `Search all 1,879`. It reflects whatever the filters currently match, so `statuses=not_searched` gives the true backlog.
4. The count is already in `ListReleasesResult.total`, so no extra request while browsing.

**Test scenarios:**
- Whole backlog (R24, AE6): 200 seeded not-searched rows, `{ filter: { statuses: ["not_searched"] } }` accepts all 200 in one call.
- Cap (R27): 2,001 matching rows returns 400 and starts nothing.
- Backwards compatible: `{ releaseIds: [1,2] }` behaves exactly as before.
- Filter is honoured: `{ filter: { q: "blue note", statuses: ["not_searched"] } }` queues only the search results, not the whole collection.

**Verification:** `yarn test tests/batch-search.test.ts`; a real run against 100 not-searched rows.

---

### U6. CSV import in the UI

**Goal:** Refreshing the collection after buying records is a file picker, not a curl command.

**Requirements:** R28-R29

**Dependencies:** None (independent of U1-U5)

**Files:**
- Modify: `web/src/api.ts` (`uploadCollectionCsv(file)` sending `text/csv` with the `x-filename` header)
- Modify: `web/src/components/SettingsPanel.vue` (file input, upload button, summary line)
- Modify: `tests/views-and-settings.test.ts`

**Approach:** `<input type="file" accept=".csv">`, read the `File` with `file.text()`, POST with `Content-Type: text/csv`. Show `recordsNew`, `recordsUpdated`, `duplicateRows` from the existing response. The `collection` event already refreshes the lists (R29), so no reload call is needed.

**Test scenarios:**
- Happy path (R28): uploading the fixture through the endpoint returns the same summary a `curl` does.
- Error path: a file missing a header returns 400 and the message names the header.
- Empty file: returns 400 "Empty body", not a crash.

**Verification:** `yarn test tests/views-and-settings.test.ts`; browser upload of the real CSV.

---

### U7. Downloads page: active transfers with reasons and actions

**Goal:** The page is about work in flight, and it tells you why and lets you act.

**Requirements:** R21, R30-R32, R35

**Dependencies:** U3

**Files:**
- Create: `src/downloads/active-downloads.ts` (export `downloadsOf` and its types from `monitor-snapshot.ts`, so both routes share one query)
- Modify: `src/monitor/monitor-snapshot.ts` (import from the new module; no behavior change)
- Modify: `src/app.ts` (`GET /api/downloads`)
- Modify: `web/src/api.ts` (`fetchActiveDownloads`)
- Create: `web/src/components/DownloadTable.vue` (the table markup lifted from `MonitorView.vue`, plus Retry and Choose)
- Modify: `web/src/App.vue` (Downloads view renders `DownloadTable`; `TRANSFER_STATUSES` drops `downloaded`; nav badge counts active)
- Modify: `web/src/components/MonitorView.vue` (table markup removed in U8; this unit only adds the shared component)
- Modify: `tests/monitor.test.ts`

**Approach:**
1. Move `downloadsOf`, `liveTotalsFor`, `downloadReason`, `waitingReason`, `PeerInfo`, `MonitorDownload` into `active-downloads.ts` unchanged. `monitor-snapshot.ts` re-exports for its own consumers.
2. `GET /api/downloads` returns the same array. No pagination: the set is bounded by active transfers.
3. `DownloadTable.vue` takes the rows plus `busy` flags, renders the table, and emits `cancel`, `retry`, `review`. Columns as today plus an actions cell.
4. `App.vue`'s Downloads branch stops calling `fetchReleases` and uses the new fetch. The tabs become Active / Queued / Downloading, filtering client-side on `status` — the array is small enough (R32).
5. Empty state: "Nothing is downloading or queued. Finished releases are in the Collection, under Downloaded." (AE5).
6. Release name is a button that opens `ReleasePanel` (R35).

**Test scenarios:**
- Happy path (R30): a downloading release returns status, files, speed, peer and a reason.
- Empty (AE5, R21): with 95 downloaded and nothing active, the response is `[]` and the page shows the empty state.
- Action wiring (R31): a failed row emits `retry` and the retry endpoint is called with that release.
- Shared query (KTD8): the Monitor endpoint and `/api/downloads` return the same rows for the same database.

**Verification:** `yarn test tests/monitor.test.ts`; browser check of the empty state, a cancel, and a retry.

---

### U8. Monitor: searches, queue and log

**Goal:** Monitor keeps what only it has, and stops duplicating Downloads.

**Requirements:** R33-R34

**Dependencies:** U7

**Files:**
- Modify: `web/src/components/MonitorView.vue` (remove the Downloads section and its cancel handlers; add the Candidates chip)
- Modify: `src/monitor/monitor-snapshot.ts` (add `searches.candidatesFound`, a plain `COUNT(*) WHERE status = 'candidates_found'`)
- Modify: `web/src/App.vue` (Monitor subtitle text updated)
- Modify: `tests/monitor.test.ts`

**Approach:**
1. Delete the Downloads block from `MonitorView.vue` and the `cancelRelease` / `cancelBatch` split it used. Batch cancel stays (it belongs to the queue).
2. Add a chip: `Candidates N`, rendered as a link to `/waiting`, tinted when N > 0 (R34).
3. Subtitle becomes "Searches, queue position, and what the app did, with the reasons." Downloads reasons now live on Downloads.

**Test scenarios:**
- Chip count (R34): with 2 releases at `candidates_found`, the snapshot reports 2.
- Queue still actionable (R33): a queued batch can still be cancelled from Monitor.
- No duplication: the snapshot type no longer feeds a Downloads table in the view.

**Verification:** `yarn test tests/monitor.test.ts`; browser check that the chip links to Waiting and its count matches.

---

### U9. Live Discogs sync: insert new records

**Goal:** A record added to Discogs today shows up here without exporting a CSV.

**Requirements:** R36, R38, R39, R40, R41, R42

**Dependencies:** U1 (client, columns, config)

**Files:**
- Create: `src/import/upsert-new-releases.ts` (`upsertNewReleases(db, records): { inserted, skipped }`, the shared seam)
- Modify: `src/import/upsert-releases.ts` (`importCollection` calls the seam for its inserts instead of its own `insertRelease`)
- Create: `src/discogs/sync-collection.ts` (`syncCollection`, paging newest-first with the early exit)
- Modify: `src/discogs/client.ts` (`sort`, `sortOrder` on the page fetch; a `CollectionRecord` mapper)
- Modify: `src/app.ts` (`POST /api/discogs/sync`)
- Modify: `web/src/components/SettingsPanel.vue` (a "Check for new records" button and its summary)
- Modify: `web/src/api.ts` (`syncDiscogs`)
- Create: `tests/discogs-sync.test.ts`
- Modify: `tests/import.test.ts`

**Approach:**
1. `upsertNewReleases` takes `CollectionRecord[]` — the shape `parse-collection-csv.ts` already produces — and inserts unknown ids with `status = not_searched`. It returns `inserted` and `skipped` (ids that already exist). Both callers use it, so R42 holds by construction rather than by convention.
2. Map each Discogs collection item to a `CollectionRecord`: `catalogNumber` from the first `labels[].catno`, `label` from the joined `labels[].name`, `format` from `formats` name plus descriptions, `releasedYear` from `year`, `dateAdded` from `date_added`. `rating`, conditions and notes stay null — the CSV owns them (R37).
3. `syncCollection` pages with `sort=added&sort_order=desc`. After each page, if every id on it already exists, stop: anything older is already known (R40). Cap the walk at a page limit so a first-ever run on a large account terminates.
4. Then run the same enrichment write as U1 on the rows fetched, so a newly inserted record arrives with genres and a cover in one call. One `emitChange({ kind: "collection" })` at the end (R41).
5. Settings gets the button and reports `{ inserted, updated, unchanged }`. Without a token it is disabled with the same "Discogs is not configured" note.

**Test scenarios:**
- Incremental (R40, AE10): five stored records and a fake API whose first page is all known → exactly one request, `inserted: 0`.
- New record (R39, AE10): the newest page holds one unknown id → `inserted: 1`, and it is `not_searched` with genres set.
- Never removes (R38): a stored record absent from the API response keeps its row after the sync.
- Seam (R42, AE11): the same record through `importCollection` and through `syncCollection` produces identical `artist`, `title`, `catalog_number`, `label`, `format`, `released_year`, `date_added`.
- First run: an empty database against 3 pages inserts everything and terminates on the page cap rather than looping.
- Failure: a 401 mid-walk keeps the pages already inserted (they were committed per page) and returns the error.

**Verification:** `yarn test tests/discogs-sync.test.ts tests/import.test.ts`; a real sync against the live collection reporting `inserted: 0`.

---

### U10. Docs

**Goal:** README matches the app.

**Requirements:** Documentation for R1-R42

**Dependencies:** U1-U9

**Files:**
- Modify: `README.md` (Discogs enrichment and its token, the new page routes, filters in the URL, "search all", where Downloaded lives now)
- Modify: `.env.example` (already touched in U1; confirm the comments read well)

**Approach:** Add a "Release metadata" section covering the token and the 21-request pass. Update the "Using it" walk-through to the six pages and say what each one owns. Note that a token is optional and what degrades without it.

**Test expectation:** none — documentation only.

---

## Verification Contract

| Check | Command or method | Covers |
| --- | --- | --- |
| Unit and integration tests | `yarn test` | U1 to U10 |
| Types and Vue types | `yarn typecheck` | U1 to U10 |
| Discogs enrichment against the live API | `curl -X POST http://127.0.0.1:3000/api/discogs/enrich`, then `SELECT COUNT(*) FROM releases WHERE genres IS NOT NULL` | U1 |
| Enrichment is idempotent | Run the same POST twice; second run reports `updated: 0` | U1, R3 |
| Discogs sync against the live API | `curl -X POST http://127.0.0.1:3000/api/discogs/sync`; on an up-to-date collection it makes one request and reports `inserted: 0` | U10, R40, AE10 |
| Sync inserts | Delete one release row, run the sync, confirm it comes back `not_searched` with genres | U10, R39 |
| Genre filters | `curl "http://127.0.0.1:3000/api/releases?genres=House&limit=5"` | U2 |
| URL round trip | Open `/?q=blue+note&decades=1980&sort=added&page=2` cold, then reload | U3, AE3 |
| History | Type into the search box, press Back; change page, press Back | U3, AE4 |
| Sorting | `curl "...?sort=added"` and check the first `dateAdded` | U4 |
| Search all | POST `{ "filter": { "statuses": ["not_searched"] } }` and read the batch summary | U5, AE6 |
| Cap | POST a filter matching over 2,000 and read the 400 | U5, R27 |
| CSV upload | Upload the fixture CSV from Settings | U6 |
| Downloads empty state | With 0 active and 95 downloaded, open `/downloads` | U7, AE5 |
| Monitor chips | Open `/monitor` with 2 candidates found; click the chip | U8, R34 |

---

## Definition of Done

**Global**
- `yarn test` and `yarn typecheck` pass.
- Every write to a listed table still calls `emitChange` (`.cursor/rules/live-updates-events.mdc`). U1's sync emits exactly one `collection` event.
- The app runs with no `DISCOGS_TOKEN` and all six pages work (AE7).
- No new runtime dependency. `json_each` and the browser's `fetch` cover everything.
- `parseListQuery` and `parseRoute` remain Vue-free and tested.

**Per unit**
- U1: AE1, AE2, AE8 and AE9 pass; the second enrichment reports `updated: 0`; 429 retries once; a Discogs-only release is not inserted.
- U2: genre filters OR within the row and AND across rows; null genres never error.
- U3: AE3 and AE4 pass; an unparseable URL cleans itself up without an error page.
- U4: four sort orders, stable paging, `sort=id` rejected.
- U5: AE6 passes; the cap returns 400 and starts nothing; `releaseIds` unchanged.
- U6: upload works from the UI and the lists refresh without a manual reload.
- U7: AE5 passes; Retry and Choose work from the row; Cancel still works.
- U8: the Candidates chip counts and links correctly; batch cancel still works.
- U9: AE10 and AE11 pass; the sync never removes a row; both insert paths produce identical fields.
- U10: README describes the six pages, the Discogs token, enrichment and the sync.

**Cleanup:** the `MonitorView.vue` download table is deleted, not commented out. `downloadsOf` lives in one module, not two.

---

## System-Wide Impact

- **Discogs load:** 21 requests per full sync, about one per second. That is well inside the 60-per-minute authenticated limit. Nothing polls Discogs.
- **Database:** five nullable columns on `releases`. `genres`/`styles` are JSON text, so any future filter must go through `json_each`, not `LIKE`. Existing rows are unaffected until the first sync.
- **List read path:** `listReleases` gains a `sort` parameter and a `genreCounts` field. Every consumer of `ListReleasesResult` that destructures the whole object is fine; one that enumerates fields must add the new one.
- **`/api/batches`:** accepts a second request shape. The `releaseIds` shape is unchanged. Any client that sends an empty body still gets 400.
- **New endpoint:** `GET /api/downloads` and `POST /api/discogs/enrich`. Both follow the existing 503-when-unconfigured convention.
- **Browser:** the Downloads view stops using `fetchReleases`; the Monitor view stops owning download rows. Filter state becomes a URL concern, so `App.vue` gains one watcher and one write path.
- **No migration:** all columns are additive through `addColumnIfMissing`. An old database opens and works with null genres.

---

## Risks & Dependencies

- **Discogs token scope.** A personal token is read-only and sufficient for the collection endpoint. Mitigation: U1 returns 400 naming the variable on 401, so a wrong token is legible. If your account turns out to require OAuth for this endpoint, stop and re-plan (the `ripvinyl_go` client is the reference).
- **Cover art hotlinking.** Discogs image URLs are served from `i.discogs.com` and are generally hotlinkable, but a policy change breaks them. Mitigation: KTD9's fixed box plus `onerror` hides the image without shifting the row, and thumbnails are behind a constant.
- **Rate limiting on a large collection.** 2,029 releases is 21 requests. At 10,000 it is 100 requests and a 100-second sync. Mitigation: the loop is serialized and the endpoint reports pages completed; a longer collection just takes longer and stays inside the minute limit.
- **History noise.** Writing filter state on every keystroke would make Back useless. Mitigation: R16, KTD5 and AE4.
- **`replaceState` and deep links.** Replacing the entry means a filtered view is shareable but not a Back target. Accepted: Back leaving the page is what users expect from a filter.
- **Two sources of truth for collection fields.** The CSV owns most of them; Discogs owns five. KTD3 keeps the writes disjoint, and AE2 is the test. The failure mode if this drifts is a sync silently reverting a CSV edit.
- **Sort on `date_added` as text.** Stored as `YYYY-MM-DD HH:MM:SS`, so lexicographic order is chronological. All 2,029 rows currently have it. A row with a different format would sort oddly; acceptable, and visible if it happens.
- **Downloads without the release list.** Moving the page from `listReleases` to `GET /api/downloads` removes decade, letter and search filters from it. Accepted: those belong to the Collection, and the Downloads set is small.
