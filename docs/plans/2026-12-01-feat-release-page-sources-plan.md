# Release page: tracklist, sources and cherry-pick

**Branch:** `feat/release-page` · **Worktree:** `apps/discogs_slskd-release` · **Base:** `migrate_to_rust` @ `08ac574`
**Status:** design agreed 2026-12-01. P0-P5 implemented.

## Why this page is being reworked

The release page is the app's working surface, and it currently answers five different questions in
five different places:

1. **Too many equal-weight actions.** The page has nine conditional buttons — Hunt, Hunt missing now, Stop
   hunting, Skip, Cancel downloads, Review sources, Download found, Check files, Open on Discogs — and in the
   busiest states seven of them share the header with the same weight. Nothing says which one is the action for
   this state.
2. **Coverage is rendered three times.** The tracklist on the page, then the candidates table, the comparison
   table and a second "Tracks and their source" list inside a modal. The old app had these as three
   destinations (release panel, `/compare`, `/missing`); folding them into one sheet kept the destinations and
   dropped the substance.
3. **The per-track source is a guess.** `ReleasePage.vue` names the first candidate in rank order that covers
   the track. The download can take another peer: below-floor sources are skipped, `Download found` requires
   verified matches while the row's Download does not, and a manual retry re-admits a source that failed before
   — which `rank_sources` has already dropped from the candidate list. The quality column is the folder's tier,
   not the file's.
4. **The engine's plan is invisible — and it is not per-track best.** `best_picks` prefers one source that
   holds every selected track, and only then mixes per track. The old compare page existed to make that
   tradeoff legible; the rebuild hid it behind a modal.
5. **Dead ends.** When every source is below the quality floor, the primary action is a guaranteed error and
   there is no "Take anyway", though Help says there is. Cherry-pick has no path at all: `Input::QueueMix`
   exists and validates peer and path, but no IPC command exposes it.

The old experience that felt good was file-level picking inside a source: expand a source, see its files
against the tracklist, tick the missing ones, queue them — or take the whole folder. That data still exists
(`source_files` carries path, size, extension, bit rate, bit depth, sample rate, length), but the release view
drops it. The redesign restores it at **track** granularity, which is the unit the engine now works in.

## Decisions

| # | Decision | Why |
|---|---|---|
| D1 | **One page, two zoom levels.** The page is the album; the sources pane is the folders. No third screen. | The old three surfaces were the same question at different zoom levels. |
| D2 | **The primary download is the best file per track**, above the floor, not the best single complete folder. | The user chose quality over single-folder coherence. Picks are independent per track, so one plan serves every selection size. |
| D3 | **The pane is a drawer, not a modal.** No scrim, focus moves in and returns, Escape closes, the page stays alive. | The current `role="dialog"` receives no focus, so Escape and Tab do nothing until something inside is clicked. |
| D4 | **Cherry-pick is both:** a source × track grid for choosing, and an expandable folder for browsing and ticking files. | The grid answers "who has what"; the folder answers "is this file the one I want". The old flow was the folder only. |
| D5 | **The plan you see is the plan that runs.** The read model exposes the picks; the web sends those picks back, never a second interpretation. | This is the core fix for finding 3. |
| D6 | **Unverified matches are included and labelled**, never excluded silently. | A fuzzy filename is match confidence, not quality. Excluding it would leave albums permanently incomplete; the row and the cell carry the warning, and the pane shows the actual file name. |
| D7 | **Below-floor sources are excluded from the plan, and taking one is explicit** (`Take anyway`). | The floor is a user setting; the app must not cross it on its own. |
| D8 | **No schema change.** Sources and files are already stored; this is a read model and a command boundary. | Keeps the pass small and reversible. |

## The page

```
┌ Release ─────────────────────────────────────────────────────────────────────┐
│ [cover] Broadcast — Tender Buttons              [Hunting]   [Download 10] ⋯  │
│         Warp · 2005 · Vinyl, 12" · 12 tracks                                 │
├──────────────────────────────────────────────────────────────────────────────┤
│ 3 sources · 12/12 · 9 from vinyl-keeper (FLAC), 1 from mp3-sharer (MP3 320)   │
│                                                     [ Sources · 3 ]          │
├────────────────────────────────────────────────┬─────────────────────────────┤
│ ☐  #   Track               Quality   Source    │ Sources · 12/12       [×]   │
│    A1  Paper Girl  3:20    FLAC 16/44 vk     ✓ │ Best file per track, above  │
│ ☐  A2  Microscopic 3:20    FLAC 16/44 vk  +2 ↓ │ your floor · 9 verified,    │
│ ☐  B1  Black Cat   3:20    FLAC 16/44 vk     ↓ │ 1 fuzzy match               │
│ ☐  B2  Where Your… 3:20    MP3 320   mp3     ↓ │                             │
│                                                │        A1 A2 B1 B2          │
│ [ 2 selected · Download 2 ]                    │ vk     ●  ●  ●  ○           │
│                                                │ mp3    ●  ●  ●  ●           │
│                                                │ [Download 10 · 412 MB]      │
└────────────────────────────────────────────────┴─────────────────────────────┘
```

