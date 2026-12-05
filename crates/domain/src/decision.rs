use serde::{Deserialize, Serialize};

use crate::peer::{PeerFilters, PeerSignal};
use crate::release::{Release, Scope};
use crate::search::RankRules;
use crate::values::{DiscogsId, Position, ReleaseId, Timestamp, TransferId};

/// What `decide` needs besides the release. No clock call happens inside the domain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    pub now: Timestamp,
    /// The user's tier order and floor, read from settings for each input.
    pub ranking: RankRules,
    /// Offline skips and non-sharer peers, read fresh for each input.
    pub peers: PeerFilters,
    /// How long an offline skip runs (accrued only while the app runs).
    pub offline_skip_window_ms: u64,
    /// How long a non-sharer refusal is remembered.
    pub non_sharer_memory_ms: u64,
}

impl Default for Context {
    fn default() -> Self {
        Self {
            now: Timestamp(0),
            ranking: RankRules::DEFAULT,
            peers: PeerFilters::default(),
            offline_skip_window_ms: 3_600_000,
            non_sharer_memory_ms: 30 * 24 * 3_600_000,
        }
    }
}

/// The outcome of one input: the new state plus everything to persist with it, in one transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub release: Release,
    pub jobs: Vec<JobPayload>,
    /// Queued jobs that no longer apply, removed in the same transaction. A job already running finishes, and
    /// `decide` ignores what it reports.
    pub withdraw: Vec<JobPayload>,
    pub peer_signals: Vec<PeerSignal>,
    pub history: Vec<History>,
}

/// I/O to run later. Enqueued in the same transaction as the state change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum JobPayload {
    /// The tracklist, which collection and wantlist pages don't carry.
    FetchRelease {
        release: ReleaseId,
        discogs: DiscogsId,
    },
    ReleaseSearch {
        release: ReleaseId,
    },
    /// One wanted track no release-search source holds (P8). Other releases' files count when the duration fits.
    TrackSearch {
        release: ReleaseId,
        track: Position,
    },
    CancelTransfers {
        release: ReleaseId,
        transfers: Vec<TransferId>,
    },
    /// Ask slskd to download one remote file for an existing transfer row.
    RequestTransfers {
        release: ReleaseId,
        transfer: TransferId,
        peer: crate::values::PeerName,
        remote_path: String,
        /// The peer's size for that file. slskd aborts a transfer whose real size differs, so this cannot be a guess;
        /// payloads queued before the field existed carry 0 and the job reads it from the source instead.
        #[serde(default)]
        size: u64,
    },
    /// Put the release's cover inside its audio files, or beside them when the container cannot hold a picture.
    CoverArt {
        release: ReleaseId,
    },
    /// Move a completed download into the library and file the track.
    FileTrack {
        release: ReleaseId,
        transfer: TransferId,
        position: Position,
        remote_path: String,
    },
    /// Lists the Discogs collection then the wantlist, newest additions first. Incremental stops at the first
    /// page that changes nothing; full walks every page and fetches every known tracklist again. Enqueued by the
    /// app (onboarding, launch, the user), never by `decide`.
    DiscogsSync {
        full: bool,
    },
}

