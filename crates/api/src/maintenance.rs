//! The danger zone (14.5) and the connections table (14.4): what the app is doing right now, how to stop all of it,
//! and whether each thing it talks to is actually there.

use std::path::Path;

use crate::{Api, CommandError};
use dss_core::connections::{Connection, Link, connections};
use dss_core::danger::Stopped;
use dss_core::engine::LISTEN_PORT;
use serde::{Deserialize, Serialize};
use specta::Type;

/// What a danger-zone button did, in the user's words rather than as a boolean.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StoppedDto {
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
pub enum LinkDto {
    Ok,
    Pending,
    Fail,
    Idle,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionDto {
    pub name: String,
    pub link: LinkDto,
    pub detail: String,
}

/// What the danger zone needs to say before anything is pressed: how much is running.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunningDto {
    pub hunts: u32,
    pub transfers: u32,
    pub auto_search: bool,
    pub auto_transfer: bool,
}

/// The counts the three danger-zone buttons are enabled by.
pub async fn get_running<D, S, C>(api: &Api<D, S, C>) -> Result<RunningDto, CommandError> {
    let app = &api.app;
    let (hunts, transfers) = app
        .read(|conn| {
            Ok((
                u32::try_from(dss_core::danger::hunting_releases(conn)?.len()).unwrap_or(u32::MAX),
                u32::try_from(dss_core::release::active_downloading_release_count(conn)?)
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
pub async fn clear_search_queue<D, S, C>(api: &Api<D, S, C>) -> Result<StoppedDto, CommandError> {
    Ok(api.app.clear_hunts().await?.into())
}

/// "Cancel all downloads": every transfer in flight is cancelled on slskd.
pub async fn cancel_all_downloads<D, S, C>(api: &Api<D, S, C>) -> Result<StoppedDto, CommandError> {
    Ok(api.app.cancel_all_transfers().await?.into())
}

/// "Stop all automation": the stages off, the queue cleared, and the downloads when asked.
pub async fn stop_all_automation<D, S, C>(
    api: &Api<D, S, C>,
    cancel_downloads: bool,
) -> Result<StoppedDto, CommandError> {
    Ok(api.app.stop_automation(cancel_downloads).await?.into())
}

/// The connections table. The port is probed here rather than read, since only a request from outside tells the app
/// whether peers can reach it; everything else is what the app already knows.
pub async fn get_connections<D, S, C>(
    api: &Api<D, S, C>,
) -> Result<Vec<ConnectionDto>, CommandError> {
    let settings = api.app.read(dss_core::settings::current_settings).await?;
    let port = api.port.check(LISTEN_PORT).await;
    Ok(connections(
        &api.app.engine_state(),
        settings.folders.as_ref(),
        Some((LISTEN_PORT, port.reachable, port.detail)),
    )
    .into_iter()
    .map(ConnectionDto::from)
    .collect())
}

/// The build, for a bug report, the Help page's aside and the dev badge. The caller supplies the version: the
/// desktop reads its package info, the daemon its own crate version.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AppInfoDto {
    pub version: String,
    /// The folder this run keeps its store in. The dev badge's tooltip names it, so an open window always says
    /// which store it is on.
    pub data_dir: String,
    /// Set only when a dev flow started this app (`scripts/dev.sh` exports `DSS_DEV_STATUS`). Null for the app
    /// the user launched themselves, which is the badge's signal not to show at all.
    pub dev: Option<DevInfoDto>,
}

/// What a dev run resolved: the store and the library, each `dev`, `scratch`, `fresh` or `real` (the live ones).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DevInfoDto {
    pub mode: String,
    pub store: String,
    pub library: String,
}

pub fn get_app_info(version: &str, data_dir: &Path) -> AppInfoDto {
    AppInfoDto {
        version: version.to_owned(),
        data_dir: data_dir.display().to_string(),
        dev: dev_status(),
    }
}

/// The marker a dev flow exports. Absent in every run the user starts from the app itself, so the badge is a dev
/// signal and never a second source of truth about the installation.
#[expect(
    clippy::disallowed_methods,
    reason = "a dev run marks itself through the environment; this read is diagnostic and writes nothing"
)]
fn dev_status() -> Option<DevInfoDto> {
    let text = std::env::var("DSS_DEV_STATUS").ok()?;
    serde_json::from_str(&text).ok()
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
