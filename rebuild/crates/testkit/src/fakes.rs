use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, MutexGuard, PoisonError};

use domain::{
    DiscogsId, DiscogsMatch, FetchedRelease, JobPayload, ListedRelease, Scope, Timestamp,
};
use dss_core::collection::{Discogs, DiscogsError, DiscogsList, DiscogsToken, Page};
use dss_core::jobs::{ClaimedJob, JobError, JobExecutor};
use dss_core::secrets::{SecretError, SecretKey, SecretStore};
use tokio::sync::mpsc;

use crate::fixtures::DiscogsRelease;

/// The token `FakeDiscogs` accepts unless told otherwise, and the account it belongs to.
pub const DISCOGS_TOKEN: &str = "fake-discogs-token";
pub const DISCOGS_USER: &str = "collector";
/// The Soulseek account `World::new` signs in with.
pub const SOULSEEK_USER: &str = "world-digger";
pub const SOULSEEK_PASSWORD: &str = "world-password";

/// Discogs as lists and a map of releases. Tests add what Discogs would answer, newest additions first, and read
/// back which requests were made.
#[derive(Debug)]
pub struct FakeDiscogs {
    state: Mutex<FakeDiscogsState>,
}

#[derive(Debug)]
struct FakeDiscogsState {
    token: DiscogsToken,
    page_size: usize,
    collection: Vec<ListedRelease>,
    wantlist: Vec<ListedRelease>,
    releases: HashMap<DiscogsId, FetchedRelease>,
    /// What a scripted query finds, keyed by the words it matches (`starts_with`, case-insensitive). Lets a test
    /// say "this search finds these" without needing a release row for each.
    searches: Vec<(String, Vec<DiscogsMatch>)>,
    failures: VecDeque<DiscogsError>,
    failures_on: HashMap<String, DiscogsError>,
    requests: Vec<String>,
    last_added: Timestamp,
}

impl Default for FakeDiscogs {
    fn default() -> Self {
        Self {
            state: Mutex::new(FakeDiscogsState {
                token: DiscogsToken::new(DISCOGS_TOKEN),
                page_size: 100,
                collection: Vec::new(),
                wantlist: Vec::new(),
                releases: HashMap::new(),
                searches: Vec::new(),
                failures: VecDeque::new(),
                failures_on: HashMap::new(),
                requests: Vec::new(),
                last_added: Timestamp(1_700_000_000_000),
            }),
        }
    }
}

impl FakeDiscogs {
    fn state(&self) -> MutexGuard<'_, FakeDiscogsState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds the release to the top of the list its scope names, dated after every earlier addition, and makes
    /// it fetchable.
    pub fn add(&self, release: &DiscogsRelease) {
        let mut state = self.state();
        state.last_added = Timestamp(state.last_added.0 + 1_000);
        let listed = ListedRelease {
            added_at: Some(state.last_added),
            ..release.listed.clone()
        };
        let list = match release.listed.scope {
            Scope::Collection => &mut state.collection,
            Scope::Wantlist => &mut state.wantlist,
            Scope::Other => return state.insert_release(release),
        };
        list.retain(|known| known.discogs != listed.discogs);
        list.insert(0, listed);
        state.insert_release(release);
    }

    /// Another copy of a release already in the collection, added now: Discogs lists both.
    pub fn add_copy(&self, release: &DiscogsRelease) {
        let mut state = self.state();
        state.last_added = Timestamp(state.last_added.0 + 1_000);
        let listed = ListedRelease {
            added_at: Some(state.last_added),
            ..release.listed.clone()
        };
        state.collection.insert(0, listed);
    }

    /// Changes what Discogs answers for the release (its page), without moving it in any list.
    pub fn edit(&self, release: &DiscogsRelease) {
        self.state().insert_release(release);
    }

    /// Removes the release from both lists, as when the user deletes it on Discogs. It stays fetchable.
    pub fn remove(&self, discogs: DiscogsId) {
        let mut state = self.state();
        state.collection.retain(|listed| listed.discogs != discogs);
        state.wantlist.retain(|listed| listed.discogs != discogs);
    }

    pub fn set_page_size(&self, size: usize) {
        self.state().page_size = size.max(1);
    }

    /// The next request fails with `error`, whatever it is.
    pub fn fail_next(&self, error: DiscogsError) {
        self.state().failures.push_back(error);
    }

    /// The first request named `request` (as `requests` spells it) fails with `error`; later ones succeed.
    pub fn fail_on(&self, request: &str, error: DiscogsError) {
        self.state().failures_on.insert(request.to_owned(), error);
    }

    /// Every request so far, as `"identity"`, `"collection 2"`, `"wantlist 1"`, `"release 1001"`.
    pub fn requests(&self) -> Vec<String> {
        self.state().requests.clone()
    }

    /// Requests are recorded, then the token is checked, then queued failures apply.
    fn begin(
        &self,
        token: &DiscogsToken,
        request: String,
    ) -> Result<MutexGuard<'_, FakeDiscogsState>, DiscogsError> {
        let mut state = self.state();
        if *token != state.token {
            state.requests.push(request);
            return Err(DiscogsError::Unauthorized);
        }
        if let Some(error) = state.failures_on.remove(&request) {
            state.requests.push(request);
            return Err(error);
        }
        state.requests.push(request);
        if let Some(error) = state.failures.pop_front() {
            return Err(error);
        }
        Ok(state)
    }
}

