//! The library report: what the health scan found, written once for a person and once for a tool.
//!
//! The page builds both strings from the scan it is showing, so the report is what the user sees (including the rows
//! a fix removed) rather than a second, staler scan. The command only writes them beside the app's other output.

use dss_api::report::ReportPathsDto;
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// Writes the library report the page just built. Both files live beside the app's other output, never in the music
/// tree, and the JSON is output only: nothing here reads it back.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_library_report(
    api: State<'_, Api>,
    markdown: String,
    json: String,
) -> Result<ReportPathsDto, CommandError> {
    dss_api::report::save_library_report(&api, markdown, json).await
}
