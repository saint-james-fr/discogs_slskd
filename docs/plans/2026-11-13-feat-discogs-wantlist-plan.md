---
title: "Discogs Wantlist - Plan"
type: feat
date: 2026-11-13
artifact_contract: ce-unified-plan/v1
execution: code
origin: "User request: the Library holds a collection, it could also hold a Discogs wantlist"
---

# Discogs Wantlist - Plan

## Goal Capsule

- **Objective:** Sync the user's Discogs wantlist into the app so wanted records are visible, searchable and downloadable beside the collection, and so **Auto Hunt can be turned loose on them** without them ever being counted as records the user owns.
- **Means:** One nullable `wantlist_added_at` column on `releases`, a second paginated sync against `/users/{username}/wants`, one read-side predicate that keeps wants out of every collection count, and a scope toggle consumed by the list, the facet summary, bulk search and Auto Hunt. No new table, no new dependency, no change to the download or settle path.
- **Authority:** The Product Contract decides behavior. The Planning Contract decides mechanisms. Units give the order. Where they disagree, the Product Contract wins.
- **Decisions taken with the user (2026-11-13):**
  1. **Model:** reuse `releases` with a want flag — not a separate table.
  2. **Scope:** Discogs sync only. Wants appear in the Library behind a scope toggle; there is no separate Wantlist destination. An "add to wantlist" action is out of scope.
  3. **Auto mode:** Auto Hunt gets an **"Include wantlist"** toggle (off by default). This is the deliberate way wants enter unattended hunting — see KTD6.
  4. **Acquisition lifecycle:** a wanted record that lands on disk **stays** on the wantlist, marked *On disk*. The user clears it on Discogs; the next sync mirrors that.
- **Stop conditions:** Stop and re-plan if U1's probe shows the wantlist endpoint returns items without `basic_information` (no artist/title), or if the collection endpoint starts returning wanted records. Stop if U3 turns up any count that mixes wants and owned records and cannot be separated by a scope predicate.
- **Execution profile:** U1 → U2 → U3 are strictly ordered (schema → client/sync → read scope). U4 through U7 are independent of each other once U3 lands. U7 closes the loop.
- **Who finishes and ships:** `ce-work` runs the units. The user reviews and merges.

---

## Product Contract

### Summary

The app models exactly one relationship between the user and a Discogs release: *I own it* (`in_collection = 1`). Everything downstream rests on that — the Library list, the status tabs, every count, bulk search, Auto Hunt, statistics, Needs you. A wantlist entry is a second relationship, and modeling it as a row without that relationship is how a "wanted" record silently becomes a "record you own".

The wantlist is small in feature terms and large in correctness terms. The sync is nearly the collection sync with a different URL and a different flag. The care is in two places: the read side (wants must be listable and huntable while staying invisible to every collection number), and Auto Hunt's scope (a want must never be swept into an unattended hunt the user did not ask for).

This plan is written to be executable: every unit names the exact file, function and SQL clause it touches, and the last unit pins the invariant with a test that fails if a collection number ever moves because of a want.

### Problem Frame

