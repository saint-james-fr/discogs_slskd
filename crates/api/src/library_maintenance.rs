//! Unified library maintenance: one command writes the maintenance report pair and returns row-level health.
//!
//! The blocking pass runs **`build_report_from_disk`** and **`dss_core::library::health_scan`** in sequence.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use dss_core::library::tools::{
    ApplyPhase, ApplyProgress, FiledTrack, Plan, album_folder, apply_all, filed_tracks, plan_for,
};
use dss_core::library::{FileTagWriter, StdLibraryFs};
use serde::{Deserialize, Serialize};
use specta::Type;

use dss_core::library::health_scan::health_scan_parts;

use crate::tools::{
    EnrichReportDto, HealthDto, HealthSummaryDto, ReleaseThumbDto, delete_log_path,
    filed_for_scope, health_dto, rename_log_path,
};
use crate::{Api, CommandError};

/// One maintenance scan: bulk plan dry-run, then row-level health findings, one saved report.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceDto {
    pub health: HealthDto,
    pub tag_changes: u32,
    pub deletions: u32,
    pub report_path: String,
    pub json_path: String,
    pub canceled: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceReportWrite<'a> {
    /// Set when the scan was release-scoped; the hub hydrates only full-library reports.
    #[serde(skip_serializing_if = "Option::is_none")]
    scope_release: Option<u32>,
    health: &'a HealthDto,
    plan: &'a dss_core::library::report::RunReport,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceReportScope {
    #[serde(default)]
    scope_release: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceReportHealth {
    health: HealthDto,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceReportRead {
    plan: MaintenancePlanRead,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaintenancePlanRead {
    releases: Vec<MaintenanceReleaseRead>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TagChangeRead {
    path: PathBuf,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceReleaseRead {
    #[serde(default)]
    changes: Vec<TagChangeRead>,
    candidates: Vec<dss_core::library::tools::CopyCandidate>,
}

fn read_maintenance_report(text: &str) -> Result<MaintenancePlanRead, CommandError> {
    let file: MaintenanceReportRead =
        serde_json::from_str(text).map_err(|error| CommandError::Internal {
            message: format!("reading the maintenance report: {error}"),
        })?;
    Ok(file.plan)
}

fn counts_from_plan(plan: &MaintenancePlanRead) -> (u32, u32, u32) {
    let releases = u32::try_from(plan.releases.len()).unwrap_or(u32::MAX);
    let tag_changes = u32::try_from(
        plan.releases
            .iter()
            .map(|release| release.changes.len())
            .sum::<usize>(),
    )
    .unwrap_or(u32::MAX);
    let deletions = u32::try_from(
        plan.releases
            .iter()
            .map(|release| release.candidates.len())
            .sum::<usize>(),
    )
    .unwrap_or(u32::MAX);
    (releases, tag_changes, deletions)
}

fn counts_from_run(plan: &dss_core::library::report::RunReport) -> (u32, u32) {
    let tag_changes = u32::try_from(
        plan.releases
            .iter()
            .map(|release| release.changes.len())
            .sum::<usize>(),
    )
    .unwrap_or(u32::MAX);
    let deletions = u32::try_from(
        plan.releases
            .iter()
            .map(|release| release.candidates.len())
            .sum::<usize>(),
    )
    .unwrap_or(u32::MAX);
    (tag_changes, deletions)
}

fn candidates_from_plan(
    plan: &MaintenancePlanRead,
) -> Vec<dss_core::library::tools::CopyCandidate> {
    plan.releases
        .iter()
        .flat_map(|release| release.candidates.clone())
        .collect()
}

fn canceled_dto(delete_log: String, rename_log: String) -> MaintenanceDto {
    MaintenanceDto {
        health: HealthDto {
            summary: HealthSummaryDto {
                filed: 0,
                agree: 0,
                name_wrong: 0,
                title_wrong: 0,
                tag_wrong: 0,
                no_title_tag: 0,
                disagree: 0,
                missing_file: 0,
                unreadable: 0,
            },
            rows: Vec::new(),
            missing_on_disk: Vec::new(),
            untracked: Vec::new(),
            extra_copies: Vec::new(),
            duplicates: Vec::new(),
            orphan_folders: Vec::new(),
            delete_log_path: delete_log,
            rename_log_path: rename_log,
            thumbs: Vec::new(),
        },
        tag_changes: 0,
        deletions: 0,
        report_path: String::new(),
        json_path: String::new(),
        canceled: true,
    }
}

fn release_ids_in_health(health: &HealthDto) -> Vec<i64> {
    let mut ids: HashSet<i64> = HashSet::new();
    for row in &health.rows {
        ids.insert(i64::from(row.release));
    }
    for row in &health.missing_on_disk {
        ids.insert(i64::from(row.release));
    }
    for row in &health.untracked {
        ids.insert(i64::from(row.release));
    }
    for row in &health.extra_copies {
        ids.insert(i64::from(row.release));
    }
    for row in &health.duplicates {
        ids.insert(i64::from(row.release));
    }
    ids.into_iter().collect()
}

async fn attach_logs_and_thumbs<D, S, C>(
    app: &Api<D, S, C>,
    mut health: HealthDto,
) -> Result<HealthDto, CommandError> {
    health.delete_log_path = delete_log_path(&app.paths).to_string_lossy().into_owned();
    health.rename_log_path = rename_log_path(&app.paths).to_string_lossy().into_owned();
    let ids = release_ids_in_health(&health);
    if ids.is_empty() {
        health.thumbs = Vec::new();
        return Ok(health);
    }
    health.thumbs = app
        .read(move |conn| {
            let mut thumbs = Vec::with_capacity(ids.len());
            for id in &ids {
                let thumb_url: Option<String> = conn
                    .query_row(
                        "SELECT thumb_url FROM releases WHERE id = ?1",
                        [*id],
                        |row| row.get(0),
                    )
                    .unwrap_or(None);
                thumbs.push(ReleaseThumbDto {
                    release: u32::try_from(*id).unwrap_or(u32::MAX),
                    thumb_url,
                });
            }
            Ok::<_, dss_core::store::StoreError>(thumbs)
        })
        .await
        .map_err(CommandError::from)?;
    Ok(health)
}

/// Reads a completed maintenance report from disk (or the newest maintenance report when `json_path` is absent).
pub async fn load_library_maintenance<D, S, C>(
    app: &Api<D, S, C>,
    json_path: Option<String>,
) -> Result<MaintenanceDto, CommandError> {
    let json = match json_path {
        Some(path) => crate::report::resolve_maintenance_json_path(app, &path).await?,
        None => latest_maintenance_json(app).await?,
    };
    let text = tokio::fs::read_to_string(&json)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", json.display()),
        })?;
    let health: MaintenanceReportHealth =
        serde_json::from_str(&text).map_err(|error| CommandError::Internal {
            message: format!("reading health from {}: {error}", json.display()),
        })?;
    let plan = read_maintenance_report(&text)?;
    let (_, tag_changes, deletions) = counts_from_plan(&plan);
    let markdown = maintenance_markdown_path(&json);
    let health = attach_logs_and_thumbs(app, health.health).await?;
    Ok(MaintenanceDto {
        health,
        tag_changes,
        deletions,
        report_path: markdown.to_string_lossy().into_owned(),
        json_path: json.to_string_lossy().into_owned(),
        canceled: false,
    })
}

async fn latest_maintenance_json<D, S, C>(app: &Api<D, S, C>) -> Result<PathBuf, CommandError> {
    let reports = crate::report::list_library_reports(app).await?;
    let mut saw_scoped_only = false;
    for report in reports
        .into_iter()
        .filter(|report| report.kind == "maintenance")
    {
        let path = PathBuf::from(&report.json);
        let text =
            tokio::fs::read_to_string(&path)
                .await
                .map_err(|error| CommandError::Internal {
                    message: format!("reading {}: {error}", path.display()),
                })?;
        let scope: MaintenanceReportScope = serde_json::from_str(&text).unwrap_or_default();
        if scope.scope_release.is_none() {
            return Ok(path);
        }
        saw_scoped_only = true;
    }
    Err(CommandError::Invalid {
        message: if saw_scoped_only {
            "no full-library maintenance report on disk yet".into()
        } else {
            "no maintenance report on disk yet".into()
        },
    })
}

fn maintenance_markdown_path(json: &Path) -> PathBuf {
    json.with_extension("md")
}

pub async fn library_maintenance<D, S, C>(
    app: &Api<D, S, C>,
    release: Option<u32>,
    progress: impl Fn(MaintenanceProgress) + Send + Sync + 'static,
) -> Result<MaintenanceDto, CommandError> {
    let delete_log = delete_log_path(&app.paths).to_string_lossy().into_owned();
    let (tracks, missing) = filed_for_scope(app, release).await?;
    let library_root = app
        .read(dss_core::settings::current_settings)
        .await?
        .folders
        .as_ref()
        .map(|folders| PathBuf::from(&folders.library));
    let canceled = app.start_cleanup();
    let total = u32::try_from(tracks.len()).unwrap_or(u32::MAX);
    let progress = Arc::new(progress);
    progress(MaintenanceProgress {
        op: "scan".into(),
        phase: "tags".into(),
        done: 0,
        total,
        status: "running".into(),
    });
    let result = tokio::task::spawn_blocking({
        let canceled = Arc::clone(&canceled);
        let delete_log = delete_log.clone();
        let library_root = library_root.clone();
        let progress = Arc::clone(&progress);
        move || {
            let planned = dss_core::library::report::build_report_from_disk(
                &StdLibraryFs,
                &tracks,
                &missing,
                || canceled.load(std::sync::atomic::Ordering::Relaxed),
                Some(&|done, total| {
                    progress(MaintenanceProgress {
                        op: "scan".into(),
                        phase: "tags".into(),
                        done,
                        total,
                        status: "running".into(),
                    });
                }),
            );
            if canceled.load(std::sync::atomic::Ordering::Relaxed) || planned.is_none() {
                return None;
            }
            let planned = planned.unwrap_or_default();
            progress(MaintenanceProgress {
                op: "scan".into(),
                phase: "health".into(),
                done: total,
                total,
                status: "running".into(),
            });
            let library_root = library_root.clone();
            let health = health_dto(
                delete_log,
                health_scan_parts(&tracks, &missing, library_root.as_deref()),
            );
            Some((health, planned))
        }
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("the library scan stopped: {error}"),
    })?;
    let Some((health, planned)) = result else {
        progress(MaintenanceProgress {
            op: "scan".into(),
            phase: "canceled".into(),
            done: 0,
            total,
            status: "canceled".into(),
        });
        return Ok(canceled_dto(
            delete_log_path(&app.paths).to_string_lossy().into_owned(),
            rename_log_path(&app.paths).to_string_lossy().into_owned(),
        ));
    };
    let health = attach_logs_and_thumbs(app, health).await?;
    let (tag_changes, deletions) = counts_from_run(&planned);
    let at = app.clock().now().0;
    let markdown = planned.to_markdown();
    let json = serde_json::to_string_pretty(&MaintenanceReportWrite {
        scope_release: release,
        health: &health,
        plan: &planned,
    })
    .map_err(|error| CommandError::Internal {
        message: format!("rendering the maintenance report as JSON: {error}"),
    })?;
    let written =
        crate::report::write_report_pair(&app.paths, "maintenance", at, markdown, json).await?;
    progress(MaintenanceProgress {
        op: "scan".into(),
        phase: "done".into(),
        done: total,
        total,
        status: "done".into(),
    });
    Ok(MaintenanceDto {
        health,
        tag_changes,
        deletions,
        report_path: written.markdown,
        json_path: written.json,
        canceled: false,
    })
}

/// Which bulk actions from a saved report may run.
#[derive(Debug, Clone, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceApplyOptions {
    #[serde(default = "default_apply_enabled")]
    pub retag: bool,
    #[serde(default = "default_apply_enabled")]
    pub delete_copies: bool,
    #[serde(default)]
    pub clear_stale_refs: bool,
}

/// Live Maintenance progress (scan or bulk apply) for a determinate bar that survives leaving the page.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MaintenanceProgress {
    /// `scan` or `apply`.
    pub op: String,
    /// Phase within the op (`tags`, `retag`, `delete`, `clear_stale`, …).
    pub phase: String,
    /// Units finished across the whole op.
    pub done: u32,
    /// Units planned for this op.
    pub total: u32,
    /// `running`, `done`, or `canceled`.
    pub status: String,
}

