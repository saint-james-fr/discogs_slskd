//! Settings and onboarding commands. Secrets come in (the Discogs token) but never go back out: the view says
//! whether each one is set.

use dss_api::settings::{AutoScopeDto, FoldersDto, PreferencesDto, SettingsDto};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

#[tauri::command]
#[specta::specta]
pub(super) async fn get_settings(api: State<'_, Api>) -> Result<SettingsDto, CommandError> {
    dss_api::settings::get_settings(&api).await
}

/// Creates the folders that don't exist yet, then stores them.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_folders(
    api: State<'_, Api>,
    folders: FoldersDto,
) -> Result<SettingsDto, CommandError> {
    dss_api::settings::save_folders(&api, folders).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn connect_discogs(
    api: State<'_, Api>,
    token: String,
) -> Result<SettingsDto, CommandError> {
    dss_api::settings::connect_discogs(&api, token).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn disconnect_discogs(api: State<'_, Api>) -> Result<SettingsDto, CommandError> {
    dss_api::settings::disconnect_discogs(&api).await
}

/// Queues a Discogs sync; `full` also refetches every tracklist. Releases arrive as notices.
#[tauri::command]
#[specta::specta]
pub(super) async fn sync_discogs(
    api: State<'_, Api>,
    full: bool,
) -> Result<SettingsDto, CommandError> {
    dss_api::settings::sync_discogs(&api, full).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn save_preferences(
    api: State<'_, Api>,
    preferences: PreferencesDto,
) -> Result<SettingsDto, CommandError> {
    dss_api::settings::save_preferences(&api, preferences).await
}

/// Saves the auto stages' library filter (story 7.2).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn save_auto_scope(
    api: State<'_, Api>,
    scope: AutoScopeDto,
) -> Result<SettingsDto, CommandError> {
    dss_api::settings::save_auto_scope(&api, scope).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn finish_onboarding(api: State<'_, Api>) -> Result<SettingsDto, CommandError> {
    dss_api::settings::finish_onboarding(&api).await
}
