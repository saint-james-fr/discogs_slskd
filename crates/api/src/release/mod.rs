//! The release page: catalog entry, tracklist, ranked candidates; hunting one release or a whole filter.

use domain::{Input, Position, ReleaseId};
use dss_core::jobs::Origin;
use dss_core::release;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::library::{ListRequest, ReleaseRow, list_query, release_row};
use super::settings::QualityTierDto;
use crate::{Api, CommandError};

mod mappers;
use mappers::{
    active_transfer_dto, candidate_dto, last_search_dto, plan_dto, primary_action_dto,
    timeline_row_dto, track_row,
};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseView {
    pub release: ReleaseRow,
    pub genres: Vec<String>,
    pub styles: Vec<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub format: Option<String>,
    pub cover_url: Option<String>,
    pub discogs_url: Option<String>,
    /// Album folder on disk once anything has been filed; used to reveal in the file manager.
    pub library_folder: Option<String>,
    pub tracks: Vec<TrackRow>,
    /// In acquisition-rank order: the first is the one to take.
    pub candidates: Vec<CandidateDto>,
    /// What the page's Download would queue: the best file for each wanted, missing track.
    pub plan: PlanDto,
    pub last_search: Option<LastSearchDto>,
    /// Downloads still running on Soulseek (story 6.1).
    pub active_transfers: Vec<ActiveTransferDto>,
    /// The release's timeline (S6), newest first, with old runs already compacted by the rule in the domain.
    pub timeline: Vec<TimelineRowDto>,
    /// Jobs that gave up on this release, newest first, with the track and the reason. Kept after the Jobs monitor is
    /// cleared, so a release never forgets why a track did not arrive.
    pub failures: Vec<JobFailureDto>,
    /// Hero primary action (download / take anyway / cancel / unskip).
    pub primary: PrimaryActionDto,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PrimaryActionDto {
    pub kind: PrimaryKindDto,
    pub label: String,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "kebab-case")]
pub enum PrimaryKindDto {
    Download,
    TakeAnyway,
    Cancel,
    Unskip,
    None,
}

/// One failed job, as the release page shows it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct JobFailureDto {
    /// Milliseconds since the Unix epoch.
    pub at: f64,
    /// The track position when the job was about one.
    pub track: Option<String>,
    pub kind: String,
    pub origin: String,
    pub attempts: u32,
    pub reason: String,
}

/// One timeline row: a whole entry, or a run of old attempts standing in for itself.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TimelineRowDto {
    Entry {
        /// Milliseconds since the Unix epoch.
        at: f64,
        /// The entry as the domain names it (`hunt_started`, `searched`, …).
        what: String,
        /// A short line the page can print without decoding the entry itself.
        line: String,
    },
    Compacted {
        /// Milliseconds since the Unix epoch.
        at: f64,
        attempts: u32,
        line: String,
    },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackRow {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
    pub wanted: bool,
    pub filed: bool,
    /// The library file, when the row is filed: the delete confirm and the log name the same path.
    pub filed_path: Option<String>,
    /// Track searches so far that found nothing, and when the next one runs (P8). Absent outside the loop.
    pub hunt_misses: Option<u32>,
    /// Milliseconds since the Unix epoch.
    pub next_search_at: Option<f64>,
    /// Automatic download retries spent, and when the next try runs (10.2). `next_retry_at` is `None` when the
    /// budget is spent, which is how the page tells "gave up" from "never failed".
    pub retry_attempts: Option<u32>,
    /// Milliseconds since the Unix epoch.
    pub next_retry_at: Option<f64>,
    /// Gap-plan signal for wanted, missing tracks (`null` when filed or not in the plan).
    pub plan_availability: Option<PlanTrackAvailabilityDto>,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "kebab-case")]
pub enum PlanTrackAvailabilityDto {
    Pick,
    BelowFloor,
    NoSource,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CandidateDto {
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
    /// For each track, the file this source would supply, or null. Aligned with `covers`.
    pub tracks: Vec<Option<SourceFileDto>>,
    /// Files in the folder that match no track of the release.
    pub extras: u32,
    /// For each track, whether the file name is an exact title match rather than a fuzzy note.
    pub verified: Vec<bool>,
    pub below_floor: bool,
    /// Well short of the fullest folder of the same tier.
    pub partial: bool,
    pub free_slot: bool,
    /// S7: queues this peer let expire, so the page can tone its name and say why it is offered after a clean peer.
    pub queue_burns: u32,
    /// Bytes per second, as the peer reports it (saturates at 4 GB/s).
    pub upload_speed: u32,
    pub queue_length: u32,
}

/// One track's chosen file, sent back by the page. The plan showed the file; this is the same pick.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PickDto {
    pub position: String,
    pub peer: String,
    pub remote_path: String,
}