impl FakeDiscogsState {
    fn insert_release(&mut self, release: &DiscogsRelease) {
        self.releases
            .insert(release.fetched.discogs, release.fetched.clone());
    }
}

impl Discogs for FakeDiscogs {
    async fn identity(&self, token: &DiscogsToken) -> Result<String, DiscogsError> {
        drop(self.begin(token, "identity".to_owned())?);
        Ok(DISCOGS_USER.to_owned())
    }

    async fn page(
        &self,
        token: &DiscogsToken,
        username: &str,
        list: DiscogsList,
        page: u32,
    ) -> Result<Page, DiscogsError> {
        let name = match list {
            DiscogsList::Collection => "collection",
            DiscogsList::Wantlist => "wantlist",
        };
        let state = self.begin(token, format!("{name} {page}"))?;
        if username != DISCOGS_USER {
            return Err(DiscogsError::NotFound(format!("user {username}")));
        }
        let entries = match list {
            DiscogsList::Collection => &state.collection,
            DiscogsList::Wantlist => &state.wantlist,
        };
        let size = state.page_size;
        let pages = u32::try_from(entries.len().div_ceil(size).max(1)).unwrap_or(u32::MAX);
        let start = usize::try_from(page.saturating_sub(1))
            .unwrap_or(usize::MAX)
            .saturating_mul(size);
        let releases = entries.iter().skip(start).take(size).cloned().collect();
        Ok(Page { releases, pages })
    }

    async fn release(
        &self,
        token: &DiscogsToken,
        id: DiscogsId,
    ) -> Result<FetchedRelease, DiscogsError> {
        let state = self.begin(token, format!("release {}", id.0))?;
        state
            .releases
            .get(&id)
            .cloned()
            .ok_or_else(|| DiscogsError::NotFound(format!("release {}", id.0)))
    }

    /// The fake knows no masters: the legacy repair is exercised against the real API, not in scenarios.
    async fn master_version_ids(
        &self,
        token: &DiscogsToken,
        master: DiscogsId,
        _exclude: DiscogsId,
    ) -> Result<Vec<DiscogsId>, DiscogsError> {
        drop(self.begin(token, format!("master {} versions", master.0))?);
        Ok(Vec::new())
    }

    /// Matches on its searchable text and returns them in Discogs' order (best first). A test can script what a
    /// query finds; with nothing scripted it matches the release's `Artist - Title` by prefix, like Discogs tends to.
    async fn search(
        &self,
        token: &DiscogsToken,
        query: &str,
        limit: u32,
    ) -> Result<Vec<DiscogsMatch>, DiscogsError> {
        let state = self.begin(token, format!("search {query:?}"))?;
        let wanted = query.trim().to_lowercase();
        let mut matches: Vec<DiscogsMatch> = state
            .searches
            .iter()
            .filter(|(needle, _)| wanted.starts_with(&needle.to_lowercase()))
            .flat_map(|(_, found)| found.clone())
            .collect();
        matches.extend(
            state
                .releases
                .values()
                .filter(|release| {
                    // Discogs matches words, not the whole phrase: every typed word has to appear in
                    // "Artist - Title", which is how a partial title still finds the release.
                    let line = format!("{} - {}", release.catalog.artist, release.catalog.title)
                        .to_lowercase();
                    wanted.split_whitespace().all(|word| line.contains(word))
                })
                .map(|release| DiscogsMatch {
                    discogs: release.discogs,
                    artist: release.catalog.artist.clone(),
                    title: release.catalog.title.clone(),
                    year: release.catalog.year,
                    label: release.catalog.label.clone(),
                    format: release.catalog.format.clone(),
                    catalog_number: release.catalog.catalog_number.clone(),
                    thumb_url: release.catalog.thumb_url.clone(),
                    cover_url: release.catalog.cover_url.clone(),
                }),
        );
        matches.truncate(usize::try_from(limit).unwrap_or(usize::MAX));
        Ok(matches)
    }
}

/// A keychain in memory.
#[derive(Debug, Default)]
pub struct MemorySecrets {
    values: Mutex<HashMap<SecretKey, String>>,
}

impl MemorySecrets {}

impl SecretStore for MemorySecrets {
    fn get(&self, key: SecretKey) -> Result<Option<String>, SecretError> {
        Ok(self
            .values
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&key)
            .cloned())
    }

    fn set(&self, key: SecretKey, value: &str) -> Result<(), SecretError> {
        self.values
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(key, value.to_owned());
        Ok(())
    }

    fn delete(&self, key: SecretKey) -> Result<(), SecretError> {
        self.values
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&key);
        Ok(())
    }
}

/// Wraps an executor and reports the payload of every job it runs.
#[derive(Debug)]
pub struct Recorded<E> {
    inner: E,
    ran: mpsc::UnboundedSender<JobPayload>,
}

impl<E> Recorded<E> {
    /// The executor, and the payloads of the jobs it ran.
    pub fn new(inner: E) -> (Self, mpsc::UnboundedReceiver<JobPayload>) {
        let (ran, payloads) = mpsc::unbounded_channel();
        (Self { inner, ran }, payloads)
    }
}

impl<E: JobExecutor> JobExecutor for Recorded<E> {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        // A closed receiver means nobody is reading the record any more; the job still runs.
        drop(self.ran.send(job.payload.clone()));
        self.inner.execute(job).await
    }
}
