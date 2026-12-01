//! Library tools over IPC (14.3): the health audit and its per-row fixes, and the cleanup pass that tags and
//! deletes.

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use domain::{Position, ReleaseId};
use dss_core::App;
use dss_core::clock::SystemClock;
use dss_core::collection::{Discogs, HttpDiscogs};
use dss_core::library::LocalFileError;
use dss_core::library::audit::{AuditClass, audit_from_disk};
use dss_core::library::report::missing_but_present;
use dss_core::library::tools::{
    FiledTrack, Plan, album_folder, apply_all, duplicates, filed_tracks, plan_for, scan_folder,
};
use dss_core::library::tracklist_check::TracklistError;
use dss_core::library::{FileTagWriter, StdLibraryFs};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, State};

use super::CommandError;

/// One duplicate group, as the settings page lists it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct DuplicateDto {
    pub title: String,
    pub release: u32,
    /// How many files hold the track; more than one is the finding.
    pub copies: u32,
    /// Paired only because their names carry the same title with a performer credit and their lengths agree, rather
    /// than because the library key is literally the same. The page says so, because it is the weaker claim.
    pub credited_variant: bool,
}

/// Runs the three-way audit and scans every release folder: the diagnosis behind the health page.
#[tauri::command]
#[specta::specta]
pub(super) async fn library_health(
    app: State<'_, App>,
    handle: AppHandle,
    release: Option<u32>,
) -> Result<HealthDto, CommandError> {
    let delete_log_path = delete_log_path(&handle)?.to_string_lossy().into_owned();
    let scoped = release.map(|id| ReleaseId(i64::from(id)));
    let (tracks, missing) = app
        .read(move |conn| {
            let tracks = filed_tracks(conn)?;
            // One release is the release page's "check these files": the same audit, over one album folder.
            let tracks = match scoped {
                Some(id) => tracks
                    .into_iter()
                    .filter(|track| track.release == id)
                    .collect(),
                None => tracks,
            };
            let missing = dss_core::library::tools::missing_tracks_by_release(conn)?;
            Ok::<_, dss_core::store::StoreError>((tracks, missing))
        })
        .await?;
    let result = tokio::task::spawn_blocking(move || {
        let report = audit_from_disk(&tracks);
        let duplicate_groups = duplicates(&tracks);
        let mut by_folder: BTreeMap<PathBuf, Vec<&FiledTrack>> = BTreeMap::new();
        for track in &tracks {
            by_folder
                .entry(album_folder(track))
                .or_default()
                .push(track);
        }
        let mut missing_on_disk = Vec::new();
        let mut untracked = Vec::new();
        let mut extra_copies = Vec::new();
        for (folder, known) in by_folder {
            let Some(release) = known.first().map(|track| track.release) else {
                continue;
            };
            let scan = scan_folder(&StdLibraryFs, &folder, &known);
            let declared = missing.get(&release).cloned().unwrap_or_default();
            let names: Vec<String> = scan
                .untracked
                .iter()
                .filter_map(|path| path.file_name())
                .map(|name| name.to_string_lossy().into_owned())
                .collect();
            let present = missing_but_present(release, &folder, &declared, &names);
            let matched: HashSet<PathBuf> =
                present.iter().map(|entry| entry.path.clone()).collect();
            missing_on_disk.extend(present);
            for path in scan.untracked {
                if matched.contains(&path) {
                    continue;
                }
                untracked.push((release, folder.clone(), path));
            }
            if let Some(extra) = scan.extra_copies {
                extra_copies.push((release, extra));
            }
        }
        (
            report,
            missing_on_disk,
            untracked,
            extra_copies,
            duplicate_groups,
        )
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("the library scan stopped: {error}"),
    })?;
    let (report, missing_on_disk, untracked, extra_copies, duplicate_groups) = result;
    let count = |class: AuditClass| u32::try_from(report.count(class)).unwrap_or(u32::MAX);
    Ok(HealthDto {
        summary: HealthSummaryDto {
            filed: u32::try_from(report.filed).unwrap_or(u32::MAX),
            agree: u32::try_from(report.agree).unwrap_or(u32::MAX),
            name_wrong: count(AuditClass::NameWrong),
            title_wrong: count(AuditClass::TitleWrong),
            tag_wrong: count(AuditClass::TagWrong),
            no_title_tag: count(AuditClass::NoTitleTag),
            disagree: count(AuditClass::Disagree),
            missing_file: count(AuditClass::MissingFile),
            unreadable: count(AuditClass::Unreadable),
        },
        rows: report
            .rows
            .into_iter()
            .map(|row| HealthRowDto {
                release: u32::try_from(row.release.0).unwrap_or(u32::MAX),
                artist: row.artist,
                album: row.album,
                position: row.position,
                stored: row.stored,
                tag_title: row.tag_title,
                tag_track: row.tag_track,
                file: row.file,
                path: row.path,
                class: row.class.key().to_owned(),
            })
            .collect(),
        missing_on_disk: missing_on_disk
            .into_iter()
            .map(|entry| MissingOnDiskDto {
                release: u32::try_from(entry.release.0).unwrap_or(u32::MAX),
                position: entry.position,
                title: entry.title,
                path: entry.path.to_string_lossy().into_owned(),
            })
            .collect(),
        untracked: untracked
            .into_iter()
            .map(|(release, folder, path)| UntrackedDto {
                release: u32::try_from(release.0).unwrap_or(u32::MAX),
                folder: folder.to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
            })
            .collect(),
        extra_copies: extra_copies
            .into_iter()
            .map(|(release, extra)| ExtraCopyDto {
                release: u32::try_from(release.0).unwrap_or(u32::MAX),
                folder: extra.folder.to_string_lossy().into_owned(),
                indexed: u32::try_from(extra.indexed).unwrap_or(u32::MAX),
                on_disk: u32::try_from(extra.on_disk).unwrap_or(u32::MAX),
                untracked: u32::try_from(extra.untracked).unwrap_or(u32::MAX),
            })
            .collect(),
        duplicates: duplicate_groups
            .into_iter()
            .map(|group| DuplicateDto {
                title: group.title,
                release: u32::try_from(group.release.0).unwrap_or(u32::MAX),
                copies: u32::try_from(group.files.len()).unwrap_or(u32::MAX),
                credited_variant: group.credited_variant,
            })
            .collect(),
        delete_log_path,
    })
}

