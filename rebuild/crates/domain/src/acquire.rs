//! Queueing downloads from ranked sources and reacting to transfer observations (M3-U1).

use std::time::Duration;

use std::collections::HashSet;

use crate::Rejected;
use crate::decision::{Context, Decision, History, JobPayload};
use crate::input::MixPick;
use crate::peer::PeerSignal;
use crate::release::{FailureReason, Release, TrackOutcome, Transfer, TransferState};
use crate::search::{rank_sources, verified_match};
use crate::values::{FileId, PeerName, Position, TransferId};

fn track_index(release: &Release, position: &Position) -> Result<usize, Rejected> {
    release
        .tracks
        .iter()
        .position(|track| &track.position == position)
        .ok_or_else(|| Rejected::UnknownTrack(position.clone()))
}

fn remote_path_for(
    release: &Release,
    ctx: &Context,
    peer: &PeerName,
    position: &Position,
) -> Result<String, Rejected> {
    let ranked = rank_sources(release, ctx.ranking, &ctx.peers);
    let source = ranked
        .iter()
        .find(|ranked| &ranked.source.peer == peer)
        .ok_or(Rejected::NothingToDownload)?;
    let track_index = track_index(release, position)?;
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

fn reject_peer(release: &mut Release, peer: &PeerName, at: crate::values::Timestamp) {
    for source in &mut release.sources {
        if source.peer == *peer {
            source.rejected_at = Some(at);
        }
    }
}

/// The next ranked source that holds `position` and is not below the floor.
fn file_for_position(
    release: &Release,
    ctx: &Context,
    position: &Position,
    skip_peer: Option<&PeerName>,
) -> Result<(PeerName, String), Rejected> {
    let track_index = track_index(release, position)?;
    for ranked in rank_sources(release, ctx.ranking, &ctx.peers) {
        if skip_peer.is_some_and(|peer| &ranked.source.peer == peer) {
            continue;
        }
        if ranked.below_floor {
            continue;
        }
        let Some(file_index) = ranked.tracks.get(track_index).copied().flatten() else {
            continue;
        };
        let Some(file) = ranked.source.files.get(file_index) else {
            continue;
        };
        return Ok((ranked.source.peer.clone(), file.path.clone()));
    }
    Err(Rejected::NothingToDownload)
}

/// The user asked for the best the sources can offer: one source if it covers everything, otherwise a mix.
pub(crate) fn download_best(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    let picks = best_picks(release, ctx, None, false, true)?;
    queue_mix(release, &picks, ctx)
}

/// The user chose "Take anyway": below-floor sources are allowed too.
pub(crate) fn download_best_anyway(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    let picks = best_picks(release, ctx, None, true, false)?;
    queue_mix(release, &picks, ctx)
}

/// Queue downloads for a subset of positions, mixing sources when no single one covers them all.
pub(crate) fn download_tracks(
    release: &Release,
    positions: &[Position],
    ctx: &Context,
) -> Result<Decision, Rejected> {
    let picks = best_picks(release, ctx, Some(positions), false, false)?;
    queue_mix(release, &picks, ctx)
}

/// The source for each wanted, missing track: one source when it covers them all, otherwise the best per track.
///
/// A track with no source at or above the floor is left out, so a partial album still starts downloading. If nothing
/// at all can be picked, the rejection says whether the floor was the reason.
fn best_picks(
    release: &Release,
    ctx: &Context,
    only: Option<&[Position]>,
    below_floor_allowed: bool,
    verified_only: bool,
) -> Result<Vec<MixPick>, Rejected> {
    if release.sources.is_empty() {
        return Err(Rejected::NothingToDownload);
    }
    if let Some(positions) = only {
        for position in positions {
            let track = release
                .track(position)
                .ok_or_else(|| Rejected::UnknownTrack(position.clone()))?;
            if !track.wanted {
                return Err(Rejected::TrackNotWanted(position.clone()));
            }
        }
    }
    let selected: Vec<&Position> = release
        .wanted_missing()
        .filter(|track| only.is_none_or(|positions| positions.contains(&track.position)))
        .filter(|track| {
            release
                .active_transfers_for(&track.position)
                .next()
                .is_none()
        })
        .map(|track| &track.position)
        .collect();
    if selected.is_empty() {
        return Err(Rejected::NothingToDownload);
    }

    // A manual retry is the escape hatch from a rejected source, so rank as if it had not been rejected.
    let mut fresh = release.clone();
    for source in &mut fresh.sources {
        source.rejected_at = None;
    }
    let ranked = rank_sources(&fresh, ctx.ranking, &ctx.peers);
    let usable: Vec<_> = ranked
        .into_iter()
        .filter(|candidate| below_floor_allowed || !candidate.below_floor)
        .collect();
    if usable.is_empty() {
        return Err(Rejected::BelowQualityFloor);
    }

    let pick_from = |ranked: &crate::search::RankedSource<'_>, track: &Position| {
        let index = release
            .tracks
            .iter()
            .position(|row| &row.position == track)?;
        let file_index = ranked.tracks.get(index).copied().flatten()?;
        let file = ranked.source.files.get(file_index)?;
        let row = release.tracks.get(index)?;
        if verified_only
            && !verified_match(
                &file.path,
                &row.title,
                Some(&release.catalog.artist),
                file.length_secs,
                row.duration,
            )
        {
            return None;
        }
        Some(MixPick {
            position: track.clone(),
            peer: ranked.source.peer.clone(),
            remote_path: file.path.clone(),
        })
    };

    // Fewest peers first: the best source that holds every selected track wins the whole album.
    if let Some(all) = usable.iter().find(|candidate| {
        selected.iter().all(|track| {
            let index = release
                .tracks
                .iter()
                .position(|row| &row.position == *track);
            index.is_some_and(|index| candidate.tracks.get(index).is_some_and(Option::is_some))
        })
    }) {
        return Ok(selected
            .iter()
            .filter_map(|track| pick_from(all, track))
            .collect());
    }

    let mut picks = Vec::new();
    for track in selected {
        if let Some(pick) = usable
            .iter()
            .find_map(|candidate| pick_from(candidate, track))
        {
            picks.push(pick);
        }
    }
    if picks.is_empty() {
        return Err(Rejected::NothingToDownload);
    }
    Ok(picks)
}

