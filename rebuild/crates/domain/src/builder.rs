use crate::release::{
    HuntState, InvariantViolation, Release, Scope, Track, TrackOutcome, Transfer, TransferState,
};
use crate::values::{DiscogsId, FileId, Position, ReleaseId, Timestamp};

/// Builds release states for tests. `build` checks the invariants, so tests can't start from a state the app
/// could never reach.
#[derive(Debug, Clone)]
#[must_use]
pub struct ReleaseBuilder {
    release: Release,
}

impl ReleaseBuilder {
    pub fn new(id: ReleaseId) -> Self {
        Self {
            release: Release {
                id,
                discogs: None,
                artist: "Artist".into(),
                title: "Album".into(),
                scope: Scope::Collection,
                hunt: HuntState::NotHunted,
                tracks: Vec::new(),
                transfers: Vec::new(),
            },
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

    pub fn tracks(mut self, positions: &[&str]) -> Self {
        self.release
            .tracks
            .extend(positions.iter().map(|position| Track {
                position: (*position).into(),
                title: format!("Track {position}"),
                duration: None,
                wanted: true,
                outcome: TrackOutcome::missing(),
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

    pub fn outcome(mut self, position: &str, outcome: TrackOutcome) -> Self {
        self.with_track(position, |track| track.outcome = outcome);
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

    pub fn build(self) -> Result<Release, InvariantViolation> {
        self.release.check_invariants()?;
        Ok(self.release)
    }

    fn with_track(&mut self, position: &str, change: impl FnOnce(&mut Track)) {
        let position = Position::from(position);
        if let Some(track) = self
            .release
            .tracks
            .iter_mut()
            .find(|track| track.position == position)
        {
            change(track);
        }
    }
}