/// Renames a filed track's file to its title and repoints the store.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn rename_track(
    app: State<'_, App>,
    release: u32,
    position: String,
) -> Result<String, CommandError> {
    app.rename_filed_track(ReleaseId(i64::from(release)), Position(position))
        .await
        .map_err(|error| local_error(&error))
}

/// One row a batch asked to change.
#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct BatchRowDto {
    pub release: u32,
    pub position: String,
    /// The path the scan saw. The rename itself reloads the track; the log's `from` comes from here.
    pub path: String,
}

/// One row a batch changed. `path` is where the file is now.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct BatchDoneDto {
    pub release: u32,
    pub position: String,
    pub path: String,
}

/// One row a batch could not change, and why. The page keeps the row so it can be tried again.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct BatchFailedDto {
    pub release: u32,
    pub position: String,
    pub error: String,
}

/// What a batch did, row by row.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct BatchResultDto {
    pub done: Vec<BatchDoneDto>,
    pub failed: Vec<BatchFailedDto>,
    /// Set when the files moved but the log could not be written: the moves happened, so the page still gets them.
    pub log_error: Option<String>,
}

/// Renames the files behind `rows`, one at a time, and reports every result.
///
/// It goes through `rename_filed_track`, the one rename path: a free name is chosen first (`unique_file_name`) and the
/// store is told the new path before the row is reported. The page sends chunks so it can show progress and stop
/// between them, and one failure does not stop the rest. The log gets the moves that really happened, because it is
/// what another app follows.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn rename_tracks(
    app: State<'_, App>,
    handle: AppHandle,
    rows: Vec<BatchRowDto>,
) -> Result<BatchResultDto, CommandError> {
    let mut result = BatchResultDto::default();
    let mut moved = Vec::new();
    for row in rows {
        let release = ReleaseId(i64::from(row.release));
        match app
            .rename_filed_track(release, Position(row.position.clone()))
            .await
        {
            Ok(path) => {
                moved.push(dss_core::library::rename_log::RenameRow {
                    at: 0,
                    from: PathBuf::from(&row.path),
                    to: PathBuf::from(&path),
                });
                result.done.push(BatchDoneDto {
                    release: row.release,
                    position: row.position,
                    path,
                });
            }
            Err(error) => result.failed.push(BatchFailedDto {
                release: row.release,
                position: row.position,
                error: error.to_string(),
            }),
        }
    }
    let now = app.clock().now().0;
    let log_path = rename_log_path(&handle)?;
    if let Err(error) = dss_core::library::rename_log::append(&log_path, &moved, now) {
        result.log_error = Some(format!("writing {}: {error}", log_path.display()));
    }
    Ok(result)
}

