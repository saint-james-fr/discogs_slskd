//! The release page: catalog entry, tracklist, ranked candidates; hunting one release or a whole filter.

use domain::search::SourceCheck;
use domain::{
    DEFAULT_QUEUE_WAIT_MS, FoundBy, Input, LastSearch, Position, ReleaseId, Track, TransferState,
    moves_on_at,
};
use dss_core::App;
use dss_core::jobs::Origin;
use dss_core::release::{self, ActiveTransfer, Candidate, HandleError};
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;
use super::library::{ListRequest, ReleaseRow, list_query, release_row};
use super::settings::{QualityTierDto, quality_tier_dto};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseView {
    pub release: ReleaseRow,
    pub genres: Vec<String>,
    pub styles: Vec<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub format: Option<String>,
    pub cover_url: Option<String>,
    pub discogs_url: Option<String>,
    pub tracks: Vec<TrackRow>,
    /// In acquisition-rank order: the first is the one to take.
    pub candidates: Vec<CandidateDto>,
    /// The best candidate misses tracks and another tier holds clearly more (8.3).
    pub contested: bool,
    /// When contested, the candidates to compare side by side (indexes into `candidates`); empty otherwise.
    pub comparison: Vec<u32>,
    pub last_search: Option<LastSearchDto>,
    /// Downloads still running on Soulseek (story 6.1).
    pub active_transfers: Vec<ActiveTransferDto>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrackRow {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
    pub wanted: bool,
    pub filed: bool,
    /// Track searches so far that found nothing, and when the next one runs (P8). Absent outside the loop.
    pub hunt_misses: Option<u32>,
    /// Milliseconds since the Unix epoch.
    pub next_search_at: Option<f64>,
    /// Automatic download retries spent, and when the next try runs (10.2). `next_retry_at` is `None` when the
    /// budget is spent, which is how the page tells "gave up" from "never failed".
    pub retry_attempts: Option<u32>,
    /// Milliseconds since the Unix epoch.
    pub next_retry_at: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct CandidateDto {
    pub peer: String,
    pub directory: String,
    pub found_by: FoundByDto,
    pub tier: QualityTierDto,
    pub check: SourceCheckDto,
    /// Files whose size contradicts what they claim to be.
    pub flagged_files: u32,
    pub files: u32,
    /// For each track of the release, in tracklist order, whether this candidate holds it.
    pub covers: Vec<bool>,
    pub below_floor: bool,
    /// Well short of the fullest folder of the same tier.
    pub partial: bool,
    pub free_slot: bool,
    /// Bytes per second, as the peer reports it (saturates at 4 GB/s).
    pub upload_speed: u32,
    pub queue_length: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum FoundByDto {
    ReleaseSearch,
    TrackSearch { position: String },
}

/// The size check: every file's size fits what it claims, some can't be checked, or some contradict it.
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum SourceCheckDto {
    Clean,
    Unverified,
    Suspect,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ActiveTransferDto {
    pub position: String,
    pub peer: String,
    pub state: TransferStateDto,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum TransferStateDto {
    Requested,
    QueuedAtPeer {
        /// Milliseconds since the Unix epoch.
        queued_since: f64,
        /// When this file moves to the next source if nothing changes (story 6.3).
        moves_on_at: f64,
    },
    InProgress {
        bytes: u32,
    },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LastSearchDto {
    /// Milliseconds since the Unix epoch.
    pub at: f64,
    pub query: String,
    /// Sources kept after the size check.
    pub found: u32,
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

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn get_release(
    app: State<'_, App>,
    release_id: u32,
) -> Result<Option<ReleaseView>, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    let Some(detail) = app.read(move |conn| release::get_release(conn, id)).await? else {
        return Ok(None);
    };
    let catalog = detail.catalog;
    Ok(Some(ReleaseView {
        release: release_row(&detail.summary)?,
        genres: catalog.genres,
        styles: catalog.styles,
        label: catalog.label,
        catalog_number: catalog.catalog_number,
        format: catalog.format,
        cover_url: catalog.cover_url,
        discogs_url: detail
            .discogs
            .map(|discogs| format!("https://www.discogs.com/release/{}", discogs.0)),
        tracks: detail.tracks.iter().map(track_row).collect(),
        candidates: detail.candidates.iter().map(candidate_dto).collect(),
        contested: detail.contested,
        comparison: detail
            .comparison
            .iter()
            .map(|index| u32::try_from(*index).unwrap_or(u32::MAX))
            .collect(),
        last_search: detail.last_search.map(last_search_dto),
        active_transfers: detail
            .active_transfers
            .iter()
            .map(active_transfer_dto)
            .collect(),
    }))
}

/// Starts hunting: the release search is queued, and its state arrives as notices.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn hunt_release(app: State<'_, App>, release_id: u32) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::HuntRelease, Origin::User).await?)
}

/// Back to not hunted: queued searches are withdrawn, candidates already found stay.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn stop_hunt(app: State<'_, App>, release_id: u32) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::StopHunt, Origin::User).await?)
}

/// Queue every wanted, missing track from the best ranked source.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_best(
    app: State<'_, App>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::DownloadBest, Origin::User).await?)
}

/// Queue downloads for these positions from the best source.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_tracks(
    app: State<'_, App>,
    release_id: u32,
    positions: Vec<String>,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app
        .handle(
            id,
            Input::DownloadTracks {
                positions: positions
                    .iter()
                    .map(|position| Position::from(position.as_str()))
                    .collect(),
            },
            Origin::User,
        )
        .await?)
}

/// "Search now" on one missing track: its search runs whatever wait it had (P8). A user click, so it also
/// bypasses the automation window.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn search_track_now(
    app: State<'_, App>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app
        .handle(
            id,
            Input::SearchTrackNow {
                position: Position::from(position.as_str()),
            },
            Origin::User,
        )
        .await?)
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct HandlingRow {
    pub release: u32,
    pub artist: String,
    pub title: String,
    pub track: String,
    /// Automatic tries already spent on that track.
    pub attempts: u32,
    /// When the next try runs, in milliseconds since the Unix epoch.
    pub next_try_at: f64,
}

