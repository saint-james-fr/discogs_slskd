#![expect(
    clippy::disallowed_types,
    reason = "peer answers are parsed one by one from untyped JSON, as the slskd adapter may"
)]

use std::collections::HashMap;
use std::time::Duration;

use domain::search::PeerAnswer;
use domain::{PeerName, Timestamp, TransferId, TransferState};
use reqwest::header::{CONTENT_TYPE, HeaderName, HeaderValue};
use reqwest::{Client, Method, Response, StatusCode, Url};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::Mutex;
use tracing::warn;

use super::enqueue_refusal::{self, EnqueueRefusal};
use super::payload::{self, EnqueueBatchBody, EnqueueFile, EnqueueOptions, SearchBody};
use super::transfer_state::map_slskd_transfer;
use super::{
    SearchId, SearchProgress, SearchRequest, ServerStatus, Slskd, SlskdApiKey, SlskdError,
};
use crate::transfer::batch_404::{next_misses, should_fail_transfer};
use domain::FailureReason;

/// slskd is local and answers quickly; a slow answer means it's stuck.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// Enqueue is not a local read: slskd connects to the peer inside the request and can spend longer than
/// `REQUEST_TIMEOUT` doing it. Timing out early reports a healthy engine as unreachable and retries the same peer.
const ENQUEUE_TIMEOUT: Duration = Duration::from_mins(1);
/// The time to *reach* slskd, kept apart from the answer deadline. A busy machine can take seconds to complete a
/// loopback connect that normally costs microseconds; counting that against `REQUEST_TIMEOUT` reports a healthy
/// sidecar as unreachable.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const API_KEY: HeaderName = HeaderName::from_static("x-api-key");
/// slskd's words when a search needs the Soulseek link it doesn't have.
const NOT_LOGGED_IN: &str = "must be connected and logged in";

/// slskd's HTTP API (v0), at `base`: the sidecar on loopback, or the user's own instance in External mode.
#[derive(Debug)]
pub struct HttpSlskd {
    client: Client,
    base: Url,
    api_key: HeaderValue,
    /// slskd guards `POST /searches` with a one-slot semaphore and answers 429 instead of waiting. The POST
    /// returns once the search is under way, so searches still run side by side (the search slot group); only
    /// the starts take turns here. Other clients of an external slskd can still cause a 429.
    starting: Mutex<()>,
    downloads: Mutex<HashMap<TransferId, TrackedDownload>>,
}

#[derive(Debug, Clone)]
struct TrackedDownload {
    batch_id: String,
    path: String,
    misses_404: u8,
}

