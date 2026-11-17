//! The real adapters, for the app build. `scratch.rs` has the same functions over fakes.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context as _;
use dss_core::clock::Clock;
use dss_core::collection::HttpDiscogs;
use dss_core::jobs::{ClaimedJob, JobError};
use dss_core::secrets::SecretStore;
use dss_core::{App, EngineJobs};
use tauri::{AppHandle, Manager};

use crate::keychain::Keychain;

pub(crate) type AppDiscogs = HttpDiscogs;

/// slskd jobs until the slskd port arrives (M2): they fail, so nothing pretends to hunt.
#[derive(Debug, Default)]
pub(crate) struct EngineUnavailable;

impl EngineJobs for EngineUnavailable {
    async fn run(&self, _job: ClaimedJob) -> Result<(), JobError> {
        Err(JobError::permanent(
            "Soulseek is not wired into this build yet",
        ))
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
