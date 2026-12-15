//! What searches change: sources kept after the size check, the query memory, and the track searches a release
//! search leaves behind (P8).

use std::collections::{HashMap, HashSet};

use crate::decision::{Context, Decision, History, JobPayload, Rejected};
use crate::input::{FinishedSearch, SearchTarget};
use crate::release::{HuntState, Release, TrackHunt};
use crate::search::{holds_a_track, is_suspect, rank_sources};
use crate::source::{FoundBy, LastSearch, QueryMemory, ShareKey, Source, share_key};
use crate::values::{PeerName, Position, Timestamp};

/// Release-search sources kept, one per peer; and track-search sources kept per track.
pub const MAX_SOURCES: usize = 20;
/// A file from another release stands in for a track when its length is this close to Discogs', in seconds…
const LENGTH_TOLERANCE_SECS: u32 = 5;
/// …or this close, in percent, for a long track.
const LENGTH_TOLERANCE_PERCENT: u32 = 3;

/// Every search job that can be queued for the release, to withdraw when the hunt ends.
pub(crate) fn search_jobs(release: &Release) -> Vec<JobPayload> {
    std::iter::once(JobPayload::ReleaseSearch {
        release: release.id,
    })
    .chain(release.tracks.iter().map(|track| JobPayload::TrackSearch {
        release: release.id,
        track: track.position.clone(),
    }))
    .collect()
}

pub(crate) fn stop_hunt(release: &Release, ctx: &Context) -> Decision {
    if !release.is_hunting() {
        return Decision::unchanged(release);
    }
    let mut next = release.clone();
    next.hunt = HuntState::NotHunted;
    next.hunt_paused_at = Some(ctx.now);
    Decision {
        release: next,
        jobs: Vec::new(),

        withdraw: search_jobs(release),
        peer_signals: Vec::new(),
        history: vec![History::HuntStopped],
    }
}

