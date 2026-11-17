//! Library filing and P9 duplicate gate (`duplicate_gate_on_retry`).

use std::path::PathBuf;
use std::sync::Arc;

use domain::{Catalog, Position, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{NoopTagWriter, file_into_library_for_transfer};
use dss_core::settings::Folders;
use dss_testkit::FakeLibraryFs;

fn folders() -> Folders {
    Folders {
        downloads: PathBuf::from("/music/downloads"),
        incomplete: PathBuf::from("/music/incomplete"),
        library: PathBuf::from("/music/library"),
    }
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
    )
    .unwrap();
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
    )
    .unwrap();
    assert_eq!(
        target,
        PathBuf::from("/music/library/Broadcast - Tender Buttons/Paper Girl.flac")
    );
}