impl HttpSlskd {
    pub fn new(base: Url, api_key: &SlskdApiKey) -> Result<Self, SlskdError> {
        // The process-start install (`core::crypto`), called here so a client built before it is never left
        // without a provider — that reads as `Unreachable` on every request.
        crate::crypto::install_crypto_provider();
        #[expect(
            clippy::disallowed_methods,
            reason = "the slskd adapter owns its HTTP client"
        )]
        let client = Client::builder()
            .tls_backend_rustls()
            .no_proxy()
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|error| SlskdError::Unreachable(error.to_string()))?;
        let mut api_key =
            HeaderValue::from_str(api_key.expose()).map_err(|_| SlskdError::Unauthorized)?;
        api_key.set_sensitive(true);
        Ok(Self {
            client,
            base,
            api_key,
            starting: Mutex::new(()),
            downloads: Mutex::default(),
        })
    }

    async fn poll_batch(&self, batch_id: &str) -> Result<payload::DownloadBatch, SlskdError> {
        let what = format!("download batch {batch_id}");
        self.get(&["transfers", "downloads", "batches", batch_id], &what)
            .await
    }

    /// Map an enqueue failure onto a transfer outcome when the reason is about the peer or an
    /// already-tracked download; otherwise return the error for the job runner.
    async fn enqueue_error(
        &self,
        transfer: &TransferId,
        peer: &PeerName,
        remote_path: &str,
        error: SlskdError,
    ) -> Result<TransferState, SlskdError> {
        let reason = match &error {
            SlskdError::Unreachable(text) | SlskdError::Refused(text) => text.as_str(),
            SlskdError::NotFound { reason, .. } => reason.as_str(),
            // Auth / rate / malformed are not peer enqueue refusals.
            SlskdError::Unauthorized
            | SlskdError::NotLoggedIn(_)
            | SlskdError::RateLimited
            | SlskdError::Malformed(_) => return Err(error),
        };
        match enqueue_refusal::classify(reason) {
            EnqueueRefusal::PeerOffline => Ok(TransferState::Failed(FailureReason::PeerOffline)),
            EnqueueRefusal::AlreadyQueued => {
                match self
                    .attach_existing_download(transfer, peer, remote_path)
                    .await
                {
                    Ok(Some(state)) => Ok(state),
                    // slskd said it already has the file, but we cannot see it — fail over rather than
                    // invent QueuedAtPeer without a TrackedDownload (monitor would TransferLost).
                    Ok(None) | Err(_) => Ok(TransferState::Failed(FailureReason::TransferLost)),
                }
            }
            EnqueueRefusal::Other => Err(error),
        }
    }

    /// Find a live download for this peer+path and start tracking its batch id.
    async fn attach_existing_download(
        &self,
        transfer: &TransferId,
        peer: &PeerName,
        remote_path: &str,
    ) -> Result<Option<TransferState>, SlskdError> {
        let users: Vec<payload::DownloadUser> =
            self.get(&["transfers", "downloads"], "downloads").await?;
        for user in users {
            if user.username != peer.0 {
                continue;
            }
            for directory in user.directories {
                for file in directory.files {
                    if file.filename != remote_path || file.batch_id.is_empty() {
                        continue;
                    }
                    let state = map_slskd_transfer(&file.state, file.bytes_transferred);
                    self.downloads.lock().await.insert(
                        transfer.clone(),
                        TrackedDownload {
                            batch_id: file.batch_id,
                            path: remote_path.to_owned(),
                            misses_404: 0,
                        },
                    );
                    return Ok(Some(state));
                }
            }
        }
        Ok(None)
    }

    fn url(&self, segments: &[&str]) -> Result<Url, SlskdError> {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|()| SlskdError::Malformed(format!("{} is not a base URL", self.base)))?
            .pop_if_empty()
            .extend(["api", "v0"])
            .extend(segments);
        Ok(url)
    }

    async fn send(
        &self,
        method: Method,
        segments: &[&str],
        body: Option<&SearchBody<'_>>,
        what: &str,
    ) -> Result<Response, SlskdError> {
        let bytes = body.map(|body| {
            serde_json::to_vec(body)
                .map_err(|error| SlskdError::Malformed(format!("{what}: {error}")))
        });
        let bytes = match bytes {
            None => None,
            Some(Ok(bytes)) => Some(bytes),
            Some(Err(error)) => return Err(error),
        };
        self.send_bytes(method, segments, bytes, what).await
    }

    async fn send_json_timeout<T: Serialize + ?Sized>(
        &self,
        method: Method,
        segments: &[&str],
        body: &T,
        what: &str,
        timeout: Duration,
    ) -> Result<Response, SlskdError> {
        let bytes = serde_json::to_vec(body)
            .map_err(|error| SlskdError::Malformed(format!("{what}: {error}")))?;
        self.send_bytes_timeout(method, segments, Some(bytes), what, timeout)
            .await
    }

    async fn send_bytes(
        &self,
        method: Method,
        segments: &[&str],
        body: Option<Vec<u8>>,
        what: &str,
    ) -> Result<Response, SlskdError> {
        self.send_bytes_timeout(method, segments, body, what, REQUEST_TIMEOUT)
            .await
    }

    async fn send_bytes_timeout(
        &self,
        method: Method,
        segments: &[&str],
        body: Option<Vec<u8>>,
        what: &str,
        timeout: Duration,
    ) -> Result<Response, SlskdError> {
        let mut request = self
            .client
            .request(method, self.url(segments)?)
            .timeout(timeout)
            .header(API_KEY, self.api_key.clone());
        if let Some(json) = body {
            request = request.header(CONTENT_TYPE, "application/json").body(json);
        }
        let response = request
            .send()
            .await
            .map_err(|error| SlskdError::Unreachable(error.to_string()))?;
        check_status(response, what).await
    }

    async fn get<T: DeserializeOwned>(
        &self,
        segments: &[&str],
        what: &str,
    ) -> Result<T, SlskdError> {
        let response = self.send(Method::GET, segments, None, what).await?;
        let body = response
            .bytes()
            .await
            .map_err(|error| SlskdError::Unreachable(error.to_string()))?;
        serde_json::from_slice(&body)
            .map_err(|error| SlskdError::Malformed(format!("{what}: {error}")))
    }
}

