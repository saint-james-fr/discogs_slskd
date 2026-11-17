use serde::{Deserialize, Serialize};

use crate::release::Release;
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
    ReleaseSearch {
        release: ReleaseId,
    },
    CancelTransfers {
        release: ReleaseId,
        transfers: Vec<TransferId>,
    },
}

/// One line of the release timeline (S6).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum History {
    Synced {
        added: Vec<Position>,
        removed: Vec<Position>,
    },
    TrackWantedChanged {
        position: Position,
        wanted: bool,
    },
    HuntStarted,
}

/// A command that doesn't apply to this release. Nothing is written.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Rejected {
    #[error("release has no track at position {0:?}")]
    UnknownTrack(Position),
    #[error("every wanted track is already in the library")]
    NothingToHunt,
    #[error("sync for Discogs release {got:?} sent to release linked to {expected:?}")]
    DiscogsMismatch {
        expected: Option<DiscogsId>,
        got: DiscogsId,
    },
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
    pub fn release(&self) -> ReleaseId {
        match self {
            Self::ReleaseSearch { release } | Self::CancelTransfers { release, .. } => *release,
        }
    }
}
