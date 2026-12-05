//! Library tools (14.3): maintenance scan payloads, per-row fixes, and tracklist tools.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use domain::{Position, ReleaseId};
use dss_core::App;
use dss_core::collection::Discogs;
use dss_core::library::audit::AuditClass;
use dss_core::library::health_scan::HealthScanParts;
use dss_core::library::tools::{FiledTrack, filed_tracks};
use dss_core::library::tracklist_check::TracklistError;
use dss_core::library::{LocalFileError, OrphanAdoptError};
use dss_runtime::Paths;
use serde::{Deserialize, Serialize};

// Deserialize is used when hydrating a saved maintenance report JSON into the same DTOs the scan returns.
use specta::Type;

use crate::library::{ScopeDto, scope_from_dto};
use crate::{Api, CommandError};

use domain::DiscogsId;

pub use crate::library_maintenance::{
    MaintenanceApplyOptions, MaintenanceApplyProgress, MaintenanceDto, MaintenanceProgress,
    apply_library_maintenance, library_maintenance, load_library_maintenance,
};

/// One filed copy inside a duplicate group.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateCopyDto {
    pub position: String,
    pub path: String,
}

/// One duplicate group, as the settings page lists it.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateDto {
    pub title: String,
    pub release: u32,
    /// How many files hold the track; more than one is the finding.
    pub copies: u32,
    /// Paired only because their names carry the same title with a performer credit and their lengths agree, rather
    /// than because the library key is literally the same. The page says so, because it is the weaker claim.
    pub credited_variant: bool,
    #[serde(default)]
    pub copy_paths: Vec<DuplicateCopyDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OrphanFolderDto {
    pub folder: String,
    pub paths: Vec<String>,
}

pub(crate) fn health_dto(
    delete_log_path: String,
    (
        report,
        missing_on_disk,
        untracked,
        extra_copies,
        duplicate_groups,
        orphan_folders,
    ): HealthScanParts,
) -> HealthDto {
    let count = |class: AuditClass| u32::try_from(report.count(class)).unwrap_or(u32::MAX);
    HealthDto {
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
                untracked_paths: extra
                    .untracked_paths
                    .iter()
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect(),
            })
            .collect(),
        duplicates: duplicate_groups
            .into_iter()
            .map(|group| {
                let copy_paths: Vec<DuplicateCopyDto> = group
                    .copies
                    .iter()
                    .map(|copy| DuplicateCopyDto {
                        position: copy.position.clone(),
                        path: copy.path.to_string_lossy().into_owned(),
                    })
                    .collect();
                DuplicateDto {
                    title: group.title,
                    release: u32::try_from(group.release.0).unwrap_or(u32::MAX),
                    copies: u32::try_from(copy_paths.len()).unwrap_or(u32::MAX),
                    credited_variant: group.credited_variant,
                    copy_paths,
                }
            })
            .collect(),
        orphan_folders: orphan_folders
            .into_iter()
            .map(|folder| OrphanFolderDto {
                folder: folder.folder.to_string_lossy().into_owned(),
                paths: folder
                    .paths
                    .into_iter()
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect(),
            })
            .collect(),
        delete_log_path,
        rename_log_path: String::new(),
        thumbs: Vec::new(),
    }
}

pub(crate) async fn filed_for_scope<D, S, C>(
    app: &Api<D, S, C>,
    release: Option<u32>,
) -> Result<(Vec<FiledTrack>, HashMap<ReleaseId, Vec<(String, String)>>), CommandError> {
    let scoped = release.map(|id| ReleaseId(i64::from(id)));
    app.read(move |conn| {
        let tracks = filed_tracks(conn)?;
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
    .await
    .map_err(Into::into)
}

/// Drops one duplicate copy after the user picked which path to keep.
pub async fn drop_duplicate_copy<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    keeper_path: String,
    drop_path: String,
) -> Result<(), CommandError> {
    let log = delete_log_path(&app.paths);
    app.drop_duplicate_copy(
        ReleaseId(i64::from(release)),
        Path::new(&keeper_path),
        PathBuf::from(drop_path),
        &log,
    )
    .await
    .map_err(|error| local_error(&error))
}

/// Clears a filed track whose library path is gone or unusable.
pub async fn clear_stale_filed<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    app.clear_stale_filed(ReleaseId(i64::from(release)), Position(position))
        .await
        .map_err(|error| local_error(&error))
}

