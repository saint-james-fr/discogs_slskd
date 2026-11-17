//! Queueing downloads from ranked sources and reacting to transfer observations (M3-U1).

use crate::Rejected;
use crate::decision::{Context, Decision, History, JobPayload};
use crate::release::{Release, TrackOutcome, Transfer, TransferState};
use crate::search::rank_sources;
use crate::values::{FileId, PeerName, Position, TransferId};

fn remote_path_for(
    release: &Release,
    ctx: &Context,
    peer: &PeerName,
    position: &Position,
) -> Result<String, Rejected> {
    let ranked = rank_sources(release, ctx.ranking);
    let source = ranked
        .iter()
        .find(|ranked| &ranked.source.peer == peer)
        .ok_or(Rejected::NothingToDownload)?;
    let track_index = release
        .tracks
        .iter()
        .position(|track| &track.position == position)
        .ok_or_else(|| Rejected::UnknownTrack(position.clone()))?;
    let file_index = source
        .tracks
        .get(track_index)
        .copied()
        .flatten()
        .ok_or(Rejected::NothingToDownload)?;
    source
        .source
        .files
        .get(file_index)
        .map(|file| file.path.clone())
        .ok_or(Rejected::NothingToDownload)
}

/// The user asked for the best ranked source that covers every wanted, missing track.
pub(crate) fn download_best(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    queue_from_best(release, ctx, None)
}

/// Queue downloads for a subset of positions from rank 1.
pub(crate) fn download_tracks(
    release: &Release,
    positions: &[Position],
    ctx: &Context,
) -> Result<Decision, Rejected> {
    queue_from_best(release, ctx, Some(positions))
}

fn queue_from_best(
    release: &Release,
    ctx: &Context,
    only: Option<&[Position]>,
) -> Result<Decision, Rejected> {
    if release.sources.is_empty() {
        return Err(Rejected::NothingToDownload);
    }
    let ranked = rank_sources(release, ctx.ranking);
    let Some(best) = ranked.first() else {
        return Err(Rejected::NothingToDownload);
    };
    if best.below_floor {
        return Err(Rejected::BelowQualityFloor);
    }

    let pick = |position: &Position| -> Result<bool, Rejected> {
        let Some(track) = release.track(position) else {
            return Err(Rejected::UnknownTrack(position.clone()));
        };
        if !track.wanted {
            if only.is_some_and(|positions| positions.contains(position)) {
                return Err(Rejected::TrackNotWanted(position.clone()));
            }
            return Ok(false);
        }
        if track.outcome.is_filed() {
            return Ok(false);
        }
        if release.active_transfers_for(position).next().is_some() {
            return Ok(false);
        }
        match only {
            None => Ok(true),
            Some(positions) => Ok(positions.contains(position)),
        }
    };

    let mut next = release.clone();
    let mut jobs = Vec::new();
    let peer = best.source.peer.clone();

    for (index, track) in release.tracks.iter().enumerate() {
        if !pick(&track.position)? {
            continue;
        }
        let Some(file_index) = best.tracks.get(index).copied().flatten() else {
            return Err(Rejected::NothingToDownload);
        };
        let Some(file) = best.source.files.get(file_index) else {
            return Err(Rejected::NothingToDownload);
        };
        let transfer_id = TransferId(format!("{}:{}", release.id.0, track.position.0));
        next.transfers.push(Transfer {
            id: transfer_id.clone(),
            track: track.position.clone(),
            peer: peer.clone(),
            state: TransferState::Requested,
        });
        jobs.push(JobPayload::RequestTransfers {
            release: release.id,
            transfer: transfer_id,
            peer: peer.clone(),
            remote_path: file.path.clone(),
        });
    }

    if jobs.is_empty() {
        return Err(Rejected::NothingToDownload);
    }

    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        history: vec![History::DownloadQueued { peer }],
    })
}

/// slskd or the monitor reported a new transfer state.
pub(crate) fn transfer_observed(
    release: &Release,
    transfer_id: &TransferId,
    state: &TransferState,
    ctx: &Context,
) -> Result<Decision, Rejected> {
    let Some(index) = release
        .transfers
        .iter()
        .position(|transfer| &transfer.id == transfer_id)
    else {
        return Err(Rejected::UnknownTransfer(transfer_id.clone()));
    };

    let mut next = release.clone();
    let position = next.transfers[index].track.clone();
    let peer = next.transfers[index].peer.clone();
    next.transfers[index].state = state.clone();

    let mut jobs = Vec::new();
    if matches!(state, TransferState::Completed) {
        let remote_path = remote_path_for(release, ctx, &peer, &position)?;
        jobs.push(JobPayload::FileTrack {
            release: release.id,
            transfer: transfer_id.clone(),
            position,
            remote_path,
        });
    }

    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        history: Vec::new(),
    })
}

/// A finished transfer was written into the library; the track is filed.
pub(crate) fn track_filed(
    release: &Release,
    transfer_id: &TransferId,
    position: &Position,
    file: FileId,
) -> Result<Decision, Rejected> {
    let Some(transfer_index) = release
        .transfers
        .iter()
        .position(|transfer| &transfer.id == transfer_id)
    else {
        return Err(Rejected::UnknownTransfer(transfer_id.clone()));
    };
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if !track.wanted {
        return Err(Rejected::UnknownTrack(position.clone()));
    }

    let mut next = release.clone();
    next.transfers.remove(transfer_index);
    for track in &mut next.tracks {
        if track.position == *position {
            track.outcome = TrackOutcome::Filed { file };
            break;
        }
    }

    Ok(Decision {
        release: next,
        jobs: Vec::new(),
        withdraw: Vec::new(),
        history: vec![History::TrackFiled {
            position: position.clone(),
        }],
    })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::decision::Context;
    use crate::input::Input;
    use crate::release::Release;
    use crate::release::{HuntState, TransferState};
    use crate::search::RankRules;
    use crate::source::{FoundBy, Source, SourceFile};
    use crate::values::{PeerName, Position, ReleaseId, Timestamp, TransferId};
    use crate::{ReleaseBuilder, decide};

    const CTX: Context = Context {
        now: Timestamp(0),
        ranking: RankRules::DEFAULT,
    };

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
        let decision = download_best(&release, &CTX).unwrap();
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
    pub(crate) fn cherry_pick_queues_only_the_positions_asked() {
        let release = release_with_source();
        let decision = download_tracks(&release, &[Position("2".into())], &CTX).unwrap();
        assert_eq!(decision.jobs.len(), 1);
        assert_eq!(decision.release.transfers[0].track, Position("2".into()));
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
            download_tracks(&release, &[Position("2".into())], &CTX),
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
            &CTX,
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
            },
            &CTX,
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
    }
}
