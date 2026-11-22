# Relink helper

A one-page tool for the 386 tracks that were filed before 22/11 22:35 and are marked `missing` now. It reads
the old paths from the pre-reconciliation backup, proposes the file inside the library for each one, and lets
you accept, skip or paste a path. **Nothing is written to the store until you click Apply.**

Plain Python 3 + one HTML file, no dependencies.

## Run it

Quit the app first: Apply writes the store directly.

```bash
# read-only report only
python3 rebuild/scripts/relink/server.py --report-only

# the page
python3 rebuild/scripts/relink/server.py
# open http://127.0.0.1:8765/
```

Defaults point at:

- store: `~/Library/Application Support/com.darksoulseek.rebuild/app.db`
- old paths: `…/app.db.bak-dupes-20261122-223501`
- library: `/Volumes/storage/darksoulseek/library`

Override with `--db`, `--before`, `--library`, `--port`, `--state`, `--report`.

## What the four groups mean

- **Proposed (high confidence)** — one file matches the track, uses a folder for the same release, and no
  other track owns it. `Accept suggested` takes these; review them first.
- **Needs a choice** — candidates exist but the score is lower, the old filename disagrees with the repaired
  title, or two files compete. Pick one or skip.
- **Already filed under a sibling release** — the file is already `tracks.filed_path` of another track. This is
  a duplicate row/release, not a relink: link it and two tracks point at one file. Review those as duplicates.
  The page refuses to accept them.
- **No candidate** — no file in the library matches. Usually a folder that was renamed beyond recognition or
  files that are genuinely gone. Skip them; the hunt can fetch them again.

## Decisions and resuming

Every Accept/Skip is written to `relink-state.json` immediately. Close the tab, stop the server, start it
again: the decisions are still there. `Apply` only writes paths (`tracks.filed_path`, `outcome`, `filed_file_id`,
`tagged_at`/`tagged_size`) and recomputes the release counters. It does not move, rename, tag or delete a file,
and it takes a `app.db.bak-relink-<stamp>` backup first.

`relink-report.md` is the read-only snapshot; `relink-applied-<stamp>.json` records what one Apply changed.
Both are ignored by git.

## Known limits

- It only repairs paths. It does not merge duplicate releases; that is what the "already filed" group is for.
- It matches on names and the old path, not on audio duration. A manual path is always the last word.
- It assumes the app is not running. Start it with the app closed.

## Let Jev resolve the bulk

`jev_resolve.py` asks Jev one `choice` question per undecided row: *which candidate file is the audio of
this track?* The option labels carry the already-filed owner when there is one. Code applies the truth table:

- unowned file, confidence ≥ 0.75 → **Accept**
- file already filed under another release, same title, ≥ 0.60 → **Skip (duplicate release)**
- file already filed in this release → **Skip (duplicate position; needs a move/review)**
- Jev says no file, ≥ 0.70 → **Skip (no file)**
- no candidates → **Skip (no file)**
- anything less confident → **leave for you**

It posts decisions to the running page; it never writes the store. `Apply` is still the only write, so you
can review or clear any row first. Your own Accept/Skip decisions are never overwritten.

```bash
python3 jev_resolve.py --dry-run          # ask and write jev-report.md only
python3 jev_resolve.py                    # post the decisions to the running page
python3 jev_resolve.py --only-release 336 # one release
```

The key comes from `TYPESAFE_API_KEY` (or the repo `.env`). Only release/track names, library filenames,
candidate names/folders and owner positions are sent; no audio is uploaded.

**What "already filed under release 703" means:** the track exists, but it is already the `filed_path` of
another track. Release 336 is a duplicate of 703 (*The First Phase*); linking it again would point two tracks
at one file. The page says *skip this release* instead. That group is duplicate-release review, not relinking.
