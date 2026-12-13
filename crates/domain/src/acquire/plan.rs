//! The release page's plan: the best file for each wanted, missing track, above the floor.

use crate::input::MixPick;
use crate::peer::PeerFilters;
use crate::release::{Release, Track};
use crate::search::{RankRules, rank_sources, verified_match};
use crate::source::SourceFile;
use crate::values::{PeerName, Position};

use super::file_at;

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
pub fn plan_track_availability(track: &Track, plan: &GapPlan) -> Option<PlanTrackAvailability> {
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
