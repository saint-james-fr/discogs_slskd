//! The needs-you journey's generated matrix: which lanes a real release lands in, and why.
//!
//! Each case is one finite state of a release built from a captured nine-track album, crossed with the one fact a
//! release cannot carry — whether the last search failed. `lanes` is pure, so the matrix runs in the gate without a
//! world; the real data is the tracklist, the file names and the lengths the ranking and verification read.

use std::collections::BTreeSet;

use domain::search::{RankRules, rank_sources};
use domain::{
    FailureReason, FileId, FoundBy, Lane, PeerName, Release, ReleaseBuilder, ReleaseId, Source,
    SourceFile, Timestamp, TrackHunt, TrackRetry, Transfer, TransferId, TransferState, badge_count,
    lanes,
};
use dss_testkit::corpus::{self, OfferRecord};

/// One lane-relevant state of the release.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Situation {
    /// Every track missing, one verified real source: nothing asks for a person.
    Clean,
    /// The only source is under the quality floor: a decision only the user can make.
    UnderFloor,
    /// The source's file length contradicts the track: the match is not trusted.
    Unverified,
    /// One track spent every automatic retry.
    OutOfRetries,
    /// One track was searched enough times to be merely "not found yet".
    NotFoundYet,
    /// Writing a filed track into the library failed.
    CantFile,
    /// Part of the album is filed and the rest is missing.
    IncompleteAlbum,
}

impl Situation {
    const ALL: [Self; 7] = [
        Self::Clean,
        Self::UnderFloor,
        Self::Unverified,
        Self::OutOfRetries,
        Self::NotFoundYet,
        Self::CantFile,
        Self::IncompleteAlbum,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::UnderFloor => "under-floor",
            Self::Unverified => "unverified",
            Self::OutOfRetries => "out-of-retries",
            Self::NotFoundYet => "not-found-yet",
            Self::CantFile => "cant-file",
            Self::IncompleteAlbum => "incomplete-album",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Case {
    situation: Situation,
    search_failed: bool,
}

impl Case {
    fn id(self) -> String {
        format!(
            "{}/{}",
            self.situation.name(),
            if self.search_failed {
                "search-failed"
            } else {
                "search-ran"
            }
        )
    }
}

#[test]
fn the_needs_you_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let offer = fixture().expect("the committed curated offers load");
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case, &offer) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} needs-you cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("needs-you")
        .expect("needs-you is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's needs-you case count is stale"
    );
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for situation in Situation::ALL {
        for search_failed in [false, true] {
            cases.push(Case {
                situation,
                search_failed,
            });
        }
    }
    cases
}

/// A captured nine-track album: real titles from the file names, real lengths and sizes.
fn fixture() -> Result<OfferRecord, String> {
    corpus::curated()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|offer| offer.search == "curated-album-flac")
        .ok_or_else(|| "the Seawind album is not curated".to_owned())
}

fn audio_files(offer: &OfferRecord) -> Vec<SourceFile> {
    offer
        .files
        .iter()
        .filter(|file| {
            domain::search::classify(&file.path, &file.extension, file.bit_rate).is_some()
        })
        .map(corpus::FileRecord::source_file)
        .collect()
}