impl PickDto {
    fn to_mix_pick(&self) -> domain::MixPick {
        domain::MixPick {
            position: Position(self.position.clone()),
            peer: domain::PeerName(self.peer.clone()),
            remote_path: self.remote_path.clone(),
        }
    }
}

/// One file of a source, as the page shows it: what the peer says it is, not what the folder is called.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SourceFileDto {
    /// The peer's full path; what a transfer asks for.
    pub path: String,
    /// Bytes. A number on the wire: the webview cannot carry a 64-bit integer.
    pub size: f64,
    pub extension: String,
    pub bit_rate: Option<u32>,
    pub bit_depth: Option<u32>,
    pub sample_rate: Option<u32>,
    pub length_secs: Option<u32>,
}

/// The plan the release page shows and its Download queue carries out.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PlanDto {
    pub picks: Vec<TrackPickDto>,
    /// Wanted, missing tracks the plan leaves out, and why.
    pub left_out: Vec<LeftOutDto>,
    /// Sum of the picked files' sizes, in bytes.
    pub total_bytes: f64,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackPickDto {
    pub position: String,
    pub peer: String,
    pub directory: String,
    pub remote_path: String,
    pub file: SourceFileDto,
    pub verified: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LeftOutDto {
    pub position: String,
    pub why: LeftOutReasonDto,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LeftOutReasonDto {
    NoSource,
    BelowFloor,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FoundByDto {
    ReleaseSearch,
    TrackSearch { position: String },
}

/// The size check: every file's size fits what it claims, some can't be checked, or some contradict it.
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SourceCheckDto {
    Clean,
    Unverified,
    Suspect,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTransferDto {
    pub position: String,
    pub peer: String,
    pub state: TransferStateDto,
    /// Row 6.1: bytes per second over the newest interval, `null` until a second sample exists. A transfer that has
    /// stalled reports `null` rather than a stale speed.
    pub bytes_per_second: Option<u32>,
    /// The file size the source reported when it was picked, when that source is still kept. The page draws a
    /// determinate bar from it; without it the bar is indeterminate.
    pub expected_size: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TransferStateDto {
    Requested,
    QueuedAtPeer {
        /// Milliseconds since the Unix epoch.
        queued_since: f64,
        /// When this file moves to the next source if nothing changes (story 6.3).
        moves_on_at: f64,
    },
    InProgress {
        /// Bytes moved so far. A number on the wire: the webview cannot carry a 64-bit integer.
        bytes: f64,
    },
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LastSearchDto {
    /// Milliseconds since the Unix epoch.
    pub at: f64,
    pub query: String,
    /// Sources kept after the size check.
    pub found: u32,
}

/// One Transfers-page line: the release row plus one active file.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ActiveTransferLineDto {
    pub release: ReleaseRow,
    pub transfer: ActiveTransferDto,
}

/// Every in-flight transfer in one command — the Transfers page's list without N× `get_release`.
pub async fn list_active_transfers<D, S, C>(
    app: &Api<D, S, C>,
) -> Result<Vec<ActiveTransferLineDto>, CommandError> {
    let (lines, speeds) = app
        .read(|conn| {
            let lines = release::list_active_transfer_lines(conn)?;
            let speeds: Vec<(String, Option<dss_core::transfer::speed::Speed>)> = lines
                .iter()
                .map(|line| {
                    (
                        line.transfer.id.0.clone(),
                        dss_core::transfer::speed::speed_of(conn, &line.transfer.id.0),
                    )
                })
                .collect();
            Ok::<_, dss_core::store::StoreError>((lines, speeds))
        })
        .await?;
    lines
        .into_iter()
        .map(|line| {
            let speed = speeds
                .iter()
                .find(|(id, _)| id == &line.transfer.id.0)
                .and_then(|(_, speed)| *speed);
            Ok(ActiveTransferLineDto {
                release: release_row(&line.summary)?,
                transfer: active_transfer_dto(&line.transfer, speed),
            })
        })
        .collect()
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub async fn get_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<Option<ReleaseView>, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    // The speeds come from the same read as the release, so the page's numbers and its rows cannot disagree.
    let Some((detail, speeds)) = app
        .read(move |conn| {
            let Some(detail) = release::get_release(conn, id)? else {
                return Ok(None);
            };
            let speeds: Vec<(String, Option<dss_core::transfer::speed::Speed>)> = detail
                .active_transfers
                .iter()
                .map(|transfer| {
                    (
                        transfer.id.0.clone(),
                        dss_core::transfer::speed::speed_of(conn, &transfer.id.0),
                    )
                })
                .collect();
            Ok::<_, dss_core::store::StoreError>(Some((detail, speeds)))
        })
        .await?
    else {
        return Ok(None);
    };
    // The timeline is built here rather than in the store: it is the domain's rule applied to the stored entries.
    let entries = app
        .read(move |conn| release::history(conn, id))
        .await?
        .into_iter()
        .map(|entry| (entry.at, entry.entry))
        .collect::<Vec<_>>();
    let now = app.clock().now();
    let timeline = domain::timeline(&entries, now)
        .into_iter()
        .map(timeline_row_dto)
        .collect();
    let catalog = detail.catalog;
    let primary = primary_action_dto(domain::primary_action(
        detail.summary.rollup.status(),
        detail.summary.rollup,
        &detail.plan,
    ));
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
        library_folder: detail.library_folder.clone(),
        tracks: detail
            .tracks
            .iter()
            .map(|track| track_row(track, &detail.plan))
            .collect(),
        candidates: detail.candidates.iter().map(candidate_dto).collect(),
        plan: plan_dto(&detail.plan),
        last_search: detail.last_search.map(last_search_dto),
        active_transfers: detail
            .active_transfers
            .iter()
            .map(|transfer| {
                let speed = speeds
                    .iter()
                    .find(|(id, _)| id == &transfer.id.0)
                    .and_then(|(_, speed)| *speed);
                active_transfer_dto(transfer, speed)
            })
            .collect(),
        timeline,
        failures: detail
            .failures
            .iter()
            .map(|failure| JobFailureDto {
                at: failure.at.0 as f64,
                track: failure.track.as_ref().map(|position| position.0.clone()),
                kind: failure.kind.clone(),
                origin: failure.origin.clone(),
                attempts: failure.attempts,
                reason: failure.reason.clone(),
            })
            .collect(),
        primary,
    }))
}

/// Starts hunting: the release search is queued, and its state arrives as notices. A release whose tracks are all
/// unticked has nothing to search for; Hunt means the user wants it, so those tracks are wanted first.
pub async fn hunt_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.hunt_or_want(id).await?)
}

