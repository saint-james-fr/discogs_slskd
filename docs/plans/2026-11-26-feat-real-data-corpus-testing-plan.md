---
title: Real-data corpus testing - Plan
type: feat
date: 2026-11-26
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
execution: code
origin: docs/brainstorms/2026-11-26-real-data-corpus-testing-brainstorm.md
---

# Real-data corpus testing - Plan

## Goal Capsule

**Objective :** The app's matching, ranking and download decisions are exercised against the library and peer
answers that actually exist, not against names we invented, so a correct folder cannot be refused by a heuristic
the suite never questioned.

**Means :** A committed corpus (one-time snapshot + one randomized real-search pass + the repo's own repair
reports and filed paths), a declarative state catalog that generates the full cross-product of reachable states
per journey, generated `World` cases with a decision trace, and a coverage manifest that fails the gate when a
journey or enum variant has no case.

**Authority :** The Requirements govern behavior; the KTDs govern mechanism; the corpus manifest governs how much
of the surface is covered.

**Stop :** A live read in a test; a real transfer during capture; a snapshot of current behavior used as an oracle;
a fixture containing a secret or a peer's real username.

## Product Contract

### Summary

The rebuild's tests are green largely because every fake speaks our naming style. One real manual pick
(`Le Knight Club - Crydamoure- Waves I`, file `… - 17 Santa Claus.wav`, WAV, 220 s) was refused by
`verified_match` because the title derived from the file name kept the artist prefix while the file key stripped
it. Five `verified_match` tests existed; every one pointed the other way. The fix landed, but nothing in the suite
would have caught it, and the same blind spot exists for every journey.

This plan replaces invented inputs with a real corpus, and replaces "the test asserts something" with generated
coverage over a declared state space, so shape mistakes surface on their own.

### Problem Frame

| Layer | What it assumes today | Why the bug stayed invisible |
|---|---|---|
| `verified_match` tests | file name shorter than the catalog title | the inverse (title built from the file name) never existed |
| `FakePeer` | `01 Paper Girl.flac` in `Music\Artist\Album` | peers never repeat the artist/album in the file name |
| scenario assertions | "refused" is enough | `automatic_download_leaves_a_fuzzy_title_for_the_user` pins the variant, not the reason |
| fixtures | recorded payloads, invented content | no real folder names, no 1-file folders, no WAV with real lengths |
| coverage | every `Input` appears in a table | every *shape* does not |

The corpus inputs already exist in the repository and on the machine:

- `docs/reports/2026-11-22-title-repair-report.md` — 1,367 releases, 6,988 real folder and track names.
- `2026-11-22-consolidate-plan.md`, `-renamed.md`, `2026-11-22-rekordbox-paths.csv` — 1,256 real file paths,
  old and new.
- The live store — 19,508 tracks / 6,602 filed: `title` + `filed_path` is matcher ground truth.
- `crates/core/tests/fixtures/{discogs,slskd}` — real recorded payload shapes.

### Requirements

**Corpus**

- R1. Every test input that depends on naming comes from the committed corpus or from a builder — never from a
  fixture invented at the call site.
- R2. The corpus records its provenance (`MANIFEST.json`: capture date, slskd version, sampling seed, release ids,
  queries) and is never read from the live store, the network or the user's disk at test time.
- R3. The one-time capture reads the store **read-only** (a copy), makes **searches only**, and contains no
  transfers, no writes to `data/`, no secrets, and no real peer usernames.
- R4. A filed track's own `filed_path` verifies against its own `title`; deviations are an explicit, reviewed
  exceptions list, not silent passes.
- R5. Every bug report adds at least one gold case under `corpus/offers/` or the journey it belongs to.

**Matrix**

- R6. Each journey declares its state dimensions and allowed values as data; the generator expands the **full
  cross-product** and prunes only combinations that no input sequence can reach.
- R7. Equivalent states are canonicalized, and a pruned class carries its reason, so a removed combination is a
  reviewed decision rather than a missing case.
