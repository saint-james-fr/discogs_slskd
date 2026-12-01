#![expect(
    clippy::disallowed_types,
    reason = "list entries are parsed one by one from untyped JSON, as the Discogs adapter may"
)]

use std::sync::Arc;
use std::time::Duration;

use domain::{DiscogsId, DiscogsMatch, FetchedRelease, ListedRelease, Scope, Timestamp};
use reqwest::header::{ACCEPT, AUTHORIZATION, HeaderValue, RETRY_AFTER};
use reqwest::{Client, Response, StatusCode, Url};
use serde::de::DeserializeOwned;
use tokio::sync::Mutex;

use serde_json::Value;
use tracing::warn;

use super::payload::{
    CollectionPage, Identity, ListItem, MasterVersions, Release, SearchResults, WantsPage,
};
use super::{Discogs, DiscogsError, DiscogsList, DiscogsToken, Page, parse};
use crate::clock::Clock;

const PRODUCTION: &str = "https://api.discogs.com";
const USER_AGENT: &str = concat!("darksoulseek/", env!("CARGO_PKG_VERSION"));
/// Discogs allows 60 authenticated requests a minute; a little over a second apart stays under it.
const PRODUCTION_SPACING: Duration = Duration::from_millis(1_100);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Time to reach the API, apart from the answer deadline: a busy machine can spend seconds on a connect that
/// normally costs microseconds, and that is not the API being unreachable.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
const PER_PAGE: &str = "100";
/// One page of a master's pressings, the same cap the legacy app used. A version entry has no tracklist, so every id
/// costs a release fetch; the page size bounds what one release can ask Discogs for.
const MASTER_VERSIONS_PER_PAGE: &str = "25";
/// When a 429 comes without `Retry-After`: Discogs' budget is per minute.
const DEFAULT_RATE_LIMIT_WAIT: Duration = Duration::from_mins(1);

/// The Discogs HTTP API. Requests are spaced so a long sync stays inside the rate limit; a 429 still comes back
/// as `RateLimited` for the job runner to wait out.
#[derive(Debug)]
pub struct HttpDiscogs {
    client: Client,
    base: Url,
    clock: Arc<dyn Clock>,
    spacing: Duration,
    next_request: Mutex<Timestamp>,
}

impl HttpDiscogs {
    pub fn production(clock: Arc<dyn Clock>) -> Result<Self, DiscogsError> {
        let base =
            Url::parse(PRODUCTION).map_err(|error| DiscogsError::Malformed(error.to_string()))?;
        Self::new(base, clock, PRODUCTION_SPACING)
    }

    /// `base` is where the API lives; contract tests point it at a local server.
    pub fn new(base: Url, clock: Arc<dyn Clock>, spacing: Duration) -> Result<Self, DiscogsError> {
        // The process-start install (`core::crypto`), called here so a client built before it is never left
        // without a provider — that reads as `Unreachable` on every request.
        crate::crypto::install_crypto_provider();
        #[expect(
            clippy::disallowed_methods,
            reason = "the Discogs adapter owns its HTTP client"
        )]
        let client = Client::builder()
            .tls_backend_rustls()
            .user_agent(USER_AGENT)
            .connect_timeout(CONNECT_TIMEOUT)
            .timeout(REQUEST_TIMEOUT)
            .build()
            .map_err(|error| DiscogsError::Unreachable(error.to_string()))?;
        let next_request = Mutex::new(clock.now());
        Ok(Self {
            client,
            base,
            clock,
            spacing,
            next_request,
        })
    }

    fn url(&self, segments: &[&str], query: &[(&str, &str)]) -> Result<Url, DiscogsError> {
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|()| DiscogsError::Malformed(format!("{} is not a base URL", self.base)))?
            .pop_if_empty()
            .extend(segments);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        Ok(url)
    }

    async fn get<T: DeserializeOwned>(
        &self,
        token: &DiscogsToken,
        url: Url,
        what: &str,
    ) -> Result<T, DiscogsError> {
        self.wait_for_turn().await;
        let response = self
            .client
            .get(url)
            .header(AUTHORIZATION, authorization(token)?)
            .header(ACCEPT, "application/json")
            .send()
            .await
            .map_err(|error| DiscogsError::Unreachable(error.to_string()))?;
        let response = check_status(response, what)?;
        let body = response
            .bytes()
            .await
            .map_err(|error| DiscogsError::Unreachable(error.to_string()))?;
        serde_json::from_slice(&body)
            .map_err(|error| DiscogsError::Malformed(format!("{what}: {error}")))
    }

    async fn wait_for_turn(&self) {
        let mut next = self.next_request.lock().await;
        self.clock.sleep_until(*next).await;
        *next = self.clock.now().plus(self.spacing);
    }
}

