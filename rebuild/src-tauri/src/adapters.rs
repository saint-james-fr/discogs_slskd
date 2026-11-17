//! The real adapters, for the app build. `scratch.rs` has the same functions over fakes.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context as _;
use domain::search::PeerAnswer;
use dss_core::App;
use dss_core::clock::Clock;
use dss_core::collection::HttpDiscogs;
use dss_core::secrets::SecretStore;
use dss_core::slskd::{SearchId, SearchProgress, SearchRequest, ServerStatus, Slskd, SlskdError};
use tauri::{AppHandle, Manager};

use crate::keychain::Keychain;

pub(crate) type AppDiscogs = HttpDiscogs;

/// slskd until the engine modes arrive (M2-U6). The engine is never ready, so search jobs wait in the queue
/// and nothing calls this.
#[derive(Debug, Default)]
pub(crate) struct EngineUnavailable;

const UNAVAILABLE: &str = "Soulseek is not set up in this build yet";

impl Slskd for EngineUnavailable {
    async fn server(&self) -> Result<ServerStatus, SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }

    async fn start_search(&self, _request: &SearchRequest) -> Result<(), SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }

    async fn search(&self, _id: &SearchId) -> Result<SearchProgress, SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }

    async fn stop_search(&self, _id: &SearchId) -> Result<(), SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }

    async fn responses(&self, _id: &SearchId) -> Result<Vec<PeerAnswer>, SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }

    async fn delete_search(&self, _id: &SearchId) -> Result<(), SlskdError> {
        Err(SlskdError::Unreachable(UNAVAILABLE.to_owned()))
    }
}

pub(crate) type AppEngine = EngineUnavailable;

pub(crate) fn data_dir(handle: &AppHandle) -> anyhow::Result<PathBuf> {
    handle
        .path()
        .app_data_dir()
        .context("resolving the app data directory")
}

pub(crate) fn secrets(_data_dir: &Path) -> Arc<dyn SecretStore> {
    Arc::new(Keychain)
}

pub(crate) fn discogs(clock: Arc<dyn Clock>) -> anyhow::Result<AppDiscogs> {
    HttpDiscogs::production(clock).context("building the Discogs client")
}

pub(crate) const fn engine() -> AppEngine {
    EngineUnavailable
}

/// Nothing to prepare: the user onboards through the UI. Returns whether it onboarded (never, here).
#[expect(
    clippy::unused_async,
    reason = "same signature as scratch's prepare, which onboards"
)]
pub(crate) async fn prepare(
    _app: &App,
    _discogs: &AppDiscogs,
    _data_dir: &Path,
) -> anyhow::Result<bool> {
    Ok(false)
}
