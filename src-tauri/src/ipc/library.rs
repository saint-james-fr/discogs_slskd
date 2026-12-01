//! The library list.

use dss_api::library::{LibraryPage, ListRequest};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

#[tauri::command]
#[specta::specta]
pub(super) async fn list_releases(
    api: State<'_, Api>,
    request: ListRequest,
) -> Result<LibraryPage, CommandError> {
    dss_api::library::list_releases(&api, request).await
}
