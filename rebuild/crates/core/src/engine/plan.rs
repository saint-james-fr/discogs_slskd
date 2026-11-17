//! What the engine should run, from settings and the keychain.

use std::path::PathBuf;

use reqwest::Url;

use super::spec::{BUNDLED_PORTS, SidecarSpec, SoulseekAccount};
use super::state::Missing;
use crate::settings::{EngineMode, Settings};
use crate::slskd::SlskdApiKey;

/// Where the bundled slskd lives on this machine. The app passes its own pid as `parent`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Host {
    pub binary: PathBuf,
    /// slskd's own data directory, inside the app's.
    pub app_dir: PathBuf,
    pub parent: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EnginePlan {
    NotSetUp(Missing),
    Bundled(SidecarSpec),
    External { url: Url, api_key: SlskdApiKey },
}

/// The secrets the plan needs, read from the keychain.
#[derive(Debug, Default)]
pub(crate) struct EngineSecrets {
    pub(crate) soulseek_password: Option<String>,
    pub(crate) bundled_key: Option<String>,
    pub(crate) external_key: Option<String>,
}

pub(crate) fn plan(settings: &Settings, secrets: EngineSecrets, host: &Host) -> EnginePlan {
    match &settings.engine {
        EngineMode::External { url } => {
            let Ok(url) = Url::parse(url) else {
                return EnginePlan::NotSetUp(Missing::ExternalUrl);
            };
            match secrets.external_key {
                Some(key) => EnginePlan::External {
                    url,
                    api_key: SlskdApiKey::new(key),
                },
                None => EnginePlan::NotSetUp(Missing::ExternalKey),
            }
        }
        EngineMode::Bundled => {
            let Some(folders) = &settings.folders else {
                return EnginePlan::NotSetUp(Missing::Folders);
            };
            let (Some(username), Some(password), Some(api_key)) = (
                settings.soulseek_username.clone(),
                secrets.soulseek_password,
                secrets.bundled_key,
            ) else {
                return EnginePlan::NotSetUp(Missing::Account);
            };
            EnginePlan::Bundled(SidecarSpec {
                binary: host.binary.clone(),
                app_dir: host.app_dir.clone(),
                downloads: folders.downloads.clone(),
                incomplete: folders.incomplete.clone(),
                ports: BUNDLED_PORTS,
                api_key,
                account: Some(SoulseekAccount { username, password }),
                parent: host.parent,
            })
        }
    }
}