/// One line of the release timeline (S6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum History {
    /// First seen on a Discogs list, or moved to another scope.
    Listed {
        scope: Scope,
    },
    TracklistFetched {
        added: Vec<Position>,
        removed: Vec<Position>,
    },
    /// Discogs changed the artist, title, other metadata or the date added.
    CatalogChanged,
    TrackWantedChanged {
        position: Position,
        wanted: bool,
    },
    HuntStarted,
    /// No wanted track is missing any more, whether filed or unticked.
    HuntEnded,
    HuntStopped,
    /// The user said never hunt this release; its tracks are unwanted and Auto ignores it.
    Skipped,
    /// `hidden` sources held a file whose size contradicts its claimed quality (S2).
    Searched {
        track: Option<Position>,
        query: String,
        found: u32,
        hidden: u32,
    },
    DownloadQueued {
        peer: crate::values::PeerName,
    },
    FailedOver {
        position: Position,
        from: crate::values::PeerName,
        to: crate::values::PeerName,
    },
    TrackFiled {
        position: Position,
    },
    /// The user renamed a filed file; the track's path changed.
    TrackRepathed {
        position: Position,
    },
    /// The user cleared a filed path that no longer exists on disk.
    StaleFileCleared {
        position: Position,
    },
    /// The user removed this row from the release; the tracklist no longer lists it.
    TrackRemoved {
        position: Position,
        /// The caller also deleted and logged the filed file.
        file: bool,
    },
    /// The user deleted filed copies; the rows stay, missing and huntable.
    FiledFilesDeleted {
        positions: Vec<Position>,
    },
    /// The user asked for a track search now, skipping its wait (P8).
    SearchForced {
        position: Position,
    },
    /// Every automatic download retry for this track is spent, so the release was searched again (10.4).
    RetriesExhausted {
        position: Position,
    },
    /// The user cancelled the release's downloads (story 6.2).
    TransfersCancelled,
    /// A transfer failed and no other source could take the track over (S2, 9.3). Without this line a failure with
    /// nothing to fail over to left no record at all, so Diagnostics showed a track that had simply stopped.
    TransferFailed {
        position: Position,
        peer: crate::values::PeerName,
    },
    /// S6: a run of older attempts, standing in for itself in the timeline after compaction. `attempts` is how many
    /// entries it replaced, and `line` is the latest one's own words.
    Compacted {
        attempts: u32,
        line: String,
    },
}

/// A command that doesn't apply to this release. Nothing is written.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Rejected {
    #[error("release has no track at position {0:?}")]
    UnknownTrack(Position),
    #[error("no wanted track is missing from the library")]
    NothingToHunt,
    #[error("track {0:?} is not wanted")]
    TrackNotWanted(Position),
    #[error("track {0:?} still has an active transfer")]
    TrackTransferring(Position),
    #[error("sync for Discogs release {got:?} sent to release linked to {expected:?}")]
    DiscogsMismatch { expected: DiscogsId, got: DiscogsId },
    #[error("tracklist has position {0:?} twice")]
    DuplicatePosition(Position),
    #[error("tracklist has a track without a position")]
    BlankPosition,
    #[error("cannot download: {0}")]
    NothingToDownload(DownloadBlocked),
    #[error("the best source is below the quality floor")]
    BelowQualityFloor,
    #[error("no transfer {0:?} on this release")]
    UnknownTransfer(TransferId),
    #[error("no download on this release is running")]
    NothingToCancel,
}

/// Why a download command queued nothing. A bare "no source" hid the difference between a folder that does not
/// hold the track, a file the matcher does not trust, and a release nothing is missing from — the user cannot act
/// on any of those the same way.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DownloadBlocked {
    #[error("the release has no source folder yet")]
    NoSources,
    #[error("every wanted track is already filed or downloading")]
    NothingMissing,
    #[error("no source folder holds track {0:?}")]
    NoFileForTrack(Position),
    #[error("the file for track {position:?} is not a confident match ({problem})")]
    UnverifiedFile {
        position: Position,
        problem: MatchProblem,
    },
    #[error("the folder no longer holds the file it was ranked with")]
    SourceChanged,
    #[error("the peer did not report the file size")]
    UnknownSize,
    #[error("no download was chosen")]
    NothingChosen,
}

/// Which half of [`crate::search::verified_match`] the file failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum MatchProblem {
    #[error("the name does not match the title")]
    Title,
    #[error("the length is more than 5 s off")]
    Length,
}

impl Decision {
    pub fn unchanged(release: &Release) -> Self {
        Self {
            release: release.clone(),
            jobs: Vec::new(),
            withdraw: Vec::new(),
            peer_signals: Vec::new(),
            history: Vec::new(),
        }
    }

    /// True when nothing needs to be written or announced.
    pub fn is_noop(&self, before: &Release) -> bool {
        self.jobs.is_empty()
            && self.withdraw.is_empty()
            && self.peer_signals.is_empty()
            && self.history.is_empty()
            && &self.release == before
    }
}

impl JobPayload {
    /// The release the job works for; `None` for app-wide jobs.
    pub const fn release(&self) -> Option<ReleaseId> {
        match self {
            Self::FetchRelease { release, .. }
            | Self::ReleaseSearch { release }
            | Self::TrackSearch { release, .. }
            | Self::CancelTransfers { release, .. }
            | Self::RequestTransfers { release, .. }
            | Self::CoverArt { release }
            | Self::FileTrack { release, .. } => Some(*release),
            Self::DiscogsSync { .. } => None,
        }
    }
}
