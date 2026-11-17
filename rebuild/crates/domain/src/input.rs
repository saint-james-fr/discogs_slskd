use std::time::Duration;

use crate::release::Scope;
use crate::values::{DiscogsId, Position};

/// Everything that can change a release: user commands and observations, one enum.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    ReleaseSynced(Box<SyncedRelease>),
    SetTrackWanted { position: Position, wanted: bool },
    HuntRelease,
}

/// A release as Discogs describes it at sync time.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncedRelease {
    pub discogs: DiscogsId,
    pub artist: String,
    pub title: String,
    pub scope: Scope,
    pub tracks: Vec<SyncedTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncedTrack {
    pub position: Position,
    pub title: String,
    pub duration: Option<Duration>,
}
