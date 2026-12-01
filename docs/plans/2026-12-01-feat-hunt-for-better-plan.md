# Hunt for better — complete releases, quality upgrades

**Status:** design / planning (2026-12-01)  
**Tracks:** reopen [`re-search-low-quality`](../../rebuild/docs/traceability.md) (dropped S3); closes release-page open question in [`2026-12-01-rebuild-release-page-brainstorm.md`](../brainstorms/2026-12-01-rebuild-release-page-brainstorm.md).

## Problem

Today a release is **complete** when every wanted track is **filed** (`wanted_missing == 0`). Hunting is defined only over **missing** tracks:

- `Input::HuntRelease` → `Rejected::NothingToHunt` when nothing is missing.
- `end_hunt_when_nothing_is_missing` ends any hunt as soon as the last gap is filed.
- `plan_gaps` / `best_picks` only queue downloads for `wanted_missing()`.

The release page still shows a **Hunt** tile on complete releases (brainstorm table: “Hunt (re-search)”), but the command fails with *“no wanted track is missing from the library.”* That mismatch is the bug; the user story behind it is valid: **I already have the album (e.g. MP3) and want Soulseek to keep looking for FLAC/WAV without pretending the album is incomplete.**

## User stories

1. **Album complete, format wrong.** Every track is filed as MP3 320; my floor is FLAC. I press **Hunt for better**, sources refresh, I get **Upgrade 8** when peers offer higher tiers, downloads replace the files I have.
2. **Album complete, one weak track.** Nine FLACs, one MP3; I upgrade only that track from the tracklist or sources pane.
3. **Stop without regret.** I stop upgrading; library stays as-is; sources I found remain; Auto does not resume upgrading unless I turned that on.
4. **No silent downgrades.** Automation never replaces a file with a worse tier; only explicit **Take anyway** crosses the floor (unchanged rule).

## Product principles (fit the rebuild)

| Principle | Implication |
|-----------|-------------|
| **Acquisition vs upgrade are different intents** | Do not overload `wanted_missing` or “unfile” tracks. Upgrade is a **hunt goal**, not “missing again.” |
| **The plan you see is the plan that runs** (D5) | Upgrade picks are computed in domain/read model with the same rank rules, plus **beats on-disk** |
| **Floor is still a gate** | Default upgrade plan uses above-floor sources only; **Take anyway** for below-floor upgrades stays explicit |
| **Complete stays complete** | Rollup `complete` remains true while upgrading; we add **activity** (hunting + upgrade), not a regression to `not_hunted` |
| **Filed means on disk** | Replacing a file is a **filing** policy (replace in place), not a second parallel ` (2)` copy unless the user chooses keep-both (later) |

## Experience (rebuild UI)

### Hunt metrics tile — two modes

| Release shape | Tile label | Action |
|---------------|------------|--------|
| Gaps remain (`filed < wanted`) | **Hunt** / **Hunting** | Today’s acquisition hunt (`hunt_release`) |
| **Complete** (`filed == wanted`, not skipped) | **Hunt for better** / **Hunting for better** | New command `hunt_for_better` |
| Skipped | hidden | unchanged |

Same play/pause control; **copy changes** so complete releases never call the acquisition hunter.

Optional first-run hint (one line under metrics, dismissible): *“Searches for copies better than what is already in your library.”*

### Status pill & activity line

| State | Pill |
|-------|------|
| `complete` + not hunting | **Complete** (unchanged) |
| `complete` + upgrade hunt | **Upgrading** (info tone) — or **Hunting for better** if we want one vocabulary |
| upgrade hunt + picks | same pill; hero primary becomes **Upgrade n** |

Activity line examples: *“Searching for better copies”*, *“3 tracks could upgrade to FLAC”* (from upgrade plan, not source coverage).

### Hero primary (`release-action.ts`)

Extend the state matrix:

| Situation | Primary |
|-----------|---------|
| Complete, upgrade hunt, `upgradePlan.picks.length > 0` | **Upgrade n** |
| Complete, upgrade hunt, only below-floor | **Take anyway** (reuse) |
| Complete, not hunting | none |
| (Acquisition rows unchanged) | … |