/// Releases the app is still handling: a failed track with automatic tries left. Not Needs you: nobody has to
/// decide anything yet (10.3).
#[tauri::command]
#[specta::specta]
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub(super) async fn get_handling(app: State<'_, App>) -> Result<Vec<HandlingRow>, CommandError> {
    let rows = app.handling().await?;
    Ok(rows
        .into_iter()
        .map(|row| HandlingRow {
            release: u32::try_from(row.release.0).unwrap_or(u32::MAX),
            artist: row.artist,
            title: row.title,
            track: row.track.0,
            attempts: row.attempts,
            next_try_at: row.next_try_at as f64,
        })
        .collect())
}

/// "Try now" on one release: the best source is queued again, whatever wait its tracks were on (10.1).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn retry_release(
    app: State<'_, App>,
    release_id: u32,
) -> Result<(), CommandError> {
    Ok(app.retry_release(ReleaseId(i64::from(release_id))).await?)
}

/// "Retry these": every release under the filter with a track waiting for another try (10.5).
#[tauri::command]
#[specta::specta]
pub(super) async fn retry_matching(
    app: State<'_, App>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    Ok(app.retry_matching(list_query(request)?).await?)
}

/// "Hunt everything matching": every not-hunted release under the filter. Returns how many hunts started.
#[tauri::command]
#[specta::specta]
pub(super) async fn hunt_matching(
    app: State<'_, App>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    Ok(app.hunt_matching(list_query(request)?).await?)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
fn track_row(track: &Track) -> TrackRow {
    TrackRow {
        position: track.position.0.clone(),
        title: track.title.clone(),
        duration_seconds: track
            .duration
            .map(|duration| u32::try_from(duration.as_secs()).unwrap_or(u32::MAX)),
        wanted: track.wanted,
        filed: track.outcome.is_filed(),
        hunt_misses: track.hunt.map(|hunt| hunt.misses),
        next_search_at: track.hunt.map(|hunt| hunt.next_try_at.0 as f64),
        retry_attempts: track.retry.map(|retry| retry.attempts),
        next_retry_at: track
            .retry
            .and_then(|retry| retry.next_try_at)
            .map(|at| at.0 as f64),
    }
}

fn candidate_dto(candidate: &Candidate) -> CandidateDto {
    CandidateDto {
        peer: candidate.peer.0.clone(),
        directory: candidate.directory.clone(),
        found_by: match &candidate.found_by {
            FoundBy::ReleaseSearch => FoundByDto::ReleaseSearch,
            FoundBy::TrackSearch(position) => FoundByDto::TrackSearch {
                position: position.0.clone(),
            },
        },
        tier: quality_tier_dto(candidate.tier),
        check: match candidate.check {
            SourceCheck::Clean => SourceCheckDto::Clean,
            SourceCheck::Unverified => SourceCheckDto::Unverified,
            SourceCheck::Suspect => SourceCheckDto::Suspect,
        },
        flagged_files: candidate.flagged_files,
        files: candidate.files,
        covers: candidate.covers.clone(),
        below_floor: candidate.below_floor,
        partial: candidate.partial,
        free_slot: candidate.free_slot,
        upload_speed: u32::try_from(candidate.upload_speed).unwrap_or(u32::MAX),
        queue_length: candidate.queue_length,
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
fn last_search_dto(search: LastSearch) -> LastSearchDto {
    LastSearchDto {
        at: search.at.0 as f64,
        query: search.query,
        found: search.found,
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
fn active_transfer_dto(transfer: &ActiveTransfer) -> ActiveTransferDto {
    ActiveTransferDto {
        position: transfer.track.0.clone(),
        peer: transfer.peer.0.clone(),
        state: match &transfer.state {
            TransferState::Requested => TransferStateDto::Requested,
            TransferState::QueuedAtPeer { since } => {
                let deadline = transfer
                    .moves_on_at
                    .unwrap_or_else(|| moves_on_at(*since, DEFAULT_QUEUE_WAIT_MS));
                TransferStateDto::QueuedAtPeer {
                    queued_since: since.0 as f64,
                    moves_on_at: deadline.0 as f64,
                }
            }
            TransferState::InProgress { bytes } => TransferStateDto::InProgress {
                bytes: u32::try_from(*bytes).unwrap_or(u32::MAX),
            },
            TransferState::Completed | TransferState::Failed(_) => {
                unreachable!("active_transfers excludes completed and failed rows")
            }
        },
    }
}
