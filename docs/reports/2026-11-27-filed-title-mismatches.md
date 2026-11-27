# Filed paths whose title and file name disagree — corpus audit 2026-11-27

Read-only audit of the committed corpus, run by the matcher ground-truth test over the live store snapshot.

## Numbers

- 6,597 filed paths in the store.
- **488** (7.4 %) do not verify against their stored title, across **174** releases.
- Of those pairs, **111** are a rotation: the filed file's name matches *another* title of the same release
  (the tracklist and the files are offset by one or more positions).
- **377** match no title of their release at all.

Examples:

| Filed file | Stored title | Release |
|---|---|---|
| `Scan 7 - Black Moon Rising/03 - Introducing Scan-7.flac` | `System Work` | Scan 7 — Black Moon Rising |
| `Scan 7 - Black Moon Rising/04 - System Work.flac` | `Introducing Scan-7` | same |
| `New Sector Movements - Download This/11 - Download This.flac` | `Show Dem (Our Time)` | New Sector Movements — Download This |
| `Solar House - Paradise EP/01 Paradise.flac` | `Angel` | Solar House — Paradise EP |
| `Boo Williams - Nuclear Transit EP/03-boo williams-tree of life (original mix).mp3` | `Teckno Drome` | Boo Williams — Trance Fusion |

## What it means

This is a **library data issue, not a matcher rule**. The 2026-11-22 title repair changed stored titles to the
Discogs titles but renamed only the files it retagged (1,254 of the repaired rows). Where the repaired title did
not match the file that was actually on disk — a shifted tracklist, a different pressing, a wrong version — the
store now says one title and the file says another. A second, smaller class is a genuinely different recording
(different mix or edit) filed under the track's title.

The corpus does not try to repair this. It records the 488 rows in
`crates/core/tests/fixtures/corpus/exceptions.json`, each with a reason and this audit as evidence, and the ratchet
test fails when a **new** mismatch appears or when an exception stops failing.

## Suggested follow-up (not done here)

A repair pass that, for each exception, compares the file's name against the release's tracklist (the same
alignment the title repair used) and either renames the file to the stored title or rewrites the title from the
file. The rows where the file is a different mix (`It's Love (Naked & Lovely Mix)` filed as
`It's Love (Joshua's Mo' Musique Vocal)`) should be resolved by hand, not by a rename.