**Best quality** tile (today: best pick in gap plan only):

- While **complete**: show best **upgrade** available (first pick that beats on-disk), or **“Already at FLAC”** / em dash when nothing beats library.

### Tracklist

For filed tracks during upgrade hunt:

- **Quality** column: show **on-disk** quality (new read-model field), not folder tier from an old source.
- When a better pick exists: badge or subline **↑ FLAC available** (sources pane link).
- **Search now** on a filed track: allowed only in upgrade hunt → queues `TrackSearch` for that position (reuse P8 machinery).

### Sources pane

- Section label when complete: *“Compared to your library”* — mark cells where candidate file tier **beats** on-disk tier.
- **Download** / cherry-pick disabled for tracks with no upgrade pick; enabled where `beats_on_disk`.

### Errors

Remove the dead end: complete + **Hunt** must not surface `NothingToHunt`. Wrong command → impossible if tile routes correctly.

## Domain & engine

### 1. Hunt goal on the release

Add a discriminant (name TBD in code: `HuntGoal`):

```text
NotHunting
Acquisition { since }   // today’s HuntState::Hunting
Upgrade { since }       // new
```

Stored: extend `releases.hunt` column (e.g. `not_hunted | hunting | upgrading`) or pair `hunt` + `hunt_goal`. Migration + rollup refresh.

**Inputs**

- `Input::HuntRelease` — unchanged; refuses when `wanted_missing` empty (acquisition only).
- `Input::HuntForBetter` — new; refuses when no wanted filed tracks, or when already `Upgrade` hunting (noop/idempotent).
- `Input::StopHunt` — stops either goal; withdraws searches; sets `hunt_paused_at` (same as today).

**History**

- `History::UpgradeHuntStarted` / `UpgradeHuntEnded` / `UpgradeHuntStopped` (or reuse `HuntStarted` with goal in detail — prefer explicit for timeline clarity).

### 2. What “better” means

Pure function on read and in `decide`:

```text
on_disk_tier(track)  // from library path + probe/classify (see below)
beats_on_disk(candidate_file, track, rules) :=
  tier_order.rank(candidate.tier) < tier_order.rank(on_disk_tier(track))
  AND candidate passes existing S2 / verify rules
```

**Upgradeable track:** `wanted && filed && beats_on_disk possible` (at least one ranked source would beat on-disk, or we’re still searching — see plan).

**Upgrade hunt ends automatically when:** no upgradeable tracks remain **and** no queued track searches for upgrade — mirror `end_hunt_when_nothing_is_missing` as `end_upgrade_hunt_when_nothing_to_seek`.

Do **not** call `end_hunt_when_nothing_is_missing` for upgrade hunts (filed tracks must not end the hunt).

### 3. Search (P8) during upgrade

- `plan_search` / `search_finished`: for `Upgrade` goal, include **filed** tracks that are upgradeable or still waiting on P8 timers (same backoff as acquisition).
- Release search still runs first; track searches for positions where we don’t yet hold a beating source.
- Stale results when hunt stopped: unchanged.

### 4. Plan & download

New planner alongside `plan_gaps`:

- `plan_upgrades(release, rules, peers) -> UpgradePlan { picks, left_out }`
- Pick set = wanted **filed** tracks where best ranked file **beats on_disk** (same `best_picks` shape, different eligibility filter).
- `Input::DownloadBest` / `DownloadPicks` on a complete release in upgrade hunt → uses upgrade plan; rejects if not upgrading (clear `Rejected`).

**IPC:** `upgrade_plan` on `ReleaseView`; commands `hunt_for_better`, `download_upgrades` (or reuse `download_best` with goal-aware server).

### 5. Filing policy (replace)

When filing from an upgrade transfer and track already `Filed`:

- **Default (v1):** write new file to **same path** after successful S2 check; delete previous file at old path if different (library `file_into_library` today uses `SameTrack` retry semantics — align with **replace**, not ` (2)`, for upgrade transfers).
- Tag/metadata: re-run tag pass on new file.
- History: `History::TrackUpgraded { position, from_tier, to_tier }` optional.