/// The user chose a track from each of several ranked sources (story 6.5).
pub(crate) fn queue_mix(
    release: &Release,
    picks: &[MixPick],
    ctx: &Context,
) -> Result<Decision, Rejected> {
    if picks.is_empty() {
        return Err(Rejected::NothingToDownload);
    }
    if release.sources.is_empty() {
        return Err(Rejected::NothingToDownload);
    }

    let mut seen = HashSet::new();
    let mut next = release.clone();
    let mut jobs = Vec::new();
    let mut history = Vec::new();
    // The user picked these sources by hand, so a peer that failed earlier gets another chance (10.1).
    for source in &mut next.sources {
        source.rejected_at = None;
    }

    for pick in picks {
        if !seen.insert(pick.position.clone()) {
            return Err(Rejected::DuplicatePosition(pick.position.clone()));
        }
        let Some(track) = release.track(&pick.position) else {
            return Err(Rejected::UnknownTrack(pick.position.clone()));
        };
        if !track.wanted {
            return Err(Rejected::TrackNotWanted(pick.position.clone()));
        }
        if track.outcome.is_filed() {
            continue;
        }
        if release
            .active_transfers_for(&pick.position)
            .next()
            .is_some()
        {
            continue;
        }
        if !source_holds_file(&next, ctx, &pick.peer, &pick.position, &pick.remote_path) {
            return Err(Rejected::NothingToDownload);
        }

        let transfer_id = TransferId(format!("{}:{}", release.id.0, pick.position.0));
        next.transfers.push(Transfer {
            id: transfer_id.clone(),
            track: pick.position.clone(),
            peer: pick.peer.clone(),
            state: TransferState::Requested,
        });
        jobs.push(JobPayload::RequestTransfers {
            release: release.id,
            transfer: transfer_id,
            peer: pick.peer.clone(),
            remote_path: pick.remote_path.clone(),
        });
        if !history
            .iter()
            .any(|entry| matches!(entry, History::DownloadQueued { peer } if peer == &pick.peer))
        {
            history.push(History::DownloadQueued {
                peer: pick.peer.clone(),
            });
        }
    }

    if jobs.is_empty() {
        return Err(Rejected::NothingToDownload);
    }

    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history,
    })
}

fn source_holds_file(
    release: &Release,
    ctx: &Context,
    peer: &PeerName,
    position: &Position,
    path: &str,
) -> bool {
    remote_path_for(release, ctx, peer, position).is_ok_and(|expected| expected == path)
}

fn marks_source_rejected(reason: FailureReason) -> bool {
    reason.should_failover()
        && !matches!(
            reason,
            FailureReason::PeerOffline | FailureReason::PeerRefusedNonSharer
        )
}