/// Files the files behind `rows` into the missing tracks their names point at, one at a time.
///
/// Filing tags the file and marks the track filed; it never moves it. The page chunks the list the same way it chunks
/// a rename, so a long rescue list shows progress.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn file_tracks(
    app: State<'_, App>,
    rows: Vec<BatchRowDto>,
) -> Result<BatchResultDto, CommandError> {
    let mut result = BatchResultDto::default();
    for row in rows {
        let release = ReleaseId(i64::from(row.release));
        match app
            .file_local_file(
                release,
                Position(row.position.clone()),
                PathBuf::from(&row.path),
            )
            .await
        {
            Ok(()) => result.done.push(BatchDoneDto {
                release: row.release,
                position: row.position,
                path: row.path,
            }),
            Err(error) => result.failed.push(BatchFailedDto {
                release: row.release,
                position: row.position,
                error: error.to_string(),
            }),
        }
    }
    Ok(result)
}

/// Writes the release's title and track number into a filed file.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn write_track_tags(
    app: State<'_, App>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    app.write_track_tags(ReleaseId(i64::from(release)), Position(position))
        .await
        .map_err(|error| local_error(&error))
}

/// Deletes a library file no track points at.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn delete_untracked(
    app: State<'_, App>,
    handle: AppHandle,
    path: String,
) -> Result<(), CommandError> {
    let log = delete_log_path(&handle)?;
    app.delete_untracked(PathBuf::from(path), &log)
        .await
        .map_err(|error| local_error(&error))
}

/// Fetches the linked Discogs pressing, so the health page can compare or refresh its tracklist.
async fn fetch_discogs(
    app: &App,
    release: ReleaseId,
) -> Result<domain::FetchedRelease, CommandError> {
    let discogs = app
        .discogs_of(release)
        .await?
        .ok_or(CommandError::Invalid {
            message: "this release is not linked to a Discogs pressing".into(),
        })?;
    let token = app
        .discogs_token()
        .await
        .map_err(|error| CommandError::Invalid {
            message: error.to_string(),
        })?
        .ok_or(CommandError::Invalid {
            message: "set a Discogs token first".into(),
        })?;
    let client = HttpDiscogs::production(Arc::new(SystemClock)).map_err(|error| {
        CommandError::Unavailable {
            message: error.to_string(),
        }
    })?;
    client
        .release(&token, discogs)
        .await
        .map_err(|error| CommandError::Unavailable {
            message: error.to_string(),
        })
}

fn tracklist_error(error: &TracklistError) -> CommandError {
    match error {
        TracklistError::UnknownRelease(_) | TracklistError::NotLinked => CommandError::Invalid {
            message: error.to_string(),
        },
        TracklistError::Store(_) | TracklistError::Refused(_) => CommandError::Internal {
            message: error.to_string(),
        },
    }
}

