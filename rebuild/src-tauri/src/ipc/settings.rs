//! Settings and onboarding commands. Secrets come in (the Discogs token) but never go back out: the view says
//! whether each one is set.

use std::path::PathBuf;
use std::sync::Arc;

use domain::QualityTier;
use domain::search::TierOrder;
use dss_core::App;
use dss_core::settings::{EngineMode, Folders, Preferences, SettingsError, SettingsView};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use super::CommandError;
use crate::AppDiscogs;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "each flag says whether one secret or link is set, in place of the secret"
)]
pub(super) struct SettingsDto {
    pub folders: Option<FoldersDto>,
    pub discogs_username: Option<String>,
    pub discogs_connected: bool,
    pub soulseek_username: Option<String>,
    pub soulseek_password_set: bool,
    /// The Soulseek step is done: an account for the bundled slskd, or the user's own slskd with its key.
    pub soulseek_ready: bool,
    pub engine: EngineModeDto,
    pub external_key_set: bool,
    pub onboarding_done: bool,
    pub preferences: PreferencesDto,
    /// The auto stages' library filter (story 7.2); `null` is the whole collection.
    pub auto_scope: Option<AutoScopeDto>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum EngineModeDto {
    Bundled,
    External { url: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct FoldersDto {
    pub downloads: String,
    pub incomplete: String,
    pub library: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct PreferencesDto {
    pub quality_floor: Option<QualityTierDto>,
    /// Every tier once, best first.
    pub tier_order: Vec<QualityTierDto>,
    pub auto_search: bool,
    pub auto_transfer: bool,
    /// The auto scope covers the wantlist too (a scope change, not a filter).
    pub auto_include_wantlist: bool,
    /// Row 9.2: how long a transfer may wait in a peer's queue before the track moves on.
    pub queue_wait_minutes: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum QualityTierDto {
    Wav,
    Flac,
    Alac,
    #[serde(rename = "mp3_320")]
    Mp3High,
    Mp3Low,
    Other,
}

impl From<SettingsError> for CommandError {
    fn from(error: SettingsError) -> Self {
        let message = error.to_string();
        match error {
            SettingsError::FolderNotAbsolute(_)
            | SettingsError::TokenRequired
            | SettingsError::TokenRejected
            | SettingsError::FoldersMissing
            | SettingsError::DiscogsMissing
            | SettingsError::SoulseekMissing
            | SettingsError::UsernameRequired
            | SettingsError::PasswordRequired
            | SettingsError::AccountSwapNeedsConfirm { .. }
            | SettingsError::EngineUrlInvalid
            | SettingsError::EngineKeyRequired
            | SettingsError::EngineKeyRejected => Self::Invalid { message },
            SettingsError::DiscogsUnavailable(_) | SettingsError::EngineUnavailable(_) => {
                Self::Unavailable { message }
            }
            SettingsError::Secret(_) | SettingsError::Store(_) => Self::Internal { message },
        }
    }
}

#[tauri::command]
#[specta::specta]
pub(super) async fn get_settings(app: State<'_, App>) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.settings().await?))
}

/// Creates the folders that don't exist yet, then stores them.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_folders(
    app: State<'_, App>,
    folders: FoldersDto,
) -> Result<SettingsDto, CommandError> {
    let folders = Folders {
        downloads: PathBuf::from(folders.downloads),
        incomplete: PathBuf::from(folders.incomplete),
        library: PathBuf::from(folders.library),
    };
    folders.check()?;
    for path in [&folders.downloads, &folders.incomplete, &folders.library] {
        tokio::fs::create_dir_all(path)
            .await
            .map_err(|error| CommandError::Invalid {
                message: format!("could not create {}: {error}", path.display()),
            })?;
    }
    Ok(settings_dto(app.save_folders(folders).await?))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn connect_discogs(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    token: String,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.connect_discogs(&**discogs, &token).await?))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn disconnect_discogs(app: State<'_, App>) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.disconnect_discogs().await?))
}

/// Queues a Discogs sync; `full` also refetches every tracklist. Releases arrive as notices.
#[tauri::command]
#[specta::specta]
pub(super) async fn sync_discogs(
    app: State<'_, App>,
    full: bool,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.sync_discogs(full).await?))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn save_preferences(
    app: State<'_, App>,
    preferences: PreferencesDto,
) -> Result<SettingsDto, CommandError> {
    let tiers: Option<[QualityTier; 6]> = preferences
        .tier_order
        .iter()
        .copied()
        .map(quality_tier)
        .collect::<Vec<_>>()
        .try_into()
        .ok();
    let tier_order = tiers
        .and_then(TierOrder::new)
        .ok_or_else(|| CommandError::Invalid {
            message: "the tier order must list every tier exactly once".to_owned(),
        })?;
    let preferences = Preferences {
        quality_floor: preferences.quality_floor.map(quality_tier),
        // Carried through rather than defaulted: a save from the page must not silently reset a limit the user set.
        queue_wait_minutes: preferences.queue_wait_minutes,
        tier_order,
        auto_search: preferences.auto_search,
        auto_transfer: preferences.auto_transfer,
        auto_include_wantlist: preferences.auto_include_wantlist,
    };
    Ok(settings_dto(app.save_preferences(preferences).await?))
}

/// Saves the auto stages' library filter (story 7.2).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn save_auto_scope(
    app: State<'_, App>,
    scope: AutoScopeDto,
) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.save_auto_scope(scope.into_scope()).await?))
}

