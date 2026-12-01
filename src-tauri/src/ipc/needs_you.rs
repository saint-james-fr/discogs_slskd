//! Needs you: what asks for a person, and nothing that the app is still handling (stories 11.1, 11.2, 12.2).

use dss_api::needs_you::NeedsYouView;
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// Everything that asks for a person.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_needs_you(api: State<'_, Api>) -> Result<NeedsYouView, CommandError> {
    dss_api::needs_you::get_needs_you(&api).await
}
