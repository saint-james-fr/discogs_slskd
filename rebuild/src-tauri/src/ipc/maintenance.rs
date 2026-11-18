//! The danger zone (14.5) and the connections table (14.4): what the app is doing right now, how to stop all of it,
//! and whether each thing it talks to is actually there.

use dss_core::App;
use dss_core::connections::{Connection, Link, connections};
use dss_core::danger::Stopped;
use dss_core::engine::LISTEN_PORT;
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;
use crate::PortChecker;

/// What a danger-zone button did, in the user's words rather than as a boolean.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct StoppedDto {
    pub hunts: u32,
    pub transfers: u32,
    pub automation_off: bool,
    pub failures: Vec<String>,
}

impl From<Stopped> for StoppedDto {
    fn from(stopped: Stopped) -> Self {
        Self {
            hunts: stopped.hunts,
            transfers: stopped.transfers,
            automation_off: stopped.automation_off,
            failures: stopped.failures,
        }
    }
}

/// How one connection stands, as a word the page can style.
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum LinkDto {
    Ok,
    Pending,
    Fail,
    Idle,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConnectionDto {
    pub name: String,
    pub link: LinkDto,
    pub detail: String,
}

/// What the danger zone needs to say before anything is pressed: how much is running.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct RunningDto {
    pub hunts: u32,
    pub transfers: u32,
    pub auto_search: bool,
    pub auto_transfer: bool,
}

/// The counts the three danger-zone buttons are enabled by.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_running(app: State<'_, App>) -> Result<RunningDto, CommandError> {
    let (hunts, transfers) = app
        .read(|conn| {
            Ok((
                u32::try_from(dss_core::danger::hunting_releases(conn)?.len()).unwrap_or(u32::MAX),
                u32::try_from(dss_core::danger::downloading_releases(conn)?.len())
                    .unwrap_or(u32::MAX),
            ))
        })
        .await?;
    let preferences = app
        .read(dss_core::settings::current_settings)
        .await?
        .preferences;
    Ok(RunningDto {
        hunts,
        transfers,
        auto_search: preferences.auto_search,
        auto_transfer: preferences.auto_transfer,
    })
}

/// "Clear search queue": every hunt stops, the sources it found stay.
#[tauri::command]
#[specta::specta]
pub(super) async fn clear_search_queue(app: State<'_, App>) -> Result<StoppedDto, CommandError> {
    Ok(app.clear_hunts().await?.into())
}

/// "Cancel all downloads": every transfer in flight is cancelled on slskd.
#[tauri::command]
#[specta::specta]
pub(super) async fn cancel_all_downloads(app: State<'_, App>) -> Result<StoppedDto, CommandError> {
    Ok(app.cancel_all_transfers().await?.into())
}

/// "Stop all automation": the stages off, the queue cleared, and the downloads when asked.
#[tauri::command]
#[specta::specta]
pub(super) async fn stop_all_automation(
    app: State<'_, App>,
    cancel_downloads: bool,
) -> Result<StoppedDto, CommandError> {
    Ok(app.stop_automation(cancel_downloads).await?.into())
}

/// The connections table. The port is probed here rather than read, since only a request from outside tells the app
/// whether peers can reach it; everything else is what the app already knows.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_connections(
    app: State<'_, App>,
    checker: State<'_, PortChecker>,
) -> Result<Vec<ConnectionDto>, CommandError> {
    let settings = app.read(dss_core::settings::current_settings).await?;
    let port = checker.check(LISTEN_PORT).await;
    Ok(connections(
        &app.engine_state(),
        settings.folders.as_ref(),
        Some((LISTEN_PORT, port.reachable, port.detail)),
    )
    .into_iter()
    .map(ConnectionDto::from)
    .collect())
}

/// The build, for a bug report and the Help page's aside. Read from Tauri rather than the bundle, so the number is the
/// packaged app's own.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct AppInfoDto {
    pub version: String,
}

#[tauri::command]
#[specta::specta]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands commands their state by value"
)]
pub(super) fn get_app_info(handle: tauri::AppHandle) -> AppInfoDto {
    AppInfoDto {
        version: handle.package_info().version.to_string(),
    }
}

impl From<Connection> for ConnectionDto {
    fn from(connection: Connection) -> Self {
        Self {
            name: connection.name.to_owned(),
            link: match connection.link {
                Link::Ok => LinkDto::Ok,
                Link::Pending => LinkDto::Pending,
                Link::Fail => LinkDto::Fail,
                Link::Idle => LinkDto::Idle,
            },
            detail: connection.detail,
        }
    }
}
