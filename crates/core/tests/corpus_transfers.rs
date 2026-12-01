//! The transfers journey's generated matrix: what a failed transfer does with real peer files.
//!
//! Every failure slskd can report is crossed with the only state that changes the answer — whether another real
//! source exists. The sources are three captured offers for the same track (Boards of Canada's *Sundown*), so a
//! failover asserts against real remote paths and real peer names rather than invented ones.

use std::collections::BTreeSet;

use domain::{
    Context, FailureReason, History, Input, Position, Release, ReleaseBuilder, Source, Transfer,
    TransferId, TransferState,
};
use dss_testkit::corpus::{self, OfferRecord};

/// Every failure slskd's poll can put on a transfer.
const FAILURES: [FailureReason; 9] = [
    FailureReason::PeerOffline,
    FailureReason::PeerRefused,
    FailureReason::PeerRefusedNonSharer,
    FailureReason::QueueTimeout,
    FailureReason::Stalled,
    FailureReason::TransferLost,
    FailureReason::SizeCheckFailed,
    FailureReason::LibraryWrite,
    FailureReason::EngineUnreachable,
];

#[derive(Debug, Clone, Copy)]
struct Case {
    reason: FailureReason,
    /// Whether the release holds other sources.
    another_source: bool,
}

impl Case {
    fn id(self) -> String {
        format!(
            "{:?}/{}",
            self.reason,
            if self.another_source {
                "another-source"
            } else {
                "last-source"
            }
        )
    }
}

#[test]
fn the_transfers_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let offers = sources().expect("the committed corpus loads");
    assert!(
        offers.len() >= 3,
        "the corpus needs three copies of one track"
    );
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case, &offers) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} transfer cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("transfers")
        .expect("transfers is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's transfers case count is stale"
    );
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for reason in FAILURES {
        for another_source in [true, false] {
            cases.push(Case {
                reason,
                another_source,
            });
        }
    }
    cases
}

/// Three real single-file offers for the same recording, from the captured track search.
fn sources() -> Result<Vec<OfferRecord>, String> {
    let mut seen = BTreeSet::new();
    Ok(corpus::offers()
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|offer| {
            offer.search == "track-01"
                && offer.mode == corpus::SearchMode::Track
                && offer.files.len() == 1
                && seen.insert(offer.peer.clone())
        })
        .take(3)
        .collect())
}

fn run(case: Case, offers: &[OfferRecord]) -> Result<(), String> {
    let failed = &offers[0];
    let mut release = release_of(&offers[0])?;
    release.transfers.push(Transfer {
        id: TransferId("1:1".to_owned()),
        track: Position("1".to_owned()),
        peer: domain::PeerName(failed.peer.clone()),
        remote_path: failed.files[0].path.clone(),
        state: TransferState::Requested,
    });
    if case.another_source {
        for offer in &offers[1..] {
            release.sources.push(source_of(offer));
        }
    }
    let allowed: BTreeSet<String> = release
        .sources
        .iter()
        .map(|source| source.peer.0.clone())
        .collect();

    let decision = domain::decide(
        &release,
        Input::TransferObserved {
            transfer: TransferId("1:1".to_owned()),
            state: TransferState::Failed(case.reason),
        },
        &Context::default(),
    )
    .map_err(|error| format!("the failure was refused: {error}"))?;

    if !case.reason.should_failover() {
        let state = decision
            .release
            .transfers
            .iter()
            .find(|transfer| transfer.id == TransferId("1:1".to_owned()))
            .map(|transfer| transfer.state.clone());
        if state != Some(TransferState::Failed(case.reason)) {
            return Err(format!(
                "a non-failover failure must keep the transfer failed, got {state:?}"
            ));
        }
        if decision
            .history
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. }))
        {
            return Err("a non-failover failure recorded a failover".to_owned());
        }
        return Ok(());
    }

    let failed_over: Vec<&History> = decision
        .history
        .iter()
        .filter(|entry| matches!(entry, History::FailedOver { .. }))
        .collect();
    if case.another_source {
        let next = decision
            .release
            .transfers
            .iter()
            .find(|transfer| transfer.state.is_active())
            .ok_or("no transfer took the track over")?;
        if next.peer.0 == failed.peer {
            return Err("the failed peer kept the track".to_owned());
        }
        if !allowed.contains(&next.peer.0) {
            return Err(format!("failover went to unknown peer {}", next.peer.0));
        }
        let real_path = offers
            .iter()
            .find(|offer| offer.peer == next.peer.0)
            .and_then(|offer| offer.files.first())
            .map(|file| file.path.as_str())
            .ok_or("the failover peer is not one of the corpus offers")?;
        if next.remote_path != real_path {
            return Err(format!(
                "failover used {:?}, the corpus says {real_path:?}",
                next.remote_path
            ));
        }
        if failed_over.is_empty() {
            return Err("the failover left no history".to_owned());
        }
        if case.reason == FailureReason::PeerOffline
            && !decision
                .peer_signals
                .iter()
                .any(|signal| matches!(signal, domain::PeerSignal::OfflineSkip { .. }))
        {
            return Err("an offline peer left no skip signal".to_owned());
        }
        if case.reason == FailureReason::PeerRefusedNonSharer
            && !decision
                .peer_signals
                .iter()
                .any(|signal| matches!(signal, domain::PeerSignal::NonSharerRefusal { .. }))
        {
            return Err("a non-sharer left no refusal memory".to_owned());
        }
        if case.reason == FailureReason::QueueTimeout
            && !decision
                .peer_signals
                .iter()
                .any(|signal| matches!(signal, domain::PeerSignal::QueueExpired { .. }))
        {
            return Err("a queue timeout left no burn".to_owned());
        }
        return Ok(());
    }

    // The last source: the track waits for a retry and the timeline says who let it down.
    if decision
        .release
        .transfers
        .iter()
        .any(|transfer| transfer.state.is_active())
    {
        return Err("a transfer was queued with no other source".to_owned());
    }
    if !decision
        .history
        .iter()
        .any(|entry| matches!(entry, History::TransferFailed { .. }))
    {
        return Err("the last-source failure left no timeline entry".to_owned());
    }
    Ok(())
}

fn release_of(offer: &OfferRecord) -> Result<Release, String> {
    let mut release = ReleaseBuilder::new(domain::ReleaseId(1))
        .tracks(&["1"])
        .track_title("1", "Sundown")
        .catalog(domain::Catalog {
            artist: "Boards Of Canada".to_owned(),
            title: "Tomorrow's Harvest".to_owned(),
            ..domain::Catalog::default()
        })
        .hunting(domain::Timestamp(0))
        .build()
        .map_err(|error| format!("building the release: {error}"))?;
    release.sources.push(source_of(offer));
    Ok(release)
}

fn source_of(offer: &OfferRecord) -> Source {
    Source {
        peer: domain::PeerName(offer.peer.clone()),
        directory: offer.directory.clone(),
        files: offer
            .files
            .iter()
            .map(corpus::FileRecord::source_file)
            .collect(),
        free_slot: offer.free_slot,
        upload_speed: offer.upload_speed,
        queue_length: offer.queue_length,
        match_score: 1000,
        found_by: domain::FoundBy::TrackSearch(Position("1".to_owned())),
        rejected_at: None,
    }
}