### Header and actions

Identity, state pill, **one state-derived primary action**, everything else under `⋯`.

| Release state | Primary | `⋯` menu |
|---|---|---|
| Not hunted, no sources | **Hunt** | Skip, Open on Discogs |
| Hunting, plan has picks | **Download n** | Hunt missing now, Skip, Sources, Check files, Open on Discogs |
| Hunting, no picks yet | **Hunt missing now** | Stop hunting, Skip, Sources |
| Candidates, plan has picks | **Download n** | Hunt more, Stop hunting, Skip, Sources, Check files, Open on Discogs |
| Candidates, plan empty, below floor only | **Take anyway** | Hunt more, Sources, Skip |
| Candidates, plan empty, no source covers anything | **Hunt missing now** | Sources, Skip |
| Transferring, more tracks still downloadable | **Download n** | Cancel downloads, Sources, Check files |
| Transferring, every gap moving | **Cancel downloads** | Sources, Check files |
| All filed | — (state reads `In library`) | Check files, Open on Discogs, Sources, Remove |
| `nothing_wanted` | **Unskip & hunt** | Remove |

`⋯` also holds Re-pick / Enrich (the current inline panel), and Remove (currently at the bottom of the page).

### Coverage strip

The strip is the release's answer to "will I get a complete album, at what quality", and its button opens
the pane. It replaces the `contested` flag and its explanatory copy: a contested release is just a release
whose best-quality source and complete source differ.

| Case | Line |
|---|---|
| No sources | `No sources yet` |
| One source, covers every wanted track | `1 source · 12/12 · vinyl-keeper · FLAC 16/44` |
| Plan covers every wanted track, from several sources | `3 sources · 12/12 · 10 from vinyl-keeper (FLAC), 2 from mp3-sharer (MP3 320)` |
| Some tracks no source holds | `3 sources · 10/12 · 2 tracks have no source` (warn tone) |
| Some tracks only below the floor | `3 sources · 10/12 · 2 only below your floor` (warn tone) |
| Nothing above the floor | `3 sources · 0/12 above your floor` (warn tone, with **Take anyway**) |
| Hunting / paused | append `· hunting` / `· hunt paused` |

Coverage counts **wanted** tracks, filed or not: a not-wanted row is dimmed and outside the job, so it never
makes the release look incomplete. The header still states the full tracklist length.

### Tracklist

Columns: **pick · # · Track (title, duration) · Quality · Source · State · row action**.

- **Quality** is the file the plan would take: `FLAC 24/96`, `MP3 320`, plus a quiet `unverified` marker.
  Folder tier stays on the source rows in the pane.
- **Source** is the pick's peer, with `+n` when other sources also hold the track. Clicking either cell opens
  the pane focused on that row.
- A row with an active transfer takes Source and Quality from the transfer's peer and file, not from the plan
  (the plan excludes tracks already moving). A filed row reads `In library` in Source.
- **State is work state only** — In library, Starting, Queued at peer, Downloading, Retry n · when,
  Searched n× · when, No source, Below floor only, Not wanted. The old "Top source has it" / "Another source
  has it" pills go: coverage is the Quality and Source columns' job.
- **Row action** is `Download` when the plan has a pick, `Take anyway` when the row is below-floor only, and
  `Search now` while the track is in its hunt loop.
- Checkboxes remain on gaps; the band reads `n selected · Download n` and sends the selected subset of the
  same plan. Tracks with no pick are not counted.
- The active-transfers list at the top goes; the row state says what is transferring.

### Sources pane

A right drawer (44rem, full width under ~900px), opened from the strip, a track row, or a deep link.

1. **Header:** the summary itself is the title (`12 sources · 16 of 17 missing tracks`); close is an icon.
2. **Legend:** four illustrated keys (pick / has / missing / below floor), no tutorial sentence. A horizontal pan
   grip and the themed scrollbar carry the drag affordance without copy.
