//! Release page DTO mappers (architecture review #8.3).

use domain::search::SourceCheck;
use domain::{
    DEFAULT_QUEUE_WAIT_MS, FoundBy, LastSearch, Track, TrackOutcome, TransferState, moves_on_at,
};
use dss_core::release::{ActiveTransfer, Candidate};

use super::super::settings::quality_tier_dto;
use super::{
    ActiveTransferDto, CandidateDto, FoundByDto, LastSearchDto, LeftOutDto, LeftOutReasonDto,
    PlanDto, PlanTrackAvailabilityDto, PrimaryActionDto, PrimaryKindDto, SourceCheckDto,
    SourceFileDto, TimelineRowDto, TrackPickDto, TrackRow, TransferStateDto,
};

pub(super) fn primary_action_dto(action: domain::PrimaryAction) -> PrimaryActionDto {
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
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub(super) fn track_row(track: &Track, plan: &domain::GapPlan) -> TrackRow {
    TrackRow {
        position: track.position.0.clone(),
        title: track.title.clone(),
        duration_seconds: track
            .duration
            .map(|duration| u32::try_from(duration.as_secs()).unwrap_or(u32::MAX)),
        wanted: track.wanted,
        filed: track.outcome.is_filed(),
        filed_path: match &track.outcome {
            TrackOutcome::Filed { path, .. } => Some(path.clone()),
            TrackOutcome::Missing => None,
        },
        hunt_misses: track.hunt.map(|hunt| hunt.misses),
        next_search_at: track.hunt.map(|hunt| hunt.next_try_at.0 as f64),
        retry_attempts: track.retry.map(|retry| retry.attempts),
        next_retry_at: track
            .retry
            .and_then(|retry| retry.next_try_at)
            .map(|at| at.0 as f64),
        plan_availability: domain::plan_track_availability(track, plan).map(|value| match value {
            domain::PlanTrackAvailability::Pick => PlanTrackAvailabilityDto::Pick,
            domain::PlanTrackAvailability::BelowFloor => PlanTrackAvailabilityDto::BelowFloor,
            domain::PlanTrackAvailability::NoSource => PlanTrackAvailabilityDto::NoSource,
        }),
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

pub(super) fn plan_dto(plan: &domain::GapPlan) -> PlanDto {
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

pub(super) fn candidate_dto(candidate: &Candidate) -> CandidateDto {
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
pub(super) fn last_search_dto(search: LastSearch) -> LastSearchDto {
    LastSearchDto {
        at: search.at.0 as f64,
        query: search.query,
        found: search.found,
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 and file sizes stay exact in an f64 at this scale"
)]
pub(super) fn active_transfer_dto(
    transfer: &ActiveTransfer,
    speed: Option<dss_core::transfer::speed::Speed>,
) -> ActiveTransferDto {
    ActiveTransferDto {
        position: transfer.track.0.clone(),
        peer: transfer.peer.0.clone(),
        bytes_per_second: speed
            .map(|speed| u32::try_from(speed.bytes_per_second).unwrap_or(u32::MAX)),
        expected_size: transfer.expected_size.map(|size| size as f64),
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
                bytes: *bytes as f64,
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
pub(super) fn timeline_row_dto(row: domain::TimelineRow) -> TimelineRowDto {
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
        domain::History::StaleFileCleared { .. } => "stale_file_cleared",
        domain::History::TrackRemoved { .. } => "track_removed",
        domain::History::FiledFilesDeleted { .. } => "filed_files_deleted",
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
        domain::History::StaleFileCleared { position } => {
            format!("cleared stale path for {position:?}")
        }
        domain::History::TrackRemoved { position, file } => {
            if *file {
                format!("removed {position:?} (file deleted)")
            } else {
                format!("removed {position:?}")
            }
        }
        domain::History::FiledFilesDeleted { positions } => match positions.as_slice() {
            [position] => format!("deleted file for {position:?}"),
            positions => format!("deleted files for {} tracks", positions.len()),
        },
        domain::History::SearchForced { position } => format!("searched {position:?} now"),
        domain::History::RetriesExhausted { position } => format!("gave up retrying {position:?}"),
        domain::History::TransfersCancelled => "downloads cancelled".to_owned(),
        domain::History::TransferFailed { position, peer } => {
            format!("{position:?} failed at {}, nothing left to try", peer.0)
        }
        domain::History::Compacted { attempts, line } => format!("{attempts} attempts · {line}"),
    }
}
