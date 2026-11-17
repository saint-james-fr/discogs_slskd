use std::collections::HashSet;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::values::{DiscogsId, FileId, PeerName, Position, ReleaseId, Timestamp, TransferId};

/// The aggregate: the only owner of acquisition state for one release.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Release {
    pub id: ReleaseId,
    pub discogs: Option<DiscogsId>,
    pub artist: String,
    pub title: String,
    pub scope: Scope,
    pub hunt: HuntState,
    pub tracks: Vec<Track>,
    pub transfers: Vec<Transfer>,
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
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TrackOutcome {
    Missing,
    Filed { file: FileId },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transfer {
    pub id: TransferId,
    pub track: Position,
    pub peer: PeerName,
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
}

impl TransferState {
    pub fn is_active(&self) -> bool {
        match self {
            Self::Requested | Self::QueuedAtPeer { .. } | Self::InProgress { .. } => true,
            Self::Completed | Self::Failed(_) => false,
        }
    }
}

impl TrackOutcome {
    pub fn is_filed(&self) -> bool {
        matches!(self, Self::Filed { .. })
    }
}

impl Release {
    /// A release before its first sync. Creating a release is `decide` on this with `Input::ReleaseSynced`.
    pub fn empty(id: ReleaseId) -> Self {
        Self {
            id,
            discogs: None,
            artist: String::new(),
            title: String::new(),
            scope: Scope::Other,
            hunt: HuntState::NotHunted,
            tracks: Vec::new(),
            transfers: Vec::new(),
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
        if self.is_hunting() && self.wanted_missing().next().is_none() {
            return Err(InvariantViolation::HuntingWithNothingMissing);
        }
        Ok(())
    }
}
