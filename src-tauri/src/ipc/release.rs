//! The release page: catalog entry, tracklist, ranked candidates; hunting one release or a whole filter.

use dss_api::library::ListRequest;
use dss_api::release::{HandlingRow, PickDto, ReleaseView};
use tauri::State;

use super::CommandError;
use crate::ipc::Api;

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn list_active_transfers(
    api: State<'_, Api>,
) -> Result<Vec<dss_api::release::ActiveTransferLineDto>, CommandError> {
    dss_api::release::list_active_transfers(&api).await
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn get_release(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<Option<ReleaseView>, CommandError> {
    dss_api::release::get_release(&api, release_id).await
}

/// Starts hunting: the release search is queued, and its state arrives as notices. A release whose tracks are all
/// unticked has nothing to search for; Hunt means the user wants it, so those tracks are wanted first.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn hunt_release(api: State<'_, Api>, release_id: u32) -> Result<(), CommandError> {
    dss_api::release::hunt_release(&api, release_id).await
}

/// Back to not hunted: queued searches are withdrawn, candidates already found stay.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn stop_hunt(api: State<'_, Api>, release_id: u32) -> Result<(), CommandError> {
    dss_api::release::stop_hunt(&api, release_id).await
}

/// Never hunt this release: every track is unwanted, and Auto ignores it until Unskip.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn skip_release(api: State<'_, Api>, release_id: u32) -> Result<(), CommandError> {
    dss_api::release::skip_release(&api, release_id).await
}

/// "Let's hunt": clear the skip, want every track, and start a hunt.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn unskip_release(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::unskip_release(&api, release_id).await
}

/// Forget the release: remove it and everything the app stores about it. Files already filed stay on disk.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn remove_release(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::remove_release(&api, release_id).await
}

/// Replace on-disk cover art with the Discogs image for this release's library folder.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn apply_discogs_cover_art(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<dss_api::release::CoverArtOutcomeDto, CommandError> {
    dss_api::release::apply_discogs_cover_art(&api, release_id).await
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn scan_release_artwork(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<dss_api::release::ScanReleaseArtworkDto, CommandError> {
    dss_api::release::scan_release_artwork(&api, release_id).await
}

/// Replace every filed file's embedded art (and `cover.jpg` when needed) with one scanned on-disk variant.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn apply_on_disk_artwork_variant(
    api: State<'_, Api>,
    release_id: u32,
    fingerprint: String,
) -> Result<dss_api::release::CoverArtOutcomeDto, CommandError> {
    dss_api::release::apply_on_disk_artwork_variant(&api, release_id, fingerprint).await
}

/// Queue every wanted, missing track from the best ranked source.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_best(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::download_best(&api, release_id).await
}

/// "Download anyway": the best source's files without the title and length check.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_best_unverified(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::download_best_unverified(&api, release_id).await
}

/// Queue downloads for these positions from the best source.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_tracks(
    api: State<'_, Api>,
    release_id: u32,
    positions: Vec<String>,
) -> Result<(), CommandError> {
    dss_api::release::download_tracks(&api, release_id, positions).await
}

/// The page's Download: the exact files it showed. `whole_release` records that the user asked for the album.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_picks(
    api: State<'_, Api>,
    release_id: u32,
    picks: Vec<PickDto>,
    whole_release: bool,
) -> Result<(), CommandError> {
    dss_api::release::download_picks(&api, release_id, picks, whole_release).await
}

/// "Search now" on one missing track: its search runs whatever wait it had (P8). A user click, so it also
/// bypasses the automation window.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn search_track_now(
    api: State<'_, Api>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::release::search_track_now(&api, release_id, position).await
}

/// Want or untick one track. Wanting clears a full-release skip; unticking the last wanted track skips the release.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn set_track_wanted(
    api: State<'_, Api>,
    release_id: u32,
    position: String,
    wanted: bool,
) -> Result<(), CommandError> {
    dss_api::release::set_track_wanted(&api, release_id, position, wanted).await
}

/// Want one unticked track and hunt for it: start a release hunt, or force that track's search if already hunting.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn hunt_track(
    api: State<'_, Api>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::release::hunt_track(&api, release_id, position).await
}

/// Cancel the release's running downloads (story 6.2): the tracks go back to missing, and slskd stops them.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn cancel_transfers(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::cancel_transfers(&api, release_id).await
}

/// Cancel one track's running download, leaving the release's other transfers alone.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn cancel_transfer(
    api: State<'_, Api>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    dss_api::release::cancel_transfer(&api, release_id, position).await
}

/// Releases the app is still handling: a failed track with automatic tries left. Not Needs you: nobody has to
/// decide anything yet (10.3).
#[tauri::command]
#[specta::specta]
pub(super) async fn get_handling(api: State<'_, Api>) -> Result<Vec<HandlingRow>, CommandError> {
    dss_api::release::get_handling(&api).await
}

/// "Try now" on one release: the best source is queued again, whatever wait its tracks were on (10.1).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn retry_release(
    api: State<'_, Api>,
    release_id: u32,
) -> Result<(), CommandError> {
    dss_api::release::retry_release(&api, release_id).await
}

/// "Retry these": every release under the filter with a track waiting for another try (10.5).
#[tauri::command]
#[specta::specta]
pub(super) async fn retry_matching(
    api: State<'_, Api>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    dss_api::release::retry_matching(&api, request).await
}

/// "Hunt everything matching": every not-hunted release under the filter. Returns how many hunts started.
#[tauri::command]
#[specta::specta]
pub(super) async fn hunt_matching(
    api: State<'_, Api>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    dss_api::release::hunt_matching(&api, request).await
}

/// "Hunt these": the releases the user ticked in the list. Returns how many hunts started.
///
/// A selected set is not a filter: the user picked rows, so the same command must work when the filter has changed or
/// the rows are scattered across pages. Each id is decided on its own state, so one already hunted is skipped.
#[tauri::command]
#[specta::specta]
pub(super) async fn hunt_selected(
    api: State<'_, Api>,
    release_ids: Vec<u32>,
) -> Result<u32, CommandError> {
    dss_api::release::hunt_selected(&api, release_ids).await
}
