use std::time::Duration;

use crate::release::{Catalog, Scope};
use crate::values::{DiscogsId, Position, Timestamp};

/// Everything that can change a release: user commands and observations, one enum.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    ReleaseListed(Box<ListedRelease>),
    ReleaseFetched(Box<FetchedRelease>),
    SetTrackWanted { position: Position, wanted: bool },
    HuntRelease,
}

/// A release on a collection or wantlist page. Pages carry no tracklist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedRelease {
    pub discogs: DiscogsId,
    pub scope: Scope,
    pub catalog: Catalog,
    /// When it was added to that list.
    pub added_at: Option<Timestamp>,
}

/// A release from `GET /releases/{id}`: the tracklist, and the metadata again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedRelease {
    pub discogs: DiscogsId,
    pub catalog: Catalog,
    pub tracks: Vec<FetchedTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedTrack {
    pub position: Position,
    pub title: String,
    pub duration: Option<Duration>,
}
