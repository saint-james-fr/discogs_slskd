//! Queueing downloads from ranked sources and reacting to transfer observations (M3-U1).

use std::time::Duration;

use std::collections::HashSet;

use crate::Rejected;
use crate::decision::{Context, Decision, DownloadBlocked, History, JobPayload, MatchProblem};
use crate::input::MixPick;
use crate::peer::{PeerFilters, PeerSignal};
use crate::release::{FailureReason, Release, TrackOutcome, Transfer, TransferState};
use crate::search::{RankRules, rank_sources, verified_match};
use crate::source::{FoundBy, SourceFile};
use crate::values::{FileId, PeerName, Position, TransferId};

/// Why a wanted, missing track has no source in the release page's plan.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LeftOutReason {
    /// No ranked source holds a file for it.
    NoSource,
    /// Sources hold it, but every one of them is below the quality floor.
    BelowFloor,
}

/// A wanted, missing track the plan leaves out, and why the page has to say so.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LeftOut {
    pub position: Position,
    pub reason: LeftOutReason,
}

/// One track's pick as the page shows it: the peer, the file and whether the name is an exact match.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanPick {
    pub position: Position,
    pub peer: PeerName,
    pub directory: String,
    pub remote_path: String,
    pub file: SourceFile,
    pub verified: bool,
}

impl PlanPick {
    /// The input that queues this pick.
    pub fn to_mix_pick(&self) -> MixPick {
        MixPick {
            position: self.position.clone(),
            peer: self.peer.clone(),
            remote_path: self.remote_path.clone(),
        }
    }
}

/// The release page's plan: the best file for each wanted, missing track, above the floor.
///
/// Per track, not per folder. `DownloadBest` prefers one source that covers everything; the page lets a partial
/// FLAC supply the tracks it has while a complete MP3 supplies the rest, because that is what "best quality" means
/// once the user is choosing a file rather than a folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct GapPlan {
    pub picks: Vec<PlanPick>,
    pub left_out: Vec<LeftOut>,
    pub total_bytes: u64,
}

/// How the gap plan treats one track on the release page (wanted and not filed).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanTrackAvailability {
    Pick,
    BelowFloor,
    NoSource,
}

/// `None` when the track is filed, not wanted, or not part of the plan.
pub fn plan_track_availability(
    track: &crate::release::Track,
    plan: &GapPlan,
) -> Option<PlanTrackAvailability> {
    if !track.wanted || track.outcome.is_filed() {
        return None;
    }
    if plan
        .picks
        .iter()
        .any(|pick| pick.position == track.position)
    {
        return Some(PlanTrackAvailability::Pick);
    }
    let left = plan
        .left_out
        .iter()
        .find(|left| left.position == track.position)?;
    Some(match left.reason {
        LeftOutReason::BelowFloor => PlanTrackAvailability::BelowFloor,
        LeftOutReason::NoSource => PlanTrackAvailability::NoSource,
    })
}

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
        .ok_or(Rejected::NothingToDownload(DownloadBlocked::SourceChanged))?;
    let track_index = track_index(release, position)?;
    let file_index = source
        .tracks
        .get(track_index)
        .copied()
        .flatten()
        .ok_or(Rejected::NothingToDownload(DownloadBlocked::SourceChanged))?;
    source
        .source
        .files
        .get(file_index)
        .map(|file| file.path.clone())
        .ok_or(Rejected::NothingToDownload(DownloadBlocked::SourceChanged))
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
    Err(Rejected::NothingToDownload(
        DownloadBlocked::NoFileForTrack(position.clone()),
    ))
}

/// The user asked for the best the sources can offer: one source if it covers everything, otherwise a mix.
pub(crate) fn download_best(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    let picks = best_picks(release, ctx, None, false, true)?;
    let mut decision = queue_mix(release, &picks, ctx)?;
    // A whole-release download was asked for: if its source fails and a later release search finds another, the app
    // may hand the release to that source without asking again. A cherry-picked track does not set this: taking the
    // whole album after one track failed would be more than the user asked for.
    decision.release.download_requested_at = Some(ctx.now);
    Ok(decision)
}

