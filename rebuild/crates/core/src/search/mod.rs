//! Search jobs and the commands that start hunts.

mod job;

use domain::Input;

pub use self::job::SearchTuning;
pub(crate) use self::job::run_search;
use crate::App;
use crate::jobs::Origin;
use crate::release::list::huntable;
use crate::release::{HandleError, ListQuery};

impl App {
    /// "Hunt these": every release the library filter shows whose wanted tracks are missing and not hunted
    /// yet. Each one is its own `handle`, so a release that changed meanwhile is decided on its new state.
    /// Returns how many hunts started.
    pub async fn hunt_matching(&self, query: ListQuery) -> Result<u32, HandleError> {
        let ids = self.read(move |conn| huntable(conn, &query)).await?;
        self.hunt_ids(ids).await
    }

    /// "Hunt these": the releases the user ticked. Each is its own `handle`, so one that changed meanwhile is decided
    /// on its new state rather than on the state it had when the list was drawn. Returns how many hunts started: a
    /// release already hunted or fully filed is skipped, not an error.
    pub async fn hunt_ids(&self, ids: Vec<domain::ReleaseId>) -> Result<u32, HandleError> {
        let mut started = 0;
        for id in ids {
            match self.handle(id, Input::HuntRelease, Origin::User).await {
                Ok(()) => started += 1,
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(error @ HandleError::Store(_)) => return Err(error),
            }
        }
        Ok(started)
    }
}