/// Compares the store's tracklist with the linked Discogs pressing.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn check_tracklist(
    app: State<'_, App>,
    release: u32,
) -> Result<TracklistCheckDto, CommandError> {
    let release = ReleaseId(i64::from(release));
    let fetched = fetch_discogs(&app, release).await?;
    let check = app
        .check_tracklist(release, &fetched)
        .await
        .map_err(|error| tracklist_error(&error))?;
    Ok(TracklistCheckDto {
        stored: u32::try_from(check.stored).unwrap_or(u32::MAX),
        discogs: u32::try_from(check.discogs).unwrap_or(u32::MAX),
        positions_match: check.positions_match,
        titles_match: check.titles_match,
        only_in_store: check.only_in_store,
        only_on_discogs: check.only_on_discogs,
    })
}

/// Makes the linked Discogs tracklist authoritative, carrying filed files to their new positions by title.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn refresh_tracklist(
    app: State<'_, App>,
    release: u32,
) -> Result<(), CommandError> {
    let release = ReleaseId(i64::from(release));
    let fetched = fetch_discogs(&app, release).await?;
    app.replace_tracklist(release, fetched)
        .await
        .map_err(|error| tracklist_error(&error))
}

/// Files a file the folder already holds into the missing track its name points at.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn file_local_file(
    app: State<'_, App>,
    release: u32,
    position: String,
    path: String,
) -> Result<(), CommandError> {
    let release_id = ReleaseId(i64::from(release));
    app.file_local_file(release_id, Position(position), PathBuf::from(path))
        .await
        .map_err(|error| local_error(&error))
}

fn local_error(error: &LocalFileError) -> CommandError {
    match error {
        LocalFileError::UnknownRelease(_)
        | LocalFileError::UnknownTrack(_)
        | LocalFileError::AlreadyFiled(_)
        | LocalFileError::NotFiled(_)
        | LocalFileError::Referenced
        | LocalFileError::OutsideLibrary
        | LocalFileError::NoFile(_)
        | LocalFileError::NoFolders => CommandError::Invalid {
            message: error.to_string(),
        },
        LocalFileError::Tag { .. }
        | LocalFileError::Log { .. }
        | LocalFileError::Refused(_)
        | LocalFileError::Store(_)
        | LocalFileError::Blocking(_) => CommandError::Internal {
            message: error.to_string(),
        },
    }
}

/// Stops the running cleanup pass at its next file or folder. It writes nothing and its command reports
/// `canceled: true`, so the page does not pretend a report exists.
#[expect(
    clippy::needless_pass_by_value,
    reason = "a Tauri command receives its state by value; this one only borrows it"
)]
#[tauri::command]
#[specta::specta]
pub(super) fn cancel_cleanup(app: State<'_, App>) {
    app.cancel_cleanup();
}

/// One run's two files, as the Past reports list shows them.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReportFileDto {
    /// The run's key: the timestamp, as the digits in its file name. Opaque to the page, checked before use.
    pub id: String,
    /// Milliseconds since the epoch, for the list's date.
    pub at: f64,
    pub markdown: String,
    pub json: String,
    pub markdown_bytes: u32,
    pub json_bytes: u32,
}

/// Every cleanup report on disk, newest first.
#[tauri::command]
#[specta::specta]
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub(super) async fn list_library_reports(
    handle: AppHandle,
) -> Result<Vec<ReportFileDto>, CommandError> {
    let dir = reports_dir(&handle).await?;
    let mut reports = Vec::new();
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", dir.display()),
        })?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?
    {
        let path = entry.path();
        let Some(at) = report_at(&path, "md") else {
            continue;
        };
        let json = dir.join(format!("cleanup-{at}.json"));
        // A half-written pair cannot be saved or read, so a run with no JSON is not listed.
        if !tokio::fs::try_exists(&json).await.unwrap_or(false) {
            continue;
        }
        let size = async |path: &Path| tokio::fs::metadata(path).await.map_or(0, |meta| meta.len());
        reports.push(ReportFileDto {
            id: at.to_string(),
            at: at as f64,
            markdown: path.to_string_lossy().into_owned(),
            json: json.to_string_lossy().into_owned(),
            markdown_bytes: u32::try_from(size(&path).await).unwrap_or(u32::MAX),
            json_bytes: u32::try_from(size(&json).await).unwrap_or(u32::MAX),
        });
    }
    reports.sort_by_key(|report| std::cmp::Reverse(report.id.parse::<i64>().unwrap_or(0)));
    Ok(reports)
}

