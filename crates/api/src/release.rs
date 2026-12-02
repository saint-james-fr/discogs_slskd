//! The release page: catalog entry, tracklist, ranked candidates; hunting one release or a whole filter.

use domain::search::SourceCheck;
use domain::{
    DEFAULT_QUEUE_WAIT_MS, FoundBy, Input, LastSearch, Position, ReleaseId, Track, TransferState,
    moves_on_at,
};
use dss_core::jobs::Origin;
use dss_core::release::{self, ActiveTransfer, Candidate};
use serde::{Deserialize, Serialize};
use specta::Type;

use super::library::{ListRequest, ReleaseRow, list_query, release_row};
use super::settings::{QualityTierDto, quality_tier_dto};
use crate::{Api, CommandError};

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
        bytes: u32,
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
        tracks: detail.tracks.iter().map(track_row).collect(),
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

fn primary_action_dto(action: domain::PrimaryAction) -> PrimaryActionDto {
    let kind = match action.kind {
        domain::PrimaryKind::Download => PrimaryKindDto::Download,
        domain::PrimaryKind::TakeAnyway => PrimaryKindDto::TakeAnyway,
        domain::PrimaryKind::Cancel => PrimaryKindDto::Cancel,
        domain::PrimaryKind::Unskip => PrimaryKindDto::Unskip,
        domain::PrimaryKind::None => PrimaryKindDto::None,
    };
    PrimaryActionDto {
        kind,
        label: action.label,
    }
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
    if row.library_folder.is_none() {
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

#[expect(
    clippy::cast_precision_loss,
    reason = "a file or album larger than 2^53 bytes cannot exist"
)]
fn bytes_as_number(bytes: u64) -> f64 {
    bytes as f64
}

fn source_file_dto(file: &domain::SourceFile) -> SourceFileDto {
    SourceFileDto {
        path: file.path.clone(),
        size: bytes_as_number(file.size),
        extension: file.extension.clone(),
        bit_rate: file.bit_rate,
        bit_depth: file.bit_depth,
        sample_rate: file.sample_rate,
        length_secs: file.length_secs,
    }
}

fn plan_dto(plan: &domain::GapPlan) -> PlanDto {
    PlanDto {
        picks: plan
            .picks
            .iter()
            .map(|pick| TrackPickDto {
                position: pick.position.0.clone(),
                peer: pick.peer.0.clone(),
                directory: pick.directory.clone(),
                remote_path: pick.remote_path.clone(),
                file: source_file_dto(&pick.file),
                verified: pick.verified,
            })
            .collect(),
        left_out: plan
            .left_out
            .iter()
            .map(|left| LeftOutDto {
                position: left.position.0.clone(),
                why: match left.reason {
                    domain::LeftOutReason::NoSource => LeftOutReasonDto::NoSource,
                    domain::LeftOutReason::BelowFloor => LeftOutReasonDto::BelowFloor,
                },
            })
            .collect(),
        total_bytes: bytes_as_number(plan.total_bytes),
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
        queue_burns: candidate.queue_burns,
        covers: candidate.covers.clone(),
        tracks: candidate
            .tracks
            .iter()
            .map(|file| file.as_ref().map(source_file_dto))
            .collect(),
        extras: candidate.extras,
        verified: candidate.verified.clone(),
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
fn active_transfer_dto(
    transfer: &ActiveTransfer,
    speed: Option<dss_core::transfer::speed::Speed>,
) -> ActiveTransferDto {
    ActiveTransferDto {
        position: transfer.track.0.clone(),
        peer: transfer.peer.0.clone(),
        bytes_per_second: speed
            .map(|speed| u32::try_from(speed.bytes_per_second).unwrap_or(u32::MAX)),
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

/// One domain timeline row as the page reads it: a short line, so the webview never decodes a `History` itself.
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
fn timeline_row_dto(row: domain::TimelineRow) -> TimelineRowDto {
    match row {
        domain::TimelineRow::Entry { at, entry } => TimelineRowDto::Entry {
            at: at.0 as f64,
            what: entry_kind(&entry).to_owned(),
            line: describe(&entry),
        },
        domain::TimelineRow::Compacted { latest_at, summary } => TimelineRowDto::Compacted {
            at: latest_at.0 as f64,
            attempts: summary.count,
            line: summary.line,
        },
    }
}

/// The entry's discriminant, spelled the way the domain's serde tag spells it.
const fn entry_kind(entry: &domain::History) -> &'static str {
    match entry {
        domain::History::Listed { .. } => "listed",
        domain::History::TracklistFetched { .. } => "tracklist_fetched",
        domain::History::CatalogChanged => "catalog_changed",
        domain::History::TrackWantedChanged { .. } => "track_wanted_changed",
        domain::History::HuntStarted => "hunt_started",
        domain::History::HuntEnded => "hunt_ended",
        domain::History::HuntStopped => "hunt_stopped",
        domain::History::Skipped => "skipped",
        domain::History::Searched { .. } => "searched",
        domain::History::DownloadQueued { .. } => "download_queued",
        domain::History::FailedOver { .. } => "failed_over",
        domain::History::TrackFiled { .. } => "track_filed",
        domain::History::TrackRepathed { .. } => "track_repathed",
        domain::History::SearchForced { .. } => "search_forced",
        domain::History::RetriesExhausted { .. } => "retries_exhausted",
        domain::History::TransferFailed { .. } => "transfer_failed",
        domain::History::TransfersCancelled => "transfers_cancelled",
        domain::History::Compacted { .. } => "compacted",
    }
}

/// A timeline entry said in one line, from the entry's own words.
fn describe(entry: &domain::History) -> String {
    match entry {
        domain::History::Listed { scope } => format!("listed as {scope:?}"),
        domain::History::TracklistFetched { added, removed } => {
            format!(
                "tracklist: {} added, {} removed",
                added.len(),
                removed.len()
            )
        }
        domain::History::CatalogChanged => "catalog changed".to_owned(),
        domain::History::TrackWantedChanged { position, wanted } => format!(
            "{position:?} {}",
            if *wanted { "wanted" } else { "unticked" }
        ),
        domain::History::HuntStarted => "hunting".to_owned(),
        domain::History::HuntEnded => "hunt ended".to_owned(),
        domain::History::HuntStopped => "hunt stopped".to_owned(),
        domain::History::Skipped => "skipped".to_owned(),
        domain::History::Searched {
            track,
            query,
            found,
            ..
        } => match track {
            Some(position) => format!("searched {position:?} with {query:?}, {found} found"),
            None => format!("searched {query:?}, {found} found"),
        },
        domain::History::DownloadQueued { peer } => format!("queued from {}", peer.0),
        domain::History::FailedOver { position, to, .. } => {
            format!("{position:?} failed over to {}", to.0)
        }
        domain::History::TrackFiled { position } => format!("filed {position:?}"),
        domain::History::TrackRepathed { position } => format!("renamed {position:?}"),
        domain::History::SearchForced { position } => format!("searched {position:?} now"),
        domain::History::RetriesExhausted { position } => format!("gave up retrying {position:?}"),
        domain::History::TransfersCancelled => "downloads cancelled".to_owned(),
        domain::History::TransferFailed { position, peer } => {
            format!("{position:?} failed at {}, nothing left to try", peer.0)
        }
        domain::History::Compacted { attempts, line } => format!("{attempts} attempts · {line}"),
    }
}
