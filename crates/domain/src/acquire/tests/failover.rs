//! Failover: what a failed or unusable transfer does to its source and the track.

use super::*;

#[test]
pub(crate) fn stalled_track_fails_over_to_the_next_source() {
    let mut release = release_with_source();
    release.sources.push(Source {
        peer: PeerName("backup".into()),
        directory: "Music\\Artist\\Album Mp3".into(),
        files: ["Track 1", "Track 2", "Track 3"]
            .into_iter()
            .enumerate()
            .map(|(index, title)| SourceFile {
                path: format!("Music\\Artist\\Album Mp3\\{index} {title}.mp3"),
                size: 9_600_000,
                extension: "mp3".into(),
                bit_rate: Some(320),
                bit_depth: None,
                sample_rate: None,
                length_secs: Some(200),
            })
            .collect(),
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    });
    release.transfers.push(Transfer {
        id: TransferId("1:2".into()),
        track: Position("2".into()),
        peer: PeerName("keeper".into()),
        remote_path: String::new(),
        state: TransferState::InProgress { bytes: 1 },
    });
    let decision = transfer_observed(
        &release,
        &TransferId("1:2".into()),
        &TransferState::Failed(FailureReason::Stalled),
        &ctx(),
    )
    .unwrap();
    assert_eq!(decision.release.transfers.len(), 1);
    assert_eq!(
        decision.release.transfers[0].peer,
        PeerName("backup".into())
    );
    assert!(matches!(
        decision.jobs[0],
        JobPayload::RequestTransfers { .. }
    ));
    assert!(
        decision
            .history
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. }))
    );
}

#[test]
pub(crate) fn an_unusable_file_fails_over_and_rejects_the_source() {
    let mut release = release_with_source();
    release.sources.push(Source {
        peer: PeerName("backup".into()),
        directory: "Music\\Artist\\Album Mp3".into(),
        files: ["Track 1", "Track 2", "Track 3"]
            .into_iter()
            .enumerate()
            .map(|(index, title)| SourceFile {
                path: format!("Music\\Artist\\Album Mp3\\{index} {title}.mp3"),
                size: 9_600_000,
                extension: "mp3".into(),
                bit_rate: Some(320),
                bit_depth: None,
                sample_rate: None,
                length_secs: Some(200),
            })
            .collect(),
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    });
    release.transfers.push(Transfer {
        id: TransferId("1:1".into()),
        track: Position("1".into()),
        peer: PeerName("keeper".into()),
        remote_path: String::new(),
        state: TransferState::InProgress { bytes: 1 },
    });
    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Failed(FailureReason::FileUnusable),
        &ctx(),
    )
    .unwrap();
    // The track is handed to the other source, and the peer whose file could not be read is rejected for the
    // release: automation must not download the same unreadable container again.
    assert_eq!(decision.release.transfers.len(), 1);
    assert_eq!(
        decision.release.transfers[0].peer,
        PeerName("backup".into())
    );
    assert!(
        decision
            .release
            .sources
            .iter()
            .any(|source| source.peer == PeerName("keeper".into()) && source.rejected_at.is_some())
    );
    assert!(
        decision
            .history
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. }))
    );
}

#[test]
fn a_lost_source_with_no_full_replacement_asks_for_a_release_search() {
    let mut release = release_with_source();
    release.transfers.push(Transfer {
        id: "1:1".into(),
        track: "1".into(),
        peer: "keeper".into(),
        remote_path: String::new(),
        state: TransferState::Requested,
    });

    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Failed(FailureReason::TransferLost),
        &ctx(),
    )
    .unwrap();

    assert!(
        decision
            .jobs
            .iter()
            .any(|job| matches!(job, JobPayload::ReleaseSearch { release } if release.0 == 1)),
        "a fresh release search finds another peer holding the whole record: {:?}",
        decision.jobs
    );
    assert!(failed(&decision), "and the track records why it failed");
}

#[test]
fn a_full_replacement_fails_over_without_a_release_search() {
    let mut release = release_with_source();
    release.sources.push(source_on("backup", &["1", "2", "3"]));
    release.transfers.push(Transfer {
        id: "1:1".into(),
        track: "1".into(),
        peer: "keeper".into(),
        remote_path: String::new(),
        state: TransferState::Requested,
    });

    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Failed(FailureReason::TransferLost),
        &ctx(),
    )
    .unwrap();

    assert_eq!(
        decision.release.transfers[0].peer,
        PeerName("backup".into()),
        "the complete replacement is taken"
    );
    assert!(
        !decision
            .jobs
            .iter()
            .any(|job| matches!(job, JobPayload::ReleaseSearch { .. })),
        "no search is needed when a full source is already known"
    );
}

#[test]
fn single_track_sources_do_not_stand_in_for_a_lost_full_source() {
    let mut release = release_with_source();
    let mut single = source_on("single", &["2"]);
    single.found_by = FoundBy::TrackSearch(Position("2".into()));
    release.sources.push(single);
    release.transfers.push(Transfer {
        id: "1:1".into(),
        track: "1".into(),
        peer: "keeper".into(),
        remote_path: String::new(),
        state: TransferState::Requested,
    });

    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Failed(FailureReason::TransferLost),
        &ctx(),
    )
    .unwrap();

    assert_eq!(
        decision.release.transfers[0].peer,
        PeerName("keeper".into()),
        "a source holding another track cannot supply this one"
    );
    assert!(
        decision
            .jobs
            .iter()
            .any(|job| matches!(job, JobPayload::ReleaseSearch { .. })),
        "only a release search can bring back a whole folder"
    );
}