- R8. The full product runs in `just corpus`; `just check` runs a deterministic, catalog-marked slice plus every
  curated golden and every case marked as an invariant breaker.
- R9. A journey, `Input`, `JobPayload` or `Refusal reason` without at least one case fails `just check` through the
  coverage manifest.
- R10. A failing generated case prints the case, the state, and the decision trace (ranked sources → coverage →
  verification → floor → chosen transfer / refusal reason).

**Closure**

- R11. The original regression is reproducible from the corpus alone: deleting the `title_key` fix makes the
  NullJackal case fail.
- R12. No test in the corpus suites uses wall-clock time, sleeps, or real I/O; the rules of `AGENTS.md` still hold.

### Scope Boundaries

- In: every journey in the app surface, each with a catalog entry and its matrix; the download journey is migrated
  first because it is the one that failed.
- In: the matcher/ranking corpus, filed ground truth, curated goldens, invariants, coverage manifest, decision
  trace, one-time recorder and its fenced command.
- Out: a recurring live-drift suite (the corpus is frozen by design); real transfers during capture; UI snapshot
  testing; performance budgets beyond `just corpus` staying under its cap.
- Out: rewriting existing hand-written scenario tests that already pin a rule — they stay; the corpus adds the
  reality layer around them.

### Success Criteria

- `just corpus` runs the full reachable product for every journey in the manifest and is green under 10 minutes.
- `just check` is green and slower by no more than a few seconds for the gate slice.
- The filed-ground-truth ratchet passes on the live snapshot, with a reviewed exception list of zero or more
  documented rows.
- Deleting `title_key` (or the `DownloadBlocked` reasons) turns the corpus red.
- Adding a new `Input`, `JobPayload` or refusal reason fails the gate until it is covered.

### Key Decisions

- **Curated goldens + bulk invariants**, not bulk snapshots: snapshots would have blessed the bug.
- **Whole app surface** in scope, tracked by the manifest; rollout order is planning, not scope.
- **Full cross-product of reachable states**, with the full run local-only in `just corpus`.
- **One committed snapshot + one randomized real-search pass**, search-only, never repeated.
- **Fixtures + catalog in `dss-testkit`**, JSONL under `crates/core/tests/fixtures/corpus/`.
- **Manifest failures are red**, like a stale IPC binding.

## Planning Contract

### Key Technical Decisions

- **KTD1 — Corpus lives in `crates/testkit`, data in `crates/core/tests/fixtures/corpus/`.** `dss-testkit` is
  already the home of `World` and the fakes and is dev-only, so the loader and generator add no production
  surface. Tests reach the data through `dss_testkit::corpus::load()`, which resolves the path from the testkit
  manifest dir.
- **KTD2 — JSONL, one fact per line, typed on load.** Offers, filed ground truth and journey cases are separate
  files; serde types in `corpus/` reject unknown fields, so a typo fails loudly. `MANIFEST.json` and
  `exceptions.json` are hand-reviewed, not generated at test time.
- **KTD3 — The catalog is Rust data, not YAML.** Dimensions, values, constraints and case expectations are typed
  `const` data in `crates/testkit/src/corpus/catalog.rs`, so the compiler catches a dimension a journey does not
  declare. The generator (plain function, no macro) expands the product, applies `Constraint`s
  (`when = value ⇒ skip dimensions`), canonicalizes equivalent states, and yields deterministic case ids
  (`journey/dim=value/...`).
- **KTD4 — Two profiles, one product.** `DSS_CORPUS=gate|full` selects the slice; the slice is declared in the
  catalog (`gate: bool` per value plus `always` cases), never sampled randomly. `just corpus` runs `full`.
- **KTD5 — Decision trace behind the `testing` feature.** `domain::decide` stays pure; a
  `#[cfg(any(test, feature = "testing"))]` trace records, per candidate, `rank`, `coverage`, `verified` +
  `MatchProblem`, `below_floor`, and the pick/refusal reason. Production compiles it out; `World` exposes it and
  the generated-case driver prints it on failure.
