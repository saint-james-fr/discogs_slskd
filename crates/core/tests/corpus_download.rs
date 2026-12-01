//! The download journey's generated matrix: real curated offers under every reachable arrangement.
//!
//! The axes are declared below and the product is exhaustive — no hand-picked case list. A combination no input
//! sequence can reach is skipped with its reason (a track-mode search never carries a release-wide catalog link; a
//! link needs a Discogs id, a captured tracklist, and a folder that holds at least one catalog track). The
//! download journey is the one that failed in production, so its matrix lands first; the other journeys follow the
//! same shape.

use std::collections::BTreeMap;
use std::time::Duration;

use domain::QualityTier;
use domain::lookup::CatalogLink;
use domain::search::{cover_tracklist, verified_match};
use dss_core::release::ReleaseDetail;
use dss_core::settings::Preferences;
use dss_testkit::World;
use dss_testkit::corpus::{self, CatalogRecord, OfferRecord, explain_download};

/// Whether the search was linked to the Discogs release the offer was found for.
#[derive(Debug, Clone, PartialEq, Eq)]
enum CatalogChoice {
    None,
    Linked(CatalogRecord),
}

/// The quality floor: open, or WAV-only (the strictest setting the tier order allows).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Floor {
    Open,
    WavOnly,
}

/// What the app must do for one arrangement.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Expect {
    Queued(usize),
    Refused(String),
    /// The size check hides every file before the folder is offered.
    Hidden,
}

#[derive(Debug, Clone)]
struct Case {
    offer: OfferRecord,
    catalog: CatalogChoice,
    floor: Floor,
}

impl Case {
    fn id(&self) -> String {
        let catalog = match self.catalog {
            CatalogChoice::None => "unlinked",
            CatalogChoice::Linked(_) => "linked",
        };
        let floor = match self.floor {
            Floor::Open => "open",
            Floor::WavOnly => "wav-only",
        };
        format!("{}/{catalog}/{floor}", self.offer.search)
    }
}

#[test]
fn the_download_journey_matrix() {
    let curated = corpus::curated().expect("the committed curated offers load");
    assert!(!curated.is_empty(), "no curated offers");
    let cases = cases(&curated).expect("the case catalog builds");
    assert!(!cases.is_empty(), "the matrix is empty");
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("download")
        .expect("download is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's download case count is stale"
    );

    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(case) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} download cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n\n")
    );
}

/// The full product of the declared axes, minus the combinations no input sequence reaches.
fn cases(curated: &[OfferRecord]) -> Result<Vec<Case>, String> {
    let mut cases = Vec::new();
    for offer in curated {
        for floor in [Floor::Open, Floor::WavOnly] {
            cases.push(Case {
                offer: offer.clone(),
                catalog: CatalogChoice::None,
                floor,
            });
        }
        if offer.mode != corpus::SearchMode::Release {
            // A track-mode search has no release-wide catalog link.
            continue;
        }
        let Some(discogs) = offer.discogs else {
            continue;
        };
        let Some(catalog) = corpus::catalog(discogs).map_err(|error| error.to_string())? else {
            continue;
        };
        if !catalog_covers_anything(offer, &catalog) {
            // A link that covers nothing is not an arrangement the page can offer.
            continue;
        }
        for floor in [Floor::Open, Floor::WavOnly] {
            cases.push(Case {
                offer: offer.clone(),
                catalog: CatalogChoice::Linked(catalog.clone()),
                floor,
            });
        }
    }
    Ok(cases)
}

fn catalog_covers_anything(offer: &OfferRecord, catalog: &CatalogRecord) -> bool {
    let titles: Vec<&str> = catalog
        .tracks
        .iter()
        .map(|track| track.title.as_str())
        .collect();
    let paths: Vec<&str> = offer.files.iter().map(|file| file.path.as_str()).collect();
    cover_tracklist(&titles, &paths).iter().any(Option::is_some)
}

