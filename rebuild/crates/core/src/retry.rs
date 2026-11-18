//! Retrying a failed download (stories 10.1, 10.5). A retry is the user's own click, so it starts the automatic
//! ladder over instead of waiting for the next rung.

use domain::Input;

use crate::App;
use crate::jobs::Origin;
use crate::release::list::{retryable, retrying};
use crate::release::{HandleError, ListQuery};
use crate::store::StoreError;

/// A release in Handling: the track that failed, which try is coming, and when.
pub use crate::release::list::Retrying;

impl App {
    /// Releases the app is still handling: a failed track with automatic tries left. Not Needs you, since nobody
    /// has to decide anything yet (10.3).
    pub async fn handling(&self) -> Result<Vec<Retrying>, StoreError> {
        let query = ListQuery {
            scope: Some(domain::Scope::Collection),
            ..ListQuery::default()
        };
        self.read(move |conn| retrying(conn, &query)).await
    }

    /// "Try now" on one release: clear its tracks' waits and queue the best source again. A release whose sources
    /// are all rejected gets them back (the user asked), so one failure never strands a peer for good.
    pub async fn retry_release(&self, release: domain::ReleaseId) -> Result<(), HandleError> {
        self.handle(release, Input::DownloadBest, Origin::User)
            .await
    }

    /// "Retry these" over the library filter: every release with a track waiting for another try. Returns how many
    /// retries started. Each is its own `handle`, so a release that recovered meanwhile decides on its new state.
    pub async fn retry_matching(&self, query: ListQuery) -> Result<u32, HandleError> {
        let ids = self.read(move |conn| retryable(conn, &query)).await?;
        let mut started = 0;
        for id in ids {
            match self.retry_release(id).await {
                Ok(()) => started += 1,
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(error @ HandleError::Store(_)) => return Err(error),
            }
        }
        Ok(started)
    }
}
