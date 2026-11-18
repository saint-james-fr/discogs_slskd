use std::time::Duration;

use crate::release::{Catalog, Scope, TransferState};
use crate::source::Source;
use crate::values::{DiscogsId, FileId, PeerName, Position, Timestamp, TransferId};

/// Everything that can change a release: user commands and observations, one enum.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    ReleaseListed(Box<ListedRelease>),
    ReleaseFetched(Box<FetchedRelease>),
    SetTrackWanted {
        position: Position,
        wanted: bool,
    },
    HuntRelease,
    /// Back to not hunted: queued searches are withdrawn, sources already found are kept.
    StopHunt,
    SearchFinished(Box<FinishedSearch>),
    /// The user asked for one missing track to be searched now, whatever its wait (P8). Never refused: the
    /// search is queued at user priority, which also skips the schedule window.
    SearchTrackNow {
        position: Position,
    },
    /// Every automatic download retry for one track is spent: search the release again, above the floor (10.4).
    RetriesExhausted {
        position: Position,
    },
    /// Queue every wanted, missing track from the best ranked source (story 6.2).
    DownloadBest,
    /// The same, taking a source below the quality floor: only ever sent because the user chose "Take anyway"
    /// (story 8.2). `DownloadBest` stays strict, so automation can never slip below the floor.
    DownloadBestAnyway,
    /// Queue only these positions from the best source; each must be wanted and missing (cherry-pick).
    DownloadTracks {
        positions: Vec<Position>,
    },
    /// One track from each named peer (story 6.5). Paths must match the source on that peer.
    QueueMix {
        picks: Vec<MixPick>,
    },
    /// A transfer monitor observation or a job reporting slskd state.
    TransferObserved {
        transfer: TransferId,
        state: TransferState,
    },
    /// The library job finished; the track now holds `file`.
    TrackFiled {
        transfer: TransferId,
        position: Position,
        file: FileId,
        album_folder: String,
    },
}

/// One track in a mixed download: which peer and which remote file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixPick {
    pub position: Position,
    pub peer: PeerName,
    pub remote_path: String,
}

/// What one search found, already matched to the release (`search::best_match`) but not yet size-checked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedSearch {
    pub target: SearchTarget,
    pub query: String,
    /// The user typed the query rather than taking the suggested one.
    pub typed: bool,
    pub sources: Vec<Source>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SearchTarget {
    Release,
    Track(Position),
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