/// Deletes every cleanup report, both formats, and says how many runs that was.
#[tauri::command]
#[specta::specta]
pub(super) async fn clear_library_reports(handle: AppHandle) -> Result<u32, CommandError> {
    let dir = reports_dir(&handle).await?;
    let mut runs = 0_u32;
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", dir.display()),
        })?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?
    {
        let path = entry.path();
        let markdown = report_at(&path, "md").is_some();
        let json = report_at(&path, "json").is_some();
        if !markdown && !json {
            continue;
        }
        tokio::fs::remove_file(&path)
            .await
            .map_err(|error| CommandError::Internal {
                message: format!("removing {}: {error}", path.display()),
            })?;
        if markdown {
            runs = runs.saturating_add(1);
        }
    }
    Ok(runs)
}

/// Copies one report to where the user chose to save it. The source is built from the run's timestamp, never from a
/// path the page supplies, so this cannot read anything outside the reports folder.
#[tauri::command]
#[specta::specta]
pub(super) async fn save_report_copy(
    handle: AppHandle,
    id: String,
    format: String,
    destination: String,
) -> Result<String, CommandError> {
    // The id is the only part of the source path the page supplies: digits only, so `..` and separators cannot
    // reach anything outside the reports folder.
    if id.is_empty() || id.len() > 20 || !id.chars().all(|character| character.is_ascii_digit()) {
        return Err(CommandError::Invalid {
            message: "that report id is not one of ours".to_owned(),
        });
    }
    let extension = match format.as_str() {
        "md" => "md",
        "json" => "json",
        other => {
            return Err(CommandError::Invalid {
                message: format!("unknown report format: {other}"),
            });
        }
    };
    let source = reports_dir(&handle)
        .await?
        .join(format!("cleanup-{id}.{extension}"));
    if !tokio::fs::try_exists(&source).await.unwrap_or(false) {
        return Err(CommandError::Invalid {
            message: "that report is no longer there".to_owned(),
        });
    }
    let destination = PathBuf::from(destination);
    if let Some(parent) = destination.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| CommandError::Internal {
                message: format!("creating {}: {error}", parent.display()),
            })?;
    }
    tokio::fs::copy(&source, &destination)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("copying to {}: {error}", destination.display()),
        })?;
    Ok(destination.to_string_lossy().into_owned())
}

/// How many filed paths a repoint would rewrite, so the page can say it before the button becomes live.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repoint_preview(
    app: State<'_, App>,
    from: String,
) -> Result<u32, CommandError> {
    Ok(app.repoint_count(Path::new(&from)).await?)
}

/// Rewrites every filed path from the old library root to the new one. The files are assumed already moved (the
/// user moved the folder); this only makes the store agree.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repoint_library_root(
    app: State<'_, App>,
    from: String,
    to: String,
) -> Result<u32, CommandError> {
    let from = PathBuf::from(from);
    let to = PathBuf::from(to);
    Ok(app.repoint_library_root(&from, &to).await?)
}

/// One file on disk that the index calls a missing track: the "file it" action.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct MissingOnDiskDto {
    pub release: u32,
    pub position: String,
    pub title: String,
    pub path: String,
}

/// The library audit's summary, one count per class.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct HealthSummaryDto {
    pub filed: u32,
    pub agree: u32,
    pub name_wrong: u32,
    pub title_wrong: u32,
    pub tag_wrong: u32,
    pub no_title_tag: u32,
    pub disagree: u32,
    pub missing_file: u32,
    pub unreadable: u32,
}

/// One file the three-way audit could not call `agree`.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct HealthRowDto {
    pub release: u32,
    pub artist: String,
    pub album: String,
    pub position: String,
    pub stored: String,
    pub tag_title: Option<String>,
    pub tag_track: Option<String>,
    pub file: String,
    pub path: String,
    pub class: String,
}