#[tauri::command]
#[specta::specta]
pub(super) async fn finish_onboarding(app: State<'_, App>) -> Result<SettingsDto, CommandError> {
    Ok(settings_dto(app.finish_onboarding().await?))
}

/// The auto stages' library filter, as the page edits it.
#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoScopeDto {
    pub status: Option<String>,
    pub genres: Vec<String>,
    pub styles: Vec<String>,
    pub decade: Option<u16>,
    pub unknown_decade: bool,
    pub letter: Option<String>,
    pub text: Option<String>,
}

impl AutoScopeDto {
    fn of(scope: &dss_core::settings::auto_scope::AutoScope) -> Self {
        use dss_core::settings::auto_scope::StatusName;
        let status = scope.status.map(|status| match status {
            StatusName::NoTracks => "no_tracks",
            StatusName::NothingWanted => "nothing_wanted",
            StatusName::Complete => "complete",
            StatusName::Transferring => "transferring",
            StatusName::CandidatesFound => "candidates_found",
            StatusName::Hunting => "hunting",
            StatusName::NotHunted => "not_hunted",
        });
        Self {
            status: status.map(str::to_owned),
            genres: scope.genres.clone(),
            styles: scope.styles.clone(),
            decade: scope.decade,
            unknown_decade: scope.unknown_decade,
            letter: scope.letter.map(|letter| letter.to_string()),
            text: scope.text.clone(),
        }
    }

    fn into_scope(self) -> dss_core::settings::auto_scope::AutoScope {
        use dss_core::settings::auto_scope::{AutoScope, StatusName};
        AutoScope {
            status: self.status.and_then(|status| match status.as_str() {
                "no_tracks" => Some(StatusName::NoTracks),
                "nothing_wanted" => Some(StatusName::NothingWanted),
                "complete" => Some(StatusName::Complete),
                "transferring" => Some(StatusName::Transferring),
                "candidates_found" => Some(StatusName::CandidatesFound),
                "hunting" => Some(StatusName::Hunting),
                "not_hunted" => Some(StatusName::NotHunted),
                _ => None,
            }),
            genre: None,
            style: None,
            genres: self.genres,
            styles: self.styles,
            decade: self.decade,
            unknown_decade: self.unknown_decade,
            letter: self.letter.and_then(|letter| letter.chars().next()),
            text: self.text,
        }
    }
}

