//! The Soulseek step and the engine status. The Soulseek password and slskd API keys come in and never go back
//! out.

use crate::settings::{SettingsDto, settings_dto};
use crate::{Api, CommandError};
use dss_core::engine::{Connect, EngineState, LISTEN_PORT, PortCheck, Severity};
use serde::Serialize;
use specta::Type;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatusDto {
    /// Searches and transfers run only while this is true.
    pub ready: bool,
    pub severity: SeverityDto,
    pub detail: String,
    /// The Soulseek port peers connect to, which the user forwards on their router.
    pub listen_port: u16,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SeverityDto {
    Ok,
    Pending,
    Fail,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PortCheckDto {
    pub port: u16,
    pub reachable: bool,
    pub detail: String,
}

/// The line the shell shows for Soulseek; `engine_changed` notices say when to ask again.
pub fn get_engine_status<D, S, C>(api: &Api<D, S, C>) -> EngineStatusDto {
    engine_status_dto(&api.app.engine_state())
}

/// `confirmSwap` after the user agreed to sign the current account out; a blank password keeps the stored one
/// for the same account.
pub async fn save_soulseek_account<D, S, C>(
    api: &Api<D, S, C>,
    username: String,
    password: String,
    confirm_swap: bool,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(
        api.app
            .save_soulseek_account(&username, &password, confirm_swap)
            .await?,
    ))
}

pub async fn use_external_engine<D, S, C: Connect>(
    api: &Api<D, S, C>,
    url: String,
    api_key: String,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(
        api.app
            .use_external_engine(&api.connect, &url, &api_key)
            .await?,
    ))
}

pub async fn use_bundled_engine<D, S, C>(api: &Api<D, S, C>) -> Result<SettingsDto, CommandError> {
    // The image ships the daemon alone: there is no slskd binary to supervise. The desktop still has one.
    if api.paths.is_daemon() {
        return Err(CommandError::Unavailable {
            message: "This server has no bundled engine. Point Settings at your own slskd instead."
                .to_owned(),
        });
    }
    Ok(settings_dto(api.app.use_bundled_engine().await?))
}

/// Asks from outside whether peers can reach the Soulseek port (1.7).
pub async fn check_listen_port<D, S, C>(api: &Api<D, S, C>) -> Result<PortCheckDto, CommandError> {
    let PortCheck { reachable, detail } = api.port.check(LISTEN_PORT).await;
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
