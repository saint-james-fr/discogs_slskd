---
date: 2026-11-26
topic: real-data-corpus-testing
---

# Real-data corpus testing for the rebuild

## What We're Building

A fixture-driven harness that plays the app against **your real library and real peer answers**, not against
names we invented. Three pieces:

1. **A committed corpus** — a one-time snapshot of the live store (titles, filed paths, sources), the Data
   on real folder/file names already in `docs/reports/`, and a randomized pass of real Soulseek searches whose
   raw answers are frozen into fixtures. Recorded once, sanitized, committed, never refreshed automatically.
2. **A declarative state catalog** — every journey declares its dimensions and allowed values (catalog linked or
   not, peer clean/suspect/locked/offline, library empty/partial/complete, engine up/down, volume mounted/or not…).
   The harness expands the **full cross-product of reachable states**, prunes combinations no sequence of inputs
   can produce, and dedupes equivalent states (an offline peer has no queue state).
3. **Generated cases, not hand-written ones** — one driver test per journey walks the generated cases through
   `World`, asserting the outcome, the refusal reason, and the invariants. Failures print the **decision trace**
   (ranked sources → coverage → verification → floor → chosen transfer), so a red test names the rule that fired
   instead of just "refused".

Correct answers come from **curated goldens + bulk invariants**: a human labels the tricky real shapes (expect
download / refuse + reason), and the whole corpus must always satisfy invariants. Bulk data finds shapes nobody
thought to label; invariants keep the bulk from freezing today's mistakes.

Scope is the **whole app surface**: every journey gets its matrix and its entry in a coverage manifest. The
manifest, not review, is what says the migration is complete.

## Why This Approach

This work exists because one real folder was refused by a rule the whole suite believed:

| What we had | Why it stayed green |
|---|---|
| Five `verified_match` tests | All point one way: short file name vs. catalog title. The inverse — a **title built from the file name**, longer than the artist-stripped key — never existed. |
| `FakePeer::sharing_album` | Generates `01 Paper Girl.flac`; every fake speaks our naming style, so peers were well-behaved in exactly the way that hid the bug. |
| `automatic_download_leaves_a_fuzzy_title_for_the_user` | Constructs a *length* mismatch and asserts `NothingToDownload` happened. It pinned the refusal, never the reason. |
| Discogs/slskd fixtures | Recorded payloads are real; the **content** (names, folder shapes, 1-file folders, WAVs) is invented. |

The gap is fixture realism, not assertion count. Real names are the expensive input; we already own some of them:

- `docs/reports/2026-11-22-title-repair-report.md` — 1,367 releases, 6,988 real folder + track names.
- `2026-11-22-consolidate-plan.md` / `-renamed.md` / `rekordbox-paths.csv` — 1,256 real old/new file paths.
- The live store — 19,508 tracks, 6,602 filed paths: `title` + `filed_path` is ground truth for the matcher.
- `rebuild/crates/core/tests/fixtures/{discogs,slskd}` — real recorded payload shapes to build on.

Alternatives considered:

- **Macro-generated tests** on the existing `World`: better nextest isolation, but thousands of compiled cases and
  macro-level debugging when a generated case fails. The driver loop localizes failures better.
- **Record-and-replay black box** on the scratch app: highest fidelity, slowest, and it can only say the app did
  something wrong, not which rule decided it.

## The Corpus

### Sources and capture

- A **read-only** snapshot of `com.darksoulseek.rebuild/app.db` (copied to a temp file first — the live store is
  never opened for writing) supplies releases, tracks, filed paths and source folders.
- The report files above supply the repaired-name cases and the rename history.
- **One randomized, stratified pass of real Soulseek searches**, run now and never repeated: 25 releases plus 10
  track queries, sampled across scope, decade, format and known-bad repair rows (seeded, reproducible), each one
  searched through the real engine, and the raw answer frozen (peer, directory, every file with
  size/extension/bitrate/depth/rate/length). Searches only — no transfers, no writes to the library.
- Everything lands committed under `crates/core/tests/fixtures/corpus/`, with a `MANIFEST.json`: capture date,
  slskd version, sampling seed, release ids and queries. Tests never read the live store, the network, or the
  user's disk.

### Layout

```
corpus/
  MANIFEST.json             # how this was captured; never edited by tests
  offers/                   # frozen search answers + what the app should do with each
  filed-ground-truth/       # title + filed_path pairs from the library: these must verify
  journeys/                 # per-journey case data not covered by offers (filing, retag, disk, engine)
  exceptions.json           # reviewed cases where reality is wrong and the app should refuse
```

An offer record is the whole fact, not a pointer:

```json
{
  "id": "pick-unlinked-artist-prefix",
  "source": "live-2026-11-26",
  "query": "le knight club santa claus",
  "catalog": null,
  "directory": "Vaporwave\\Le Knight Club\\Le Knight Club - Crydamoure- Waves I",
  "files": [
    {
      "path": "…\\Le Knight Club - Crydamoure- Waves I - 17 Santa Claus.wav",
      "size": 38899772, "extension": "wav",
      "bit_depth": 16, "sample_rate": 44100, "length_secs": 220
    }
  ],
  "expect": { "outcome": "queued", "transfers": 1, "reason": null }
}
```

### Sanitization and privacy

Peer names become `peer-01`, `peer-02`… (they are not needed to reproduce a decision); share-absolute prefixes are
stripped while the relative folder shape is kept (`Vaporwave\Le Knight Club\…`, because `guess_credit` reads it);
artist, title, release id and file names are kept — they are the point of the corpus. No tokens, keys or passwords
ever enter a fixture.

### Invariants over the whole corpus

1. **A filed track's own path verifies against its own title** (minus a reviewed exceptions list). This alone
   catches the class of bug that started this work, across 6,602 real files.
2. **An offer that covers the wanted track and whose file verifies is downloadable** — never refused by a
   heuristic on top of the same evidence.
3. **Every refusal carries exactly one `DownloadBlocked` reason**, and every reason variant is produced by at
   least one compiled test (enumeration, like the existing `Input` coverage test).
4. **No transfer is queued for a file that fails verification**, unless the user explicitly forced it.
5. **Nothing below the floor is queued** except through the "take anyway" input.
6. **Replay is deterministic**: same corpus + same state ⇒ same decision and same trace.

## The Catalog and the Matrix

Each journey declares dimensions with typed values and **constraints**; the generator expands the product and
removes combinations no input sequence can reach (engine down collapses peer/queue axes; a filed track has no
download decision). Equivalent states are canonicalized so the same behavior is not asserted twice.

The **full cross-product of reachable states is the contract**, not a sample. Two execution profiles keep it
usable:

- `just corpus` — the full product across every journey, in the dedicated slow suite (target: under 10 minutes,
  parallel nextest). This is the suite that proves the surface.
- `just check` — a deterministic, catalog-marked slice (one value per dimension, plus every curated golden and
  every invariant-breaking shape) so the commit gate stays fast. The slice is marked in data, never random.

A **coverage manifest** lists every journey, every `Input`, `JobPayload` and `Rejected` variant, and every catalog
dimension. A test asserts the manifest matches reality: a journey or variant with no corpus case **fails
`just check`**, exactly like a stale IPC binding — the same failure a mismatch in `bindings.ts` already causes.
That is what keeps "whole app surface" true a year from now.

## Key Decisions

- **Oracle**: curated goldens for tricky real shapes + invariants over the bulk; snapshots only for user-facing
  text. Bulk snapshots of current behavior rejected — they would have blessed the bug.
- **Scope**: whole app surface, tracked by the coverage manifest; every journey gets a matrix, rollout order is a
  planning detail, not a scope cut.
- **Matrix**: full cross-product, constraint-pruned to reachable states and deduped; complete run in `just corpus`,
  marked slice in `just check`.
- **Capture**: one committed snapshot plus one randomized real-search pass now; never refreshed automatically.
  Re-running is a deliberate, fenced command.
- **Harness**: JSONL fixtures + typed dimension catalog inside `dss-testkit`; one driver test per journey.
- **Instrumentation**: `World` grows a decision trace; generated-case failures print it, and the trace doubles as
  the explanation the UI could one day show.
- **Every bug report adds a gold case**; a refusal that cannot name its reason is a test failure by construction.
- **Capture volume**: 25 releases + 10 track searches, search-only. Enough to seed real shapes; more cases come
  from the committed reports and from every future bug report.
- **Full matrix runs locally** (`just corpus` at ticket end), not in CI; the corpus is hermetic, but the suite is
  deliberately slow and CI has no cache for it.
- **The manifest fails the gate**: missing coverage for a journey or enum variant is red, not a warning.

## Resolved Questions

- **How many real searches, and transfers?** 25 releases + 10 track searches, **search-only**. No transfers: they
  use bandwidth and disk and teach the matcher nothing the frozen answers do not.
- **Where does the full matrix run?** Locally, via `just corpus` at ticket end. Not CI, not per PR: hermetic but
  deliberately slow, and CI should not carry a 10-minute cache-heavy job for it.
- **Missing coverage: fail or warn?** Fail the gate. A journey or enum variant without corpus cases is a red
  `just check`, the same way a stale IPC binding is. During a migration that means an occasional red gate — the
  honest signal.

## Next Steps

→ `/workflows:plan` (Cursor) for the implementation plan: recorder, corpus loader, catalog/generator, decision
trace, matcher table, then the journey migration order in the coverage manifest.