/// Legacy name kept for IPC call sites mid-refactor.
pub type MaintenanceApplyProgress = MaintenanceProgress;

const fn default_apply_enabled() -> bool {
    true
}

/// Applies bulk tag retags (current filed tracks) and deletes only copies listed in the report JSON.
fn retag_plans_from_report(
    tracks: &[FiledTrack],
    plan: &MaintenancePlanRead,
) -> Vec<(FiledTrack, Plan)> {
    let paths: HashSet<PathBuf> = plan
        .releases
        .iter()
        .flat_map(|release| release.changes.iter().map(|change| change.path.clone()))
        .collect();
    tracks
        .iter()
        .filter(|track| paths.contains(&track.path))
        .map(|track| {
            let folder = album_folder(track);
            (track.clone(), plan_for(track, &folder))
        })
        .collect()
}

pub async fn apply_library_maintenance<D, S, C>(
    app: &Api<D, S, C>,
    json_path: String,
    options: MaintenanceApplyOptions,
    progress: impl Fn(MaintenanceApplyProgress) + Send + Sync + 'static,
) -> Result<EnrichReportDto, CommandError> {
    let json_path = crate::report::resolve_maintenance_json_path(app, &json_path).await?;
    let tracks = app.read(filed_tracks).await?;
    let text = tokio::fs::read_to_string(&json_path)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", json_path.display()),
        })?;
    let health_report: MaintenanceReportHealth =
        serde_json::from_str(&text).map_err(|error| CommandError::Internal {
            message: format!("reading health from {}: {error}", json_path.display()),
        })?;
    let plan = read_maintenance_report(&text)?;
    let (releases, tag_changes, deletions) = counts_from_plan(&plan);
    let candidates = candidates_from_plan(&plan);
    let listed: HashSet<PathBuf> = candidates.iter().map(|entry| entry.path.clone()).collect();
    let candidates_for_apply = if options.delete_copies {
        candidates.clone()
    } else {
        Vec::new()
    };
    let canceled = app.start_cleanup();
    let stale_rows: Vec<(u32, String)> = if options.clear_stale_refs {
        health_report
            .health
            .rows
            .iter()
            .filter(|row| row.class == "missing_file" || row.class == "unreadable")
            .map(|row| (row.release, row.position.clone()))
            .collect()
    } else {
        Vec::new()
    };
    let retag = options.retag;
    let plans_for_apply = retag_plans_from_report(&tracks, &plan);
    let tag_n = if retag {
        u32::try_from(plans_for_apply.len()).unwrap_or(u32::MAX)
    } else {
        0
    };
    let del_n = u32::try_from(candidates_for_apply.len()).unwrap_or(u32::MAX);
    let clear_n = u32::try_from(stale_rows.len()).unwrap_or(u32::MAX);
    let total = tag_n.saturating_add(del_n).saturating_add(clear_n);
    let progress = Arc::new(progress);
    let emit = {
        let progress = Arc::clone(&progress);
        move |phase: &str, done: u32, status: &str| {
            progress(MaintenanceProgress {
                op: "apply".into(),
                phase: phase.to_owned(),
                done: done.min(total),
                total,
                status: status.to_owned(),
            });
        }
    };
    if total > 0 {
        emit("retag", 0, "running");
    }
    let cancel_flag = Arc::clone(&canceled);
    let emit_blocking = {
        let progress = Arc::clone(&progress);
        move |tick: ApplyProgress| {
            let (phase, done) = match tick.phase {
                ApplyPhase::Retag => ("retag", tick.done),
                ApplyPhase::Delete => ("delete", tag_n.saturating_add(tick.done)),
            };
            progress(MaintenanceProgress {
                op: "apply".into(),
                phase: phase.to_owned(),
                done: done.min(total),
                total,
                status: "running".into(),
            });
        }
    };
    let applied = tokio::task::spawn_blocking(move || {
        let plans: Vec<(&FiledTrack, Plan)> = if retag {
            plans_for_apply
                .iter()
                .map(|(track, plan)| (track, plan.clone()))
                .collect()
        } else {
            Vec::new()
        };
        apply_all(
            &StdLibraryFs,
            &FileTagWriter,
            &plans,
            &candidates_for_apply,
            &listed,
            Some(cancel_flag.as_ref()),
            Some(&emit_blocking),
        )
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("the pass stopped: {error}"),
    })?;
    let mut cleared = 0u32;
    let mut stale_failures = applied.failed.clone();
    if !stale_rows.is_empty() && !canceled.load(std::sync::atomic::Ordering::Relaxed) {
        let clear_base = tag_n.saturating_add(del_n);
        for (index, (release, position)) in stale_rows.into_iter().enumerate() {
            if canceled.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            match app
                .clear_stale_filed(
                    domain::ReleaseId(i64::from(release)),
                    domain::Position(position.clone()),
                )
                .await
            {
                Ok(()) => cleared += 1,
                Err(error) => stale_failures.push(format!("clear stale {position}: {error}")),
            }
            emit(
                "clear_stale",
                clear_base.saturating_add(u32::try_from(index + 1).unwrap_or(u32::MAX)),
                "running",
            );
        }
    }
    let deleted: Vec<_> = candidates
        .iter()
        .filter(|candidate| !candidate.path.exists())
        .cloned()
        .collect();
    if !applied.deleted_paths.is_empty() {
        let now = app.clock().now().0;
        let log = delete_log_path(&app.paths);
        let rows: Vec<_> = applied
            .deleted_paths
            .iter()
            .map(|path| dss_core::library::delete_log::DeleteRow {
                at: now,
                path: path.clone(),
            })
            .collect();
        if let Err(error) = dss_core::library::delete_log::append(&log, &rows, now) {
            stale_failures.push(format!("delete log: {error}"));
        }
    }
    app.settle_library_rows(deleted, applied.tagged_files.clone())
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?;
    let was_canceled = applied.canceled || canceled.load(std::sync::atomic::Ordering::Relaxed);
    emit(
        if was_canceled { "canceled" } else { "done" },
        total,
        if was_canceled { "canceled" } else { "done" },
    );
    Ok(EnrichReportDto {
        releases,
        tag_changes,
        deletions,
        report_path: String::new(),
        json_path: json_path.to_string_lossy().into_owned(),
        tagged: applied.tagged,
        deleted: applied.deleted,
        canceled: was_canceled,
        failed: stale_failures,
        cleared,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maintenance_scope_reads_release_field() {
        let scoped: MaintenanceReportScope =
            serde_json::from_str(r#"{"scopeRelease":3}"#).expect("scoped");
        assert_eq!(scoped.scope_release, Some(3));
        let full: MaintenanceReportScope = serde_json::from_str("{}").expect("empty");
        assert!(full.scope_release.is_none());
    }

    #[test]
    fn apply_options_default_to_enabled() {
        let options: MaintenanceApplyOptions = serde_json::from_str("{}").expect("defaults apply");
        assert!(options.retag);
        assert!(options.delete_copies);
        assert!(!options.clear_stale_refs);
    }

    #[test]
    fn stored_maintenance_json_hydrates_dto_counts() {
        let json = r#"{
            "health": {
                "summary": {
                    "filed": 2,
                    "agree": 2,
                    "nameWrong": 0,
                    "titleWrong": 0,
                    "tagWrong": 0,
                    "noTitleTag": 0,
                    "disagree": 0,
                    "missingFile": 0,
                    "unreadable": 0
                },
                "rows": [],
                "missingOnDisk": [],
                "untracked": [],
                "extraCopies": [],
                "duplicates": [],
                "deleteLogPath": "/tmp/deletes.tsv"
            },
            "plan": {
                "releases": [
                    {
                        "artist": "A",
                        "title": "B",
                        "changes": [
                            {"path": "/tmp/a.flac", "fields": []},
                            {"path": "/tmp/b.flac", "fields": []}
                        ],
                        "candidates": [],
                        "missingOnDisk": []
                    }
                ],
                "filesScanned": 2,
                "foldersScanned": 1
            }
        }"#;
        let health: MaintenanceReportHealth =
            serde_json::from_str(json).expect("health section must deserialize");
        let plan = read_maintenance_report(json).expect("plan section must parse");
        let (_, tag_changes, deletions) = counts_from_plan(&plan);
        assert_eq!(health.health.summary.filed, 2);
        assert_eq!(tag_changes, 2);
        assert_eq!(deletions, 0);
    }
}
