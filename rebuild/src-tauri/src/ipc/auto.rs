//! The auto stages as the page sees them (stories 7.1–7.4): the switches, the window, what blocks them, and how
//! many releases each stage would feed. A pass is the user's click or the app's own loop, never an IPC timer.

use dss_api::auto::{AutoPassDto, AutoView, ScheduleDto};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// The stages, the window, what blocks them, and what a pass would do.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_auto(api: State<'_, Api>) -> Result<AutoView, CommandError> {
    dss_api::auto::get_auto(&api).await
}

/// Saves the automation window (S11). Applies at the next claim, without a restart.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn save_schedule(
    api: State<'_, Api>,
    schedule: ScheduleDto,
) -> Result<AutoView, CommandError> {
    dss_api::auto::save_schedule(&api, schedule).await
}

/// One pass now, as if the app's own loop had reached its turn.
#[tauri::command]
#[specta::specta]
pub(super) async fn run_auto_pass(api: State<'_, Api>) -> Result<AutoPassDto, CommandError> {
    dss_api::auto::run_auto_pass(&api).await
}
