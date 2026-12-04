//! Library filing and P9 duplicate gate (`duplicate_gate_on_retry`).

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use domain::{Catalog, Position, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{
    LibraryError, LibraryFs, NoopTagWriter, file_into_library_for_transfer, patch_for_track,
};
use dss_core::settings::Folders;
use dss_testkit::{FakeLibraryFs, FakeTagger};

fn folders() -> Folders {
    Folders {
        downloads: PathBuf::from("/music/downloads"),
        incomplete: PathBuf::from("/music/incomplete"),
        library: PathBuf::from("/music/library"),
    }
}

/// Puts the fake downloaded file where slskd would have written it, so filing finds a real file instead of a
/// placeholder.
#[expect(
    clippy::expect_used,
    reason = "test helper: seeding a fake download is setup that must not fail"
)]
fn land(library: &FakeLibraryFs, remote: &str) {
    let name = remote.rsplit(['\\', '/']).next().unwrap_or("track.flac");
    library
        .write_bytes(&folders().downloads.join(name), b"downloaded audio bytes")
        .expect("the download landed");
}

#[test]
fn duplicate_gate_on_retry() {
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Gil Scott-Heron".into(),
            title: "Free Will".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Free Will")
        .build()
        .unwrap_or_else(|error| panic!("fixture release: {error}"));
    let library = Arc::new(FakeLibraryFs::new());
    let tagger = NoopTagWriter;
    let position = Position("1".into());

    land(library.as_ref(), "1-01 - Free Will.flac");
    file_into_library_for_transfer(
        library.as_ref(),
        &tagger,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &position,
        "1-01 - Free Will.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();
    land(library.as_ref(), "01 - Free Will.flac");
    file_into_library_for_transfer(
        library.as_ref(),
        &tagger,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:2".into()),
        &position,
        "01 - Free Will.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();

    let album = PathBuf::from("/music/library/Gil Scott-Heron - Free Will");
    let under = library.paths_under(album.as_path());
    assert_eq!(under.len(), 1);
    assert!(
        !under[0]
            .file_name()
            .unwrap()
            .to_string_lossy()
            .contains(" (2)")
    );
}

#[test]
fn p10_uses_discogs_title_not_remote_basename() {
    let library = Arc::new(FakeLibraryFs::new());
    let tagger = NoopTagWriter;
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .build()
        .unwrap();

    land(library.as_ref(), "Music\\Broadcast\\01 Paper Girl.flac");
    let target = file_into_library_for_transfer(
        library.as_ref(),
        &tagger,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "Music\\Broadcast\\01 Paper Girl.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(
        target,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Paper Girl.flac")
    );
}

#[test]
fn claimed_album_folder_gets_release_id_suffix() {
    let library = Arc::new(FakeLibraryFs::new());
    let plain = PathBuf::from("/music/library/Kraftwerk - Radioactivity");
    let mut claimed = HashSet::new();
    claimed.insert(plain.clone());
    let release = ReleaseBuilder::new(ReleaseId(9))
        .catalog(Catalog {
            artist: "Kraftwerk".into(),
            title: "Radioactivity".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Track")
        .build()
        .unwrap();
    land(library.as_ref(), "01.flac");
    let path = file_into_library_for_transfer(
        library.as_ref(),
        &NoopTagWriter,
        &folders(),
        &release,
        ReleaseId(9),
        &TransferId("9:1".into()),
        &Position("1".into()),
        "01.flac",
        false,
        &claimed,
    )
    .unwrap();
    assert_eq!(
        path,
        PathBuf::from("/music/library/Kraftwerk - Radioactivity [9]/Track.flac")
    );
}

#[test]
fn filing_writes_tags_and_clash_suffix_on_disk() {
    use domain::ReleaseId;
    use dss_core::library::{pick_album_folder, unique_file_name};

    let library = Arc::new(FakeLibraryFs::new());
    let tagger = Arc::new(FakeTagger::new());
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            genres: vec!["Electronic".into()],
            year: Some(2005),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .build()
        .unwrap();

    land(library.as_ref(), "01 Paper Girl.flac");
    file_into_library_for_transfer(
        library.as_ref(),
        tagger.as_ref(),
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "01 Paper Girl.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();
    // Derived from the same catalog the release carries, so this cannot drift from what filing computes.
    let expected_patch = patch_for_track(
        "Broadcast",
        "Tender Buttons",
        &release.catalog,
        "1",
        "Paper Girl",
    );
    assert!(
        tagger
            .applied()
            .iter()
            .any(|(_, patch)| patch == &expected_patch)
    );

    let album_dir = PathBuf::from("/music/library/Broadcast - Tender Buttons");
    let names: Vec<_> = library
        .paths_under(album_dir.as_path())
        .into_iter()
        .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names, vec!["Paper Girl.flac".to_owned()]);

    let library_root = PathBuf::from("/music/library");
    let first_album = pick_album_folder(
        library_root.as_path(),
        "Broadcast",
        "Tender Buttons",
        ReleaseId(1),
        None,
        &HashSet::new(),
    );
    let second_release = pick_album_folder(
        library_root.as_path(),
        "Broadcast",
        "Tender Buttons",
        ReleaseId(2),
        None,
        &HashSet::from([first_album.clone()]),
    );
    assert_eq!(first_album, library_root.join("Broadcast - Tender Buttons"));
    assert_eq!(
        second_release,
        library_root.join("Broadcast - Tender Buttons [2]")
    );
    let taken = first_album.join("01 Track.flac");
    let clash = unique_file_name(&first_album, "01 Track.flac", |path| {
        library.exists(path) || path == taken.as_path()
    });
    library.write_bytes(&taken, b"x").unwrap();
    assert_eq!(clash, first_album.join("01 Track (2).flac"));
}

#[test]
fn a_finished_download_is_found_in_its_staging_folder() {
    let library = Arc::new(FakeLibraryFs::new());
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .build()
        .unwrap();
    // slskd writes the finished file into the per-transfer folder the enqueue named.
    let staged = PathBuf::from("/music/downloads/rebuild-1--1/01 Paper Girl.flac");
    library
        .write_bytes(&staged, b"downloaded audio bytes")
        .unwrap();

    let target = file_into_library_for_transfer(
        library.as_ref(),
        &NoopTagWriter,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "Music\\Broadcast\\01 Paper Girl.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();

    assert!(
        !library.exists(&staged),
        "the downloaded file was moved out of its staging folder"
    );
    assert!(library.exists(&target), "and landed in the library folder");
    assert_eq!(
        target,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Paper Girl.flac")
    );
}

#[test]
fn a_file_that_landed_under_a_failover_name_is_filed_from_its_staging_folder() {
    let library = Arc::new(FakeLibraryFs::new());
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .build()
        .unwrap();

    // A failover reused the transfer id; slskd stored the file the later source actually holds.
    let staged = folders()
        .downloads
        .join("rebuild-1--1")
        .join("Fred Everything - Paper Girl (Astro Remix).mp3");
    library
        .write_bytes(&staged, b"the bytes that arrived")
        .expect("the completed file landed in the transfer's staging folder");

    let target = file_into_library_for_transfer(
        library.as_ref(),
        &NoopTagWriter,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "Music\\peer\\01 Paper Girl.flac",
        false,
        &HashSet::new(),
    )
    .expect("the file that landed is filed");

    assert_eq!(
        target,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Paper Girl.mp3"),
        "the path and extension come from the file that landed, not the stale request"
    );
}

#[test]
fn several_unmatched_files_in_staging_are_not_guessed_at() {
    let library = Arc::new(FakeLibraryFs::new());
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            ..Catalog::default()
        })
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .build()
        .unwrap();
    let staged = folders().downloads.join("rebuild-1--1");
    library
        .write_bytes(&staged.join("one.mp3"), b"one")
        .expect("first file");
    library
        .write_bytes(&staged.join("two.mp3"), b"two")
        .expect("second file");

    let outcome = file_into_library_for_transfer(
        library.as_ref(),
        &NoopTagWriter,
        &folders(),
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "Music\\peer\\01 Paper Girl.flac",
        false,
        &HashSet::new(),
    );

    assert!(
        matches!(outcome, Err(LibraryError::DownloadMissing)),
        "an ambiguous staging folder is refused rather than guessed: {outcome:?}"
    );
}