Corpus axis `Existing::SecondSource` remains for **non-upgrade** accidental double downloads; upgrade path explicitly chooses **replace**.

### 6. On-disk tier (read path)

v1 without schema:

- On `ReleaseDetail` build, for each filed track with `filed_path`, classify tier from extension + `read_audio` (reuse `library::probe` + existing `QualityTier` rules). Cache in memory per request; optional later: persist `filed_tier` on tag enrichment pass.

Expose on `TrackRow`: `library_quality: string | null` (mirrors `fileQuality` for sources).

### 7. Auto

**Out of v1** (or settings flag default off): `AutoPlanner` must not call `HuntForBetter` on complete rows. Bulk “Hunt these” stays acquisition-only (`huntable` = missing + not hunted).

Later: setting *“Auto-upgrade complete releases below floor”* with cap/concurrency.

## Implementation phases

### Phase 1 — Domain core (no UI)

- `HuntGoal`, `Input::HuntForBetter`, history variants.
- `upgradeable_tracks()`, `plan_upgrades()`, `beats_on_disk()`.
- Adjust `end_hunt_*` guards, `plan_search`, hunting invariants (filed + upgrading may have `track.hunt`).
- Table tests in `domain`; scenario `complete_mp3_hunt_for_better_finds_flac`.

### Phase 2 — Acquire & library replace

- Upgrade download + file job uses **replace** filing.
- Extend corpus / scenario for MP3→FLAC replace in same album folder.
- `download_best` goal-aware.

### Phase 3 — API + IPC

- `hunt_for_better`, bindings, route parity.
- `ReleaseView.upgrade_plan`, `TrackRow.library_quality`, `release.upgrade_hunting: bool`.

### Phase 4 — Release page

- `ReleaseMetrics` label routing (complete → hunt for better).
- `release-action.ts` **Upgrade n**.
- Tracklist + sources pane “beats library” UX.
- Tests mirroring `ReleasePageActions.test.ts`.

### Phase 5 — Docs & traceability

- Restore trace row `re-search-low-quality` → **covered**.
- Help topic: “Hunt for better” under Hunting & quality.

## Test plan

| Layer | What |
|-------|------|
| Domain table | HuntForBetter on complete; refused on empty tracklist; upgrade plan picks only beating files; stop withdraws searches |
| Scenario | Hunt for better → release search → FLAC source → upgrade download → file replaced → upgrade hunt ends |
| Property | Never queue upgrade pick where `!beats_on_disk`; never auto-end acquisition hunt on filed while upgrade goal |
| Vue | Complete fixture: tile says “Hunt for better”; mutation calls `hunt_for_better`; primary “Upgrade 2” |

## Non-goals (v1)

- Auto-upgrade complete library in background.
- Upgrade **non-audio** attributes only (bit depth bump same tier — optional later: same tier but higher bit depth counts as “better”).
- Side-by-side keep both copies as default (use replace; `(2)` only if user explicitly picks “keep both” in a later setting).
- Re-open acquisition hunt on complete without upgrade intent (still `NothingToHunt`).

## Decisions to confirm before Phase 1

1. **Tile copy:** “Hunt for better” vs shorter “Upgrade hunt”.
2. **End condition:** auto-stop when no upgrade picks and P8 exhausted per track, vs hunt until user stops (recommend: **auto-stop** when nothing left to seek, like acquisition complete).
3. **Replace default:** always replace on upgrade download (recommended) vs ask once per release.

## References

- `rebuild/crates/domain/src/decide.rs` — `hunt`, `end_hunt_when_nothing_is_missing`
- `rebuild/crates/domain/src/acquire.rs` — `plan_gaps`, `best_picks`, filing
- `rebuild/crates/domain/src/search/rank.rs` — `TierOrder`, `RankRules`
- `rebuild/web/src/features/release/ReleaseMetrics.vue` — hunt tile
- `rebuild/docs/traceability.md` — `re-search-low-quality`, second-source after complete deferred