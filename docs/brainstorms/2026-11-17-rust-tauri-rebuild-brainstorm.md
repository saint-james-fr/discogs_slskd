---
date: 2026-11-17
topic: rust-tauri-rebuild
status: draft
---

# Rust / Tauri / Vue rebuild — brainstorm

This document captures **Step 1** (user stories), **Step 2** (how the app works today), and **Step 3** (target stack and design directions) for a ground-up rebuild in **Rust + Tauri + Vue**. **No implementation** is implied here — planning and alignment only.

**Constraints from product direction:**

- **Keep how it looks.** Tokens, layout, and component visuals stay as they are today (`web/src/*.css`, existing Vue markup/classes).
- **Change how the frontend is structured.** Vue should follow common best practices (router-first views, domain composables/stores, thin API layer) instead of a monolithic shell.
- **Rust** for the server core, workers, SQLite, and slskd/Discogs clients.
- **Tauri** for desktop shell: bundled slskd/ffmpeg lifecycle, native folder dialogs, single-instance, tray.

Deeper module- and route-level detail lives in companion doc: [`2026-11-17-rust-tauri-rebuild-architecture-reference.md`](./2026-11-17-rust-tauri-rebuild-architecture-reference.md).

---

## What we're building (rebuild scope)

A **local-only** desktop app that:

1. Mirrors your **Discogs collection** (and optionally **wantlist**) in SQLite.
2. **Searches Soulseek** via a local **slskd** HTTP API, in controlled batches.
3. Lets you **review ranked candidates**, **download** explicitly or via automation, and **fail over** across peers and sources.
4. **Files finished albums** into a library folder, with optional **tags**, **embedded cover art**, and **multi-source mixes**.
5. Surfaces **human decisions** in **Needs you** while **Handling** and **Hunt** show work still in flight.
6. Pushes **live updates** to the UI over WebSocket after every committed write.

The rebuild should preserve **behavioral parity** first, then improve **concurrency clarity**, **testability**, and **operational efficiency** (fewer ad-hoc timers, explicit job ownership).

---

## Why consider a rebuild

The Node/Electron codebase proved the flows: acquisition rank, failover, inbox lanes, auto-hunt, gap logic, and live events. Pain points that motivate Rust/Tauri:

| Area | Observation |
|------|-------------|
| **Runtime** | Single Node process runs API + several logical workers via callbacks and `setInterval`; coupling is visible in `src/server.ts` (`onBatchCompleted` chains). |
| **SQLite** | Synchronous `node:sqlite` is simple but blocks the event loop under heavy read paths (large collections). |
| **Shell** | Electron + separate bundling pipeline; Tauri targets a smaller shell with explicit IPC. |
| **Frontend** | Large `App.vue` owns routing, data loading, and cross-view state; types are shared by importing `src/` into `web/`. |
| **Types** | TS types in `src/` consumed by Vue will not exist in Rust; need an explicit API contract. |

---

## Step 1 — User stories (by category)

Stories are written as **bullet capabilities** with enough detail to become acceptance criteria later. **Actor** is always the local user; there is no multi-user auth.

### Product review — 2026-11-17

Status legend: **Decided** = goes into the rebuild scope as written. **Explore** = needs its own brainstorm pass before it becomes stories. **Suggested** = proposed by the agent, not yet reviewed.