/// The user chose "Take anyway": below-floor sources are allowed too.
pub(crate) fn download_best_anyway(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    let picks = best_picks(release, ctx, None, true, false)?;
    let mut decision = queue_mix(release, &picks, ctx)?;
    decision.release.download_requested_at = Some(ctx.now);
    Ok(decision)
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

/// The page's Download: the exact files it showed. `whole_release` records that the user asked for the album, so
/// a later search may hand the release to another source — the distinction `download_best` makes and a
/// cherry-picked track deliberately does not.
pub(crate) fn download_picks(
    release: &Release,
    picks: &[MixPick],
    whole_release: bool,
    ctx: &Context,
) -> Result<Decision, Rejected> {
    let mut decision = queue_mix(release, picks, ctx)?;
    if whole_release {
        decision.release.download_requested_at = Some(ctx.now);
    }
    Ok(decision)
}

/// The release page's plan: what its Download will queue, computed from the ranking it already holds.
///
/// Per track, not per folder: the best tier each track can get, with the same suspicion and reputation rules as
/// `rank_sources`. A track no source at or above the floor holds is left out with its reason.
pub fn plan_gaps(release: &Release, rules: RankRules, peers: &PeerFilters) -> GapPlan {
    let ranked = rank_sources(release, rules, peers);
    plan_ranked(release, &ranked, rules, peers)
}

/// The same plan over an already-ranked source list, so a page read ranks once.
pub fn plan_ranked(
    release: &Release,
    ranked: &[crate::search::RankedSource<'_>],
    rules: RankRules,
    peers: &PeerFilters,
) -> GapPlan {
    let mut plan = GapPlan::default();
    for (index, track) in release.tracks.iter().enumerate() {
        if !track.wanted || track.outcome.is_filed() {
            continue;
        }
        if release
            .active_transfers_for(&track.position)
            .next()
            .is_some()
        {
            continue;
        }
        let best = ranked
            .iter()
            .filter(|source| !source.below_floor)
            .filter(|source| source.tracks.get(index).is_some_and(Option::is_some))
            .min_by_key(|source| source.track_order(rules, peers));
        let Some(source) = best else {
            let reason = if ranked
                .iter()
                .any(|source| source.tracks.get(index).is_some_and(Option::is_some))
            {
                LeftOutReason::BelowFloor
            } else {
                LeftOutReason::NoSource
            };
            plan.left_out.push(LeftOut {
                position: track.position.clone(),
                reason,
            });
            continue;
        };
        let Some(file) = file_at(release, source, &track.position) else {
            continue;
        };
        plan.total_bytes += file.size;
        plan.picks.push(PlanPick {
            position: track.position.clone(),
            peer: source.source.peer.clone(),
            directory: source.source.directory.clone(),
            remote_path: file.path.clone(),
            file: file.clone(),
            verified: verified_match(
                &file.path,
                &track.title,
                Some(&release.catalog.artist),
                file.length_secs,
                track.duration,
            ),
        });
    }
    plan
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
        return Err(Rejected::NothingToDownload(DownloadBlocked::NoSources));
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
        return Err(Rejected::NothingToDownload(DownloadBlocked::NothingMissing));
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

    let pick_from = |candidate: &crate::search::RankedSource<'_>, track: &Position| {
        pick_for(release, candidate, track, verified_only).map(|(pick, _)| pick)
    };

    // Fewest peers first: the best source that holds every selected track wins the whole album, when every one of
    // its files verifies. A doubtful file falls through to the mix below, which can still find another source for it.
    if let Some(all) = usable.iter().find(|candidate| {
        selected
            .iter()
            .all(|track| file_at(release, candidate, track).is_some())
    }) {
        let picks: Vec<MixPick> = selected
            .iter()
            .filter_map(|track| pick_from(all, track))
            .collect();
        if picks.len() == selected.len() {
            return Ok(picks);
        }
    }

    let mut picks = Vec::new();
    for track in selected.iter().copied() {
        if let Some(pick) = usable
            .iter()
            .find_map(|candidate| pick_from(candidate, track))
        {
            picks.push(pick);
        }
    }
    if picks.is_empty() {
        return Err(Rejected::NothingToDownload(no_pick_reason(
            release, &usable, &selected,
        )));
    }
    Ok(picks)
}

/// The file a ranked source holds for a track, before any title or length check. `None` when it does not cover it.
fn file_at<'r>(
    release: &Release,
    ranked: &'r crate::search::RankedSource<'_>,
    position: &Position,
) -> Option<&'r SourceFile> {
    let index = release
        .tracks
        .iter()
        .position(|row| &row.position == position)?;
    let file_index = ranked.tracks.get(index).copied().flatten()?;
    ranked.source.files.get(file_index)
}

