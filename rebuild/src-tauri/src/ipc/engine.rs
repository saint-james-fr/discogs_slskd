//! The Soulseek step and the engine status. The Soulseek password and slskd API keys come in and never go back
//! out.

use dss_api::engine::{EngineStatusDto, PortCheckDto};
use dss_api::settings::SettingsDto;
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// The line the shell shows for Soulseek; `engine_changed` notices say when to ask again.
#[tauri::command]
#[specta::specta]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands commands their state by value"
)]
pub(super) fn get_engine_status(api: State<'_, Api>) -> EngineStatusDto {
    dss_api::engine::get_engine_status(&api)
}

/// `confirmSwap` after the user agreed to sign the current account out; a blank password keeps the stored one
/// for the same account.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_soulseek_account(
    api: State<'_, Api>,
    username: String,
    password: String,
    confirm_swap: bool,
) -> Result<SettingsDto, CommandError> {
    dss_api::engine::save_soulseek_account(&api, username, password, confirm_swap).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn use_external_engine(
    api: State<'_, Api>,
    url: String,
    api_key: String,
) -> Result<SettingsDto, CommandError> {
    dss_api::engine::use_external_engine(&api, url, api_key).await
}

#[tauri::command]
#[specta::specta]
pub(super) async fn use_bundled_engine(api: State<'_, Api>) -> Result<SettingsDto, CommandError> {
    dss_api::engine::use_bundled_engine(&api).await
}

/// Asks from outside whether peers can reach the Soulseek port (1.7).
#[tauri::command]
#[specta::specta]
pub(super) async fn check_listen_port(api: State<'_, Api>) -> Result<PortCheckDto, CommandError> {
    dss_api::engine::check_listen_port(&api).await
}