| # | Idea | Status | Notes from the codebase |
|---|------|--------|-------------------------|
| P1 | Drop CSV import; Discogs sync is the only collection source | **Decided** | Removes `src/import/`, `POST /api/imports`, the Settings CSV picker and the "tracking row adopted by CSV" path. Discogs token becomes **required** at onboarding. |
| P2 | Auto-sync Discogs at launch and right after onboarding, including enrich (genres, styles, covers) | **Decided** | Today: a one-shot `startup-sync` flag plus separate Sync / Enrich buttons. Target: incremental sync + enrich on every launch, full sync after onboarding. Buttons stay for a forced full sync. |
| P3 | Link to the Discogs release page from a release page | **Decided** | `discogsReleaseUrl` exists in `web/src/discogs-url.ts` but nothing imports it. |
| P4 | Wantlist as a first-class entity (today: a flag on `releases`) | **Decided: no** — the wantlist is just a **scope** (Collection / Wantlist / Other), with no behavior of its own. The flag is enough; it keeps today's sync, list, auto-scope option and local-only removal. | Today: `?wantlist=1` scope, `includeWantlist` on auto-hunt, local-only removal (`DELETE /api/releases/:id/wantlist`). |
| P5 | Tracks as a first-class entity | **Decided** — see [P5 brainstorm](./2026-11-17-p5-tracks-first-class-brainstorm.md) | Track identity today is derived from **file names** (`trackKeyOf`, `looseTrackKeyOf`), not from Discogs tracklist positions. Cherry-picks, gaps and coverage all sit on top of that. |
| P6 | Manual search rethought; the best-candidate engine applies to it too | **Decided** — see [P6 brainstorm](./2026-11-17-p6-manual-search-brainstorm.md) | Manual search today is a side path (`in_collection = 0` tracking rows, release/track mode). |
| P7 | Command palette and search also find collection and wantlist items | **Decided** — see [P7 brainstorm](./2026-11-17-p7-palette-search-brainstorm.md) | Palette today is navigation and actions only. |
| P8 | Missing tracklist / gap scout / incomplete reworked as continuous automation | **Decided** — see [P8 brainstorm](./2026-11-17-p8-missing-tracks-brainstorm.md) | Today: manual tracklist entry, queued tracks don't show visible progress, and three overlapping mechanisms (`gap-scout`, `gap-incomplete` policy, `incomplete_album` lane + opt-in). |
| P9 | Duplicate detection used on every download (size, tracklist, naming) | **Decided** — see [P9 brainstorm](./2026-11-17-p9-duplicates-brainstorm.md) | Logic is spread across `album-coverage`, `reconcile-completed`, `settle-release`, `finalize-release`, `cleanup`, `track-key`. There is no single "do I already have this track?" gate before queueing. |
| P10 | Metadata enrichment + renaming from the Discogs tracklist (artist, title, album, genres, cover) for iTunes / Rekordbox | **Decided** — see [P10 brainstorm](./2026-11-17-p10-tags-renaming-brainstorm.md) | Today: fills **empty** tags only, never renames files; covers are embedded (works well). |
| P11 | Auto mode with granularity: global, or only collection → search, or only search → transfer (best candidates) | **Decided** | Today: one auto-hunt switch that does both stages for a filter scope. |

**Suggested order for the explore passes:** P5 (tracks) comes first, because P8 (gaps), P9 (duplicates), P10 (tags/renaming) and part of P6 (manual track search) all depend on how a track is identified. Then P9, then P8, then P10, then P6, then P7, then P4.

### Explore briefs (inputs for future brainstorms)

> **Superseded 2026-11-17.** All explore items now have decisions; see the per-item brainstorm docs linked in the table above. The briefs below are kept as the original framing. Where they disagree with a per-item doc, the per-item doc wins.

**P4 — Wantlist as an entity.** Question to answer: does the wantlist need its own behavior (priority, "buy instead", notify when found, different quality floor), or only its own list? If only a list, the flag is enough and a dedicated route plus filter covers it. If the user wants "found it on Soulseek → maybe I don't buy the vinyl", it needs its own lifecycle.

**P5 — Tracks as entities.** Make the **Discogs tracklist position** (A1, B2…) the canonical track key and map files onto it. Track-level questions:
- Per-track state: wanted / not wanted / queued / downloading / in library / failed / below floor.
- Cherry-pick a subset of a vinyl ("I only want A2 and B1") as a first-class intent, not a side effect of a partial download.
- A track queue view: which tracks are being hunted, from which peers, with retries visible per track.
- Release status becomes a **rollup** of its wanted tracks instead of the only state.

**P6 — Manual search.** Run the same pipeline as collection hunts: Discogs identity → tracklist → ranking (acquisition rank) → duplicate check → transfer → filing/tags. Open questions: does a manual search create a real (non-collection) release with a tracklist? Does a manual track search attach to a release, or live as a standalone track?

**P7 — Palette search.** Search artist/title/label/catalog number across collection and wantlist, plus jump to a release page, plus "hunt this" from the result. Open question: does it also trigger a Soulseek manual search when nothing local matches?

**P8 — Gaps.** Target behavior: if a release has wanted tracks missing and sources exist above the floor, the app keeps trying on its own (backoff, peer rotation) with visible per-track progress, and only asks the user when it is truly stuck. Replace the three mechanisms with one "wanted tracks still missing" policy. The tracklist comes from Discogs automatically (P2), so manual entry should be rare.

**P9 — Duplicates.** Known cause (from review): past duplicates came from **darksoulseek's own repeated passes** on the same release (retries, failovers, mixes, gap fills, re-searches), not from music already on disk. So the gate must cover everything the app itself queues. One identity gate, run **before queueing** (and again at settle), that answers "is this track already in the library or in flight?" using tracklist position, duration (Discogs has durations), size and normalized names. Must also apply to mixed sources and gap fills, where duplicates are most likely.

