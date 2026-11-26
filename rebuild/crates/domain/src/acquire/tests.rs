use super::*;
use crate::decision::Context;
use crate::input::Input;
use crate::release::Release;
use crate::release::{FailureReason, HuntState, TransferState};
use crate::search::RankRules;
use crate::source::{FoundBy, Source, SourceFile};
use crate::values::{PeerName, Position, ReleaseId, Timestamp, TransferId};
use crate::{ReleaseBuilder, decide};

fn ctx() -> Context {
    Context {
        ranking: RankRules::DEFAULT,
        ..Context::default()
    }
}

fn release_with_source_on(mut release: Release) -> Release {
    release.hunt = HuntState::Hunting {
        since: Timestamp(0),
    };
    release.sources.push(Source {
        peer: PeerName("keeper".into()),
        directory: "Music\\Artist\\Album".into(),
        files: ["Track 1", "Track 2", "Track 3"]
            .into_iter()
            .enumerate()
            .map(|(index, title)| SourceFile {
                path: format!("Music\\Artist\\Album\\{index} {title}.flac"),
                size: 1,
                extension: "flac".into(),
                bit_rate: None,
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
    release
}

fn release_with_source() -> Release {
    release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1", "2", "3"])
            .build()
            .unwrap(),
    )
}

#[test]
pub(crate) fn download_best_queues_a_transfer_per_track() {
    let release = release_with_source();
    let decision = download_best(&release, &ctx()).unwrap();
    assert_eq!(decision.jobs.len(), 3);
    assert!(
        decision
            .jobs
            .iter()
            .all(|job| matches!(job, JobPayload::RequestTransfers { .. }))
    );
    assert_eq!(decision.release.transfers.len(), 3);
}

#[test]
pub(crate) fn mix_queues_tracks_from_two_peers() {
    let mut release = release_with_source();
    release.sources.push(Source {
        peer: PeerName("mp3".into()),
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
    let flac_path = "Music\\Artist\\Album\\0 Track 1.flac";
    let mp3_two = "Music\\Artist\\Album Mp3\\1 Track 2.mp3";
    let mp3_three = "Music\\Artist\\Album Mp3\\2 Track 3.mp3";
    let decision = queue_mix(
        &release,
        &[
            MixPick {
                position: Position("1".into()),
                peer: PeerName("keeper".into()),
                remote_path: flac_path.into(),
            },
            MixPick {
                position: Position("2".into()),
                peer: PeerName("mp3".into()),
                remote_path: mp3_two.into(),
            },
            MixPick {
                position: Position("3".into()),
                peer: PeerName("mp3".into()),
                remote_path: mp3_three.into(),
            },
        ],
        &ctx(),
    )
    .unwrap();
    assert_eq!(decision.jobs.len(), 3);
    assert!(
        decision
            .history
            .iter()
            .any(|entry| matches!(entry, History::DownloadQueued { peer } if peer.0 == "keeper"))
    );
    assert!(
        decision
            .history
            .iter()
            .any(|entry| matches!(entry, History::DownloadQueued { peer } if peer.0 == "mp3"))
    );
    assert_eq!(decision.release.transfers.len(), 3);
    assert_eq!(
        decision.release.transfers[0].peer,
        PeerName("keeper".into())
    );
    assert_eq!(decision.release.transfers[1].peer, PeerName("mp3".into()));
}

#[test]
pub(crate) fn download_best_mixes_two_partial_sources() {
    let mut release = release_with_source();
    // The best source loses track 1; another source holds only that track.
    release.sources[0].files.remove(0);
    release.sources.push(Source {
        peer: PeerName("other".into()),
        directory: "Music\\Artist\\Album Other".into(),
        files: vec![SourceFile {
            path: "Music\\Artist\\Album Other\\0 Track 1.flac".into(),
            size: 1,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: None,
            sample_rate: None,
            length_secs: Some(200),
        }],
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    });

    let decision = download_best(&release, &ctx()).unwrap();

    assert_eq!(decision.jobs.len(), 3);
    assert!(
        decision
            .release
            .transfers
            .iter()
            .any(|transfer| transfer.peer == PeerName("other".into()))
    );
    assert!(
        decision
            .release
            .transfers
            .iter()
            .any(|transfer| transfer.peer == PeerName("keeper".into()))
    );
}

#[test]
pub(crate) fn automatic_download_leaves_a_fuzzy_title_for_the_user() {
    let mut release = release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1"])
            .duration("1", 210)
            .build()
            .unwrap(),
    );
    release.sources[0].files[0].path = "Music\\Artist\\Album\\0 Track 1 (Live).flac".into();

    assert!(matches!(
        download_best(&release, &ctx()),
        Err(Rejected::NothingToDownload)
    ));

    // The Sources sheet's per-track button is a manual choice, so it still works.
    let picked = download_tracks(&release, &[Position("1".into())], &ctx()).unwrap();
    assert_eq!(picked.jobs.len(), 1);
}

#[test]
pub(crate) fn take_anyway_allows_a_below_floor_source() {
    let release = release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap(),
    );
    // A FLAC source with a FLAC floor is fine; ask for WAV so the source is below it.
    let floor_ctx = Context {
        ranking: RankRules {
            floor: Some(crate::QualityTier::Wav),
            ..RankRules::DEFAULT
        },
        ..ctx()
    };

    assert!(matches!(
        download_best(&release, &floor_ctx),
        Err(Rejected::BelowQualityFloor)
    ));
    let decision = download_best_anyway(&release, &floor_ctx).unwrap();
    assert_eq!(decision.jobs.len(), 1, "the user's choice is honoured");
}

#[test]
pub(crate) fn cancelling_stops_the_active_transfers() {
    let mut release = release_with_source();
    // A transfer in flight, and a finished one that must survive the cancel.
    release.transfers.push(Transfer {
        id: "t1".into(),
        track: Position("1".into()),
        peer: "keeper".into(),
        state: TransferState::InProgress { bytes: 10 },
    });
    release.transfers.push(Transfer {
        id: "t2".into(),
        track: Position("2".into()),
        peer: "keeper".into(),
        state: TransferState::Completed,
    });

    let decision = cancel_transfers(&release).unwrap();

    assert_eq!(
        decision.jobs,
        [JobPayload::CancelTransfers {
            release: release.id,
            transfers: vec![TransferId::from("t1")],
        }],
        "only the running transfer is cancelled"
    );
    assert_eq!(
        decision.release.transfers.len(),
        1,
        "the finished row stays"
    );
    assert_eq!(decision.release.transfers[0].id, TransferId::from("t2"));
    assert_eq!(decision.history, [History::TransfersCancelled]);
}

#[test]
pub(crate) fn cancelling_with_nothing_running_is_refused() {
    let release = release_with_source();
    assert!(matches!(
        cancel_transfers(&release),
        Err(Rejected::NothingToCancel)
    ));
}

#[test]
pub(crate) fn cherry_pick_queues_only_the_positions_asked() {
    let release = release_with_source();
    let decision = download_tracks(&release, &[Position("2".into())], &ctx()).unwrap();
    assert_eq!(decision.jobs.len(), 1);
    assert_eq!(decision.release.transfers[0].track, Position("2".into()));
}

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
pub(crate) fn cherry_pick_refuses_an_unwanted_track() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2", "3"])
        .unwanted("2")
        .build()
        .unwrap();
    let release = release_with_source_on(release);
    assert!(matches!(
        download_tracks(&release, &[Position("2".into())], &ctx()),
        Err(Rejected::TrackNotWanted(_))
    ));
}

#[test]
pub(crate) fn a_completed_transfer_queues_filing() {
    let mut release = release_with_source();
    release.transfers.push(Transfer {
        id: TransferId("1:1".into()),
        track: Position("1".into()),
        peer: PeerName("keeper".into()),
        state: TransferState::InProgress { bytes: 1 },
    });
    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Completed,
        &ctx(),
    )
    .unwrap();
    assert_eq!(decision.jobs.len(), 1);
    assert!(matches!(decision.jobs[0], JobPayload::FileTrack { .. }));
}

#[test]
pub(crate) fn filing_marks_the_track() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer("1:1", "1", "keeper", TransferState::Completed)
        .build()
        .unwrap();
    let decision = decide(
        &release,
        Input::TrackFiled {
            transfer: TransferId("1:1".into()),
            position: Position("1".into()),
            file: FileId(42),
            album_folder: "/music/library/Artist - Album".into(),
            path: "/music/library/Artist - Album/Track 1.flac".into(),
        },
        &ctx(),
    )
    .unwrap();
    assert!(decision.release.transfers.is_empty());
    assert!(
        decision
            .release
            .track(&Position("1".into()))
            .unwrap()
            .outcome
            .is_filed()
    );
    assert_eq!(
        decision.release.library_folder.as_deref(),
        Some("/music/library/Artist - Album")
    );
}
#[test]
fn a_queued_observation_stamps_the_wait_once() {
    let release = release_with_source();
    let decision = download_best(&release, &ctx()).unwrap();
    let transfer = decision.release.transfers[0].id.clone();

    let first = transfer_observed(
        &decision.release,
        &transfer,
        &TransferState::QueuedAtPeer {
            since: Timestamp(0),
        },
        &Context {
            now: Timestamp(5_000),
            ..ctx()
        },
    )
    .unwrap();
    assert_eq!(
        first.release.transfers[0].state,
        TransferState::QueuedAtPeer {
            since: Timestamp(5_000)
        },
        "the first observation starts the queue wait at the decision's clock"
    );

    let later = transfer_observed(
        &first.release,
        &transfer,
        &TransferState::QueuedAtPeer {
            since: Timestamp(0),
        },
        &Context {
            now: Timestamp(9_000),
            ..ctx()
        },
    )
    .unwrap();
    assert_eq!(
        later.release.transfers[0].state,
        TransferState::QueuedAtPeer {
            since: Timestamp(5_000)
        },
        "a clockless poll cannot push the deadline forward"
    );
}
