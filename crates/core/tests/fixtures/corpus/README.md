# The real-data corpus

Tests that run against this directory assert **behavior on data that really exists**, not on names we invented.
The corpus is frozen: it was captured once, reviewed, and committed. Nothing here is refreshed automatically, and
no test reads the live store, the network or the user's disk.

`MANIFEST.json` is the provenance: capture date (`2026-11-27`), slskd version (`0.26.2.0`), the sampling seed, and
the counts. The sample is deterministic for a given store and seed; re-running the recorder with the same seed
reproduces the same release and track queries.

## What is here

| File | What it holds |
|------|---------------|
| `offers/live.jsonl` | One line per real peer offer: 2,864 offers from 2,127 peers and 14,098 files, across 25 release searches and 10 track searches. The peer is `peer-NN` (never a real username); the folder, artist, title and file names are real. |
| `offers/curated.jsonl` | Real offers with a **reviewed expectation** (`expect`): the Le Knight Club single-WAV pick is the case that started this corpus. |
| `filed-ground-truth.jsonl` | 6,597 `title` ↔ `filed_path` pairs from the library, paths relative to the library root. This is matcher ground truth. |
| `exceptions.json` | The 420 filed paths whose stored title does not verify against the file after the 2026-11-27 repair (the 2026-11-27 repair; the in-app Library → Health page now runs the same audit). They are the manual-review residue: partial folders, different pressings, wrong recordings. Each carries a reason and its evidence. |

## The tests

`crates/core/tests/corpus_matcher.rs` checks three promises:

1. **Every captured folder verifies against its own file names.** The title a pick derives from a file must match
   the file; this is the manual-pick shape that a hand-made fixture never exercised.
2. **The filed ratchet.** Every filed path verifies against its stored title, minus the reviewed exceptions (420 after the 2026-11-27 repair, from 488). A new
   mismatch is red; an exception that stops failing (or leaves the corpus) is red too, so the list cannot collect
   silent passes.
3. **Every captured search still offers at least one folder**, and curated offers do what their expectation says.

`crates/core/tests/corpus_lookup.rs` is the search page's matrix (release/track mode × online, artist-only,
offline, nonsense, silenced-then-fallback, size-suspect × engine up/down). `corpus_transfers.rs` is every failure
slskd can report × another real source or none, asserting failover against real remote paths and peer signals.
`corpus_filing.rs` files three real downloaded names (a FLAC album track, an MP3 album track, the single WAV) against
a file-name credit and a Discogs catalog credit, with a free, a retried and a second-source destination: the same
track must not duplicate on a retry, and a second copy gets the clash suffix. `corpus_engine.rs` plans every install state (fresh, onboarding before Soulseek, bundled, external) and checks the
ports, account and keychain key the supervisor would use. `corpus_settings.rs` crosses folder validation with the
quality floor, and asserts the property that no keychain value ever reaches the settings table or the view handed to
the webview. `corpus_auto.rs` crosses the two auto switches with healthy, disk-full and volume-offline over a page holding one
release per status (including the wantlist and manual rows the stages never feed). `corpus_coverage.rs` reads
`coverage.json`: a journey without cases, a deferred journey without a reason, or a
refusal reason the domain can produce but the manifest does not name is red.

`crates/core/tests/corpus_download.rs` is the generated download matrix: the curated offers crossed with the
declared axes — unlinked or linked to the sampled catalog (`catalogs.jsonl`, real tracklists and durations), and an
open or WAV-only quality floor. The product is exhaustive; a combination no input sequence reaches (a track-mode
search has no release-wide link; a link with no captured catalog) is skipped with its reason, not silently. A
failing case prints the ranked candidates with their coverage, verification and floor verdict.

## Adding a case

1. Prefer a captured offer. Copy its line into `offers/curated.jsonl` with a new `search` id and an `expect`
   (`queued` with a transfer count, or `refused` with a substring of the refusal message).
2. Add a state dimension to the catalog instead when the new case is a state, not a shape.
3. Never edit `offers/live.jsonl` by hand, never add a real peer username, an absolute path or a secret.
4. Run `cargo nextest run -p dss-core --test corpus_matcher`.

## Re-recording

The recorder is `crates/core/examples/record_corpus.rs`, fenced behind `DSS_RECORD_CORPUS=1` and `--confirm`, and
kept out of every check. It reads a read-only copy of the store and searches through the real slskd the user
authorized. Re-run only as a deliberate, reviewed act, and commit the result with a new `MANIFEST.json`.
