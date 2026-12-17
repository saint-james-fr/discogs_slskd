use std::time::Duration;

use crate::release::{Catalog, Scope, TransferState};
use crate::source::Source;
use crate::values::{DiscogsId, FileId, PeerName, Position, Timestamp, TransferId};

/// Everything that can change a release: user commands and observations, one enum.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Input {
    ReleaseListed(Box<ListedRelease>),
    ReleaseFetched(Box<FetchedRelease>),
    /// The user asked the health page to make Discogs' tracklist authoritative: files are carried to their new
    /// positions by title, then rows Discogs no longer lists are dropped (a refresh, not a sync).
    TracklistReplaced(Box<FetchedRelease>),
    SetTrackWanted {
        position: Position,
        wanted: bool,
    },
    HuntRelease,
    /// Never hunt this release: every track is unwanted, and Auto ignores it until Unskip.
    SkipRelease,
    /// "Let's hunt": clear the skip, want every track, and start a hunt.
    UnskipRelease,
    /// Pause this release's hunt: queued searches are withdrawn, sources already found are kept, and Auto leaves it
    /// alone until a manual Hunt.
    StopHunt,
    SearchFinished(Box<FinishedSearch>),
    /// The user asked for one missing track to be searched now, whatever its wait (P8). Never refused: the
    /// search is queued at user priority, which also skips the schedule window.
    SearchTrackNow {
        position: Position,
    },
    /// Manual search picked a Discogs release the library does not hold (P6, story 13.1): it becomes an "Other"
    /// release with every track wanted. The auto stages never feed an "Other" release.
    ManualRelease(Box<FetchedRelease>),
    /// Take a matched Discogs release's catalog, cover and track titles onto this release without linking it or
    /// changing its tracklist. The file is what the user keeps; the link is not the point.
    DiscogsMetadata(Box<FetchedRelease>),
    /// Manual search picked a **peer's folder** rather than a Discogs release (P6): the picked folder's file names
    /// become the tracklist, and the folder becomes the release's only source. No catalog has named this yet, so the
    /// credit is read off the folder (`lookup::guess_credit`); linking Discogs afterwards is `ManualRelease`, which
    /// keeps the tracks and sources already there.
    PickedFolder(Box<PickedFolder>),
    /// Every automatic download retry for one track is spent: search the release again, above the floor (10.4).
    RetriesExhausted {
        position: Position,
    },
    /// Queue every wanted, missing track from the best ranked source (story 6.2). The user asked, so a source a
    /// failure rejected is tried again and the retry ladder is skipped.
    DownloadBest,
    /// Automation's `DownloadBest`: the same queueing, except a source that already failed this release stays
    /// rejected, and a track waiting on its retry ladder (10.2) is left for the ladder. Without this the auto pass
    /// re-downloaded a failed release every 30 s from the same peer, ignoring both.
    AutoDownloadBest,
    /// The same, taking a source below the quality floor: only ever sent because the user chose "Take anyway"
    /// (story 8.2). `DownloadBest` stays strict, so automation can never slip below the floor.
    DownloadBestAnyway,
    /// `DownloadBest` without the title and length check: only ever sent because the user chose "Download anyway"
    /// after a refusal named a file the matcher does not trust. The quality floor still applies, and automation
    /// never sends it, so an unattended hunt stays strict.
    DownloadBestUnverified,
    /// The user cancelled the active downloads (story 6.2): the tracks stop transferring and go back to missing.
    CancelTransfers,
    /// Cancel the one active transfer for a track, leaving its siblings running.
    CancelTransfer {
        position: Position,
    },
    /// Queue only these positions from the best source; each must be wanted and missing (cherry-pick).
    DownloadTracks {
        positions: Vec<Position>,
    },
    /// Download exactly these files: the release page's plan, a cherry-pick, or one source's folder. Paths must
    /// match the source on that peer.
    DownloadPicks {
        picks: Vec<MixPick>,
        /// The user asked for the whole release, not a subset: if a source fails, a later search may hand the
        /// release to another one without asking again.
        whole_release: bool,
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
        /// The library file itself, so the library tools can find it later.
        path: String,
    },
    /// The user renamed a filed file: the track's path changes, the file itself and its id do not.
    TrackRepathed {
        position: Position,
        path: String,
    },
    /// The store still points at a path that is gone or unusable; the track goes back to missing.
    ClearStaleFile {
        position: Position,
    },
    /// The user removed this row from the release. The caller owns any file work; `file` says whether it deleted one.
    RemoveTrack {
        position: Position,
        file: bool,
    },
    /// The user deleted the filed copies of these tracks. The caller did the file work; this clears the filings.
    FiledFilesDeleted {
        positions: Vec<Position>,
    },
    /// A file already on disk (the folder held it, the index did not) is this track: no transfer involved.
    LocalFileFiled {
        position: Position,
        file: FileId,
        album_folder: String,
        /// The library file itself, so the library tools can find it later.
        path: String,
    },
}

/// One track in a mixed download: which peer and which remote file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixPick {
    pub position: Position,
    pub peer: PeerName,
    pub remote_path: String,
}

/// What a manual search found on the network, before any catalog has named it (P6). Picking it makes a release
/// whose tracklist is the folder's file names and whose only source is the folder itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PickedFolder {
    /// Read off the folder: `"Broadcast - Tender Buttons"`, or an empty artist and the leaf as the title.
    pub artist: String,
    pub title: String,
    /// The folder, with the files it holds. This is the release's first source, so downloading it is one click.
    pub source: Source,
    /// One track per file, in the folder's own order.
    pub tracks: Vec<FetchedTrack>,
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
    /// The master this pressing belongs to, when Discogs links one. Pressings of one master share their tracks, so a
    /// release whose own tracklist is only numbers can borrow its titles from another edition.
    pub master_id: Option<DiscogsId>,
    pub catalog: Catalog,
    pub tracks: Vec<FetchedTrack>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchedTrack {
    pub position: Position,
    pub title: String,
    pub duration: Option<Duration>,
}

/// One hit from a Discogs text search: enough to show a list and pick the right pressing (P6).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscogsMatch {
    pub discogs: DiscogsId,
    /// `"Artist - Title"` as Discogs sends it, split so the UI can show it on two lines.
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub label: Option<String>,
    pub format: Option<String>,
    pub catalog_number: Option<String>,
    pub thumb_url: Option<String>,
    pub cover_url: Option<String>,
}
