//! Row S2's download half (M6-U3): the file that arrived is checked against the length it claims, and refused before it
//! joins the library if the two contradict each other.
//!
//! This is the check the search already does, done where the evidence finally exists. At search time a peer's *claim*
//! about duration was all there was; here there is a real file with a real header, so a 1 MB "FLAC" of a six-minute track
//! is caught as bytes rather than as a number the peer typed.
//!
//! The tolerance matters as much as the check: a rip half a second off its Discogs length is the right track, and
//! refusing it would make the app lose a good download and hunt again for nothing.

#![cfg(test)]
#![expect(
    clippy::disallowed_methods,
    reason = "the check reads a real file header, so the fixture has to be a real file"
)]

use std::path::PathBuf;

use domain::{Position, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{LibraryError, StdLibraryFs, file_into_library_for_transfer};
use dss_core::settings::Folders;
use dss_testkit::FakeTagger;

/// The committed one-second FLAC: real audio with a real header.
const PEER_FLAC: &[u8] = include_bytes!("fixtures/tags/peer.flac");

fn folders(root: &std::path::Path) -> Folders {
    Folders {
        downloads: root.join("downloads"),
        incomplete: root.join("incomplete"),
        library: root.join("library"),
    }
}

/// A release with one track of `seconds`, laid out under `root`, with a peer's file already staged in incomplete.
fn staged(root: &std::path::Path, seconds: u64) -> (Folders, domain::Release, PathBuf) {
    let folders = folders(root);
    std::fs::create_dir_all(&folders.downloads).expect("downloads");
    std::fs::create_dir_all(&folders.incomplete).expect("incomplete");
    std::fs::create_dir_all(&folders.library).expect("library");

    let mut release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .hunting(domain::Timestamp(0))
        .build()
        .expect("a release");
    release.catalog.artist = "Broadcast".into();
    release.catalog.title = "Tender Buttons".into();
    release.tracks[0].title = "Paper Girl".into();
    release.tracks[0].duration = Some(std::time::Duration::from_secs(seconds));

    // The peer's file, at the path filing actually looks for it: staging is keyed by transfer id, so `1:1` becomes
    // `1_1-`. Getting this wrong once made the test pass for the wrong reason — filing wrote its placeholder instead,
    // and the check saw a file it could not parse.
    let staging = folders.incomplete.join("1_1-01 Paper Girl.flac");
    std::fs::write(&staging, PEER_FLAC).expect("the staged file");
    (folders, release, staging)
}

fn file(
    folders: &Folders,
    release: &domain::Release,
    remote: &str,
) -> Result<PathBuf, LibraryError> {
    file_into_library_for_transfer(
        &StdLibraryFs,
        &FakeTagger::new(),
        folders,
        release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        remote,
        false,
        &std::collections::HashSet::new(),
    )
}

#[test]
fn a_file_whose_length_contradicts_its_track_is_not_filed() {
    let dir = tempfile::tempdir().expect("a temp dir");
    // The track is six minutes; the file that arrived is one second. That is not the track.
    let (folders, release, _) = staged(dir.path(), 360);

    let outcome = file(&folders, &release, "01 Paper Girl.flac");

    assert!(
        matches!(outcome, Err(LibraryError::SizeCheckFailed)),
        "the wrong file is refused rather than filed: {outcome:?}"
    );
    // And nothing reached the library folder.
    let album = folders.library.join("Broadcast - Tender Buttons");
    assert!(
        !album.exists() || std::fs::read_dir(&album).expect("album").next().is_none(),
        "the library is untouched"
    );
}

#[test]
fn a_file_close_to_its_discogs_length_is_filed() {
    let dir = tempfile::tempdir().expect("a temp dir");
    // The fixture is one second; a one-second track is the same track as far as the check is concerned.
    let (folders, release, _) = staged(dir.path(), 1);

    let filed = file(&folders, &release, "01 Paper Girl.flac").expect("the file is filed");

    assert!(filed.exists(), "it reached the library");
    assert!(
        filed.starts_with(folders.library.join("Broadcast - Tender Buttons")),
        "in the album folder: {}",
        filed.display()
    );
}

#[test]
fn a_track_with_no_discogs_length_is_not_checked_and_still_files() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let (folders, mut release, _) = staged(dir.path(), 1);
    release.tracks[0].duration = None;

    let filed =
        file(&folders, &release, "01 Paper Girl.flac").expect("an unchecked file still files");

    assert!(filed.exists());
}

#[test]
fn a_short_track_is_not_checked_because_its_header_says_little() {
    let dir = tempfile::tempdir().expect("a temp dir");
    // A 20-second track: below the point where a length comparison means anything.
    let (folders, release, _) = staged(dir.path(), 20);

    let filed =
        file(&folders, &release, "01 Paper Girl.flac").expect("a short track is not refused");

    assert!(filed.exists());
}

#[test]
fn the_tag_writer_is_still_reached_after_the_check() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let (folders, release, _) = staged(dir.path(), 1);
    let tagger = FakeTagger::new();

    file_into_library_for_transfer(
        &StdLibraryFs,
        &tagger,
        &folders,
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "01 Paper Girl.flac",
        false,
        &std::collections::HashSet::new(),
    )
    .expect("the file is filed");

    assert_eq!(
        tagger.applied().len(),
        1,
        "the check happens before filing, and filing still tags what it filed"
    );
}

#[test]
fn a_missing_download_is_reported_instead_of_filed_as_a_placeholder() {
    let dir = tempfile::tempdir().expect("a temp dir");
    let (folders, release, staging) = staged(dir.path(), 1);
    std::fs::remove_file(&staging)
        .expect("the staged file is removed to simulate a missing download");

    let outcome = file(&folders, &release, "01 Paper Girl.flac");

    assert!(
        matches!(outcome, Err(LibraryError::DownloadMissing)),
        "the missing file is reported so the job can retry: {outcome:?}"
    );
    let album = folders.library.join("Broadcast - Tender Buttons");
    assert!(
        !album.exists() || std::fs::read_dir(&album).expect("album").next().is_none(),
        "no placeholder reached the library"
    );
}