/// Back to not hunted: queued searches are withdrawn, candidates already found stay.
pub async fn stop_hunt<D, S, C>(app: &Api<D, S, C>, release_id: u32) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::StopHunt, Origin::User).await?)
}

/// Never hunt this release: every track is unwanted, and Auto ignores it until Unskip.
pub async fn skip_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::SkipRelease, Origin::User).await?)
}

/// "Let's hunt": clear the skip, want every track, and start a hunt.
pub async fn unskip_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::UnskipRelease, Origin::User).await?)
}

/// Forget the release: remove it and everything the app stores about it. Files already filed stay on disk.
pub async fn remove_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.remove_release(id).await?)
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CoverArtOutcomeDto {
    pub embedded: u32,
    pub written: u32,
    pub skipped: u32,
    pub failed: u32,
}

impl From<dss_core::library::cover::CoverOutcome> for CoverArtOutcomeDto {
    fn from(outcome: dss_core::library::cover::CoverOutcome) -> Self {
        Self {
            embedded: outcome.embedded,
            written: outcome.written,
            skipped: outcome.skipped,
            failed: outcome.failed,
        }
    }
}

/// Embed the Discogs cover in filed library files, replacing peer artwork when present.
pub async fn apply_discogs_cover_art<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<CoverArtOutcomeDto, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    let row = app.read(move |conn| release::get_release(conn, id)).await?;
    let Some(row) = row else {
        return Err(CommandError::Invalid {
            message: "Release not found.".into(),
        });
    };
    if !row.tracks.iter().any(|track| track.outcome.is_filed()) {
        return Err(CommandError::Invalid {
            message: "Nothing filed in the library yet.".into(),
        });
    }
    if row.catalog.cover_url.is_none() && row.catalog.thumb_url.is_none() {
        return Err(CommandError::Invalid {
            message: "This release has no Discogs cover art.".into(),
        });
    }
    let outcome = dss_core::library::cover::apply_discogs_cover_for_release(app, id).await?;
    if outcome.embedded == 0 && outcome.written == 0 && outcome.failed == 0 {
        return Err(CommandError::Unavailable {
            message: "Could not fetch or apply Discogs cover art.".into(),
        });
    }
    Ok(outcome.into())
}

