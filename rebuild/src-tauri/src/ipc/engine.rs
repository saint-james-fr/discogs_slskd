//! The Soulseek step and the engine status. The Soulseek password and slskd API keys come in and never go back
//! out.

use dss_core::App;
use dss_core::engine::{EngineState, LISTEN_PORT, PortCheck, Severity};
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;
use super::settings::{SettingsDto, settings_dto};
use crate::{AppConnect, PortChecker};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct EngineStatusDto {
    /// Searches and transfers run only while this is true.
    pub ready: bool,
    pub severity: SeverityDto,
    pub detail: String,
    /// The Soulseek port peers connect to, which the user forwards on their router.
    pub listen_port: u16,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum SeverityDto {
    Ok,
    Pending,
    Fail,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct PortCheckDto {
    pub port: u16,
    pub reachable: bool,
    pub detail: String,
}

/// The line the shell shows for Soulseek; `engine_changed` notices say when to ask again.
#[tauri::command]
#[specta::specta]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands commands their state by value"
)]
pub(super) fn get_engine_status(app: State<'_, App>) -> EngineStatusDto {
    engine_status_dto(&app.engine_state())
}

/// `confirmSwap` after the user agreed to sign the current account out; a blank password keeps the stored one
/// for the same account.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_soulseek_account(
    app: State<'_, App>,
    username: String,
    password: String,
    confirm_swap: bool,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(
        app.save_soulseek_account(&username, &password, confirm_swap)
            .await?,
    ))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn use_external_engine(
    app: State<'_, App>,
    connect: State<'_, AppConnect>,
    url: String,
    api_key: String,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(
        app.use_external_engine(&*connect, &url, &api_key).await?,
    ))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn use_bundled_engine(app: State<'_, App>) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.use_bundled_engine().await?))
}

/// Asks from outside whether peers can reach the Soulseek port (1.7).
#[tauri::command]
#[specta::specta]
pub(super) async fn check_listen_port(
    checker: State<'_, PortChecker>,
) -> Result<PortCheckDto, CommandError> {
    let PortCheck { reachable, detail } = checker.check(LISTEN_PORT).await;
    Ok(PortCheckDto {
        port: LISTEN_PORT,
        reachable,
        detail,
    })
}

fn engine_status_dto(state: &EngineState) -> EngineStatusDto {
    let line = state.line();
    EngineStatusDto {
        ready: state.is_ready(),
        severity: match line.severity {
            Severity::Ok => SeverityDto::Ok,
            Severity::Pending => SeverityDto::Pending,
            Severity::Fail => SeverityDto::Fail,
        },
        detail: line.detail,
        listen_port: LISTEN_PORT,
    }
}