**P10 — Tags and renaming.** Write full tags from the Discogs tracklist (track artist, title, album, album artist, track number/position, year, label, catalog number, genres/styles, cover). Rename files with a configurable template. Open questions: overwrite existing tags or not; WAV/AIFF tag container choice for Rekordbox; renaming files that already exist in the library.

### Additional suggestions — reviewed 2026-11-17

| # | Suggestion | Status | Outcome |
|---|------------|--------|---------|
| S1 | Adopt an existing music folder at onboarding | **Dropped** | Not the duplicate source. Past duplicates came from darksoulseek's own repeated passes (an internal defect), which belongs in P9. |
| S2 | Check files before filing | **Decided, narrowed** | Only a cheap **size vs duration** check that catches obviously broken or fake files (e.g. a 1 MB "FLAC" for a 4-minute track). No full staging or verification pipeline. |
| S3 | Keep upgrading quality after filing | **Dropped** | Not wanted. Open point for the rebuild: decide whether today's daily `re-search-low-quality.ts` job is removed too. |
| S4 | Share the library through slskd | **Dropped as a feature; replaced by S4b** | Sharing is not an option for now. |
| S4b | **Handle peers that refuse non-sharers** | **Decided** | See brief below. Today these refusals count as normal failures. |
| S5 | Playlist export | **Parked** | An interesting experience, but it has to be built on real file paths in the library (after renaming, mixes, moves), so it depends on P5 and P10. |
| S6 | Per-release history of attempts | **Decided** | — |
| S7 | Peer reputation, good and bad | **Decided** | — |
| S8 | Remember which search query worked for a release | **Decided** | — |
| S9 | Desktop notifications | **Dropped** | — |
| S10 | Flag releases removed from Discogs | **Dropped** | — |
| S11 | Schedules and bandwidth limits | **Schedules: decided. Limits: dropped** | Details below; only the schedule part stays. |

> **Superseded 2026-11-17.** The specs for S2, S4b, S6, S7, S8 and S11 are in [small items brainstorm](./2026-11-17-small-items-brainstorm.md); where the briefs below differ (S2 suspect sources are hidden entirely, S6 is one release timeline, S7 is name color only with no manual control), that doc wins.

#### S2 — Size vs duration check (decided)

- For each downloaded file, compare its size to its expected duration (from the Discogs tracklist, or from the file itself) and its format.
- Flag files far below what the format requires, e.g. lossless audio usually needs roughly 5 MB per minute or more, so a 1 MB 4-minute FLAC is clearly wrong.
- A flagged file is treated like a failed transfer: try the next source for that track. It is not filed.
- The same check can run on **candidates before queueing**, when sizes are known from search results and durations from Discogs, so obviously fake sources are never picked.

#### S4b — Peers that refuse non-sharers (decided)

What the code does today:
- A refused transfer marks that peer as failed **for that release only** (`markFailedPeers` in `src/downloads/switch-candidate.ts`). The same peer can be picked first again on every other release.
- The refusal message is classified as a generic "Source refused the request" (`classifyDownloadFailure` → `enqueue`). "This peer refuses users who share nothing" can't be told apart from other refusals.
- The retry ladder tries "the same peer again" after other sources; a peer with this policy will refuse again.

Target stories:
- When a peer refuses because we share nothing (detected from the refusal text, or after N refusals across releases), remember it as a **peer-level** fact, not a per-release failure.
- Those peers rank last or are skipped in candidate ranking for **every** release, and the retry ladder never sends them a "same peer again" attempt.
- A release never ends up failed only because its sources refused non-sharers. If those were the only sources, it says so plainly ("All sources refuse users who don't share files") instead of a generic failure.
- Fits into S7 peer reputation as one of its negative signals.

#### S6 — Per-release history (decided)

- A timeline on the release page: each search (query used, number of results, best tier found), each download attempt (peer, files, outcome, failure reason, duration), each failover, retry, auto-retry and settle.
- Answers "why isn't this downloading?" without the activity log.
- Data mostly exists already (searches, candidates with `rejected_at`, downloads, activity log); the gap is a per-release, readable view and keeping attempt rows instead of overwriting them.

#### S7 — Peer reputation (decided)

- Positive signals: completed transfers, average speed, time to first byte, low queue wait.
- Negative signals: queue expiries (exists today, 7-day window), stalls, refusals, refusal of non-sharers (S4b), files failing the S2 check.
- Reputation is a ranking input within the same quality tier and coverage. It never lifts a worse-quality source above a better one.

#### S8 — Query memory (decided)

