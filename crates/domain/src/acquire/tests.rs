use super::*;
use crate::decision::{Context, DownloadBlocked, MatchProblem};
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
pub(crate) fn automation_keeps_a_failed_source_rejected() {
    let mut release = release_with_source();
    // A failed transfer rejected this peer's source for the release (10.1).
    release.sources[0].rejected_at = Some(Timestamp(1));

    // The user's Download is the escape hatch: it queues from the rejected peer again and clears the rejection.
    let manual = download_best(&release, &ctx()).unwrap();
    assert_eq!(manual.jobs.len(), 3);
    assert!(
        manual
            .release
            .sources
            .iter()
            .all(|source| source.rejected_at.is_none())
    );

    // Automation must not: re-queueing the peer that just failed is the 30-second retry loop (#68).
    assert_eq!(
        download_best_automatic(&release, &ctx()),
        Err(Rejected::BelowQualityFloor)
    );
}

#[test]
pub(crate) fn automation_leaves_a_track_waiting_for_its_retry() {
    let mut release = release_with_source();
    let waiting = crate::retry::TrackRetry {
        attempts: 1,
        next_try_at: Some(Timestamp(60_000)),
    };
    for track in &mut release.tracks {
        track.retry = Some(waiting);
    }

    // The ladder owns the next try, so automation starts nothing while the wait runs.
    assert_eq!(
        download_best_automatic(&release, &ctx()),
        Err(Rejected::NothingToDownload(DownloadBlocked::NothingMissing))
    );

    // The user's Download skips the wait, and so does automation once the wait has run out.
    assert_eq!(download_best(&release, &ctx()).unwrap().jobs.len(), 3);
    let mut later = ctx();
    later.now = Timestamp(61_000);
    assert_eq!(
        download_best_automatic(&release, &later)
            .unwrap()
            .jobs
            .len(),
        3
    );
}

