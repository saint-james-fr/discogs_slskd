use crate::release::{
    Catalog, HuntState, InvariantViolation, Release, Scope, Track, TrackOutcome, Transfer,
    TransferState,
};
use crate::source::{FoundBy, LastSearch, QueryMemory, Source, SourceFile};
use crate::values::{DiscogsId, FileId, Position, ReleaseId, Timestamp};

/// Builds release states for tests. `build` checks the invariants, so tests can't start from a state the app
/// could never reach, and refuses a step that names a track the release doesn't have.
#[derive(Debug, Clone)]
#[must_use]
pub struct ReleaseBuilder {
    release: Release,
    unknown: Option<Position>,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum BuildError {
    #[error("builder step names unknown track {0:?}")]
    UnknownTrack(Position),
    #[error(transparent)]
    Invariant(#[from] InvariantViolation),
}

impl ReleaseBuilder {
    pub fn new(id: ReleaseId) -> Self {
        Self {
            release: Release {
                catalog: Catalog {
                    artist: "Artist".into(),
                    title: "Album".into(),
                    ..Catalog::default()
                },
                scope: Scope::Collection,
                ..Release::empty(id)
            },
            unknown: None,
        }
    }

    pub fn discogs(mut self, id: DiscogsId) -> Self {
        self.release.discogs = Some(id);
        self
    }

    pub fn scope(mut self, scope: Scope) -> Self {
        self.release.scope = scope;
        self
    }

    pub fn catalog(mut self, catalog: Catalog) -> Self {
        self.release.catalog = catalog;
        self
    }

    pub fn added_at(mut self, at: Timestamp) -> Self {
        self.release.added_at = Some(at);
        self
    }

    /// A release search that ran and found `found` sources: what makes a release "hunted" even when nothing was taken.
    pub fn last_search(mut self, found: u32) -> Self {
        self.release.last_search = Some(LastSearch {
            at: Timestamp(1),
            query: "artist album".into(),
            found,
        });
        self
    }

    /// Marks the tracklist fetched, even with no positions: a release Discogs lists no tracks for.
    pub fn tracks(mut self, positions: &[&str]) -> Self {
        self.release.tracklist_fetched = true;
        self.release
            .tracks
            .extend(positions.iter().map(|position| Track {
                position: (*position).into(),
                title: format!("Track {position}"),
                duration: None,
                wanted: true,
                outcome: TrackOutcome::Missing,
                query_memory: None,
                hunt: None,
                retry: None,
            }));
        self
    }

    pub fn unwanted(mut self, position: &str) -> Self {
        self.with_track(position, |track| track.wanted = false);
        self
    }

    /// Discogs title for a position already added with [`tracks`](Self::tracks).
    pub fn track_title(mut self, position: &str, title: &str) -> Self {
        self.with_track(position, |track| title.clone_into(&mut track.title));
        self
    }

    pub fn filed(mut self, position: &str, file: FileId) -> Self {
        self.with_track(position, |track| {
            track.outcome = TrackOutcome::Filed {
                file,
                path: format!("/library/Album/{position}.flac"),
            };
        });
        self
    }

    /// When the release's newest file landed: the Library's "Last finished" sort. Set by a filing at runtime; a test
    /// that only marks a track filed says nothing about when it happened, so it sets this itself.
    pub fn last_filed_at(mut self, at: Timestamp) -> Self {
        self.release.last_filed_at = Some(at);
        self
    }

    pub fn hunting(mut self, since: Timestamp) -> Self {
        self.release.hunt = HuntState::Hunting { since };
        self
    }

    /// A release the user skipped: its tracks are unwanted, and Auto ignores it.
    pub fn skipped(mut self, at: Timestamp) -> Self {
        self.release.skipped_at = Some(at);
        self.release.hunt = HuntState::NotHunted;
        for track in &mut self.release.tracks {
            track.wanted = false;
        }
        self
    }

    /// A Discogs duration for a track, in seconds.
    pub fn duration(mut self, position: &str, seconds: u64) -> Self {
        self.with_track(position, |track| {
            track.duration = Some(std::time::Duration::from_secs(seconds));
        });
        self
    }

    pub fn transfer(mut self, id: &str, position: &str, peer: &str, state: TransferState) -> Self {
        self.release.transfers.push(Transfer {
            id: id.into(),
            track: position.into(),
            peer: peer.into(),
            remote_path: String::new(),
            state,
        });
        self
    }

    /// A source as a release search finds it: one FLAC file per position named, under `peer`.
    pub fn source(mut self, peer: &str, positions: &[&str]) -> Self {
        let titles: Vec<String> = positions
            .iter()
            .map(|position| {
                self.release
                    .track(&Position::from(*position))
                    .map_or_else(|| format!("Track {position}"), |track| track.title.clone())
            })
            .collect();
        self.release.sources.push(Source {
            peer: peer.into(),
            directory: format!("Music\\{peer}\\Album"),
            files: titles
                .iter()
                .enumerate()
                .map(|(index, title)| SourceFile {
                    path: format!("Music\\{peer}\\Album\\{:02} {title}.flac", index + 1),
                    size: 30_000_000,
                    extension: "flac".into(),
                    bit_rate: None,
                    bit_depth: Some(16),
                    sample_rate: Some(44_100),
                    length_secs: None,
                })
                .collect(),
            free_slot: true,
            upload_speed: 1_000_000,
            queue_length: 0,
            match_score: 1000,
            found_by: FoundBy::ReleaseSearch,
            rejected_at: None,
        });
        self
    }

    pub fn query_memory(mut self, query: &str, typed: bool) -> Self {
        self.release.query_memory = Some(QueryMemory {
            query: query.into(),
            typed,
        });
        self
    }

    pub fn build(self) -> Result<Release, BuildError> {
        if let Some(position) = self.unknown {
            return Err(BuildError::UnknownTrack(position));
        }
        self.release.check_invariants()?;
        Ok(self.release)
    }

    fn with_track(&mut self, position: &str, change: impl FnOnce(&mut Track)) {
        let position = Position::from(position);
        match self
            .release
            .tracks
            .iter_mut()
            .find(|track| track.position == position)
        {
            Some(track) => change(track),
            None => {
                self.unknown.get_or_insert(position);
            }
        }
    }
}