- Store, per release, the query text that produced usable candidates.
- Retries, escalation re-searches and gap searches start from that query instead of rebuilding a default one.
- If the user edits the query (e.g. after "search stopped"), that edit becomes the remembered query once it returns results.

#### S11 — Schedules (decided) and bandwidth limits (dropped)

Decision: build **schedules** only. Bandwidth and concurrency limits are dropped. Still to settle in the schedules spec: whether running transfers finish or pause when the window closes, and one shared window vs one per auto stage.

What it would mean, as two separate controls:

**1. Schedules (when automation may run).**
- A time window per auto stage, e.g. "collection → search: 01:00–08:00", "search → transfer: always".
- Outside the window, the stage starts nothing new. Question to settle: do transfers already running finish, or pause until the window opens again?
- Manual actions always run, whatever the schedule.
- Use cases: the machine is used for calls or gaming during the day; the connection is shared with a household; the laptop is mostly asleep in the daytime.

**2. Bandwidth and concurrency limits (how much runs at once).**
- **Max download speed**: slskd has its own global download speed limit and slot settings, which the app could set (to be checked against the bundled slskd version). Applied by slskd, not by the app.
- **Max releases in flight**: how many releases the app downloads at the same time. Applied by the app (today it's not capped directly; bulk jobs are paced instead).
- **Max concurrent searches**: fixed at 2 today; could become a setting.

Things to watch:
- A speed cap must not trigger stall detection. Today a stall means no bytes for 2 minutes, so a slow but moving transfer is fine. Any future "too slow" rule would have to account for the cap.
- Queue timers (5 minutes) keep running while a window is closed. Pausing should also pause those timers, the same way the offline-skip clock only counts while the app runs.

Simplest useful version: one "auto only between HH:MM and HH:MM" window shared by both stages, plus one "max releases downloading at once" setting. Per-stage windows and speed caps can come later if needed.

### 1. Onboarding & first run

- On a fresh database, opening the app redirects to **`/setup`** until onboarding completes (`settings.onboarding_done`).
- **Step: folders** — User picks or types download, incomplete, and library paths; app can create missing directories; **Browse** uses the native folder dialog (Tauri/Electron), not a web path picker.
- **Step: Soulseek** — User chooses a **dedicated slskd account** (not SoulseekQt credentials); wizard generates API key, writes boot config, warns if swapping accounts would restart the engine.
- **Step: Discogs (required, P1)** — Username + token; validated live. Without CSV import there is no other collection source.
- **Step: preferences** — Quality floor; auto mode granularity (P11) off by default.
- **After finish (P2)** — A **full Discogs sync + enrich** starts automatically; the user lands on the Library and watches it fill in.
- **Finish** — User must **restart** (or shell restarts server) so boot-only env is loaded; optional “open app” after restart.
- **Port forwarding** — Wizard explains TCP **50300**, offers **Check again** / external reachability probe; searches may return zero results until fixed.
- **Re-run wizard** — Safe; preserves API key; blocks accidental Soulseek account swap without confirmation.
- **Without wizard** — `.env` + Docker/slkd still supported for power users; DB settings override stale `.env` for non-boot keys.

**Success:** User can run a test search that returns results, and Settings shows `slskdConfigured: true` without exposing secrets.

### 2. Desktop shell & engine lifecycle

- App binds **127.0.0.1** only; no remote access by default.
- Shell **spawns bundled slskd** per platform (`dist/slskd-<target>/`), writes pid/log under user data dir.
- Tray/menu: **Start/stop engine**, **Quit**, open **data / library / downloads** folders.
- **ffmpeg** bundled for cover embed and file probes — never require user install.
- Packaged builds are **unsigned** on macOS with documented quarantine steps; data lives in `~/Library/Application Support/darksoulseek` (or platform equivalent).

### 3. Discogs sync (only collection source)

- **No CSV import (P1, decided)** — Removed from scope.
- **Auto-sync at launch (P2, decided)** — Incremental sync (newest pages until a known one) + enrich (genres, styles, covers) on every launch, without blocking the UI or health check.
- **Full sync after onboarding (P2, decided)** — First run walks every page.
- **Manual full sync** — Settings button still forces a full walk (finds records added long ago).
- **Never deletes** — Releases removed from Discogs keep their row (see S10 for a "removed" flag).
- **Wantlist sync** — Same pass as the collection; list view at `/wantlist` (entity question: P4, explore).
- **Tracking rows** — Manual search for non-collection releases uses `in_collection = 0`; sync **adopts** the row instead of duplicating (may change with P6).

### 4. Library browsing

- **Library** (`/`) — Paginated list with facets: genre, decade, letter, status, coverage, selection filters; sort keys (artist, title, year, added, Discogs date added).
- **URL is state** — Filters and page in query string; search box updates history replace-state so Back works.
- **Release routes** — `/release/:id`, `/release/:id/compare`, `/release/:id/missing` for panel, resolution, gap workspace.
- **Discogs link (P3, decided)** — Release page shows a link that opens the Discogs release page in the browser.
- **Bulk actions** — Search all matching filter (chunked, max ~2000), search selection, download best, retry — gated by **action eligibility** (server + `work-queue` pending sets).
- **Command palette** — Navigation and actions without mouse. Searching collection and wantlist items from it: P7, explore.
- **Density toggle** — Compact vs comfortable list rows.

### 5. Hunt — search queue (`/hunt/queue`)

- Queue **one release**, **selection**, or **filter-defined batch**; batches chunked (`MAX_BATCH_CHUNK`); concurrency and timeout from settings.
- **Waiting states:** `search_queued`, `searching`, `candidates_found` (still in queue until user downloads or automation takes over).
- **Remove from search** — Returns release to prior searchable state.
- **Monitor integration** — Activity log lines for batch start/finish, per-release search outcomes.
- **Recovery** — On startup: `recoverInterruptedWork`, `recoverStuckSearches`; maintenance endpoint for manual recover.
- **Rate limits** — slskd 429 handled with backoff (user may see brief delays).

### 6. Hunt — transfers (`/hunt/transfers`)

- **Active downloads API** merges DB rows + **download_telemetry** (speed, %, slskd state, stall/queue clocks).
- User can **queue** folder, **cherry-pick tracks**, **download best** (rank 1 by acquisition rank), **cancel**, **retry**, **switch candidate**.
- **Moves-on countdown** — UI shows when a queued or stalled file will move to the next source, from server-computed deadlines.
- **Settle** — When all required files complete, move/rename into `LIBRARY_DIR/Artist - Title/`; handle name clashes with ` (2)` suffix. A single duplicate gate before queueing and at settle: P9, explore.
- **Mix** — Queue additional tracks from another candidate into same album folder (`POST .../mix`).
- **Volume offline** — If download/incomplete/library roots unreadable: pause settle/failover; banner via `paths` live event; heal on recovery.

### 7. Hunt — auto (`/hunt/auto`)

- **Granularity (P11, decided)** — Two independently switchable stages, plus a global switch that turns both on:
  - **Collection → search**: automatically queue searches for releases in scope.
  - **Search → transfer**: automatically download the best candidate (acquisition rank, above floor, not contested) for releases that have results.
  - Each stage shares the same scope filter; either can run alone (e.g. search everything automatically, but pick downloads by hand).
- **Auto-hunt** — Scoped filter (same vocabulary as library filters); phases: off / running / paused / done, shown per stage.
- Pauses when: disk guard blocks, paths offline, only human-needed candidates remain (`candidates_found` below floor or contested).
- Sweeps: top-up searches, download-best for eligible statuses, coordinated with batch runner idle.
- User can enable/disable and inspect counts without exposing internal timers.

### 8. Candidate review & acquisition rank

- **Search** produces **candidates** (folders or files) and **candidate_files** with tier, size, match score, peer stats.
- **Ranking** uses **acquisition rank**: tracklist **coverage first**, then **quality tier**, then completeness within tier, match score, peer speed/slots/queue.
- **Quality floor** — Below-floor candidates visible but flagged; bulk download may refuse unless `allow_below_floor`.
- **Resolution modal** — When best sound vs most complete disagree (**contested**), user compares up to three columns side by side (`pickResolutionColumns`).
- **Transcode check** — Optional ffmpeg verdict on suspect files; cached in schema startup repair paths.
- **Explicit download** — Default path requires user click; automation is settings-driven.

### 9. Download failover & peer memory

- **Offline peer** — Skip peer for `offline_skip_minutes` (accrued only while app runs).
- **Queue limit** — ~5 minutes queued at peer → try next source for that track.
- **Stall limit** — ~2 minutes without bytes → same.
- ~~**Hedge (optional)** — Second peer for same track if no start after ~45s and slot free; first start wins; loser **superseded**.~~ **Dropped in the rebuild (2026-11-17):** per-track failover plus peer reputation (S7) cover it.
- **Release failed** only when no sources remain for outstanding tracks.
- **Peer queue expiries** — Peers that burned queue twice in 7 days rank lower in candidate list.
- **Batch 404 debounce** — slskd lost transfer: 3 consecutive poll 404s before marking lost (clears on success).

### 10. Retries & escalation

- **Manual retry** — Same ladder as automatic: alternate sources, then same peer again.
- **Auto-retry** — Timer per failed **download** (not search); exponential backoff from setting (default 30m), cap 1 day, max 5 attempts; only **download errors** (`failure_kind`).
- **Handling view** (`/handling`) — Failures still inside auto-retry budget: attempt *n*/5, next try time; manual retry resets budget.
- **Needs you → download gave up** — Auto-retry exhausted; optional **post-retry escalation** re-queues search (`queueEscalationSearch` after exhaustion hook).
- **Bulk retry** — `POST /api/retry` with release ids; paced **bulk work runner** job.

### 11. Needs you (inbox lanes)

Sidebar badge counts **actionable** lanes (excludes backlog `searched_no_match`). Lanes (`/needs-you/:lane`):

| Lane | User need | Typical action |
|------|-----------|----------------|
| `library` | Download completed but library move failed | Fix path permissions/disk; retry |
| `contested` | Best tier/coverage tie needs human pick | Compare → resolve |
| `incomplete_album` | Tracklist gaps on downloaded albums | Open missing workspace; hunt gaps; dismiss/opt-in |
| `below_floor` | Only sub-floor sources exist | Hunt again or take anyway |
| `search_failed` | Search errored | Edit query; hunt again |
| `download_gave_up` | Out of auto-retries | Retry or new search |
| `searched_no_match` | Hunt finished empty | Backlog; not in badge |

- **Handling** is separate from badge lanes: timer-owned failures still retrying.
- Row actions respect **action eligibility**; bulk actions are lane-contextual (not generic “retry all failed”).

### 12. Incomplete albums & gap scout

> **Under rework (P8, explore).** The stories below describe today's behavior. Known pain: tracklist often entered by hand, queued gap tracks show no visible progress, three overlapping mechanisms. Target direction: one continuous "wanted tracks still missing" policy, depending on P5 (tracks as entities).

- **Tracklist** from Discogs cache when configured; **coverage** drives rank and incomplete lane.
- **Missing workspace** (`/release/:id/missing`) — Per-track gap hunt, queue gap downloads.
- **Gap incomplete policy** — After search settles, auto-queue missing tracks when rules allow (`applyIncompleteGapPolicy`).
- **Gap scout scheduler** — Background searches for gaps when search queue idle (`createGapScoutScheduler`).
- **Dismiss / opt-in** — User can dismiss incomplete album nag or opt backlog releases into auto gap queue.

### 13. Manual search (`/search`)

> **Under rework (P6, explore).** Today's behavior below. Target direction: manual search goes through the same identity → ranking → duplicate check → transfer → filing pipeline as collection hunts.

- Free-text Soulseek query; **release vs track** mode (persisted in `localStorage`).
- Optional Discogs lookup to label card; **Not the release you meant?** picks another Discogs id and re-runs.
- Does not pollute collection counts for `in_collection = 0` rows.
- **Recent manual searches** list for return visits.

### 14. Settings & configuration

- **GET/PUT /api/settings** — Page size, match mode, tier order, search limits, auto-retry, auto-hunt, transfer/offline skip (the hedge setting goes away with hedging), Discogs credentials (stored server-side; GET returns booleans only for secrets).
- **Restart-required** vs **immediate** settings documented in README table (batch size, concurrency, library path, etc.).
- **Discogs actions** — Sync, enrich, wantlist sync; disabled with 503 if not configured.
- **Library maintenance** — Bulk cover embed, tag write, cleanup dangling paths. Full tagging and renaming from the Discogs tracklist: P10, explore.
- **Connections** — slskd reachability, port check, folder alignment with engine mounts.
- **Danger zone** — Clear search queue, cancel all downloads, stop automation.

### 15. Diagnostics & observability

- **Diagnostics** (`/diagnostics` or monitor-style views) — Work queue snapshot, search queue, bulk job progress.
- **Statistics** (`/stats`) — Collection/acquisition stats charts.
- **Help** (`/help`) — In-app guidance.
- **Doctor** — Health report, integrity check, diagnostic bundle export for support.
- **Activity log** — Streamed via live `activity` events; footer shows recent lines.
- **Disk space** — Optional deep scan for low-space guard blocking auto-hunt/downloads.

### 16. Live UI contract

- Browser opens **WebSocket** `GET /api/live`; sends `{ lastId }` on connect.
- Server **replays** journal rows after `lastId`, or sends **`resync`** if horizon exceeded or journal unreadable.
- **`LiveChange` kinds:** `release`, `batch`, `bulk_job`, `collection`, `activity`, `paths`.
- Payloads are **ids only**; UI refetches affected rows (no full object push).
- **Invariant:** every SQL write to domain tables emits after commit (see `.cursor/rules/live-updates-events.mdc`).
- **No polling** for data the socket owns (exception: intentional slow polls like disk space when documented).

---

## Step 2 — Current architecture (summary)

Full detail: [architecture reference](./2026-11-17-rust-tauri-rebuild-architecture-reference.md).

### Logical components

```
Vue SPA (web/src)
    │  REST /api/*
    │  WS  /api/live
    ▼
Fastify app (src/app.ts) — routes only; collaborators injected
    │
    ├── SQLite (app.db) — domains under src/<name>/
    ├── Live journal (live_events) + WebSocket broadcast
    ├── Batch runner — slskd search batches, 1s poll
    ├── Download service — slskd transfer poll (~3s)
    ├── Bulk work runner — paced retry / download-best jobs
    ├── Auto-hunt orchestrator — scoped automation
    ├── Gap scout scheduler — idle gap searches
    └── Discogs client — sync/enrich/tracklist (optional)

External: slskd HTTP API, Discogs HTTP API
Shell: Electron — slskd child process, folder dialogs, tray
```

### Release status machine (simplified)

| Status | Meaning |
|--------|---------|
| `not_searched` | In collection; no search yet |
| `search_queued` / `searching` | In batch runner |
| `candidates_found` | Results ready; may need pick or automation |
| `queued` / `downloading` | Active acquisition |
| `downloaded` | In library |
| `no_good_match` | Search done; nothing acceptable |
| `failed` | Terminal error; `failure_reason` / `failure_kind` drive inbox |

Downloads have their own `DOWNLOAD_STATE` including `superseded` for hedge losers (today's app; the rebuild has no hedging, so no `superseded` state).

### Startup order (matters for rebuild)

From `src/server.ts` (abridged):

1. Load env, open DB, create **live journal**, run **install migrations**.
2. Migrate legacy Redis data if present; create **clock** + **telemetry** stores (SQLite tables).
3. Build **slskd client** (null if unconfigured).
4. **Download service** with auto-retry exhaustion → escalation search hook.
5. **Auto-hunt**, **batch runner**, **gap scout**, **bulk work runner** (interdependent refs).
6. **buildApp** + **registerLiveSocket**; journal.subscribe → broadcast.
7. Listen; then **recover** interrupted batches, bulk jobs, downloads; startup sync, schema repairs, gap sweeps.

This graph is the main **coupling** a Rust redesign should untangle into explicit supervisors.

---

## Step 3 — Target architecture (Rust / Tauri / Vue)

> **Superseded 2026-11-17** by the [architecture brainstorm](./2026-11-17-architecture-brainstorm.md) (defect analysis, target design, decisions: Tauri IPC only, hand-rolled SQLite job runtime, sidecar + optional external slskd, migration offered at first launch). The sketch below is the earlier draft; where it differs (e.g. Axum HTTP server), the architecture doc wins.

### Stack choices

| Layer | Target | Notes |
|-------|--------|------|
| UI | Vue 3 + script setup | Keep CSS/components; introduce **Vue Router** routes matching `web/src/route.ts` |
| Shell | Tauri 2 | IPC for folders, engine process, deep links; embed `dist/web` |
| API | Axum or Actix (TBD) | Localhost only; static file serve in production |
| Realtime | WebSocket | Parity with replay/resync protocol |
| DB | SQLite (`rusqlite` or `sqlx` with single-writer discipline) | Same schema initially; migrations ported from `src/migrations/` |
| Workers | Tokio tasks + channels | One supervisor; typed job queue |
| slskd | Rust HTTP client crate | Trait for `FakeSlskd` in tests |
| Discogs | reqwest client | Rate limit + pagination preserved |

### Proposed Rust workspace layout (draft)

```
darksoulseek/
  crates/
    core/           # domain logic, no HTTP
    db/             # schema, migrations, repositories
    slskd/          # API client + types
    discogs/        # API client
    workers/        # batch, download poll, bulk, auto_hunt, gap_scout
    live/           # journal + change enum
    api/            # HTTP + WS routes, DTOs
  app-tauri/        # Tauri main, commands, engine spawn
  web/              # Vue (unchanged look, refactored structure)
```

**API contract:** Generate TypeScript types from OpenAPI or `typeshare` from Rust DTOs — replace `web` importing `../../src/*.ts` for runtime types.

### Frontend refactor (look unchanged)

- **Router** — One route record per `AppView` + hunt stage + needs-you lane + release subroutes.
- **Stores (Pinia)** — `live`, `settings`, `workQueue`, `releases` (list cache keyed by query), `releaseDetail` (panel).
- **Composables** — `useLive`, `useActionEligibility`, `useListQuery` (URL sync).
- **Shell** — Thin layout: rail, dock, router-view; no 3k-line `App.vue`.
- **Types** — Only from `api/generated` or shared package, not from Rust source paths.

### Worker model (improvement theme)

Replace callback chains with a **single work scheduler**:

- **Search jobs** — Batch chunks; capacity limit; cancel tokens.
- **Transfer reconcile** — One poll loop with adaptive interval (idle vs active transfers).
- **Bulk jobs** — DB-backed state machine (already exists); Rust keeps parity.
- **Automation** — Auto-hunt + gap scout as **policies** subscribed to scheduler events (“batch completed”, “search idle”).

Emit **`LiveChange`** from one module after `UnitOfWork::commit()`.

### Improvement backlog (discuss before build)

| ID | Topic | Idea |
|----|--------|------|
| I1 | Polling | Merge download/search poll into scheduler with shared slskd health gate |
| I2 | State machines | Document + test release and download transitions explicitly |
| I3 | Ranking | Single `acquisition_rank` module; golden fixtures from current TS tests |
| I4 | Reads | Separate read models for list pages (avoid N+1); keep page-first SQL pattern |
| I5 | Config | Tauri secure store for secrets; typed settings with apply policy enum `{ immediate, restart, engine_restart }` |
| I6 | Events | Optional richer events later; start with id-only parity |
| I7 | Tests | `yarn test:critical` equivalent in Rust integration + fake slskd |
| I8 | Migrations | Port ledger `migration-state.json` behavior for install upgrades |

### Parity phases (suggested)

1. **Foundation** — DB schema, slskd client, health, live WS, empty UI shell in Tauri.
2. **Critical path** — Import → search batch → candidates → queue download → poll → settle (fake slskd).
3. **Inbox & failover** — Needs you lanes, handling, retry, telemetry clocks, peer skips.
4. **Automation** — Bulk runner, auto-hunt, gap scout/policy.
5. **Discogs & library** — Sync, enrich, tags, covers, wantlist.
6. **Desktop parity** — Wizard, doctor, packaging, per-target binaries.

### Risks

- **Scope:** 200+ TS modules — parity matrix required per story.
- **SQLite + async:** Pick one strategy (blocking pool vs sync core thread) early.
- **Shared behavior drift:** Without generated API types, Vue and Rust will diverge.
- **Electron → Tauri:** Engine spawn and path semantics differ on Windows (unquoted `.env` paths lesson must carry over).

---

## Open questions

Record decisions here as the rebuild is refined:

1. **HTTP framework** — Axum vs Actix vs embedded in Tauri only?
2. **SQLite access** — `rusqlite` sync on worker thread vs `sqlx`?
3. **Monorepo** — Single repo with `web/` + `crates/` or split?
4. **slskd deployment** — Always bundled child process, or still support Docker-only dev?
5. **Schema** — Byte-identical SQLite migration from existing `app.db` or allow breaking migration with export/import?
6. **Linux** — In scope for Tauri v1 of rebuild?

---

## Related documents

| Doc | Relevance |
|-----|-----------|
| `AGENTS.md` | Invariants (emit after commit, acquisition rank, volume gate) |
| `docs/plans/2026-10-20-feat-discogs-soulseek-collection-tracker-plan.md` | Original phased plan |
| `docs/plans/2026-11-10-refactor-sqlite-replace-redis-plan.md` | Live/telemetry in SQLite |
| `docs/brainstorms/2026-11-09-needs-you-inbox-brainstorm.md` | Needs you vs Handling |
| `docs/brainstorms/2026-11-09-scoped-auto-hunt-brainstorm.md` | Auto-hunt |
| `docs/plans/slskd-api-notes.md` | slskd endpoints |

---

## Next steps

1. ~~Review the additional suggestions (S1–S11).~~ Done 2026-11-17.
2. ~~Run one brainstorm per explore item.~~ Done 2026-11-17 for P4–P10, and S items in the [small items brainstorm](./2026-11-17-small-items-brainstorm.md). **Product side (Step 1) is complete.** Only S5 (playlist export) is parked.
3. Review Step 1 stories — add/remove bullets; mark **v1 rebuild** vs **later**.
4. Annotate Step 3 **improvement backlog** with your “feels odd” notes.
5. Add a **parity matrix** spreadsheet or markdown table (story → modules → tests).
6. Run planning workflow for crate boundaries and first milestone (critical path only).