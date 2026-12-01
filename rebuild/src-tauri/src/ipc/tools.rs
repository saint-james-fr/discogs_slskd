//! Library tools over IPC (14.3): the health audit and its per-row fixes, and the cleanup pass that tags and
//! deletes.

use dss_api::tools::{BatchResultDto, BatchRowDto, EnrichReportDto, HealthDto, TracklistCheckDto};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// Runs the three-way audit and scans every release folder: the diagnosis behind the health page.
#[tauri::command]
#[specta::specta]
pub(super) async fn library_health(
    api: State<'_, Api>,
    release: Option<u32>,
) -> Result<HealthDto, CommandError> {
    dss_api::tools::library_health(&api, release).await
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

/// Runs the tag-and-cleanup pass over the real library.
///
/// `apply: false` writes the report and changes nothing. `apply: true` re-derives the same plan and refuses any
/// deletion the report on disk does not list, so reading the report is what authorises a deletion rather than a
/// formality. It never moves a file. The file work runs off the command thread: the library is an SMB share and the
/// pass touches thousands of files.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn enrich_library(
    api: State<'_, Api>,
    apply: bool,
) -> Result<EnrichReportDto, CommandError> {
    dss_api::tools::enrich_library(&api, apply).await
}