/// A file on disk with no track row and no missing track it names.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct UntrackedDto {
    pub release: u32,
    pub folder: String,
    pub path: String,
}

/// A folder holding materially more files than the index knows.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExtraCopyDto {
    pub release: u32,
    pub folder: String,
    pub indexed: u32,
    pub on_disk: u32,
    pub untracked: u32,
}

/// Everything one health scan found.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct HealthDto {
    pub summary: HealthSummaryDto,
    pub rows: Vec<HealthRowDto>,
    pub missing_on_disk: Vec<MissingOnDiskDto>,
    pub untracked: Vec<UntrackedDto>,
    pub extra_copies: Vec<ExtraCopyDto>,
    /// Files that hold one track more than once. Listed, never deleted: which copy to keep is the reader's call.
    pub duplicates: Vec<DuplicateDto>,
    /// Where deletions are logged, so another app (Rekordbox) can drop the same paths.
    pub delete_log_path: String,
}

/// How the store's tracklist compares to a fresh Discogs one.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct TracklistCheckDto {
    pub stored: u32,
    pub discogs: u32,
    pub positions_match: bool,
    pub titles_match: bool,
    pub only_in_store: Vec<String>,
    pub only_on_discogs: Vec<String>,
}

/// What a dry run or an apply did, so the page can say it without opening the report.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnrichReportDto {
    /// Releases with something to report.
    pub releases: u32,
    pub tag_changes: u32,
    pub deletions: u32,
    /// Where the markdown report landed; the page lists it with the JSON beside it.
    pub report_path: String,
    /// The same run as JSON, for a script or a model.
    pub json_path: String,
    /// Set once a real pass ran.
    pub tagged: u32,
    pub deleted: u32,
    /// The user stopped the pass before it read the library; nothing was written and no report exists.
    pub canceled: bool,
    pub failed: Vec<String>,
}

/// Where the dry-run report lives: beside the app's other output, not in the music tree and not in the repo.
/// Where cleanup reports accumulate, one markdown and one JSON per run: `<data>/reports/cleanup-<ms>.md|json`.
async fn reports_dir(handle: &AppHandle) -> Result<PathBuf, CommandError> {
    let dir = crate::mode::data_dir(handle)
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?
        .join("reports");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("creating {}: {error}", dir.display()),
        })?;
    Ok(dir)
}

/// The run's timestamp from `cleanup-<ms>.<ext>`. Anything else in the folder is not ours and is ignored.
fn report_at(path: &Path, extension: &str) -> Option<i64> {
    if path.extension()?.to_str()? != extension {
        return None;
    }
    path.file_stem()?
        .to_str()?
        .strip_prefix("cleanup-")?
        .parse()
        .ok()
}

/// Where deletions are logged: beside the rename log, append-only.
/// Where the append-only rename log lives: beside the cleanup report, and the only record an external app (Rekordbox,
/// a playlist) can follow to find a file that moved.
fn rename_log_path(handle: &AppHandle) -> Result<PathBuf, CommandError> {
    let data_dir = crate::mode::data_dir(handle).map_err(|error| CommandError::Internal {
        message: error.to_string(),
    })?;
    Ok(data_dir.join(dss_core::library::rename_log::FILE))
}

fn delete_log_path(handle: &AppHandle) -> Result<PathBuf, CommandError> {
    let data_dir = crate::mode::data_dir(handle).map_err(|error| CommandError::Internal {
        message: error.to_string(),
    })?;
    Ok(data_dir.join(dss_core::library::delete_log::FILE))
}