/// Links an orphan album folder to a Discogs release, sets its shelf, and files audio already on disk.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AdoptOrphanFolderDto {
    pub release: u32,
    pub filed: u32,
    pub skipped: u32,
}

pub async fn adopt_orphan_folder<D: Discogs, S, C>(
    app: &Api<D, S, C>,
    folder: String,
    discogs_release: u32,
    scope: ScopeDto,
) -> Result<AdoptOrphanFolderDto, CommandError> {
    let outcome = app
        .adopt_orphan_folder(
            &*app.discogs,
            DiscogsId(i64::from(discogs_release)),
            PathBuf::from(folder),
            scope_from_dto(scope),
        )
        .await
        .map_err(orphan_adopt_error)?;
    Ok(AdoptOrphanFolderDto {
        release: u32::try_from(outcome.release_id.0).unwrap_or(u32::MAX),
        filed: outcome.filed,
        skipped: outcome.skipped,
    })
}

/// Renames a filed track's file to its title and repoints the store.
pub async fn rename_track<D, S, C>(
    app: &Api<D, S, C>,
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
pub struct BatchRowDto {
    pub release: u32,
    pub position: String,
    /// The path the scan saw. The rename itself reloads the track; the log's `from` comes from here.
    pub path: String,
}

/// One row a batch changed. `path` is where the file is now.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BatchDoneDto {
    pub release: u32,
    pub position: String,
    pub path: String,
}

/// One row a batch could not change, and why. The page keeps the row so it can be tried again.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BatchFailedDto {
    pub release: u32,
    pub position: String,
    pub error: String,
}

/// What a batch did, row by row.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct BatchResultDto {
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
pub async fn rename_tracks<D, S, C>(
    app: &Api<D, S, C>,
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
    let log_path = rename_log_path(&app.paths);
    if let Err(error) = dss_core::library::rename_log::append(&log_path, &moved, now) {
        result.log_error = Some(format!("writing {}: {error}", log_path.display()));
    }
    Ok(result)
}

/// Files the files behind `rows` into the missing tracks their names point at, one at a time.
///
/// Filing tags the file and marks the track filed; it never moves it. The page chunks the list the same way it chunks
/// a rename, so a long rescue list shows progress.
pub async fn file_tracks<D, S, C>(
    app: &Api<D, S, C>,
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
pub async fn write_track_tags<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    app.write_track_tags(ReleaseId(i64::from(release)), Position(position))
        .await
        .map_err(|error| local_error(&error))
}

/// Deletes a library file no track points at.
pub async fn delete_untracked<D, S, C>(
    app: &Api<D, S, C>,
    path: String,
) -> Result<(), CommandError> {
    let log = delete_log_path(&app.paths);
    app.delete_untracked(PathBuf::from(path), &log)
        .await
        .map_err(|error| local_error(&error))
}

/// Deletes one filed track's file, appends it to the delete log, and returns the track to missing.
pub async fn delete_filed_track<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    let log = delete_log_path(&app.paths);
    app.delete_filed_track(ReleaseId(i64::from(release)), Position(position), &log)
        .await
        .map_err(|error| local_error(&error))
}

/// Removes a row from a release. A filed row's file is deleted and logged first.
pub async fn remove_track<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    position: String,
) -> Result<(), CommandError> {
    let log = delete_log_path(&app.paths);
    app.remove_track(ReleaseId(i64::from(release)), Position(position), &log)
        .await
        .map_err(|error| local_error(&error))
}

/// Deletes every filed file of a release, logging each path. Returns how many files were removed.
pub async fn delete_release_files<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
) -> Result<u32, CommandError> {
    let log = delete_log_path(&app.paths);
    app.delete_release_files(ReleaseId(i64::from(release)), &log)
        .await
        .map_err(|error| local_error(&error))
}

