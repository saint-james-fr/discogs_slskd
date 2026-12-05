//! Library tools over IPC (14.3): maintenance scan, per-row fixes, and bulk apply from a saved report.

use dss_api::tools::MaintenanceApplyOptions;
use dss_api::tools::{
    BatchResultDto, BatchRowDto, EnrichReportDto, MaintenanceDto,
    MaintenanceProgress as ProgressPayload, TracklistCheckDto,
};
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, State};
use tauri_specta::Event as _;

use super::CommandError;
use crate::ipc::Api;

/// Scan or bulk-apply ticks for the Maintenance determinate progress bar.
#[derive(Debug, Clone, Serialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(super) struct MaintenanceProgress {
    pub op: String,
    pub phase: String,
    pub done: u32,
    pub total: u32,
    pub status: String,
}

impl From<ProgressPayload> for MaintenanceProgress {
    fn from(progress: ProgressPayload) -> Self {
        Self {
            op: progress.op,
            phase: progress.phase,
            done: progress.done,
            total: progress.total,
            status: progress.status,
        }
    }
}

/// One maintenance scan: health findings and bulk plan, one saved report.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn library_maintenance(
    api: State<'_, Api>,
    handle: AppHandle,
    release: Option<u32>,
) -> Result<MaintenanceDto, CommandError> {
    dss_api::tools::library_maintenance(&api, release, move |progress| {
        let event = MaintenanceProgress::from(progress);
        if let Err(failure) = event.emit(&handle) {
            tracing::warn!(%failure, "could not send maintenance scan progress to the webview");
        }
    })
    .await
}

/// Hydrates a maintenance session from a saved report (newest on disk when the path is omitted).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn load_library_maintenance(
    api: State<'_, Api>,
    json_path: Option<String>,
) -> Result<MaintenanceDto, CommandError> {
    dss_api::tools::load_library_maintenance(&api, json_path).await
}

/// Applies the bulk plan from a maintenance report JSON (no second scan).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn apply_library_maintenance(
    api: State<'_, Api>,
    handle: AppHandle,
    json_path: String,
    options: MaintenanceApplyOptions,
) -> Result<EnrichReportDto, CommandError> {
    dss_api::tools::apply_library_maintenance(&api, json_path, options, move |progress| {
        let event = MaintenanceProgress::from(progress);
        if let Err(failure) = event.emit(&handle) {
            tracing::warn!(%failure, "could not send maintenance apply progress to the webview");
        }
    })
    .await
}

/// Renames a filed track's file to its title and repoints the store.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn rename_track(
    api: State<'_, Api>,
    release: u32,
    position: String,
) -> Result<String, CommandError> {
    dss_api::tools::rename_track(&api, release, position).await
}

/// Renames the files behind `rows`, one at a time, and reports every result.
///
/// It goes through `rename_filed_track`, the one rename path: a free name is chosen first (`unique_file_name`) and the
/// store is told the new path before the row is reported. The page sends chunks so it can show progress and stop
/// between them, and one failure does not stop the rest. The log gets the moves that really happened, because it is
/// what another app follows.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn rename_tracks(
    api: State<'_, Api>,
    rows: Vec<BatchRowDto>,
) -> Result<BatchResultDto, CommandError> {
    dss_api::tools::rename_tracks(&api, rows).await
}

/// Files the files behind `rows` into the missing tracks their names point at, one at a time.
///
/// Filing tags the file and marks the track filed; it never moves it. The page chunks the list the same way it chunks
/// a rename, so a long rescue list shows progress.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn file_tracks(
    api: State<'_, Api>,
    rows: Vec<BatchRowDto>,
) -> Result<BatchResultDto, CommandError> {
    dss_api::tools::file_tracks(&api, rows).await
}

/// Clears a filed track whose library path is gone or unusable.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn clear_stale_filed(
    api: State<'_, Api>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::tools::clear_stale_filed(&api, release, position).await
}

/// Maps an orphan folder to a Discogs release and files its audio.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn adopt_orphan_folder(
    api: State<'_, Api>,
    folder: String,
    discogs_release: u32,
    scope: dss_api::library::ScopeDto,
) -> Result<dss_api::tools::AdoptOrphanFolderDto, CommandError> {
    dss_api::tools::adopt_orphan_folder(&api, folder, discogs_release, scope).await
}

/// Drops one duplicate copy after the user picked which path to keep.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn drop_duplicate_copy(
    api: State<'_, Api>,
    release: u32,
    keeper_path: String,
    drop_path: String,
) -> Result<(), CommandError> {
    dss_api::tools::drop_duplicate_copy(&api, release, keeper_path, drop_path).await
}

/// Writes the release's title and track number into a filed file.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn write_track_tags(
    api: State<'_, Api>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::tools::write_track_tags(&api, release, position).await
}

/// Deletes a library file no track points at.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn delete_untracked(
    api: State<'_, Api>,
    path: String,
) -> Result<(), CommandError> {
    dss_api::tools::delete_untracked(&api, path).await
}

/// Deletes one filed track's file, appends it to the delete log, and returns the track to missing.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn delete_filed_track(
    api: State<'_, Api>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::tools::delete_filed_track(&api, release, position).await
}

/// Removes a row from a release, deleting and logging its file when the row is filed.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn remove_track(
    api: State<'_, Api>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::tools::remove_track(&api, release, position).await
}

/// Deletes every filed file of a release, logging each path. Returns how many files were removed.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn delete_release_files(
    api: State<'_, Api>,
    release: u32,
) -> Result<u32, CommandError> {
    dss_api::tools::delete_release_files(&api, release).await
}

/// Append-only delete/rename TSV for Rekordbox and other external libraries.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn read_library_path_log(
    api: State<'_, Api>,
    kind: String,
) -> Result<String, CommandError> {
    dss_api::tools::read_library_path_log(&api, kind).await
}

/// Compares the store's tracklist with the linked Discogs pressing.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn check_tracklist(
    api: State<'_, Api>,
    release: u32,
) -> Result<TracklistCheckDto, CommandError> {
    dss_api::tools::check_tracklist(&api, release).await
}

/// Makes the linked Discogs tracklist authoritative, carrying filed files to their new positions by title.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn refresh_tracklist(
    api: State<'_, Api>,
    release: u32,
) -> Result<(), CommandError> {
    dss_api::tools::refresh_tracklist(&api, release).await
}

/// Files a file the folder already holds into the missing track its name points at.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn file_local_file(
    api: State<'_, Api>,
    release: u32,
    position: String,
    path: String,
) -> Result<(), CommandError> {
    dss_api::tools::file_local_file(&api, release, position, path).await
}

/// Stops the running cleanup pass at its next file or folder. It writes nothing and its command reports
/// `canceled: true`, so the page does not pretend a report exists.
#[expect(
    clippy::needless_pass_by_value,
    reason = "a Tauri command receives its state by value; this one only borrows it"
)]
#[tauri::command]
#[specta::specta]
pub(super) fn cancel_cleanup(api: State<'_, Api>) {
    dss_api::tools::cancel_cleanup(&api);
}

/// How many filed paths a repoint would rewrite, so the page can say it before the button becomes live.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repoint_preview(
    api: State<'_, Api>,
    from: String,
) -> Result<u32, CommandError> {
    dss_api::tools::repoint_preview(&api, from).await
}

/// Rewrites every filed path from the old library root to the new one. The files are assumed already moved (the
/// user moved the folder); this only makes the store agree.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repoint_library_root(
    api: State<'_, Api>,
    from: String,
    to: String,
) -> Result<u32, CommandError> {
    dss_api::tools::repoint_library_root(&api, from, to).await
}