/// Runs the tag-and-cleanup pass over the real library.
///
/// `apply: false` writes the report and changes nothing. `apply: true` re-derives the same plan and refuses any
/// deletion the report on disk does not list, so reading the report is what authorises a deletion rather than a
/// formality. It never moves a file. The file work runs off the command thread: the library is an SMB share and the
/// pass touches thousands of files.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn enrich_library(
    app: State<'_, App>,
    handle: AppHandle,
    apply: bool,
) -> Result<EnrichReportDto, CommandError> {
    let reports = reports_dir(&handle).await?;
    let tracks = app.read(filed_tracks).await?;
    let missing = app
        .read(dss_core::library::tools::missing_tracks_by_release)
        .await?;

    // The dry run's work — reading every file's tags and listing every folder — is blocking I/O.
    let canceled = app.start_cleanup();
    let planned = tokio::task::spawn_blocking({
        let tracks = tracks.clone();
        let canceled = Arc::clone(&canceled);
        move || {
            dss_core::library::report::build_report_from_disk(
                &StdLibraryFs,
                &tracks,
                &missing,
                || canceled.load(std::sync::atomic::Ordering::Relaxed),
            )
        }
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("the library scan stopped: {error}"),
    })?;

    // Stopped by the page: nothing was read to the end, so nothing is written and no report is claimed.
    let Some(planned) = planned else {
        return Ok(EnrichReportDto {
            releases: 0,
            tag_changes: 0,
            deletions: 0,
            report_path: String::new(),
            json_path: String::new(),
            tagged: 0,
            deleted: 0,
            canceled: true,
            failed: Vec::new(),
        });
    };

    // Both halves of one run share a timestamp: a script picks the JSON, a person reads the markdown beside it.
    let at = app.clock().now().0;
    let markdown_path = reports.join(format!("cleanup-{at}.md"));
    let json_path = reports.join(format!("cleanup-{at}.json"));
    let markdown = planned.to_markdown();
    let json = serde_json::to_string_pretty(&planned).map_err(|error| CommandError::Internal {
        message: format!("rendering the report as JSON: {error}"),
    })?;
    tokio::fs::write(&markdown_path, &markdown)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("writing {}: {error}", markdown_path.display()),
        })?;
    tokio::fs::write(&json_path, json)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("writing {}: {error}", json_path.display()),
        })?;

    let mut dto = EnrichReportDto {
        releases: u32::try_from(planned.releases.len()).unwrap_or(u32::MAX),
        tag_changes: u32::try_from(
            planned
                .releases
                .iter()
                .map(|r| r.changes.len())
                .sum::<usize>(),
        )
        .unwrap_or(u32::MAX),
        deletions: u32::try_from(
            planned
                .releases
                .iter()
                .map(|r| r.candidates.len())
                .sum::<usize>(),
        )
        .unwrap_or(u32::MAX),
        report_path: markdown_path.to_string_lossy().into_owned(),
        json_path: json_path.to_string_lossy().into_owned(),
        tagged: 0,
        deleted: 0,
        canceled: false,
        failed: Vec::new(),
    };
    if !apply {
        return Ok(dto);
    }

    // The report on disk is the authority for what may be deleted. A file it does not name is refused in `apply_all`.
    let listed: HashSet<PathBuf> = planned
        .releases
        .iter()
        .flat_map(|release| release.candidates.iter().map(|c| c.path.clone()))
        .collect();
    let candidates: Vec<_> = planned
        .releases
        .iter()
        .flat_map(|release| release.candidates.clone())
        .collect();

    let applied = tokio::task::spawn_blocking(move || {
        let plans: Vec<(&FiledTrack, Plan)> = tracks
            .iter()
            .map(|track| (track, plan_for(track, &album_folder(track))))
            .collect();
        apply_all(&StdLibraryFs, &FileTagWriter, &plans, &candidates, &listed)
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("the pass stopped: {error}"),
    })?;

    // One writer call, after the files have settled, so a row never points at a file that is gone.
    let deleted: Vec<_> = planned
        .releases
        .iter()
        .flat_map(|release| release.candidates.iter())
        .filter(|candidate| !candidate.path.exists())
        .cloned()
        .collect();
    app.settle_library_rows(deleted, applied.tagged_files.clone())
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?;

    dto.tagged = applied.tagged;
    dto.deleted = applied.deleted;
    dto.failed = applied.failed;
    Ok(dto)
}