/// Fetches the linked Discogs pressing, so the health page can compare or refresh its tracklist.
async fn fetch_discogs<D: Discogs>(
    app: &App,
    discogs_client: &D,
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
    discogs_client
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
pub async fn check_tracklist<D: Discogs, S, C>(
    app: &Api<D, S, C>,
    release: u32,
) -> Result<TracklistCheckDto, CommandError> {
    let release = ReleaseId(i64::from(release));
    let fetched = fetch_discogs(app, &*app.discogs, release).await?;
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
pub async fn refresh_tracklist<D: Discogs, S, C>(
    app: &Api<D, S, C>,
    release: u32,
) -> Result<(), CommandError> {
    let release = ReleaseId(i64::from(release));
    let fetched = fetch_discogs(app, &*app.discogs, release).await?;
    app.replace_tracklist(release, fetched)
        .await
        .map_err(|error| tracklist_error(&error))
}

/// Files a file the folder already holds into the missing track its name points at.
pub async fn file_local_file<D, S, C>(
    app: &Api<D, S, C>,
    release: u32,
    position: String,
    path: String,
) -> Result<(), CommandError> {
    let release_id = ReleaseId(i64::from(release));
    app.file_local_file(release_id, Position(position), PathBuf::from(path))
        .await
        .map_err(|error| local_error(&error))
}

fn orphan_adopt_error(error: OrphanAdoptError) -> CommandError {
    match error {
        OrphanAdoptError::Manual(manual) => CommandError::Internal {
            message: manual.to_string(),
        },
        OrphanAdoptError::LocalFile(local) => local_error(&local),
        OrphanAdoptError::Handle(handle) => CommandError::Internal {
            message: handle.to_string(),
        },
        OrphanAdoptError::Store(store) => CommandError::Internal {
            message: store.to_string(),
        },
        OrphanAdoptError::Refused(message) => CommandError::Invalid { message },
    }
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
        | LocalFileError::NoFolders
        | LocalFileError::LibraryUnavailable(_)
        | LocalFileError::NotAllowed(_) => CommandError::Invalid {
            message: error.to_string(),
        },
        LocalFileError::Delete { .. }
        | LocalFileError::Tag { .. }
        | LocalFileError::Log { .. }
        | LocalFileError::Refused(_)
        | LocalFileError::Partial { .. }
        | LocalFileError::Store(_)
        | LocalFileError::Blocking(_) => CommandError::Internal {
            message: error.to_string(),
        },
    }
}

/// Stops the running cleanup pass at its next file or folder. It writes nothing and its command reports
/// `canceled: true`, so the page does not pretend a report exists.
pub fn cancel_cleanup<D, S, C>(api: &Api<D, S, C>) {
    api.app.cancel_cleanup();
}

/// How many filed paths a repoint would rewrite, so the page can say it before the button becomes live.
pub async fn repoint_preview<D, S, C>(
    app: &Api<D, S, C>,
    from: String,
) -> Result<u32, CommandError> {
    Ok(app.repoint_count(Path::new(&from)).await?)
}

/// Rewrites every filed path from the old library root to the new one. The files are assumed already moved (the
/// user moved the folder); this only makes the store agree.
pub async fn repoint_library_root<D, S, C>(
    app: &Api<D, S, C>,
    from: String,
    to: String,
) -> Result<u32, CommandError> {
    let from = PathBuf::from(from);
    let to = PathBuf::from(to);
    Ok(app.repoint_library_root(&from, &to).await?)
}

/// One file on disk that the index calls a missing track: the "file it" action.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MissingOnDiskDto {
    pub release: u32,
    pub position: String,
    pub title: String,
    pub path: String,
}

/// The library audit's summary, one count per class.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HealthSummaryDto {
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
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HealthRowDto {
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
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UntrackedDto {
    pub release: u32,
    pub folder: String,
    pub path: String,
}

/// A folder holding materially more files than the index knows.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExtraCopyDto {
    pub release: u32,
    pub folder: String,
    pub indexed: u32,
    pub on_disk: u32,
    pub untracked: u32,
    #[serde(default)]
    pub untracked_paths: Vec<String>,
}

