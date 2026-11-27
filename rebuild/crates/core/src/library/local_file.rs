//! Filing a file the folder already holds into a missing track.
//!
//! The library scan pairs a missing track with a file whose name starts with its position. This is the action that
//! makes such a pairing true: tag the file from the release's Discogs data, then file it through the release state.
//! Nothing is moved — the file is already in the release's folder — and the release handler remains the only writer.

use std::path::PathBuf;

use domain::{Input, Position, ReleaseId};

use crate::App;
use crate::jobs::Origin;
use crate::library::{FileTagWriter, TagWriter, patch_for_track};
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
    #[error("tagging {path}: {error}")]
    Tag { path: String, error: String },
    #[error("the filing was refused: {0}")]
    Refused(String),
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
        if !path.starts_with(&folders.library) {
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
