# Fix: imported releases never get their real Discogs tracklist

**Status:** planned
**Scope:** `rebuild/` only. The legacy Node app is not touched.

## The report

Releases imported from the old app show no usable tracklist in the rebuild: titles are the ones
guessed from file names (`01 Something.flac` → `Something`), and the real Discogs titles never arrive.

## Root cause

`crates/core/src/legacy.rs:778`

```rust
built.tracklist_fetched = !built.tracks.is_empty();
```

The import derives a tracklist from file names (`track_from_path`), then sets `tracklist_fetched = true`.
Every consumer of that flag then treats the release as already having Discogs' tracklist:

- `Fetches::Missing` (`collection/sync.rs:104`) selects `WHERE tracklist_fetched = 0`, so the launch-time
  catch-up in `settings::on_launch` skips these releases forever.
- `needs_you.rs:97` requires the flag, so gap rules read a guessed tracklist as authoritative.

Nothing re-fetches, so the guessed names persist.

## Why the flag is set at all

`Release::check_invariants()` (`domain/src/release.rs:287`) forbids the state we actually want:

```rust
if !self.tracklist_fetched && !self.tracks.is_empty() {
    return Err(InvariantViolation::TracksWithoutTracklist);
}
```

The import must choose: drop the guessed tracks, or claim the tracklist was fetched. It claims.

## The fix (option C, chosen)

Queue a full refetch once, after the import commits — in `App::import_from`, not in `import_into`.

`import_into` is synchronous and takes a `&mut Connection`, so it has no `App` to queue jobs on (and jobs
must be enqueued in the same place the rest of the app enqueues them, through the writer). `import_from`
already runs the steps in order, so it is the right level:

```rust
// crates/core/src/legacy.rs, inside App::import_from, after import_legacy returns
let imported = self.import_legacy(legacy).await?;
// The imported tracks were guessed from file names, and the import has to claim that is the tracklist to
// satisfy the domain invariant. Ask for every tracklist once so Discogs' real titles replace the guesses;
// `decide::fetch` keeps each filed track's outcome and path. Idempotent, so a second import is harmless.
self.queue_fetches(Fetches::All, Origin::Background).await?;
```

`queue_fetches` is already a method on `App` (`settings/mod.rs:72`, `impl App`), which is where
`on_launch` calls it — so no new accessor is needed.

### Why this is safe

`domain/src/decide.rs:175-217` (`fetch`):

- an incoming position that matches an existing track copies `title` and `duration` and keeps
  `outcome`, `wanted`, `hunt`, `retry` via `..existing.clone()` — filed paths survive;
- an incoming position with no local track is added as `Missing`, `wanted: true`;
- a local track with no incoming position is **kept** when filed or transferring, removed otherwise.

### Cost

One release request per imported release at Discogs' 60/min: ~2029 releases ≈ 34 minutes, in the
background job queue, resumable (jobs are durable and idempotent).

## Tests

- `crates/core/tests/legacy_import.rs`: after an import of a release whose files are numeric, assert a
  `FetchRelease` job is enqueued for it (the current test set never pinned `tracklist_fetched`, which is
  how this shipped).
- A `scenarios/legacy.rs` (or the existing legacy scenario) case: import → run the fetch → the guessed
  title is replaced and the filed track keeps its path and outcome.

## Known limitation (accepted)

`tracklist_fetched` remains semantically wrong for imported rows: it means "we have a list", not
"Discogs sent one". This is unchanged by the fix and is why a release whose fetch fails stays wrong with
no marker. Follow-up if the state should be honest: add `tracks_guessed: bool` to `Release`, relax
`TracksWithoutTracklist` for it, and use it in the release summary.

## Out of scope

- The legacy Node app (`src/`): its own tracklist work is unrelated and will be deleted at cut-over (M6-U8).
- `Fetches::All` on a full sync already exists; this only calls it once at import.
