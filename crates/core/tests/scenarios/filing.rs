//! M3 story 6.4: `Artist - Album/` naming and clash suffix (`filing_names_and_clashes`).

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use domain::{Catalog, Position, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{
    LibraryFs, NoopTagWriter, file_into_library_for_transfer, pick_album_folder, unique_file_name,
};
use dss_core::settings::Folders;
use dss_testkit::FakeLibraryFs;

#[test]
fn filing_names_and_clashes() {
    let library = PathBuf::from("/music/library");
    let first = pick_album_folder(
        &library,
        "Broadcast",
        "Tender Buttons",
        ReleaseId(1),
        None,
        &HashSet::new(),
    );
    assert_eq!(first, library.join("Broadcast - Tender Buttons"));

    let mut claimed = HashSet::new();
    claimed.insert(first.clone());
    let second = pick_album_folder(
        &library,
        "Broadcast",
        "Tender Buttons",
        ReleaseId(2),
        None,
        &claimed,
    );
    assert_eq!(second, library.join("Broadcast - Tender Buttons [2]"));

    let taken = first.join("01 Track.flac");
    let clash = unique_file_name(&first, "01 Track.flac", |path| path == taken.as_path());
    assert_eq!(clash, first.join("01 Track (2).flac"));
}

/// `FileTrack` + `FakeLibraryFs`: flat `Artist - Album/Title.ext` on disk.
#[test]
fn filing_names_and_clashes_on_disk() {
    let library = Arc::new(FakeLibraryFs::new());
    let tagger = NoopTagWriter;
    let folders = Folders {
        downloads: PathBuf::from("/music/downloads"),
        incomplete: PathBuf::from("/music/incomplete"),
        library: PathBuf::from("/music/library"),
    };
    let release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(Catalog {
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            ..Catalog::default()
        })
        .tracks(&["1", "2"])
        .track_title("1", "Paper Girl")
        .track_title("2", "Microscopic")
        .build()
        .unwrap();

    library
        .write_bytes(&folders.downloads.join("01 Paper Girl.flac"), b"audio")
        .expect("the first download landed");
    library
        .write_bytes(&folders.downloads.join("02 Microscopic.flac"), b"audio")
        .expect("the second download landed");

    let first = file_into_library_for_transfer(
        library.as_ref(),
        &tagger,
        &folders,
        &release,
        ReleaseId(1),
        &TransferId("1:1".into()),
        &Position("1".into()),
        "01 Paper Girl.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(
        first,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Paper Girl.flac")
    );

    let second = file_into_library_for_transfer(
        library.as_ref(),
        &tagger,
        &folders,
        &release,
        ReleaseId(1),
        &TransferId("1:2".into()),
        &Position("2".into()),
        "02 Microscopic.flac",
        false,
        &HashSet::new(),
    )
    .unwrap();
    assert_eq!(
        second,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Microscopic.flac")
    );

    assert_eq!(library.paths_under(first.parent().unwrap()).len(), 2);
}
