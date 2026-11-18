//! Moves a completed transfer into the library folder (M3-U2).

use std::collections::HashSet;
use std::hash::BuildHasher;
use std::path::PathBuf;

use domain::{Position, Release, ReleaseId, TransferId};

use crate::settings::Folders;

use super::fs::{LibraryError, LibraryFs, PLACEHOLDER_AUDIO, base_name, staging_path};
use super::path::{library_track_file_name, pick_album_folder};
use super::tags::{TagWriter, patch_for_track};
use super::target::target_for_track;

fn ensure_staging(
    library: &dyn LibraryFs,
    folders: &Folders,
    remote_path: &str,
    staging: &std::path::Path,
) -> Result<(), LibraryError> {
    if library.exists(staging) {
        return Ok(());
    }
    let downloads = folders.downloads.join(base_name(remote_path));
    if library.exists(&downloads) {
        library.rename(&downloads, staging)?;
        return Ok(());
    }
    library.write_bytes(staging, PLACEHOLDER_AUDIO)?;
    Ok(())
}

/// Staging is keyed by transfer id so parallel tracks do not clobber each other.
#[expect(
    clippy::too_many_arguments,
    reason = "filing context is one call site; bundling would obscure the job payload mapping"
)]
pub fn file_into_library_for_transfer<S: BuildHasher>(
    library: &dyn LibraryFs,
    tagger: &dyn TagWriter,
    folders: &Folders,
    release: &Release,
    release_id: ReleaseId,
    transfer: &TransferId,
    position: &Position,
    remote_path: &str,
    adding_second_source: bool,
    claimed_by_others: &HashSet<PathBuf, S>,
) -> Result<PathBuf, LibraryError> {
    let track = release
        .track(position)
        .ok_or_else(|| LibraryError::UnknownTrack(position.clone()))?;
    let artist = release.catalog.artist.as_str();
    let title = release.catalog.title.as_str();
    let own = release.library_folder.as_deref().map(std::path::Path::new);
    let album = pick_album_folder(
        folders.library.as_path(),
        artist,
        title,
        release_id,
        own,
        claimed_by_others,
    );
    library.create_dir_all(&album).map_err(LibraryError::Io)?;

    let file_name = library_track_file_name(&track.title, remote_path);
    let target = target_for_track(
        album.as_path(),
        &file_name,
        base_name(remote_path),
        Some(artist),
        adding_second_source,
        |folder| library.file_names_in(folder).unwrap_or_default(),
        |path| library.exists(path),
    );

    if !library.exists(&target) {
        let staging = staging_path(folders.incomplete.as_path(), transfer, remote_path);
        ensure_staging(library, folders, remote_path, &staging)?;
        library
            .rename(&staging, &target)
            .map_err(LibraryError::Io)?;
    }

    let patch = patch_for_track(
        artist,
        title,
        &release.catalog.genres,
        release.catalog.year,
        &track.title,
    );
    tagger
        .fill_empty(&target, &patch)
        .map_err(LibraryError::Io)?;

    Ok(target)
}
