//! Onboarding's Soulseek step: the account the bundled slskd signs in with, or the user's own slskd.

use reqwest::Url;

use super::store::{engine_changes, soulseek_username_change};
use super::{EngineMode, SettingsError, SettingsView, read_settings};
use crate::app::App;
use crate::engine::{Connect, EnginePlan, EngineSecrets, Host, plan};
use crate::secrets::{SecretError, SecretKey};
use crate::slskd::{Slskd, SlskdApiKey, SlskdError};

const API_KEY_BYTES: usize = 32;
const HEX: &[u8; 16] = b"0123456789abcdef";

impl App {
    /// Saves the account the bundled slskd signs in with (1.3). The password goes to the keychain. Saving the
    /// same account with no password keeps the stored one; saving another account needs `confirm_swap`, since it
    /// signs the running one out. The API key is generated the first time and kept after (1.8).
    pub async fn save_soulseek_account(
        &self,
        username: &str,
        password: &str,
        confirm_swap: bool,
    ) -> Result<SettingsView, SettingsError> {
        let username = username.trim().to_owned();
        if username.is_empty() {
            return Err(SettingsError::UsernameRequired);
        }
        if live_account_in_dev(&username) {
            return Err(SettingsError::DevLiveAccount);
        }
        let current = self.read(read_settings).await?.soulseek_username;
        if let Some(current) = current.as_ref().filter(|current| **current != username)
            && !confirm_swap
        {
            return Err(SettingsError::AccountSwapNeedsConfirm {
                current: current.clone(),
            });
        }
        let password = password.to_owned();
        let same_account = current.as_ref() == Some(&username);
        self.with_secrets(move |secrets| {
            if password.is_empty() {
                if !same_account || secrets.get(SecretKey::SoulseekPassword)?.is_none() {
                    return Ok(Err(SettingsError::PasswordRequired));
                }
            } else {
                secrets.set(SecretKey::SoulseekPassword, &password)?;
            }
            if secrets.get(SecretKey::BundledSlskdKey)?.is_none() {
                secrets.set(SecretKey::BundledSlskdKey, &generate_api_key()?)?;
            }
            Ok(Ok(()))
        })
        .await??;
        self.write_settings(vec![soulseek_username_change(&username)])
            .await?;
        self.engine_settings_changed();
        self.settings().await
    }

    /// Switches to the user's own slskd, once it answers with this key.
    pub async fn use_external_engine(
        &self,
        connect: &impl Connect,
        url: &str,
        api_key: &str,
    ) -> Result<SettingsView, SettingsError> {
        let url = engine_url(url)?;
        let api_key = api_key.trim().to_owned();
        if api_key.is_empty() {
            return Err(SettingsError::EngineKeyRequired);
        }
        let slskd = connect
            .connect(&url, &SlskdApiKey::new(api_key.clone()))
            .map_err(SettingsError::EngineUnavailable)?;
        match slskd.server().await {
            Ok(_) => {}
            Err(SlskdError::Unauthorized) => return Err(SettingsError::EngineKeyRejected),
            Err(error) => return Err(SettingsError::EngineUnavailable(error)),
        }
        self.with_secrets(move |secrets| secrets.set(SecretKey::ExternalSlskdKey, &api_key))
            .await?;
        self.write_settings(engine_changes(&EngineMode::External {
            url: url.to_string(),
        }))
        .await?;
        self.engine_settings_changed();
        self.settings().await
    }

    /// Back to the bundled slskd. The external address stays, so switching again offers it.
    pub async fn use_bundled_engine(&self) -> Result<SettingsView, SettingsError> {
        self.write_settings(engine_changes(&EngineMode::Bundled))
            .await?;
        self.engine_settings_changed();
        self.settings().await
    }

    /// What the engine should run now, from settings and the keychain.
    pub async fn engine_plan(&self, host: &Host) -> Result<EnginePlan, SettingsError> {
        let settings = self.read(read_settings).await?;
        let secrets = self
            .with_secrets(|secrets| {
                Ok(EngineSecrets {
                    soulseek_password: secrets.get(SecretKey::SoulseekPassword)?,
                    bundled_key: secrets.get(SecretKey::BundledSlskdKey)?,
                    external_key: secrets.get(SecretKey::ExternalSlskdKey)?,
                })
            })
            .await?;
        Ok(plan(&settings, secrets, host))
    }
}

/// Whether dev is being asked to sign in with the account the deployed stack uses.
///
/// `scripts/dev.sh` sets both variables for a dev run: `DSS_DEV_STATUS` marks the run, and
/// `DSS_LIVE_SOULSEEK_USER` is the deployed account, so a dev app cannot take the deployed slskd offline by
/// typing that account into Settings. The variables are absent outside the dev workflow.
#[expect(
    clippy::disallowed_methods,
    reason = "a dev run marks itself and its deployed account through the environment; this check writes nothing"
)]
fn live_account_in_dev(username: &str) -> bool {
    if std::env::var_os("DSS_DEV_STATUS").is_none() {
        return false;
    }
    std::env::var("DSS_LIVE_SOULSEEK_USER").is_ok_and(|live| {
        let live = live.trim();
        !live.is_empty() && username.eq_ignore_ascii_case(live)
    })
}

fn engine_url(text: &str) -> Result<Url, SettingsError> {
    let url = Url::parse(text.trim()).map_err(|_| SettingsError::EngineUrlInvalid)?;
    let web = matches!(url.scheme(), "http" | "https");
    if !web || url.host_str().is_none() || url.cannot_be_a_base() {
        return Err(SettingsError::EngineUrlInvalid);
    }
    Ok(url)
}

/// 64 hex characters from the OS's random source.
fn generate_api_key() -> Result<String, SecretError> {
    let mut bytes = [0_u8; API_KEY_BYTES];
    getrandom::fill(&mut bytes).map_err(|error| SecretError(error.to_string()))?;
    let mut key = String::with_capacity(API_KEY_BYTES * 2);
    for byte in bytes {
        key.push(char::from(HEX[usize::from(byte >> 4)]));
        key.push(char::from(HEX[usize::from(byte & 0xF)]));
    }
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn engine_urls_must_be_full_web_addresses() {
        for good in [
            "http://127.0.0.1:5030",
            "https://slskd.example.org/",
            " http://nas:5030 ",
        ] {
            assert!(engine_url(good).is_ok(), "{good}");
        }
        for bad in ["127.0.0.1:5030", "ftp://nas", "http://", "mailto:x@y", ""] {
            assert!(
                matches!(engine_url(bad), Err(SettingsError::EngineUrlInvalid)),
                "{bad}"
            );
        }
    }

    #[test]
    fn generated_keys_are_long_and_differ() {
        let first = generate_api_key().unwrap();
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(first, generate_api_key().unwrap());
    }
}