/// The pick a source would supply for a track, with the peer's own size. `verified_only` is the automation's rule;
/// the page shows the file, so it can take a fuzzy match and say so.
fn pick_for(
    release: &Release,
    ranked: &crate::search::RankedSource<'_>,
    position: &Position,
    verified_only: bool,
) -> Option<(MixPick, u64)> {
    let file = file_at(release, ranked, position)?;
    if verified_only {
        let row = release.track(position)?;
        if !verified_match(
            &file.path,
            &row.title,
            Some(&release.catalog.artist),
            file.length_secs,
            row.duration,
        ) {
            return None;
        }
    }
    Some((
        MixPick {
            position: position.clone(),
            peer: ranked.source.peer.clone(),
            remote_path: file.path.clone(),
        },
        file.size,
    ))
}

/// Why nothing could be picked: a folder that does not hold the track, or a file the matcher does not trust.
fn no_pick_reason(
    release: &Release,
    usable: &[crate::search::RankedSource<'_>],
    selected: &[&Position],
) -> DownloadBlocked {
    for position in selected {
        let Some(track) = release.track(position) else {
            continue;
        };
        let Some(file) = usable
            .iter()
            .find_map(|candidate| file_at(release, candidate, position))
        else {
            return DownloadBlocked::NoFileForTrack((*position).clone());
        };
        let problem = if verified_match(
            &file.path,
            &track.title,
            Some(&release.catalog.artist),
            None,
            None,
        ) {
            MatchProblem::Length
        } else {
            MatchProblem::Title
        };
        return DownloadBlocked::UnverifiedFile {
            position: (*position).clone(),
            problem,
        };
    }
    DownloadBlocked::NothingMissing
}

/// The user chose a track from each of several ranked sources (story 6.5).
/// The peer's own size for one remote file, which slskd validates the transfer against.
fn source_file_size(release: &Release, peer: &PeerName, path: &str) -> Option<u64> {
    release
        .sources
        .iter()
        .filter(|source| &source.peer == peer)
        .flat_map(|source| &source.files)
        .find(|file| file.path == path)
        .map(|file| file.size)
}

pub(crate) fn queue_mix(
    release: &Release,
    picks: &[MixPick],
    ctx: &Context,
) -> Result<Decision, Rejected> {
    if picks.is_empty() {
        return Err(Rejected::NothingToDownload(DownloadBlocked::NothingChosen));
    }
    if release.sources.is_empty() {
        return Err(Rejected::NothingToDownload(DownloadBlocked::NoSources));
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
            return Err(Rejected::NothingToDownload(DownloadBlocked::SourceChanged));
        }

        let transfer_id = TransferId(format!("{}:{}", release.id.0, pick.position.0));
        next.transfers.push(Transfer {
            id: transfer_id.clone(),
            track: pick.position.clone(),
            peer: pick.peer.clone(),
            remote_path: pick.remote_path.clone(),
            state: TransferState::Requested,
        });
        jobs.push(JobPayload::RequestTransfers {
            release: release.id,
            transfer: transfer_id,
            peer: pick.peer.clone(),
            remote_path: pick.remote_path.clone(),
            size: source_file_size(&next, &pick.peer, &pick.remote_path)
                .ok_or(Rejected::NothingToDownload(DownloadBlocked::UnknownSize))?,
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
        return Err(Rejected::NothingToDownload(DownloadBlocked::NothingMissing));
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
    let Ok(track_index) = track_index(release, position) else {
        return false;
    };
    for ranked in rank_sources(release, ctx.ranking, &ctx.peers) {
        if ranked.source.peer != *peer {
            continue;
        }
        let Some(file_index) = ranked.tracks.get(track_index).copied().flatten() else {
            continue;
        };
        let Some(file) = ranked.source.files.get(file_index) else {
            continue;
        };
        if file.path == path {
            return true;
        }
    }
    false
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
    let held_path = release.transfers[index].remote_path.clone();
    // slskd reports "queued at the peer" without a clock. The first observation starts the queue wait; every later
    // poll keeps the original start, or the deadline would move forward each time it is read.
    let state = match (state, &release.transfers[index].state) {
        (TransferState::QueuedAtPeer { .. }, TransferState::QueuedAtPeer { since }) => {
            TransferState::QueuedAtPeer { since: *since }
        }
        (TransferState::QueuedAtPeer { .. }, _) => TransferState::QueuedAtPeer { since: ctx.now },
        (other, _) => other.clone(),
    };
    let mut next = release.clone();
    let mut jobs = Vec::new();
    let mut withdraw = Vec::new();
    let mut history = Vec::new();
    let mut peer_signals = Vec::new();

    if let TransferState::Failed(reason) = &state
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
            let size = source_file_size(&next, &to_peer, &remote_path)
                .ok_or(Rejected::NothingToDownload(DownloadBlocked::UnknownSize))?;
            next.transfers.push(Transfer {
                id: transfer_id.clone(),
                track: position.clone(),
                peer: to_peer.clone(),
                remote_path: remote_path.clone(),
                state: TransferState::Requested,
            });
            jobs.push(JobPayload::RequestTransfers {
                release: release.id,
                transfer: transfer_id,
                peer: to_peer.clone(),
                remote_path,
                size,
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
                remote_path: held_path,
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
                }
            }
            // A mix of single-track sources cannot complete the release, and the ladder's track searches only add
            // more single files. With no full-folder source left, ask the network for a release again: that is what
            // finds another peer holding the whole record. A folder holding none of the missing tracks is no such
            // source, however many bytes it shares.
            let folder_left = rank_sources(&next, ctx.ranking, &ctx.peers)
                .iter()
                .any(|ranked| {
                    ranked.source.found_by == FoundBy::ReleaseSearch
                        && ranked.covers_wanted(&next.tracks) > 0
                });
            if !folder_left {
                jobs.push(JobPayload::ReleaseSearch {
                    release: release.id,
                });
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
        let recorded = next.transfers[index].remote_path.clone();
        let remote_path = if recorded.is_empty() {
            // A transfer queued before the path was recorded still has to resolve one.
            remote_path_for(release, ctx, &peer, &position)?
        } else {
            recorded
        };
        // A failover reuses the transfer id, so a filing job queued for an earlier source may still be waiting with
        // that source's path. Replace it: the dedupe key is the transfer, and leaving the old job in place would
        // swallow this completion and file nothing.
        withdraw.push(JobPayload::FileTrack {
            release: release.id,
            transfer: transfer_id.clone(),
            position: position.clone(),
            remote_path: String::new(),
        });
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
        withdraw,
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
    next.download_requested_at = None;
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

/// Cancel one track's active transfer, leaving the release's other downloads alone. The release's download intent
/// survives while anything else is still active, so a later source search can continue the rest.
pub(crate) fn cancel_transfer(
    release: &Release,
    position: &Position,
) -> Result<Decision, Rejected> {
    let target = release
        .active_transfers_for(position)
        .next()
        .ok_or(Rejected::NothingToCancel)?;
    let id = target.id.clone();
    let mut next = release.clone();
    next.transfers.retain(|transfer| transfer.id != id);
    if !next
        .transfers
        .iter()
        .any(|transfer| transfer.state.is_active())
    {
        next.download_requested_at = None;
    }
    Ok(Decision {
        release: next,
        jobs: vec![JobPayload::CancelTransfers {
            release: release.id,
            transfers: vec![id],
        }],
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TransfersCancelled],
    })
}

/// The user cleared a filed path that is missing or unusable on disk.
pub(crate) fn clear_stale_file(
    release: &Release,
    position: &Position,
) -> Result<Decision, Rejected> {
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if !track.outcome.is_filed() {
        return Err(Rejected::UnknownTrack(position.clone()));
    }
    let mut next = release.clone();
    for track in &mut next.tracks {
        if track.position == *position {
            track.outcome = TrackOutcome::Missing;
            break;
        }
    }
    Ok(Decision {
        release: next,
        jobs: Vec::new(),
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::StaleFileCleared {
            position: position.clone(),
        }],
    })
}

/// The user renamed a filed file: only the path the track points at changes.
pub(crate) fn track_repathed(
    release: &Release,
    position: &Position,
    path: &str,
) -> Result<Decision, Rejected> {
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if !track.outcome.is_filed() {
        return Err(Rejected::UnknownTrack(position.clone()));
    }
    let mut next = release.clone();
    for track in &mut next.tracks {
        if track.position == *position {
            if let TrackOutcome::Filed { file, .. } = track.outcome {
                track.outcome = TrackOutcome::Filed {
                    file,
                    path: path.to_owned(),
                };
            }
            break;
        }
    }
    Ok(Decision {
        release: next,
        jobs: Vec::new(),
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TrackRepathed {
            position: position.clone(),
        }],
    })
}

/// A file the folder already held is this track; no transfer, just the filing.
pub(crate) fn local_file_filed(
    release: &Release,
    position: &Position,
    file: FileId,
    album_folder: &str,
    path: &str,
) -> Result<Decision, Rejected> {
    if release.track(position).is_none() {
        return Err(Rejected::UnknownTrack(position.clone()));
    }
    Ok(filed(release, position, file, album_folder, path))
}

fn filed(
    release: &Release,
    position: &Position,
    file: FileId,
    album_folder: &str,
    path: &str,
) -> Decision {
    let mut next = release.clone();
    for track in &mut next.tracks {
        if track.position == *position {
            track.outcome = TrackOutcome::Filed {
                file,
                path: path.to_owned(),
            };
            track.hunt = None;
            break;
        }
    }
    if next.library_folder.is_none() {
        next.library_folder = Some(album_folder.to_owned());
    }
    // The folder just gained a file and can carry its cover now. Waiting for the last wanted track left an album
    // stuck behind one missing track without art indefinitely; a folder pass is idempotent, so it runs on every
    // filing and covers each file as it lands. A job, not a write here: the cover fetches an image and runs ffmpeg.
    let jobs = if next.library_folder.is_some() {
        vec![JobPayload::CoverArt {
            release: release.id,
        }]
    } else {
        Vec::new()
    };
    Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TrackFiled {
            position: position.clone(),
        }],
    }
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

    // The folder can carry its cover as soon as it holds this file: no waiting for the album to complete, or one
    // stalled track leaves the folder artless for as long as the retry takes. The pass is idempotent.
    let jobs = if next.library_folder.is_some() {
        vec![JobPayload::CoverArt {
            release: release.id,
        }]
    } else {
        Vec::new()
    };
    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TrackFiled {
            position: position.clone(),
        }],
    })
}

#[cfg(test)]
pub(crate) mod tests;
