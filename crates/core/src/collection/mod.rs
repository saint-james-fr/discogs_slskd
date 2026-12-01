//! The Discogs side of the app: the port to Discogs, its HTTP adapter, and the jobs that read it.

mod http;
mod parse;
mod payload;
mod sync;

use std::fmt;
use std::time::Duration;

use domain::{DiscogsId, DiscogsMatch, FetchedRelease, ListedRelease};

pub use self::http::HttpDiscogs;
pub(crate) use self::sync::{Fetches, SyncRun};
use crate::jobs::JobError;

/// What the app reads from Discogs: `HttpDiscogs` in the app, `FakeDiscogs` in tests. The token
/// comes with every call, read from the keychain at use time, so a reconnected account applies at once.
pub trait Discogs: Send + Sync + 'static {
    /// The account the token belongs to. How onboarding checks a token.
    fn identity(
        &self,
        token: &DiscogsToken,
    ) -> impl Future<Output = Result<String, DiscogsError>> + Send;

    /// One page of a user's collection or wantlist, newest additions first.
    fn page(
        &self,
        token: &DiscogsToken,
        username: &str,
        list: DiscogsList,
        page: u32,
    ) -> impl Future<Output = Result<Page, DiscogsError>> + Send;

    /// One release with its tracklist.
    fn release(
        &self,
        token: &DiscogsToken,
        id: DiscogsId,
    ) -> impl Future<Output = Result<FetchedRelease, DiscogsError>> + Send;

    /// The ids of a master's other pressings, one capped page in Discogs' order.
    ///
    /// A version entry carries no tracklist, so this returns ids only: the caller fetches the pressings it wants to
    /// compare, one at a time, and stops at the first that names the files.
    fn master_version_ids(
        &self,
        token: &DiscogsToken,
        master: DiscogsId,
        exclude: DiscogsId,
    ) -> impl Future<Output = Result<Vec<DiscogsId>, DiscogsError>> + Send;

    /// Releases matching typed words, for manual search (P6). Discogs ranks these; the app keeps that order.
    fn search(
        &self,
        token: &DiscogsToken,
        query: &str,
        limit: u32,
    ) -> impl Future<Output = Result<Vec<DiscogsMatch>, DiscogsError>> + Send;
}

/// A Discogs personal access token. Its `Debug` never shows the value.
#[derive(Clone, PartialEq, Eq)]
pub struct DiscogsToken(String);

impl DiscogsToken {
    pub fn new(token: impl Into<String>) -> Self {
        Self(token.into())
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for DiscogsToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("DiscogsToken(…)")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DiscogsList {
    Collection,
    Wantlist,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Page {
    pub releases: Vec<ListedRelease>,
    /// How many pages the list has; pages count from 1.
    pub pages: u32,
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
