//! Statistics and diagnostics (15.1, 15.2, 15.4): the counts, the doctor's checks, and the text bundle a user can
//! attach to a report.

use dss_api::diagnostics::{DiagnosticsView, JobsView, LiveView, RepairDto, StatisticsView};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// The counts the Statistics page shows.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_statistics(api: State<'_, Api>) -> Result<StatisticsView, CommandError> {
    dss_api::diagnostics::get_statistics(&api).await
}

/// Runs the integrity checks.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_diagnostics(api: State<'_, Api>) -> Result<DiagnosticsView, CommandError> {
    dss_api::diagnostics::get_diagnostics(&api).await
}

/// The background queue as the Jobs page lists it: totals for the filters, and one row per release/kind/reason
/// problem rather than one row per job.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_jobs(api: State<'_, Api>) -> Result<JobsView, CommandError> {
    dss_api::diagnostics::get_jobs(&api).await
}

/// Deletes failed jobs. Queued and running work is untouched: this only clears the failed history a monitor shows.
#[tauri::command]
#[specta::specta]
pub(super) async fn clear_failed_jobs(api: State<'_, Api>) -> Result<u32, CommandError> {
    dss_api::diagnostics::clear_failed_jobs(&api).await
}

/// Rewrites the stored rollups the library list reads. Derived data only: no track, source or file is touched, and
/// only releases whose rollup disagrees are written.
#[tauri::command]
#[specta::specta]
pub(super) async fn repair_rollups(api: State<'_, Api>) -> Result<RepairDto, CommandError> {
    dss_api::diagnostics::repair_rollups(&api).await
}

/// Writes the diagnostics bundle to `<data dir>/diagnostics.txt` and returns where it went, so the page can offer to
/// open the folder rather than pasting a wall of text.
#[tauri::command]
#[specta::specta]
pub(super) async fn write_diagnostics(api: State<'_, Api>) -> Result<String, CommandError> {
    dss_api::diagnostics::write_diagnostics(&api).await
}

/// What the app is doing right now and what it has been doing. `areas` and `level` filter the feed; an empty `areas`
/// means every area.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_live(
    api: State<'_, Api>,
    areas: Vec<String>,
    level: Option<String>,
    limit: Option<u32>,
) -> Result<LiveView, CommandError> {
    dss_api::diagnostics::get_live(&api, areas, level, limit).await
}
