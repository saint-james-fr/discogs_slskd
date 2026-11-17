//! The webview's contract: commands, their DTOs and the notice event. `just bindings` turns this module into
//! `web/src/shared/ipc/bindings.ts`; `just check` fails when the two differ.

use domain::{ReleaseId, ReleaseStatus, Scope, Track};
use dss_core::App;
use dss_core::release::{self, ReleaseSummary, list_summaries};
use dss_core::store::StoreError;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{State, Wry};
use tauri_specta::{Builder, Event, collect_commands, collect_events};

mod settings;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseRow {
    pub id: u32,
    pub artist: String,
    pub title: String,
    pub scope: ScopeDto,
    pub status: StatusDto,
    pub wanted: u32,
    pub filed: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseView {
    pub release: ReleaseRow,
    pub tracks: Vec<TrackRow>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackRow {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
    pub wanted: bool,
    pub filed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScopeDto {
    Collection,
    Wantlist,
    Other,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StatusDto {
    NoTracks,
    Complete,
    NothingWanted,
    Transferring,
    Hunting,
    NotHunted,
}

/// What the UI hears. `InvalidateAll` when the bridge fell behind and some notices were lost.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Notice {
    ReleaseChanged { release: u32 },
    InvalidateAll,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum CommandError {
    /// The user can fix it: a field, a missing step, a refused token.
    Invalid {
        message: String,
    },
    /// Something outside the app (Discogs) didn't answer; trying again later may work.
    Unavailable {
        message: String,
    },
    Internal {
        message: String,
    },
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        Self::Internal {
            message: error.to_string(),
        }
    }
}

pub fn builder() -> Builder<Wry> {
    Builder::<Wry>::new()
        .commands(collect_commands![
            list_releases,
            get_release,
            settings::get_settings,
            settings::save_folders,
            settings::connect_discogs,
            settings::disconnect_discogs,
            settings::sync_discogs,
            settings::save_preferences,
            settings::finish_onboarding,
        ])
        .events(collect_events![Notice])
        .disable_serde_phases()
        .mocks()
}

#[tauri::command]
#[specta::specta]
async fn list_releases(app: State<'_, App>) -> Result<Vec<ReleaseRow>, CommandError> {
    let summaries = app.read(list_summaries).await?;
    summaries.iter().map(release_row).collect()
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
async fn get_release(
    app: State<'_, App>,
    release_id: u32,
) -> Result<Option<ReleaseView>, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    let Some(detail) = app.read(move |conn| release::get_release(conn, id)).await? else {
        return Ok(None);
    };
    Ok(Some(ReleaseView {
        release: release_row(&detail.summary)?,
        tracks: detail.tracks.iter().map(track_row).collect(),
    }))
}

pub fn ipc_id(id: ReleaseId) -> Result<u32, CommandError> {
    u32::try_from(id.0).map_err(|_| CommandError::Internal {
        message: format!("release id {} does not fit the IPC id type", id.0),
    })
}

fn release_row(summary: &ReleaseSummary) -> Result<ReleaseRow, CommandError> {
    Ok(ReleaseRow {
        id: ipc_id(summary.id)?,
        artist: summary.artist.clone(),
        title: summary.title.clone(),
        scope: match summary.scope {
            Scope::Collection => ScopeDto::Collection,
            Scope::Wantlist => ScopeDto::Wantlist,
            Scope::Other => ScopeDto::Other,
        },
        status: match summary.rollup.status() {
            ReleaseStatus::NoTracks => StatusDto::NoTracks,
            ReleaseStatus::Complete => StatusDto::Complete,
            ReleaseStatus::NothingWanted => StatusDto::NothingWanted,
            ReleaseStatus::Transferring => StatusDto::Transferring,
            ReleaseStatus::Hunting => StatusDto::Hunting,
            ReleaseStatus::NotHunted => StatusDto::NotHunted,
        },
        wanted: summary.rollup.wanted,
        filed: summary.rollup.filed,
    })
}

fn track_row(track: &Track) -> TrackRow {
    TrackRow {
        position: track.position.0.clone(),
        title: track.title.clone(),
        duration_seconds: track
            .duration
            .map(|duration| u32::try_from(duration.as_secs()).unwrap_or(u32::MAX)),
        wanted: track.wanted,
        filed: track.outcome.is_filed(),
    }
}
