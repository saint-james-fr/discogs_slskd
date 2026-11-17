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
