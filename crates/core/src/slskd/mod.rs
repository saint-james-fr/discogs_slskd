//! The slskd side of the app: the port, its HTTP adapter, and the shapes searches come back in. Every call to
//! slskd goes through `Slskd`, so tests substitute `FakeSlskd`.

mod enqueue_refusal;
mod http;
mod payload;
mod transfer_state;

use std::fmt;
use std::fmt::Write as _;
use std::sync::Arc;
use std::time::Duration;

use domain::search::PeerAnswer;
use domain::{PeerName, TransferId, TransferState};

pub use self::http::HttpSlskd;
use crate::jobs::{JobError, JobId};

/// What the app asks of slskd: `HttpSlskd` in the app, `FakeSlskd` in tests.
pub trait Slskd: Send + Sync + 'static {
    /// The link to the Soulseek network. Searching needs it connected and logged in.
    fn server(&self) -> impl Future<Output = Result<ServerStatus, SlskdError>> + Send;

    /// Starts a search under the caller's id. slskd keeps a search it refused (logged out, for one) as
    /// finished; delete it either way.
    fn start_search(
        &self,
        request: &SearchRequest,
    ) -> impl Future<Output = Result<(), SlskdError>> + Send;

    fn search(
        &self,
        id: &SearchId,
    ) -> impl Future<Output = Result<SearchProgress, SlskdError>> + Send;

    /// Ends a search that is still running. Stopping a finished one is fine.
    fn stop_search(&self, id: &SearchId) -> impl Future<Output = Result<(), SlskdError>> + Send;

    /// Every peer's answer, locked files included (marked). slskd sends none before the search has ended.
    fn responses(
        &self,
        id: &SearchId,
    ) -> impl Future<Output = Result<Vec<PeerAnswer>, SlskdError>> + Send;

    fn delete_search(&self, id: &SearchId) -> impl Future<Output = Result<(), SlskdError>> + Send;

    /// Queues one remote file from `peer`. Tests return the first observation; the monitor will poll in the app.
    fn request_download(
        &self,
        transfer: &TransferId,
        peer: &PeerName,
        remote_path: &str,
        size: u64,
    ) -> impl Future<Output = Result<TransferState, SlskdError>> + Send;

    /// slskd's latest state for a download the app asked for. `None` when slskd is not tracking it (finished or lost).
    fn poll_transfer(
        &self,
        transfer: &TransferId,
    ) -> impl Future<Output = Result<Option<TransferState>, SlskdError>> + Send;

    /// Drops a download the app queued (story 6.2's cancel). Deleting one slskd no longer tracks is fine: the point
    /// is that nothing keeps downloading.
    fn cancel_transfer(
        &self,
        transfer: &TransferId,
    ) -> impl Future<Output = Result<(), SlskdError>> + Send;
}

impl<S: Slskd> Slskd for Arc<S> {
    async fn server(&self) -> Result<ServerStatus, SlskdError> {
        S::server(self).await
    }

    async fn start_search(&self, request: &SearchRequest) -> Result<(), SlskdError> {
        S::start_search(self, request).await
    }

    async fn search(&self, id: &SearchId) -> Result<SearchProgress, SlskdError> {
        S::search(self, id).await
    }

    async fn stop_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        S::stop_search(self, id).await
    }

    async fn responses(&self, id: &SearchId) -> Result<Vec<PeerAnswer>, SlskdError> {
        S::responses(self, id).await
    }

    async fn delete_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        S::delete_search(self, id).await
    }

    async fn request_download(
        &self,
        transfer: &TransferId,
        peer: &PeerName,
        remote_path: &str,
        size: u64,
    ) -> Result<TransferState, SlskdError> {
        S::request_download(self, transfer, peer, remote_path, size).await
    }

    async fn poll_transfer(
        &self,
        transfer: &TransferId,
    ) -> Result<Option<TransferState>, SlskdError> {
        S::poll_transfer(self, transfer).await
    }

    async fn cancel_transfer(&self, transfer: &TransferId) -> Result<(), SlskdError> {
        S::cancel_transfer(self, transfer).await
    }
}