fn peer_signals_for_failure(
    reason: FailureReason,
    peer: &PeerName,
    ctx: &Context,
) -> Vec<PeerSignal> {
    match reason {
        FailureReason::PeerOffline => vec![PeerSignal::OfflineSkip {
            peer: peer.clone(),
            window_ms: ctx.offline_skip_window_ms,
        }],
        FailureReason::PeerRefusedNonSharer => vec![PeerSignal::NonSharerRefusal {
            peer: peer.clone(),
            until: ctx
                .now
                .plus(Duration::from_millis(ctx.non_sharer_memory_ms)),
        }],
        // S7: the peer let the queue wait run out. Remembered so it ranks lower next time (row 9.2's ladder feeds it).
        FailureReason::QueueTimeout => vec![PeerSignal::QueueExpired { peer: peer.clone() }],
        FailureReason::PeerRefused
        | FailureReason::Stalled
        | FailureReason::TransferLost
        | FailureReason::SizeCheckFailed
        | FailureReason::LibraryWrite
        | FailureReason::EngineUnreachable => Vec::new(),
    }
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

    let position = release.transfers[index].track.clone();
    let peer = release.transfers[index].peer.clone();
    let mut next = release.clone();
    let mut jobs = Vec::new();
    let mut history = Vec::new();
    let mut peer_signals = Vec::new();

    if let TransferState::Failed(reason) = state
        && reason.should_failover()
    {
        if marks_source_rejected(*reason) {
            reject_peer(&mut next, &peer, ctx.now);
        }
        peer_signals.extend(peer_signals_for_failure(*reason, &peer, ctx));
        next.transfers.remove(index);
        let skip = (!marks_source_rejected(*reason)).then_some(&peer);
        if let Ok((to_peer, remote_path)) = file_for_position(&next, ctx, &position, skip) {
            let transfer_id = transfer_id.clone();
            next.transfers.push(Transfer {
                id: transfer_id.clone(),
                track: position.clone(),
                peer: to_peer.clone(),
                state: TransferState::Requested,
            });
            jobs.push(JobPayload::RequestTransfers {
                release: release.id,
                transfer: transfer_id,
                peer: to_peer.clone(),
                remote_path,
            });
            history.push(History::FailedOver {
                position: position.clone(),
                from: peer.clone(),
                to: to_peer.clone(),
            });
            history.push(History::DownloadQueued { peer: to_peer });
        } else {
            // No other source left: record the failure before it waits, so the timeline says what happened. A failure
            // with nowhere to go used to leave no trace at all.
            history.push(History::TransferFailed {
                position: position.clone(),
                peer: peer.clone(),
            });
            next.transfers.push(Transfer {
                id: transfer_id.clone(),
                track: position.clone(),
                peer,
                state: state.clone(),
            });
            if let Some(track) = next
                .tracks
                .iter_mut()
                .find(|track| track.position == position)
            {
                let retry = crate::retry::TrackRetry::after_failure(track.retry, ctx.now);
                track.retry = Some(retry);
                if retry.exhausted() {
                    history.push(History::RetriesExhausted {
                        position: position.clone(),
                    });
                    jobs.push(JobPayload::ReleaseSearch {
                        release: release.id,
                    });
                }
            }
        }
        return Ok(Decision {
            release: next,
            jobs,
            withdraw: Vec::new(),
            peer_signals,
            history,
        });
    }

    next.transfers[index].state = state.clone();
    if matches!(state, TransferState::Completed) {
        let remote_path = remote_path_for(release, ctx, &peer, &position)?;
        jobs.push(JobPayload::FileTrack {
            release: release.id,
            transfer: transfer_id.clone(),
            position: position.clone(),
            remote_path,
        });
        // A download went through: the track's retry budget starts over.
        for track in &mut next.tracks {
            if track.position == position {
                track.retry = None;
            }
        }
    }

    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals,
        history,
    })
}

/// The user cancelled the active downloads (story 6.2). The transfer rows go and their tracks are missing again, so
/// the release can be hunted or downloaded afresh. Files already filed are untouched.
pub(crate) fn cancel_transfers(release: &Release) -> Result<Decision, Rejected> {
    let active: Vec<TransferId> = release
        .transfers
        .iter()
        .filter(|transfer| transfer.state.is_active())
        .map(|transfer| transfer.id.clone())
        .collect();
    if active.is_empty() {
        return Err(Rejected::NothingToCancel);
    }

    let mut next = release.clone();
    next.transfers
        .retain(|transfer| !active.contains(&transfer.id));
    Ok(Decision {
        release: next,
        jobs: vec![JobPayload::CancelTransfers {
            release: release.id,
            transfers: active,
        }],
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TransfersCancelled],
    })
}

/// A finished transfer was written into the library; the track is filed.
pub(crate) fn track_filed(
    release: &Release,
    transfer_id: &TransferId,
    position: &Position,
    file: FileId,
    album_folder: &str,
    path: &str,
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
            track.outcome = TrackOutcome::Filed {
                file,
                path: path.to_owned(),
            };
            // A filed track is not searched any more, so it stops waiting too (P8).
            track.hunt = None;
            break;
        }
    }
    if next.library_folder.is_none() {
        next.library_folder = Some(album_folder.to_owned());
    }

    Ok(Decision {
        release: next,
        jobs: Vec::new(),

        withdraw: Vec::new(),
        peer_signals: Vec::new(),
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
            decision.history.iter().any(
                |entry| matches!(entry, History::DownloadQueued { peer } if peer.0 == "keeper")
            )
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
}
