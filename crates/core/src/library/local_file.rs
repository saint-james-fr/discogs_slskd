//! Filing a file the folder already holds into a missing track.
//!
//! The library scan pairs a missing track with a file whose name starts with its position. This is the action that
//! makes such a pairing true: tag the file from the release's Discogs data, then file it through the release state.
//! Nothing is moved — the file is already in the release's folder — and the release handler remains the only writer.

use std::path::{Path, PathBuf};

use domain::{Input, Position, Release, ReleaseId, TrackOutcome, TransferState};

use crate::App;
use crate::jobs::Origin;
use crate::library::{FileTagWriter, LibraryFs, StdLibraryFs, TagWriter, patch_for_track};
use crate::release::HandleError;
use crate::release::store::{load_release, next_file_id};
use crate::settings::read_settings;
use crate::store::StoreError;

#[derive(Debug, thiserror::Error)]
pub enum LocalFileError {
    #[error("release {0:?} not found")]
    UnknownRelease(ReleaseId),
    #[error("folders are not configured")]
    NoFolders,
    #[error("the file is not inside the library folder")]
    OutsideLibrary,
    #[error("no file at {0}")]
    NoFile(String),
    #[error("the release has no track at position {0:?}")]
    UnknownTrack(Position),
    #[error("track {0:?} is already filed")]
    AlreadyFiled(Position),
    #[error("track {0:?} is not filed")]
    NotFiled(Position),
    #[error("the file is still referenced by a track")]
    Referenced,
    #[error("the library folder is not available at {}", .0.display())]
    LibraryUnavailable(PathBuf),
    #[error("deleting {path}: {error}")]
    Delete { path: String, error: String },
    #[error("logging the deletion to {}: {error}", path.display())]
    Log { path: PathBuf, error: String },
    #[error("tagging {path}: {error}")]
    Tag { path: String, error: String },
    #[error("{0}")]
    NotAllowed(String),
    #[error("the filing was refused: {0}")]
    Refused(String),
    #[error("deleted {deleted} file(s), then {error}")]
    Partial { deleted: u32, error: String },
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the file work stopped: {0}")]
    Blocking(String),
}

impl App {
    /// Files `path` as `position` on `release`: the file is tagged with the release's catalog, then the release
    /// state marks the track filed and points at it.
    pub async fn file_local_file(
        &self,
        release: ReleaseId,
        position: Position,
        path: PathBuf,
    ) -> Result<(), LocalFileError> {
        let (row, folders) = self
            .read(move |conn| {
                let row = load_release(conn, release)?;
                let folders = read_settings(conn)?.folders;
                Ok::<_, StoreError>((row, folders))
            })
            .await?;
        let row = row.ok_or(LocalFileError::UnknownRelease(release))?;
        let folders = folders.ok_or(LocalFileError::NoFolders)?;
        if !path_inside_library(&path, &folders.library) {
            return Err(LocalFileError::OutsideLibrary);
        }
        if !path.is_file() {
            return Err(LocalFileError::NoFile(path.display().to_string()));
        }
        let track = row
            .track(&position)
            .ok_or_else(|| LocalFileError::UnknownTrack(position.clone()))?;
        if track.outcome.is_filed() {
            return Err(LocalFileError::AlreadyFiled(position));
        }

        let patch = patch_for_track(
            &row.catalog.artist,
            &row.catalog.title,
            &row.catalog,
            &position.0,
            &track.title,
        );
        let tag_path = path.clone();
        tokio::task::spawn_blocking(move || FileTagWriter.apply(&tag_path, &patch))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Tag {
                path: path.display().to_string(),
                error: error.to_string(),
            })?;

        let file = self.read(next_file_id).await?;
        let album_folder = path
            .parent()
            .map(|folder| folder.to_string_lossy().into_owned())
            .ok_or_else(|| LocalFileError::NoFile(path.display().to_string()))?;
        self.handle(
            release,
            Input::LocalFileFiled {
                position,
                file,
                album_folder,
                path: path.to_string_lossy().into_owned(),
            },
            Origin::User,
        )
        .await
        .map_err(|error| LocalFileError::Refused(error.to_string()))?;
        Ok(())
    }
}

impl App {
    /// Clears a filed track whose path is missing or unusable so the track is missing again.
    pub async fn clear_stale_filed(
        &self,
        release: ReleaseId,
        position: Position,
    ) -> Result<(), LocalFileError> {
        self.handle(release, Input::ClearStaleFile { position }, Origin::User)
            .await
            .map_err(|error| handle_refusal(&error))?;
        Ok(())
    }