- **KTD6 — The recorder is an example, fenced, and never in the app.** `crates/core/examples/record_corpus.rs`
  copies the live store to a temp file, samples deterministically, searches through the real `HttpSlskd`, and
  writes fixtures. It refuses to run unless `DSS_RECORD_CORPUS=1` and `--confirm` are present, takes
  `DSS_SLSKD_URL` / `DSS_SLSKD_API_KEY` from the environment, and is not part of any check.
- **KTD7 — Ground truth is a ratchet, not a pass.** `filed-ground-truth` asserts the failure set equals
  `exceptions.json` exactly: a new failure is red, a fixed one is red until its exception is removed. Each
  exception carries `reason` and `evidence` (release id / reviewed note).
- **KTD8 — Coverage is an exhaustive match.** `corpus/coverage.json` lists journeys, dimensions, `Input`,
  `JobPayload` and refusal variants. `corpus_coverage.rs` matches each enum with no wildcard, so adding a variant
  is a compile error until it is added to the manifest, and the manifest is red until a case exists.

### Assumptions

- The 6,602 filed paths in the snapshot are mostly correct recordings; the exceptions list handles the rest.
- One 25-release + 10-track search capture is enough seed variety for shapes; the reports cover the repaired and
  renamed extremes.
- The reachable-product size stays manageable once constraints collapse dependent axes; if not, journeys are split
  into separately partitioned suites (`just corpus <journey>`) before the 10-minute cap is raised.
- `World` can already arrange every download-path state; the other journeys reuse existing fakes
  (`FakeLibrary`, volume probes, engine supervisor fakes) rather than new infrastructure.

### Technical Design

```
crates/testkit/src/corpus/
  mod.rs          load(), MANIFEST verification, typed records
  catalog.rs      Dimension, Value, Constraint, Journey, profiles, generation
  trace.rs        DecisionTrace view + pretty failure output
  sanction.rs     invariant helpers (filed ground truth, reason uniqueness)
crates/core/tests/
  fixtures/corpus/
    MANIFEST.json
    offers/*.jsonl
    filed-ground-truth.jsonl
    journeys/*.jsonl
    exceptions.json
  corpus_matcher.rs       pure matcher + coverage invariants (fast, every check)
  corpus_download.rs      the download journey matrix (gate slice / full)
  corpus_<journey>.rs     one per journey as it is migrated
  corpus_coverage.rs      manifest vs enums (the gate that keeps the surface honest)
```

A generated case is a state patch plus one action and an expectation:

```rust
Case {
    id: "download/unlinked=artist-prefix/peer=clean/library=empty",
    arrange: Arrangement { release: FromCorpus("pick-unlinked-artist-prefix"), library: Empty, peers: [Clean] },
    act: Action::DownloadBest,
    expect: Expect::Queued { transfers: 1 },
    invariants: &[Invariant::ReasonUnique, Invariant::NotBelowFloor],
}
```

## Implementation Units

### U1. Snapshot and the one-time real-search capture

- [ ] `record_corpus` example: store copy, stratified deterministic sample (25 releases, 10 track queries, seed in
      `MANIFEST.json`), `HttpSlskd` searches, raw answer serialization, sanitization (peer `peer-NN`, share root
      stripped, absolute path removed), manifest write.
- [ ] Fenced command `just record-corpus` that documents the env and `--confirm` requirements.
- [ ] Commit the produced `offers/*.jsonl` and `MANIFEST.json`; nothing else from the capture.
- Tests: none over live I/O. A dry-run unit test covers sampling determinism and sanitization on a synthetic store
  fixture.
- Done: 35 offers committed, manifest complete, `grep` shows no username, secret or absolute library path.

### U2. Corpus loader, matcher table, filed ground truth

