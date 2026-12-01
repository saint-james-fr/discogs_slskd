//! "Bring my library over": what today's app left on this machine, and importing it (M6-U1). The old database is
//! only ever read; the import is idempotent, so the button can be pressed again without creating anything twice.

use dss_api::legacy::{ImportedDto, LegacyStatusDto};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// Whether there is anything to import, and how much, so the page can offer the button only when it would do
/// something. Reading a database that is not there is not an error.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_legacy_status(
    api: State<'_, Api>,
) -> Result<LegacyStatusDto, CommandError> {
    dss_api::legacy::get_legacy_status(&api)
}

/// Imports today's app: releases, settings, the `.env`'s secrets to the keychain, and the account, so the app opens
/// on the migrated collection instead of on onboarding.
#[tauri::command]
#[specta::specta]
pub(super) async fn import_legacy(api: State<'_, Api>) -> Result<ImportedDto, CommandError> {
    dss_api::legacy::import_legacy(&api).await
}
