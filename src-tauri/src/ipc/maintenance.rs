//! The danger zone (14.5) and the connections table (14.4): what the app is doing right now, how to stop all of it,
//! and whether each thing it talks to is actually there.

use dss_api::maintenance::{AppInfoDto, ConnectionDto, RunningDto, StoppedDto};
use dss_api::update::{MANIFEST_URL, UpdateChannel, UpdateCheckDto, UpdateStatusDto, evaluate};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// The counts the three danger-zone buttons are enabled by.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_running(api: State<'_, Api>) -> Result<RunningDto, CommandError> {
    dss_api::maintenance::get_running(&api).await
}

/// "Clear search queue": every hunt stops, the sources it found stay.
#[tauri::command]
#[specta::specta]
pub(super) async fn clear_search_queue(api: State<'_, Api>) -> Result<StoppedDto, CommandError> {
    dss_api::maintenance::clear_search_queue(&api).await
}

/// "Cancel all downloads": every transfer in flight is cancelled on slskd.
#[tauri::command]
#[specta::specta]
pub(super) async fn cancel_all_downloads(api: State<'_, Api>) -> Result<StoppedDto, CommandError> {
    dss_api::maintenance::cancel_all_downloads(&api).await
}

/// "Stop all automation": the stages off, the queue cleared, and the downloads when asked.
#[tauri::command]
#[specta::specta]
pub(super) async fn stop_all_automation(
    api: State<'_, Api>,
    cancel_downloads: bool,
) -> Result<StoppedDto, CommandError> {
    dss_api::maintenance::stop_all_automation(&api, cancel_downloads).await
}

/// The connections table. The port is probed here rather than read, since only a request from outside tells the app
/// whether peers can reach it; everything else is what the app already knows.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_connections(
    api: State<'_, Api>,
) -> Result<Vec<ConnectionDto>, CommandError> {
    dss_api::maintenance::get_connections(&api).await
}

#[tauri::command]
#[specta::specta]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands commands their state by value"
)]
pub(super) fn get_app_info(handle: tauri::AppHandle, api: State<'_, Api>) -> AppInfoDto {
    let version = handle.package_info().version.to_string();
    dss_api::maintenance::get_app_info(&version, api.paths.data_dir())
}

/// Soft check against the published dist manifest. Offline or a bad body → `unknown`, never an error.
#[tauri::command]
#[specta::specta]
pub(super) async fn check_for_update(handle: tauri::AppHandle) -> UpdateCheckDto {
    let current = handle.package_info().version.to_string();
    match fetch_manifest().await {
        Ok(body) => evaluate(&current, desktop_channel(), &body),
        Err(detail) => UpdateCheckDto {
            status: UpdateStatusDto::Unknown,
            current,
            latest: None,
            notes_url: None,
            action: None,
            detail: Some(detail),
        },
    }
}

fn desktop_channel() -> UpdateChannel {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        UpdateChannel::DesktopMacosAarch64
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        UpdateChannel::DesktopMacosX64
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        UpdateChannel::DesktopWindowsNsis
    }
    #[cfg(not(any(
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
    )))]
    {
        // Desktop is macOS/Windows only; a foreign host still gets a coherent unknown path.
        UpdateChannel::DesktopMacosAarch64
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "update check is shell ops against GitHub Releases, not a domain adapter"
)]
async fn fetch_manifest() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(MANIFEST_URL)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("manifest HTTP {}", response.status()));
    }
    response.text().await.map_err(|error| error.to_string())
}