3. **Source rows, one per source.** Many sources are a list that scrolls, not more columns. A sticky track
   strip across the top carries one small position per track; each source row has a chevron, the peer with its
   quality badge (the peer ellipsizes, the badge does not), a coverage count and a one-mark size check, then one dot
   per track.
   - Dot: `●` file present, `○` no file (neutral on every row, even a below-floor one), orange `○` a present
     file below the floor. A missing track is never tagged with a source's quality. The plan's pick carries a ring,
     and the user's re-point a filled background.
   - Clicking a dot assigns that track to that source; clicking it again clears the override. The footer recomposes
     immediately.
   - The chevron opens the source's folder; there is no separate "Hide folder" control.
   - The row's title carries the directory and availability. The size check is one icon (green check / gray
     question / orange alert) whose title says "Sizes fit", "Sizes not checked" or "Sizes look transcoded".
   - Rows sort for browsing: above the floor first, always; then coverage, formats in the user's order, the size
     check. Below-floor sources sit at the bottom however complete. The engine's acquisition rank still decides the
     plan; the chosen rings show it.
4. **Folder:** every file the source holds, aligned with the tracklist — position, file name, quality badge, size,
   one verification mark — with the available ones ticked and filed/unwanted ones dimmed. The header is only the
   source's size check, missing count, size and **Download n**; every available file starts ticked, so one click
   takes the folder. No source name, directory, `Download all`, "Select missing" or "Queue". Files not matched to a
   track are summarised and not queueable.
5. **Footer:** `Download 10 · 9 best, 1 chosen · 412 MB` with **Download** and **Reset to best**. Download sends
   every pick in the current composition (best + overrides) as one `DownloadPicks` command, so the engine cannot
   re-plan around what the user saw.

The source rows are the old compare page's coverage table, made interactive and transposed so a dozen sources stay a
list; the folder is the old expanded source. Both were good; they were just in different screens. The transposition
matters: columns scale with the number of sources, rows scale with it too, and the track strip stays one strip wide.

### History

Timeline and failures move into a collapsed `<details>` at the bottom (`History · 14`). The page keeps its
length for work, not diagnostics.

### Responsive and keyboard

- Drawer overlays the page; docking beside the tracklist is not in this pass (the tracklist needs the width at
  1280). Revisit after measuring. With many sources the source list scrolls under a sticky track strip; the footer
  stays put.
- Opening the pane moves focus to Close; Escape closes; focus returns to the opener. The page behind stays
  interactive; no inert, no trap.
- Source dots are buttons with full labels (`A2 Microscopic, from vinyl-keeper, FLAC, verified`); one tab stop per
  row with arrow-key movement is the target, buttons first if needed. A strip wider than the pane pans by drag or
  scroll, with the source column pinned on the left.

## Data contract

### Read

`ReleaseView` gains a plan and each candidate gains its files. The arrays are aligned with `tracks`, so a
track and its file are the same index everywhere.

```rust
struct ReleaseView {
    // … unchanged
    tracks: Vec<TrackRow>,
    candidates: Vec<CandidateDto>,
    /// The plan the page's Download would run, one pick per wanted, missing, eligible track.
    plan: PlanDto,
}

struct PlanDto {
    picks: Vec<TrackPickDto>,
    /// Wanted, missing tracks the plan leaves out, and why.
    left_out: Vec<LeftOutDto>,
    /// Sum of the picked files' sizes, in bytes. A number on the wire (the webview cannot carry u64).
    total_bytes: f64,
}

struct TrackPickDto {
    position: String,
    peer: String,
    directory: String,
    remote_path: String,
    file: SourceFileDto,
    verified: bool,
}

struct LeftOutDto { position: String, why: LeftOutReasonDto } // "no_source" | "below_floor"

struct SourceFileDto {
    path: String,
    size: f64,
    extension: String,
    bit_rate: Option<u32>,
    bit_depth: Option<u32>,
    sample_rate: Option<u32>,
    length_secs: Option<u32>,
}

struct CandidateDto {
    // … unchanged: peer, directory, found_by, tier, check, flagged_files, files, below_floor, partial,
    // free_slot, queue_burns, upload_speed, queue_length
    /// For each track, the file this source holds for it, or null. Aligned with `tracks`.
    tracks: Vec<Option<SourceFileDto>>,
    /// For each track, whether that file is an exact match rather than a fuzzy note. Aligned with `tracks`.
    verified: Vec<bool>,
    /// Files not matched to any track.
    extras: u32,
}
```

`covers` and `verified` as they exist today are derived from `tracks`; remove them once the web reads `tracks`
(the same pass, to avoid two truths).