/// A result that arrives after the hunt stopped, or for a track that is no longer wanted and missing, changes
/// nothing: the search ran for a question nobody is asking any more.
pub(crate) fn search_finished(
    release: &Release,
    finished: &FinishedSearch,
    ctx: &Context,
) -> Decision {
    if !release.is_hunting() {
        return Decision::unchanged(release);
    }
    let found_by = match &finished.target {
        SearchTarget::Release => FoundBy::ReleaseSearch,
        SearchTarget::Track(position) => {
            let still_wanted = release
                .wanted_missing()
                .any(|track| &track.position == position);
            if !still_wanted {
                return Decision::unchanged(release);
            }
            FoundBy::TrackSearch(position.clone())
        }
    };

    let mut found = Vec::new();
    let mut hidden = 0_u32;
    for source in &finished.sources {
        let source = Source {
            found_by: found_by.clone(),
            ..source.clone()
        };
        // A folder that holds none of the release's tracks answers a different question than the one asked: it is
        // not a source, and it is not "hidden" either — the count of found sources must not include it.
        if !holds_a_track(release, &source) || !fits_track(release, &source) {
            continue;
        }
        if is_suspect(release, &source) {
            hidden += 1;
        } else {
            found.push(source);
        }
    }

    let mut next = release.clone();
    // A peer that refused or lost this release stays rejected for it (10.1). A search replaces the release's
    // sources, which would otherwise forget that and hand the same failure straight back — and let a retry ladder
    // reset its wait on the same refused peer, every time it asks again.
    let rejected_peers: HashSet<PeerName> = release
        .sources
        .iter()
        .filter(|source| source.rejected_at.is_some())
        .map(|source| source.peer.clone())
        .collect();
    match &found_by {
        FoundBy::ReleaseSearch => {
            next.sources
                .retain(|source| source.found_by != FoundBy::ReleaseSearch);
        }
        FoundBy::TrackSearch(_) => {
            let known = held_paths(&next);
            found.retain(|source| {
                source
                    .files
                    .iter()
                    .all(|file| !known.contains(&(source.peer.clone(), file.path.clone())))
            });
        }
    }
    let found_count = u32::try_from(found.len()).unwrap_or(u32::MAX);
    next.sources.extend(found);
    next.sources = keep_best(&next, ctx);
    // Re-applied after `keep_best`, which ranks without rejected sources: marking them earlier would drop them and
    // the rejection with them. A fresh copy from a peer already rejected stays rejected for this release; only the
    // user's Download clears that. Track searches included: a retry that finds the same refused peer has not found
    // anything it may try, so it must not end the wait (`held` below requires an unrejected source).
    for source in &mut next.sources {
        if source.rejected_at.is_none() && rejected_peers.contains(&source.peer) {
            source.rejected_at = Some(ctx.now);
        }
    }
    // keep_best ranks without rejected sources, so a search that finds nothing would drop the memory with them.
    // Put one refused copy back per rejected peer that lost all of its sources; a later search must not see the
    // peer as fresh again.
    let remembered: HashSet<PeerName> = next
        .sources
        .iter()
        .filter(|source| source.rejected_at.is_some())
        .map(|source| source.peer.clone())
        .collect();
    for peer in &rejected_peers {
        if !remembered.contains(peer)
            && let Some(old) = release
                .sources
                .iter()
                .find(|source| &source.peer == peer && source.rejected_at.is_some())
        {
            next.sources.push(old.clone());
        }
    }

    if found_count > 0 {
        match &finished.target {
            SearchTarget::Release => {
                next.query_memory = QueryMemory::after_success(
                    release.query_memory.as_ref(),
                    &finished.query,
                    finished.typed,
                );
            }
            SearchTarget::Track(position) => {
                for track in next
                    .tracks
                    .iter_mut()
                    .filter(|track| &track.position == position)
                {
                    track.query_memory = QueryMemory::after_success(
                        track.query_memory.as_ref(),
                        &finished.query,
                        finished.typed,
                    );
                }
            }
        }
    }

    let (track, mut jobs) = match &finished.target {
        SearchTarget::Release => {
            next.last_search = Some(LastSearch {
                at: ctx.now,
                query: finished.query.clone(),
                found: found_count,
            });
            // A track a source now holds has been found; the rest are searched again, now or on their wait.
            let held = covered_positions(&next, ctx);
            for track in &mut next.tracks {
                if held.contains(&track.position) {
                    track.hunt = None;
                }
            }
            (None, uncovered_track_searches(&next, ctx))
        }
        SearchTarget::Track(position) => {
            // A track search either left the track held by a source (the loop is over) or found nothing, which
            // waits longer each time. A miss is never a reason to stop hunting (P8).
            let held = next.sources.iter().any(|source| {
                source.found_by == FoundBy::TrackSearch(position.clone())
                    && source.rejected_at.is_none()
            });
            for track in next
                .tracks
                .iter_mut()
                .filter(|track| &track.position == position)
            {
                if held {
                    track.hunt = None;
                    track.retry = None;
                } else if track.retry.is_none() {
                    // No download failure behind this search: it is P8 hunting, which waits on its own ladder.
                    track.hunt = Some(TrackHunt::after_miss(track.hunt, ctx.now));
                }
                // A retry's next wait was already set when the queue dispatched it (`enqueue_due_retries`), so
                // touching it here would count the same attempt twice.
            }
            (Some(position.clone()), Vec::new())
        }
    };
    let mut history = vec![History::Searched {
        track,
        query: finished.query.clone(),
        found: found_count,
        hidden,
    }];
    let mut withdraw = Vec::new();
    let mut peer_signals = Vec::new();
    // The user already asked for this release to download, and its source failed. A release search is often the
    // repair (another peer holding the whole record), so take the best source it found rather than waiting for
    // another click. The same rules as the Download button apply: above the floor, verified, one source if it
    // covers everything.
    if matches!(&finished.target, SearchTarget::Release)
        && next.download_requested_at.is_some()
        && found_count > 0
        && let Ok(download) = crate::acquire::download_best_automatic(&next, ctx)
    {
        history.extend(download.history);
        jobs.extend(download.jobs);
        withdraw.extend(download.withdraw);
        peer_signals.extend(download.peer_signals);
        next = download.release;
    }
    Decision {
        release: next,
        jobs,
        withdraw,
        peer_signals,
        history,
    }
}

/// A track search's file can come from any release; it stands in only when its length matches. A file without
/// a length, or a track Discogs gave none, is let through: the size check and the user decide.
fn fits_track(release: &Release, source: &Source) -> bool {
    let FoundBy::TrackSearch(position) = &source.found_by else {
        return true;
    };
    let Some(expected) = release
        .track(position)
        .and_then(|track| track.duration)
        .and_then(|duration| u32::try_from(duration.as_secs()).ok())
        .filter(|duration| *duration > 0)
    else {
        return true;
    };
    let tolerance = LENGTH_TOLERANCE_SECS.max(
        expected
            .saturating_mul(LENGTH_TOLERANCE_PERCENT)
            .saturating_div(100),
    );
    source.files.iter().all(|file| {
        file.length_secs
            .is_none_or(|length| length.abs_diff(expected) <= tolerance)
    })
}

fn held_paths(release: &Release) -> HashSet<(PeerName, String)> {
    release
        .sources
        .iter()
        .flat_map(|source| {
            source
                .files
                .iter()
                .map(|file| (source.peer.clone(), file.path.clone()))
        })
        .collect()
}

