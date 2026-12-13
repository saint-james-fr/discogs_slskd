use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::source::{FoundBy, LastSearch, QueryMemory, Source};
use crate::values::{DiscogsId, FileId, PeerName, Position, ReleaseId, Timestamp, TransferId};
/// The aggregate: the only owner of acquisition state for one release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub id: ReleaseId,
    pub discogs: Option<DiscogsId>,
    pub catalog: Catalog,
    pub scope: Scope,
    /// When the release was added to the list its scope names.
    pub added_at: Option<Timestamp>,
    /// False until Discogs sent the tracklist; an empty `tracks` after that means Discogs lists none.
    pub tracklist_fetched: bool,
    pub hunt: HuntState,
    /// The user said never hunt this release. Its tracks are unwanted; Auto ignores it.
    pub skipped_at: Option<Timestamp>,
    /// Stop hunting pauses automatic work for this release until a manual Hunt.
    pub hunt_paused_at: Option<Timestamp>,
    pub tracks: Vec<Track>,
    pub transfers: Vec<Transfer>,
    /// What searches found, kept until the next release search replaces them.
    pub sources: Vec<Source>,
    pub last_search: Option<LastSearch>,
    /// The query release searches start with (S8).
    pub query_memory: Option<QueryMemory>,
    /// Absolute album folder once the first track is filed (`Artist - Album` or `… [id]`).
    pub library_folder: Option<String>,
    /// When a track last landed in the library: a finished download, or a file the folder already held. It keeps
    /// moving while the album is still incomplete, which is what the Library's "Last finished" sort reads.
    pub last_filed_at: Option<Timestamp>,
    /// The user asked for this release to download (or a manual pick started one). A release search that runs
    /// after a source failed may then hand the release to the best new source without another click.
    pub download_requested_at: Option<Timestamp>,
}