pub(super) fn settings_dto(view: SettingsView) -> SettingsDto {
    let soulseek_ready = view.soulseek_ready();
    let SettingsView {
        settings,
        discogs_connected,
        soulseek_password_set,
        external_key_set,
    } = view;
    // Read before any field is moved out of `settings`.
    let auto_scope = AutoScopeDto::of(&dss_core::settings::auto_scope::read_scope(&settings));
    SettingsDto {
        folders: settings.folders.map(|folders| FoldersDto {
            downloads: folders.downloads.display().to_string(),
            incomplete: folders.incomplete.display().to_string(),
            library: folders.library.display().to_string(),
        }),
        discogs_username: settings.discogs_username,
        discogs_connected,
        soulseek_username: settings.soulseek_username,
        soulseek_password_set,
        soulseek_ready,
        engine: match settings.engine {
            EngineMode::Bundled => EngineModeDto::Bundled,
            EngineMode::External { url } => EngineModeDto::External { url },
        },
        external_key_set,
        onboarding_done: settings.onboarding_done,
        auto_scope: Some(auto_scope),
        preferences: PreferencesDto {
            quality_floor: settings.preferences.quality_floor.map(quality_tier_dto),
            tier_order: settings
                .preferences
                .tier_order
                .tiers()
                .map(quality_tier_dto)
                .to_vec(),
            auto_search: settings.preferences.auto_search,
            auto_include_wantlist: settings.preferences.auto_include_wantlist,
            auto_transfer: settings.preferences.auto_transfer,
            queue_wait_minutes: settings.preferences.queue_wait_minutes,
        },
    }
}

pub(super) const fn quality_tier(tier: QualityTierDto) -> QualityTier {
    match tier {
        QualityTierDto::Wav => QualityTier::Wav,
        QualityTierDto::Flac => QualityTier::Flac,
        QualityTierDto::Alac => QualityTier::Alac,
        QualityTierDto::Mp3High => QualityTier::Mp3High,
        QualityTierDto::Mp3Low => QualityTier::Mp3Low,
        QualityTierDto::Other => QualityTier::Other,
    }
}

pub(super) const fn quality_tier_dto(tier: QualityTier) -> QualityTierDto {
    match tier {
        QualityTier::Wav => QualityTierDto::Wav,
        QualityTier::Flac => QualityTierDto::Flac,
        QualityTier::Alac => QualityTierDto::Alac,
        QualityTier::Mp3High => QualityTierDto::Mp3High,
        QualityTier::Mp3Low => QualityTierDto::Mp3Low,
        QualityTier::Other => QualityTierDto::Other,
    }
}

#[cfg(test)]
mod tests {
    use dss_core::settings::{Settings, SettingsView};

    use super::*;

    /// 1.9 at the boundary: what the webview receives says whether each secret is set, never its value.
    #[test]
    fn the_settings_the_webview_gets_have_no_secret_fields() {
        let view = SettingsView {
            settings: Settings {
                folders: None,
                disk_space: dss_core::settings::DiskSpace::default(),
                discogs_username: Some("collector".into()),
                soulseek_username: Some("digger".into()),
                engine: EngineMode::External {
                    url: "http://nas:5030/".into(),
                },
                onboarding_done: true,
                preferences: Preferences::default(),
                auto_scope: None,
            },
            discogs_connected: true,
            soulseek_password_set: true,
            external_key_set: true,
        };

        let json = serde_json::to_value(settings_dto(view)).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();

        assert_eq!(
            keys,
            [
                "autoScope",
                "discogsConnected",
                "discogsUsername",
                "engine",
                "externalKeySet",
                "folders",
                "onboardingDone",
                "preferences",
                "soulseekPasswordSet",
                "soulseekReady",
                "soulseekUsername",
            ]
        );
        assert_eq!(
            json["engine"],
            serde_json::json!({ "kind": "external", "url": "http://nas:5030/" })
        );
    }
}