async fn check_status(response: Response, what: &str) -> Result<Response, SlskdError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let reason = payload::reason(&response.text().await.unwrap_or_default());
    Err(match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => SlskdError::Unauthorized,
        StatusCode::NOT_FOUND => SlskdError::NotFound {
            what: what.to_owned(),
            reason,
        },
        StatusCode::TOO_MANY_REQUESTS => SlskdError::RateLimited,
        StatusCode::CONFLICT if reason.contains(NOT_LOGGED_IN) => SlskdError::NotLoggedIn(reason),
        status if status.is_server_error() => {
            SlskdError::Unreachable(format!("{what}: HTTP {status}: {reason}"))
        }
        _ if reason.is_empty() => SlskdError::Refused(format!("{what}: HTTP {status}")),
        _ => SlskdError::Refused(reason),
    })
}

/// Each peer on its own: one this app can't read is skipped with a warning, and the others still count.
fn peer_answers(items: Vec<Value>) -> Vec<PeerAnswer> {
    items
        .into_iter()
        .filter_map(|item| {
            let peer = item.get("username").cloned();
            match serde_json::from_value::<payload::Response>(item) {
                Ok(response) => Some(response.into()),
                Err(error) => {
                    warn!(?peer, %error, "skipping a peer answer this app can't read");
                    None
                }
            }
        })
        .collect()
}

impl Slskd for HttpSlskd {
    async fn server(&self) -> Result<ServerStatus, SlskdError> {
        let server: payload::Server = self.get(&["server"], "server").await?;
        Ok(server.into())
    }

    async fn start_search(&self, request: &SearchRequest) -> Result<(), SlskdError> {
        let _one_at_a_time = self.starting.lock().await;
        self.send(
            Method::POST,
            &["searches"],
            Some(&SearchBody::of(request)),
            "searches",
        )
        .await
        .map(drop)
    }

    async fn search(&self, id: &SearchId) -> Result<SearchProgress, SlskdError> {
        let what = format!("search {id}");
        let search: payload::Search = self.get(&["searches", id.as_str()], &what).await?;
        Ok(search.into())
    }