- [ ] `dss_testkit::corpus` types + `load()`; unknown-field rejection.
- [ ] `corpus_matcher.rs`: every offer's (path, title, artist, lengths) through `verified_match` and
      `cover_tracklist` with the curated expectation; includes the NullJackal case (queued).
- [ ] `filed-ground-truth.jsonl` from the snapshot (title, artist, path, lengths) with the ratchet test and an empty
      or reviewed `exceptions.json`.
- [ ] Invariant: every offer that covers and verifies is downloadable — the assertion the old suite lacked.
- Done: deleting `title_key` turns `corpus_matcher` red; the ratchet reports zero unexplained failures.

### U3. Decision trace

- [ ] Add the `testing`-gated trace to `acquire::best_picks`/`queue_mix`; `decide` keeps its signature.
- [ ] `World::decide_traced` (testing only) and the driver's failure printer.
- [ ] Assert the trace on a handful of curated cases (which candidate was skipped and why).
- Done: a forced wrong expectation prints rank/coverage/verified/reason for each candidate.

### U4. Catalog, generator, download journey matrix

- [ ] `catalog.rs`: dimensions (catalog linked/unlinked, folder shape, file tier/length, peer state, library state,
      engine, volume), constraints, gate/full profiles.
- [ ] `corpus_download.rs`: generate, arrange through `World`, act, assert expectation + invariants.
- [ ] Refusal-reason coverage: one case per `DownloadBlocked` variant, and the trace must agree with the reason.
- [ ] Measure the full product; record case count and runtime in the manifest.
- Done: `just corpus` green under the cap; `just check` slice green; removing the fix reproduces the ticket.

### U5. Migrate the remaining journeys

- [ ] One unit of work per journey group, each with catalog + driver + goldens: offer/search/ranking; hunt &
      auto-plan; needs-you & next action; transfer failover & retries; extraction, filing, tags/rename; library
      disk/volume/guard; engine supervisor/restart; settings/diagnostics/statistics; onboarding/legacy import
      (store + legacy layers keep their existing real-SQLite tests).
- [ ] Each journey adds its entry to `coverage.json`; the manifest test is red until it exists.
- Done: every journey in the manifest has a matrix, the full run is green, and the coverage test passes.

### U6. Gate wiring and documentation