    /// Renames a filed track's file to the title the store holds, and points the store at the new name.
    pub async fn rename_filed_track(
        &self,
        release: ReleaseId,
        position: Position,
    ) -> Result<String, LocalFileError> {
        let row = self
            .read(move |conn| load_release(conn, release))
            .await?
            .ok_or(LocalFileError::UnknownRelease(release))?;
        let track = row
            .track(&position)
            .ok_or_else(|| LocalFileError::UnknownTrack(position.clone()))?;
        let (_, current) = match &track.outcome {
            TrackOutcome::Filed { file, path } => (*file, path.clone()),
            TrackOutcome::Missing => {
                return Err(LocalFileError::NotFiled(position));
            }
        };
        let current_path = PathBuf::from(&current);
        if !current_path.is_file() {
            return Err(LocalFileError::NoFile(current));
        }
        let Some(folder) = current_path.parent() else {
            return Err(LocalFileError::NoFile(current));
        };
        let current_name = current_path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let desired = crate::library::library_track_file_name(&track.title, &current_name);
        let target = crate::library::unique_file_name(folder, &desired, |candidate| {
            candidate.exists() && candidate != current_path
        });
        if target == current_path {
            return Ok(current);
        }
        let from = current_path.clone();
        let to = target.clone();
        tokio::task::spawn_blocking(move || StdLibraryFs.rename(&from, &to))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Tag {
                path: current.clone(),
                error: error.to_string(),
            })?;
        let new_path = target.to_string_lossy().into_owned();
        self.handle(
            release,
            Input::TrackRepathed {
                position,
                path: new_path.clone(),
            },
            Origin::User,
        )
        .await
        .map_err(|error| LocalFileError::Refused(error.to_string()))?;
        Ok(new_path)
    }

    /// Writes the title/track tags the release says onto a filed file, without changing the store.
    pub async fn write_track_tags(
        &self,
        release: ReleaseId,
        position: Position,
    ) -> Result<(), LocalFileError> {
        let row = self
            .read(move |conn| load_release(conn, release))
            .await?
            .ok_or(LocalFileError::UnknownRelease(release))?;
        let track = row
            .track(&position)
            .ok_or_else(|| LocalFileError::UnknownTrack(position.clone()))?;
        let TrackOutcome::Filed { path, .. } = &track.outcome else {
            return Err(LocalFileError::NotFiled(position));
        };
        let patch = patch_for_track(
            &row.catalog.artist,
            &row.catalog.title,
            &row.catalog,
            &position.0,
            &track.title,
        );
        let path = PathBuf::from(path);
        if !path.is_file() {
            return Err(LocalFileError::NoFile(path.display().to_string()));
        }
        let tag_path = path.clone();
        tokio::task::spawn_blocking(move || FileTagWriter.apply(&tag_path, &patch))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Tag {
                path: path.display().to_string(),
                error: error.to_string(),
            })?;
        Ok(())
    }

    /// Drops one duplicate copy: clears every filed track pointing at `drop`, then deletes that file.
    pub async fn drop_duplicate_copy(
        &self,
        release: ReleaseId,
        keeper: &Path,
        drop: PathBuf,
        log: &Path,
    ) -> Result<(), LocalFileError> {
        if keeper == drop.as_path() {
            return Err(LocalFileError::Refused(
                "keeper and drop paths must differ".into(),
            ));
        }
        let row = self
            .read(move |conn| load_release(conn, release))
            .await?
            .ok_or(LocalFileError::UnknownRelease(release))?;
        let stale: Vec<Position> = row
            .tracks
            .iter()
            .filter_map(|track| match &track.outcome {
                TrackOutcome::Filed { path, .. } if Path::new(path) == drop.as_path() => {
                    Some(track.position.clone())
                }
                TrackOutcome::Missing | TrackOutcome::Filed { .. } => None,
            })
            .collect();
        if stale.is_empty() {
            return Err(LocalFileError::Referenced);
        }
        let folders = self
            .read(|conn| read_settings(conn).map(|settings| settings.folders))
            .await?
            .ok_or(LocalFileError::NoFolders)?;
        if !path_inside_library(&drop, &folders.library) {
            return Err(LocalFileError::OutsideLibrary);
        }
        if !path_inside_library(keeper, &folders.library) {
            return Err(LocalFileError::OutsideLibrary);
        }
        let filed_paths: Vec<&Path> = row
            .tracks
            .iter()
            .filter_map(|track| match &track.outcome {
                TrackOutcome::Filed { path, .. } => Some(Path::new(path)),
                TrackOutcome::Missing => None,
            })
            .collect();
        if !filed_paths.contains(&keeper) {
            return Err(LocalFileError::Refused(
                "keeper must be a filed copy for this release".into(),
            ));
        }
        if !keeper.is_file() {
            return Err(LocalFileError::NoFile(keeper.display().to_string()));
        }
        if !drop.is_file() {
            return Err(LocalFileError::NoFile(drop.display().to_string()));
        }
        for position in stale {
            self.clear_stale_filed(release, position).await?;
        }
        let delete_path = drop.clone();
        tokio::task::spawn_blocking(move || StdLibraryFs.remove_file(&delete_path))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Tag {
                path: drop.display().to_string(),
                error: error.to_string(),
            })?;
        let now = self.clock().now().0;
        crate::library::delete_log::append(
            log,
            &[crate::library::delete_log::DeleteRow {
                at: now,
                path: drop,
            }],
            0,
        )
        .map_err(|error| LocalFileError::Log {
            path: log.to_path_buf(),
            error: error.to_string(),
        })?;
        Ok(())
    }

    /// The path a filed track points at, checked against the library root and the disk.
    async fn filed_path(
        &self,
        release: ReleaseId,
        position: &Position,
    ) -> Result<PathBuf, LocalFileError> {
        let (row, folders) = self
            .read(move |conn| {
                let row = load_release(conn, release)?;
                let folders = read_settings(conn)?.folders;
                Ok::<_, StoreError>((row, folders))
            })
            .await?;
        let row = row.ok_or(LocalFileError::UnknownRelease(release))?;
        let track = row
            .track(position)
            .ok_or_else(|| LocalFileError::UnknownTrack(position.clone()))?;
        let path = match &track.outcome {
            TrackOutcome::Filed { path, .. } => PathBuf::from(path),
            TrackOutcome::Missing => return Err(LocalFileError::NotFiled(position.clone())),
        };
        let folders = folders.ok_or(LocalFileError::NoFolders)?;
        if !folders.library.is_dir() {
            return Err(LocalFileError::LibraryUnavailable(folders.library));
        }
        if !path_inside_library(&path, &folders.library) {
            return Err(LocalFileError::OutsideLibrary);
        }
        if blocked_by_transfer(&row, position) {
            return Err(LocalFileError::NotAllowed(
                "the track is still downloading; cancel it first".into(),
            ));
        }
        Ok(path)
    }

    /// How many filed rows point at `path`, and how many of those belong to another release.
    async fn filed_references(
        &self,
        path: &Path,
        release: ReleaseId,
    ) -> Result<(i64, i64), LocalFileError> {
        let path = path.to_string_lossy().into_owned();
        let (total, outside) = self
            .read(move |conn| {
                let row = conn.query_row(
                    "SELECT COUNT(*), COALESCE(SUM(release_id <> ?2), 0)
                     FROM tracks WHERE outcome = 'filed' AND filed_path = ?1",
                    (path, release.0),
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
                )?;
                Ok::<_, StoreError>(row)
            })
            .await?;
        Ok((total, outside))
    }

    /// Removes a file, without touching the delete log.
    async fn remove_file(&self, path: &Path) -> Result<(), LocalFileError> {
        let delete_path = path.to_path_buf();
        tokio::task::spawn_blocking(move || StdLibraryFs.remove_file(&delete_path))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Delete {
                path: path.display().to_string(),
                error: error.to_string(),
            })?;
        Ok(())
    }

    /// Appends a path to the delete log, for the apps holding it.
    fn append_delete_log(&self, path: &Path, log: &Path) -> Result<(), LocalFileError> {
        let now = self.clock().now().0;
        crate::library::delete_log::append(
            log,
            &[crate::library::delete_log::DeleteRow {
                at: now,
                path: path.to_path_buf(),
            }],
            0,
        )
        .map_err(|error| LocalFileError::Log {
            path: log.to_path_buf(),
            error: error.to_string(),
        })?;
        Ok(())
    }

    /// Deletes one filed track's file, logs the path, and clears the filing so the track is missing again.
    ///
    /// The file is unlinked first; even if the log then fails the filing is still cleared, so a broken data folder
    /// cannot leave the store pointing at a file that is already gone.
    pub async fn delete_filed_track(
        &self,
        release: ReleaseId,
        position: Position,
        log: &Path,
    ) -> Result<(), LocalFileError> {
        let path = self.filed_path(release, &position).await?;
        let (total, _) = self.filed_references(&path, release).await?;
        if total > 1 {
            return Err(LocalFileError::Referenced);
        }
        let deleted = path.is_file();
        if deleted {
            self.remove_file(&path).await?;
        }
        let log_error = deleted
            .then(|| self.append_delete_log(&path, log).err())
            .flatten();
        let state = self
            .handle(
                release,
                Input::FiledFilesDeleted {
                    positions: vec![position],
                },
                Origin::User,
            )
            .await;
        if let Err(error) = state {
            let refused = handle_refusal(&error);
            return Err(if deleted {
                LocalFileError::Partial {
                    deleted: 1,
                    error: refused.to_string(),
                }
            } else {
                refused
            });
        }
        if let Some(error) = log_error {
            return Err(LocalFileError::Partial {
                deleted: 1,
                error: error.to_string(),
            });
        }
        Ok(())
    }

    /// Removes a row from the release. A filed track's file is deleted and logged first; a missing row is just dropped.
    pub async fn remove_track(
        &self,
        release: ReleaseId,
        position: Position,
        log: &Path,
    ) -> Result<(), LocalFileError> {
        let (row, folders) = self
            .read(move |conn| {
                let row = load_release(conn, release)?;
                let folders = read_settings(conn)?.folders;
                Ok::<_, StoreError>((row, folders))
            })
            .await?;
        let row = row.ok_or(LocalFileError::UnknownRelease(release))?;
        let track = row
            .track(&position)
            .ok_or_else(|| LocalFileError::UnknownTrack(position.clone()))?;
        let mut deleted = false;
        let mut log_error = None;
        if let TrackOutcome::Filed { path, .. } = &track.outcome {
            let folders = folders.ok_or(LocalFileError::NoFolders)?;
            if !folders.library.is_dir() {
                return Err(LocalFileError::LibraryUnavailable(folders.library));
            }
            let path = PathBuf::from(path);
            if !path_inside_library(&path, &folders.library) {
                return Err(LocalFileError::OutsideLibrary);
            }
            if blocked_by_transfer(&row, &position) {
                return Err(LocalFileError::NotAllowed(
                    "the track is still downloading; cancel it first".into(),
                ));
            }
            let (total, _) = self.filed_references(&path, release).await?;
            if total > 1 {
                return Err(LocalFileError::Referenced);
            }
            // A filed row whose file already vanished is left to the stale-file path; the row still goes.
            if path.is_file() {
                self.remove_file(&path).await?;
                deleted = true;
                log_error = self.append_delete_log(&path, log).err();
            }
        }
        let state = self
            .handle(
                release,
                Input::RemoveTrack {
                    position,
                    file: deleted,
                },
                Origin::User,
            )
            .await;
        if let Err(error) = state {
            let refused = handle_refusal(&error);
            return Err(if deleted {
                LocalFileError::Partial {
                    deleted: 1,
                    error: refused.to_string(),
                }
            } else {
                refused
            });
        }
        if let Some(error) = log_error {
            return Err(LocalFileError::Partial {
                deleted: 1,
                error: error.to_string(),
            });
        }
        Ok(())
    }

    /// Deletes every filed file of a release, logging each path and clearing the filing. Returns how many files were
    /// actually deleted (a path already gone is cleared without a log row).
    pub async fn delete_release_files(
        &self,
        release: ReleaseId,
        log: &Path,
    ) -> Result<u32, LocalFileError> {
        let (row, folders) = self
            .read(move |conn| {
                let row = load_release(conn, release)?;
                let folders = read_settings(conn)?.folders;
                Ok::<_, StoreError>((row, folders))
            })
            .await?;
        let row = row.ok_or(LocalFileError::UnknownRelease(release))?;
        let filed: Vec<(Position, PathBuf)> = row
            .tracks
            .iter()
            .filter_map(|track| match &track.outcome {
                TrackOutcome::Filed { path, .. } => {
                    Some((track.position.clone(), PathBuf::from(path)))
                }
                TrackOutcome::Missing => None,
            })
            .collect();
        if filed.is_empty() {
            return Ok(0);
        }
        let folders = folders.ok_or(LocalFileError::NoFolders)?;
        if !folders.library.is_dir() {
            return Err(LocalFileError::LibraryUnavailable(folders.library));
        }
        // Refuse the whole action before deleting anything if one path is unsafe, referenced elsewhere, or busy.
        for (position, path) in &filed {
            if !path_inside_library(path, &folders.library) {
                return Err(LocalFileError::OutsideLibrary);
            }
            if blocked_by_transfer(&row, position) {
                return Err(LocalFileError::NotAllowed(
                    "a track is still downloading; cancel it first".into(),
                ));
            }
            let (_, outside) = self.filed_references(path, release).await?;
            if outside > 0 {
                return Err(LocalFileError::Referenced);
            }
        }
        let mut cleared = Vec::new();
        let mut deleted = 0_u32;
        let mut first_error = None;
        for (position, path) in filed {
            if path.is_file() {
                if let Err(error) = self.remove_file(&path).await {
                    first_error = Some(error);
                    break;
                }
                deleted = deleted.saturating_add(1);
                if let Err(error) = self.append_delete_log(&path, log)
                    && first_error.is_none()
                {
                    first_error = Some(error);
                }
            }
            cleared.push(position);
        }
        if !cleared.is_empty()
            && let Err(error) = self
                .handle(
                    release,
                    Input::FiledFilesDeleted { positions: cleared },
                    Origin::User,
                )
                .await
        {
            let refused = handle_refusal(&error);
            return Err(if deleted > 0 {
                LocalFileError::Partial {
                    deleted,
                    error: refused.to_string(),
                }
            } else {
                refused
            });
        }
        if let Some(error) = first_error {
            return Err(if deleted > 0 {
                LocalFileError::Partial {
                    deleted,
                    error: error.to_string(),
                }
            } else {
                error
            });
        }
        Ok(deleted)
    }

    /// Deletes a file in the library that no track points at (the scan's untracked list), logging it for the apps
    /// holding the old path.
    pub async fn delete_untracked(&self, path: PathBuf, log: &Path) -> Result<(), LocalFileError> {
        let (folders, filed) = self
            .read(move |conn| {
                let folders = read_settings(conn)?.folders;
                let filed = crate::library::tools::filed_tracks(conn)?;
                Ok::<_, StoreError>((folders, filed))
            })
            .await?;
        let folders = folders.ok_or(LocalFileError::NoFolders)?;
        if !path_inside_library(&path, &folders.library) {
            return Err(LocalFileError::OutsideLibrary);
        }
        if !path.is_file() {
            return Err(LocalFileError::NoFile(path.display().to_string()));
        }
        if filed.iter().any(|track| track.path == path) {
            return Err(LocalFileError::Referenced);
        }
        let delete_path = path.clone();
        tokio::task::spawn_blocking(move || StdLibraryFs.remove_file(&delete_path))
            .await
            .map_err(|error| LocalFileError::Blocking(error.to_string()))?
            .map_err(|error| LocalFileError::Tag {
                path: path.display().to_string(),
                error: error.to_string(),
            })?;
        let now = self.clock().now().0;
        crate::library::delete_log::append(
            log,
            &[crate::library::delete_log::DeleteRow { at: now, path }],
            0,
        )
        .map_err(|error| LocalFileError::Log {
            path: log.to_path_buf(),
            error: error.to_string(),
        })?;
        Ok(())
    }
}

/// Lexical containment first, then a resolved check for paths that exist: a stored `..` or a symlinked folder must
/// not let a delete leave the library root.
fn path_inside_library(path: &Path, root: &Path) -> bool {
    if !path.starts_with(root) {
        return false;
    }
    if !path.exists() {
        // Nothing will be unlinked; clearing a filing for a vanished path is still safe.
        return true;
    }
    let Ok(root) = root.canonicalize() else {
        return false;
    };
    path.canonicalize()
        .is_ok_and(|resolved| resolved.starts_with(root))
}

/// A completed transfer that has not been filed yet still owns the track: its file job would run after ours.
fn blocked_by_transfer(release: &Release, position: &Position) -> bool {
    release.transfers.iter().any(|transfer| {
        &transfer.track == position && !matches!(transfer.state, TransferState::Failed(_))
    })
}

fn handle_refusal(error: &HandleError) -> LocalFileError {
    match error {
        HandleError::Rejected(_) => LocalFileError::NotAllowed(error.to_string()),
        HandleError::UnknownRelease(_) | HandleError::Store(_) => {
            LocalFileError::Refused(error.to_string())
        }
    }
}
