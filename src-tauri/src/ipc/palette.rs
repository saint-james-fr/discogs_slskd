//! The ⌘K palette's data (P7): releases and tracks found by the same words.

use dss_api::palette::PaletteHitDto;
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

/// Releases and tracks matching the typed words, best first.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn palette_hits(
    api: State<'_, Api>,
    text: String,
    limit: Option<u32>,
) -> Result<Vec<PaletteHitDto>, CommandError> {
    dss_api::palette::palette_hits(&api, text, limit).await
}
