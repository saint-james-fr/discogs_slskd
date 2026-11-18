//! Statistics and diagnostics (15.1, 15.2, 15.4): the counts, the doctor's checks, and the text bundle a user can
//! attach to a report.

use dss_core::App;
use dss_core::doctor::{Health, JobRow, bundle, health, job_rows};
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
pub(super) struct StatisticsView {
    pub accounting: AccountingDto,
    pub funnel: Vec<FunnelRow>,
    pub by_scope: Vec<ScopeRow>,
    pub filed_tracks: u32,
    pub failed_transfers: u32,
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
    })
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct CheckDto {
    pub name: String,
    pub detail: String,
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct JobRowDto {
    pub kind: String,
    pub state: String,
    pub attempts: u32,
    pub last_error: Option<String>,
}

/// The doctor's checks and the job table: what the Diagnostics page reads.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct DiagnosticsView {
    pub ok: bool,
    pub checks: Vec<CheckDto>,
    pub jobs: Vec<JobRowDto>,
}

/// Runs the integrity checks and lists the jobs.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_diagnostics(app: State<'_, App>) -> Result<DiagnosticsView, CommandError> {
    let (report, jobs): (Health, Vec<JobRow>) = app
        .read(|conn| Ok((health(conn)?, job_rows(conn)?)))
        .await?;
    Ok(DiagnosticsView {
        ok: report.ok(),
        checks: report
            .checks
            .into_iter()
            .map(|check| CheckDto {
                name: check.name.to_owned(),
                detail: check.detail,
                ok: check.ok,
            })
            .collect(),
        jobs: jobs
            .into_iter()
            .map(|job| JobRowDto {
                kind: job.kind,
                state: job.state,
                attempts: job.attempts,
                last_error: job.last_error,
            })
            .collect(),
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