#[derive(Debug, Clone, Copy, Serialize, Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ArtworkSourceDto {
    Embedded,
    CoverJpg,
}

impl From<dss_core::library::artwork::ArtworkSource> for ArtworkSourceDto {
    fn from(source: dss_core::library::artwork::ArtworkSource) -> Self {
        match source {
            dss_core::library::artwork::ArtworkSource::Embedded => Self::Embedded,
            dss_core::library::artwork::ArtworkSource::CoverJpg => Self::CoverJpg,
        }
    }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ArtworkVariantDto {
    pub fingerprint: String,
    pub thumb_base64: String,
    pub preview_base64: String,
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub sources: Vec<ArtworkSourceDto>,
    pub positions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ScanReleaseArtworkDto {
    pub variants: Vec<ArtworkVariantDto>,
    pub scanned_tracks: u32,
    pub total_tracks: u32,
    pub catalog_cover_url: Option<String>,
    /// True when on-disk art already matches the catalog — hide the compare UI.
    pub settled: bool,
}

/// Thumbnails of cover art already on disk (embedded tags and folder `cover.jpg`).
pub async fn scan_release_artwork<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<ScanReleaseArtworkDto, CommandError> {
    use base64::Engine;
    use base64::engine::general_purpose::STANDARD as B64;

    let id = ReleaseId(i64::from(release_id));
    let (cover_url, thumb_url) = app
        .read(move |conn| release::get_release(conn, id))
        .await?
        .map_or((None, None), |row| {
            (row.catalog.cover_url.clone(), row.catalog.thumb_url.clone())
        });
    let catalog_url = cover_url.clone().or(thumb_url.clone());
    let scan = dss_core::library::artwork::scan_release(app, id).await?;
    let catalog_bytes = dss_core::library::cover::fetch_catalog_image(cover_url, thumb_url).await;
    let settled = catalog_bytes
        .as_deref()
        .is_some_and(|bytes| dss_core::library::artwork::settled_with_catalog(&scan, bytes));
    let variants = scan
        .variants
        .into_iter()
        .map(|variant| ArtworkVariantDto {
            fingerprint: variant.fingerprint,
            thumb_base64: B64.encode(variant.thumb_jpeg),
            preview_base64: B64.encode(variant.preview_jpeg),
            mime: "image/jpeg",
            width: 480,
            height: 480,
            sources: variant.sources.into_iter().map(Into::into).collect(),
            positions: variant.positions,
        })
        .collect();
    Ok(ScanReleaseArtworkDto {
        variants,
        scanned_tracks: scan.scanned_tracks,
        total_tracks: scan.total_tracks,
        catalog_cover_url: catalog_url,
        settled,
    })
}

/// Apply one scanned on-disk variant to every filed audio file in the release folder.
pub async fn apply_on_disk_artwork_variant<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
    fingerprint: String,
) -> Result<CoverArtOutcomeDto, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    let row = app.read(move |conn| release::get_release(conn, id)).await?;
    let Some(row) = row else {
        return Err(CommandError::Invalid {
            message: "Release not found.".into(),
        });
    };
    if !row.tracks.iter().any(|track| track.outcome.is_filed()) {
        return Err(CommandError::Invalid {
            message: "Nothing filed in the library yet.".into(),
        });
    }
    let outcome =
        dss_core::library::artwork::apply_variant_for_release(app, id, &fingerprint).await?;
    if outcome.embedded == 0 && outcome.written == 0 && outcome.failed == 0 {
        return Err(CommandError::Unavailable {
            message: "Could not apply that artwork.".into(),
        });
    }
    Ok(outcome.into())
}

/// Queue every wanted, missing track from the best ranked source.
pub async fn download_best<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app.handle(id, Input::DownloadBest, Origin::User).await?)
}