/// A version 4 GUID, which is what slskd's routes validate: searches and download batches both refuse anything
/// else (a batch enqueued with "2875:A1" is answered "The Id field must be a valid GUID/UUID").
pub(crate) fn guid() -> String {
    let mut bytes = [0_u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        // The OS random source is the only thing that can fail here. A process-local counter still separates two
        // calls; a collision would only make slskd refuse the second, which the caller reports.
        static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let count = COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        bytes[..8].copy_from_slice(&count.to_le_bytes());
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = |slice: &[u8]| {
        slice.iter().fold(String::new(), |mut out, byte| {
            let _ = write!(out, "{byte:02x}");
            out
        })
    };
    format!(
        "{}-{}-{}-{}-{}",
        hex(&bytes[..4]),
        hex(&bytes[4..6]),
        hex(&bytes[6..8]),
        hex(&bytes[8..10]),
        hex(&bytes[10..])
    )
}

/// slskd wants a GUID, and answers 500 to an id it already holds. Built from the job, its attempt and the rung
/// of the query ladder, so each attempt has its own; a job id the queue reuses can meet a search left behind by a
/// crash, which is why a search job deletes its id before starting it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SearchId(String);

impl SearchId {
    pub fn new(job: JobId, attempt: u32, rung: u16) -> Self {
        let job = job.0.cast_unsigned() & 0xFFFF_FFFF_FFFF;
        Self(format!("{attempt:08x}-{rung:04x}-4000-8000-{job:012x}"))
    }

    /// A search that belongs to no job: a manual lookup, which runs while the user waits rather than in the queue.
    /// The bytes are random so two lookups (or a crash and a retry) can never collide on an id slskd still holds.
    pub fn fresh() -> Self {
        Self(guid())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for SearchId {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchRequest {
    pub id: SearchId,
    pub text: String,
    /// How long slskd waits for another answer before ending the search.
    pub idle_timeout: Duration,
    pub response_limit: u32,
    pub file_limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchProgress {
    pub complete: bool,
    /// slskd's flags as it wrote them: `"InProgress"`, `"Completed, TimedOut"`, `"Completed, Errored"`.
    pub state: String,
    pub responses: u32,
    pub files: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServerStatus {
    pub connected: bool,
    pub logged_in: bool,
    /// On its way to logged in. A link being torn down is not.
    pub signing_in: bool,
    /// slskd's flags as it wrote them, for the engine status line.
    pub state: String,
}

/// The key slskd checks on every request. Its `Debug` never shows the value.
#[derive(Clone, PartialEq, Eq)]
pub struct SlskdApiKey(String);

impl SlskdApiKey {
    pub fn new(key: impl Into<String>) -> Self {
        Self(key.into())
    }

    pub(crate) fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for SlskdApiKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("SlskdApiKey(…)")
    }
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum SlskdError {
    #[error("slskd refused the API key")]
    Unauthorized,
    /// slskd answers but is not on the Soulseek network: its words, which name the connection state.
    #[error("slskd is not logged in to Soulseek: {0}")]
    NotLoggedIn(String),
    #[error("slskd is busy and asked to slow down")]
    RateLimited,
    /// Missing resource (search id, batch id, …). `reason` is slskd's body when present — enqueue uses it to
    /// tell peer-offline apart from a true missing route; Display stays about `what` so search jobs still retry.
    #[error("slskd has no {what}")]
    NotFound { what: String, reason: String },
    /// A request slskd turned down, in its words.
    #[error("slskd refused: {0}")]
    Refused(String),
    #[error("slskd is unreachable: {0}")]
    Unreachable(String),
    #[error("slskd sent something this app can't read: {0}")]
    Malformed(String),
}

/// slskd's 429 carries no `Retry-After`; it clears once a running search ends.
const RATE_LIMIT_RETRY: Duration = Duration::from_secs(5);
/// Logging in again after a dropped link takes slskd a few seconds to a minute.
const NOT_LOGGED_IN_RETRY: Duration = Duration::from_mins(1);
const UNREACHABLE_RETRY: Duration = Duration::from_secs(30);

impl SlskdError {
    /// How a search job should treat a slskd error. Lost searches and dropped links are retried without spending an
    /// attempt; configuration and auth failures are not.
    pub(crate) fn into_search_job_error(self) -> JobError {
        match self {
            Self::RateLimited => JobError::retry(RATE_LIMIT_RETRY, self),
            Self::NotLoggedIn(_) => JobError::retry_refunding(NOT_LOGGED_IN_RETRY, self),
            Self::Unreachable(_) => JobError::retry_refunding(UNREACHABLE_RETRY, self),
            Self::NotFound { .. } => JobError::retry(Duration::from_secs(1), self),
            Self::Unauthorized | Self::Refused(_) | Self::Malformed(_) => JobError::permanent(self),
        }
    }
}

impl From<SlskdError> for JobError {
    fn from(error: SlskdError) -> Self {
        error.into_search_job_error()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_ids_are_guids_unique_per_attempt_and_rung() {
        let id = SearchId::new(JobId(42), 3, 1);
        assert_eq!(id.as_str(), "00000003-0001-4000-8000-00000000002a");
        assert_ne!(id, SearchId::new(JobId(42), 4, 1));
        assert_ne!(id, SearchId::new(JobId(42), 3, 2));
        assert_eq!(
            SearchId::new(JobId(-1), u32::MAX, u16::MAX).as_str().len(),
            36
        );
    }

    #[test]
    fn an_api_key_never_prints() {
        assert!(!format!("{:?}", SlskdApiKey::new("secret-key")).contains("secret"));
    }
}