/// The release and the state the situation adds.
fn arrange(situation: Situation, offer: &OfferRecord) -> Result<Release, String> {
    let files = audio_files(offer);
    let guessed = domain::tracklist_of(&files);
    let positions: Vec<&str> = guessed
        .iter()
        .map(|track| track.position.as_str())
        .collect();
    let mut builder = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&positions)
        .hunting(Timestamp(0));
    for track in &guessed {
        builder = builder.track_title(&track.position, &track.title);
        if let Some(seconds) = track.duration_secs {
            builder = builder.duration(&track.position, u64::from(seconds));
        }
    }
    if situation == Situation::IncompleteAlbum {
        builder = builder.filed(&guessed[0].position, FileId(1));
    }
    let mut release = builder
        .build()
        .map_err(|error| format!("building the release: {error}"))?;
    let peer = PeerName(offer.peer.clone());
    release.sources.push(Source {
        peer: peer.clone(),
        directory: offer.directory.clone(),
        files: files.clone(),
        free_slot: offer.free_slot,
        upload_speed: offer.upload_speed,
        queue_length: offer.queue_length,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    });
    match situation {
        Situation::Unverified => {
            let length = files[0].length_secs.unwrap_or(210);
            release.tracks[0].duration =
                Some(std::time::Duration::from_secs(u64::from(length) + 30));
        }
        Situation::OutOfRetries => {
            release.tracks[0].retry = Some(TrackRetry {
                attempts: TrackRetry::MAX_ATTEMPTS,
                next_try_at: None,
            });
        }
        Situation::NotFoundYet => {
            release.tracks[0].hunt = Some(TrackHunt {
                misses: TrackHunt::ROUNDS_BEFORE_NEEDS_YOU,
                next_try_at: Timestamp(0),
            });
        }
        Situation::CantFile => {
            release.transfers.push(Transfer {
                id: TransferId("cant-file".to_owned()),
                track: release.tracks[0].position.clone(),
                peer,
                remote_path: files[0].path.clone(),
                state: TransferState::Failed(FailureReason::LibraryWrite),
            });
        }
        Situation::Clean | Situation::UnderFloor | Situation::IncompleteAlbum => {}
    }
    Ok(release)
}

fn expected(situation: Situation, search_failed: bool, tracks: usize) -> Vec<Lane> {
    let mut lanes = match situation {
        Situation::Clean => Vec::new(),
        // Every missing track has exactly one copy, and it is under the floor.
        Situation::UnderFloor => vec![Lane::UnderYourFloor; tracks],
        Situation::Unverified => vec![Lane::Unverified],
        Situation::OutOfRetries => vec![Lane::OutOfRetries],
        Situation::NotFoundYet => vec![Lane::NotFoundYet],
        Situation::CantFile => vec![Lane::CantFile],
        Situation::IncompleteAlbum => vec![Lane::IncompleteAlbum],
    };
    if search_failed {
        lanes.push(Lane::SearchStopped);
    }
    lanes.sort_unstable();
    lanes
}

fn run(case: Case, offer: &OfferRecord) -> Result<(), String> {
    let release = arrange(case.situation, offer)?;
    let rules = RankRules {
        floor: if case.situation == Situation::UnderFloor {
            // WAV-only: the FLAC source is below it.
            Some(domain::QualityTier::Wav)
        } else {
            None
        },
        ..RankRules::DEFAULT
    };
    let ranked = rank_sources(&release, rules, &domain::PeerFilters::default());
    let entries = lanes(&release, &ranked, case.search_failed);
    let found: Vec<Lane> = {
        let mut lanes: Vec<Lane> = entries.iter().map(|entry| entry.lane).collect();
        lanes.sort_unstable();
        lanes
    };
    let tracks = release.tracks.len();
    let wanted = expected(case.situation, case.search_failed, tracks);
    if found != wanted {
        return Err(format!("lanes {found:?}, expected {wanted:?}"));
    }
    let badge = badge_count(&entries);
    let expected_badge = u32::try_from(
        entries
            .iter()
            .filter(|entry| entry.lane.counts_toward_badge())
            .count(),
    )
    .unwrap_or(u32::MAX);
    if badge != expected_badge {
        return Err(format!("badge {badge}, expected {expected_badge}"));
    }
    // The page orders the lanes by declaration order; nothing may rely on insertion order instead.
    let ordered: BTreeSet<Lane> = entries.iter().map(|entry| entry.lane).collect();
    if ordered.len() != entries.len() && case.situation != Situation::UnderFloor {
        return Err("a lane appeared twice for a reason that is not per track".to_owned());
    }
    Ok(())
}