#[test]
pub(crate) fn automation_does_not_clear_rejections_when_it_queues_another_peer() {
    let mut release = release_with_source();
    release.sources[0].rejected_at = Some(Timestamp(1));
    release.sources.push(Source {
        peer: PeerName("other".into()),
        directory: "Music\\Artist\\Album Other".into(),
        files: ["Track 1", "Track 2", "Track 3"]
            .into_iter()
            .enumerate()
            .map(|(index, title)| SourceFile {
                path: format!("Music\\Artist\\Album Other\\{index} {title}.flac"),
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

    let decision = download_best_automatic(&release, &ctx()).unwrap();
    assert_eq!(decision.jobs.len(), 3);
    assert!(
        decision
            .release
            .transfers
            .iter()
            .all(|transfer| transfer.peer == PeerName("other".into()))
    );
    assert_eq!(
        decision
            .release
            .sources
            .iter()
            .filter(|source| source.rejected_at.is_some())
            .count(),
        1,
        "the failed peer stays rejected when another peer is queued"
    );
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
        false,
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
        Err(Rejected::NothingToDownload(
            DownloadBlocked::UnverifiedFile {
                problem: MatchProblem::Length,
                ..
            }
        ))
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
        remote_path: String::new(),
        state: TransferState::InProgress { bytes: 10 },
    });
    release.transfers.push(Transfer {
        id: "t2".into(),
        track: Position("2".into()),
        peer: "keeper".into(),
        remote_path: String::new(),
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
        remote_path: String::new(),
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
    assert_eq!(
        decision.jobs,
        [JobPayload::CoverArt {
            release: ReleaseId(1)
        }],
        "the completed folder now gets its cover"
    );
    assert_eq!(
        decision.release.last_filed_at,
        Some(Timestamp(0)),
        "the Library's Last finished sort reads the filing time"
    );
}

#[test]
pub(crate) fn a_local_file_filing_marks_the_track() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .build()
        .unwrap();
    let decision = decide(
        &release,
        Input::LocalFileFiled {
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
    assert_eq!(
        decision.jobs,
        [JobPayload::CoverArt {
            release: ReleaseId(1)
        }],
        "the completed folder now gets its cover"
    );
    assert_eq!(
        decision.history,
        [History::TrackFiled {
            position: Position("1".into())
        }]
    );
    assert_eq!(
        decision.release.last_filed_at,
        Some(Timestamp(0)),
        "a file the folder already held counts as finished too"
    );
}

#[test]
pub(crate) fn a_partly_filed_album_still_asks_for_its_cover() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2"])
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
    assert_eq!(
        decision.jobs,
        [JobPayload::CoverArt {
            release: ReleaseId(1)
        }],
        "the folder gets its cover as soon as it holds a file, not only when the last track lands: a track stuck \
         behind a retry must not leave the album artless"
    );
}

#[test]
pub(crate) fn a_rename_only_changes_the_filed_path() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer("1:1", "1", "keeper", TransferState::Completed)
        .build()
        .unwrap();
    let filed = decide(
        &release,
        Input::TrackFiled {
            transfer: TransferId("1:1".into()),
            position: Position("1".into()),
            file: FileId(7),
            album_folder: "/music/library/Artist - Album".into(),
            path: "/music/library/Artist - Album/Old Name.flac".into(),
        },
        &ctx(),
    )
    .unwrap();
    let renamed = decide(
        &filed.release,
        Input::TrackRepathed {
            position: Position("1".into()),
            path: "/music/library/Artist - Album/New Name.flac".into(),
        },
        &ctx(),
    )
    .unwrap();
    let track = renamed.release.track(&Position("1".into())).unwrap();
    assert!(track.outcome.is_filed());
    match &track.outcome {
        TrackOutcome::Filed { file, path } => {
            assert_eq!(*file, FileId(7));
            assert_eq!(path, "/music/library/Artist - Album/New Name.flac");
        }
        TrackOutcome::Missing => panic!("the track must stay filed"),
    }
    assert_eq!(
        renamed.history,
        [History::TrackRepathed {
            position: Position("1".into())
        }]
    );
}

#[test]
pub(crate) fn clearing_a_stale_filed_path_marks_the_track_missing() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer("1:1", "1", "keeper", TransferState::Completed)
        .build()
        .unwrap();
    let filed = decide(
        &release,
        Input::TrackFiled {
            transfer: TransferId("1:1".into()),
            position: Position("1".into()),
            file: FileId(7),
            album_folder: "/music/library/Artist - Album".into(),
            path: "/music/library/Artist - Album/Gone.flac".into(),
        },
        &ctx(),
    )
    .unwrap();
    let cleared = decide(
        &filed.release,
        Input::ClearStaleFile {
            position: Position("1".into()),
        },
        &ctx(),
    )
    .unwrap();
    let track = cleared.release.track(&Position("1".into())).unwrap();
    assert_eq!(track.outcome, TrackOutcome::Missing);
    assert_eq!(
        cleared.history,
        [History::StaleFileCleared {
            position: Position("1".into())
        }]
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

/// A source on `peer` holding the given track titles, found by a release search.
fn source_on(peer: &str, positions: &[&str]) -> Source {
    Source {
        peer: PeerName(peer.into()),
        directory: format!("Music\\{peer}\\Album"),
        files: positions
            .iter()
            .map(|position| SourceFile {
                path: format!("Music\\{peer}\\Album\\{position} Track {position}.flac"),
                size: 1,
                extension: "flac".into(),
                bit_rate: None,
                bit_depth: Some(16),
                sample_rate: Some(44_100),
                length_secs: Some(200),
            })
            .collect(),
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    }
}

fn failed(decision: &Decision) -> bool {
    decision
        .release
        .transfers
        .iter()
        .any(|transfer| matches!(transfer.state, TransferState::Failed(_)))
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

#[test]
fn a_download_records_the_intent_and_a_cancel_clears_it() {
    let release = release_with_source();
    let download = download_best(&release, &ctx()).unwrap();
    assert_eq!(
        download.release.download_requested_at,
        Some(ctx().now),
        "the user asked for this release to download"
    );

    let cancelled = cancel_transfers(&download.release).unwrap();
    assert_eq!(
        cancelled.release.download_requested_at, None,
        "cancel means no automatic re-download"
    );
}

#[test]
fn a_cherry_picked_track_does_not_promise_to_download_the_album() {
    let release = release_with_source();
    let decision = download_tracks(&release, &[Position("1".into())], &ctx()).unwrap();
    assert_eq!(
        decision.release.download_requested_at, None,
        "taking one track must not re-download the whole release after a failure"
    );
}

#[test]
fn a_completed_transfer_files_from_the_path_it_recorded() {
    let mut release = release_with_source();
    // Failover on another track has just rejected every file of this peer; the completion must still be filed.
    release.sources[0].rejected_at = Some(Timestamp(9));
    let path = "Music\\keeper\\Album\\0 Track 1.flac".to_owned();
    release.transfers.push(Transfer {
        id: TransferId("1:1".into()),
        track: Position("1".into()),
        peer: PeerName("keeper".into()),
        remote_path: path.clone(),
        state: TransferState::InProgress { bytes: 1 },
    });

    let decision = transfer_observed(
        &release,
        &TransferId("1:1".into()),
        &TransferState::Completed,
        &ctx(),
    )
    .unwrap();

    let JobPayload::FileTrack {
        remote_path: filed, ..
    } = &decision.jobs[0]
    else {
        panic!("expected a filing job");
    };
    assert_eq!(filed, &path, "the path recorded at request time is used");
    assert!(
        decision.withdraw.contains(&JobPayload::FileTrack {
            release: ReleaseId(1),
            transfer: TransferId("1:1".into()),
            position: Position("1".into()),
            remote_path: String::new(),
        }),
        "a filing job queued for an earlier source is replaced, not left to swallow this completion"
    );
}

#[test]
pub(crate) fn a_download_with_no_sources_says_so() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .build()
        .unwrap();

    assert!(matches!(
        download_best(&release, &ctx()),
        Err(Rejected::NothingToDownload(DownloadBlocked::NoSources))
    ));
}

#[test]
pub(crate) fn a_download_with_nothing_missing_says_so() {
    let release = release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1"])
            .unwanted("1")
            .build()
            .unwrap(),
    );

    assert!(matches!(
        download_best(&release, &ctx()),
        Err(Rejected::NothingToDownload(DownloadBlocked::NothingMissing))
    ));
}

#[test]
pub(crate) fn a_folder_without_the_track_names_the_track() {
    // A release search maps files to tracks by title. The folder is a source of the release (it holds track 2),
    // but it holds no file for track 1, which is the one still missing.
    let mut release = release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1", "2"])
            .unwanted("2")
            .build()
            .unwrap(),
    );
    release.sources[0].files[0].path = "Music\\Artist\\Album\\Different Song.flac".into();

    assert!(matches!(
        download_best(&release, &ctx()),
        Err(Rejected::NothingToDownload(DownloadBlocked::NoFileForTrack(position)))
            if position.0 == "1"
    ));
}

#[test]
pub(crate) fn a_track_search_file_with_the_wrong_name_says_the_name() {
    // A track search maps its file to the position it was searched for, so coverage says yes even when the file's
    // own name is nothing like the title: the reason has to say the name is the problem.
    let mut release = release_with_source_on(
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1"])
            .duration("1", 210)
            .build()
            .unwrap(),
    );
    release.sources[0].found_by = FoundBy::TrackSearch(Position("1".into()));
    release.sources[0].files[0].path = "Music\\Artist\\Album\\zzz unknown.flac".into();

    assert!(matches!(
        download_best(&release, &ctx()),
        Err(Rejected::NothingToDownload(DownloadBlocked::UnverifiedFile {
            position,
            problem: MatchProblem::Title,
        })) if position.0 == "1"
    ));
}

#[test]
pub(crate) fn cancelling_one_transfer_keeps_its_siblings_running() {
    let mut release = release_with_source();
    release.download_requested_at = Some(Timestamp(5));
    for position in ["1", "2"] {
        release.transfers.push(Transfer {
            id: TransferId(format!("1:{position}")),
            track: Position(position.into()),
            peer: PeerName("keeper".into()),
            remote_path: format!("Music\\keeper\\{position}.flac"),
            state: TransferState::Requested,
        });
    }

    let decision = cancel_transfer(&release, &Position("1".into())).unwrap();

    assert_eq!(
        decision.jobs,
        [JobPayload::CancelTransfers {
            release: release.id,
            transfers: vec![TransferId("1:1".into())]
        }]
    );
    assert!(
        decision
            .release
            .active_transfers_for(&Position("1".into()))
            .next()
            .is_none()
    );
    assert!(
        decision
            .release
            .active_transfers_for(&Position("2".into()))
            .next()
            .is_some(),
        "the other file keeps downloading"
    );
    assert_eq!(
        decision.release.download_requested_at,
        Some(Timestamp(5)),
        "the release still wants its remaining tracks"
    );
}

#[path = "tests/plan.rs"]
pub(crate) mod plan;