/// Marked sensitive so the header never shows in `Debug` output or traces.
fn authorization(token: &DiscogsToken) -> Result<HeaderValue, DiscogsError> {
    let mut value = HeaderValue::from_str(&format!("Discogs token={}", token.expose()))
        .map_err(|_| DiscogsError::Unauthorized)?;
    value.set_sensitive(true);
    Ok(value)
}

/// Each entry on its own: one Discogs can't describe as a release is skipped with a warning, and the rest of
/// the page still lists.
fn listed_items(items: Vec<Value>, scope: Scope) -> Vec<ListedRelease> {
    items
        .into_iter()
        .filter_map(|item| {
            let id = item.pointer("/basic_information/id").cloned();
            match serde_json::from_value::<ListItem>(item) {
                Ok(item) => Some(parse::listed(item, scope)),
                Err(error) => {
                    warn!(?id, %error, "skipping a Discogs list entry this app can't read");
                    None
                }
            }
        })
        .collect()
}

fn check_status(response: Response, what: &str) -> Result<Response, DiscogsError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    Err(match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => DiscogsError::Unauthorized,
        StatusCode::NOT_FOUND => DiscogsError::NotFound(what.to_owned()),
        StatusCode::TOO_MANY_REQUESTS => DiscogsError::RateLimited(retry_after(&response)),
        status if status.is_server_error() => {
            DiscogsError::Unreachable(format!("{what}: HTTP {status}"))
        }
        status => DiscogsError::Malformed(format!("{what}: HTTP {status}")),
    })
}

fn retry_after(response: &Response) -> Duration {
    response
        .headers()
        .get(RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .map_or(DEFAULT_RATE_LIMIT_WAIT, Duration::from_secs)
}

impl Discogs for HttpDiscogs {
    async fn identity(&self, token: &DiscogsToken) -> Result<String, DiscogsError> {
        let url = self.url(&["oauth", "identity"], &[])?;
        let identity: Identity = self.get(token, url, "identity").await?;
        Ok(identity.username)
    }

    async fn page(
        &self,
        token: &DiscogsToken,
        username: &str,
        list: DiscogsList,
        page: u32,
    ) -> Result<Page, DiscogsError> {
        let page_number = page.to_string();
        let query = [
            ("per_page", PER_PAGE),
            ("page", page_number.as_str()),
            ("sort", "added"),
            ("sort_order", "desc"),
        ];
        match list {
            DiscogsList::Collection => {
                let url = self.url(
                    &["users", username, "collection", "folders", "0", "releases"],
                    &query,
                )?;
                let body: CollectionPage = self.get(token, url, "collection page").await?;
                Ok(Page {
                    pages: body.pagination.pages,
                    releases: listed_items(body.releases, Scope::Collection),
                })
            }
            DiscogsList::Wantlist => {
                let url = self.url(&["users", username, "wants"], &query)?;
                let body: WantsPage = self.get(token, url, "wantlist page").await?;
                Ok(Page {
                    pages: body.pagination.pages,
                    releases: listed_items(body.wants, Scope::Wantlist),
                })
            }
        }
    }

    async fn release(
        &self,
        token: &DiscogsToken,
        id: DiscogsId,
    ) -> Result<FetchedRelease, DiscogsError> {
        let url = self.url(&["releases", &id.0.to_string()], &[])?;
        let release: Release = self.get(token, url, &format!("release {}", id.0)).await?;
        Ok(parse::fetched(release))
    }

    async fn master_version_ids(
        &self,
        token: &DiscogsToken,
        master: DiscogsId,
        exclude: DiscogsId,
    ) -> Result<Vec<DiscogsId>, DiscogsError> {
        let url = self.url(
            &["masters", &master.0.to_string(), "versions"],
            &[("per_page", MASTER_VERSIONS_PER_PAGE), ("page", "1")],
        )?;
        let listed: MasterVersions = self
            .get(token, url, &format!("master {} versions", master.0))
            .await?;
        Ok(listed
            .versions
            .into_iter()
            .map(|version| DiscogsId(version.id))
            .filter(|id| *id != exclude)
            .collect())
    }

    async fn search(
        &self,
        token: &DiscogsToken,
        query: &str,
        limit: u32,
    ) -> Result<Vec<DiscogsMatch>, DiscogsError> {
        let url = self.url(
            &["database", "search"],
            &[
                ("q", query),
                ("type", "release"),
                ("per_page", &limit.to_string()),
            ],
        )?;
        let found: SearchResults = self
            .get(token, url, &format!("search for {query:?}"))
            .await?;
        Ok(found
            .results
            .unwrap_or_default()
            .into_iter()
            .map(parse::search_match)
            .collect())
    }
}
