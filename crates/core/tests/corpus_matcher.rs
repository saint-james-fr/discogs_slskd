//! The corpus's pure-matcher layer: real folder shapes, real filed paths, no database and no fakes.
//!
//! Three promises are checked here. They are the ones a hand-made fixture cannot make:
//!
//! 1. Every file a real peer offered verifies against the title the app would read off that same file name. That
//!    is the manual-pick shape, and it is the assertion the old suite did not have.
//! 2. Every file the library already holds verifies against its own Discogs title, minus a reviewed list.
//! 3. Every captured search still offers at least one folder through `lookup`.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use domain::lookup::lookup;
use domain::search::{MatchRules, PeerAnswer, RankRules, verified_match};
use domain::{SourceFile, guess_credit, tracklist_of};
use dss_testkit::corpus::{self, FileRecord};

/// The title a pick would read off a file name, and whether the file verifies against it. This is the exact path
/// that refused the Le Knight Club folder: the title carries the artist, the file key drops it.
#[test]
fn every_captured_folder_verifies_against_its_own_names() {
    let captured = corpus::offers().expect("the committed corpus loads");
    let curated = corpus::curated().expect("the committed curated offers load");
    let offers: Vec<&corpus::OfferRecord> = captured.iter().chain(&curated).collect();
    assert!(!offers.is_empty(), "the corpus is empty");
    let mut checked = 0;
    let mut failures = Vec::new();
    for offer in offers {
        if offer.files.is_empty() {
            continue;
        }
        let files: Vec<SourceFile> = offer.files.iter().map(FileRecord::source_file).collect();
        let (artist, _) = guess_credit(&offer.directory);
        for (track, file) in tracklist_of(&files).iter().zip(&files) {
            checked += 1;
            let duration = track
                .duration_secs
                .map(|secs| Duration::from_secs(u64::from(secs)));
            if !verified_match(
                &file.path,
                &track.title,
                Some(&artist),
                file.length_secs,
                duration,
            ) {
                failures.push(format!("{} [{}] {}", offer.search, offer.peer, file.path));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {checked} offered files do not verify against their own names:\n{}",
        failures.len(),
        failures
            .iter()
            .take(25)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

/// The ratchet over the library's own filed paths. A new failure is red; an exception that no longer fails (or
/// whose path left the corpus) is red too, so the list cannot collect silent passes.
#[test]
fn every_filed_path_verifies_against_its_title() {
    let filed = corpus::filed().expect("the committed corpus loads");
    let exceptions = corpus::exceptions().expect("the committed exceptions load");
    assert!(!filed.is_empty(), "no filed paths in the corpus");

    let exception_paths: BTreeSet<&str> = exceptions.iter().map(|row| row.path.as_str()).collect();

    let mut failures = Vec::new();
    for record in &filed {
        let verifies = verified_match(
            &record.path,
            &record.title,
            Some(&record.artist),
            None,
            None,
        );
        if !verifies && !exception_paths.contains(record.path.as_str()) {
            failures.push(format!(
                "{} — {:?} ({})",
                record.path, record.title, record.artist
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} filed paths do not verify and are not reviewed exceptions:\n{}",
        failures.len(),
        filed.len(),
        failures
            .iter()
            .take(25)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );

    let stale: Vec<&str> = exceptions
        .iter()
        .filter(|exception| {
            filed
                .iter()
                .find(|record| record.path == exception.path)
                .is_none_or(|record| {
                    verified_match(
                        &record.path,
                        &record.title,
                        Some(&record.artist),
                        None,
                        None,
                    )
                })
        })
        .map(|exception| exception.path.as_str())
        .collect();
    assert!(
        stale.is_empty(),
        "these exceptions no longer fail (or left the corpus); remove them: {stale:?}"
    );
}

/// A captured search answered with real folders; `lookup` must still offer at least one. A search that finds
/// folders and then offers none is the "peers answered but none matched" failure users hit.
#[test]
fn every_captured_search_offers_a_folder() {
    let offers = corpus::offers().expect("the committed corpus loads");
    let mut by_search: BTreeMap<&str, Vec<&corpus::OfferRecord>> = BTreeMap::new();
    for offer in &offers {
        by_search
            .entry(offer.search.as_str())
            .or_default()
            .push(offer);
    }

    let mut failures = Vec::new();
    for (search, group) in &by_search {
        let Some(first) = group.first() else {
            continue;
        };
        let answers: Vec<PeerAnswer> = group.iter().map(|offer| offer.peer_answer()).collect();
        let found = lookup(
            &first.query,
            first.mode.lookup_mode(),
            &answers,
            RankRules::DEFAULT,
            MatchRules::default(),
            None,
        );
        if found.suggestions.is_empty() {
            failures.push(format!(
                "{search} {:?} ({} peers)",
                first.query,
                answers.len()
            ));
        }
    }
    assert!(
        failures.is_empty(),
        "captured searches that offer nothing:\n{}",
        failures.join("\n")
    );
}

/// The manifest is the corpus's provenance; its counts must match the files, so a truncated capture is caught.
#[test]
fn the_manifest_matches_the_files() {
    let manifest = corpus::manifest().expect("the committed manifest loads");
    let offers = corpus::offers().expect("the committed corpus loads");
    let filed = corpus::filed().expect("the committed corpus loads");

    assert_eq!(
        usize::try_from(manifest.offers).unwrap_or(usize::MAX),
        offers.len(),
        "manifest.offers"
    );
    let peers: BTreeSet<&str> = offers.iter().map(|offer| offer.peer.as_str()).collect();
    assert_eq!(
        usize::try_from(manifest.peers).unwrap_or(usize::MAX),
        peers.len(),
        "manifest.peers"
    );
    let files: usize = offers.iter().map(|offer| offer.files.len()).sum();
    assert_eq!(
        usize::try_from(manifest.files).unwrap_or(usize::MAX),
        files,
        "manifest.files"
    );
    let releases = offers
        .iter()
        .filter(|offer| offer.mode == corpus::SearchMode::Release)
        .map(|offer| offer.search.as_str())
        .collect::<BTreeSet<_>>()
        .len();
    let tracks = offers
        .iter()
        .filter(|offer| offer.mode == corpus::SearchMode::Track)
        .map(|offer| offer.search.as_str())
        .collect::<BTreeSet<_>>()
        .len();
    assert_eq!(
        usize::try_from(manifest.release_searches).unwrap_or(usize::MAX),
        releases,
        "manifest.releaseSearches"
    );
    assert_eq!(
        usize::try_from(manifest.track_searches).unwrap_or(usize::MAX),
        tracks,
        "manifest.trackSearches"
    );
    assert!(!filed.is_empty(), "the filed ground truth is empty");
    assert!(
        manifest.store.contains("read-only"),
        "the manifest says how the store was read: {}",
        manifest.store
    );
}

/// A curated offer is a real folder with a reviewed outcome. The Le Knight Club one is the ticket that started
/// this corpus: its title is built from the file name and repeats the artist, and it must queue.
#[test]
fn a_curated_offer_downloads_as_its_expectation_says() {
    let curated = corpus::curated().expect("the committed curated offers load");
    assert!(!curated.is_empty(), "no curated offers");
    for offer in &curated {
        let expectation = offer
            .expect
            .as_ref()
            .expect("a curated offer carries its expectation");
        let (artist, title) = guess_credit(&offer.directory);
        // Only audio files become tracks: `lookup` drops the .jpg/.log/.cue a real folder carries, and a curated
        // expectation is about the download the user can actually start.
        let files: Vec<SourceFile> = offer
            .files
            .iter()
            .filter(|file| {
                domain::search::classify(&file.path, &file.extension, file.bit_rate).is_some()
            })
            .map(FileRecord::source_file)
            .collect();
        let tracks: Vec<domain::FetchedTrack> = tracklist_of(&files)
            .into_iter()
            .map(|track| domain::FetchedTrack {
                position: domain::Position(track.position),
                title: track.title,
                duration: track
                    .duration_secs
                    .map(|secs| Duration::from_secs(u64::from(secs))),
            })
            .collect();
        let source = domain::Source {
            peer: domain::PeerName(offer.peer.clone()),
            directory: offer.directory.clone(),
            files,
            free_slot: offer.free_slot,
            upload_speed: offer.upload_speed,
            queue_length: offer.queue_length,
            match_score: 1000,
            found_by: domain::FoundBy::ReleaseSearch,
            rejected_at: None,
        };
        let picked = domain::PickedFolder {
            artist,
            title,
            source,
            tracks,
        };
        // A pick can be refused while it becomes a release (a folder with a repeated position, say), and a
        // download can be refused after it; both are the reviewed outcome, whichever stage says no.
        let result = match domain::decide(
            &domain::Release::empty(domain::ReleaseId(1)),
            domain::Input::PickedFolder(Box::new(picked)),
            &domain::Context::default(),
        ) {
            Ok(created) => domain::decide(
                &created.release,
                domain::Input::DownloadBest,
                &domain::Context::default(),
            ),
            Err(error) => Err(error),
        };
        match expectation.outcome {
            corpus::Outcome::Queued => {
                let decision =
                    result.unwrap_or_else(|error| panic!("{} should queue: {error}", offer.search));
                assert_eq!(
                    u32::try_from(decision.jobs.len()).unwrap_or(u32::MAX),
                    expectation.transfers,
                    "{} queued the wrong number of transfers",
                    offer.search
                );
            }
            corpus::Outcome::Refused => {
                let error = result.expect_err("a refused curated offer");
                let reason = expectation.reason.as_deref().unwrap_or_default();
                assert!(
                    error.to_string().contains(reason),
                    "{} refused with {:?}, expected {reason:?}",
                    offer.search,
                    error.to_string()
                );
            }
        }
    }
}