fn expected(offer: &OfferRecord, catalog: &CatalogChoice, floor: Floor) -> Expect {
    if hidden_by_the_size_check(offer) {
        return Expect::Hidden;
    }
    let Some(curated) = offer.expect.as_ref() else {
        return Expect::Hidden;
    };
    match catalog {
        // A folder whose file names repeat a position is refused while it becomes a release, before any
        // download rule runs; only the unlinked pick builds its tracks from those names.
        CatalogChoice::None => {
            if curated.outcome == corpus::Outcome::Refused {
                return Expect::Refused(
                    curated
                        .reason
                        .clone()
                        .unwrap_or_else(|| "refused".to_owned()),
                );
            }
            if floor == Floor::WavOnly && below_floor(offer) {
                return Expect::Refused("below the quality floor".to_owned());
            }
            Expect::Queued(usize::try_from(curated.transfers).unwrap_or(usize::MAX))
        }
        CatalogChoice::Linked(catalog) => {
            if floor == Floor::WavOnly && below_floor(offer) {
                return Expect::Refused("below the quality floor".to_owned());
            }
            linked_expectation(offer, catalog)
        }
    }
}

/// What a linked pick queues: every catalog track the folder holds and whose file verifies. When none do, the
/// first track with no file (or an unverified one) names the refusal, as `decide` reports it.
fn linked_expectation(offer: &OfferRecord, catalog: &CatalogRecord) -> Expect {
    let titles: Vec<&str> = catalog
        .tracks
        .iter()
        .map(|track| track.title.as_str())
        .collect();
    let paths: Vec<&str> = offer.files.iter().map(|file| file.path.as_str()).collect();
    let mapping = cover_tracklist(&titles, &paths);
    let mut verifying = 0;
    let mut first_problem = None;
    for (index, mapped) in mapping.iter().enumerate() {
        let track = &catalog.tracks[index];
        let duration = track
            .duration_ms
            .and_then(|ms| u64::try_from(ms).ok())
            .map(|ms| Duration::from_secs(ms / 1000));
        let Some(file_index) = mapped else {
            first_problem.get_or_insert("no source folder holds track");
            continue;
        };
        let file = &offer.files[*file_index];
        if verified_match(
            &file.path,
            &track.title,
            Some(&catalog.artist),
            file.length_secs,
            duration,
        ) {
            verifying += 1;
        } else {
            first_problem.get_or_insert("not a confident match");
        }
    }
    if verifying > 0 {
        Expect::Queued(verifying)
    } else {
        Expect::Refused(
            first_problem
                .unwrap_or("no source folder holds track")
                .to_owned(),
        )
    }
}

fn below_floor(offer: &OfferRecord) -> bool {
    let mut counts: BTreeMap<QualityTier, usize> = BTreeMap::new();
    for file in &offer.files {
        if let Some(tier) = domain::search::classify(&file.path, &file.extension, file.bit_rate) {
            *counts.entry(tier).or_default() += 1;
        }
    }
    let dominant = counts
        .into_iter()
        .max_by_key(|(tier, count)| (*count, *tier))
        .map_or(QualityTier::Other, |(tier, _)| tier);
    !domain::search::RankRules::DEFAULT
        .tier_order
        .clears(dominant, Some(QualityTier::Wav))
}

/// A folder every file of which the size check contradicts is hidden by `lookup` before it is offered: there is
/// nothing to pick and nothing to download.
fn hidden_by_the_size_check(offer: &OfferRecord) -> bool {
    !offer.files.is_empty()
        && offer.files.iter().all(|file| {
            domain::search::check_file(&file.source_file(), file.length_secs)
                == domain::search::FileCheck::Contradicted
        })
}

