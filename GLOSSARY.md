# darksoulseek (rebuild)

The Rust + Tauri + Vue desktop app that mirrors a Discogs collection in SQLite, searches Soulseek through slskd, queues downloads, and files finished music into a library folder. This glossary is **product and domain language** for the app — not implementation types.

## Core catalog

**Release**:
A Discogs pressing stored in the app: artist, title, tracklist, cover, and acquisition state. Identified by a stable release id in the store.
_Avoid_: Album (when you mean the Discogs entity), row (in UI lists).

**Track**:
One row on a release tracklist (position + title). The app matches files and Soulseek results to tracks, not the other way around.
_Avoid_: File (a track may be missing on disk), song (too informal for specs).

**Position**:
A track's identity on its release: `3`, `A2`, `1-04`. Unique per release. When Discogs lists the same plain number on several rows ("1" on every track of a digital release), positions are numbered by sleeve order (`1`, `2`, `3`). A repeated side letter keeps a suffix (`A`, `A#2`). A release synced before that rule keeps its suffixes until **Check tracklist**, then **Refresh tracklist** (Maintenance, one row per release) renumbers it and carries filed files to their new positions by title.
_Avoid_: Index, track number (the tag written from the position is a consequence, not the identity).

**Scope**:
Which slice of the catalog a list shows: collection, wantlist, or other (releases you track locally without Discogs collection membership).
_Avoid_: Filter (scope is a product concept, not a generic query knob).

**Filed track**:
A track the store marks as present in the library with a concrete file path.
_Avoid_: Downloaded (a transfer can finish without filing), indexed (folder scan jargon).

**Wantlist**:
Releases you track from Discogs wantlist scope — same release entity as collection, different list and auto-scope rules.
_Avoid_: Wishlist (Discogs spelling is wantlist), saved search.

**Other**:
Releases you keep in the app without Discogs collection membership (manual search keepers, local-only rows).
_Avoid_: Unknown, untagged scope.

## Surfaces

Named places in the app shell — use these labels in specs and help, not route paths alone.

**Collection**:
The main library list: releases in Discogs collection scope.
_Avoid_: Library (that word means the on-disk folder tree).

**Release page**:
One release: **metrics row**, **hero action**, tracklist, optional **Sources pane** — where hunt and download intent meet filing state.
_Avoid_: Detail view, album page.

**Hunts**:
List of releases in hunt-related states (not hunted, hunting, stuck, and related).
_Avoid_: Search queue (that is engine jargon).

**Transfers**:
Downloads slskd is moving or finished, before filing settles.
_Avoid_: Downloads page when you mean only active bytes on the wire.

**Statistics**:
Longer-horizon diagnostics and accounting — not the live engineering drill-down (that lives under Settings → Diagnostics).
_Avoid_: Stats everywhere (name the surface).

**Settings**:
Folders, match rules, auto scope, Discogs connection, and diagnostics — configuration, not catalog browsing.
_Avoid_: Preferences (too vague unless you mean the specific preferences block).

**Onboarding**:
First-run setup until Discogs is connected and the store is ready; until then the app stays on Setup, not the shell.
_Avoid_: Wizard (generic), first launch flow.

## Release page metrics

The five-tile **metrics row** under the title — not the hero and not the tracklist. Specs should name tiles by label, not by old Electron names.

**Metrics row**:
In library · Sources · Best quality · Last search · Hunt (Hunt hidden when the release is skipped or has no wanted tracks).
_Avoid_: Footer metrics, coverage row.

**In library** (tile):
Answers “how much of this release is filed on disk?” Main figure is **filed of wanted**; meter is % filed. Label is always **In library**, even when complete.
_Avoid_: Coverage (that label used to mean Soulseek sources, not files), Library tile (ambiguous with the folder).

**Wanted track**:
A track you intend to own on this release; the **wanted** count is the denominator for In library. Unwanted rows stay off the metric.
_Avoid_: Missing (wanted but not filed — say both words).

**Source sub-line**:
Small text under In library while gaps remain — e.g. how many missing wanted tracks already have a Soulseek source. Hunt-time detail only; never the big number.
_Avoid_: Coverage summary, source coverage tile, amber banner.

**Sources** (tile):
Accent metric button: count of ranked Soulseek folders (candidates) for this release, optional peer teaser sub-line. Opens the **Sources pane** — it is not a second card at the bottom of the page.
_Avoid_: Sources panel card, candidates tile, quality row.

**Sources pane**:
The complementary **Sources** region beside the release: per-track peers, picks, and quality — opened from the Sources tile or a track’s sources control. Closes back to the release without leaving the page.
_Avoid_: Modal, drawer, bottom sheet (unless the implementation changes — product name stays “Sources pane”).

**Hero action**:
The single primary control under the header (Download n, Take anyway, Cancel, Unskip & hunt, etc.). Never turns hunt on or off — that belongs to the Hunt tile.
_Avoid_: Quick action, primary hunt.

**Hunt** (tile):
Fifth metric: toggles background search for this release. Label **Hunt** when off, **Hunting** when on. On complete releases the same tile can start **hunt for better** once the engine supports upgrades.
_Avoid_: Play/Pause, Search again on the tile, hero hunt.

## Acquisition

**Hunt**:
Automated Soulseek search and ranking for a release until transfers are queued or the user stops.
_Avoid_: Play, scan (hunt is continuous work, not a one-shot).

**Source**:
A Soulseek search result attached to a track — a peer file the matcher could download.
_Avoid_: Candidate (see below), result (too generic).

