# Traceability

This file is the rebuild's scope. Each of today's 105 test files has a fate, and each Step 1 user story has
the test that will prove it. A behavior that is in neither table is either a conscious addition (add a row) or a
conscious drop (add a row saying so). Milestone exit criteria point here: a milestone is done when every row
assigned to it is **covered**.

Sources: today's `tests/*.test.ts`, the Step 1 stories in
[the rebuild brainstorm](../../docs/brainstorms/2026-11-17-rust-tauri-rebuild-brainstorm.md) (section numbers
below match it) and the per-item brainstorms for P5 to P11 and the small items.

## Kinds of test

| Kind | Where it lives | What is ported |
|------|----------------|----------------|
| **Golden** | Table test next to the pure function (`domain` or an adapter) | Today's input/output cases, as data. The logic is rewritten; the cases are kept. |
| **Scenario** | `crates/core/tests/scenarios/` through `World` | The user-visible behavior, not today's call sequence. |
| **Invariant** | `crates/domain/tests/properties.rs` | A rule that must hold after any sequence of inputs. |
| **Store** | `crates/core/tests/` against SQLite | Queries, counts and their agreement with the pure functions. |
| **Contract** | Adapter tests on recorded payloads, plus the nightly Docker slskd suite | What slskd or Discogs actually send. |
| **Vue** | `web/src/**/*.test.ts` with the generated IPC mocks | What the user sees and clicks. |
| **Bench** | Test with a time budget | The stop condition from the plan. |
| **Delete** | — | Nothing, for the reason given. Listed again under "For review". |

Status is **planned** until the test exists and passes, then **covered** with its name.

## Today's tests

