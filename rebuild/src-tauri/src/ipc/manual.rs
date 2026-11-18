//! Manual search (P6): find a release Discogs knows by typed words, and keep the pick as an "Other" release.

use std::sync::Arc;

use domain::DiscogsId;
use dss_core::App;
use dss_core::manual::ManualError;
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;
use crate::AppDiscogs;

/// One Discogs search hit, as the manual search page lists it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct MatchDto {
    /// Discogs release ids are small enough for u32 (Specta refuses i64 in DTOs).
    pub discogs: u32,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub label: Option<String>,
    pub format: Option<String>,
    pub catalog_number: Option<String>,
    pub thumb_url: Option<String>,
}

/// A release outside the collection, so nothing else lists it: what an earlier manual search found.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecentManualDto {
    pub release: u32,
    pub artist: String,
    pub title: String,
    /// The words that found it, so the row reads as a search rather than a release.
    pub query: Option<String>,
}

impl From<ManualError> for CommandError {
    fn from(error: ManualError) -> Self {
        match error {
            ManualError::NoToken => Self::Invalid {
                message: "Connect Discogs in Settings first".to_owned(),
            },
            ManualError::Discogs(error) => Self::Unavailable {
                message: error.to_string(),
            },
            // Not a failure the user has to fix: the release they picked is already theirs.
            ManualError::AlreadyHeld { release } => Self::Invalid {
                message: format!(
                    "That release is already in your library (release {}).",
                    release.0
                ),
            },
            ManualError::Store(error) => Self::from(error),
            ManualError::Release(error) => Self::Internal {
                message: error.to_string(),
            },
        }
    }
}

/// Releases Discogs matches for these words, best first.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn search_discogs(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<MatchDto>, CommandError> {
    let found = app
        .search_discogs(&**discogs, &query, limit.unwrap_or(10))
        .await?;
    Ok(found
        .into_iter()
        .map(|found| MatchDto {
            discogs: u32::try_from(found.discogs.0).unwrap_or(u32::MAX),
            artist: found.artist,
            title: found.title,
            year: found.year,
            label: found.label,
            format: found.format,
            catalog_number: found.catalog_number,
            thumb_url: found.thumb_url,
        })
        .collect())
}

/// Keeps the picked release as an "Other" release and opens it. Returns its id.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn keep_manual_release(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    discogs_release: u32,
) -> Result<u32, CommandError> {
    let id = app
        .keep_manual_release(&**discogs, DiscogsId(i64::from(discogs_release)))
        .await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}

/// The other-releases the user has searched for, newest first: the page's "earlier searches".
#[tauri::command]
#[specta::specta]
pub(super) async fn recent_manual_searches(
    app: State<'_, App>,
) -> Result<Vec<RecentManualDto>, CommandError> {
    let rows = app
        .read(|conn| dss_core::release::recent_manual(conn, 20))
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| RecentManualDto {
            release: u32::try_from(row.release.0).unwrap_or(u32::MAX),
            artist: row.artist,
            title: row.title,
            query: row.query,
        })
        .collect())
}

/// "Not the release you meant?" (story 13.3): swaps this release's catalog and tracklist for another Discogs
/// release, keeping the tracks already filed. Returns the release to open, which is the same row unless the pick is
/// a release the library already holds.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repick_manual_release(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    release: u32,
    discogs_release: u32,
) -> Result<u32, CommandError> {
    let id = app
        .repick_manual_release(
            &**discogs,
            domain::ReleaseId(i64::from(release)),
            DiscogsId(i64::from(discogs_release)),
        )
        .await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}
