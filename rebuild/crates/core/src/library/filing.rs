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

/// A track shorter than this has too little audio for its header to mean much.
const MIN_CHECKED_SECS: u64 = 30;
/// How far a real length may sit from the track's Discogs length before the file is refused. Generous on purpose:
/// rips of the same track vary slightly, and only a clear mismatch is evidence of the wrong file.
const LENGTH_TOLERANCE_PERCENT: u64 = 25;

fn ensure_staging(
    library: &dyn LibraryFs,
    folders: &Folders,
    transfer: &TransferId,
    remote_path: &str,
    staging: &std::path::Path,
) -> Result<(), LibraryError> {
    if library.exists(staging) {
        return Ok(());
    }
    // slskd writes the finished file into the per-transfer folder the enqueue named. The flat downloads path is
    // kept as a fallback for an external slskd configured without a destination.
    let staged = folders
        .downloads
        .join(crate::transfer::staging_dir(transfer))
        .join(base_name(remote_path));
    let flat = folders.downloads.join(base_name(remote_path));
    for downloaded in [staged, flat] {
        if library.exists(&downloaded) {
            library.rename(&downloaded, staging)?;
            return Ok(());
        }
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
        ensure_staging(library, folders, transfer, remote_path, &staging)?;
        // Row S2, the download half: before the file joins the library, the bytes that arrived are checked against the
        // length they claim. At search time the peer's own duration was the only evidence; now there is a real file.
        // A file that contradicts itself is refused here rather than filed and flagged, because a bad file in the
        // library is worse than a track that has to be fetched again.
        if contradicts_itself(&staging, track.duration) {
            return Err(LibraryError::SizeCheckFailed);
        }
        library
            .rename(&staging, &target)
            .map_err(LibraryError::Io)?;
    }

    let patch = patch_for_track(artist, title, &release.catalog, &position.0, &track.title);
    tagger.apply(&target, &patch).map_err(LibraryError::Io)?;

    Ok(target)
}

/// Whether a file's real length contradicts the track it is meant to be.
///
/// Deliberately narrow: only a *clear* contradiction counts, because refusing a good download is worse than accepting a
/// doubtful one. A file with no readable header is unchecked, and a track whose Discogs duration is absent has nothing to
/// compare against.
fn contradicts_itself(staging: &std::path::Path, expected: Option<std::time::Duration>) -> bool {
    let Some(expected) = expected.filter(|expected| expected.as_secs() >= MIN_CHECKED_SECS) else {
        return false;
    };
    let Some(truth) = super::probe::read_audio(staging) else {
        return false;
    };
    let Some(actual) = truth.duration_secs else {
        return false;
    };
    // A file that is wildly shorter or longer than the track it should be is not that track.
    let expected = expected.as_secs();
    let actual = u64::from(actual);
    actual.abs_diff(expected) * 100 > expected * LENGTH_TOLERANCE_PERCENT
}