- There is no wantlist anywhere in the code, client or schema (`rg -i wantlist` returns nothing outside unrelated `wantedPositions` for partial mixes).
- The collection sync is additive by design: a record that leaves the collection keeps its row. That is right for owned records and wrong for wants, so the wantlist cannot simply reuse it — a want that leaves Discogs and reappears as an owned record must flip states, not accumulate.
- `in_collection` is overloaded today: it means "the Discogs collection returned this", and a dozen queries use it as a proxy for "the user owns this record". A want row with `in_collection = 0` therefore sits next to manual-search tracking rows, which are deliberately invisible and swept by cleanup. Wants need their own flag, and the reads need a scope that is explicit rather than inferred.
- **Auto Hunt has no scope switch today.** `loadAutoHuntSettings` stores `{ enabled, filter }` and every selection goes through `selectionWhere(filter)`, which hard-codes `IN_COLLECTION` (`src/releases/list-releases.ts:807`). So the *only* way Auto Hunt can reach a want is for `selectionWhere` itself to understand a wantlist scope — a filter field, not a second query path. That is the whole shape of the toggle below.
- `collectionTotal` (the Library's "N of M records") is derived from status counts over `in_collection = 1`. It stays correct for free as long as wants are a separate column. The list, the facets and the selections are the three places that must learn the new scope.

### Requirements

**Data model (R1-R4)**

- R1. A release row can be *owned* (`in_collection = 1`) and/or *wanted* (`wantlist_added_at IS NOT NULL`). The two are independent.
- R2. `wantlist_added_at` holds the Discogs `date_added` of the wantlist entry, so "Wanted since" sorts by when the user added it, not when we synced it.
- R3. A release that is both owned and wanted keeps `in_collection = 1`; the want flag is additive metadata. The UI marks it "also wanted".
- R4. Rows that are neither owned nor wanted (manual-search tracking rows, `LOCAL_ID_BASE` ids) are unchanged.

**Sync (R5-R10)**

- R5. `POST /api/discogs/sync` also syncs the wantlist. There is no separate button to forget to press; Settings' existing Discogs section reports both counts.
- R6. The wantlist sync mirrors: a want that disappears from Discogs has `wantlist_added_at` cleared, not deleted.
- R7. A want that appears in the collection on the same run is one row with both flags, never two.
- R8. New want rows go through the same insert seam as collection rows, so artist/title/label/format/year and metadata are populated identically.
- R9. The sync is rate-limit aware through the shared `requestJson` (one request per second, 429 retried).
- R10. The sync emits `{ kind: "collection" }` once when it commits, following `.cursor/rules/live-updates-events.mdc`.

**Read isolation — the invariant (R11-R16)**

- R11. Every number that describes the collection (`collectionTotal`, the status counts, the decade/genre/style facets of the collection scope, `selectReleaseIds` under the collection scope) **excludes** pure wants. Pure want = `wantlist_added_at IS NOT NULL AND in_collection = 0`.
- R12. Wanted records are listed only under the wantlist scope: `?wantlist=1` on the list and facet endpoints, or `wantlist: true` on a filter object (bulk search, Auto Hunt).
- R13. Auto Hunt, retry lanes, Needs you, Handling, Still missing, statistics and the Downloads view never see a pure want unless Auto Hunt's own "Include wantlist" toggle (R22) is on.
- R14. A wanted record can be searched and downloaded. Its row then becomes `downloaded` while still not `in_collection`.
- R15. Once a wanted record's files settle, the row shows *On disk* and the want flag remains. Nothing removes it automatically.
- R16. Removing a want sets `wantlist_added_at` to NULL and emits a `release` change. The row survives if it holds candidates or files.

**UI (R17-R21)**

- R17. The Library toolbar has a **Collection | Wantlist** scope switch beside the status tabs. Collection is the default; Wantlist lists wants, including ones already on disk.
- R18. A row that is wanted shows a small want marker in the status column, in either scope.
- R19. The Library summary line reports wants separately: "1,204 of 2,029 records · 37 wanted", never folded into the record total.
- R20. The release panel shows "On your Discogs wantlist since <date>" with a **Remove from wantlist** action that is local-only in this version, plus a one-line hint that the next sync restores it until it is cleared on Discogs.
- R21. Settings reports the wantlist in the existing sync result: `N added, M refreshed · +K wanted`.

**Auto Hunt scope (R22-R25)**

- R22. Auto Hunt's settings gain **Include wantlist** (default off), persisted the same way `enabled` and `filter` are.
- R23. When on, Auto Hunt's hunt and download selections, its counts badge and its scope total include wanted records. When off, they are byte-for-byte the queries they are today.
- R24. The toggle is a **scope** change, not a filter change: it composes with the existing filter (`status`, `q`, `letter`, `decades`, `genres`, `styles`) rather than replacing it.
- R25. Turning it on while Auto Hunt is running is allowed and takes effect on the next top-up or sweep, which is at most a few seconds. Turning it off does the same. No restart.

### Acceptance

- Fresh sync of a 2,000-record collection plus a 40-record wantlist leaves `collectionTotal = 2000`; the scope switch reads `Wantlist 40`.
- A record on both lists appears once, with `in_collection = 1` and a want date.
- A want removed on Discogs is gone from the Wantlist scope after a sync, and no collection number moves.
- Auto Hunt with **Include wantlist** off never queues a pure want (assert ids); with it on, an unsearched want is the first thing it hunts.
- `yarn test:critical` and `yarn typecheck` pass.

---

## Planning Contract

### Key Technical Decisions

- **KTD1 — One flag column, not a table.** `wantlist_added_at TEXT` on `releases`. A separate `wantlist` table would need a join (or a merge) in `listPageRows`, `selectionWhere`, facet counts, the release detail read and the release panel — six read paths, each easy to get subtly wrong. The column makes "is this on the wantlist" a row-local fact.
- **KTD2 — `in_collection` keeps its meaning.** It continues to mean "the collection returned this". Wants are `in_collection = 0` + `wantlist_added_at IS NOT NULL`. Tracking rows are `in_collection = 0` + NULL. Three disjoint states, no enum, no migration of existing rows.

  | `in_collection` | `wantlist_added_at` | Meaning | Collection scope | Wantlist scope |
  |---|---|---|---|---|
  | 1 | NULL | owned | ✓ | — |
  | 1 | set | owned and wanted | ✓ | ✓ |
  | 0 | set | wanted | — | ✓ |
  | 0 | NULL | manual-search tracking, or a cleared want | — | — |
- **KTD3 — Scope is a filter field, not a query path.** `SelectionFilter` gains `wantlist?: boolean`; `selectionWhere` picks `WANTLIST_ONLY` instead of `IN_COLLECTION`. Every existing caller (`selectReleaseIds`, Auto Hunt's eligibility and counts, the batch route, bulk work) then supports the wantlist scope for free, and no caller silently gains it because the field is absent by default. This is the single change that makes R22–R25 a toggle rather than a feature.
- **KTD4 — Counts stay collection-only by construction.** Wants are `in_collection = 0`, so `SELECT ... WHERE in_collection = 1` cannot see them. No existing count changes. The one new number is `wantlistTotal`, computed once per list read and never summed into `collectionTotal`.
- **KTD5 — Sync mirrors, does not accumulate.** `syncWantlist` walks the wantlist, records the ids+dates it saw, then in one transaction sets `wantlist_added_at` on seen ids and NULLs it on wanted-but-unseen rows. The early-stop needs a guard: a page is "done" only when every id **already carries a want date**, otherwise a want removed deep in the list is never reached.
- **KTD6 — Auto Hunt includes wants only on request.** Before this plan, any automatic top-up over a filter scope is `IN_COLLECTION`-bound. That stays the default. The toggle is the user saying "yes, reach into the wantlist too", and it is read fresh at use time (settings are re-read per snapshot/top-up already — `settings()` calls `loadAutoHuntSettings(deps.db)` on every use).
- **KTD7 — Tracklists are fetched lazily, after the sync.** A want row with no tracklist cannot be settled or resolved. Do **not** fetch 40–300 tracklists inside the sync: at 60 requests/minute a large wantlist would make the sync five minutes. Hand a capped batch to the existing `fetchTracklistsInBackground` after commit; each arrival emits its own `release` change.
- **KTD8 — Removing a want is local-first.** The app has never written to Discogs; a remote delete that silently succeeded locally is worse than an honest local toggle. Clear locally, log the caveat (KTD8 note in the panel), revisit in a later plan.

### High-Level Technical Design

```
Discogs                          SQLite (releases)                            Browser
───────                          ─────────────────                            ───────
GET /collection/folders/0  ──►   in_collection = 1                  ──►   Library (Collection scope)
GET /wants                 ──►   wantlist_added_at, in_collection = 0 ──► Library (Wantlist scope)
        │                              ▲
        └── fetchRelease (lazy) ───────┘  tracklist, genres, cover

Auto Hunt:  settings.filter (+ wantlist: true|absent) ──► selectionWhere ──► hunt / sweep / counts
```

### Assumptions

- The wantlist endpoint's items carry the same `basic_information` shape as collection items. U1 verifies this first.
- The user's wantlist is tens to low hundreds of records. Thousands work, just slower on the first tracklist fill.
- `date_added` on a want item is ISO-8601 with an offset, as on collection items (`map-item.ts` already slices to `YYYY-MM-DD HH:MM:SS`).

### Sequencing and Gates

- **Gate A (after U1):** the probe confirms the endpoint shape. If it fails, re-plan before writing sync code.
- **Gate B (after U3):** a test seeds one owned, one wanted, one wanted-and-owned and one tracking row, and asserts that `collectionTotal`, every status count, the decade/genre/style facets under the collection scope, `selectReleaseIds`, `autoHuntCounts` and `inboxCounts` are identical to the same database without the wanted rows. U4+ is not worth building until this is green.

---

## Implementation Units

### U1. Probe the wantlist endpoint and record the shape

- **Goal:** Settle the wire format before designing around it.
- **Files:** `scripts/probe-discogs-wantlist.ts` (throwaway, deleted after), notes appended to `docs/plans/slskd-api-notes.md`.
- **Approach:** Build the client from `.env`, print the first want item raw plus `pagination`. Check: does an item carry `basic_information` with `artists`, `labels`, `formats`, `year`, `thumb`, `cover_image`, `genres`, `styles`? Does it carry `rating`, `folder_id` or `notes` (expected no — those are collection-only)? Is `id` the release id?
- **Test expectation:** None — this unit produces knowledge.
- **Verification:** The printed JSON is pasted into the PR description.

### U2. Client method, mapper, schema column, and sync

- **Goal:** Fetch the wantlist and mirror it into `releases`.
- **Files:** `src/discogs/client.ts`, `src/discogs/map-item.ts`, `src/discogs/sync-wantlist.ts` (new), `src/discogs/sync-collection.ts`, `src/app.ts`, `src/db/schema.ts`.
- **Approach:**
  - `client.fetchWantlistPage({ page, perPage, sort, sortOrder })` → `GET /users/{username}/wants`; type `DiscogsWantPage` reusing `DiscogsCollectionItem` with `rating`, `folder_id`, `notes` optional.
  - `toWantRecord(item)` in `map-item.ts` calls `toCollectionRecord` with an empty folder map and null field ids, so shared fields are mapped by one rule, and returns `{ record, wantlistAddedAt }`.
  - `src/db/schema.ts`: `addColumnIfMissing(db, "releases", "wantlist_added_at", "TEXT")` and a partial index `CREATE INDEX IF NOT EXISTS releases_wantlist_idx ON releases(wantlist_added_at) WHERE wantlist_added_at IS NOT NULL`.
  - `syncWantlist(db, { client, full, maxPages })`: walk pages; for each page run one `withTransaction` that (a) upserts new rows through `upsertNewReleases`, (b) `SELECT wantlist_added_at FROM releases WHERE release_id = ?` per item so a row that is new or whose date moved counts as changed, (c) sets it. Stop early only on a page whose every id already carried a want date (KTD5), unless `full`. After the walk, one chunked `UPDATE releases SET wantlist_added_at = NULL WHERE wantlist_added_at IS NOT NULL AND release_id NOT IN (seen)` (chunk the marks list, like `downloadErrorsOf` does). `emitChange({ kind: "collection" })` after the last transaction commits, only when `added + removed + moved > 0`. Return `{ added, removed, moved, seenIds }`.
  - `syncCollection` gains `wantlist?: boolean` (default true from the route) and calls `syncWantlist` **after** the collection walk so R7 holds; `SyncSummary` gains `wantlistAdded`, `wantlistRemoved`.
  - Route `POST /api/discogs/sync`: unchanged body; response grows the two counters.
- **Test expectation:** Unit tests over `fake-discogs.ts` (U7). No network.
- **Verification:** `yarn test`, `yarn typecheck`; against the live token, the reported wantlist count matches Discogs' own count for the account.

### U3. The wantlist scope on the read side

- **Goal:** List, facet and select wants on demand without moving a single collection number.
- **Files:** `src/releases/list-releases.ts`, `src/releases/release-detail.ts`, `src/app.ts`, `web/src/api.ts`.
- **Approach:**
  - Export `WANTLIST_ONLY = { sql: "wantlist_added_at IS NOT NULL", params: [] }` beside `IN_COLLECTION`.
  - `SelectionFilter` gains `wantlist?: boolean` (KTD3). `selectionWhere(filter)` emits `WANTLIST_ONLY` when it is set, `IN_COLLECTION` otherwise. The wantlist scope also means "also include owned-and-wanted" — `wantlist_added_at IS NOT NULL` already covers both.
  - `ListReleasesQuery` gains `wantlist?: boolean`. `listReleases` and `listFacetSummary` build their base clauses with the same switch. Counts (`statusRows`, `collectionTotal`) keep `in_collection = 1`, and the facet block under the wantlist scope runs over the want rows only (same code path, different `where`).
  - `ListReleasesResult` gains `wantlistTotal: number`, one `COUNT(*)` over `WANTLIST_ONLY`, on every list read so the switch renders without a second call.
  - `ReleaseListItem` and `ReleaseDetail.release` gain `wantlistAddedAt: string | null`.
  - `GET /api/releases` parses `?wantlist=1`; `?facetSummary=1` honours it; `parseSelectionFilter` accepts `wantlist: true` from a JSON body so `POST /api/batches` can search a wantlist scope.
- **Test expectation:** Gate B (U7), plus a route test for `?wantlist=1` and `?facetSummary=1&wantlist=1`.
- **Verification:** `yarn test:critical`, `yarn typecheck`.

### U4. Auto Hunt: the Include wantlist toggle

- **Goal:** R22–R25. The user's own question: "auto mode starts from the collection — add a toggle for include wantlist?"
- **Files:** `src/settings/auto-hunt-settings.ts`, `src/auto-hunt/eligibility.ts`, `src/auto-hunt/orchestrator.ts`, `src/app.ts`, `web/src/api.ts`, `web/src/components/AutoHuntView.vue`.
- **Approach:**
  - `AutoHuntSettings` gains `includeWantlist: boolean` (default false), stored as `auto_hunt_include_wantlist` = `"on"`/`"off"` in the `settings` table, read fresh in `loadAutoHuntSettings` like every other setting.
  - **One composition point.** Add `effectiveFilter(settings) = settings.includeWantlist ? { ...settings.filter, wantlist: true } : settings.filter` in `eligibility.ts`. The orchestrator already reads settings on every use, so `runTopUp`, `sweepDownloads`, `tryDownloadOne`, `snapshot`, `autoHuntCounts`, `releaseMatchesScope` and `scopeWithoutStatus` all take the effective filter. Nothing else learns about the toggle.
  - `normalizeAutoHuntFilter` must leave `wantlist` alone — the include flag is a scope, not a filter the user hand-built, so it is never persisted inside `filter`. `saveAutoHuntSettings` patches `includeWantlist` independently.
  - `PATCH /api/auto-hunt` accepts `includeWantlist: boolean` with the same validation shape as `enabled`, allowed while running (unlike `filter`, which is refused while on): it takes effect on the next top-up, which is what R25 asks for. `GET /api/auto-hunt` and the 503 stub both return it. Also add `wantlist: true` to the filter parser (`parseSelectionFilter` in `src/app.ts`, ~line 256) so U3's batch route can express the same scope — without it the toggle works for Auto Hunt but "hunt everything matching" silently drops the scope.
  - `AutoHuntView.vue`: a labelled switch next to the enable control, text "Include wantlist", hint "Also hunt records on your Discogs wantlist. Off means Auto Hunt only touches your collection." The scope sentence in the phase strip mentions wants when on. **This is the one screen that needs no new facet plumbing:** its facets come from `useSelectionFilterFacets` over its own fields, which call the facet endpoint without a scope, so they keep describing the collection. The switch must therefore say what it changes — the strip already renders `scopeTotal`, which moves when the toggle flips because `snapshot()` reads the effective filter.
- **Test expectation:** in `tests/wantlist-isolation.test.ts` — with the flag off, `selectIdsForHuntStatuses` over a scope containing one unsearched want returns no want id; with it on, it does. Also: the flag survives a save/load round-trip and is never merged into `filter`.
- **Verification:** `yarn test`, `yarn typecheck`; manual pass with `yarn scratch` (fake slskd) — flip the switch, watch the "Need search" count include the seeded want.

### U5. The Library scope switch and the want marker

- **Goal:** R17–R19. Make wants reachable from the Library without inventing a page.
- **Files:** `web/src/query.ts`, `web/src/App.vue`, `web/src/components/ReleaseRow.vue`, `web/src/icons.ts`, `web/src/api.ts`.
- **Approach:**
  - `ListQuery` gains `wantlist: boolean` (default false); `parseListQuery`/`toSearch` round-trip `?wantlist=1` and add it to the known-keys set so it is not stripped as junk. Picking a status tab turns the wantlist scope off, exactly like `coverage` does today (`pickStatus`).
  - Toolbar: a two-button segment `Collection | Wantlist <count>` after the status tabs, styled like the existing "Short albums" extra button. In the Wantlist scope the status tabs render their wantlist-scoped counts, and the SortSelect keeps working (artist/title/year/added all read columns a want row has). Keep it to that; do not add want-specific sorts in v1.
  - `libraryFacetFilter()` carries `wantlist`, so decade/genre/style facets describe wants when the scope is on.
  - `ReleaseRow.vue` gains a `wanted` prop rendering a bookmark glyph with a `title="On your Discogs wantlist"`. Add the glyph to `web/src/icons.ts` if none fits.
  - Summary line renders `· N wanted` when `wantlistTotal > 0`.
- **Test expectation:** `tests/web-query.test.ts` — round-trip, junk rejection, status-tab reset.
- **Verification:** `yarn typecheck`; manual pass against seeded wants.

### U6. Release panel affordance and tracklist backfill

- **Goal:** R20 and KTD7.
- **Files:** `web/src/components/ReleasePanel.vue`, `src/app.ts`, `src/discogs/sync-wantlist.ts`, `web/src/api.ts`.
- **Approach:**
  - `DELETE /api/releases/:id/wantlist` → `removeWant(db, releaseId)`: NULL the column, `logActivity` naming the caveat, `emitChange({ kind: "release", releaseId })`. Idempotent; 404 only when the row does not exist.
  - Panel: "On your Discogs wantlist since <date>" with a **Remove from wantlist** text button and the one-line hint. No Discogs write.
  - After `syncWantlist` commits, take the touched ids with `tracklist IS NULL`, cap at 50, and call `fetchTracklistsInBackground(db, client, ids)`. A later sync picks up the rest; each arrival emits its own `release` change, so the UI corrects itself without polling.
- **Test expectation:** route test for clearing (sets the column, emits, second call is a no-op, owned-and-wanted becomes owned-only); a unit test for the 50 cap and the exclusion of ids that already have a tracklist.
- **Verification:** `yarn test`, `yarn typecheck`.

### U7. Tests and the isolation guard

- **Goal:** Gate B, and a net that fails the day a want is counted as a record.
- **Files:** `tests/wantlist-sync.test.ts` (new), `tests/wantlist-isolation.test.ts` (new), `tests/releases-api.test.ts`, `tests/web-query.test.ts`, `tests/helpers/fake-discogs.ts`.
- **Approach:**
  - `fake-discogs.ts` gains `wantlistPages` and serves `GET /users/*/wants`.
  - `wantlist-sync.test.ts`: inserts on a fresh DB; a want that becomes owned collapses to one row with both flags; a want removed on Discogs is cleared; an all-known page stops the walk; `full` does not; the early stop does **not** fire on a page where one id lost its flag.
  - `wantlist-isolation.test.ts`: the Gate B comparison, plus the two Auto Hunt assertions from U4, plus `?wantlist=1` returning only wants while `collectionTotal` stays collection-only.
  - `releases-api.test.ts`: response shape gains `wantlistTotal` without changing existing numbers.
- **Verification:** `yarn test:critical`, `yarn test`, `yarn typecheck`, then `yarn verify:release` before any handoff, per the repo's release rule.

---

## Risks

- **R-a: a want leaks into a collection number.** The highest-impact failure: the user reads "37 records" as owned. Mitigated by KTD2/KTD4 (wants are `in_collection = 0`, so existing counts cannot see them) and pinned by U7.
- **R-b: the sync clears flags it should not.** The early-stop guard (KTD5) is the sharp edge: a page counts as done only when every id already carries a want date.
- **R-c: Auto Hunt hunts wants by accident.** The toggle defaults off, `includeWantlist` never enters `filter`, and the test asserts ids rather than counts.
- **R-d: Auto Hunt's toggle interacts badly with a scope the user built.** The filter may already say `status: not_searched`; adding wants must union, not replace. `effectiveFilter` spreads the filter first, so the only change is the scope field.
- **R-e: Discogs changes the want endpoint shape.** U1 is the gate; a mismatch is a re-plan.
- **R-f: local removal is silently undone.** The activity line and the panel hint exist so the next sync is never a surprise.

## Open Questions

- Should the Wantlist scope offer "Hunt all wanted" as a one-shot bulk search? It is now one button away (`POST /api/batches` with `{ filter: { wantlist: true } }`), but the Auto Hunt toggle may make it redundant. Leaning: skip in v1, revisit after the toggle ships.
- Do want rows belong in the Downloads view once they are fetching? Leaning no: Downloads reads statuses over `in_collection = 1`, so a downloading want shows only in the Wantlist scope. If that reads badly, relax Downloads' predicate for that single status rather than adding a second list.