fn run(case: &Case) -> Result<(), String> {
    let offer = &case.offer;
    let expectation = expected(offer, &case.catalog, case.floor);
    let mut world = World::new();
    if case.floor == Floor::WavOnly {
        world
            .user()
            .save_preferences(Preferences {
                quality_floor: Some(QualityTier::Wav),
                ..Preferences::default()
            })
            .map_err(|error| format!("saving the floor: {error}"))?;
    }
    world.slskd().replay(vec![offer.peer_answer()]);
    let found = match &case.catalog {
        CatalogChoice::None => world.lookup(&offer.query, offer.mode.lookup_mode()),
        CatalogChoice::Linked(catalog) => {
            let release = catalog.discogs_release();
            world.discogs().add(&release);
            let link = CatalogLink::release(release.fetched);
            world.lookup_linked(&offer.query, offer.mode.lookup_mode(), Some(&link))
        }
    };
    let Some(suggestion) = found
        .suggestions
        .iter()
        .find(|suggestion| suggestion.peer.0 == offer.peer)
    else {
        return if expectation == Expect::Hidden {
            Ok(())
        } else {
            Err(format!(
                "lookup offered no folder for {} (expected {expectation:?}); hidden={}, peers={}",
                offer.peer, found.hidden, found.peers
            ))
        };
    };
    let outcome = world.try_download_suggestion(suggestion, None);
    check_outcome(&mut world, outcome, &expectation)
}

fn check_outcome(
    world: &mut World,
    outcome: Result<domain::ReleaseId, String>,
    expectation: &Expect,
) -> Result<(), String> {
    match (outcome, expectation) {
        (Ok(id), Expect::Queued(transfers)) => {
            let view = world.view(id);
            let queued = view.active_transfers.len();
            if queued == *transfers {
                Ok(())
            } else {
                Err(format!(
                    "expected {transfers} transfer(s), queued {queued}\n{}",
                    explain_download(&view, "wrong number of transfers")
                ))
            }
        }
        (Ok(id), Expect::Refused(reason)) => {
            let view = world.view(id);
            Err(format!(
                "expected a refusal ({reason:?}), but the download queued\n{}",
                explain_download(&view, "unexpected download")
            ))
        }
        (Ok(id), Expect::Hidden) => {
            let view: ReleaseDetail = world.view(id);
            Err(format!(
                "expected the folder to be hidden, but the download queued\n{}",
                explain_download(&view, "unexpected download")
            ))
        }
        (Err(failure), Expect::Refused(reason)) => {
            if failure.contains(reason.as_str()) {
                Ok(())
            } else {
                Err(format!("refused with {failure:?}, expected {reason:?}"))
            }
        }
        (Err(failure), Expect::Queued(transfers)) => Err(format!(
            "expected {transfers} transfer(s), but the download was refused: {failure}"
        )),
        (Err(failure), Expect::Hidden) => Err(format!(
            "expected the folder to be hidden, but it was refused: {failure}"
        )),
    }
}

/// The failure trace reads the same ranked candidates the release page reads: the peer, what it covers and
/// whether the file verified. Generated cases print it when they fail.
#[test]
fn the_failure_trace_shows_the_candidates() {
    let offer = corpus::curated()
        .expect("the committed curated offers load")
        .into_iter()
        .find(|offer| offer.search == "curated-nulljackal")
        .expect("the Le Knight Club case");
    let mut world = World::new();
    world.slskd().replay(vec![offer.peer_answer()]);
    let found = world.lookup(&offer.query, offer.mode.lookup_mode());
    let suggestion = found.suggestions.first().expect("the folder is offered");
    let id = world
        .try_download_suggestion(suggestion, None)
        .expect("the pick queues");
    let trace = explain_download(&world.view(id), "the corpus test's refusal");
    assert!(
        trace.contains("refusal: the corpus test's refusal"),
        "the trace starts with the refusal: {trace}"
    );
    assert!(
        trace.contains(&offer.peer),
        "the trace names the candidate: {trace}"
    );
    assert!(
        trace.contains("covers 1/1"),
        "the trace says what the candidate covers: {trace}"
    );
}