/// Queue downloads for these positions from the best source.
pub async fn download_tracks<D, S, C>(
    app: &Api<D, S, C>,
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

/// The page's Download: the exact files it showed. `whole_release` records that the user asked for the album.
pub async fn download_picks<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
    picks: Vec<PickDto>,
    whole_release: bool,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app
        .handle(
            id,
            Input::DownloadPicks {
                picks: picks.iter().map(PickDto::to_mix_pick).collect(),
                whole_release,
            },
            Origin::User,
        )
        .await?)
}

/// "Search now" on one missing track: its search runs whatever wait it had (P8). A user click, so it also
/// bypasses the automation window.
pub async fn search_track_now<D, S, C>(
    app: &Api<D, S, C>,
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

/// Want or untick one track. Wanting clears a full-release skip; unticking the last wanted track skips the release.
pub async fn set_track_wanted<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
    position: String,
    wanted: bool,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app
        .handle(
            id,
            Input::SetTrackWanted {
                position: Position::from(position.as_str()),
                wanted,
            },
            Origin::User,
        )
        .await?)
}

/// Want one unticked track and hunt for it: start a release hunt, or force that track's search if already hunting.
pub async fn hunt_track<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    let id = ReleaseId(i64::from(release_id));
    Ok(app
        .hunt_track(id, Position::from(position.as_str()))
        .await?)
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HandlingRow {
    pub release: u32,
    pub artist: String,
    pub title: String,
    /// Discogs' thumbnail, so a Handling row draws the same art as every other release row.
    pub thumb_url: Option<String>,
    pub track: String,
    /// Automatic tries already spent on that track.
    pub attempts: u32,
    /// When the next try runs, in milliseconds since the Unix epoch.
    pub next_try_at: f64,
}

/// Cancel the release's running downloads (story 6.2): the tracks go back to missing, and slskd stops them.
pub async fn cancel_transfers<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    Ok(app
        .handle(
            ReleaseId(i64::from(release_id)),
            Input::CancelTransfers,
            Origin::User,
        )
        .await?)
}

/// Cancel one track's running download, leaving the release's other transfers alone.
pub async fn cancel_transfer<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
    position: String,
) -> Result<(), CommandError> {
    Ok(app
        .handle(
            ReleaseId(i64::from(release_id)),
            Input::CancelTransfer {
                position: Position(position),
            },
            Origin::User,
        )
        .await?)
}

/// Releases the app is still handling: a failed track with automatic tries left. Not Needs you: nobody has to
/// decide anything yet (10.3).
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub async fn get_handling<D, S, C>(app: &Api<D, S, C>) -> Result<Vec<HandlingRow>, CommandError> {
    let rows = app.handling().await?;
    Ok(rows
        .into_iter()
        .map(|row| HandlingRow {
            release: u32::try_from(row.release.0).unwrap_or(u32::MAX),
            artist: row.artist,
            title: row.title,
            thumb_url: row.thumb_url,
            track: row.track.0,
            attempts: row.attempts,
            next_try_at: row.next_try_at as f64,
        })
        .collect())
}

/// "Try now" on one release: the best source is queued again, whatever wait its tracks were on (10.1).
pub async fn retry_release<D, S, C>(
    app: &Api<D, S, C>,
    release_id: u32,
) -> Result<(), CommandError> {
    Ok(app.retry_release(ReleaseId(i64::from(release_id))).await?)
}

/// "Retry these": every release under the filter with a track waiting for another try (10.5).
pub async fn retry_matching<D, S, C>(
    app: &Api<D, S, C>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    Ok(app.retry_matching(list_query(request)?).await?)
}

/// "Hunt everything matching": every not-hunted release under the filter. Returns how many hunts started.
pub async fn hunt_matching<D, S, C>(
    app: &Api<D, S, C>,
    request: ListRequest,
) -> Result<u32, CommandError> {
    Ok(app.hunt_matching(list_query(request)?).await?)
}

/// "Hunt these": the releases the user ticked in the list. Returns how many hunts started.
///
/// A selected set is not a filter: the user picked rows, so the same command must work when the filter has changed or
/// the rows are scattered across pages. Each id is decided on its own state, so one already hunted is skipped.
pub async fn hunt_selected<D, S, C>(
    app: &Api<D, S, C>,
    release_ids: Vec<u32>,
) -> Result<u32, CommandError> {
    let ids = release_ids
        .into_iter()
        .map(|id| ReleaseId(i64::from(id)))
        .collect();
    Ok(app.hunt_ids(ids).await?)
}