/// In acquisition-rank order: the best release-search folder of each peer, at most `MAX_SOURCES` of them, and
/// the best `MAX_SOURCES` track-search shares of each track. A place is taken by a kept share only, so a peer
/// re-sharing one file under many folder names cannot crowd out another peer's file for that track.
fn keep_best(release: &Release, ctx: &Context) -> Vec<Source> {
    let mut peers = HashSet::new();
    let mut shares: HashSet<ShareKey> = HashSet::new();
    let mut per_track: HashMap<&Position, usize> = HashMap::new();
    let mut release_sources = 0;
    let mut kept = Vec::new();
    for ranked in rank_sources(release, ctx.ranking, &ctx.peers) {
        // A source counts against a limit only when it is kept: a peer re-sharing one file under twenty folder
        // names is one source, and the nineteen duplicates must not use up the other peers' room for that track.
        let within_limits = match &ranked.source.found_by {
            FoundBy::ReleaseSearch => {
                release_sources < MAX_SOURCES && !peers.contains(&ranked.source.peer)
            }
            FoundBy::TrackSearch(position) => {
                per_track.get(position).copied().unwrap_or_default() < MAX_SOURCES
            }
        };
        if !within_limits || !shares.insert(share_key(ranked.source)) {
            continue;
        }
        match &ranked.source.found_by {
            FoundBy::ReleaseSearch => {
                release_sources += 1;
                peers.insert(&ranked.source.peer);
            }
            FoundBy::TrackSearch(position) => {
                *per_track.entry(position).or_default() += 1;
            }
        }
        kept.push(ranked.source.clone());
    }
    kept
}

/// The positions some ranked source holds, so a release search can tell a found track from a missing one.
fn covered_positions(release: &Release, ctx: &Context) -> HashSet<Position> {
    rank_sources(release, ctx.ranking, &ctx.peers)
        .iter()
        .flat_map(|ranked| {
            ranked
                .tracks
                .iter()
                .enumerate()
                .filter(|(_, file)| file.is_some())
                .filter_map(|(index, _)| release.tracks.get(index))
                .map(|track| track.position.clone())
                .collect::<Vec<_>>()
        })
        .collect()
}

/// The user asked for one track's search now: it skips whatever wait it had (P8's "Search now"), at user
/// priority, which also bypasses the schedule window.
pub(crate) fn search_track_now(
    release: &Release,
    position: &Position,
) -> Result<Decision, Rejected> {
    if !release.is_hunting() {
        return Err(Rejected::NothingToHunt);
    }
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if !track.wanted || track.outcome.is_filed() {
        return Err(Rejected::TrackNotWanted(position.clone()));
    }

    let mut next = release.clone();
    for track in &mut next.tracks {
        if &track.position == position {
            track.hunt = Some(TrackHunt {
                misses: track.hunt.map_or(0, |hunt| hunt.misses),
                next_try_at: Timestamp(i64::MIN),
            });
        }
    }
    Ok(Decision {
        release: next,
        jobs: vec![JobPayload::TrackSearch {
            release: release.id,
            track: position.clone(),
        }],
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::SearchForced {
            position: position.clone(),
        }],
    })
}

/// A track's automatic retries are spent: the release is searched again once, so a stale peer list is replaced
/// (10.4). The track's hunt loop then carries on from there, above the floor only.
pub(crate) fn retries_exhausted(
    release: &Release,
    position: &Position,
) -> Result<Decision, Rejected> {
    if !release.is_hunting() {
        return Err(Rejected::NothingToHunt);
    }
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if !track.wanted || track.outcome.is_filed() {
        return Err(Rejected::TrackNotWanted(position.clone()));
    }
    let mut next = release.clone();
    for track in &mut next.tracks {
        if &track.position == position {
            // The budget is spent: clear it, so only a user retry starts the ladder again.
            track.retry = None;
        }
    }
    Ok(Decision {
        release: next,
        jobs: vec![JobPayload::ReleaseSearch {
            release: release.id,
        }],
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::RetriesExhausted {
            position: position.clone(),
        }],
    })
}

/// Right after a release search, every wanted missing track no source holds is searched now, and gets a wait for
/// the next try if it was not already in the loop (P8). A track a source holds is not searched.
fn uncovered_track_searches(release: &Release, ctx: &Context) -> Vec<JobPayload> {
    let ranked = rank_sources(release, ctx.ranking, &ctx.peers);
    release
        .tracks
        .iter()
        .enumerate()
        .filter(|(_, track)| track.wanted && !track.outcome.is_filed())
        .filter(|(index, _)| {
            !ranked
                .iter()
                .any(|source| source.tracks.get(*index).is_some_and(Option::is_some))
        })
        // A track waiting on its retry ladder is the ladder's to search, at its due time; searching it here would
        // ignore the wait and hand it back to the same refused peers.
        .filter(|(_, track)| {
            track
                .retry
                .is_none_or(|retry| retry.next_try_at.is_none_or(|at| at <= ctx.now))
        })
        .map(|(_, track)| JobPayload::TrackSearch {
            release: release.id,
            track: track.position.clone(),
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests;
