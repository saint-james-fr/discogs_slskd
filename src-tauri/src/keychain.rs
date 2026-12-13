//! The Secrets port on the OS keychain (macOS Keychain, Windows Credential Manager).
//!
//! Unsigned desktop prefers `FileSecrets`; this adapter remains for a one-shot migration in release builds
//! (and for a future signed era). Compiled only in release (`not(debug_assertions)`).

use dss_core::secrets::{SecretError, SecretKey, SecretStore};
use keyring::Entry;

const SERVICE: &str = "darksoulseek";

#[derive(Debug, Default)]
pub(crate) struct Keychain;

impl Keychain {
    fn entry(key: SecretKey) -> Result<Entry, SecretError> {
        Entry::new(SERVICE, key.name()).map_err(|error| refused(&error))
    }
}

fn refused(error: &keyring::Error) -> SecretError {
    SecretError(error.to_string())
}

impl SecretStore for Keychain {
    fn get(&self, key: SecretKey) -> Result<Option<String>, SecretError> {
        match Self::entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(refused(&error)),
        }
    }

    fn set(&self, key: SecretKey, value: &str) -> Result<(), SecretError> {
        Self::entry(key)?
            .set_password(value)
            .map_err(|error| refused(&error))
    }

    fn delete(&self, key: SecretKey) -> Result<(), SecretError> {
        match Self::entry(key)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(refused(&error)),
        }
    }
}