/// Everything one health scan found.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HealthDto {
    pub summary: HealthSummaryDto,
    pub rows: Vec<HealthRowDto>,
    pub missing_on_disk: Vec<MissingOnDiskDto>,
    pub untracked: Vec<UntrackedDto>,
    pub extra_copies: Vec<ExtraCopyDto>,
    /// Files that hold one track more than once. Listed, never deleted: which copy to keep is the reader's call.
    pub duplicates: Vec<DuplicateDto>,
    /// Album folders with audio on disk but no filed track in that folder.
    #[serde(default)]
    pub orphan_folders: Vec<OrphanFolderDto>,
    /// Where deletions are logged, so another app (Rekordbox) can drop the same paths.
    pub delete_log_path: String,
    /// Where renames are logged (`from` → `to`), same data folder as the delete log.
    #[serde(default)]
    pub rename_log_path: String,
    /// Discogs catalog thumbs for releases that appear in this scan (`release` → URL).
    #[serde(default)]
    pub thumbs: Vec<ReleaseThumbDto>,
}

/// One release's catalog thumb for maintenance list covers.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseThumbDto {
    pub release: u32,
    pub thumb_url: Option<String>,
}

/// How the store's tracklist compares to a fresh Discogs one.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TracklistCheckDto {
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
pub struct EnrichReportDto {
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
    pub cleared: u32,
    /// The user stopped the pass before it read the library; nothing was written and no report exists.
    pub canceled: bool,
    pub failed: Vec<String>,
}

/// Where the dry-run report lives: beside the app's other output, not in the music tree and not in the repo.
/// Where deletions are logged: beside the rename log, append-only.
/// Where the append-only rename log lives: beside the cleanup report, and the only record an external app (Rekordbox,
/// a playlist) can follow to find a file that moved.
pub(crate) fn rename_log_path(paths: &Paths) -> PathBuf {
    paths.data_dir().join(dss_core::library::rename_log::FILE)
}

pub(crate) fn delete_log_path(paths: &Paths) -> PathBuf {
    paths.data_dir().join(dss_core::library::delete_log::FILE)
}

/// Reads the append-only path log an external app (Rekordbox) uses after maintenance.
pub async fn read_library_path_log<D, S, C>(
    app: &Api<D, S, C>,
    kind: String,
) -> Result<String, CommandError> {
    let path = match kind.as_str() {
        "deletes" => delete_log_path(&app.paths),
        "renames" => rename_log_path(&app.paths),
        other => {
            return Err(CommandError::Invalid {
                message: format!("unknown library path log: {other}"),
            });
        }
    };
    match tokio::fs::read_to_string(&path).await {
        Ok(text) => Ok(text),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(error) => Err(CommandError::Internal {
            message: format!("reading {}: {error}", path.display()),
        }),
    }
}

/// A filed audio file under the configured library folder, for browser preview.
pub async fn resolve_library_audio_path<D, S, C>(
    app: &Api<D, S, C>,
    path: &str,
) -> Result<PathBuf, CommandError> {
    let folders = app
        .read(dss_core::settings::current_settings)
        .await?
        .folders
        .ok_or(CommandError::Invalid {
            message: "library folder is not set".into(),
        })?;
    let library = folders.library;
    let given = PathBuf::from(path);
    tokio::task::spawn_blocking(move || {
        resolve_library_audio_path_blocking(&given, library.as_path())
    })
    .await
    .map_err(|error| CommandError::Internal {
        message: format!("resolving audio path: {error}"),
    })?
}

fn resolve_library_audio_path_blocking(
    given: &Path,
    library: &Path,
) -> Result<PathBuf, CommandError> {
    let file = given
        .canonicalize()
        .map_err(|error| CommandError::Invalid {
            message: format!("that audio file is not on disk: {error}"),
        })?;
    let root = library
        .canonicalize()
        .map_err(|error| CommandError::Internal {
            message: format!("library folder: {error}"),
        })?;
    if !file.starts_with(&root) {
        return Err(CommandError::Invalid {
            message: "that path is outside the library".into(),
        });
    }
    if !file.is_file() {
        return Err(CommandError::Invalid {
            message: "that path is not a file".into(),
        });
    }
    Ok(file)
}
