//! Statistics and diagnostics (15.1, 15.2, 15.4): the counts, the doctor's checks, and the text bundle a user can
//! attach to a report.

use dss_core::App;
use dss_core::doctor::{Health, Jobs, bundle, health, job_groups};
use dss_core::stats::Statistics;
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, State};

use super::CommandError;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct AccountingDto {
    pub in_library: u32,
    pub not_hunted: u32,
    pub searched_no_match: u32,
    pub waiting_on_you: u32,
    pub working: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct FunnelRow {
    pub status: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ScopeRow {
    pub scope: String,
    pub count: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct GenreRowDto {
    pub genre: String,
    pub in_library: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnrichmentDto {
    pub total: u32,
    pub with_genres: u32,
    pub with_cover: u32,
    pub with_discogs: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct FailureRowDto {
    pub reason: String,
    pub releases: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct StatisticsView {
    pub accounting: AccountingDto,
    pub funnel: Vec<FunnelRow>,
    pub by_scope: Vec<ScopeRow>,
    pub filed_tracks: u32,
    pub failed_transfers: u32,
    /// Releases whose release search has run at least once.
    pub searched: u32,
    pub genres: Vec<GenreRowDto>,
    pub enrichment: EnrichmentDto,
    pub failures: Vec<FailureRowDto>,
}

/// The counts the Statistics page shows.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_statistics(app: State<'_, App>) -> Result<StatisticsView, CommandError> {
    let stats: Statistics = app.read(dss_core::stats::statistics).await?;
    Ok(StatisticsView {
        accounting: AccountingDto {
            in_library: stats.accounting.in_library,
            not_hunted: stats.accounting.not_hunted,
            searched_no_match: stats.accounting.searched_no_match,
            waiting_on_you: stats.accounting.waiting_on_you,
            working: stats.accounting.working,
            total: stats.accounting.total,
        },
        funnel: stats
            .funnel
            .into_iter()
            .map(|(status, count)| FunnelRow {
                status: status_name(status).to_owned(),
                count,
            })
            .collect(),
        by_scope: stats
            .by_scope
            .into_iter()
            .map(|(scope, count)| ScopeRow {
                scope: scope_name(scope).to_owned(),
                count,
            })
            .collect(),
        filed_tracks: stats.quality.iter().map(|row| row.files).sum(),
        failed_transfers: stats.failed_transfers,
        searched: stats.searched,
        genres: stats
            .genres
            .into_iter()
            .map(|row| GenreRowDto {
                genre: row.genre,
                in_library: row.in_library,
                total: row.total,
            })
            .collect(),
        enrichment: EnrichmentDto {
            total: stats.enrichment.total,
            with_genres: stats.enrichment.with_genres,
            with_cover: stats.enrichment.with_cover,
            with_discogs: stats.enrichment.with_discogs,
        },
        failures: stats
            .failures
            .into_iter()
            .map(|row| FailureRowDto {
                reason: row.reason,
                releases: row.releases,
            })
            .collect(),
    })
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct CheckDto {
    pub id: String,
    pub name: String,
    pub detail: String,
    pub hint: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct JobGroupDto {
    pub state: String,
    /// `warning` for an expected hunt outcome, `error` for anything the app could not do.
    pub severity: String,
    pub kind: String,
    /// The common origin, or `mixed` when the group holds more than one.
    pub origin: String,
    pub release: Option<u32>,
    pub release_artist: Option<String>,
    pub release_title: Option<String>,
    pub count: u32,
    pub attempts: u32,
    pub max_attempts: u32,
    pub last_error: Option<String>,
    /// Milliseconds since the epoch.
    pub last_attempt_at: Option<f64>,
    /// When the earliest queued job is due, in milliseconds since the epoch.
    pub run_after: f64,
}

/// The queue as the Jobs page reads it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct JobsView {
    pub total: u32,
    pub failed: u32,
    pub running: u32,
    pub queued: u32,
    pub groups: Vec<JobGroupDto>,
}

/// What a repair rewrote, split by the part a user sees: the rows fixed and the labels that changed.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct RepairDto {
    pub releases: u32,
    pub statuses: u32,
}

/// The doctor's checks: what the Diagnostics page reads.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiagnosticsView {
    pub ok: bool,
    pub checks: Vec<CheckDto>,
}

/// Runs the integrity checks.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_diagnostics(app: State<'_, App>) -> Result<DiagnosticsView, CommandError> {
    let report: Health = app.read(health).await?;
    Ok(DiagnosticsView {
        ok: report.ok(),
        checks: report
            .checks
            .into_iter()
            .map(|check| CheckDto {
                id: check.id.to_owned(),
                name: check.name.to_owned(),
                detail: check.detail,
                hint: check.hint.to_owned(),
                ok: check.ok,
            })
            .collect(),
    })
}

/// The background queue as the Jobs page lists it: totals for the filters, and one row per release/kind/reason
/// problem rather than one row per job.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_jobs(app: State<'_, App>) -> Result<JobsView, CommandError> {
    let jobs: Jobs = app.read(job_groups).await?;
    Ok(JobsView {
        total: jobs.total,
        failed: jobs.failed,
        running: jobs.running,
        queued: jobs.queued,
        groups: jobs.groups.into_iter().map(group_dto).collect(),
    })
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
fn group_dto(group: dss_core::doctor::JobGroup) -> JobGroupDto {
    JobGroupDto {
        state: group.state,
        severity: group.severity.to_owned(),
        kind: group.kind,
        origin: group.origin,
        release: group
            .release
            .map(|id| u32::try_from(id).unwrap_or(u32::MAX)),
        release_artist: group.release_artist,
        release_title: group.release_title,
        count: group.count,
        attempts: group.attempts,
        max_attempts: group.max_attempts,
        last_error: group.last_error,
        last_attempt_at: group.last_attempt_at.map(|at| at as f64),
        run_after: group.run_after as f64,
    }
}

/// Deletes failed jobs. Queued and running work is untouched: this only clears the failed history a monitor shows.
#[tauri::command]
#[specta::specta]
pub(super) async fn clear_failed_jobs(app: State<'_, App>) -> Result<u32, CommandError> {
    Ok(app.clear_failed_jobs().await?)
}

/// Rewrites the stored rollups the library list reads. Derived data only: no track, source or file is touched, and
/// only releases whose rollup disagrees are written.
#[tauri::command]
#[specta::specta]
pub(super) async fn repair_rollups(app: State<'_, App>) -> Result<RepairDto, CommandError> {
    let repaired = app.repair_rollups().await?;
    Ok(RepairDto {
        releases: repaired.releases,
        statuses: repaired.statuses,
    })
}

/// Writes the diagnostics bundle to `<data dir>/diagnostics.txt` and returns where it went, so the page can offer to
/// open the folder rather than pasting a wall of text.
#[tauri::command]
#[specta::specta]
pub(super) async fn write_diagnostics(
    app: State<'_, App>,
    handle: AppHandle,
) -> Result<String, CommandError> {
    let data_dir = crate::mode::data_dir(&handle).map_err(|error| CommandError::Internal {
        message: error.to_string(),
    })?;
    // Captured by value: the read closure must be `'static`, and these paths outlive the query either way.
    let bundle_dir = data_dir.clone();
    let log_path = data_dir.join(crate::LOG_FILE);
    let slskd_log_path = data_dir.join("slskd").join("slskd.log");
    let text = app
        .read(move |conn| bundle(conn, &bundle_dir, &log_path, &slskd_log_path))
        .await?;
    let out = data_dir.join("diagnostics.txt");
    dss_core::doctor::write_bundle(&text, &out).map_err(|error| CommandError::Internal {
        message: format!("writing {}: {error}", out.display()),
    })?;
    Ok(out.to_string_lossy().into_owned())
}

const fn status_name(status: domain::ReleaseStatus) -> &'static str {
    match status {
        domain::ReleaseStatus::NoTracks => "no_tracks",
        domain::ReleaseStatus::NothingWanted => "nothing_wanted",
        domain::ReleaseStatus::Complete => "complete",
        domain::ReleaseStatus::Transferring => "transferring",
        domain::ReleaseStatus::CandidatesFound => "candidates_found",
        domain::ReleaseStatus::Hunting => "hunting",
        domain::ReleaseStatus::NotHunted => "not_hunted",
    }
}

const fn scope_name(scope: domain::Scope) -> &'static str {
    match scope {
        domain::Scope::Collection => "collection",
        domain::Scope::Wantlist => "wantlist",
        domain::Scope::Other => "other",
    }
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ActivityDto {
    pub searching: u32,
    pub waiting: u32,
    pub downloading: u32,
    pub queued_at_peer: u32,
    pub stopped_last_hour: u32,
    pub peers_skipped: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchSlotDto {
    pub release: u32,
    pub artist: String,
    pub title: String,
    /// The track a track search is for; `null` for a release search.
    pub track: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct EntryDto {
    /// Milliseconds since the epoch, as a string: a `f64` would lose exactness and Specta refuses `i64`.
    pub at: String,
    pub release: u32,
    pub artist: String,
    pub title: String,
    pub area: String,
    pub level: String,
    pub text: String,
}

/// The live view (M6-U5): the counters, the searches running now, and what happened.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LiveView {
    pub activity: ActivityDto,
    pub slots: Vec<SearchSlotDto>,
    pub entries: Vec<EntryDto>,
}

/// What the app is doing right now and what it has been doing. `areas` and `level` filter the feed; an empty `areas`
/// means every area.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_live(
    app: State<'_, App>,
    areas: Vec<String>,
    level: Option<String>,
    limit: Option<u32>,
) -> Result<LiveView, CommandError> {
    let now = app.clock().now();
    let wanted: Vec<dss_core::diagnostics::Area> = areas
        .iter()
        .filter_map(|area| match area.as_str() {
            "search" => Some(dss_core::diagnostics::Area::Search),
            "download" => Some(dss_core::diagnostics::Area::Download),
            "library" => Some(dss_core::diagnostics::Area::Library),
            "collection" => Some(dss_core::diagnostics::Area::Collection),
            _ => None,
        })
        .collect();
    let min_level = match level.as_deref() {
        Some("warn") => Some(dss_core::diagnostics::Level::Warn),
        Some("error") => Some(dss_core::diagnostics::Level::Error),
        _ => None,
    };
    let limit = limit.unwrap_or(100);
    let (activity, slots, entries) = app
        .read(move |conn| {
            Ok((
                dss_core::diagnostics::activity(conn, now)?,
                dss_core::diagnostics::search_slots(conn)?,
                dss_core::diagnostics::entries(conn, &wanted, min_level, limit)?,
            ))
        })
        .await?;
    Ok(LiveView {
        activity: ActivityDto {
            searching: activity.searching,
            waiting: activity.waiting,
            downloading: activity.downloading,
            queued_at_peer: activity.queued_at_peer,
            stopped_last_hour: activity.stopped_last_hour,
            peers_skipped: activity.peers_skipped,
        },
        slots: slots
            .into_iter()
            .map(|slot| SearchSlotDto {
                release: u32::try_from(slot.release.0).unwrap_or(u32::MAX),
                artist: slot.artist,
                title: slot.title,
                track: slot.track,
            })
            .collect(),
        entries: entries
            .into_iter()
            .map(|entry| EntryDto {
                at: entry.at.0.to_string(),
                release: u32::try_from(entry.release.0).unwrap_or(u32::MAX),
                artist: entry.artist,
                title: entry.title,
                area: area_name(entry.area).to_owned(),
                level: level_name(entry.level).to_owned(),
                text: entry.text,
            })
            .collect(),
    })
}

const fn area_name(area: dss_core::diagnostics::Area) -> &'static str {
    match area {
        dss_core::diagnostics::Area::Search => "search",
        dss_core::diagnostics::Area::Download => "download",
        dss_core::diagnostics::Area::Library => "library",
        dss_core::diagnostics::Area::Collection => "collection",
    }
}

const fn level_name(level: dss_core::diagnostics::Level) -> &'static str {
    match level {
        dss_core::diagnostics::Level::Info => "info",
        dss_core::diagnostics::Level::Warn => "warn",
        dss_core::diagnostics::Level::Error => "error",
    }
}
