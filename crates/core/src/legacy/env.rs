//! The old app's `.env`: settings, folders and secrets, read once and moved into this app.
//!
//! Split from `legacy.rs` so the import itself stays readable.

use std::path::Path;

use rusqlite::OptionalExtension;

use super::{LegacyAccount, adopt_account};
use crate::store::StoreError;

#[must_use]
pub fn legacy_env_path(legacy_db: &Path) -> std::path::PathBuf {
    legacy_db.with_file_name(".env")
}

/// Reads the old account and writes it into this store. Split from `read_legacy_account` so a test can prove the
/// account half alone, without importing releases first.
impl crate::App {
    pub async fn adopt_legacy_account(&self, legacy: &Path) -> Result<(), StoreError> {
        let account = LegacyAccount {
            soulseek_username: read_legacy_account(legacy)?,
        };
        self.writer()
            .call(move |conn| adopt_account(conn, &account))
            .await
            .map_err(StoreError::from)??;
        Ok(())
    }
}

/// The Soulseek login the old app's `.env` holds (`SLSKD_SLSK_USERNAME`). It is not in the settings table: the old
/// app kept the account it gave its slskd in `.env`, which is why reading the table found nothing.
pub fn soulseek_username_from_env(body: &str) -> Option<String> {
    parse_env(body)
        .into_iter()
        .find(|(key, _)| key == "SLSKD_SLSK_USERNAME")
        .map(|(_, value)| value.trim().to_owned())
        .filter(|username| !username.is_empty())
}

/// The Soulseek login the old app's settings hold, read from the `settings` table (`soulseek_username`). Read-only,
/// like everything else here: a database that cannot be opened yields `None` rather than failing the import, which
/// already happened by then.
pub fn read_legacy_account(legacy_db: &Path) -> Result<Option<String>, StoreError> {
    let source = crate::store::open_read_only(legacy_db)?;
    Ok(source
        .query_row(
            "SELECT value FROM settings WHERE key = 'soulseek_username'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .filter(|username| !username.trim().is_empty()))
}

/// The secrets the old `.env` holds that this app keeps in the keychain, by this app's names.
///
/// The Soulseek login is `SLSKD_SLSK_USERNAME` / `SLSKD_SLSK_PASSWORD` — the account the old app gave the slskd it
/// started — not the `SOULSEEK_*` spelling. Reading the wrong name finds nothing and reports "no secrets", which is
/// how the import first came back empty.
#[must_use]
pub fn legacy_secret(key: &str) -> Option<&'static str> {
    match key {
        "DISCOGS_TOKEN" => Some("discogs"),
        "SLSKD_API_KEY" => Some("bundled_slskd"),
        "SLSKD_SLSK_PASSWORD" => Some("soulseek"),
        _ => None,
    }
}

/// The settings-table row the old app kept its Discogs token in.
///
/// The Electron app never used the keychain: the setup wizard wrote the token into `settings` as `discogs_token`, and
/// that is the only place it lives. Reading the table is ordinary SQL, so it needs no keychain prompt — which is why
/// the token can come across on its own while a keychain read would hang for a dev binary.
const LEGACY_DISCOGS_TOKEN: &str = "discogs_token";

/// The Discogs token from the old settings table, if it has one that is not blank.
pub fn read_legacy_discogs_token(legacy_db: &Path) -> Result<Option<String>, StoreError> {
    let source = crate::store::open_read_only(legacy_db)?;
    Ok(source
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [LEGACY_DISCOGS_TOKEN],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .map(|token| token.trim().to_owned())
        .filter(|token| !token.is_empty()))
}

/// The folder paths the old `.env` holds, by this app's settings keys.
///
/// Two of the three live **only** here: the old app keeps downloads and the incomplete area in `.env`
/// (`SLSKD_DOWNLOADS_HOST_DIR`, `SLSKD_INCOMPLETE_HOST_DIR`), and only the library has a `settings` row. Reading the
/// table alone therefore migrates one folder of three, which leaves setup looking empty while the import says it
/// worked.
#[must_use]
pub fn legacy_folder(key: &str) -> Option<&'static str> {
    match key {
        "SLSKD_DOWNLOADS_HOST_DIR" => Some("folders.downloads"),
        "SLSKD_INCOMPLETE_HOST_DIR" => Some("folders.incomplete"),
        "LIBRARY_DIR" => Some("folders.library"),
        _ => None,
    }
}

/// The folder rows an `.env` body yields. A blank value is a folder that was never set, so it is left alone rather
/// than written as an empty path.
pub fn folders_from_env(body: &str) -> Vec<(&'static str, String)> {
    parse_env(body)
        .into_iter()
        .filter_map(|(key, value)| {
            let value = value.trim().to_owned();
            if value.is_empty() {
                return None;
            }
            legacy_folder(&key).map(|target| (target, value))
        })
        .collect()
}

/// Reads `KEY=value` pairs from a `.env` body. Comments, blanks and quoted values are handled; nothing else is
/// interpreted, because a token is not a shell expression.
#[must_use]
pub fn parse_env(body: &str) -> Vec<(String, String)> {
    body.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let (key, value) = line.split_once('=')?;
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .or_else(|| {
                    value
                        .strip_prefix('\'')
                        .and_then(|rest| rest.strip_suffix('\''))
                })
                .unwrap_or(value);
            Some((key.trim().to_owned(), value.to_owned()))
        })
        .collect()
}

/// The secrets the legacy `.env` holds, as this app's keys, ready to be written to the keychain.
///
/// A value that is absent, empty or a placeholder is **not** a secret: the old app wrote `""` for "not configured",
/// and copying that into the keychain would make the app think a token exists and fail every Discogs call instead of
/// asking for one.
#[must_use]
pub fn secrets_from_env(body: &str) -> Vec<(crate::secrets::SecretKey, String)> {
    parse_env(body)
        .into_iter()
        .filter_map(|(key, value)| {
            let value = value.trim().to_owned();
            if value.is_empty() {
                return None;
            }
            let target = legacy_secret(&key)?;
            let secret = match target {
                "discogs" => crate::secrets::SecretKey::DiscogsToken,
                // The old app's key for the slskd it ran itself: the same thing as this app's bundled one.
                "bundled_slskd" => crate::secrets::SecretKey::BundledSlskdKey,
                "soulseek" => crate::secrets::SecretKey::SoulseekPassword,
                _ => return None,
            };
            Some((secret, value))
        })
        .collect()
}