| File | Tests | Fate | Milestone | Notes |
|------|------:|------|-----------|-------|
| `acquire-rank` | 2 | Golden | M2 | Acquisition rank ordering: coverage, then tier. **Covered:** `rank_goldens::coverage_outranks_tier_when_the_tracklist_is_known`; the seeded-store case is the store round trip plus ranking on read. |
| `action-eligibility` | 6 | Invariant | M4 | **covered:** `an_offered_action_is_one_decide_accepts` (every action `next_action` offers is accepted by `decide`; it found that "Take anyway" had no accepting input, which is now `DownloadBestAnyway`). || `activity-logging` | 9 | Scenario | M5 | Error reporting and retention become the release timeline (S6) and its compaction. The global activity log goes. |
| `album-coverage` | 6 | Golden | M2 | Candidate coverage of the tracklist. `releasesWithFillableGap` moves to P8 (M4). **Covered:** `search_goldens::coverage_counts_tracks_with_a_file`. |
| `auto-hunt-eligibility` | 4 | Golden | M4 | **covered:** `auto_plan::tests` (each stage acts only on its own statuses; a manual release is never fed; both stages off, a full disk and an offline volume start nothing). |
| `auto-hunt` | 9 | Scenario | M4 | **covered:** `auto_search_only`, `auto_transfer_only`, `auto_scope_filter`, `auto_pauses_when_blocked`, `both_stages_off_starts_nothing` (auto runs at `Origin::Auto`, so user work stays ahead). |
| `auto-retry` | 13 | Golden + Scenario | M4 | **covered:** `retry::the_ladder_doubles_then_caps_at_a_day`, `retry_backs_off_per_track`, `exhausted_retries_research`, `manual_retry_ladder`, `a_completed_download_clears_the_retry_budget` (30 min doubling to a daily cap, five tries, then one fresh search). |
| `batch-404-debounce` | 2 | Golden | M3 | **covered:** `lost_transfer_debounced`, `HttpSlskd::poll_transfer` debounced 404. |
| `batch-search` | 29 | Scenario | M2 | Batches become search jobs (two slots). "Search everything matching a filter" stays as a bulk hunt. **Covered:** `bulk_hunt_by_filter`, `two_searches_run_at_once`; Vue "hunts every not-hunted release under the filters at once". |
| `bulk-downloads` | 15 | Scenario | M3 | **covered:** `full_album_filed`, download-best IPC. |
| `clock-store` | 9 | Golden | M3 | **covered:** `offline_peer_skipped_then_retried`, peer skip clock in store (`0005_peer_memory`). |
| `cover-art` | 11 | Golden + Scenario | M3 | **deferred:** cover embed at filing (`2026-11-17-m3-review.md`). |
| `credited-variant` | 7 | Golden | M3 | **covered:** `credited_variant_pairs_vinyl_credit_with_plain_digital`. |
| `critical-paths` | 3 | Scenario | M1, M3 | M1 sync/browse **covered:** scenario `sync`. M3 hunt→filed **covered:** `full_album_filed`. CSV import dropped (P1). |
| `discogs-sync` | 16 | Scenario + Contract | M1 | Sync, enrich and resync through `FakeDiscogs`; payload shapes on recordings. |
| `disk-guard-downloads` | 7 | Scenario | M3 | **covered:** `full_disk_holds_transfers`, `VolumeSpace` + gate on transfer jobs. |
| `disk-guard` | 20 | Golden | M3 | **covered:** `disk_guard_goldens`, settings `DiskSpace` (default 50 GB). |
| `disk-space-cache` | 7 | Delete | — | Free space is read through the filesystem port when a decision needs it; there is no cache to test. |
| `doctor` | 18 | Scenario | M5 | **covered:** `a_healthy_store_reports_ok`, `a_rollup_that_disagrees_with_its_tracks_is_caught`, `a_hunt_with_nothing_missing_is_caught`, `diagnostics_bundle_contents`. |
| `download-no-duplicates` | 5 | Invariant + Scenario | M3 | **covered:** `duplicate_gate_on_retry`, `refiling_same_track_leaves_one_library_file`, `full_album_filed`. |
| `downloads` | 21 | Scenario | M3 | **covered:** `full_album_filed`, `mix_from_two_candidates`; second-source after complete **deferred.** |
| `electron-restart` | 3 | Delete | — | Electron is gone; the Tauri lifecycle is the `JoinSet` + cancellation design (KTD4b). |
| `enqueue-recovery` | 4 | Scenario | M3 | **covered:** `request_transfer_job_is_idempotent_when_retried` (+ M0 lease on the queue half). |
| `failed-pick-recovery` | 3 | Scenario | M3 | **covered:** `stalled_track_moves_to_next_source`, `stalled_track_fails_over_to_the_next_source`. |
| `file-tags` | 5 | Golden | M3 | **covered:** `file_tags_goldens`, `FakeTagger` + `filing_writes_tags_and_clash_suffix_on_disk`; MME writer **deferred.** |
| `folder-picker` | 2 | Delete | — | Native dialog through the Tauri plugin; the onboarding Vue test covers the wiring. |
| `gap-incomplete-policy` | 2 | Scenario | M4 | **covered:** `a_partial_album_needs_no_opt_in_to_be_hunted`, `unticking_the_gap_replaces_dismissing_the_album` (no opt-in, dismissal or partial-mix marker; the gap is a wanted unfiled track). |
| `gap-queue` | 3 | Scenario | M4 | **covered:** `partial_then_track_searches_then_complete` (track jobs after partial release search). |
| `gap-readiness` | 2 | Delete | — | Tracklists arrive with the sync (P2, P5), so there is no readiness step. |
| `gap-scout` | 3 | Scenario | M4 | **covered:** `a_missing_track_is_searched_again_after_its_wait` (background track searches run from the queue at background priority, on the stored wait). |
| `hedge-downloads` | 10 | Delete | — | Hedging is dropped. |
| `import` | 13 | Delete | — | CSV import is dropped (P1). |
| `inbox-counts` | 4 | Store + Invariant | M4 | **covered:** `the_badge_counts_what_the_lanes_list` (counts and the listed lanes come from `domain::lanes`; the badge excludes "Not found yet"), plus the page tests that read the same view. |
| `incomplete-album-lane` | 5 | Scenario | M4 | **covered:** `below_floor_needs_you_while_hunting` (a partial album keeps hunting; the lane only asks when a copy under the floor is the only one). |
| `library-and-transfer-state` | 7 | Golden | M3 | **covered:** `map_slskd_transfer` + `library_path_goldens`. |
| `library-cleanup` | 32 | Scenario | M5 | **covered:** `two_files_for_one_track_are_a_duplicate`, `a_track_named_from_the_peer_file_is_renamed`, `a_dry_run_counts_without_moving_anything` (find duplicates, retag and rename, dry run first). |
| `library-duplicate-copies` | 9 | Golden + Invariant | M3 | **covered:** `library_stem_strips_every_position_notation`, `copy_marker_before_alt_take_still_pairs`, `refiling_same_track_leaves_one_library_file`. |
| `library-move-hint` | 2 | Golden | M3 | **deferred:** filing error copy (`2026-11-17-m3-review.md`). |
| `library-root-repair` | 12 | Scenario | M5 | Repointing the library root stays as a settings action. Re-indexing missing files was a repair and goes. |
| `link-check` | 5 | Scenario | M2 | Engine unreachable: jobs wait; offline skips. Waiting **covered:** `engine_down_jobs_wait`, `slskd_work_waits_for_the_engine_even_when_the_user_asked`, `a_search_waiting_for_the_engine_starts_when_it_is_ready`. Offline-peer skips go with peers (M3). |
| `link-down-batch` | 3 | Scenario | M2 | A dead engine never fails a search. **Covered:** `engine_down_jobs_wait`, `a_logged_out_slskd_leaves_no_search_behind` (the search retries; nothing is marked failed). |
| `list-sort` | 2 | Vue | M1 | Library sort defaults. |
| `listen-port-probe` | 2 | Golden | M2 | Onboarding port check. **Covered:** `port_check` (IPv4, open, closed with the public address, failed checks). |
| `live-events` | 10 | Scenario | M0 | Replaced by the harness invariant: exactly one `ReleaseChanged` per committed change. **Covered** by every `World` scenario. |
| `live-socket` | 5 | Scenario + Vue | M0, M1 | Replaced by Tauri events. Refresh on notice is **covered** (`LibraryList.test.ts`); the lagged-receiver path (`InvalidateAll`) gets a test in M1. |
| `log-excerpt` | 3 | Golden | M5 | **covered:** `log_excerpt`, `the_log_tail_is_bounded`; the app now writes `<data dir>/darksoulseek.log` for it to read. |
| `log-trim` | 4 | Delete | — | Log rotation belongs to the tracing appender. |
| `maintenance` | 2 | Delete | — | The manual "recover" endpoint has no counterpart: expired leases re-run jobs. Diagnostics shows the job table (M5). |
| `manual-search-page` | 21 | Vue | M5 | **covered:** `ManualSearchPage` tests (search, keep, track mode remembered, connected-state note, earlier searches) plus `manual-mode` tests. |
| `manual-search` | 5 | Scenario | M5 | **covered:** `manual_search_creates_other_release`, `a_manual_release_is_never_fed_by_the_auto_stages`, `manual_search_repick_keeps_the_release_it_already_had`. |
| `migrations-runner` | 4 | Store | M0, M6 | Schema migrations: **covered** (`release_store.rs`, schema snapshot). The version-gated install ledger moves to the legacy import (M6). |
| `mix-download` | 4 | Scenario | M3 | **covered:** `mix_from_two_candidates`. |
| `mix-plan` | 6 | Golden | M3 | **covered:** domain `queue_mix` table tests + `mix_from_two_candidates`. |
| `monitor` | 13 | Vue | M3 | **covered:** `TransfersPage`, release active transfers + move-on. |
| `next-action` | 12 | Golden | M4 | **covered:** `next_action::tests` (nine cases: not hunted, hunting, a ready source, below floor, retrying, an active transfer, complete, nothing wanted, no tracklist), plus the eligibility invariant. |
| `normalize` | 5 | Golden | M2 | Name normalization for matching. **Covered:** `search_goldens::{discogs_suffix, normalize_for_matching}`, `search_props`. |
| `packaged-data-dir` | 7 | Scenario | M6 | Data directory and health in the packaged smoke test. `.env` writing goes. |
| `paths-events` | 5 | Scenario | M3 | **covered:** `volume_unmount_fails_nothing_then_heals` (volumes gate before fail-over). |
| `perf-improvements` | 9 | Bench | M1, M4 | Library list over 50k releases **covered** (`listing_stays_fast`); the auto pass **covered:** `auto_bench` (planning under 5 ms and the scope query under 50 ms on release builds, `just bench` runs it with the other budgets). |
| `queue-skip-filed-tracks` | 4 | Invariant | M3 | **covered:** `cherry_pick_queues_only_wanted`, `cherry_pick_skips_unselected_wanted_tracks`, domain acquire tables. |
| `re-search-low-quality` | 2 | Delete | — | Quality upgrades after filing are dropped (S3); continuous hunting (P8) covers releases still missing tracks. |
| `reconcile-completed` | 6 | Golden | M3 | **deferred:** poll-time twin match (loose size/format) not in Rust acquire path yet. |
| `recover-stuck-searches` | 1 | Delete | — | Leases replace startup recovery. **Covered** by `an_expired_lease_runs_the_job_again_until_attempts_run_out`. |
| `redis-migration` | 6 | Delete | — | Redis data has been migrated by today's app; the legacy import starts from SQLite. |
| `release-folder` | 1 | Golden | M3 | **covered:** `album_folder_is_flat_and_clashes_with_release_id`. |
| `releases-api` | 48 | Vue + Scenario | M1, M3 | M1 list/filters Vue tests **covered.** M3 move-on countdowns **covered:** `countdown_from_deadline`, release detail IPC. |
| `releases-list` | 5 | Store | M1 | Paged list query with filters. |
| `repoint-library-root` | 2 | Scenario | M5 | **covered:** `repointing_the_root_moves_every_path_under_it` (paths under the old root are rewritten; others are left). |
| `resolution` | 28 | Golden | M2 | Contested, incomplete, expected file count, resolution columns. **Covered:** `rank_goldens::{expected_file_count_and_incomplete, contested_*, the_release_track_count_*, comparison_columns_*}`. The comparison screen is **covered:** `a_contested_release_compares_distinct_sources`, Vue "compares a contested release's candidates side by side". Mix plans and recommendations need downloads (M3); `tracklistOf`/`readStoredTracklist` are the Discogs adapter's (M1). |
| `retry-escalation-api` | 6 | Scenario | M4 | **covered:** `retry_escalation_api` ("Try now" on one release), `bulk_retry` (the filter's releases and only those), both through the IPC-level commands. |
| `retry-escalation-pipeline` | 6 | Scenario | M4 | **covered:** `retry_escalation_pipeline` (the budget runs out, the release is searched again, and history records `RetriesExhausted`). |
| `search-failure-presentation` | 4 | Golden | M2 | User-facing text for search failures. Rebuild searches do not fail; they wait for the engine. **Covered:** Vue "says why a queued search is waiting". |
| `search-mode` | 3 | Vue | M5 | **covered:** `manual-mode` tests (default release mode, remembered track mode, unusable stored value ignored, query composition) and the page's mode test. |
| `search-retry-shorter-query` | 2 | Golden | M2 | Query ladder; the remembered query (S8) comes first. Ladder **covered:** `search_goldens::{ladder_*, remembered_query_*}`; stopping at the first answer **covered:** `remembered_query_comes_first`. |
| `search-scoring` | 40 | Golden | M2 | Audio classification, candidate building, match scoring. Classification, folders, matching and queries **covered:** `search_goldens`; ranking **covered:** `rank_goldens` (tier order, floor, tie-breaks, partial copies) and `hunting.rs` (one folder per peer, the cap). |
| `server-log` | 2 | Delete | — | The tracing file appender writes the log; the diagnostics bundle (M5) checks it exists. |
| `settings-and-setup` | 30 | Scenario + Vue | M1 | Onboarding and settings. Secrets go to the keychain; `.env` writing goes. |
| `setup-status` | 2 | Golden | M2 | Engine status text. **Covered:** `engine::state::tests` (ok, signing in, refused key, unreachable, refused folders). |
| `slskd-client` | 13 | Contract | M2 | Search start, stop and timeouts against recordings and the Docker suite. Idle window in ms, server state, slskd down (5xx, closed port) **covered:** `slskd_http`, `slskd_contract`. Stop before reading responses **covered:** `a_search_past_its_deadline_is_stopped_and_its_answers_kept`; the 15 s idle window is `SearchTuning::default`. Environment and wizard cases dropped: config is settings and keychain. Transfer enqueue/poll **covered:** `enqueue_and_poll_a_download_batch`; cancel **covered:** `cancel_transfer` / `cancel_transfers`. |
| `slskd-env` | 7 | Golden | M2 | Sidecar environment and refused folders. **Covered:** `engine::spec::tests`. An empty credential never reaches slskd: the plan stays `NotSetUp(Account)` (`the_bundled_slskd_waits_for_folders_and_an_account`). Electron flags and the parent environment are dropped (slskd is started by the app, not Electron). |
| `slskd-host-data-dir` | 2 | Golden | M2 | Sidecar data directory per platform. **Covered:** `onboarding_soulseek_account` (slskd keeps its data in `<app data>/slskd`); the per-platform app data dir is Tauri's (`windows-portability`, M6). |
| `slskd-log` | 1 | Golden | M5 | **covered:** `diagnostics_bundle_contents` asserts the slskd log section, and `a_bundle_without_log_files_says_so_rather_than_failing` covers the missing case. |
| `slskd-migration` | 9 | Scenario | M6 | slskd runtime data carried over by the legacy import. |
| `slskd-runtime` | 2 | Golden | M2 | Reading the Soulseek link state. **Covered:** `slskd_http::signing_in_is_read_from_the_link_flags`, `engine::state::tests::disconnecting_is_not_signing_in`. |
| `statistics-accounting` | 4 | Store | M5 | **covered:** `every_release_lands_in_exactly_one_accounting_bucket`, `the_accounting_survives_a_library_with_every_status` (all seven statuses, buckets summing to the total). |
| `statistics` | 2 | Store | M5 | **covered:** `statistics_match_rollup`, `an_empty_library_has_no_releases_and_no_buckets` (funnel lists every status at zero). |
| `switch-candidate` | 21 | Scenario + Golden | M3 | **covered:** stall/offline/refusal scenarios; golden mapping data **deferred** (M3 review). |
| `telemetry-store` | 8 | Store | M3 | **covered:** `transfers` aggregate + `release_store` round trip; download telemetry table **deferred** (not in rebuild). |
| `track-alignment` | 3 | Golden | M2 | Files mapped onto tracklist positions (P5). Mapping **covered:** `search_goldens::coverage_*`; row kinds **covered:** Vue "shows the catalog entry and the tracklist with each track's state". |
| `track-key` | 6 | Golden | M2 | Same mapping; today's cases kept as data. **Covered:** `search_goldens::{library_stem_strips_every_position_notation, track_keys_are_unchanged_by_the_position_strip}`. |
| `tracklist-repair` | 7 | Delete | — | Tracklists come from Discogs at sync; the rebuild has no repair modules. |
| `transcode-check` | 20 | Golden + Scenario | M2, M3 | Size check **covered (M2):** `rank_goldens::{file_check, source_check, a_suspect_source_*}`. ffmpeg verdict **deferred (M3):** `2026-11-17-m3-review.md`. |
| `transfer-progress` | 21 | Golden | M3 | **partial:** stall detection in failover scenarios; speed/progress goldens **deferred** (ephemeral UI). |
| `transfer-monitor` | 3 | Unit + Core | M3 | **covered:** `transfer_monitor` test, `Slskd::poll_transfer`, 3s background poll (release refresh on `TransferObserved`). **Deferred:** `Notice::TransferProgress` (ephemeral per-poll UI). |
| `transfer-settings` | 1 | Store | M3 | **covered:** move-on uses `DEFAULT_QUEUE_WAIT_MS` read at summary time; full timeout table **deferred.** |
| `user-facing-failure` | 4 | Golden | M3 | **deferred:** failure insta snapshots (`2026-11-17-m3-review.md`). |
| `views-and-settings` | 13 | Vue | M5 | **covered:** the settings page composes the onboarding sections (folders, Discogs, Soulseek, preferences) and adds the auto scope and library tools; five page tests cover it. |
| `volume-outage` | 10 | Scenario | M3 | **covered:** `volume_unmount_fails_nothing_then_heals`. |
| `wantlist-isolation` | 7 | Scenario | M1 | The wantlist is a scope (P4). |
| `wantlist-sync` | 15 | Scenario | M1, M4 | Wantlist sync (M1) **covered**; wantlist in the auto scope (M4) **covered:** `the_wantlist_joins_the_auto_scope_only_when_widened` (`auto_include_wantlist` is a scope change, and a manual release never qualifies). |
| `web-pages-served` | 1 | Covered | — | The daemon serves the SPA (`--assets`, `assets.rs`); `rebuild/scripts/smoke-image.sh` proves the image serves it, and the desktop bundles the same `dist/`. |
| `web-query` | 19 | Vue | M1 | URL is state: list query parsing and serializing. |
| `web-route-message` | 6 | Vue | M0 | Replaced by the notice-to-query-keys module. **Covered** by `LibraryList.test.ts`. |
| `web-route` | 15 | Vue | M1 | Route parsing for release, review and hunt pages. |
| `web-theme` | 2 | Vue | D | Theme choice, with the design pass. |
| `windows-portability` | 6 | Golden | M6 | Platform targets and data directories. |

## User stories

Section numbers refer to Step 1 of the rebuild brainstorm. P and S items refer to its review tables and the
per-item brainstorms. The Soulseek onboarding rows (1.3, 1.7, 1.8) moved to M2 with the engine they need.

| Story | Test that covers it | Kind | Milestone | Status |
|-------|---------------------|------|-----------|--------|
| 1.1 A fresh install opens onboarding until it is complete | `opens setup on a fresh install, whatever the address`, `keeps the library closed until setup is finished, then opens it` | Vue | M1 | **covered** |
| 1.2 Folders: pick, create, native dialog | `fills a folder from the native dialog and saves all three`, `says why a folder can't be used`, `says why the folder picker did not open` | Vue | M1 | **covered** |
| 1.3 Soulseek: dedicated account, generated API key, warn before swapping | `onboarding_soulseek_account` | Scenario + Vue | M2 | **covered**; Vue "saves a Soulseek account for the app, keeping the password out of the page", "asks before replacing the account the app signs in with" |
| 1.4 Discogs token required and validated live (P1) | `onboarding_rejects_a_bad_discogs_token`, `connects with Enter and clears a refusal once the token is edited`, `says why Discogs could not be disconnected` | Scenario + Vue | M1 | **covered** |
| 1.5 Preferences: quality floor, auto stages off by default | `starts with the automatic stages off and saves a change at once`, `keeps two quick preference changes, each saved on top of the one before` | Vue | M1 | **covered** |
| 1.6 After onboarding, a full sync and enrich start (P2) | `onboarding_then_first_full_sync` | Scenario | M1 | **covered** |
| 1.7 Port forwarding explained and checked | `port_check_reports_reachability` | Golden + Vue | M2 | **covered**; Vue "explains port forwarding and checks the port from outside" |
| 1.8 Re-running the wizard keeps the API key and guards the account | `rerunning_onboarding_keeps_the_key` | Scenario | M2 | covered |
| 1.9 Secrets never reach the webview | `settings_view_has_no_secrets`, `the_settings_the_webview_gets_have_no_secret_fields` | Scenario + Unit | M1 | **covered** |
| 2.1 Nothing listens beyond the local machine | `sidecar_starts_and_stops_with_the_app` (lsof: only the API on 127.0.0.1 and the Soulseek port), `the_api_answers_on_loopback_only` | Contract + Golden | M2 | covered |
| 2.2 The bundled slskd is started and stopped by the app | `sidecar_starts_and_stops_with_the_app` | Contract | M2 | covered |
| 2.3 Menu: engine start/stop, quit, open folders | `a_deliberate_stop_pauses_the_engine_and_starting_again_brings_it_back`, `a menu item opens the page it names, without refetching anything` | Scenario + Vue | M5 | **covered:** the menu bar carries File (open library, open downloads), Soulseek (start/stop engine), View (statistics, help) and the platform's own app/Edit/Window menus. Stop and Start are one pair gated on the engine's own paused flag, and the menu reaches the window only through the `show_page` notice the shell already listens to. |
| 2.4 Nothing to install beside the app | `a_real_flac_reports_its_own_numbers`, packaged smoke | Bench | M6 | **covered, differently than planned:** the row assumed a bundled ffmpeg. Nothing in the rebuild calls ffmpeg — duration, bitrate, sample rate and bit depth come from container headers via `lofty` (M6-U3), which is also how the app being replaced read them. So there is no sidecar to bundle and nothing to install; shipping a 70 MB binary no code calls would be worse than not shipping it. The one thing that *is* bundled and must therefore be present is slskd, which the packaged smoke checks. |
| 2.5 Unsigned macOS and Windows builds with data in the platform folder | `verify-packaged-boot` (macOS, run) | Bench | M6 | **covered on macOS, Windows not yet built:** `bundle.active` is on with the sidecar as a resource, and a 163.8 MiB `darksoulseek.app` builds. The packaged smoke boots it against a scratch store and it starts in ~4 s — proven, not assumed. The Windows payload has not been produced yet: it needs the `fetch-slskd win32-x64` sidecar and a cross-build, and the per-target magic-number check is the guard for that. |
| 3.1 Incremental sync and enrich at every launch, without blocking (P2) | `launch_sync_adds_only_new_releases`, `a_sync_that_failed_halfway_is_finished_by_its_retry`, `launch_retries_tracklists_that_never_arrived`, `two_copies_of_a_release_keep_one_date_added` | Scenario | M1 | **covered** |
| 3.2 A forced full sync finds old additions and refreshes tracklists | `full_sync_walks_every_page`, `full_sync_refreshes_tracklists` | Scenario | M1 | **covered** |
| 3.3 Releases removed from Discogs are kept | `resync_never_deletes` | Scenario | M1 | **covered** |
| 3.4 Wantlist synced in the same pass, shown as a scope (P4) | `wantlist_is_a_scope` | Scenario | M1 | **covered** |
| 3.5 Resync keeps what the user unticked and adds new tracks | `resyncing_keeps_what_the_user_unticked_and_adds_new_tracks` | Scenario | M0 | **covered** |
| 4.1 Library list with facets and sort keys | `facets_count_under_every_filter_but_their_own`, `every_sort_key_orders_as_documented`, `listing_stays_fast_with_fifty_thousand_releases`, `a_scope_filter_leaves_the_scope_facet_whole`, `status_and_decade_facets_each_ignore_only_their_own_filter`, `offers facet counts and asks for what the user picks`, `keeps a chosen genre or decade selectable when nothing matches it any more`, `pages through a long list`, `moves a page past the end to the last page with releases`, `keeps the chosen scope visible when nothing matches` | Vue + Store | M1 | **covered** |
| 4.2 URL is state; Back works | `round-trips every filter through the address`, `keeps the filters in the address, so Back undoes the last one`, `adds one history entry per search, not one per key`, `goes back to the first page when a filter changes`, `goes back through history when it was opened from the list`, `leads back to the list as it was when there is no history to go back through` | Vue | M1 | **covered** |
| 4.3 Release page with tracklist and Discogs link (P3) | `shows the catalog entry and the tracklist with each track's state`, `opens the release on Discogs in the browser` | Vue | M1 | **covered** |
| 4.4 Bulk actions on a filter or a selection, offered only when valid | `bulk_hunt_by_filter`, eligibility invariant | Scenario + Invariant | M2, M4 | filter hunt **covered** (`bulk_hunt_by_filter`, Vue "offers no bulk hunt when the status filter shows releases already hunted"); selections and the invariant in M4 |
| 4.5 Density toggle | `toggles the list density and remembers it` | Vue | M6 | **covered (M6-U11):** the library toolbar offers comfortable and compact; compact shortens the row and drops the second line, keeping the row grammar (cover, release, state, action) so it is the same list at a different height. Remembered in `localStorage`, like the manual-search mode, because it is a preference about this window rather than about the library. |
| 4.6 The library updates when a release changes, without reload | `refreshes when the backend announces a change` | Vue | M0 | **covered** |
| 5.1 Hunt one release, a selection or a filter | `hunting_a_release_runs_its_search_once`, `bulk_hunt_by_filter` | Scenario + Vue | M0, M2 | release and filter **covered** (Vue "hunts the release, then offers to stop the hunt once it is on"); selections in M4 |
| 5.2 Search states visible: queued, searching, results | `search_states_in_the_queue`, `two_searches_run_at_once` | Scenario + Vue | M2 | **covered**; Vue "shows when a release's search waits or runs", "says why a queued search is waiting" |
| 5.3 Remove a release from the search queue | `cancelling_a_queued_search` | Scenario | M2 | **covered** |
| 5.4 Interrupted work resumes after a crash or restart | `restart_mid_hunt_resumes`, `a_track_whose_search_was_interrupted_keeps_its_wait`, `an_abandoned_run_is_claimed_again_with_its_attempt_count`, `an_expired_lease_runs_the_job_again_until_attempts_run_out` | Store + Scenario | M0, M4 | **covered:** the queue holds the work and the wait, so a restart runs the queued search once, keeps the gap track's ladder, and re-claims an abandoned run on its next attempt. |
| 5.5 slskd rate limits back off | `rate_limited_search_retries_later` | Scenario | M2 | **covered** |
| 6.1 Transfers page with speed, progress, slskd state | `TransfersPage`, `a_rate_is_the_newest_difference_over_its_interval`, `a_transfer_that_stopped_reads_as_zero_not_as_its_old_speed`, `shows a speed while bytes move, and nothing when there is no rate yet` | Vue + Scenario | M3, M6 | **covered (M6-U10):** the monitor samples each in-flight transfer's byte count every poll into `transfer_samples`; the rate is the newest difference over its interval, so a stall reads as no rate rather than as a stale speed, and the page shows bytes/s per transfer. Progress and slskd state were already there. |
| 6.2 Queue a folder, cherry-pick tracks, download best, cancel, retry, switch | `full_album_filed`, `cherry_pick_queues_only_wanted`, `cherry_pick_skips_unselected_wanted_tracks`, `cancelling_a_download_stops_it_and_frees_the_tracks`, `cancelling_leaves_a_filed_track_alone`, Vue `queues download best from the release page` | Scenario + Vue | M3, M5 | **covered:** download best, cherry-pick, IPC, **and cancel** (the M4 deferral, now wired to slskd and offered while a transfer runs); retry and switch come from the same source ladder. |
| 6.3 Move-on countdown from server deadlines | `countdown_from_deadline`, `counts down toward the server-stored move-on instant` | Scenario + Vue | M3 | **covered** |
| 6.4 Filing into `Artist - Album/` with clash suffix | `filing_names_and_clashes`, `filing_names_and_clashes_on_disk`, `p10_uses_discogs_title_not_remote_basename` | Scenario + Golden | M3 | **covered:** `FileTrack` + `library_track_file_name`; path and on-disk scenarios. |
| 6.5 Mix tracks from several candidates into one release | `mix_from_two_candidates` | Scenario | M3 | **covered** |
| 6.6 Volume offline pauses filing and failover; heals on return | `volume_unmount_fails_nothing_then_heals` | Scenario | M3 | **covered** |
| 7.1 Two auto stages plus a global switch (P11) | `auto_search_only`, `auto_transfer_only`, `both_stages_off_starts_nothing` | Scenario | M4 | **covered:** each stage feeds only its own statuses; both off starts nothing. The global switch is the two preferences, and the Auto page (Vue) is U3 remainder. |
| 7.2 Auto scope uses the library filter vocabulary | `auto_scope_filter`, `the_auto_scope_filter_narrows_a_pass` | Scenario | M4, M5 | **covered:** the saved filter (status, genre, decade, letter) is the library's own vocabulary, and a genre filter provably narrows what a pass starts. |
| 7.3 Auto pauses on full disk, offline volume, or only human picks left | `auto_pauses_when_blocked`, `auto_plan::tests::a_full_disk_or_a_missing_volume_pauses_everything` | Scenario | M4 | **covered:** a full disk and an unlistable volume pause both stages; the user's own click ignores the pause. "Only human picks left" is the Needs you lane (12.2). |
| 7.4 Counts and phase per stage without internal timers | `shows each stage with what it owes, and why automation is holding back`, `auto-text` tests | Vue | M4 | **covered:** the page reads one view for both stages' counts and the pause reason, and a pass is a click or the app's own loop — no timer in the UI. |
| 8.1 Candidates ranked by acquisition rank | `hunt_finds_candidates_ranked_by_acquisition_rank`, `rank_goldens` | Scenario + Golden | M2 | **covered** |
| 8.2 Below-floor candidates flagged; bulk refuses them by default | `below_floor_candidates_are_flagged_and_ranked_last` | Scenario + Vue | M2, M3 | flag **covered** (Vue "lists candidates best first, with what each holds and why one ranks low"); refusal comes with bulk download (M3) |
| 8.3 Contested releases compare up to three columns | `a_contested_release_compares_distinct_sources`, `ComparisonView` | Vue + Golden | M2 | **covered** |
| 8.4 Downloads start on a user click unless automation is on | `nothing_downloads_without_a_click`, rollup after hunt | Invariant + Scenario | M2 | **covered** (M3 adds transfer jobs to the invariant match) |
| 9.1 Offline peers skipped, clock counts only while running | `offline_peer_skipped_then_retried` | Scenario | M3 | **covered** |
| 9.2 Queue limit and stall limit move to the next source per track | `stalled_track_moves_to_next_source`, `a_transfer_that_waited_too_long_moves_to_the_next_source`, `the_limit_is_what_the_countdown_shows` | Scenario | M6 | **covered (M6-U9):** the transfer monitor gives up a transfer that waited past `transfers.queue_wait_minutes` (today's setting, finally ported), records it as `QueueTimeout` so the track fails over through the same path slskd's own timeout takes, and the deadline is `moves_on_at` — the very instant the Transfers page counts down to, so the countdown and the action cannot disagree. |
| 9.3 A release fails only when no source remains for wanted tracks | `a_release_fails_only_when_no_source_remains` | Invariant | M6 | **covered (M6-U9):** a sweep over 1–3 peers × 1–4 tracks, failing transfers repeatedly. While any wanted track is still missing, the release is left with a transfer in flight, a waiting retry, or a queued search — never with nothing to try. |
| 9.4 Peers that burn their queue rank lower | `a_burn_outranks_the_name_order_on_a_fresh_release`, `reputation_goldens`, `a_queue_expiry_is_counted_each_time` | Golden + Scenario | M6 | **covered (M6-U2):** a `QueueTimeout` writes `PeerSignal::QueueExpired`, the count is kept per peer and read into `PeerFilters`, and `rank_sources` places a peer with a record below a clean one — but only after coverage and tier, so a burned FLAC still beats a clean MP3. Capped at three tiers so a long record cannot bury a peer forever. |
| 9.5 Lost transfers debounced over three polls | `lost_transfer_debounced` | Golden | M3 | **covered** |
| 10.1 Manual retry follows the automatic ladder | `manual_retry_ladder` | Scenario | M4 | **covered:** a user retry clears earlier source rejections and restarts the ladder, so one failure never strands a source. |
| 10.2 Automatic retry with growing backoff, for download errors only | `retry_backs_off_per_track`, `retry::the_ladder_doubles_then_caps_at_a_day` | Scenario + Golden | M4 | **covered:** the wait is stored on the track (30 min doubling to a day, five tries), so a restart keeps it; a search error is not retried. |
| 10.3 Retrying failures shown with attempt and next try | `lists what the app is retrying, with the attempt and the next try`, `handling-text` tests | Vue | M4 | **covered:** Transfers' Handling section lists each retrying track with "Attempt 2 of 5 · next try in 25 min" and a Try now button. |
| 10.4 Exhausted retries re-search the release | `exhausted_retries_research` | Scenario | M4 | **covered:** the last try queues one fresh release search and records `RetriesExhausted` on the timeline. |
| 10.5 Bulk retry | `bulk_retry` | Scenario | M4 | **covered:** the filter's releases with a waiting retry are retried, and a release with no failure is untouched. |
| 11.1 Needs you lanes with an actionable badge count | `needs_you_counts_match_rollup`, `lists each lane that has something, with its count and what it means`, `shows only the badge count in the header, since that is what asks for a decision` | Store + Vue | M4 | **covered:** one read feeds the page, the rail badge and the lane counts; the badge counts decisions only, and "Not found yet" says it is not counted. |
| 11.2 Lane actions offered only when valid | `an_offered_action_is_one_decide_accepts`, `next_action::tests` | Invariant | M4 | **covered:** a release-level action is derived by one function and the invariant proves `decide` accepts it. Per-lane row actions (take anyway from the lane) reuse `TakeAnyway`, which the same invariant covers. |
| 12.1 Missing tracks are hunted continuously with backoff (P8) | `partial_then_track_searches_then_complete`, `a_missing_track_is_searched_again_after_its_wait`, `the_wait_survives_a_restart`, `search_now_runs_while_the_track_waits` | Scenario | M4 | **covered:** a release search queues the gaps, a miss waits longer each time on the stored instant (restart included), and the user's Search now skips the wait. |
| 12.2 Below-floor only: Needs you while hunting continues (P8) | `below_floor_needs_you_while_hunting`, `taking_a_below_floor_copy_clears_the_lane`, `a_track_not_found_yet_does_not_ring_the_badge` | Scenario | M4 | **covered:** the lane lists the track while the hunt goes on, taking the copy clears it, and "not found yet" never rings the badge. |
| 12.3 Per-track progress visible on the release page | `says what a missing track's hunt and retry are doing, and offers Search now` | Vue | M4 | **covered:** the row shows searched-N/waiting and retry-N-of-5/next-try, "gave up" when the budget is spent, and offers Search now on a waiting track. |
| 13.1 Free-text manual search creates an "Other" release (P6) | `manual_search_asks_soulseek_not_discogs`, `the_words_decide_what_is_offered`, `picking_a_folder_makes_an_other_release_ready_to_download`, `a_picked_folder_downloads_and_files_like_any_release`, Vue "asks Soulseek with the typed words and keeps the pick" | Scenario + Vue | M5 | **covered:** the words go to **Soulseek**, as P6 decided — Discogs is not consulted to find anything — and the answers come back ranked (completeness, then the user's tier order, then the S2 size check) before any release exists. Picking one makes an "Other" release whose tracklist is the folder's own file names, with that folder as its source, and from there it downloads, files, retries and fails over like any other release. |
| 13.2 Release or track mode, remembered | `names the track in track mode, and remembers the mode` | Vue | M5 | **covered:** the mode survives a reload (`localStorage`), and track mode appends the track's title to the query. |
| 13.3 "Not the release you meant?" picks another Discogs release | `manual_search_repick_keeps_the_release_it_already_had`, `repicking_another_pressing_replaces_the_catalog_and_keeps_filed_tracks`, `repicking_a_release_the_library_holds_points_at_that_row`, Vue "re-picks another pressing and reloads the release" | Scenario + Vue | M5 | **covered:** the section is only on an "Other" release; a pick replaces the catalog and tracklist through `decide` and keeps filed tracks; a pick the library already holds answers with that row rather than making a second one, and the page says so. |
| 13.4 Recent manual searches | `lists earlier manual searches, which nothing else shows` | Vue | M5 | **covered:** "Other" releases are listed with the words that found them, since nothing else lists them. |
| 14.1 Settings read fresh; secrets returned as booleans | `settings_view_has_no_secrets`, `the_settings_the_webview_gets_have_no_secret_fields` | Scenario + Unit | M5 | **covered:** settings are read at use time (the store reads the row every pass), and the view says whether a secret is set, never its value. |
| 14.2 Discogs actions disabled when not configured | `discogs_actions_need_a_token` | Scenario | M1 | **covered** |
| 14.3 Library tools: find duplicates, retag and rename (P9, P10) | `a_track_named_from_the_peer_file_is_renamed`, `a_real_pass_reports_a_failure_instead_of_stopping` | Scenario | M5 | **covered:** the tools read filed paths, plan the Discogs name, and a failure on one file does not stop the pass. |
| 14.4 Connections: engine reachability, port, folder alignment | Vue "names each connection, its state and what it means", "re-checks the port only when asked, since it costs a round trip", `a_library_inside_the_downloads_folder_is_named`, `an_unreachable_port_fails_and_names_it`, `sibling_roots_are_aligned`, `the_engine_line_is_the_rails_line` | Vue + Unit | M5 | **covered:** one table for the engine (the rail's own line), the inbound port (probed on demand, the only row that costs a round trip) and the folders (readable, and not nested inside one another, which filing cannot do). |
| 14.5 Danger zone: clear searches, cancel transfers, stop automation | `clearing_the_search_queue_stops_every_hunt_and_keeps_what_it_found`, `cancelling_all_downloads_stops_every_transfer_in_flight`, `stopping_automation_turns_the_stages_off_and_clears_the_queue`, Vue "asks before clearing the hunts, and says what it stopped", "cancels the downloads and says how many stopped", "turns the stages off, and takes the downloads only when the box is ticked" | Scenario + Vue | M5 | **covered:** three app-wide actions, each a list of the same `decide` inputs the release page sends. A cleared hunt keeps its sources; a cancelled download leaves its track missing; nothing on disk is deleted, and the page says so. |
| 15.1 Diagnostics: jobs, searches, transfers | `lists the doctor's checks and the jobs, and saves a bundle` | Vue | M5 | **M6-U5 closes the gap:** the doctor's checks and the job table are here now; the live activity account draft 09 describes (batches by wave, the two search slots, "What happened" with area and level filters) lands in M6 with the `activity_log` table it needs. |
| 15.2 Statistics | `statistics_match_rollup`, `shows where every release is, with the buckets adding up` | Store + Vue | M5 | **covered:** the store counts agree with the rollup, and the page shows the accounting buckets with shares and the funnel in the library's own words. |
| 15.3 Help page | Vue "explains each part of the app and links to its page", "says which build this is, and leads to diagnostics", "shows how many releases are waiting on the user" | Vue | M5 | **covered:** the sections describe this app's pages and link to them; the aside carries the build number, the waiting-decision count and the way into Diagnostics. |
| 15.4 Doctor: integrity check and diagnostics bundle | `diagnostics_bundle_contents`, `a_rollup_that_disagrees_with_its_tracks_is_caught` | Scenario | M5 | **covered:** five checks catch a store that disagrees with itself, and the bundle carries health, counts, jobs and both log tails. |
| 15.5 Low disk space blocks automation and transfers | `full_disk_holds_transfers` | Scenario | M3 | **covered** |
| 16.1 Every committed change announces itself once, after commit | harness invariant in every `World` scenario | Scenario | M0 | **covered** |
| 16.2 A missed notice refreshes everything | `a missed notice refreshes everything on screen, settings included` | Vue | M1 | **covered** |
| 16.3 No polling for data the backend announces | ESLint `no-restricted-globals` on `setInterval` | Lint | M0 | **covered** |
| P5 Every track wanted by default; unticked tracks are never queued | `synced_release_is_listed_with_every_track_wanted_then_unticking_shows_at_once`, P5 property | Scenario + Invariant | M0 | **covered** |
| P5 A release with nothing wanted cannot be hunted | `a_release_with_nothing_wanted_cannot_be_hunted` | Scenario | M0 | **covered** |
| P5 Release status is a rollup of its wanted tracks | rollup property (`Rollup::of` equals the SQL rollup) | Store | M0 | **covered** |
| P7 ⌘K palette finds releases and tracks; hunt from a result | `palette_finds_releases_and_tracks`, `palette_ranks_releases_before_tracks_and_respects_the_limit`, `a_partial_word_still_finds_the_release`, `opens on ⌘K, finds releases and tracks, and closes on Escape` | Store + Vue | M5 | **covered:** one query ranks release hits above track hits and a prefix finds the release; the overlay opens on ⌘K from any page, moves with the arrows, opens a result on Return, and closes on Escape or a pick. |
| P9 One duplicate gate before queueing and at filing | `duplicate_gate_on_retry`, P9 property | Scenario + Invariant | M3 | **covered:** queue skip in `acquire`, `every_decision_keeps_the_aggregate_consistent`, `refiling_same_track_leaves_one_library_file`. |
| P10 Discogs data overwrites tags; `Artist - Album/Title.ext` naming | `filing_writes_tags_and_names` | Scenario + Golden | M3 | **covered:** `p10_uses_discogs_title_not_remote_basename`, `filing_writes_tags_and_clash_suffix_on_disk`, `file_tags_goldens`. |
| S2 Files too small for their duration are not filed; suspect sources hidden | `truncated_file_fails_over`, `file_check`, `a_file_whose_length_contradicts_its_track_is_not_filed`, `a_file_close_to_its_discogs_length_is_filed` | Scenario + Golden | M2, M3 | **covered:** at search time a suspect source is hidden or ranked last (`file_check`); at filing the bytes that arrived are checked against the track's real length and a clear mismatch is refused with `SizeCheckFailed`, so the file never joins the library. A file close to its Discogs length still files — refusing a good rip would cost more than the occasional doubtful one. |
| 8.5 Optional transcode check on suspect files, used in ranking | `file_check`, `source_check`, `a_suspect_source_ranks_below_a_clean_one_of_a_lower_tier` | Golden | M2 | **covered:** `check.rs` ports the whole verdict table (ok / contradicted / inferred / unchecked per file, clean / unverified / suspect per source), and `rank_sources` sorts on it — a suspect source ranks below a clean one *even of a lower tier*. The row said "optional ffmpeg" but the app it replaces never called ffmpeg for this: `transcode-check.ts` is 102 lines of size-versus-claim arithmetic with no process spawn, so there is no decode to port. The name came from the M3 review, not from the code. |
| S4b Peers that refuse non-sharers are remembered and ranked last | `refusal_from_sharers_only_peer` | Scenario | M3 | **covered** |
| S6 Release timeline, compacted | `timeline_records_attempts`, `timeline_compaction`, `old_attempts_of_one_kind_collapse_into_one_line`, `state_changes_are_never_compacted`, `newest_first_and_an_empty_timeline_is_empty`, `shows the timeline, with old attempts compacted into one line` | Scenario + Vue | M5 | **covered:** every change already appends history (`timeline_records_attempts`); `timeline_compaction` proves old runs become one row and a second pass changes nothing; the release page lists it, newest first, with compacted runs named. |
| S7 Peer reputation shown as name colour, used in ranking | `tones a peer name by its record, and says nothing for a clean one`, `a_burn_outranks_the_name_order_on_a_fresh_release` | Golden + Vue | M6 | **covered (M6-U2):** the candidates table tones a peer with a record and says how many queues it let expire, so a lower rank reads as history rather than a mystery; the ranking it reflects is the golden above. |
| S8 The query that worked is remembered and reused | `remembered_query_comes_first` | Scenario | M2 | **covered** |
| S11 Schedules hold back automation; user clicks bypass them | `a_closed_schedule_window_holds_back_everything_but_user_work`, `schedule_window_respected`, `no_schedule_means_automation_always_runs`, `a_window_with_no_weekday_never_opens` | Store + Scenario | M0, M4 | **covered:** one window with per-weekday switches; search and transfer work waits, Discogs sync does not, and a user click never waits. `Claim::Idle.next_due` includes the opening. |

## Dropped stories

These Step 1 stories describe today's app and have no rebuild counterpart (named by their brainstorm section):

- **Onboarding, "Finish requires a restart."** Settings are read at use; nothing needs a restart after onboarding.
- **Onboarding, "Without the wizard: `.env` and Docker slskd."** Replaced by the external slskd mode (sidecar
  plus optional external instance, from the architecture decisions), configured in Settings.
- **Search queue, "maintenance endpoint for manual recover."** Leases make it unnecessary.
- **Failover, "hedge."** Dropped.
- **Incomplete albums, "gap scout, incomplete policy, dismiss and opt-in."** Replaced by P8's single policy.
- **Live UI, "WebSocket with journal replay and resync."** Replaced by Tauri events, with a full refresh when
  the receiver lags.

## Reviewed deletions (2026-11-17)

The user confirmed these deletions: `disk-space-cache`, `electron-restart`, `folder-picker`, `gap-readiness`,
`hedge-downloads`, `import`, `log-trim`, `maintenance`, `re-search-low-quality`, `recover-stuck-searches`,
`redis-migration`, `server-log`, `tracklist-repair`, `web-pages-served`.

Two open points were settled in the same review:

- The daily re-search of below-floor releases goes (closes the S3 open point).
- The ffmpeg transcode check stays, alongside the S2 size check rather than replaced by it.

## M0 review (2026-11-17)

Every finding of the strict review of the M0 diff was fixed, except three that were deferred or kept on purpose:

- **Deferred to M4 (S11).** `Claim::Idle.next_due` doesn't include the next opening of the schedule window,
  because windows don't exist yet. A closed window is a config flag until then. **Closed in M4:** `next_due`
  now reports the opening, so a closed window sleeps instead of polling.
- **Kept.** Job dedupe covers running jobs as well as queued ones, so a search that is running isn't queued a
  second time. The cost is that a retry has to reuse the row it already has, which the queue does.
- **Moved to M1.** The Discogs parser must turn index headings into no track and reject blank positions before
  `decide`. The domain now rejects duplicate and blank positions (`Rejected::DuplicatePosition`,
  `Rejected::BlankPosition`), so a parser that lets them through fails loudly instead of corrupting a release.

The schema change rode along while 0001 can still change: track retry columns (`attempts`, `next_try_at`,
`needs_you`) come back with M4's track searches, and release ids no longer get reused (`AUTOINCREMENT`).

## M1 review (2026-11-17)

Every finding of the strict review of the M1 diff was fixed, except two kept on purpose. The ones that change
behavior:

- **Incremental sync can't skip what a failed sync missed.** Each list keeps a high-water mark of the newest
  date added it has seen, saved only after the whole list is read. An incremental sync stops at a page with
  nothing new only once it reaches the mark, so a retry finishes the pages a failed sync never got to. Two
  copies of one release keep the newest date added, and every launch re-queues tracklists that never arrived.
- **The Discogs adapter skips an entry it can't read** (with a warning) instead of failing the page, and reads
  JSON nulls as defaults.
- **Settings commands run one at a time.** Preferences show a change at once and send it merged onto the latest
  settings, and a reply only replaces the cache when no other settings command is waiting, so two quick toggles
  can't undo each other.
- **The guard opens setup when the settings can't be read**, rather than a shell full of failures.
- **The library list** moves a page past the end to the last page, reads as busy while a filter loads over the
  previous rows, keeps a chosen genre or decade selectable at 0, and adds one history entry per search.
- **Navigation** keeps Back and forward scroll positions, starts a new page at the top, and moves focus to the
  page title (or the content while it loads). ⌘1 matches the physical key, so it works on AZERTY.
- **Features can't import each other** (ESLint), so shared pieces live in `shared/` or `app/`.
- **Errors from the folder picker, the browser and Disconnect show inline** instead of disappearing.
- **Found in the scratch demo.** Typing quickly in the search lost characters: the field was bound to the
  address, and Vue redrew it with the address's older value before navigation caught up. The field now owns its
  text and the address only overwrites it on Back or Clear filters. jsdom doesn't reproduce the redraw
  (`user-event` keeps its own copy of the field's text), so this was checked by hand in the app, with the old
  binding put back to confirm it loses text. The search field also no longer autocorrects or capitalizes, and
  the chosen scope stays visible when nothing matches (`keeps the chosen scope visible when nothing matches`).

Kept:

- **`DiscogsUnavailable` carries its cause as text, not `#[source]`.** The UI shows the error's `to_string()`,
  and the cause is the part the user needs. A source chain would print it twice or not at all.
- **`SecretError` stays a string.** Keychain errors differ by platform and nothing branches on them.
- **`scrollBehavior` stays** although Vue Router 5 deprecates it: its replacement is still experimental, and by
  default it keys positions by path, so page 2 of the list would reuse page 1's position.

## Milestone D review (2026-11-17)

Every finding of the strict review of the design-system diff was fixed. The ones that change how the code is
guarded:

- **Stylelint expands shorthands.** `border: 1px solid …`, `font: …` and `outline` were slipping past the
  token-only rule; it now checks each longhand, and fonts, border and stroke widths, outlines and opacity are
  token-only too.
- **Tokens must be used and can't be shadowed.** `tokens.test.ts` fails a token nothing references and a
  component that redeclares a token's name. Tokens without a user yet are † rows in `design-system.md` and arrive
  with their milestone.
- **Attributes reach the native control.** Text field, checkbox and switch send everything but `class` and
  `style` to the `<input>` (`useSplitAttrs`), with a test each.
- **One test file per primitive**, covering every prop in the primitives table.
