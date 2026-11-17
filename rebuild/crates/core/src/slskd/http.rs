#![expect(
    clippy::disallowed_types,
    reason = "peer answers are parsed one by one from untyped JSON, as the slskd adapter may"
)]

use std::time::Duration;

use domain::PeerName;
use domain::search::PeerAnswer;
use reqwest::header::{CONTENT_TYPE, HeaderName, HeaderValue};
use reqwest::{Client, Method, Response, StatusCode, Url};
use serde::de::DeserializeOwned;
use serde_json::Value;
use tokio::sync::Mutex;
use tracing::warn;

use super::payload::{self, SearchBody};
use super::{
    SearchId, SearchProgress, SearchRequest, ServerStatus, Slskd, SlskdApiKey, SlskdError,
};

/// slskd is local and answers quickly; a slow answer means it's stuck.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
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
}

impl HttpSlskd {
    pub fn new(base: Url, api_key: &SlskdApiKey) -> Result<Self, SlskdError> {
        // Fails only if a provider is already installed, which is just as good.
        drop(rustls::crypto::ring::default_provider().install_default());
        #[expect(
            clippy::disallowed_methods,
            reason = "the slskd adapter owns its HTTP client"
        )]
        let client = Client::builder()
            .tls_backend_rustls()
            .no_proxy()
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
        })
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
        let mut request = self
            .client
            .request(method, self.url(segments)?)
            .header(API_KEY, self.api_key.clone());
        if let Some(body) = body {
            let json = serde_json::to_vec(body)
                .map_err(|error| SlskdError::Malformed(format!("{what}: {error}")))?;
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
        StatusCode::NOT_FOUND => SlskdError::NotFound(what.to_owned()),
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
        _transfer: &domain::TransferId,
        _peer: &PeerName,
        _remote_path: &str,
    ) -> Result<domain::TransferState, SlskdError> {
        Err(SlskdError::Refused(
            "transfer enqueue is not wired on HttpSlskd yet".into(),
        ))
    }

    async fn poll_transfer(
        &self,
        _transfer: &domain::TransferId,
    ) -> Result<Option<domain::TransferState>, SlskdError> {
        Ok(None)
    }
}
