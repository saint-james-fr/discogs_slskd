//! Manual search (P6): find a release on Discogs by typed words, and turn the pick into an "Other" release. The
//! release is created through `decide`, so its scope, tracks and timeline follow the same rules as everything else.

use domain::{DiscogsMatch, FetchedRelease, Input};

use crate::App;
use crate::collection::{Discogs, DiscogsError};
use crate::jobs::Origin;
use crate::release::HandleError;
use crate::store::StoreError;

/// Why a manual search could not run or a pick could not be kept.
#[derive(Debug, thiserror::Error)]
pub enum ManualError {
    #[error("a Discogs token is required")]
    NoToken,
    #[error("Discogs could not search: {0}")]
    Discogs(#[from] DiscogsError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Release(#[from] HandleError),
}

impl App {
    /// Releases matching the typed words, best first, as Discogs ranks them.
    pub async fn search_discogs(
        &self,
        discogs: &impl Discogs,
        query: &str,
        limit: u32,
    ) -> Result<Vec<DiscogsMatch>, ManualError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        Ok(discogs.search(&token, query, limit).await?)
    }

    /// Keeps the release the user picked as an "Other" release, with every track wanted. Returns its id.
    ///
    /// A release the library already holds is merged rather than duplicated, so re-picking one is safe (13.3).
    pub async fn keep_manual_release(
        &self,
        discogs: &impl Discogs,
        id: domain::DiscogsId,
    ) -> Result<domain::ReleaseId, ManualError> {
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        let fetched = discogs.release(&token, id).await?;
        self.keep_fetched_release(fetched).await
    }

    /// The same, for a release the caller already fetched (a fake in a test, or a cached pick).
    pub async fn keep_fetched_release(
        &self,
        fetched: FetchedRelease,
    ) -> Result<domain::ReleaseId, ManualError> {
        let discogs = fetched.discogs;
        // An id this library already knows is merged; a new one gets a row first, so `handle` has an aggregate.
        let known = self
            .read(move |conn| crate::release::store::release_id_for_discogs(conn, discogs))
            .await?;
        let id = match known {
            Some(id) => id,
            // The row is created on the writer, which is the only connection that may write.
            None => self
                .writer()
                .call(move |conn| crate::release::store::create_empty_release(conn))
                .await
                .map_err(StoreError::from)??,
        };
        self.handle(id, Input::ManualRelease(Box::new(fetched)), Origin::User)
            .await?;
        Ok(id)
    }
}

/// The keychain failing is a Discogs call that could not be made, not an app fault.
impl From<crate::secrets::SecretError> for ManualError {
    fn from(error: crate::secrets::SecretError) -> Self {
        Self::Discogs(DiscogsError::Unreachable(error.to_string()))
    }
}