- [ ] `just corpus` recipe; `just check` runs `corpus_coverage.rs` + the gate slice.
- [ ] `crates/core/tests/fixtures/corpus/README.md`: provenance, how to add a gold case, how to review exceptions.
- [ ] Update `rebuild/AGENTS.md` ("a bug report gains a corpus case"; "a refusal reason with no case fails the
      gate") and the testing brainstorm's layer diagram.
- Done: a fresh clone runs `just check` and `just corpus` with no live access.

## Verification Contract

- `just check` — existing gate plus the corpus gate slice and the manifest test; budget: +5 s.
- `just corpus` — full reachable product for every journey; budget: under 10 minutes, locally.
- Negative checks (do once, then rely on the suite): delete `title_key` → `corpus_matcher` red; delete a
  `DownloadBlocked` variant's case → manifest red; break `filed-ground-truth` with a deliberately wrong path →
  ratchet red.
- `cargo mutants` on `crates/domain` occasionally, as the existing testing brainstorm already prescribes.

## Definition of Done

- Corpus committed (offers, filed ground truth, journey cases, manifest, reviewed exceptions) and reproducible
  from the manifest without live access.
- Matcher table, filed ratchet, and every journey's full reachable-product matrix green.
- Decision traces explain every refusal in a failing generated case.
- The coverage manifest fails `just check` for an uncovered journey or enum variant.
- The original ticket is reproducible from the corpus alone.
- `rebuild/AGENTS.md` and the corpus README describe the workflow for adding cases and refreshing nothing.

## Risks

- **Product size.** The reachable product may still be large for multi-axis journeys; mitigate with per-journey
  partitioning, canonicalization, and measuring case count in the manifest before raising the cap.
- **Curated labels can be wrong.** Every golden cites its evidence (release id, review note); a wrong label is a
  review failure, not a test failure, so the exception/golden files are small and reviewed.
- **Ratchet abuse.** Exceptions carry a reason and evidence; a blanket skip is rejected by the loader.
- **Frozen peer reality.** The capture is a snapshot; naming drift in the wild is covered by new bug reports and
  the report corpora, not by a live suite (a deliberate trade).
- **Gate erosion.** The manifest keeps "whole surface" honest, but the team must not disable it to land a journey;
  a journey without a matrix is the same red as a stale binding.

## Appendix

Capture (once, from `rebuild/`):

```bash
DSS_RECORD_CORPUS=1 DSS_SLSKD_URL=… DSS_SLSKD_API_KEY=… \
  cargo run -q -p dss-core --example record_corpus -- --store ~/Library/Application\ Support/com.darksoulseek.rebuild/app.db --confirm
```

Suites:

```bash
just check      # gate + corpus slice + coverage manifest
just corpus     # full reachable product, every journey
```

Adding a bug report's case:

1. Put the real folder/search answer in `corpus/offers/` (or the journey's JSONL) with its `expect`.
2. Add one line to the journey's catalog if it introduces a new shape.
3. Run `just corpus`; the failing case must name its rule.

## Implementation Status (2026-11-27)

All units are landed on `migrate_to_rust`, with the gate green at each boundary.

- **U1 — recorder and capture.** `crates/core/examples/record_corpus.rs` (fenced behind `DSS_RECORD_CORPUS=1` and
  `--confirm`) made one pass: 25 release + 10 track searches through the bundled slskd, yielding **2,864 real peer
  offers, 2,127 peers, 14,098 files**, plus **6,597** library `title`/`filed_path` pairs and 30 real tracklists.
  Peers are `peer-NN`; no username, absolute path or secret is in a fixture.
- **U2 — loader, matcher table, filed ratchet.** `dss_testkit::corpus` loads every file typed; `corpus_matcher.rs`
  asserts every offered file verifies against its own name (the original ticket's shape is in the bulk corpus), the
  filed ratchet over 6,597 rows, and that every captured search still offers a folder. The ratchet exposed **488
  pre-existing title/file mismatches** (7.4 %); they are a reviewed baseline in `exceptions.json`, with
  `docs/reports/2026-11-27-filed-title-mismatches.md`.
- **U3 — decision trace.** The trace is `dss_testkit::corpus::explain_download` over the release page's
  `ReleaseDetail` (peer, tier, coverage, per-track verification, floor), printed by every failing generated case.
  This differs from the planned `testing`-feature trace inside `decide`: same information, **no production
  surface**. The deviation is deliberate; the pure matcher is pinned separately by the corpus.
- **U4/U5 — generated matrices.** All eleven journeys in `coverage.json` are `matrix`; no deferred entries:

  | journey | cases |
  |---|---|
  | matcher / filed-ratchet | 5 tests / 6,597 paths |
  | download | 16 |
  | lookup | 14 |
  | transfers | 18 |
  | hunt-auto | 12 |
  | needs-you | 14 |
  | filing | 15 |
  | disk | 5 |
  | engine | 4 |
  | settings | 9 |

  Reachability constraints are declared and documented per matrix (track mode has no release-wide link; a link
  needs a captured catalog and a covering folder; a remount needs a disk that was never full).
- **U6 — gate.** `just corpus` runs every corpus suite; `just check` already includes them through nextest. The
  whole product runs in well under a second, so the planned gate/full split is deferred until a matrix outgrows
  the budget. `corpus_coverage.rs` fails the gate when a journey loses its cases, a deferred journey lacks a
  reason, or a `DownloadBlocked` variant the domain can produce is not in the manifest.

**Evidence that the harness catches the class it was built for:** `corpus_matcher` is red when the `title_key`
line from the original fix is removed, and green on the committed real data; `just check` is green on the branch.
