# Release track rows — delete from library, remove track, manual search

**Status:** implemented (2026-12-04)
**Branch:** `feat/library-row-actions` (worktree `.worktrees/feat-library-row-actions`)
**Base:** `develop` (`9aa0074`), with the narrow-layout rules the mobile pass uses (same `56.25rem` breakpoint); see “Mobile worktree alignment”
**Verify on:** `just dev-web --scratch-db --scratch-library` → open a release with a filed track

## Goal

A track row on the release page gets a `…` menu beside its existing primary action. The menu has:

1. **Delete file from library** — delete the filed copy from disk, append the path to `library-deletes.tsv`, and clear the track to
   *missing* so the release can hunt it again. The row stays in the tracklist.
2. **Remove track** — remove the row from the release. If the row is filed, its file is deleted and logged first.
3. **Manual search** — go to Manual search with this track's metadata prefilled and run the search immediately.

The two delete verbs are deliberately different: “Delete file from library” undoes a **file**, “Remove track” undoes a **row**.
The motivating case needed the second one (a phantom row that is not on the Discogs tracklist).

## Context — the row this came from

The live store had release `788` (Byron Stingily — *Hate Won't Change Me*, Discogs `r635309`), whose Discogs tracklist is
only `A` (Shelter Vocal) and `B` (Shelter Inst.). The store also had a third row, position `3`, titled
`, Quentin Harris - Hate Won't Change Me (Original Mix)`, filed at
`/Volumes/storage/darksoulseek/library/Byron Stingily - Hate Won't Change Me/, Quentin Harris - Hate Won't Change Me (Original Mix).flac`.
It was the release's only wanted track, so the release read `complete`.

That row has been repaired by hand in the live store (details and rollback in the appendix). The feature is the general form of
that repair.

## Decisions (locked)

| # | Decision |
|---|----------|
| D0 | “Library row” here means a **track row on the release page** (the filed copy is the library item); the Library release list is unchanged in this slice |
| D1 | The `…` menu lives at the end of each **release-page track row**, after the row's existing primary action |
| D2 | **Delete file from library** = file + log + clear filing; row becomes *missing* and keeps `wanted` |
| D3 | **Remove track** = drop the row; deletes and logs the file too when the row is filed |
| D4 | **Manual search** = `#/search?artist=…&track=…&run=1`, search starts on arrival, query is dropped after it starts |
| D5 | Destructive items use the existing `window.confirm` pattern (like “Remove from the app”), with the file path in the body; a shared confirm sheet is a separate design-system task |
| D6 | `release::handle` stays the only release-state writer; file work happens before the `Input`, like `drop_duplicate_copy` |
| D7 | The release gets a **global** `Delete library files` in its hero `…` menu (every filed file + log + clear). `Remove from the app` stays state-only, so the two intents are explicit |

## UX

### Row menu

- Trigger: `UiIconButton icon="menu"`, `aria-label="More actions for <track title>"`, `aria-haspopup="menu"`,
  `aria-expanded`. It sits in `.row-actions` after Download / Take anyway / Hunt / Search now.
- Menu items, in order:
  - `Manual search` (`search`) — always.
  - `Delete file from library` (`trash`, danger) — only when `track.filed`.
  - `Remove track` (`x-circle`, danger) — always. When filed, its confirm says the file will be deleted and logged.
- A separator before the dangerous group, mirroring the hero's `…` menu.
- The menu must escape the tracklist's scroll container: teleport the panel to `body` and position it from the trigger's
  `getBoundingClientRect()`; close on outside pointerdown, `Escape` (returning focus to the trigger), scroll and resize.
- Narrow screens (`< 56.25rem`): the same items render as a bottom sheet (scrim, full width, 44px rows,
  safe-area padding). This is the mobile worktree's grammar, not a shrunken desktop popover.

### Confirmations

- Delete file from library:
  > Delete “{track}” from the library?
  >
  > {path}
  >
  > The file is deleted and appended to library-deletes.tsv. The track stays on the release, missing.
- Remove track, filed:
  > Remove “{track}” from this release?
  >
  > Its file is deleted and appended to library-deletes.tsv.
- Remove track, missing:
  > Remove “{track}” from this release?
  >
  > The tracklist will no longer list it. A Discogs tracklist refresh can add it back if Discogs lists it.

On success: `release.refetch()` plus invalidate release lists; show a short status line (“Deleted … · logged”). On failure:
the existing `errors` region in `ReleasePage.vue`.

## Phase 1 — Domain: remove a track row

**Outcome:** a pure rule for “this row leaves the release”, with tests, no I/O.

- `crates/domain/src/input.rs`: add `RemoveTrack { position: Position }`.
- `crates/domain/src/decide.rs`:
  - arm `Input::RemoveTrack { position } => remove_track(release, &position)`.
  - `remove_track`:
    - unknown position → `Rejected::UnknownTrack`.
    - active transfer for the position → reject with a new `Rejected::TrackTransferring(position)` (the menu disables it
      while a transfer is live; cancelling is its own action).
    - clone, drop the track, drop `FoundBy::TrackSearch(position)` sources (a release-search source may stay), drop
      inactive transfers for the position, history `TrackRemoved { position }`.
    - `end_hunt_when_nothing_is_missing` already runs after `decide`, so removing the last wanted missing track ends the
      hunt correctly.
- `crates/domain/src/decision.rs`: `History::TrackRemoved { position }`.
- `crates/domain/src/timeline.rs`: classify it as `AttemptKind::State` (a state change, not an attempt, so it is not
  compacted) and give it a line (`removed {position:?}`) in both exhaustive matches.
- `crates/core/src/release/store.rs`: no change — `save_release` already `DELETE`s tracks missing from `after`
  (`store.rs:168`) and re-enumerates ordinals.
- Tests: table tests in `crates/domain/src/decide_tests.rs` — removes the row, keeps other rows' unfiled/wanted state,
  drops only that row's track-search sources, refuses unknown, refuses while transferring, removing the last wanted
  missing track writes `HuntEnded`.

## Phase 2 — Core + API: the two file verbs

**Outcome:** `delete_filed_track` and `remove_track` commands, fully tested in core, wired to both transports.

### Core (`crates/core/src/library/local_file.rs`)

Add a private helper, used by both:

```rust
async fn delete_file_and_log(&self, path: PathBuf, log: &Path) -> Result<(), LocalFileError>
```

- `spawn_blocking(StdLibraryFs.remove_file)`, then `library::delete_log::append(log, [DeleteRow { at: clock.now(), path }], 0)`.
- Same order and errors as `drop_duplicate_copy` (`local_file.rs:289`).

`pub async fn delete_filed_track(&self, release, position, log) -> Result<(), LocalFileError>`:

1. Load the row and `settings.folders`.
2. Track must exist (`UnknownTrack`) and be filed (`NotFiled`).
3. Path must be under `folders.library` (`OutsideLibrary`) and exist (`NoFile`).
4. `delete_file_and_log`.
5. `self.clear_stale_filed(release, position).await` (the existing `Input::ClearStaleFile` path) — file is gone, so the
   decision is honest, and the row stays with its `wanted` flag.

`pub async fn remove_track(&self, release, position, log) -> Result<(), LocalFileError>`:

1. Load the row; track must exist.
2. If filed: validate path as above, `delete_file_and_log`.
3. `self.handle(release, Input::RemoveTrack { position }, Origin::User)`.

Order matters: file → log → state, so a failed delete leaves the store unchanged. A refused `Input` after a successful file
delete leaves a filed row pointing at a missing file, which the existing stale-file path already handles; document that in
the method comment.

### API (`crates/api/src/tools.rs`)

- `delete_filed_track(app, release: u32, position: String) -> Result<(), CommandError>` using
  `delete_log_path(&app.paths)` (already exists) and `local_error`.
- `remove_track(app, release: u32, position: String) -> Result<(), CommandError>`.

### Transports

- `src-tauri/src/ipc/mod.rs` `collect_commands![…]`: add `tools::delete_filed_track`, `tools::remove_track`.
- `crates/daemon/src/http.rs` `commands! { … }`: add
  `"delete_filed_track" => …, (release: u32, position: String)` and `"remove_track" => …, (release: u32, position: String)`.
- `just bindings` → regenerate `web/src/shared/ipc/bindings.ts`.
- `scripts/check-route-parity.sh` must pass.

### Core tests

In `crates/core/tests/library_tools.rs` (or a focused `scenarios/` journey) with `World`:

- delete from library: file gone, one delete-log row with the path, track `missing` + still `wanted`, release no longer
  complete, hunt not started.
- delete refuses: missing track, outside the library root, file absent, log write failure (store unchanged).
- remove track: row gone, other rows untouched, track-search sources for the position gone.
- remove a filed track: file gone, log row, row gone.
- remove the only wanted missing track: release ends hunting (`hunt_ended` history).

## Phase 3 — UI: shared menu + tracklist actions

### New primitive (`web/src/shared/ui/UiMenuButton.vue`)

The hero already hand-rolls this pattern (`ReleaseHero.vue` `open` + scrim + `<menu>`), but inside
`.tracklist-scroll { overflow-x: auto }` an absolutely-positioned panel is clipped. So:

- Props: `label`, `items: { key, label, icon, danger?, disabled? }[]`, optional `align`.
- Trigger slot or built-in `UiIconButton icon="menu"`.
- `Teleport to="body"` panel, `position: fixed`, coordinates from the trigger rect; flip above when the bottom is short;
  clamp inline to the viewport.
- Close on: action, outside `pointerdown`, `Escape` (focus back), scroll/resize.
- `role="menu"` / `role="menuitem"`; focus the first item on open; arrow keys move.
- Under `56.25rem`: render the panel as a bottom sheet instead (scrim + sheet), because a 320px popover is a lie on a phone.
- Reuse `--z-overlay`, `--shadow-overlay`, `--radius-lg` and the hero's `.menu-item` look. Do **not** refactor
  `ReleaseHero` in this PR; a follow-up can adopt the primitive.

Add a `trash` icon to `web/src/shared/ui/icons.ts`.

### `ReleaseTracklist.vue`

- Extend emits: `deleteFromLibrary: [track]`, `removeTrack: [track]`, `manualSearch: [track]`.
- In `.row-actions`, after the existing primary button, render `<UiMenuButton :items="rowMenu(track)" …>`.
- `rowMenu(track)`:
  - manual search always;
  - delete from library when `track.filed`;
  - remove track always, disabled while `view.activeTransfers` has this position.
- Keep the row's primary action unchanged — this is the “primary + …” pattern.

### `ReleasePage.vue`

- Handlers/mutations: `commands.deleteFiledTrack(releaseId, position)` and
  `commands.removeTrack(releaseId, position)` (bindings are positional, like `searchTrackNow`).
- Confirm with `window.confirm` and the full path, matching `confirmRemove`; the action copies the existing destructive
  pattern rather than inventing a second dialog.
- `manualSearch(track)`: `router.push({ name: "manual-search", query: { artist: view.release.artist, track: track.title, run: "1" } })`.
- Add both mutation errors to the existing `errors` computed; refetch on success.

### Web tests

- `ReleaseTracklist`/`ReleasePage`:
  - filed row shows Delete file from library + Remove track + Manual search; missing row hides it.
  - confirming calls the command with `(7, "A1")`.
  - cancelling calls nothing.
  - remove is disabled while that position transfers.
  - Manual search pushes `{ name: "manual-search", query: { artist, track, run: "1" } }`.
- `UiMenuButton.test.ts`: opens, Escape closes and restores focus, outside click closes, disabled item does not fire,
  narrow mode renders the sheet (matchMedia stub).
- `audit.ts`: add mock handlers (`deleteFiledTrack`, `removeTrack`) so the audit pages do not throw if clicked.

## Phase 4 — Manual search deep link

### Query contract

`#/search?artist=<artist>&track=<track>&title=<optional release>&run=1`

- Parse only non-empty strings; cap length (e.g. 200 chars each) so a pasted URL cannot stuff the field.
- `web/src/features/manual/manual-search.ts`:
  - `fieldsFromQuery(query: LocationQuery): ManualFields | null` — pure, unit-tested.
  - Keep `wordsOf`, `canSearch` untouched: the track is a separate field, so the query is `artist + track`.
- `ManualSearchPage.vue`:
  - On mount and on `route.query` change: if `fieldsFromQuery` is non-null, assign the three store fields, clear
    `linked`/`result`/`downloads`/`error` (same effect as `edited()`), and call `run()` once when `run=1`.
  - Guard with a `lastAutoQuery` ref so a re-render cannot start the same search twice.
  - After starting, `router.replace({ name: "manual-search" })`: the results live in `manual-store.ts`, so a reload or Back
    does not replay the search.
  - Do not auto-run when the user simply navigates to `/search` with stale store state.
- Tests: `manual-search.test.ts` for parsing; `ManualSearchPage.test.ts` for “arrives, calls `lookupSoulseek` with artist +
  track, query is replaced”; and “no query means no automatic call”.

## Phase 5 — Mobile / narrow layout

`feat/mobile-ui` is still in progress in its own worktree, so this branch ships on `develop` and carries only the narrow
rules its own controls need — not the mobile pass itself:

- The same `56.25rem` breakpoint as the mobile pass, without depending on its `max-shell` variant or tokens.
- `.row-actions` is visible on touch (no hover), the `…` trigger is 44px, sheet items are 44px, and the sheet respects
  `env(safe-area-inset-bottom)`.
- When the mobile pass lands, its tracklist grid owns *where* the actions sit; reconcile the duplicate visibility/tap
  rules then. No second breakpoint is introduced.
- If a later slice adds the same menu to **Library release rows**, adopt `UiListRow`'s `stackAction` from the mobile pass
  instead of a custom grid. That is out of scope here; the release page tracklist is the ask.

## Implementation notes (as landed)

- Domain: `Input::RemoveTrack { position, file }`, `Input::FiledFilesDeleted { positions }`,
  `History::TrackRemoved`, `History::FiledFilesDeleted`, `Rejected::TrackTransferring`; the decisions drop the row,
  its track-search sources and transfers, withdraw queued `TrackSearch`/`FileTrack` work, and let the existing
  `end_hunt_when_nothing_is_missing` close a hunt. Clearing N filings is one decision, so one notice/refetch.
- Core: `App::{delete_filed_track, remove_track, delete_release_files}` in `library/local_file.rs`. Paths are checked
  lexically and canonically against the library root, a path referenced by another release is refused, a missing
  library root (unmounted volume) is refused rather than silently cleared, and a file already gone is cleared without
  a log row. A failed log append no longer skips the state change: it returns `Partial { deleted, error }` after
  clearing, so the row cannot be stranded as filed against a deleted file.
- API: `tools::{delete_filed_track, remove_track, delete_release_files}` plus Tauri wrappers and daemon routes;
  bindings regenerated; route parity green.
- Web: `UiMenuButton` (shared, teleported, bottom sheet under `56.25rem`), track-row `…` with
  Manual search / Delete file from library / Remove track, hero `…` with Manual search / Delete library files, and
  `ManualSearchPage` auto-run for `?artist=&title=&track=&run=1`.
- Tests: 11 core scenarios in `crates/core/tests/scenarios/row_actions.rs` (outside/`..` escape, shared path,
  vanished file, log failure, partial release delete), domain table tests, and 600 web tests including the menu,
  row actions, confirms and deep link.
- `World` now expects `library_disk: true` for filing/removal inputs, matching `release::handle`.

## Out of scope (YAGNI)

- Undo/Trash in the app: files are unlinked (`std::fs::remove_file`), not moved to the OS Trash. The delete log is the contract for other apps, not a recovery path.
- Deleting a release and all its files in one action (the release hero's “Remove from the app” stays file-safe).
- Reordering/removing rows in bulk; Maintenance's duplicate lane already covers bulk deletes.
- A generic menu refactor of `ReleaseHero`.

## Risks

| Risk | Mitigation |
|------|------------|
| Deleting the wrong file | Path must resolve inside `settings.folders.library` (lexical + canonical), must not be referenced by another release, track must be filed, confirm shows the full path; the store is untouched until the file is gone |
| File deleted, state not saved | The state change is attempted even when the log append fails; a failed state write returns `Partial { deleted, error }` and the stale-file lane resolves it |
| Menu clipped by the tracklist scroll box | Teleport + fixed positioning, not absolute inside the scroll container |
| `Remove track` undone by a Discogs refresh | Confirm copy says it; the refresh re-adds Discogs-listed positions by design |
| Daemon/Tauri drift | `scripts/check-route-parity.sh` + `just bindings` in the check ladder |
| Mobile pass lands later | This branch uses the same `56.25rem` breakpoint but not its tokens; reconcile the narrow tracklist rules when mobile merges |

## Suggested PR order

1. **Domain** — `Input::RemoveTrack` + history + table tests.
2. **Core + API + transports** — two commands, delete log, core tests, bindings. No UI yet.
3. **UI** — `UiMenuButton`, tracklist menu, confirms, web tests.
4. **Manual search deep link** — parse, auto-run, tests.
5. **Docs/audit/mobile polish** — help copy, design-system `Menu` row, audit mocks, narrow check.

## Verification

```bash
just test remove_track        # domain + core
just test delete_filed        # core
just test manual             # web
cd web && yarn typecheck
just bindings                # then git diff must be empty
scripts/check-route-parity.sh
just check-changed           # while iterating
just check                   # before push
```

Manual: `just dev-web --scratch-db --scratch-library` → file a track, open the release, use each menu item; confirm the
path in `library-deletes.tsv` and the row state. Then narrow the window below 900px and repeat from the bottom sheet.

## Appendix — live repair performed (2026-12-04)

Backup: `~/Library/Application Support/com.darksoulseek.rebuild/app.db.bak-hate-row-20261204-110214`

- File moved to `~/.Trash/, Quentin Harris - Hate Won't Change Me (Original Mix).flac`.
- `library-deletes.tsv` (created with its `at\tpath` header) appended:
  `1796378539000	/Volumes/storage/darksoulseek/library/Byron Stingily - Hate Won't Change Me/, Quentin Harris - Hate Won't Change Me (Original Mix).flac`
- Store: deleted `tracks` row `(788, '3')`; release `788` rollups now `track_count=2, wanted_count=0, filed_count=0,
  wanted_missing_count=0, active_transfer_count=0, source_count=0, status='not_hunted'`; `hunt='not_hunted'`.
- History: `{"kind":"tracklist_fetched","added":[],"removed":["3"]}` at `1796378542000` (the row disappeared; the tracklist
  now matches Discogs' `A`/`B`).
- **No hunt was started** — the chosen repair was “delete file and row, no hunt”. The release's two real tracks stay
  unticked, so `Hunt` in the app will first want them and start a fresh hunt.
- `PRAGMA quick_check` → `ok`; `PRAGMA foreign_key_check` → empty.

Rollback: restore the backup over `app.db`, move the file back from Trash, remove the appended log line. The app must be
closed while restoring.
