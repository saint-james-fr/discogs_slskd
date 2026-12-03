//! Search jobs and the commands that start hunts.

mod job;

use domain::{Input, Position, ReleaseId};

pub use self::job::SearchTuning;
pub(crate) use self::job::run_search;
use crate::App;
use crate::jobs::Origin;
use crate::release::list::huntable;
use crate::release::store::load_release;
use crate::release::{HandleError, ListQuery};

impl App {
    /// "Hunt these": every release the library filter shows whose wanted tracks are missing and not hunted
    /// yet. Each one is its own `handle`, so a release that changed meanwhile is decided on its new state.
    /// Returns how many hunts started.
    pub async fn hunt_matching(&self, query: ListQuery) -> Result<u32, HandleError> {
        let ids = self.read(move |conn| huntable(conn, &query)).await?;
        self.hunt_ids(ids).await
    }

    /// "Hunt these": the releases the user ticked. Each is its own decision, so one that changed meanwhile is handled
    /// on its new state rather than on the state it had when the list was drawn. Returns how many hunts started: a
    /// release already hunted or fully filed is skipped, not an error.
    pub async fn hunt_ids(&self, ids: Vec<ReleaseId>) -> Result<u32, HandleError> {
        let mut started = 0;
        for id in ids {
            match self.hunt_or_want(id).await {
                Ok(()) => started += 1,
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(error @ HandleError::Store(_)) => return Err(error),
            }
        }
        Ok(started)
    }

    /// Hunt one release. A release with a tracklist but **no** wanted tracks cannot be hunted by `decide` (the
    /// "a wrong title is worse than a number" guard has a sibling here: hunting nothing is pointless). The user
    /// pressing Hunt on such a row has said what they want, so want every track first and then hunt. The domain
    /// invariant is unchanged: by the time `HuntRelease` arrives, the release does have wanted tracks.
    pub async fn hunt_or_want(&self, id: ReleaseId) -> Result<(), HandleError> {
        let release = self.read(move |conn| load_release(conn, id)).await?;
        let Some(release) = release else {
            return Err(HandleError::UnknownRelease(id));
        };
        if !release.tracks.is_empty() && release.tracks.iter().all(|track| !track.wanted) {
            for position in release.tracks.iter().map(|track| track.position.clone()) {
                self.handle(
                    id,
                    Input::SetTrackWanted {
                        position,
                        wanted: true,
                    },
                    Origin::User,
                )
                .await?;
            }
        }
        self.handle(id, Input::HuntRelease, Origin::User).await
    }

    /// Want one unticked track and hunt for it: start a release hunt, or force that track's search if already hunting.
    pub async fn hunt_track(&self, id: ReleaseId, position: Position) -> Result<(), HandleError> {
        self.handle(
            id,
            Input::SetTrackWanted {
                position: position.clone(),
                wanted: true,
            },
            Origin::User,
        )
        .await?;
        let release = self.read(move |conn| load_release(conn, id)).await?;
        let Some(release) = release else {
            return Err(HandleError::UnknownRelease(id));
        };
        if release.is_hunting() {
            self.handle(id, Input::SearchTrackNow { position }, Origin::User)
                .await
        } else {
            self.handle(id, Input::HuntRelease, Origin::User).await
        }
    }
}