**Candidate**:
A ranked source shown for human or automatic pick — still a source, but in the “choose one” UI sense.
_Avoid_: Torrent, result row.

**Pick**:
The source chosen for download for a track (manual or automatic).
_Avoid_: Selection without intent to queue.

**Transfer**:
An active or completed download from slskd into the incomplete or library folder.
_Avoid_: Download job (user-facing copy is “transfer” on the Transfers page).

**Handling**:
Releases with work in flight: searching, picking, or transferring — the “what is moving now” view.
_Avoid_: In progress everywhere (Handling is the named surface).

**Hunt for better**:
Re-search on a release that is already complete in the library, to upgrade quality (for example MP3 → FLAC) without treating the album as missing.
_Avoid_: Hunt missing, fill gaps (those apply when tracks are not filed).

**Below floor**:
A source exists but fails your minimum quality rule; the app will not auto-queue it without a human **take anyway**.
_Avoid_: Bad file, rejected (say which rule failed).

**Take anyway**:
Explicit choice to queue a below-floor source — a deliberate override, not the default path.
_Avoid_: Force download, ignore quality.

**Download anyway**:
Explicit choice, on a manual search result, to take a folder whose title or length the matcher does not trust. It skips that one check, never the quality floor, and automation never sends it.
_Avoid_: Force download, Take anyway (that one crosses the quality floor).

**Palette**:
Command surface for navigation and actions plus catalog search hits — not the Soulseek search form.
_Avoid_: Spotlight, omni box without saying what it searches.

## Library on disk

**Library**:
The root folder tree where filed releases live. Often a network share; paths are authoritative for playback apps.
_Avoid_: Music folder (too vague), drive.

**Maintenance**:
The library surface that runs **one scan** for row-level fixes (names, tags, broken paths, rescue, untracked, orphans, extras, duplicates) and a **bulk plan** (retag + dedupe deletes), saves a **maintenance** report, and applies bulk changes from that report only. The page **hydrates** from the latest saved report on load; a new scan replaces the session when it completes, and cancel keeps the prior session.
_Avoid_: Health (retired nav label), cleanup (legacy report kind), enrich (retired command).

**Maintenance lane**:
One tab in the Maintenance hub for a class of finding — e.g. **names** (title/tag mismatches), **broken** (missing or unreadable filed paths), **missing** (rescue files for wanted tracks), **untracked**, **orphans** (album folders with audio but no filed track), **extra** (folder holds far more than the index), **dupes** (keeper/drop per group, not bulk apply), **plan** (review toggles then apply from JSON).

**Maintenance report**:
The paired markdown + JSON written when a maintenance scan completes (`maintenance-*` under the data reports folder). Apply is authorized only by paths listed in the JSON.
_Avoid_: Health report, cleanup report.

**Row fix**:
A single maintenance action on one file or track (rename, write tags, file into a missing track, delete untracked, clear stale filed reference, drop a duplicate copy after picking a keeper).
_Avoid_: Patch, heal.

**Clear stale filed reference**:
When the store still says **filed** but the path is missing or unusable on disk — `decide` returns the track to **missing** so hunt or rescue can continue.
_Avoid_: Manual SQL, unticking wanted.

**Bulk plan**:
Tag retags and duplicate-copy deletions derived from the same scan as the row findings — applied together, never by re-scanning ad hoc.
_Avoid_: Enrich pass, cleanup dry-run.

**Health findings** (internal):
The row-level audit payload inside a maintenance scan (`HealthDto` in IPC). Shown on Maintenance lanes; not a separate product area.
_Avoid_: Health page, library health command (retired entry points).

**Repoint**:
Rewrite stored file paths after you moved the library root on disk — the files are already where you put them; the store catches up.
_Avoid_: Move library, migrate (repoint does not relocate bytes).

## Human attention

**Needs you**:
Inbox of releases waiting on a human decision (below-floor picks, policy choices, manual search follow-ups).
_Avoid_: Todo, inbox (generic).

**Manual search**:
Discogs-first search for a release not in collection; you keep or discard it before it behaves like a normal release.
_Avoid_: Palette search (different entry), add release.

## Automation & live UI

**Auto**:
Scheduled or on-demand passes that hunt or advance transfers within a configured scope.
_Avoid_: Bot, cron (user-facing name is Auto).

**Notice**:
A server-pushed event after a committed store change; the UI refreshes query cache — no polling.
_Avoid_: Event, websocket message.

**Job**:
Background work enqueued in the same transaction as a state change (sync, search batch, transfer poll).
_Avoid_: Task (too generic in docs), worker.

## External systems

**Discogs sync**:
Incremental fetch of collection metadata and tracklists from the Discogs API into SQLite.
_Avoid_: Import, CSV (removed from rebuild scope).

**slskd**:
Local Soulseek API gateway; the only network dependency for peer search and transfers.
_Avoid_: Soulseek client (the app never talks to the network protocol directly).

## Ranking (acquisition)

**Acquisition rank**:
How the app orders sources for a track: coverage and tier dominate; tier alone does not decide when a tracklist context exists.
_Avoid_: Quality sort (partial), score (implementation).

**Tier**:
Quality bucket for a file (format, bitrate, provenance rules).
_Avoid_: Grade without definition, star rating.

---

**How to extend this file:** add a term when grill-with-docs or a brainstorm locks vocabulary; one definition, optional `_Avoid_`. Skip Rust types, IPC names, and route strings unless the user-facing label differs (example: **Health findings** vs **Maintenance**).