use crate::release::{
    Catalog, HuntState, InvariantViolation, Release, Scope, Track, TrackOutcome, Transfer,
    TransferState,
};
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
            }));
        self
    }

    pub fn unwanted(mut self, position: &str) -> Self {
        self.with_track(position, |track| track.wanted = false);
        self
    }

    pub fn filed(mut self, position: &str, file: FileId) -> Self {
        self.with_track(position, |track| {
            track.outcome = TrackOutcome::Filed { file }
        });
        self
    }

    pub fn hunting(mut self, since: Timestamp) -> Self {
        self.release.hunt = HuntState::Hunting { since };
        self
    }

    pub fn transfer(mut self, id: &str, position: &str, peer: &str, state: TransferState) -> Self {
        self.release.transfers.push(Transfer {
            id: id.into(),
            track: position.into(),
            peer: peer.into(),
            state,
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
