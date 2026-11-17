//! The Discogs side of the app: the port to Discogs and the jobs that read it.

use std::time::Duration;

use domain::{DiscogsId, FetchedRelease};

use crate::jobs::JobError;

/// What the app reads from Discogs. The HTTP adapter is built in `src-tauri`; tests use `FakeDiscogs`.
pub trait Discogs: Send + Sync + 'static {
    /// One release with its tracklist.
    fn release(
        &self,
        id: DiscogsId,
    ) -> impl Future<Output = Result<FetchedRelease, DiscogsError>> + Send;
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum DiscogsError {
    #[error("Discogs refused the token")]
    Unauthorized,
    #[error("Discogs has no {0}")]
    NotFound(String),
    #[error("Discogs asked to slow down for {0:?}")]
    RateLimited(Duration),
    #[error("Discogs is unreachable: {0}")]
    Unreachable(String),
    #[error("Discogs sent something this app can't read: {0}")]
    Malformed(String),
}

/// How long a job waits after Discogs couldn't be reached.
const UNREACHABLE_RETRY: Duration = Duration::from_mins(1);

impl From<DiscogsError> for JobError {
    fn from(error: DiscogsError) -> Self {
        match error {
            DiscogsError::RateLimited(after) => Self::retry(after, error),
            DiscogsError::Unreachable(_) => Self::retry(UNREACHABLE_RETRY, error),
            DiscogsError::Unauthorized | DiscogsError::NotFound(_) | DiscogsError::Malformed(_) => {
                Self::permanent(error)
            }
        }
    }
}
