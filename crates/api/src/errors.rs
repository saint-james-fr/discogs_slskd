//! How core errors read to a client. One mapping for both transports: the Tauri wrapper and the HTTP route return
//! the same `{ code, message }`, so a page's error handling does not depend on how it reached the app.

use dss_core::manual::ManualError;
use dss_core::release::HandleError;
use dss_core::settings::SettingsError;

use crate::CommandError;

impl From<ManualError> for CommandError {
    fn from(error: ManualError) -> Self {
        match error {
            ManualError::NoToken => Self::Invalid {
                message: "Connect Discogs in Settings first".to_owned(),
            },
            ManualError::Discogs(error) => Self::Unavailable {
                message: error.to_string(),
            },
            // Not a failure the user has to fix: the release they picked is already theirs.
            ManualError::AlreadyHeld { release } => Self::Invalid {
                message: format!(
                    "That release is already in your library (release {}).",
                    release.0
                ),
            },
            ManualError::UnknownSearch | ManualError::UnknownSuggestion => Self::Invalid {
                message: error.to_string(),
            },
            ManualError::Store(error) => Self::from(error),
            ManualError::Release(error) => Self::Internal {
                message: error.to_string(),
            },
            ManualError::Tags(message) => Self::Internal { message },
        }
    }
}

impl From<HandleError> for CommandError {
    fn from(error: HandleError) -> Self {
        let message = error.to_string();
        match error {
            HandleError::Rejected(_) | HandleError::UnknownRelease(_) => Self::Invalid { message },
            HandleError::Store(_) => Self::Internal { message },
        }
    }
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
            | SettingsError::DevLiveAccount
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
