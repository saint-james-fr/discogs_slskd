//! "Bring my library over": what today's app left on this machine, and importing it (M6-U1). The old database is
//! only ever read; the import is idempotent, so the button can be pressed again without creating anything twice.

use crate::{Api, CommandError};
use dss_core::legacy::{self, LegacyStatus};
use dss_runtime::Paths;
use serde::Serialize;
use specta::Type;

/// Where the old app kept its database, when this posture may import from it at all.
fn legacy_db(paths: &Paths) -> Result<std::path::PathBuf, CommandError> {
    paths
        .legacy_db()
        .map(std::path::Path::to_path_buf)
        .ok_or_else(|| CommandError::Internal {
            message: "This installation has no old desktop app to import from.".to_owned(),
        })
}

/// What there is to bring over, as the page shows it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LegacyStatusDto {
    pub found: bool,
    pub releases: u32,
    pub files: u32,
    pub has_env: bool,
}

impl From<LegacyStatus> for LegacyStatusDto {
    fn from(status: LegacyStatus) -> Self {
        Self {
            found: status.found,
            releases: status.releases,
            files: status.files,
            has_env: status.has_env,
        }
    }
}

/// Whether there is anything to import, and how much, so the page can offer the button only when it would do
/// something. Reading a database that is not there is not an error.
pub fn get_legacy_status<D, S, C>(api: &Api<D, S, C>) -> Result<LegacyStatusDto, CommandError> {
    Ok(legacy::status(&legacy_db(&api.paths)?)?.into())
}

/// What the import did, in numbers rather than a "done" the page cannot show.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportedDto {
    pub releases: u32,
    pub skipped: u32,
    pub guessed_tracks: u32,
    pub unreadable_files: u32,
    pub settings: Vec<String>,
    /// Named, never valued: which secrets the import wrote to the secrets store.
    pub secrets: Vec<String>,
    /// How many folder paths the old `.env` supplied.
    pub folders: u32,
    /// Whether the old `.env` was found at all. False with no secrets is the one answer worth acting on.
    pub env_found: bool,
}

/// Imports today's app: releases, settings, the `.env`'s secrets, and the account, so the app opens on the migrated
/// collection instead of on onboarding.
pub async fn import_legacy<D, S, C>(api: &Api<D, S, C>) -> Result<ImportedDto, CommandError> {
    let app = &api.app;
    let legacy = legacy_db(&api.paths)?;
    let env_found = legacy::legacy_env_path(&legacy).is_file();
    let outcome = app.import_from(&legacy).await?;
    Ok(ImportedDto {
        releases: outcome.imported.releases,
        skipped: outcome.imported.skipped,
        guessed_tracks: outcome.imported.guessed_tracks,
        unreadable_files: outcome.imported.unreadable_files,
        settings: outcome
            .imported
            .settings
            .into_iter()
            .map(str::to_owned)
            .collect(),
        secrets: outcome.secrets.into_iter().map(str::to_owned).collect(),
        folders: u32::try_from(outcome.folders).unwrap_or(u32::MAX),
        env_found,
    })
}