    async fn stop_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        let what = format!("search {id}");
        self.send(Method::PUT, &["searches", id.as_str()], None, &what)
            .await
            .map(drop)
    }

    async fn responses(&self, id: &SearchId) -> Result<Vec<PeerAnswer>, SlskdError> {
        let what = format!("search {id}");
        let items: Vec<Value> = self
            .get(&["searches", id.as_str(), "responses"], &what)
            .await?;
        Ok(peer_answers(items))
    }

    async fn delete_search(&self, id: &SearchId) -> Result<(), SlskdError> {
        let what = format!("search {id}");
        self.send(Method::DELETE, &["searches", id.as_str()], None, &what)
            .await
            .map(drop)
    }

    async fn request_download(
        &self,
        transfer: &TransferId,
        peer: &PeerName,
        remote_path: &str,
        size: u64,
    ) -> Result<TransferState, SlskdError> {
        let retry = {
            let tracked = self.downloads.lock().await;
            tracked.get(transfer).cloned()
        };
        if let Some(existing) = retry
            && let Ok(batch) = self.poll_batch(&existing.batch_id).await
            && let Some(row) = batch
                .transfers
                .iter()
                .find(|row| row.filename == existing.path)
        {
            return Ok(map_slskd_transfer(&row.state, row.bytes_transferred));
        }
        // slskd validates the batch id as a GUID; the app's transfer id is "2875:A1" and is not one. The download
        // folder stays derived from the transfer id, which is how filing finds the file later.
        let batch_id = crate::slskd::guid();
        let destination = crate::transfer::staging_dir(transfer);
        let body = EnqueueBatchBody {
            id: &batch_id,
            username: &peer.0,
            files: vec![EnqueueFile {
                filename: remote_path,
                // The peer's size, not a placeholder: slskd aborts a transfer whose real size differs.
                size,
            }],
            options: EnqueueOptions {
                destination: &destination,
                external_id: &destination,
            },
        };
        let response = match self
            .send_json_timeout(
                Method::POST,
                &["transfers", "downloads", "batches"],
                &body,
                "enqueue download batch",
                ENQUEUE_TIMEOUT,
            )
            .await
        {
            Ok(response) => response,
            // Peer failures are transfer outcomes, not job retries: map once here onto PeerOffline.
            Err(error) => return self.enqueue_error(transfer, peer, remote_path, error).await,
        };
        let body = response
            .bytes()
            .await
            .map_err(|error| SlskdError::Unreachable(error.to_string()))?;
        let parsed: payload::EnqueueResponse = serde_json::from_slice(&body)
            .map_err(|error| SlskdError::Malformed(format!("enqueue batch: {error}")))?;
        if parsed.batch.is_none() {
            let why = parsed
                .failures
                .iter()
                .map(|failure| format!("{}: {}", failure.filename, failure.message))
                .collect::<Vec<_>>()
                .join("; ");
            if why.is_empty() {
                return Err(SlskdError::Refused(
                    "slskd enqueued none of the files".to_owned(),
                ));
            }
            return self
                .enqueue_error(transfer, peer, remote_path, SlskdError::Refused(why))
                .await;
        }
        self.downloads.lock().await.insert(
            transfer.clone(),
            TrackedDownload {
                batch_id,
                path: remote_path.to_owned(),
                misses_404: 0,
            },
        );
        Ok(TransferState::QueuedAtPeer {
            since: Timestamp(0),
        })
    }

    async fn poll_transfer(
        &self,
        transfer: &TransferId,
    ) -> Result<Option<TransferState>, SlskdError> {
        let mut tracked = self.downloads.lock().await;
        let Some(row) = tracked.get_mut(transfer) else {
            return Ok(None);
        };
        match self.poll_batch(&row.batch_id).await {
            Ok(batch) => {
                row.misses_404 = 0;
                let Some(file) = batch
                    .transfers
                    .iter()
                    .find(|file| file.filename == row.path)
                else {
                    return Ok(None);
                };
                Ok(Some(map_slskd_transfer(
                    &file.state,
                    file.bytes_transferred,
                )))
            }
            Err(SlskdError::NotFound { .. }) => {
                row.misses_404 = next_misses(row.misses_404);
                if should_fail_transfer(row.misses_404) {
                    Ok(Some(TransferState::Failed(FailureReason::TransferLost)))
                } else {
                    Ok(None)
                }
            }
            Err(error) => Err(error),
        }
    }

    async fn cancel_transfer(&self, transfer: &TransferId) -> Result<(), SlskdError> {
        // The app's transfer id names our tracking row; the batch slskd holds has its own GUID.
        let mut tracked = self.downloads.lock().await;
        let Some(row) = tracked.remove(transfer) else {
            return Ok(());
        };
        match self
            .send(
                Method::DELETE,
                &["transfers", "downloads", "all", row.batch_id.as_str()],
                None,
                "cancel a download",
            )
            .await
        {
            // Already gone is the outcome cancel wants.
            Ok(_) | Err(SlskdError::NotFound { .. }) => Ok(()),
            Err(error) => Err(error),
        }
    }
}