/// What Discogs says about a release besides its tracks. Discogs is the source of truth: every listing or
/// fetch replaces it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Catalog {
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub genres: Vec<String>,
    pub styles: Vec<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub format: Option<String>,
    pub cover_url: Option<String>,
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Scope {
    Collection,
    Wantlist,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HuntState {
    NotHunted,
    Hunting { since: Timestamp },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Track {
    pub position: Position,
    pub title: String,
    pub duration: Option<Duration>,
    pub wanted: bool,
    pub outcome: TrackOutcome,
    /// The query this track's searches start with (S8).
    pub query_memory: Option<QueryMemory>,
    /// Set while track searches keep finding nothing, so the next try waits (P8). Cleared as soon as a search
    /// finds a source, and never set for a track that is filed or unticked.
    pub hunt: Option<TrackHunt>,
    /// Set while automatic download retries are running (10.2), and cleared when a download succeeds, when the
    /// track is filed or unticked, or when the budget is spent.
    pub retry: Option<crate::retry::TrackRetry>,
}

/// A missing track's search loop (P8): how many searches came back with nothing usable, and when to try again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackHunt {
    pub misses: u32,
    /// The earliest instant the next track search may run.
    pub next_try_at: Timestamp,
}

impl TrackHunt {
    /// The wait after each search that found nothing: soon, then hours, then daily, then weekly.
    const LADDER: [Duration; 6] = [
        Duration::from_mins(15),
        Duration::from_hours(1),
        Duration::from_hours(3),
        Duration::from_hours(12),
        Duration::from_hours(24),
        Duration::from_hours(24 * 7),
    ];

    /// Misses after which a track also shows as "not found yet" (P8); the wait never stops it hunting.
    pub const ROUNDS_BEFORE_NEEDS_YOU: u32 = 3;

    /// The state after one more search that left the track without a source.
    #[must_use]
    pub fn after_miss(previous: Option<Self>, now: Timestamp) -> Self {
        let misses = previous.map_or(1, |hunt| hunt.misses.saturating_add(1));
        Self {
            misses,
            next_try_at: now.plus(Self::gap(misses)),
        }
    }

    /// How long the `misses`-th wait lasts, capped at the last rung.
    #[must_use]
    pub fn gap(misses: u32) -> Duration {
        let rung = usize::try_from(misses.saturating_sub(1)).unwrap_or(usize::MAX);
        Self::LADDER[rung.min(Self::LADDER.len() - 1)]
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackOutcome {
    Missing,
    /// In the library. `path` is where it actually is, which the library tools read; it is absolute.
    Filed {
        file: FileId,
        path: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transfer {
    pub id: TransferId,
    pub track: Position,
    pub peer: PeerName,
    /// The peer's own path for the file, recorded when the request is made. A completed download is filed from it,
    /// so a source rejected by a later failover cannot make the finished file unfindable.
    pub remote_path: String,
    pub state: TransferState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransferState {
    Requested,
    QueuedAtPeer { since: Timestamp },
    InProgress { bytes: u64 },
    Completed,
    Failed(FailureReason),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum FailureReason {
    PeerOffline,
    PeerRefused,
    PeerRefusedNonSharer,
    QueueTimeout,
    Stalled,
    TransferLost,
    SizeCheckFailed,
    LibraryWrite,
    EngineUnreachable,
    /// The bytes arrived, but they are not a file the library can read: the tagger could not parse or repair the
    /// container. The source is at fault, so the track fails over instead of being downloaded again.
    FileUnusable,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum InvariantViolation {
    #[error("track position {0:?} appears twice")]
    DuplicatePosition(Position),
    #[error("transfer {0:?} points at unknown track {1:?}")]
    TransferForUnknownTrack(TransferId, Position),
    #[error("track {0:?} has more than one active transfer")]
    SeveralActiveTransfers(Position),
    #[error("track {0:?} is filed but still has an active transfer")]
    FiledTrackStillTransferring(Position),
    #[error("release is hunting but no wanted track is missing")]
    HuntingWithNothingMissing,
    #[error("release has tracks but its tracklist was never fetched")]
    TracksWithoutTracklist,
    #[error("source {0:?} was found by a search for unknown track {1:?}")]
    SourceForUnknownTrack(String, Position),
    #[error("track {0:?} is filed or unticked but still waits to be searched")]
    HuntedTrackNotMissing(Position),
    #[error("track {0:?} is filed or unticked but still waits for a retry")]
    RetriedTrackNotMissing(Position),
}

impl TransferState {
    pub fn is_active(&self) -> bool {
        match self {
            Self::Requested | Self::QueuedAtPeer { .. } | Self::InProgress { .. } => true,
            Self::Completed | Self::Failed(_) => false,
        }
    }
}

impl FailureReason {
    /// Failures that should try the next ranked source for the track (story 9.2).
    pub fn should_failover(self) -> bool {
        match self {
            Self::PeerOffline
            | Self::PeerRefused
            | Self::PeerRefusedNonSharer
            | Self::QueueTimeout
            | Self::Stalled
            | Self::TransferLost
            | Self::SizeCheckFailed
            | Self::FileUnusable => true,
            Self::LibraryWrite | Self::EngineUnreachable => false,
        }
    }
}

impl TrackOutcome {
    pub fn is_filed(&self) -> bool {
        matches!(self, Self::Filed { .. })
    }
}

impl Release {
    /// A release before its first listing. Creating a release is `decide` on this with `Input::ReleaseListed`.
    pub fn empty(id: ReleaseId) -> Self {
        Self {
            id,
            discogs: None,
            catalog: Catalog::default(),
            scope: Scope::Other,
            added_at: None,
            tracklist_fetched: false,
            hunt: HuntState::NotHunted,
            skipped_at: None,
            hunt_paused_at: None,
            tracks: Vec::new(),
            transfers: Vec::new(),
            sources: Vec::new(),
            last_search: None,
            query_memory: None,
            library_folder: None,
            last_filed_at: None,
            download_requested_at: None,
        }
    }

    pub fn is_hunting(&self) -> bool {
        match self.hunt {
            HuntState::Hunting { .. } => true,
            HuntState::NotHunted => false,
        }
    }

    pub fn track(&self, position: &Position) -> Option<&Track> {
        self.tracks.iter().find(|track| &track.position == position)
    }

    pub fn active_transfers_for<'a>(
        &'a self,
        position: &'a Position,
    ) -> impl Iterator<Item = &'a Transfer> {
        self.transfers
            .iter()
            .filter(move |transfer| &transfer.track == position && transfer.state.is_active())
    }

    pub fn wanted_missing(&self) -> impl Iterator<Item = &Track> {
        self.tracks
            .iter()
            .filter(|track| track.wanted && !track.outcome.is_filed())
    }

    /// Album folder for I/O: the stored claim, else the parent of any filed track path.
    /// Cover, artwork and "reveal folder" use this so a missing claim with filed paths still resolves.
    #[must_use]
    pub fn album_folder(&self) -> Option<&str> {
        if let Some(folder) = self.library_folder.as_deref() {
            return Some(folder);
        }
        self.tracks.iter().find_map(|track| {
            let TrackOutcome::Filed { path, .. } = &track.outcome else {
                return None;
            };
            let parent = Path::new(path).parent()?.to_str()?;
            (!parent.is_empty()).then_some(parent)
        })
    }

    /// Rules every reachable state satisfies. Builders and property tests call this.
    pub fn check_invariants(&self) -> Result<(), InvariantViolation> {
        let mut seen = HashSet::new();
        for track in &self.tracks {
            if !seen.insert(&track.position) {
                return Err(InvariantViolation::DuplicatePosition(
                    track.position.clone(),
                ));
            }
        }
        for transfer in &self.transfers {
            if !seen.contains(&transfer.track) {
                return Err(InvariantViolation::TransferForUnknownTrack(
                    transfer.id.clone(),
                    transfer.track.clone(),
                ));
            }
        }
        for track in &self.tracks {
            let active = self.active_transfers_for(&track.position).count();
            if active > 1 {
                return Err(InvariantViolation::SeveralActiveTransfers(
                    track.position.clone(),
                ));
            }
            if active == 1 && track.outcome.is_filed() {
                return Err(InvariantViolation::FiledTrackStillTransferring(
                    track.position.clone(),
                ));
            }
        }
        if !self.tracklist_fetched && !self.tracks.is_empty() {
            return Err(InvariantViolation::TracksWithoutTracklist);
        }
        for track in &self.tracks {
            if track.hunt.is_some() && (!track.wanted || track.outcome.is_filed()) {
                return Err(InvariantViolation::HuntedTrackNotMissing(
                    track.position.clone(),
                ));
            }
            if track.retry.is_some() && (!track.wanted || track.outcome.is_filed()) {
                return Err(InvariantViolation::RetriedTrackNotMissing(
                    track.position.clone(),
                ));
            }
        }
        for source in &self.sources {
            if let FoundBy::TrackSearch(position) = &source.found_by
                && self.track(position).is_none()
            {
                return Err(InvariantViolation::SourceForUnknownTrack(
                    source.directory.clone(),
                    position.clone(),
                ));
            }
        }
        if self.is_hunting() && self.wanted_missing().next().is_none() {
            return Err(InvariantViolation::HuntingWithNothingMissing);
        }
        Ok(())
    }
}

#[cfg(test)]
mod album_folder_tests {
    use super::*;
    use crate::builder::ReleaseBuilder;

    #[test]
    fn prefers_the_stored_claim() {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .filed("A1", FileId(1))
            .build()
            .unwrap();
        release.library_folder = Some("/claimed/folder".into());
        assert_eq!(release.album_folder(), Some("/claimed/folder"));
    }

    #[test]
    fn derives_from_a_filed_path_when_the_claim_is_missing() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .filed("A1", FileId(1))
            .build()
            .unwrap();
        assert!(release.library_folder.is_none());
        assert_eq!(release.album_folder(), Some("/library/Album"));
    }

    #[test]
    fn is_none_when_nothing_is_filed() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .build()
            .unwrap();
        assert_eq!(release.album_folder(), None);
    }
}