### How the plan is computed

The plan is produced by the same ranking and file mapping the candidate list and `best_picks` use, in
`domain::acquire`; the action carries those picks back and the engine validates them instead of re-planning around
them.

- Eligible track: wanted, not filed, no active transfer.
- Sources ranked by `rank_sources` with the current ranking and peer signals (the ranking `get_release`
  already uses for candidates). That view already drops sources rejected after a failure and peers currently
  offline, and the plan does not re-admit them: the pick is always a source the page lists. (The engine's
  manual path does clear rejection; re-admitting a failed peer from the page is an explicit action, deferred
  — see open decisions.)
- Pick per track: the best tier that holds it (suspect sources last, then the existing rank as the tie-break).
  Folder coverage is not a criterion for a single track, so a partial FLAC supplies the tracks it has while a
  complete MP3 supplies the rest — this is the behavioural difference from `DownloadBest`.
- Unverified files are picked and flagged (D6). Below-floor-only tracks are left out with `below_floor`;
  tracks no source holds are left out with `no_source`.
- Because picks are independent per track, the plan for all wanted missing tracks is also the plan for any
  subset. The web filters it for a selection; the engine never needs a second planning call.

`get_release` calls the planner while building `ReleaseDetail`, so the page cannot display a pick the engine
would not make. `ReleaseDetail` carries the plan (picks + left-outs), and the IPC layer maps it to `PlanDto`
with file details.

### Write

One command for every download on this page:

```rust
download_picks(release_id, picks: Vec<PickDto>, whole_release: bool)
```

- `PickDto = { position, peer, remote_path }`; the web builds it from the plan plus overrides, or from the
  ticked files of a source folder.
