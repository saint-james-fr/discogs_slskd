use serde::{Deserialize, Serialize};

use crate::release::{Release, Scope};
use crate::values::{DiscogsId, Position, ReleaseId, Timestamp, TransferId};

/// What `decide` needs besides the release. No clock call happens inside the domain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Context {
    pub now: Timestamp,
}

/// The outcome of one input: the new state plus everything to persist with it, in one transaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Decision {
    pub release: Release,
    pub jobs: Vec<JobPayload>,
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
    CancelTransfers {
        release: ReleaseId,
        transfers: Vec<TransferId>,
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
}

/// A command that doesn't apply to this release. Nothing is written.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Rejected {
    #[error("release has no track at position {0:?}")]
    UnknownTrack(Position),
    #[error("no wanted track is missing from the library")]
    NothingToHunt,
    #[error("sync for Discogs release {got:?} sent to release linked to {expected:?}")]
    DiscogsMismatch { expected: DiscogsId, got: DiscogsId },
    #[error("tracklist has position {0:?} twice")]
    DuplicatePosition(Position),
    #[error("tracklist has a track without a position")]
    BlankPosition,
}

impl Decision {
    pub fn unchanged(release: &Release) -> Self {
        Self {
            release: release.clone(),
            jobs: Vec::new(),
            history: Vec::new(),
        }
    }

    /// True when nothing needs to be written or announced.
    pub fn is_noop(&self, before: &Release) -> bool {
        self.jobs.is_empty() && self.history.is_empty() && &self.release == before
    }
}

impl JobPayload {
    /// The release the job works for; `None` for app-wide jobs.
    pub const fn release(&self) -> Option<ReleaseId> {
        match self {
            Self::FetchRelease { release, .. }
            | Self::ReleaseSearch { release }
            | Self::CancelTransfers { release, .. } => Some(*release),
            Self::DiscogsSync { .. } => None,
        }
    }
}