- Maps to `Input::DownloadPicks { picks, whole_release }` (today's `QueueMix`, renamed and extended).
- `queue_mix` already validates that the peer holds the path for the position, clears rejection for a manual
  retry, skips filed or already-transferring tracks, and rejects the rest with `SourceChanged`. Keep that.
- `whole_release` sets `download_requested_at` when the user invoked the release-level Download (even if some
  tracks are left out). A selection, a single row, a source, or a cherry-pick leaves it unset — the same
  distinction `download_best` vs `download_tracks` makes today.
- `SourceChanged` means a source changed under the plan: the web refetches and says so; it does not silently
  re-plan.
- **Take anyway** sends the below-floor picks the same way. `queue_mix` does not check the floor, and it does
  not need to: the user chose it.

`DownloadBest` (one complete folder, verified) remains the list's and automation's action. The page does not
call it.

### Failover

A picked transfer that fails goes through today's failover — the next ranked source for that track, rejection
recorded, history entry `failed over`. No new mechanism. The row shows the new peer; the history says the
chosen source failed.

### Setup in the fresh worktree

`rebuild/` has no `target/` and `web/` no `node_modules` yet: `cd rebuild/web && yarn install`, then the first
`just check` builds Rust cold. Optionally point `CARGO_TARGET_DIR` at the main worktree's `rebuild/target` to
reuse dependency artifacts; workspace crates still rebuild. Never run both worktrees' checks at once.

## Implementation passes

Each pass ends green on its own gate; no pass leaves the page half-rewired.

| Pass | Commit | What landed |
|---|---|---|
| P0 design | `cec4dd7` | this plan |
| P1 domain | `ad778da` | per-track planner, `PlanPick`, `DownloadPicks { whole_release }` |
| P2 read model | `6b75e9d` | `ReleaseDetail.plan`, per-source files, IPC DTOs, scenario |
| P3 page | `7d3d552` | header action + menu, strip, truthful tracklist, History |
| P4 pane | this commit | source rows with a dot per track, chevron folder, overrides, legacy sheet removed |
| P5 polish | this commit | transposed pane for many sources, pan + pinned source column, audit screenshots at 20 tracks |
| P6 polish | this commit | summary-led header + legend, pan grip, focus without a row tint, source sort, compact folder with one Download n |

### P1 — Domain: plan and picks

- Extract the per-track planner from `best_picks` into a pure `plan_gaps(release, ranking, peers)` that
  returns picks + left-outs, with `single_folder: bool` for `DownloadBest` versus the page.
- Rename `Input::QueueMix` to `DownloadPicks { picks, whole_release }`; set `download_requested_at` in
  `decide` when `whole_release`.
- Tests: per-track mix (partial FLAC + complete MP3 → FLAC for the tracks it has), floor exclusion, no-source
  reason, unverified flagged, plan stable under a subset, whole-release flag, enumeration/table coverage.
- **Done when:** `just test` green for `domain` and `acquire`; no scenario changes.

### P2 — Read model and bindings

- Add `SourceFileDto`, `TrackPickDto`, `LeftOutDto`, `PlanDto`; `CandidateDto.tracks/verified/extras`;
  `ReleaseView.plan`; carry picks through `ReleaseDetail` and `ipc/release.rs`.
- Regenerate bindings with `just bindings`; update `web/src/shared/ipc` and the test mocks.
- Tests: a core read test where the plan's peers/files match the ranked candidates; a mapping test for
  left-outs; a mixed folder's per-track quality comes from the file, not the folder's tier.
- **Done when:** `just check` green; `ReleaseView` compiles in the web with no `covers` reads left.

### P3 — Page shell and tracklist truth

- Header: one primary action per state + `⋯`; strip; tracklist columns from the plan; timeline + failures move
  into a collapsed History; Remove joins `⋯`.
- The legacy `SourcesPanel.vue` stays behind the strip for this pass, so the page does not lose its sources
  surface before the pane exists. P4 replaces it (and `ComparisonView.vue`/`CandidatesTable.vue`).
- Tests: `ReleasePage.test.ts` rewritten around the strip, the primary action per state, and the row's
  quality/source; no duplicate "Review sources" affordance; `TrackRow` states no longer say "Top source".
- **Done when:** `just check`; the page renders from mocks; a 1280 screenshot replaces `tour-2-release.png`.

### P4 — Sources pane and cherry-pick

- Drawer (focus in/return, Escape, no scrim), summary + legend, source rows with one dot per track, the chevron
  folder with checkboxes, footer, *Download n*, *Reset to best*, *Take anyway*. Replace `SourcesPanel.vue`,
  `ComparisonView.vue` and `CandidatesTable.vue`.
- `download_picks` IPC command, bindings, mock; `SourceChanged` handling. The folder's available files start
  ticked so *Download n* is the only folder action.
- Tests (vitest): clicking a cell changes the footer and the payload; reset restores the plan; whole-release
  flag on the primary only; Show folder tick-all sends the same composition; the pane opens focused on the
  row that was clicked.
- Scenario (`crates/core/tests/scenarios/acquire.rs` or new `picks.rs`): choose the worse source for one
  track, queue, observe failover to the next source; confirm the history entry and the filed track.
- **Done when:** `just check` and the scenario green.

### P5 — Polish

- Narrow window, source-row keyboard navigation, empty/loading/error states, copy, reduced motion, dark/light.
- Rewrite the release rows in `rebuild/docs/2026-11-19-ui-audit.md` from "Skip (parity)" to the new verdicts;
  capture the screenshot set.
- **Done when:** `just check`, a scratch run against fakes, and the audit doc updated.

## Tests we expect to move

- `crates/domain/src/decide_tests.rs` (new input, enumeration), `crates/domain/src/acquire/tests.rs`.
- `crates/core/src/release/summary.rs` read tests and any `ReleaseDetail` literal.
- `web/src/features/release/ReleasePage.test.ts`, `candidate-text.test.ts`; new pane tests.
- `web/src/shared/ipc/bindings.ts` (generated), `web/src/app/testing.ts` mocks.
- `crates/core/tests/scenarios/acquire.rs` expectations if `download_tracks` is left untouched (it should be).

## Out of scope

- Downloading files a source holds that are not in the Discogs tracklist (extras, artwork). The pane reports
  the count; the plan ignores them.
- Aligning the list's Download with the page's plan (see open decisions).
- Reworking the release list, Needs-you lanes or the Transfers page.
- Docking the pane beside the tracklist; drawer first, measure later.

## Open decisions

1. **The list's Download stays one complete folder while the page's is best-per-track.** Recommended follow-up:
   make manual list actions per-track too, and keep `DownloadBest` for automation only. Deciding it now widens
   this pass into the list.
2. **Pane width/docking.** The drawer is 44rem; the tracklist needs ~640px at 1280. If the real window is
   usually wider, a docked two-column layout may read better than an overlay.
3. **`verified` policy on the page.** D6 includes fuzzy matches with a label. The alternative — exclude them
   until the user picks one explicitly — is safer but leaves albums stuck; confirm D6 during P4 review.
4. **Re-admitting a failed peer.** `rank_sources` hides a source once a transfer from it failed, and the plan
   follows that view. A "failed before, try again" row (with the failure and its age) would restore the engine's
   manual escape hatch without making the default plan guess; left out of this pass.
